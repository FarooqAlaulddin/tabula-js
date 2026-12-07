import { expect, test } from '@playwright/test'
import {
	claimRole,
	destroyTabula,
	getEpochId,
	getMemberEpochs,
	isLeader,
	openTab,
	restoreFromBfcache,
	roleOwner,
	suspendToBfcache,
	uniqueNs,
	waitForMemberCount,
} from '../helpers/tabula-page'

test.describe('Portable adversarial coordination', () => {
	test('destroy before ready is terminal and releases queued work', async ({ page }) => {
		const ns = uniqueNs('destroy-before-ready')
		await page.goto('/deferred.html')
		await page.evaluate((namespace) => (window as any).__createAndDestroy(namespace), ns)
		await expect(page.locator('#status')).toHaveText('done')
		const result = await page.evaluate(() => (window as any).__destroyResult)
		expect(result).toEqual({
			status: 'destroyed',
			readyError: { name: 'TabulaError', code: 'destroyed' },
			claimError: { name: 'TabulaError', code: 'destroyed' },
			runError: { name: 'TabulaError', code: 'destroyed' },
			destroyAgain: null,
		})
		const locks = await page.evaluate(async (namespace) => {
			const snapshot = await navigator.locks.query()
			return [...(snapshot.held ?? []), ...(snapshot.pending ?? [])].filter(
				(lock) => lock.name?.startsWith('tabula-js:') && lock.name.includes(`:${namespace}:`),
			).length
		}, ns)
		expect(locks).toBe(0)
	})

	test('eight-tab join and claim storm converges on one leader and one role owner', async ({
		context,
	}) => {
		const ns = uniqueNs('combined-storm')
		const pages = await Promise.all(Array.from({ length: 8 }, () => context.newPage()))
		await Promise.all(pages.map((page) => openTab(page, ns)))
		await Promise.all(pages.map((page) => waitForMemberCount(page, 8)))

		const claims = await Promise.all(pages.map((page) => claimRole(page, 'editor')))
		const winner = claims.findIndex((claim) => claim.status === 'claimed')
		expect(winner).toBeGreaterThanOrEqual(0)
		expect(claims.filter((claim) => claim.status === 'claimed')).toHaveLength(1)
		expect(claims.filter((claim) => claim.status === 'held')).toHaveLength(7)
		const ownerId = await getEpochId(pages[winner])

		await Promise.all(
			pages.map((page) =>
				page.waitForFunction(
					(expected) => (window as any).__tabula.roles.owner('editor').epochId === expected,
					ownerId,
				),
			),
		)
		await expect
			.poll(async () => (await Promise.all(pages.map(isLeader))).filter(Boolean).length)
			.toBe(1)

		const departing = pages.filter((_, index) => index !== winner).slice(0, 4)
		await Promise.all(departing.map((page) => destroyTabula(page)))
		await Promise.all(departing.map((page) => page.close()))
		const survivors = pages.filter((page) => !departing.includes(page))
		await Promise.all(survivors.map((page) => waitForMemberCount(page, 4)))
		await expect
			.poll(async () => (await Promise.all(survivors.map(isLeader))).filter(Boolean).length)
			.toBe(1)
		expect(
			await Promise.all(
				survivors.map((page) =>
					page.evaluate(() => (window as any).__tabula.roles.owner('editor').epochId ?? null),
				),
			),
		).toEqual(Array(4).fill(ownerId))
	})

	test('simultaneous leader and role-owner termination transfers both authorities', async ({
		context,
	}) => {
		const ns = uniqueNs('dual-authority-loss')
		const pages = await Promise.all(Array.from({ length: 3 }, () => context.newPage()))
		await Promise.all(pages.map((page) => openTab(page, ns)))
		await Promise.all(pages.map((page) => waitForMemberCount(page, 3)))
		await expect
			.poll(async () => (await Promise.all(pages.map(isLeader))).filter(Boolean).length)
			.toBe(1)
		const leaderIndex = (await Promise.all(pages.map(isLeader))).findIndex(Boolean)
		const ownerIndex = pages.findIndex((_, index) => index !== leaderIndex)
		const survivorIndex = pages.findIndex(
			(_, index) => index !== leaderIndex && index !== ownerIndex,
		)
		const owner = pages[ownerIndex]
		const survivor = pages[survivorIndex]
		expect((await claimRole(owner, 'editor')).status).toBe('claimed')
		await expect.poll(async () => (await roleOwner(survivor, 'editor')).kind).toBe('owned')

		await Promise.all([
			pages[leaderIndex].close({ runBeforeUnload: false }),
			owner.close({ runBeforeUnload: false }),
		])
		await expect.poll(() => isLeader(survivor), { timeout: 10000 }).toBe(true)
		await expect
			.poll(() => roleOwner(survivor, 'editor'), { timeout: 10000 })
			.toEqual({ kind: 'vacant' })
		expect((await claimRole(survivor, 'editor')).status).toBe('claimed')
	})

	test('four-tab refresh storm gives every tab a new instance id and converges', async ({
		context,
	}) => {
		const ns = uniqueNs('refresh-storm')
		const pages = await Promise.all(Array.from({ length: 4 }, () => context.newPage()))
		await Promise.all(pages.map((page) => openTab(page, ns)))
		await Promise.all(pages.map((page) => waitForMemberCount(page, 4)))
		const before = await Promise.all(pages.map(getEpochId))
		expect(new Set(before).size).toBe(4)

		await Promise.all(pages.map((page) => page.reload()))
		await Promise.all(
			pages.map((page) =>
				page.waitForFunction(() => document.getElementById('status')?.textContent === 'ready'),
			),
		)
		await Promise.all(pages.map((page) => waitForMemberCount(page, 4)))
		const after = await Promise.all(pages.map(getEpochId))
		expect(new Set(after).size).toBe(4)
		for (const id of after) expect(before).not.toContain(id)
		expect((await getMemberEpochs(pages[0])).sort()).toEqual([...after].sort())
		await expect
			.poll(async () => (await Promise.all(pages.map(isLeader))).filter(Boolean).length)
			.toBe(1)
	})

	test('a suspended tab leaves the member list and rejoins on restore', async ({ context }) => {
		const ns = uniqueNs('suspend-recovery')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		const idBefore = await getEpochId(pageA)

		await suspendToBfcache(pageA)
		await waitForMemberCount(pageB, 1)
		await restoreFromBfcache(pageA)
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		expect(await getEpochId(pageA)).not.toBe(idBefore)
		expect(await getMemberEpochs(pageB)).toContain(await getEpochId(pageA))
	})

	test('malformed traffic on the channel is ignored and cannot disturb the instance', async ({
		page,
	}) => {
		const ns = uniqueNs('foreign-traffic')
		const errors: string[] = []
		page.on('pageerror', (error) => errors.push(String(error)))
		await openTab(page, ns, '&leader=off')
		await waitForMemberCount(page, 1)
		await page.evaluate((namespace) => {
			;(window as any).__received = []
			;(window as any).__tabula.channel.on('ping', (data: unknown) =>
				(window as any).__received.push(data),
			)
			const channel = new BroadcastChannel(`tabula-js:v2:${namespace}`)
			for (const junk of [
				null,
				undefined,
				42,
				'garbage',
				[],
				{},
				{ k: 'unknown-kind' },
				{ k: 'm' },
				{ k: 'm', t: 'ping' },
				{ k: 'x', to: 'someone', r: 'editor' },
				{ k: 'p', meta: { huge: 'x'.repeat(10) } },
			])
				channel.postMessage(junk)
			channel.close()
		}, ns)
		await page.waitForTimeout(500)
		expect(await page.evaluate(() => (window as any).__received)).toEqual([])
		expect(await page.evaluate(() => (window as any).__tabula.status())).toBe('active')
		expect(await page.evaluate(() => (window as any).__tabula.members.list().length)).toBe(1)
		expect((await claimRole(page, 'editor')).status).toBe('claimed')
		expect(errors).toEqual([])
	})
})
