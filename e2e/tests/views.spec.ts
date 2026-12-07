import { expect, test } from '@playwright/test'
import {
	claimRole,
	getEpochId,
	hasOwner,
	lockCounts,
	openTab,
	restoreFromBfcache,
	roleOwner,
	suspendToBfcache,
	uniqueNs,
	waitForMemberCount,
} from '../helpers/tabula-page'

test.describe('Roles', () => {
	test('a claimed role is visible to other tabs with its owner', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(pageB, 'editor')).toBe(true)
		expect(await roleOwner(pageB, 'editor')).toEqual({
			kind: 'owned',
			epochId: await getEpochId(pageA),
			self: false,
		})
		expect(await roleOwner(pageA, 'editor')).toMatchObject({ kind: 'owned', self: true })
	})

	test('tabs claim different roles, and one tab may own several', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		expect((await claimRole(pageB, 'preview')).status).toBe('claimed')
		// 0.5 refused a second view for one tab; 0.7 allows it.
		expect((await claimRole(pageA, 'settings')).status).toBe('claimed')

		await expect.poll(() => hasOwner(pageA, 'preview')).toBe(true)
		await expect.poll(() => hasOwner(pageB, 'editor')).toBe(true)
		await expect.poll(() => hasOwner(pageB, 'settings')).toBe(true)
		const idA = await getEpochId(pageA)
		const idB = await getEpochId(pageB)
		expect((await roleOwner(pageB, 'editor')).epochId).toBe(idA)
		expect((await roleOwner(pageB, 'settings')).epochId).toBe(idA)
		expect((await roleOwner(pageA, 'preview')).epochId).toBe(idB)
	})

	test('an abrupt tab close releases the role and leaves no lock behind', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(pageB, 'editor')).toBe(true)

		await pageA.close({ runBeforeUnload: false })
		await expect
			.poll(() => roleOwner(pageB, 'editor'), { timeout: 10000 })
			.toEqual({
				kind: 'vacant',
			})
		expect((await lockCounts(pageB, ns, 'view:editor')).held).toBe(0)
		expect((await claimRole(pageB, 'editor')).status).toBe('claimed')
	})

	test('a role claimed by a companion page (claim.html) is owned by that page', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const dashboard = await context.newPage()
		await openTab(dashboard, ns)

		const claimPage = await context.newPage()
		await claimPage.goto(`/claim.html?ns=${ns}&role=settings`)
		await claimPage.waitForFunction(
			() => document.getElementById('status')?.textContent === 'claimed',
			undefined,
			{ timeout: 5000 },
		)
		await waitForMemberCount(dashboard, 2)
		await expect.poll(() => hasOwner(dashboard, 'settings')).toBe(true)
		expect((await roleOwner(dashboard, 'settings')).epochId).toBe(await getEpochId(claimPage))
	})

	test('a second claim of a held role is a value: held, naming the owner, and the owner keeps it', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		const attempt = await claimRole(pageB, 'editor')
		expect(attempt.status).toBe('held')
		expect(attempt.owner).toMatchObject({ kind: 'owned', self: false })
		expect(attempt.owner?.epochId).toBe(await getEpochId(pageA))
		expect(await roleOwner(pageA, 'editor')).toMatchObject({ kind: 'owned', self: true })
		expect(await pageA.evaluate(() => (window as any).__handles.editor.reason)).toBeNull()
	})

	test('a focus request reaches the owner of the role, and only the owner', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(pageB, 'editor')).toBe(true)
		expect(await pageA.evaluate(() => (window as any).__focusRequests.editor)).toBe(0)

		// B did not open this window, so it can only ask the owner to focus itself.
		const result = await pageB.evaluate(() =>
			(window as any).__tabula.roles.open('editor', '/claim.html?role=editor'),
		)
		expect(result.status).toBe('already-open')
		expect(result.owner.epochId).toBe(await getEpochId(pageA))
		await pageA.waitForFunction(() => (window as any).__focusRequests.editor === 1)
		expect(await pageA.evaluate(() => (window as any).__focusRequests.editor)).toBe(1)
	})

	test('eight simultaneous claimers produce one owner, seven held, and one lock', async ({
		context,
	}) => {
		const ns = uniqueNs('role-contention')
		const pages = await Promise.all(Array.from({ length: 8 }, () => context.newPage()))
		await Promise.all(pages.map((page) => openTab(page, ns)))
		await Promise.all(pages.map((page) => waitForMemberCount(page, 8)))

		const results = await Promise.all(pages.map((page) => claimRole(page, 'editor')))
		const winnerIndex = results.findIndex((r) => r.status === 'claimed')
		expect(results.filter((r) => r.status === 'claimed')).toHaveLength(1)
		expect(results.filter((r) => r.status === 'held')).toHaveLength(7)
		const winnerId = await getEpochId(pages[winnerIndex])

		await Promise.all(
			pages.map((page) =>
				page.waitForFunction(
					(expected) => (window as any).__tabula.roles.owner('editor').epochId === expected,
					winnerId,
				),
			),
		)
		expect((await lockCounts(pages[0], ns, 'view:editor')).held).toBe(1)
	})

	test('three tabs converge on claim, release and vacancy', async ({ context }) => {
		const ns = uniqueNs('three-tab-role')
		const [pageA, pageB, pageC] = await Promise.all([
			context.newPage(),
			context.newPage(),
			context.newPage(),
		])
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns), openTab(pageC, ns)])
		await Promise.all([pageA, pageB, pageC].map((page) => waitForMemberCount(page, 3)))
		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')

		await Promise.all(
			[pageB, pageC].map((page) => expect.poll(() => hasOwner(page, 'editor')).toBe(true)),
		)
		const idA = await getEpochId(pageA)
		for (const page of [pageB, pageC]) expect((await roleOwner(page, 'editor')).epochId).toBe(idA)

		await pageA.evaluate(() => (window as any).__handles.editor.release())
		for (const page of [pageA, pageB, pageC])
			await expect.poll(() => roleOwner(page, 'editor')).toEqual({ kind: 'vacant' })
		expect(await pageA.evaluate(() => (window as any).__handles.editor.reason)).toBe('released')
	})

	test('a stale handle cannot release a replacement claim', async ({ context }) => {
		const ns = uniqueNs('stale-handle')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		await pageA.evaluate(() => {
			;(window as any).__staleHandle = (window as any).__handles.editor
			return (window as any).__staleHandle.release()
		})
		await expect.poll(() => roleOwner(pageB, 'editor')).toEqual({ kind: 'vacant' })
		expect((await claimRole(pageB, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(pageA, 'editor')).toBe(true)

		await pageA.evaluate(() => (window as any).__staleHandle.release())
		await pageB.waitForTimeout(250)
		expect(await roleOwner(pageB, 'editor')).toMatchObject({ kind: 'owned', self: true })
		expect((await lockCounts(pageB, ns, 'view:editor')).held).toBe(1)
	})

	test('a reload is a new document and does not reclaim the role', async ({ page }) => {
		const ns = uniqueNs('role-refresh')
		await openTab(page, ns)
		expect((await claimRole(page, 'editor')).status).toBe('claimed')
		const before = await getEpochId(page)

		await page.reload()
		await page.waitForFunction(() => document.getElementById('status')?.textContent === 'ready')
		expect(await getEpochId(page)).not.toBe(before)
		await expect.poll(() => roleOwner(page, 'editor')).toEqual({ kind: 'vacant' })
		expect((await lockCounts(page, ns, 'view:editor')).held).toBe(0)
	})

	test('bfcache suspension releases the role, and a contender can claim it', async ({
		context,
	}) => {
		const ns = uniqueNs('role-bfcache')
		const holder = await context.newPage()
		const contender = await context.newPage()
		await Promise.all([openTab(holder, ns), openTab(contender, ns)])
		await Promise.all([waitForMemberCount(holder, 2), waitForMemberCount(contender, 2)])
		expect((await claimRole(holder, 'editor')).status).toBe('claimed')
		await expect.poll(() => hasOwner(contender, 'editor')).toBe(true)

		await suspendToBfcache(holder)
		await expect
			.poll(() => holder.evaluate(() => (window as any).__handles.editor.reason))
			.toBe('suspended')
		await expect.poll(() => claimRole(contender, 'editor').then((r) => r.status)).toBe('claimed')

		await restoreFromBfcache(holder)
		await expect.poll(() => holder.evaluate(() => (window as any).__tabula.status())).toBe('active')
		// The restored epoch does not take the role back from its new owner.
		expect(await holder.evaluate(() => (window as any).__handles.editor.reason)).toBe('suspended')
		await expect
			.poll(() => roleOwner(holder, 'editor'))
			.toMatchObject({ kind: 'owned', self: false })
	})

	test('open creates the role window, which claims the role with the opener token', async ({
		context,
	}) => {
		const ns = uniqueNs('role-open')
		const opener = await context.newPage()
		await openTab(opener, ns)

		const popupPromise = context.waitForEvent('page')
		const opened = opener.evaluate(async (namespace) => {
			const result = await (window as any).__tabula.roles.open(
				'settings',
				`/claim.html?ns=${namespace}&role=settings`,
			)
			return { status: result.status, owner: result.owner ?? null, hasWindow: !!result.window }
		}, ns)
		const popup = await popupPromise
		await popup.waitForFunction(() => document.getElementById('status')?.textContent === 'claimed')
		const result = await opened
		expect(result.status).toBe('opened')
		expect(result.hasWindow).toBe(true)
		expect(result.owner).toMatchObject({ kind: 'owned', self: false })
		expect(result.owner.epochId).toBe(await getEpochId(popup))
		// The opener now reads the popup as the owner.
		await expect
			.poll(() => roleOwner(opener, 'settings'))
			.toMatchObject({ kind: 'owned', self: false })
	})
})
