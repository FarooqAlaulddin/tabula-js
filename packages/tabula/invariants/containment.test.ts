import { expect } from 'vitest'
import { invariant } from './invariant'

invariant(
	'D1',
	'an invalid call made before ready does not drop the valid calls queued after it',
	async (a) => {
		const B = await a.tab()
		const seen = B.recordApp(['k1', 'k2'])
		const A = await a.tab({ awaitReady: false })
		expect(A.healthy()).toBe(false)
		A.sendApp('k1', 1)
		A.sendInvalid()
		A.sendApp('k2', 2)
		await a.advance(3000)
		return seen.join() === 'k1,k2' && A.healthy()
			? null
			: `peer received [${seen.join(',')}] of [k1,k2]; sender usable: ${A.healthy()}`
	},
	/peer received \[k1\] of \[k1,k2\]; sender usable: false/,
)

invariant(
	'M2',
	'a throwing app listener does not stop core handling: still usable, still leader, still lists peers',
	async (a) => {
		const A = await a.tab({ throwingListeners: true })
		A.joinLeaderElection()
		await a.advance(1000)
		const B = await a.tab()
		await a.advance(2000)
		const problems: string[] = []
		if (!A.healthy()) problems.push('instance is no longer usable')
		if (!A.isLeader()) problems.push('it is not leader')
		if (!A.members()?.includes(B.id()))
			problems.push(`it does not list B (${JSON.stringify(A.members())})`)
		return problems.length === 0 ? null : `after throwing listeners: ${problems.join('; ')}`
	},
	/after throwing listeners: instance is no longer usable/,
)

invariant(
	'M6',
	'calls run in the order the app made them, also a call issued by a listener during the flush',
	async (a) => {
		const B = await a.tab()
		const seen = B.recordApp(['a', 'b', 'c'])
		const A = await a.tab({ awaitReady: false })
		expect(A.healthy()).toBe(false)
		A.whenFlushing('a', () => A.sendApp('c', 3))
		A.sendApp('a', 1)
		A.sendApp('b', 2)
		await a.advance(3000)
		expect([...seen].sort(), 'all three updates arrived').toEqual(['a', 'b', 'c'])
		return seen.join() === 'a,b,c'
			? null
			: `peer received the updates in the order ${seen.join(',')}`
	},
	/order a,c,b/,
)

invariant(
	'N1',
	'mutating a value returned by a read does not change what later reads return',
	async (a) => {
		const A = await a.tab()
		const { before, after } = await a.mutateReads(A, 'values')
		expect(before).toBeTruthy()
		return before === after
			? null
			: `read returned ${before}, then ${after} after a caller mutated it`
	},
	/read returned/,
)

invariant(
	'N5',
	'mutating a member or owner object returned by a read does not change later reads',
	async (a) => {
		const A = await a.tab()
		const { before, after } = await a.mutateReads(A, 'members')
		expect(before).toBeTruthy()
		return before === after
			? null
			: `read returned ${before}, then ${after} after a caller mutated it`
	},
	/read returned/,
)

invariant(
	'N2',
	'peers that receive the same app updates in different orders agree on the set of keys',
	async (a) => {
		const result = await a.keyAdmission()
		// 1.0: the core has no key-capped shared state, so admission cannot depend on arrival order.
		return !result.stateSurface || result.setsAgree === true ? null : result.detail
	},
	/only on 1: k0; only on 2: k1024/,
)
