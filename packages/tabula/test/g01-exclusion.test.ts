import type { MemoryDocument, World } from '../src/testing'
import { createTabula } from '../src/testing'
import { NS, holders, leaderName, newWorld, rawHold, roleName, tabulaLocks } from './helpers'

describe('G1 one leader, one owner per role', () => {
	it('two tabs: one holds the leader lock, the other waits in the table', async () => {
		const w = newWorld()
		const a = createTabula({ namespace: NS }, w.document())
		const b = createTabula({ namespace: NS }, w.document())
		await w.settle()
		const ran: string[] = []
		a.leader.run(() => new Promise(() => ran.push('a')))
		b.leader.run(() => new Promise(() => ran.push('b')))
		await w.settle()
		expect(holders(w, leaderName()).length).toBe(1)
		expect(w.lockTable().filter((l) => l.name === leaderName() && !l.held).length).toBe(1)
		expect(ran).toHaveLength(1)
	})

	it('a role has one owner: the second claim is held and names the first owner', async () => {
		const w = newWorld()
		const a = createTabula({ namespace: NS }, w.document())
		const b = createTabula({ namespace: NS }, w.document())
		await w.settle()
		const pa = a.roles.claim('r')
		await w.settle()
		const pb = b.roles.claim('r')
		await w.settle()
		expect((await pa).status).toBe('claimed')
		const rb = await pb
		expect(rb).toMatchObject({
			status: 'held',
			owner: { kind: 'owned', self: false, epochId: a.epochId() },
		})
		expect(holders(w, roleName('r')).length).toBe(1)
	})

	it('simultaneous claims: exactly one wins in every grant order', async () => {
		for (let seed = 1; seed <= 20; seed++) {
			const w = newWorld({ seed })
			const tabs = [1, 2, 3, 4].map(() => createTabula({ namespace: NS }, w.document()))
			await w.settle()
			const results = tabs.map((t) => t.roles.claim('r'))
			await w.settle()
			const statuses = (await Promise.all(results)).map((r) => r.status)
			expect(statuses.filter((s) => s === 'claimed').length, `seed ${seed}`).toBe(1)
			expect(statuses.filter((s) => s === 'held').length).toBe(3)
		}
	})

	it('mixed deployment: a raw 0.5-style holder of the v1 names excludes 1.0', async () => {
		const w = newWorld()
		const old = w.document()
		const t = createTabula({ namespace: NS }, w.document())
		await w.settle()
		const lead = rawHold(old, leaderName())
		const role = rawHold(old, roleName('r'))
		await w.settle()
		let ran = false
		t.leader.run(() => {
			ran = true
		})
		const claim = t.roles.claim('r')
		await w.settle()
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([old])
		expect(ran).toBe(false)
		expect(await claim).toMatchObject({
			status: 'held',
			owner: { kind: 'owned', epochId: null, self: false },
		})
		lead.release()
		role.release()
		await w.settle()
		expect(ran).toBe(true)
		expect(holders(w, roleName('r')).length).toBe(0)
	})

	it('limit: after a steal the old task runs on until it observes its aborted signal', async () => {
		const w = newWorld()
		const doc = w.document()
		const t = createTabula({ namespace: NS }, doc)
		const thief = w.document()
		let signal!: AbortSignal
		t.leader.run((s) => {
			signal = s
			return new Promise(() => {})
		})
		await w.settle()
		expect(holders(w, leaderName())[0]?.doc).toBe(doc)
		void w.steal(thief, leaderName(), () => new Promise(() => {}))
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([thief])
		expect(signal.aborted).toBe(false)
		await w.settle()
		expect(signal.aborted).toBe(true)
		expect(signal.reason).toBe('lost')
	})

	it('limit: destroy() leaves a window where an ignoring task has not seen its signal', async () => {
		const w = newWorld()
		const a = createTabula({ namespace: NS }, w.document())
		let signal!: AbortSignal
		a.leader.run((s) => {
			signal = s
			return new Promise(() => {})
		})
		await w.settle()
		void a.destroy()
		expect(signal.aborted).toBe(true)
		expect(signal.reason).toBe('destroyed')
	})
})

// ---- seeded random schedules ---------------------------------------------------

function prng(seed: number) {
	let a = (seed * 0x9e3779b1) >>> 0 || 1
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = Math.imul(a ^ (a >>> 15), 1 | a)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

interface Sim {
	doc: MemoryDocument
	t: ReturnType<typeof createTabula>
	regs: Array<{ stop(): Promise<void> }>
	handles: Array<{ release(): Promise<void>; signal: AbortSignal; role: string }>
	destroyed: boolean
}
interface TaskRec {
	sim: Sim
	signal: AbortSignal
}

const ROLES = ['a', 'b']
const SEEDS = 60
/** Summed over every seed: proves the random actions do something, not just run. */
const exercised = { tasksRan: 0, claimed: 0, aborted: 0, destroyedOrCrashed: 0 }

describe('G1 seeded random schedules', () => {
	for (let seed = 1; seed <= SEEDS; seed++) {
		it(`seed ${seed}: never two holders, never two live tasks`, async () => {
			const rnd = prng(seed)
			const pick = <X>(xs: X[]) => xs[Math.floor(rnd() * xs.length)] as X
			const w = newWorld({ seed, latency: 1 + Math.floor(rnd() * 3) })
			const sims: Sim[] = []
			const tasks: TaskRec[] = []
			const teardowns: Promise<void>[] = []
			let checks = 0

			const check = (label: string) => {
				checks++
				const names = new Set(tabulaLocks(w).map((l) => l.name))
				for (const name of names) {
					expect(holders(w, name).length, `${label}: holders of ${name}`).toBeLessThanOrEqual(1)
				}
				const live = tasks.filter((r) => !r.signal.aborted && r.sim.doc.state !== 'dead')
				const docs = new Set(live.map((r) => r.sim.doc))
				expect(docs.size, `${label}: tabs with a non-aborted task`).toBeLessThanOrEqual(1)
				// a running task always sits on the lock-table leader lock
				for (const r of live)
					expect(
						holders(w, leaderName()).some((h) => h.doc === r.sim.doc),
						`${label}: running task holds the lock`,
					).toBe(true)
				for (const sim of sims)
					for (const h of sim.handles)
						if (!h.signal.aborted && sim.doc.state !== 'dead')
							expect(
								holders(w, roleName(h.role)).some((x) => x.doc === sim.doc),
								`${label}: live handle holds ${h.role}`,
							).toBe(true)
			}

			const spawn = () => {
				const doc = w.document()
				const t = createTabula(
					{ namespace: NS, freeze: rnd() < 0.5 ? 'release-leader' : 'keep' },
					doc,
				)
				sims.push({ doc, t, regs: [], handles: [], destroyed: false })
			}
			spawn()
			spawn()
			for (let step = 0; step < 70; step++) {
				const usable = sims.filter((s) => s.doc.state !== 'dead' && !s.destroyed)
				const sim = usable.length ? pick(usable) : null
				const op = pick([
					'spawn',
					'run',
					'run',
					'stop',
					'claim',
					'claim',
					'release',
					'destroy',
					'crash',
					'freeze',
					'resume',
					'cache',
					'restore',
					'wait',
					'wait',
					'setHidden',
				])
				const label = `seed ${seed} step ${step} ${op}`
				if (op === 'spawn' && sims.length < 7) spawn()
				else if (sim) {
					const state = sim.doc.state
					if (op === 'run' && state !== 'cached') {
						const mode = pick(['settle', 'ignore', 'late'])
						sim.regs.push(
							sim.t.leader.run((signal) => {
								tasks.push({ sim, signal })
								if (mode === 'ignore') return new Promise(() => {})
								return new Promise<void>((resolve) =>
									signal.addEventListener('abort', () =>
										mode === 'settle' ? resolve() : void sim.doc.runtime.setTimeout(resolve, 30),
									),
								)
							}),
						)
					} else if (op === 'stop') void sim.regs.pop()?.stop()
					else if (op === 'claim' && state === 'active') {
						const role = pick(ROLES)
						void sim.t.roles.claim(role).then((r) => {
							if (r.status === 'claimed') {
								exercised.claimed++
								sim.handles.push({ role, release: r.handle.release, signal: r.handle.signal })
							}
						})
					} else if (op === 'release') void sim.handles.pop()?.release()
					else if (op === 'destroy' && state !== 'cached') {
						exercised.destroyedOrCrashed++
						sim.destroyed = true
						teardowns.push(sim.t.destroy())
					} else if (op === 'crash') {
						exercised.destroyedOrCrashed++
						sim.doc.crash()
					} else if (op === 'freeze') sim.doc.freeze()
					else if (op === 'resume') sim.doc.resume()
					else if (op === 'cache') await sim.doc.enterCache()
					else if (op === 'restore') sim.doc.restore()
					else if (op === 'setHidden') sim.doc.setHidden(!sim.doc.hidden)
				}
				check(`${label} (sync)`)
				const n = 1 + Math.floor(rnd() * 6)
				for (let i = 0; i < n; i++) {
					await w.advance(op === 'wait' ? 1 + Math.floor(rnd() * 120) : 1)
					check(`${label} +${i}`)
				}
			}
			// wind down: every live tab is resumed and destroyed, every cached tab restored
			for (const sim of sims) {
				sim.doc.resume()
				sim.doc.restore()
			}
			await w.settle(2000)
			check('before wind down')
			for (const sim of sims)
				if (!sim.destroyed && sim.doc.state === 'active') {
					sim.destroyed = true
					teardowns.push(sim.t.destroy())
				}
			await w.settle(5000)
			await Promise.all(teardowns)
			expect(w.errors, 'no internal error').toEqual([])
			expect(
				tabulaLocks(w).map((l) => `${l.name}:${l.held}`),
				'no lock left once every tab is destroyed, crashed or evicted',
			).toEqual([])
			expect(checks).toBeGreaterThan(100)
			exercised.tasksRan += tasks.length
			exercised.aborted += tasks.filter((r) => r.signal.aborted).length
		})
	}

	it('the schedules exercise the system: tasks ran, roles were claimed, aborts and teardowns happened', () => {
		expect(exercised.tasksRan, 'leader tasks that ran').toBeGreaterThan(0)
		expect(exercised.claimed, 'roles claimed').toBeGreaterThan(0)
		expect(exercised.aborted, 'task signals aborted').toBeGreaterThan(0)
		expect(exercised.destroyedOrCrashed, 'destroys or crashes').toBeGreaterThan(0)
	})
})

void (null as unknown as World)
