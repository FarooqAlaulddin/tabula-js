import { NS, leaderName, newWorld, roleName, tracked } from './helpers'

type T = ReturnType<typeof tracked>

/**
 * Every read of this epoch reflects its own locks, for leader, role and membership. Right after
 * a resume (`resuming`) every read may still be unknown, all together, until the next snapshot.
 */
function expectOwnLocks(tab: T, roles: string[], label: string, resuming = false) {
	const { t, held } = tab
	if (t.status() !== 'active' && t.status() !== 'frozen') return
	if (tab.doc.state === 'frozen' || (resuming && t.members.list() === null)) {
		expect(t.leader.owner(), `${label}: frozen leader`).toEqual({ kind: 'unknown' })
		expect(t.members.list(), `${label}: frozen members`).toBeNull()
		for (const role of roles)
			expect(t.roles.owner(role), `${label}: frozen role ${role}`).toEqual({ kind: 'unknown' })
		return
	}
	const lead = held.has(leaderName())
	const owner = t.leader.owner()
	expect(owner.kind === 'owned' && owner.self, `${label}: leader self`).toBe(lead)
	if (lead) expect(owner).toMatchObject({ kind: 'owned', self: true, epochId: t.epochId() })
	const members = t.members.list()
	const me = members?.find((m) => m.self)
	expect(me, `${label}: membership`).toBeDefined()
	expect(me?.epochId).toBe(t.epochId())
	expect(me?.isLeader, `${label}: member isLeader`).toBe(lead)
	for (const role of roles) {
		const has = held.has(roleName(role))
		const o = t.roles.owner(role)
		expect(o.kind === 'owned' && o.self, `${label}: role ${role} self`).toBe(has)
		expect(me?.roles.includes(role), `${label}: member roles ${role}`).toBe(has)
	}
}

describe('regression: leader reads itself after its own grant (lane 2 scenario 13)', () => {
	it('the leader owner is self right after the grant, and vacant right after the release', async () => {
		const w = newWorld()
		const a = tracked(w)
		const b = tracked(w)
		await w.settle()
		const changes: unknown[] = []
		a.t.leader.on('change', (o) => changes.push(o))
		expect(a.t.leader.owner()).toEqual({ kind: 'vacant' })
		const reg = a.t.leader.run(() => new Promise(() => {}))
		// advance only to the grant itself: no backstop, no lifecycle event
		await w.advance(2)
		expect(a.held.has(leaderName())).toBe(true)
		expect(a.t.leader.owner()).toEqual({ kind: 'owned', epochId: a.t.epochId(), self: true })
		expect(a.t.members.list()?.find((m) => m.self)?.isLeader).toBe(true)
		expect(changes).toEqual([{ kind: 'owned', epochId: a.t.epochId(), self: true }])
		await w.settle()
		expect(b.t.leader.owner()).toMatchObject({ kind: 'owned', self: false, epochId: a.t.epochId() })
		void reg
		await a.t.destroy()
	})

	it('a releasing leader reads vacant without waiting for the backstop', async () => {
		const w = newWorld()
		const a = tracked(w)
		await w.settle()
		const reg = a.t.leader.run((s) => new Promise((r) => s.addEventListener('abort', () => r(0))))
		await w.settle(1000)
		expect(a.held.has(leaderName())).toBe(true)
		const stopping = reg.stop()
		await w.advance(1)
		await stopping
		expect(a.held.has(leaderName())).toBe(false)
		expect(a.t.leader.owner()).toEqual({ kind: 'vacant' })
		expect(a.t.members.list()?.find((m) => m.self)?.isLeader).toBe(false)
	})
})

describe("local overlay: reads reflect this epoch's own grants and releases", () => {
	const ROLES = ['r1', 'r2']
	for (let seed = 1; seed <= 40; seed++) {
		it(`seed ${seed}`, async () => {
			let state = (seed * 2654435761) >>> 0 || 1
			const rnd = () => {
				state ^= state << 13
				state ^= state >>> 17
				state ^= state << 5
				return (state >>> 0) / 4294967296
			}
			const pick = <X>(xs: X[]) => xs[Math.floor(rnd() * xs.length)] as X
			const w = newWorld({ seed })
			const tabs: T[] = [
				tracked(w, { freeze: 'release-leader' }),
				tracked(w),
				tracked(w, { freeze: 'release-leader' }),
			]
			const regs = new Map<T, Array<{ stop(): Promise<void> }>>()
			const handles = new Map<T, Array<{ release(): Promise<void> }>>()
			const resumedAt = new Map<T, number>()
			const check = (label: string) => {
				for (const [i, tab] of tabs.entries())
					expectOwnLocks(
						tab,
						ROLES,
						`seed ${seed} tab ${i} ${label}`,
						w.now - (resumedAt.get(tab) ?? Number.NEGATIVE_INFINITY) <= 20,
					)
			}
			await w.settle()
			check('start')
			for (let step = 0; step < 40; step++) {
				const tab = pick(tabs)
				const op = pick([
					'run',
					'stop',
					'claim',
					'release',
					'freeze',
					'resume',
					'cache',
					'restore',
					'wait',
				])
				const label = `step ${step} ${op}`
				if (op === 'run' && tab.t.status() !== 'destroyed')
					regs.set(tab, [
						...(regs.get(tab) ?? []),
						tab.t.leader.run((s) => new Promise((r) => s.addEventListener('abort', () => r(0)))),
					])
				if (op === 'stop') void regs.get(tab)?.pop()?.stop()
				if (op === 'claim' && tab.doc.state === 'active') {
					const role = pick(ROLES)
					void tab.t.roles.claim(role).then((r) => {
						if (r.status === 'claimed') handles.set(tab, [...(handles.get(tab) ?? []), r.handle])
					})
				}
				if (op === 'release') {
					const handle = handles.get(tab)?.pop() as
						| { role: string; release(): Promise<void> }
						| undefined
					void handle?.release()
					// synchronously: a role this epoch released never reads as self
					if (handle && tab.t.status() === 'active') {
						const o = tab.t.roles.owner(handle.role)
						expect(o.kind === 'owned' && o.self, `${label}: released role`).toBe(false)
					}
				}
				if (op === 'freeze') {
					const had =
						tab.t.status() === 'active' && tab.doc.state === 'active' && tab.t.leader.owner()
					tab.doc.freeze()
					if (had && tab.doc.state === 'frozen')
						expect(tab.t.leader.owner(), `${label}: frozen leader`).toEqual({ kind: 'unknown' })
				}
				if (op === 'resume' && tab.doc.state === 'frozen') {
					tab.doc.resume()
					resumedAt.set(tab, w.now)
				}
				if (op === 'cache') await tab.doc.enterCache()
				if (op === 'restore') tab.doc.restore()
				await w.advance(0)
				check(label)
				for (let i = 0; i < 4; i++) {
					await w.advance(1)
					check(`${label} +${i + 1}`)
				}
				await w.advance(Math.floor(rnd() * 40))
				check(`${label} after wait`)
			}
		})
	}
})

void NS
