import { createTabulaOn } from '../src/core'
import {
	NS,
	claimed,
	gatedQuery,
	holders,
	ids,
	leaderName,
	memberName,
	mount,
	mountActive,
	newWorld,
	rawPort,
	roleName,
	run,
	statuses,
} from './helpers'

describe('G2 never faked', () => {
	it('no Web Locks: locks unsupported, every call degrades and nothing throws', async () => {
		const w = newWorld()
		const { t, doc } = mount(w, {}, { locks: false })
		await w.settle()
		expect(t.status()).toBe('active')
		expect(await t.ready).toEqual({
			locks: 'unsupported',
			query: 'unsupported',
			channel: 'supported',
		})
		await expect(t.roles.claim('r')).resolves.toEqual({ status: 'unsupported' })
		const reg = t.leader.run(() => 1)
		await expect(reg.done).resolves.toEqual({ reason: 'unsupported' })
		await expect(doc.gesture(() => t.roles.open('r', 'https://app.test/'))).resolves.toEqual({
			status: 'unsupported',
		})
		expect(t.leader.owner()).toEqual({ kind: 'unknown' })
		expect(t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(t.members.list()).toBeNull()
	})

	it('request() throwing in the probe (opaque-origin iframe) is unsupported, not an error', async () => {
		const w = newWorld()
		const doc = w.document()
		const boom = () => {
			throw new DOMException('denied', 'SecurityError')
		}
		const runtime = {
			...doc.runtime,
			locks: { request: boom, query: () => Promise.reject(new Error('x')) },
		}
		const t = createTabulaOn(runtime as any, { namespace: NS })
		await w.settle()
		expect(t.status()).toBe('active')
		expect(t.capabilities()).toMatchObject({ locks: 'unsupported', query: 'unsupported' })
		await expect(t.roles.claim('r')).resolves.toEqual({ status: 'unsupported' })
		expect(t.members.list()).toBeNull()
		expect(w.errors).toEqual([])
	})

	it('query() throwing alone: locks supported, exclusion works, observation unknown', async () => {
		const w = newWorld()
		const { t } = mount(w, {}, { query: false })
		const other = mount(w, {}, { query: false })
		await w.settle()
		expect(t.capabilities()).toMatchObject({ locks: 'supported', query: 'unsupported' })
		const a = await run(w, () => t.roles.claim('r'))
		const b = await run(w, () => other.t.roles.claim('r'))
		expect(a.status).toBe('claimed')
		expect(b).toEqual({ status: 'held', owner: { kind: 'unknown' } })
		expect(holders(w, roleName('r')).length).toBe(1)
		expect(t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(t.members.list()).toBeNull()
		let ran = 0
		t.leader.run(() => new Promise(() => ran++))
		await w.settle()
		expect(ran).toBe(1)
	})

	it('no BroadcastChannel is reported, and send says unsupported', async () => {
		const w = newWorld()
		const { t } = mount(w, {}, { channel: false })
		await w.settle()
		expect(t.capabilities()).toMatchObject({ channel: 'unsupported', locks: 'supported' })
		expect(t.channel.send('x', 1)).toBe('unsupported')
	})
})

describe('G3 no heartbeats', () => {
	it('a tab hidden for 10 minutes stays a member, and nobody posts anything', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const spy = rawPort(w.document())
		await w.settle()
		a.doc.setHidden(true)
		expect(a.doc.hidden).toBe(true)
		await w.settle()
		const quiet = spy.seen.length
		const before = holders(w, memberName(a.t.epochId() as string)).length
		expect(before).toBe(1)
		for (let i = 0; i < 10; i++) await w.advance(60_000)
		expect(a.doc.hidden).toBe(true)
		expect(holders(w, memberName(a.t.epochId() as string)).length).toBe(1)
		expect(ids(b.t)).toEqual([a.t.epochId(), b.t.epochId()].sort())
		expect(ids(a.t)).toEqual([a.t.epochId(), b.t.epochId()].sort())
		expect(spy.seen.length, 'no message in ten idle minutes').toBe(quiet)
	})

	it('a frozen tab stays listed for ten minutes (keep)', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		for (let i = 0; i < 10; i++) await w.advance(60_000)
		expect(a.doc.state).toBe('frozen')
		expect(ids(b.t)).toContain(a.t.epochId())
		expect(holders(w, memberName(a.t.epochId() as string)).length).toBe(1)
	})

	it('throttled timers do not matter: membership is read from the lock table', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { hidden: true })
		const b = await mountActive(w)
		await w.advance(400_000)
		expect(a.doc.hidden).toBe(true)
		expect(ids(a.t)).toEqual([a.t.epochId(), b.t.epochId()].sort())
	})
})

describe('G4 departure is discovered, not timed out', () => {
	it('close: the peer drops the member through its watcher, with the channel off too', async () => {
		for (const channel of [true, false]) {
			const w = newWorld()
			const a = await mountActive(w, {}, { channel })
			const b = await mountActive(w, {}, { channel })
			await w.settle()
			a.doc.fire('focus')
			b.doc.fire('focus')
			await w.settle()
			expect(ids(b.t), `channel ${channel}`).toContain(a.t.epochId())
			const gone = a.t.epochId()
			await a.doc.close()
			expect(a.doc.state).toBe('dead')
			await w.advance(10)
			expect(ids(b.t)).not.toContain(gone)
		}
	})

	it('every member is watched: n tabs hold n*(n-1) pending shared requests', async () => {
		const w = newWorld()
		const n = 8
		const tabs = []
		for (let i = 0; i < n; i++) tabs.push(await mountActive(w))
		await w.settle()
		const shared = w
			.lockTable()
			.filter((l) => !l.held && l.mode === 'shared' && l.name.includes(':t:'))
		expect(shared.length).toBe(n * (n - 1))
	})

	it('crash: discovered when the browser releases the lock, and not before', async () => {
		const w = newWorld({ crashDelay: 250 })
		const a = await mountActive(w)
		const b = await mountActive(w)
		await w.settle()
		a.doc.fire('focus')
		b.doc.fire('focus')
		await w.settle()
		const id = a.t.epochId()
		expect(ids(b.t)).toContain(id)
		a.doc.crash()
		expect(a.doc.state).toBe('dead')
		await w.advance(200)
		expect(ids(b.t)).toContain(id)
		await w.advance(100)
		expect(ids(b.t)).not.toContain(id)
	})

	it('limit: a frozen peer learns of a departure only at its resume', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const c = await mountActive(w)
		await w.settle()
		for (const x of [a, b, c]) x.doc.fire('focus')
		await w.settle()
		const id = a.t.epochId()
		expect(ids(c.t)).toContain(id)
		b.doc.freeze()
		expect(b.doc.state).toBe('frozen')
		await a.doc.close()
		await w.settle()
		expect(ids(c.t)).not.toContain(id)
		expect(b.t.members.list()).toBeNull()
		b.doc.resume()
		await w.settle()
		expect(ids(b.t)).not.toContain(id)
	})
})

describe('G5 eventual discovery', () => {
	async function stale() {
		const w = newWorld()
		const a = await mountActive(w, {}, { channel: false })
		const b = await mountActive(w)
		await w.settle(1000)
		expect(ids(a.t)).toEqual([a.t.epochId()])
		expect(ids(b.t)).toContain(a.t.epochId())
		return { w, a, b }
	}

	for (const event of ['visibilitychange', 'focus', 'resume', 'pageshow'] as const) {
		it(`without nudges a ${event} refresh discovers the join`, async () => {
			const { w, a, b } = await stale()
			a.doc.fire(event)
			await w.settle(100)
			expect(ids(a.t), event).toEqual([a.t.epochId(), b.t.epochId()].sort())
		})
	}

	it('without nudges the backstop discovers the join', async () => {
		const { w, a, b } = await stale()
		await w.advance(2000)
		expect(ids(a.t)).toEqual([a.t.epochId()])
		await w.advance(15_000)
		expect(ids(a.t)).toEqual([a.t.epochId(), b.t.epochId()].sort())
	})

	it('a hidden tab is throttled to the backstop of about a minute', async () => {
		const { w, a, b } = await stale()
		a.doc.setHidden(true)
		await w.settle(100)
		a.doc.setHidden(false)
		a.doc.setHidden(true)
		await w.advance(70_000)
		expect(ids(a.t)).toEqual([a.t.epochId(), b.t.epochId()].sort())
	})

	it('a channel nudge discovers an owner change at once', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await w.settle()
		await claimed(w, a.t, 'r')
		await w.settle(50)
		expect(b.t.roles.owner('r')).toEqual({ kind: 'owned', self: false, epochId: a.t.epochId() })
	})

	// WebKit settles a release before query() stops listing the lock (e2e: 3 of 300 WebKit runs
	// read a released role as owned past 5 s). The peer that read the table at the release
	// nudge is nudged again once the releaser's own snapshot no longer lists the lock.
	for (const role of ['r', '']) {
		it(`a ${role ? 'role' : 'leader'} release that query() still lists is seen without the backstop`, async () => {
			for (let seed = 1; seed <= 10; seed++) {
				const w = newWorld({ seed, releaseLag: 50 })
				const a = await mountActive(w)
				const b = await mountActive(w)
				await w.settle()
				let release: () => Promise<void>
				if (role) {
					release = (await claimed(w, a.t, role)).release
				} else {
					let stop = () => {}
					a.t.leader.run(
						() =>
							new Promise<void>((resolve) => {
								stop = resolve
							}),
					)
					await w.settle()
					// The task's end releases the leader lock; resolved when the run has ended.
					release = async () => {
						stop()
						await new Promise<void>((resolve) => {
							const off = a.t.leader.on('change', (o) => {
								if (!(o.kind === 'owned' && o.self)) {
									off()
									resolve()
								}
							})
						})
					}
				}
				const read = () => (role ? b.t.roles.owner(role) : b.t.leader.owner())
				const name = role ? roleName(role) : leaderName()
				expect(read(), 'precondition: b reads a as the owner').toMatchObject({
					kind: 'owned',
					self: false,
				})
				let listedWhenSettled = false
				const done = release().then(() => {
					listedWhenSettled = holders(w, name).length === 1
				})
				await w.settle(1000)
				await done
				expect(listedWhenSettled, 'precondition: the table trails the release').toBe(true)
				expect(holders(w, name).length, 'the lock is gone').toBe(0)
				expect(read()).toEqual({ kind: 'vacant' })
			}
		})
	}

	for (let seed = 1; seed <= 20; seed++) {
		it(`seed ${seed}: after the table stops changing every running instance reports it`, async () => {
			let s = seed * 7919
			const rnd = () => {
				s = (s * 1103515245 + 12345) & 0x7fffffff
				return s / 0x7fffffff
			}
			const w = newWorld({ seed })
			const tabs = []
			for (let i = 0; i < 4; i++) tabs.push(await mountActive(w, {}, { channel: rnd() < 0.5 }))
			const handles: Array<{ release(): Promise<void> }> = []
			for (let step = 0; step < 25; step++) {
				const t = tabs[Math.floor(rnd() * tabs.length)]!
				const op = Math.floor(rnd() * 5)
				if (t.doc.state !== 'active' || t.t.status() === 'destroyed') continue
				if (op === 0) t.t.leader.run(() => new Promise(() => {}))
				else if (op === 1) {
					void t.t.roles.claim(rnd() < 0.5 ? 'x' : 'y').then((r) => {
						if (r.status === 'claimed') handles.push(r.handle)
					})
				} else if (op === 2) void handles.pop()?.release()
				else if (op === 3) void t.t.destroy()
				else tabs.push(await mountActive(w, {}, { channel: rnd() < 0.5 }))
				await w.advance(Math.floor(rnd() * 50))
			}
			await w.advance(70_000)
			const live = tabs.filter((t) => t.t.status() === 'active')
			const truthIds = live.map((t) => t.t.epochId()).sort()
			for (const t of live) {
				expect(ids(t.t), 'members').toEqual(truthIds)
				const holder = holders(w, leaderName())[0]
				const o = t.t.leader.owner()
				if (!holder) expect(o).toEqual({ kind: 'vacant' })
				else expect(o).toMatchObject({ kind: 'owned', self: holder.doc === t.doc })
				for (const role of ['x', 'y']) {
					const h = holders(w, roleName(role))[0]
					const r = t.t.roles.owner(role)
					if (!h) expect(r).toEqual({ kind: 'vacant' })
					else expect(r).toMatchObject({ kind: 'owned', self: h.doc === t.doc })
				}
			}
		})
	}
})

describe('G6 unknown is a value', () => {
	const unknownReads = (t: any) => {
		expect(t.leader.owner()).toEqual({ kind: 'unknown' })
		expect(t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(t.members.list()).toBeNull()
	}

	it('before the first snapshot every read is unknown, at every step of startup', async () => {
		const w = newWorld()
		await mountActive(w)
		const { t } = mount(w)
		expect(t.status()).toBe('initializing')
		unknownReads(t)
		for (let i = 0; i < 30 && t.status() !== 'active'; i++) {
			await w.advance(1)
			if (t.status() !== 'active') unknownReads(t)
		}
		expect(t.status()).toBe('active')
		expect(t.members.list()?.length).toBe(2)
		expect(t.leader.owner()).toEqual({ kind: 'vacant' })
	})

	it('while suspended and while initializing again after a restore', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		await mountActive(w)
		await w.settle()
		expect(a.t.members.list()).not.toBeNull()
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		expect(a.t.status()).toBe('suspended')
		unknownReads(a.t)
		expect(a.doc.restore()).toBe(true)
		expect(a.t.status()).toBe('initializing')
		unknownReads(a.t)
		await w.settle()
		expect(a.t.status()).toBe('active')
		expect(a.t.members.list()).not.toBeNull()
	})

	it('when locks or query are unsupported', async () => {
		const w = newWorld()
		for (const options of [{ locks: false }, { query: false }]) {
			const { t } = mount(w, { namespace: `n-${Object.keys(options)[0]}` }, options)
			await w.settle()
			expect(t.status()).toBe('active')
			unknownReads(t)
		}
	})

	it('a held claim never reports vacant', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w, {}, { query: false })
		await claimed(w, a.t, 'r')
		const r = await run(w, () => b.t.roles.claim('r'))
		expect(r.status).toBe('held')
		if (r.status === 'held') expect(r.owner.kind).not.toBe('vacant')
	})
})

describe('G7 snapshots are ordered', () => {
	it('a snapshot of an older epoch that arrives late is dropped', async () => {
		const w = newWorld()
		const doc = w.document()
		const { runtime, gate } = gatedQuery(doc)
		const t = createTabulaOn(runtime, { namespace: NS })
		const b = await mountActive(w)
		await w.settle()
		const changes: unknown[] = []
		t.members.on('change', (m) => changes.push(m?.length))
		const oldEpoch = t.epochId()
		gate.on = true
		doc.fire('focus')
		await w.advance(5)
		expect(gate.pending.length, 'a query of the old epoch is held back').toBe(1)
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		gate.on = false
		const late = await mountActive(w)
		expect(doc.restore()).toBe(true)
		await w.settle()
		expect(t.epochId()).not.toBe(oldEpoch)
		expect(ids(t)).toEqual([t.epochId(), b.t.epochId(), late.t.epochId()].sort())
		const seen = changes.length
		gate.release()
		await w.settle()
		expect(ids(t)).toEqual([t.epochId(), b.t.epochId(), late.t.epochId()].sort())
		expect(changes.length).toBe(seen)
	})

	it('within an epoch a stale answer is followed by a fresh query, never left standing', async () => {
		const w = newWorld()
		const doc = w.document()
		const { runtime, gate } = gatedQuery(doc)
		const t = createTabulaOn(runtime, { namespace: NS })
		await w.settle()
		const sizes: number[] = []
		t.members.on('change', (m) => sizes.push(m?.length ?? -1))
		gate.on = true
		doc.fire('focus')
		await w.advance(5)
		expect(gate.pending.length).toBe(1)
		const late = await mountActive(w)
		await w.advance(20)
		expect(ids(t)).toEqual([t.epochId()])
		gate.on = false
		gate.release()
		await w.settle()
		expect(ids(t)).toEqual([t.epochId(), late.t.epochId()].sort())
		expect(sizes).toEqual([2])
	})

	it('limit: visible and meta follow message order', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await w.settle()
		a.t.members.announce(1)
		a.t.members.announce(2)
		a.t.members.announce(3)
		await w.settle()
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.meta).toBe(3)
	})
})

describe('G8 hints are hints', () => {
	it('visible and meta are unknown / undefined until heard', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { channel: false })
		const b = await mountActive(w)
		b.t.members.announce({ n: 1 })
		await w.settle()
		a.doc.fire('focus')
		await w.settle(100)
		const peer = a.t.members.list()?.find((m) => m.epochId === b.t.epochId())
		expect(peer).toMatchObject({ visible: 'unknown', meta: undefined, self: false })
		const me = a.t.members.list()?.find((m) => m.self)
		expect(me?.visible).toBe(true)
	})

	it('a late joiner hears every live peer meta and visibility', async () => {
		for (let seed = 1; seed <= 20; seed++) {
			const w = newWorld({ seed, latency: 1 + (seed % 3) })
			const a = await mountActive(w)
			a.t.members.announce({ who: 'a' })
			const b = await mountActive(w, {}, { hidden: true })
			b.t.members.announce({ who: 'b' })
			await w.settle()
			const late = await mountActive(w)
			await w.settle()
			const list = late.t.members.list() ?? []
			expect(
				list.find((m) => m.epochId === a.t.epochId()),
				`seed ${seed}`,
			).toMatchObject({
				meta: { who: 'a' },
				visible: true,
			})
			expect(list.find((m) => m.epochId === b.t.epochId())).toMatchObject({
				meta: { who: 'b' },
				visible: false,
			})
		}
	})

	it('a visibility change and announce are re-sent to peers', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await w.settle()
		a.doc.setHidden(true)
		await w.settle(50)
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.visible).toBe(false)
		a.t.members.announce('x')
		await w.settle(50)
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.meta).toBe('x')
	})

	it('its own entry reflects announce at once, and meta is kept across epochs', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await w.settle()
		a.t.members.announce({ k: 1 })
		expect(a.t.members.list()?.find((m) => m.self)?.meta).toEqual({ k: 1 })
		await a.doc.enterCache()
		expect(a.doc.restore()).toBe(true)
		await w.settle()
		expect(a.t.members.list()?.find((m) => m.self)?.meta).toEqual({ k: 1 })
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.meta).toEqual({ k: 1 })
	})

	it('self, isLeader and roles come from the lock table', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.t.leader.run(() => new Promise(() => {}))
		await claimed(w, a.t, 'r')
		await w.settle()
		const entry = b.t.members.list()?.find((m) => m.epochId === a.t.epochId())
		expect(entry).toMatchObject({ self: false, isLeader: true, roles: ['r'] })
		expect(b.t.members.list()?.find((m) => m.self)).toMatchObject({ isLeader: false, roles: [] })
	})

	it('limit: a frozen peer answers a new member at its resume', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		a.t.members.announce('A')
		await w.settle()
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		const b = await mountActive(w)
		await w.settle()
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.meta).toBeUndefined()
		a.doc.resume()
		await w.settle()
		expect(b.t.members.list()?.find((m) => m.epochId === a.t.epochId())?.meta).toBe('A')
	})
})

void statuses
