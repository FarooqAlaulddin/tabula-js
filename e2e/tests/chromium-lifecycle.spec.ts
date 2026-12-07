import { type BrowserContext, type CDPSession, type Page, expect, test } from '@playwright/test'
import {
	claimRole,
	destroyTabula,
	getEpochId,
	getStatus,
	hasOwner,
	isLeader,
	lockCounts,
	openTab,
	uniqueNs,
	waitForMemberCount,
} from '../helpers/tabula-page'

/**
 * Freezes a page over CDP. On a visible headless Playwright page the CDP call is a no-op and the
 * browser fires no `freeze` event (research/redesign-2026-12/ASSUMPTIONS.md, S4). A test that
 * froze nothing proves nothing, so a scratch page probes the browser first and the test skips
 * when no freeze event is delivered.
 */
async function freeze(context: BrowserContext, page: Page): Promise<CDPSession> {
	const session = await context.newCDPSession(page)
	await session.send('Page.setWebLifecycleState', { state: 'frozen' })
	return session
}

async function skipUnlessFreezeIsDelivered(context: BrowserContext): Promise<void> {
	const probe = await context.newPage()
	await openTab(probe, uniqueNs('freeze-probe'), '&leader=off')
	const session = await freeze(context, probe)
	await probe.waitForTimeout(300)
	await session.send('Page.setWebLifecycleState', { state: 'active' })
	const froze = await probe.evaluate(() =>
		(window as any).__events.some((e: any) => e.type === 'status' && e.status === 'frozen'),
	)
	await probe.close()
	test.skip(!froze, 'CDP freeze delivers no freeze event in this browser (ASSUMPTIONS S4)')
}

test.describe('Chromium lifecycle controls', () => {
	test.beforeEach(async ({ context }) => {
		await skipUnlessFreezeIsDelivered(context)
	})

	test('a frozen follower is a member, then resumes without running the task or changing identity', async ({
		context,
	}) => {
		const ns = uniqueNs('follower-frozen')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)
		const aIsLeader = await isLeader(pageA)
		const holder = aIsLeader ? pageA : pageB
		const follower = aIsLeader ? pageB : pageA
		const followerId = await getEpochId(follower)
		expect(await follower.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(0)

		const session = await freeze(context, follower)
		await holder.waitForTimeout(1200)
		expect(await isLeader(holder)).toBe(true)
		// A frozen tab stays a member: it holds its membership lock.
		expect(await holder.evaluate(() => (window as any).__tabula.members.list().length)).toBe(2)
		await session.send('Page.setWebLifecycleState', { state: 'active' })
		await expect.poll(() => getStatus(follower)).toBe('active')
		expect(await getEpochId(follower)).toBe(followerId)
		expect(await follower.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(0)
		expect(await isLeader(holder)).toBe(true)
	})

	test('a frozen leader is not replaced while its lock remains held', async ({ context }) => {
		const ns = uniqueNs('leader-frozen')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)

		const aIsLeader = await isLeader(pageA)
		const holder = aIsLeader ? pageA : pageB
		const follower = aIsLeader ? pageB : pageA
		const session = await freeze(context, holder)

		await follower.waitForTimeout(1200)
		expect(await isLeader(follower)).toBe(false)
		expect(await lockCounts(follower, ns, 'leader')).toEqual({ held: 1, pending: 1 })

		await session.send('Page.setWebLifecycleState', { state: 'active' })
		await destroyTabula(holder)
		await expect.poll(() => isLeader(follower), { timeout: 10000 }).toBe(true)
	})

	test('freeze release-leader gives the lock up on freeze and the task aborts as frozen', async ({
		context,
	}) => {
		const ns = uniqueNs('leader-freeze-release')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([
			openTab(pageA, ns, '&freeze=release-leader'),
			openTab(pageB, ns, '&freeze=release-leader'),
		])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)
		const aIsLeader = await isLeader(pageA)
		const holder = aIsLeader ? pageA : pageB
		const follower = aIsLeader ? pageB : pageA

		const session = await freeze(context, holder)
		await expect.poll(() => isLeader(follower), { timeout: 10000 }).toBe(true)

		await session.send('Page.setWebLifecycleState', { state: 'active' })
		await expect.poll(() => getStatus(holder)).toBe('active')
		const life = await holder.evaluate(() => ({ ...(window as any).__leaderLifecycle }))
		expect(life.reasons[0]).toBe('frozen')
		expect(life.cleanupCount).toBeGreaterThanOrEqual(1)
		// Exclusion holds after resume: still exactly one leader.
		await expect
			.poll(async () => [await isLeader(holder), await isLeader(follower)].filter(Boolean).length)
			.toBe(1)
	})

	test('a frozen role owner is not replaced while its lock remains held', async ({ context }) => {
		const ns = uniqueNs('role-frozen')
		const holder = await context.newPage()
		const contender = await context.newPage()
		await Promise.all([openTab(holder, ns), openTab(contender, ns)])
		await Promise.all([waitForMemberCount(holder, 2), waitForMemberCount(contender, 2)])
		expect((await claimRole(holder, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(contender, 'editor')).toBe(true)

		const session = await freeze(context, holder)
		await contender.waitForTimeout(1200)
		const attempt = await claimRole(contender, 'editor')
		expect(attempt.status).toBe('held')
		expect(attempt.owner).toMatchObject({ kind: 'owned', self: false })
		expect(await hasOwner(contender, 'editor')).toBe(true)
		expect((await lockCounts(contender, ns, 'view:editor')).held).toBe(1)

		await session.send('Page.setWebLifecycleState', { state: 'active' })
	})
})
