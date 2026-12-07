import { expect, test } from '@playwright/test'
import {
	claimRole,
	destroyTabula,
	getEpochId,
	getEvents,
	getMemberCount,
	getMemberEpochs,
	isLeader,
	openTab,
	uniqueNs,
	waitForMemberCount,
} from '../helpers/tabula-page'

test.describe('Presence and member discovery', () => {
	test('two tabs discover each other by instance id', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		const [idA, idB] = await Promise.all([getEpochId(pageA), getEpochId(pageB)])
		expect(idA).not.toBe(idB)
		expect((await getMemberEpochs(pageA)).sort()).toEqual([idA, idB].sort())
		expect((await getMemberEpochs(pageB)).sort()).toEqual([idA, idB].sort())
		// Exactly one member of each list is the reader itself.
		for (const page of [pageA, pageB]) {
			const selves = await page.evaluate(
				() => (window as any).__tabula.members.list().filter((m: any) => m.self).length,
			)
			expect(selves).toBe(1)
		}
	})

	test('members change fires when a second tab joins and when it leaves', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		await openTab(pageA, ns)
		await waitForMemberCount(pageA, 1)

		const pageB = await context.newPage()
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		let counts = (await getEvents(pageA)).filter((e) => e.type === 'members').map((e) => e.count)
		expect(counts).toContain(2)

		// Closed without destroy: the browser releases the membership lock.
		await pageB.close({ runBeforeUnload: false })
		await waitForMemberCount(pageA, 1)
		counts = (await getEvents(pageA)).filter((e) => e.type === 'members').map((e) => e.count)
		expect(counts.at(-1)).toBe(1)
	})

	test('three tabs: closing the middle one leaves the other two seeing each other', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		const pageC = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await openTab(pageC, ns)
		await waitForMemberCount(pageA, 3)
		await waitForMemberCount(pageB, 3)
		await waitForMemberCount(pageC, 3)

		await destroyTabula(pageB)
		await pageB.close()
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageC, 2)

		const idA = await getEpochId(pageA)
		const idC = await getEpochId(pageC)
		expect(idA).not.toBe(idC)
		expect((await getMemberEpochs(pageA)).sort()).toEqual([idA, idC].sort())
		expect((await getMemberEpochs(pageC)).sort()).toEqual([idA, idC].sort())
	})

	test('destroy and rejoin: the same page can create a new instance for the namespace', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		const firstId = await getEpochId(pageA)

		await destroyTabula(pageA)
		expect(await pageA.evaluate(() => (window as any).__tabula.status())).toBe('destroyed')
		await waitForMemberCount(pageB, 1)

		await pageA.evaluate(async (namespace) => {
			const next = (window as any).__boot(namespace, { leader: false })
			await next.ready
		}, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		expect(await getEpochId(pageA)).not.toBe(firstId)
		expect(await getMemberEpochs(pageB)).toContain(await getEpochId(pageA))
	})

	test('announced metadata reaches the other tab, and members report leader and roles', async ({
		context,
	}) => {
		const ns = uniqueNs('member-details')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		expect((await claimRole(pageA, 'editor')).status).toBe('claimed')
		await pageA.evaluate(() => (window as any).__tabula.members.announce({ view: 'inbox' }))
		const idA = await getEpochId(pageA)
		await expect
			.poll(() =>
				pageB.evaluate(
					(id) =>
						(window as any).__tabula.members.list().find((m: any) => m.epochId === id)?.meta ??
						null,
					idA,
				),
			)
			.toEqual({ view: 'inbox' })
		await expect
			.poll(() =>
				pageB.evaluate(
					(id) =>
						(window as any).__tabula.members.list().find((m: any) => m.epochId === id)?.roles ?? [],
					idA,
				),
			)
			.toEqual(['editor'])
		const leaders = await pageB.evaluate(
			() => (window as any).__tabula.members.list().filter((m: any) => m.isLeader).length,
		)
		expect(leaders).toBe(1)
		expect(await isLeader(pageA)).toBe(
			await pageB.evaluate(
				(id) => (window as any).__tabula.members.list().find((m: any) => m.epochId === id).isLeader,
				idA,
			),
		)
	})

	test('namespaces are isolated: tabs of another namespace are not members', async ({
		context,
	}) => {
		const nsA = uniqueNs('iso-a')
		const nsB = uniqueNs('iso-b')
		const pageA1 = await context.newPage()
		const pageA2 = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA1, nsA)
		await openTab(pageA2, nsA)
		await openTab(pageB, nsB)
		await waitForMemberCount(pageA1, 2)
		await waitForMemberCount(pageA2, 2)
		await waitForMemberCount(pageB, 1)
		expect(await getMemberCount(pageB)).toBe(1)
		expect(await getMemberEpochs(pageA1)).not.toContain(await getEpochId(pageB))
	})
})
