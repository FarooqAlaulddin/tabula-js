import { createTabulaOn } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	claimed,
	codeOf,
	gatedQuery,
	holders,
	leaderName,
	locksOf,
	memberName,
	mount,
	mountActive,
	newWorld,
	pendingOn,
	rawPort,
	roleName,
	run,
	spied,
	tabulaLocks,
} from './helpers'

const neverSettles = () => new Promise<void>(() => {})
const onAbort = (signal: AbortSignal) =>
	new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))

describe('G9 one lifetime per epoch', () => {
	it('a restore starts a new epoch, emits restored, ends handles and tasks with suspended', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const handle = await claimed(w, t, 'r')
		let signal!: AbortSignal
		t.leader.run((s) => {
			signal = s
			return onAbort(s)
		})
		await w.settle()
		const first = t.epochId()
		let restored = 0
		t.on('restored', () => restored++)
		expect(signal.aborted).toBe(false)
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		expect(handle.reason).toBe('suspended')
		expect(handle.signal.reason).toBe('suspended')
		expect(signal.reason).toBe('suspended')
		expect(t.epochId()).toBeNull()
		expect(doc.restore()).toBe(true)
		await w.settle()
		expect(t.epochId()).not.toBe(first)
		expect(t.epochId()).toBeTruthy()
		expect(restored).toBe(1)
	})

	it('roles are not re-claimed; registrations rejoin the queue with a fresh claimId', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		await claimed(w, t, 'r')
		const leases: string[] = []
		t.leader.run((s, lease) => {
			leases.push(lease.claimId)
			return onAbort(s)
		})
		await w.settle()
		await doc.enterCache()
		expect(locksOf(w, doc)).toEqual([])
		expect(doc.restore()).toBe(true)
		await w.settle()
		expect(holders(w, roleName('r'))).toEqual([])
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
		expect(leases).toHaveLength(2)
		expect(leases[1]).not.toBe(leases[0])
	})

	it('a task whose previous invocation has not settled is not started again until it does', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		let starts = 0
		let finish!: () => void
		t.leader.run(() => {
			starts++
			return new Promise<void>((r) => {
				finish = r
			})
		})
		await w.settle()
		expect(starts).toBe(1)
		await doc.enterCache()
		expect(doc.restore()).toBe(true)
		await w.settle()
		expect(starts).toBe(1)
		expect(holders(w, leaderName())).toEqual([])
		expect(pendingOn(w, leaderName())).toEqual([])
		finish()
		await w.settle()
		expect(starts).toBe(2)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
	})

	it('nothing of the old epoch acts in the new one: timers, channel and focus-requests', async () => {
		const w = newWorld()
		const doc = w.document()
		const { runtime, gate } = gatedQuery(doc)
		const t = createTabulaOn(runtime, { namespace: NS })
		await w.settle()
		const other = await mountActive(w)
		const raw = rawPort(w.document())
		const handle = await claimed(w, t, 'r')
		await w.settle()
		const old = t.epochId() as string
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		expect(w.ports.get(`tabula-js:v2:${NS}`)?.size, 'the old port is closed').toBe(2)
		expect(doc.restore()).toBe(true)
		await w.settle()
		let focus = 0
		handle.on('focus-request', () => focus++)
		const c1 = gate.calls
		await w.advance(60_000)
		const perMinute = gate.calls - c1
		expect(perMinute, 'one backstop timer per epoch, not two').toBe(4)
		// a focus-request addressed to the old epoch id is ignored
		const hostile = rawPort(w.document())
		hostile.port.post({ k: 'f', r: 'r', to: old })
		await w.settle()
		expect(focus).toBe(0)
		void other
		void raw
	})

	it('a pagehide that is not persisted ends the instance for good', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		await doc.close()
		expect(t.status()).toBe('destroyed')
		expect(doc.restore()).toBe(false)
	})
})

describe('G10 Tabula keeps nothing into the bfcache', () => {
	for (const profile of ['chrome-158', 'chromium-145', 'unknown'] as const) {
		it(`${profile}: every lock released, every request withdrawn, the channel closed; the page is not evicted`, async () => {
			for (let seed = 1; seed <= 8; seed++) {
				const w = newWorld({ profile, seed })
				const a = await mountActive(w)
				const b = await mountActive(w)
				await claimed(w, a.t, 'r')
				a.t.leader.run(neverSettles)
				let bRan = false
				b.t.leader.run(() => {
					bRan = true
				})
				await w.settle()
				expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
				expect(w.holds(a.doc)).toBe(true)
				expect(
					w.lockTable().filter((l) => l.doc === a.doc && !l.held).length,
					'pending watchers',
				).toBeGreaterThan(0)
				expect(bRan).toBe(false)
				await a.doc.enterCache()
				expect(a.doc.state, `${profile} seed ${seed}`).toBe('cached')
				expect(locksOf(w, a.doc)).toEqual([])
				expect([...(w.ports.get(`tabula-js:v2:${NS}`) ?? [])].some((p) => p.doc === a.doc)).toBe(
					false,
				)
				// peers keep talking and querying: the cached page is not evicted
				b.t.channel.send('x', 1)
				b.doc.fire('focus')
				await w.settle()
				expect(a.doc.state).toBe('cached')
				expect(a.doc.restore()).toBe(true)
			}
		})
	}

	it('a waiter is granted when the cached leader released', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.t.leader.run(neverSettles)
		await w.settle()
		let bRan = false
		b.t.leader.run(() => {
			bRan = true
		})
		await w.settle()
		expect(bRan).toBe(false)
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		await w.settle()
		expect(bRan).toBe(true)
	})
})

describe('G11 freeze', () => {
	it('keep: a frozen tab keeps every lock, so no successor is granted', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		let signal!: AbortSignal
		a.t.leader.run((s) => {
			signal = s
			return neverSettles()
		})
		await claimed(w, a.t, 'r')
		let bRan = false
		b.t.leader.run(() => {
			bRan = true
		})
		await w.settle()
		const before = locksOf(w, a.doc).filter((l) => l.held).length
		expect(before).toBeGreaterThanOrEqual(3)
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		await w.settle(60_000)
		expect(locksOf(w, a.doc).filter((l) => l.held).length).toBe(before)
		expect(signal.aborted).toBe(false)
		expect(bRan).toBe(false)
	})

	it('release-leader: the lock is released in the freeze listener, tasks abort with frozen, a successor is granted', async () => {
		const w = newWorld()
		const a = await mountActive(w, { freeze: 'release-leader' })
		const b = await mountActive(w)
		let signal!: AbortSignal
		a.t.leader.run((s) => {
			signal = s
			return neverSettles()
		})
		const handle = await claimed(w, a.t, 'r')
		let bRan = false
		b.t.leader.run(() => {
			bRan = true
		})
		await w.settle()
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		expect(signal.reason).toBe('frozen')
		await w.advance(0)
		expect(holders(w, leaderName()).map((h) => h.doc)).not.toContain(a.doc)
		// the role is kept: only the leader lock is released
		expect(handle.reason).toBeNull()
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([a.doc])
		await w.settle()
		expect(bRan).toBe(true)
	})

	it('release-leader: a pending leader request is withdrawn too, and rejoins at resume', async () => {
		const w = newWorld()
		const b = await mountActive(w)
		b.t.leader.run(neverSettles)
		await w.settle()
		const a = await mountActive(w, { freeze: 'release-leader' })
		let ran = 0
		let lease: string[] = []
		a.t.leader.run((s, l) => {
			ran++
			lease.push(l.claimId)
			return onAbort(s)
		})
		await w.settle()
		expect(pendingOn(w, leaderName()).map((p) => p.doc)).toEqual([a.doc])
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		await w.advance(0)
		expect(pendingOn(w, leaderName())).toEqual([])
		await b.t.destroy()
		await w.settle()
		expect(holders(w, leaderName())).toEqual([])
		expect(ran).toBe(0)
		a.doc.resume()
		await w.settle()
		expect(ran).toBe(1)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
		lease = []
	})

	it('release-leader limit: after resume the old task can overlap its successor until it sees its signal', async () => {
		const w = newWorld()
		const a = await mountActive(w, { freeze: 'release-leader' })
		const b = await mountActive(w)
		let aStarts = 0
		a.t.leader.run(() => {
			aStarts++
			return neverSettles()
		})
		let bRan = false
		b.t.leader.run(() => {
			bRan = true
		})
		await w.settle()
		a.doc.freeze()
		await w.settle()
		expect(bRan).toBe(true)
		a.doc.resume()
		await w.settle()
		expect(aStarts, 'the unsettled old invocation is not started a second time').toBe(1)
	})

	it('while frozen: no query and no lock request, claim and open are not-ready', async () => {
		const w = newWorld()
		const doc = w.document()
		const { runtime, gate } = gatedQuery(doc)
		const requests: string[] = []
		const base = runtime.locks.request
		runtime.locks.request = ((n: string, o: any, c: any) => {
			requests.push(n)
			return base(n, o, c)
		}) as any
		const t = createTabulaOn(runtime, { namespace: NS, freeze: 'release-leader' })
		await w.settle()
		const b = await mountActive(w)
		await w.settle()
		doc.freeze()
		expect(doc.state).toBe('frozen')
		const q = gate.calls
		const r = requests.length
		t.leader.run(() => neverSettles())
		b.t.channel.send('x', 1)
		b.t.roles.claim('r')
		const c = await mountActive(w)
		await w.settle(60_000)
		expect(gate.calls).toBe(q)
		expect(requests.length).toBe(r)
		await expect(t.roles.claim('r')).resolves.toEqual({ status: 'not-ready' })
		await expect(doc.gesture(() => t.roles.open('r', 'https://app.test/'))).resolves.toEqual({
			status: 'not-ready',
		})
		doc.resume()
		await w.settle()
		expect(gate.calls).toBeGreaterThan(q)
		expect(t.members.list()?.map((m) => m.epochId)).toContain(c.t.epochId())
	})

	it('app messages reach listeners while frozen; claim and open are not-ready inside; send and announce work', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const inside: unknown[] = []
		a.t.channel.on('ping', async () => {
			inside.push(await a.t.roles.claim('r'))
			inside.push(await a.doc.gesture(() => a.t.roles.open('r', 'https://app.test/')))
			inside.push(a.t.channel.send('pong', 1))
			a.t.members.announce('frozen')
			inside.push('ok')
		})
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		b.t.channel.send('ping', 1)
		await w.settle()
		expect(inside).toEqual([{ status: 'not-ready' }, { status: 'not-ready' }, 'sent', 'ok'])
	})
})

describe('G13 teardown leaves no lock', () => {
	it('destroy withdraws pending requests and aborts signals synchronously, then releases role and leader before membership', async () => {
		const w = newWorld()
		const doc = w.document()
		const order: string[] = []
		const base = doc.runtime.locks!
		const runtime = {
			...doc.runtime,
			locks: {
				query: () => base.query(),
				request: (name: string, o: any, cb: any) =>
					base.request(name, o, (lock: any) => {
						const r = cb(lock)
						return lock ? Promise.resolve(r).then(() => void order.push(name)) : r
					}),
			},
		}
		const t = createTabulaOn(runtime as any, { namespace: NS })
		const b = await mountActive(w)
		await w.settle()
		const handle = await claimed(w, t, 'r')
		let signal!: AbortSignal
		t.leader.run((s) => {
			signal = s
			return neverSettles()
		})
		await w.settle()
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
		const watchers = w.lockTable().filter((l) => l.doc === doc && !l.held)
		expect(watchers.length).toBeGreaterThan(0)
		const own = memberName(t.epochId() as string)
		const d = t.destroy()
		expect(w.lockTable().filter((l) => l.doc === doc && !l.held)).toEqual([])
		expect(handle.reason).toBe('destroyed')
		expect(signal.reason).toBe('destroyed')
		await w.settle()
		await d
		expect(locksOf(w, doc)).toEqual([])
		const idx = (n: string) => order.indexOf(n)
		const member = idx(own)
		expect(member).toBeGreaterThanOrEqual(0)
		expect(idx(roleName('r'))).toBeGreaterThanOrEqual(0)
		expect(idx(roleName('r'))).toBeLessThan(member)
		expect(idx(leaderName())).toBeLessThan(member)
		void b
	})

	it('a lock granted after teardown began is released at once and its task never runs', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.t.leader.run(neverSettles)
		await w.settle()
		let ran = false
		b.t.leader.run(() => {
			ran = true
		})
		await w.settle()
		expect(ran).toBe(false)
		await a.t.destroy()
		const mine = holders(w, leaderName())
		expect(
			mine.map((h) => h.doc),
			'b was granted in the table, callback not yet run',
		).toEqual([b.doc])
		expect(ran).toBe(false)
		const d = b.t.destroy()
		await w.settle()
		await d
		expect(ran).toBe(false)
		expect(holders(w, leaderName())).toEqual([])
		expect(locksOf(w, b.doc)).toEqual([])
	})

	it('destroy settles only when every lock is released or withdrawn', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		await claimed(w, a.t, 'r')
		a.t.leader.run(neverSettles)
		await w.settle()
		let done = false
		const d = a.t.destroy().then(() => {
			done = true
		})
		await w.settle()
		await d
		expect(done).toBe(true)
		expect(tabulaLocks(w)).toEqual([])
	})

	it('destroy keeps the channel open until the locks are released, then sends a final nudge and closes it', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const spy = rawPort(w.document())
		await w.settle()
		const before = spy.seen.length
		const d = a.t.destroy()
		expect(w.ports.get(`tabula-js:v2:${NS}`)?.size).toBe(2)
		await w.settle()
		await d
		expect(spy.seen.slice(before).filter((m) => m.k === 'n').length).toBe(1)
		expect(w.ports.get(`tabula-js:v2:${NS}`)?.size).toBe(1)
	})

	it('pagehide closes the channel synchronously and sends no release nudge', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const spy = rawPort(w.document())
		await claimed(w, a.t, 'r')
		await w.settle()
		const before = spy.seen.length
		const closing = a.doc.close()
		expect(w.ports.get(`tabula-js:v2:${NS}`)?.size).toBe(1)
		await closing
		await w.settle()
		expect(spy.seen.slice(before)).toEqual([])
		expect(tabulaLocks(w)).toEqual([])
	})

	it('destroy at every await point of startup leaves nothing', async () => {
		for (let step = 0; step < 12; step++) {
			const w = newWorld({ seed: step + 1 })
			await mountActive(w)
			const { t } = mount(w)
			t.leader.run(neverSettles)
			for (let i = 0; i < step; i++) await w.advance(1)
			const d = t.destroy()
			await w.settle()
			await d
			expect(t.status()).toBe('destroyed')
			expect(
				tabulaLocks(w).filter(
					(l) => l.doc.clientId !== w.documents.values().next().value?.clientId,
				),
				`step ${step}`,
			).toEqual([])
		}
	})
})

describe('G14 one instance per namespace per realm', () => {
	it('a second live instance in the same document throws duplicate', async () => {
		const w = newWorld()
		const { doc } = await mountActive(w)
		expect(codeOf(() => createTabula({ namespace: NS }, doc))).toBe('duplicate')
		expect(codeOf(() => createTabula({ namespace: 'other' }, doc))).toBeUndefined()
	})

	it('another document is another realm', async () => {
		const w = newWorld()
		await mountActive(w)
		expect(codeOf(() => createTabula({ namespace: NS }, w.document()))).toBeUndefined()
	})

	it('after destroy() a new instance may be created and the registry entry goes away', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const d = t.destroy()
		expect(codeOf(() => createTabula({ namespace: NS }, doc))).toBeUndefined()
		await w.settle()
		await d
		expect(doc.runtime.registry().get(NS)).toBeDefined()
	})

	it('teardowns chain: t3 starts only after t1 and t2 finished', async () => {
		const w = newWorld()
		const doc = w.document()
		const log: string[] = []
		let slow!: () => void
		const slowGate = new Promise<void>((r) => {
			slow = r
		})
		const base = doc.runtime.locks!
		const mk = (tag: string, delay: Promise<void> | null) =>
			({
				...doc.runtime,
				locks: {
					query: () => base.query(),
					request: (name: string, o: any, cb: any) => {
						if (name.includes(':t:') && o.mode !== 'shared' && !name.endsWith('probe'))
							log.push(`start ${tag}`)
						const p = base.request(name, o, cb)
						return name.includes(':t:') && o.mode !== 'shared' && !name.endsWith('probe') && delay
							? p.then(async (v) => {
									await delay
									log.push(`end ${tag}`)
									return v
								})
							: p.then((v) => {
									if (name.includes(':t:') && o.mode !== 'shared' && !name.endsWith('probe'))
										log.push(`end ${tag}`)
									return v
								})
					},
				},
			}) as any
		const t1 = createTabulaOn(mk('t1', slowGate), { namespace: NS })
		await w.settle()
		expect(t1.status()).toBe('active')
		const d1 = t1.destroy()
		const t2 = createTabulaOn(mk('t2', null), { namespace: NS })
		const d2 = t2.destroy()
		const t3 = createTabulaOn(mk('t3', null), { namespace: NS })
		await w.settle()
		expect(t3.status(), 'still behind the earlier teardowns').toBe('initializing')
		expect(log).toEqual(['start t1'])
		slow()
		await w.settle()
		await d1
		await d2
		expect(t3.status()).toBe('active')
		expect(log.indexOf('end t1')).toBeLessThan(log.indexOf('start t3'))
		const ids = new Set(log.filter((l) => l.startsWith('start')))
		expect(ids.has('start t3')).toBe(true)
		await t3.destroy()
		await w.settle()
	})

	it('destroy is idempotent and returns the same teardown', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const a = t.destroy()
		const b = t.destroy()
		expect(a).toBe(b)
		await w.settle()
		await a
	})
})

void memberName
void spied
void run
