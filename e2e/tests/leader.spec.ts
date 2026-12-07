import { expect, test } from '@playwright/test'
import {
	destroyTabula,
	getEpochId,
	getLeaderEpoch,
	isLeader,
	lockCounts,
	openTab,
	uniqueNs,
	waitForMemberCount,
} from '../helpers/tabula-page'

test.describe('Leader election', () => {
	test('eight contenders never overlap leader task intervals', async ({ context }) => {
		const ns = uniqueNs('leader-contention')
		const monitor = await context.newPage()
		await monitor.goto('/blank.html')
		await monitor.evaluate((namespace) => {
			const audit = { starts: [] as string[], ends: [] as string[] }
			;(window as any).__leaderAudit = audit
			const channel = new BroadcastChannel(`tabula-e2e-leader-audit:${namespace}`)
			channel.onmessage = (event) => {
				const message = event.data as { type: 'start' | 'end'; auditId: string }
				if (message.type === 'start') audit.starts.push(message.auditId)
				else audit.ends.push(message.auditId)
			}
		}, ns)

		const contenders = await Promise.all(
			Array.from({ length: 8 }, async () => {
				const contender = await context.newPage()
				await openTab(contender, ns)
				return contender
			}),
		)
		// Precondition: all eight really are members before exclusion is tested.
		await Promise.all(contenders.map((page) => waitForMemberCount(page, 8)))
		await expect
			.poll(async () => {
				const states = await Promise.all(contenders.map((page) => isLeader(page)))
				return states.filter(Boolean).length
			})
			.toBe(1)

		while (contenders.length > 0) {
			const states = await Promise.all(contenders.map((page) => isLeader(page)))
			expect(states.filter(Boolean)).toHaveLength(1)
			expect((await lockCounts(monitor, ns, 'leader')).held).toBe(1)

			const leaderIndex = states.findIndex(Boolean)
			expect(leaderIndex).toBeGreaterThanOrEqual(0)
			const [holder] = contenders.splice(leaderIndex, 1)
			await destroyTabula(holder)
			await holder.close()
			if (contenders.length > 0) {
				await expect
					.poll(async () => {
						const next = await Promise.all(contenders.map((page) => isLeader(page)))
						return next.filter(Boolean).length
					})
					.toBe(1)
			}
		}

		await expect
			.poll(() =>
				monitor.evaluate(() => ({
					starts: (window as any).__leaderAudit.starts.length,
					ends: (window as any).__leaderAudit.ends.length,
				})),
			)
			.toEqual({ starts: 8, ends: 8 })
	})

	test('an abrupt holder close transfers the lock without running its cleanup', async ({
		context,
	}) => {
		const ns = uniqueNs('leader-abrupt-close')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])

		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)
		const aIsLeader = await isLeader(pageA)
		const holder = aIsLeader ? pageA : pageB
		const follower = aIsLeader ? pageB : pageA
		await holder.close({ runBeforeUnload: false })

		await expect.poll(() => isLeader(follower), { timeout: 10000 }).toBe(true)
		expect(await follower.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(1)
	})

	test('destroying a queued contender ends its request without running its task', async ({
		context,
	}) => {
		const ns = uniqueNs('leader-queued-destroy')
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await Promise.all([openTab(pageA, ns), openTab(pageB, ns)])
		await Promise.all([waitForMemberCount(pageA, 2), waitForMemberCount(pageB, 2)])
		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)

		const aIsLeader = await isLeader(pageA)
		const holder = aIsLeader ? pageA : pageB
		const queued = aIsLeader ? pageB : pageA
		expect(await queued.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(0)
		await destroyTabula(queued)
		await destroyTabula(holder)

		await expect
			.poll(() => queued.evaluate(() => ({ ...(window as any).__leaderLifecycle })))
			.toMatchObject({ setupCount: 0, cleanupCount: 0 })
		expect((await lockCounts(holder, ns, 'leader')).pending).toBe(0)
	})

	test('abrupt execution-context termination releases a held leader lock', async ({ context }) => {
		const ns = uniqueNs('leader-terminated-context')
		const holder = await context.newPage()
		await holder.goto('/blank.html')
		await holder.evaluate(async (namespace) => {
			const lockName = `tabula-js:v1:${namespace}:leader`
			const source = `navigator.locks.request(${JSON.stringify(
				lockName,
			)}, async () => { postMessage('held'); await new Promise(() => {}) })`
			const worker = new Worker(URL.createObjectURL(new Blob([source])))
			;(window as any).__lockWorker = worker
			await new Promise<void>((resolve) => {
				worker.onmessage = () => resolve()
			})
		}, ns)

		const follower = await context.newPage()
		await openTab(follower, ns)
		// Precondition: the worker's lock makes someone else the leader.
		await expect
			.poll(() => follower.evaluate(() => (window as any).__tabula.leader.owner().kind))
			.toBe('owned')
		expect(await isLeader(follower)).toBe(false)
		await holder.evaluate(() => (window as any).__lockWorker.terminate())

		await expect.poll(() => isLeader(follower), { timeout: 10000 }).toBe(true)
	})

	test('a single tab is the leader and runs its task once', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		await openTab(pageA, ns)
		await expect.poll(() => isLeader(pageA)).toBe(true)
		expect(await pageA.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(1)
	})

	test('each tab of a pair names the same leader', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		await expect.poll(async () => await getLeaderEpoch(pageA)).not.toBeNull()
		await expect.poll(async () => await getLeaderEpoch(pageB)).not.toBeNull()
		expect(await getLeaderEpoch(pageA)).toBe(await getLeaderEpoch(pageB))
		const leaderId = await getLeaderEpoch(pageA)
		const ids = [await getEpochId(pageA), await getEpochId(pageB)]
		expect(ids).toContain(leaderId)
	})

	test('leadership transfers when the leader tab closes, and leader change fires', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		await openTab(pageA, ns)
		await expect.poll(() => isLeader(pageA)).toBe(true)

		const pageB = await context.newPage()
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)
		expect(await isLeader(pageB)).toBe(false)

		await destroyTabula(pageA)
		await pageA.close()

		await expect.poll(() => isLeader(pageB), { timeout: 10000 }).toBe(true)
		const changes = await pageB.evaluate(() =>
			(window as any).__events.filter((e: any) => e.type === 'leader').map((e: any) => e.owner),
		)
		expect(changes.at(-1)).toMatchObject({ kind: 'owned', self: true })
	})

	test('after the leader reloads, the task resumes in whichever tab leads', async ({ context }) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		await openTab(pageA, ns)
		await expect.poll(() => isLeader(pageA)).toBe(true)
		const pageB = await context.newPage()
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		// B, a follower, hears A's ticks.
		await pageB.waitForFunction(() => (window as any).__ticks.length >= 2, undefined, {
			timeout: 10000,
		})
		const idA = await getEpochId(pageA)
		expect(await pageB.evaluate(() => (window as any).__ticks[0].from)).toBe(idA)

		await pageA.reload()
		await pageA.waitForFunction(() => document.getElementById('status')?.textContent === 'ready')

		// The lock moved to B (A's old lock was released with the old document).
		await expect.poll(() => isLeader(pageB), { timeout: 10000 }).toBe(true)
		expect(await pageB.evaluate(() => (window as any).__leaderLifecycle.setupCount)).toBe(1)
		// A, now a follower, hears B's ticks: the task is running in the new leader.
		const idB = await getEpochId(pageB)
		await pageA.waitForFunction(
			(from) => (window as any).__ticks.some((t: any) => t.from === from),
			idB,
			{ timeout: 10000 },
		)
	})

	test('task cleanup runs when leadership is lost by destroy, and the peer starts its own task', async ({
		context,
	}) => {
		const ns = uniqueNs()
		const pageA = await context.newPage()
		const pageB = await context.newPage()
		await openTab(pageA, ns)
		await openTab(pageB, ns)
		await waitForMemberCount(pageA, 2)
		await waitForMemberCount(pageB, 2)

		await expect.poll(async () => [await isLeader(pageA), await isLeader(pageB)]).toContain(true)
		const aIsLeader = await isLeader(pageA)
		const leader = aIsLeader ? pageA : pageB
		const follower = aIsLeader ? pageB : pageA

		await leader.waitForFunction(() => (window as any).__leaderLifecycle.setupCount === 1)
		expect(await leader.evaluate(() => ({ ...(window as any).__leaderLifecycle }))).toMatchObject({
			setupCount: 1,
			cleanupCount: 0,
		})

		// Destroy the leader but keep its page open so cleanup stays observable.
		await destroyTabula(leader)
		await leader.waitForFunction(() => (window as any).__leaderLifecycle.cleanupCount === 1)
		expect(await leader.evaluate(() => (window as any).__leaderLifecycle)).toMatchObject({
			setupCount: 1,
			cleanupCount: 1,
			reasons: ['destroyed'],
		})

		await expect.poll(() => isLeader(follower), { timeout: 10000 }).toBe(true)
		await follower.waitForFunction(() => (window as any).__leaderLifecycle.setupCount === 1)
		expect(await follower.evaluate(() => (window as any).__leaderLifecycle)).toMatchObject({
			setupCount: 1,
			cleanupCount: 0,
		})
	})
})
