import { expect } from 'vitest'
import { invariant } from './invariant'

const list = (ids: string[] | null) => JSON.stringify(ids)

invariant(
	'M1',
	'a hidden tab that keeps its document is never dropped from the member list by peers',
	async (a) => {
		const A = await a.tab()
		const B = await a.tab()
		expect(A.members()).toContain(B.id())
		B.hide()
		expect(B.isHidden()).toBe(true)
		const start = a.now()
		await a.advance(6 * 60_000)
		expect(a.now() - start).toBeGreaterThan(15_000)
		expect(B.isHidden()).toBe(true)
		const seen = A.members()
		return seen?.includes(B.id())
			? null
			: `after ${(a.now() - start) / 1000} s hidden, A lists ${list(seen)} without B ${B.id()}`
	},
	/without B/,
)

invariant(
	'D3',
	'after a forward clock jump of 1 h, peers still list each other',
	async (a) => {
		const A = await a.tab()
		const B = await a.tab()
		expect(A.members()).toContain(B.id())
		expect(B.members()).toContain(A.id())
		const before = a.now()
		a.jumpClock(3_600_000)
		expect(a.now() - before).toBeGreaterThanOrEqual(3_600_000)
		await a.advance(30_000)
		const fromA = A.members()
		const fromB = B.members()
		return fromA?.includes(B.id()) && fromB?.includes(A.id())
			? null
			: `A lists ${list(fromA)}, B lists ${list(fromB)}; ids A=${A.id()} B=${B.id()}`
	},
	/A lists/,
)

invariant(
	'D8',
	'a leader whose document is frozen, under the release-leader policy, lets another tab lead',
	async (a) => {
		const A = await a.tab({ freeze: 'release-leader' })
		A.joinLeaderElection()
		await a.advance(1000)
		const B = await a.tab({ freeze: 'release-leader' })
		B.joinLeaderElection()
		await a.advance(1000)
		expect(A.isLeader()).toBe(true)
		expect(B.isLeader()).toBe(false)
		A.freeze()
		expect(A.isFrozen()).toBe(true)
		await a.advance(30_000)
		return B.isLeader() ? null : `30 s after A froze, B is not leader (A leader id ${A.id()})`
	},
	/B is not leader/,
)
