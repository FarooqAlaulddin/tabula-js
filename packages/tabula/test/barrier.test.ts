// The composed barrier test (MASTERPLAN section 8, from C2). A owns membership, leadership
// and a role; B observes and waits; C opens the role. A is paused at three barriers by
// wrapping its Runtime (the lock callback, the channel post), then hit with an event.
import { type Tabula, createTabulaOn } from '../src/core'
import type { MemoryDocument, MemoryPort } from '../src/memory'
import type { Runtime } from '../src/runtime'
import type { EngineProfile, World } from '../src/testing'
import { NS, holders, leaderName, newWorld, pendingOn, roleName, tabulaLocks } from './helpers'

const ROLE = 'view'
const LAG_MS = 150
const MEMBER = `tabula-js:v2:${NS}:t:`

interface Gate {
	promise: Promise<void>
	open(): void
}
const makeGate = (): Gate => {
	let open!: () => void
	const promise = new Promise<void>((resolve) => {
		open = resolve
	})
	return { promise, open }
}

interface Ctx {
	name: string
	doc: MemoryDocument
	cur: Tabula<any, any> | null
	gates: { grant: Gate | null; post: Gate | null; release: Gate | null }
	heldPosts: any[]
	roleEvents: Array<{ role: string; owner: any }>
}
interface Rec {
	ctx: Ctx
	epoch: string
	signal: AbortSignal
	kind: 'task' | 'handle'
	role?: string
}

class Rig {
	readonly world: World
	readonly ctxs: Ctx[] = []
	readonly recs: Rec[] = []
	readonly granted = new Map<string, Set<string>>()
	readonly memberEver = new Set<string>()
	readonly lastLive = new Map<string, number>()
	readonly opens: Array<{ status: string | null; promise: Promise<any> }> = []
	readonly claims: Array<{ status: string | null }> = []
	label = ''
	checks = 0

	constructor(
		profile: EngineProfile,
		readonly channel: boolean,
		seed: number,
	) {
		this.world = newWorld({ profile, seed })
	}

	wrap(ctx: Ctx): Runtime {
		const base = ctx.doc.runtime
		const locks = base.locks as NonNullable<Runtime['locks']>
		return {
			...base,
			locks: {
				query: () => locks.query(),
				request: (name, opts, cb) => {
					const epoch = ctx.cur?.epochId() ?? null
					// The table lists a lock from its grant, one latency before the callback runs.
					if (epoch && name.startsWith(MEMBER) && opts.mode !== 'shared') this.memberEver.add(epoch)
					return locks.request(name, opts, (lock) => {
						if (!lock) return cb(lock)
						if (epoch && !name.endsWith(':probe')) this.recordGrant(name, opts.mode, epoch)
						const isRole = name === roleName(ROLE)
						const body = () =>
							Promise.resolve(cb(lock)).then(async (v) => {
								const gate = isRole ? ctx.gates.release : null
								if (gate) await gate.promise
								return v
							})
						const gate = isRole ? ctx.gates.grant : null
						return gate ? gate.promise.then(body) : body()
					})
				},
			},
			channel: (name) => {
				const real = base.channel(name) as MemoryPort | null
				if (!real) return null
				const port = {
					onmessage: null as ((d: unknown) => void) | null,
					post: (m: unknown) => {
						const gate = ctx.gates.post
						if (!gate) return real.post(m)
						ctx.heldPosts.push(m)
						void gate.promise.then(() => real.world.post(real, m))
					},
					close: () => real.close(),
				}
				real.onmessage = (d) => port.onmessage?.(d)
				return port
			},
		}
	}

	recordGrant(name: string, mode: string | undefined, epoch: string) {
		const set = this.granted.get(name) ?? new Set<string>()
		this.granted.set(name, set)
		set.add(epoch)
		if (name.startsWith(MEMBER) && mode !== 'shared') {
			this.memberEver.add(epoch)
			this.lastLive.set(epoch, this.world.now)
		}
	}

	spawn(name: string, options: { freeze?: 'keep' | 'release-leader'; url?: string } = {}): Ctx {
		const doc = this.world.document({ channel: this.channel, url: options.url })
		const ctx: Ctx = {
			name,
			doc,
			cur: null,
			gates: { grant: null, post: null, release: null },
			heldPosts: [],
			roleEvents: [],
		}
		this.ctxs.push(ctx)
		this.mount(ctx, options.freeze)
		return ctx
	}

	mount(ctx: Ctx, freeze: 'keep' | 'release-leader' = 'keep'): Tabula<any, any> {
		const t = createTabulaOn(this.wrap(ctx), { namespace: NS, freeze })
		ctx.cur = t
		t.roles.on('change', (e) => ctx.roleEvents.push(e))
		return t
	}

	runLeader(ctx: Ctx, t = ctx.cur as Tabula<any, any>) {
		return t.leader.run((signal) => {
			this.recs.push({ ctx, epoch: t.epochId() as string, signal, kind: 'task' })
			return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
		})
	}

	async claim(ctx: Ctx, t = ctx.cur as Tabula<any, any>) {
		const rec = { status: null as string | null }
		this.claims.push(rec)
		const epoch = t.epochId() as string
		const result = await t.roles.claim(ROLE)
		rec.status = result.status
		if (result.status === 'claimed') {
			this.recs.push({ ctx, epoch, signal: result.handle.signal, kind: 'handle', role: ROLE })
			return result.handle
		}
		return null
	}

	/** window.open makes a document with its own Tabula that claims the role once active. */
	popups() {
		this.world.onOpen = (url) => {
			const ctx = this.spawn(`child${this.ctxs.length}`, { url })
			const t = ctx.cur as Tabula<any, any>
			void t.ready.then(() => this.claim(ctx, t)).catch(() => {})
			return ctx.doc
		}
	}

	openFrom(ctx: Ctx) {
		const t = ctx.cur as Tabula<any, any>
		const rec = { status: null as string | null, promise: null as unknown as Promise<any> }
		rec.promise = ctx.doc
			.gesture(() => t.roles.open(ROLE, 'https://app.test/view'))
			.then((r) => {
				rec.status = r.status
				return r
			})
		this.opens.push(rec)
		return rec
	}

	// ---- observation ------------------------------------------------------------

	liveEpochs(): Set<string> {
		const live = new Set<string>()
		for (const c of this.ctxs) {
			const id = c.cur?.epochId()
			if (id && c.doc.state !== 'dead') live.add(id)
		}
		for (const l of this.world.lockTable())
			if (l.held && l.mode === 'exclusive' && l.name.startsWith(MEMBER)) {
				const id = decodeURIComponent(l.name.slice(MEMBER.length))
				if (id !== 'probe') live.add(id)
			}
		return live
	}

	check(label: string) {
		this.checks++
		const w = this.world
		const where = `[${this.label}] ${label} @${w.now}`
		const live = this.liveEpochs()
		for (const id of live) this.lastLive.set(id, w.now)
		const lagOk = (id: string) => live.has(id) || w.now - (this.lastLive.get(id) ?? -1e9) <= LAG_MS

		for (const name of new Set(tabulaLocks(w).map((l) => l.name)))
			expect(holders(w, name).length, `${where}: holders of ${name}`).toBeLessThanOrEqual(1)

		// no old-epoch action: a task or handle of an ended epoch has an aborted signal
		for (const r of this.recs) {
			if (r.ctx.doc.state === 'dead') continue
			const current = r.ctx.cur?.epochId() ?? null
			if (current !== r.epoch)
				expect(r.signal.aborted, `${where}: ${r.kind} of ended epoch ${r.ctx.name}`).toBe(true)
			if (!r.signal.aborted) {
				const name = r.kind === 'task' ? leaderName() : roleName(r.role as string)
				expect(
					holders(w, name).some((h) => h.doc === r.ctx.doc),
					`${where}: live ${r.kind} of ${r.ctx.name} holds ${name}`,
				).toBe(true)
			}
		}

		// no false owned
		const owned = (o: any, lock: string, who: string) => {
			if (o.kind !== 'owned') return
			if (o.self) {
				const mine = this.ctxs.find((c) => c.name === who)?.cur?.epochId()
				if (o.epochId !== null) expect(o.epochId, `${where}: ${who} self`).toBe(mine)
			}
			if (o.epochId === null) return
			expect(
				this.granted.get(lock)?.has(o.epochId),
				`${where}: ${who} reads ${lock} owned by an epoch that never held it`,
			).toBe(true)
			expect(lagOk(o.epochId), `${where}: ${who} reads ${lock} owned by dead epoch`).toBe(true)
		}
		for (const c of this.ctxs) {
			const t = c.cur
			if (!t || c.doc.state === 'dead' || t.status() !== 'active') continue
			owned(t.leader.owner(), leaderName(), c.name)
			owned(t.roles.owner(ROLE), roleName(ROLE), c.name)
			for (const m of t.members.list() ?? []) {
				expect(this.memberEver.has(m.epochId), `${where}: ${c.name} lists unknown member`).toBe(
					true,
				)
				expect(lagOk(m.epochId), `${where}: ${c.name} lists dead member`).toBe(true)
				expect(m.self, `${where}: self flag`).toBe(m.epochId === t.epochId())
			}
			for (const e of c.roleEvents.splice(0)) owned(e.owner, roleName(e.role), c.name)
		}
	}

	async step(ms: number, n = 1) {
		for (let i = 0; i < n; i++) {
			await this.world.advance(ms)
			this.check(`step ${ms}ms`)
		}
	}
}

type Barrier = 'grant' | 'nudge' | 'release'
type Event = 'freeze' | 'bfcache' | 'remount' | 'crash'
const BARRIERS: Barrier[] = ['grant', 'nudge', 'release']
const EVENTS: Event[] = ['freeze', 'bfcache', 'remount', 'crash']
const PROFILES: EngineProfile[] = [
	'chrome-158',
	'chromium-145',
	'firefox-161',
	'webkit-26',
	'unknown',
]

async function cell(barrier: Barrier, event: Event, channel: boolean, profile: EngineProfile) {
	const rig = new Rig(profile, channel, 7)
	rig.label = `${barrier}/${event}/${channel ? 'channel' : 'no-channel'}/${profile}`
	const w = rig.world
	const A = rig.spawn('A', { freeze: 'release-leader' })
	const B = rig.spawn('B')
	const C = rig.spawn('C')
	rig.popups()
	await rig.step(5, 20)
	for (const c of [A, B, C]) expect(c.cur?.status(), `${c.name} active`).toBe('active')

	// setup: A owns membership and leadership, B waits with a registration and a role watcher
	rig.runLeader(A)
	await rig.step(5, 10)
	expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([A.doc])
	expect(holders(w, `${MEMBER}${A.cur?.epochId()}`).length).toBe(1)
	rig.runLeader(B)
	await rig.step(5, 10)
	expect(pendingOn(w, leaderName()).map((p) => p.doc)).toEqual([B.doc])
	// without a channel nobody is nudged: the observer learns at the 15 s backstop
	if (!channel) await rig.step(1000, 16)
	expect(B.cur?.leader.owner()).toMatchObject({
		kind: 'owned',
		self: false,
		epochId: A.cur?.epochId(),
	})
	const epochA1 = A.cur?.epochId() as string

	// A gets the role, paused at the barrier
	let handle: Awaited<ReturnType<Rig['claim']>> = null
	let claimed: Promise<void> | null = null
	if (barrier === 'grant') {
		A.gates.grant = makeGate()
		const claimStarted = rig.claim(A).then((h) => {
			handle = h
		})
		claimed = claimStarted
		await rig.step(1, 10)
		expect(
			holders(w, roleName(ROLE)).map((h) => h.doc),
			'the browser granted the role',
		).toEqual([A.doc])
		expect(handle, 'core has not seen the grant').toBeNull()
		expect(rig.claims.at(-1)?.status).toBeNull()
	} else if (barrier === 'nudge') {
		A.gates.post = makeGate()
		claimed = rig.claim(A).then((h) => {
			handle = h
		})
		await rig.step(1, 10)
		expect(rig.claims.at(-1)?.status).toBe('claimed')
		expect(holders(w, roleName(ROLE)).map((h) => h.doc)).toEqual([A.doc])
		if (channel)
			expect(
				A.heldPosts.some((m) => m.k === 'n'),
				'the grant nudge is in flight',
			).toBe(true)
		else expect(A.heldPosts).toEqual([])
	} else {
		handle = await (async () => {
			const p = rig.claim(A)
			await rig.step(1, 10)
			return p
		})()
		expect(handle).toBeTruthy()
		await rig.step(5, 10)
		A.gates.release = makeGate()
		void handle?.release()
		expect(handle?.reason).toBe('released')
		await rig.step(1, 5)
		expect(
			holders(w, roleName(ROLE)).map((h) => h.doc),
			'the browser still holds the released role',
		).toEqual([A.doc])
	}

	// C opens the role while A is paused
	const open = rig.openFrom(C)

	// the event hits A at the barrier
	let teardown: Promise<void> | null = null
	let A2: Tabula<any, any> | null = null
	if (event === 'freeze') {
		A.doc.freeze()
		expect(A.doc.state).toBe('frozen')
		expect(A.doc.log).toContain('freeze')
		await rig.step(5, 20)
		A.doc.resume()
		expect(A.doc.state).toBe('active')
	} else if (event === 'bfcache') {
		await A.doc.enterCache()
		if (profile === 'firefox-161') {
			// G9/G10: Firefox never caches a page that holds a lock (A holds membership and
			// leadership): the navigation is a plain close, with no persisted pagehide.
			expect(A.doc.log).toContain('pagehide')
			expect(A.doc.log).not.toContain('pagehide:persisted')
			expect(A.doc.state, 'a lock-holding page is closed, not cached').toBe('dead')
		} else {
			expect(A.doc.log).toContain('pagehide:persisted')
			expect(['cached', 'dead'], 'cached, or evicted by the engine').toContain(A.doc.state)
		}
		await rig.step(5, 20)
		if (A.doc.state === 'cached') A.doc.restore()
	} else if (event === 'remount') {
		const old = A.cur as Tabula<any, any>
		teardown = old.destroy()
		expect(old.status()).toBe('destroyed')
		A2 = rig.mount(A, 'release-leader')
		expect(A2.epochId()).not.toBe(epochA1)
		rig.runLeader(A, A2)
		await rig.step(5, 10)
		void rig.claim(A, A2)
	} else {
		A.doc.crash()
		expect(A.doc.state).toBe('dead')
	}
	await rig.step(5, 20)

	// let the paused browser calls through, then settle
	for (const g of [A.gates.grant, A.gates.post, A.gates.release]) g?.open()
	A.gates = { grant: null, post: null, release: null }
	await rig.step(1, 30)
	await rig.step(20, 100)
	await rig.step(1000, 20)
	if (A.doc.state === 'frozen') A.doc.resume()
	await rig.step(1000, 80)
	await teardown
	void claimed

	// open() always settles
	expect(open.status, 'C.open settled').not.toBeNull()
	for (const o of rig.opens) expect(o.status, 'every open settled').not.toBeNull()
	for (const c of rig.claims) expect(c.status, 'every claim settled').not.toBeNull()

	// quiescence: reads match the lock table
	const live = rig.ctxs.filter((c) => c.doc.state !== 'dead' && c.cur?.status() === 'active')
	expect(live.length).toBeGreaterThanOrEqual(2)
	const leaderHolder = holders(w, leaderName())
	const running = rig.recs.filter(
		(r) => r.kind === 'task' && !r.signal.aborted && r.ctx.doc.state !== 'dead',
	)
	expect(new Set(running.map((r) => r.ctx.doc)).size, 'exactly one leader running').toBe(1)
	expect(leaderHolder.map((h) => h.doc)).toEqual([running[0]?.ctx.doc])
	const roleHolder = holders(w, roleName(ROLE))
	for (const c of live) {
		const t = c.cur as Tabula<any, any>
		const lo = t.leader.owner()
		expect(lo, `${c.name} leader`).toMatchObject({
			kind: 'owned',
			self: leaderHolder[0]?.doc === c.doc,
		})
		const ro = t.roles.owner(ROLE)
		if (roleHolder.length === 0) expect(ro, `${c.name} role`).toEqual({ kind: 'vacant' })
		else
			expect(ro, `${c.name} role`).toMatchObject({
				kind: 'owned',
				self: roleHolder[0]?.doc === c.doc,
			})
		const ids = (t.members.list() ?? []).map((m) => m.epochId).sort()
		expect(ids, `${c.name} members`).toEqual(live.map((x) => x.cur?.epochId() as string).sort())
	}
	const lastB = B.roleEvents.at(-1)
	void lastB
	expect(
		tabulaLocks(w).filter((l) => l.doc.state === 'dead'),
		'no lock leaked by a crashed or evicted document',
	).toEqual([])

	// nothing leaks once everything is torn down
	const ends = rig.ctxs.filter((c) => c.doc.state !== 'dead').map((c) => c.cur?.destroy())
	await rig.step(10, 20)
	await Promise.all(ends)
	expect(
		tabulaLocks(w).map((l) => `${l.name}:${l.held}`),
		'no held or pending lock after everything settled',
	).toEqual([])
	expect(rig.checks).toBeGreaterThan(100)
	void A2
}

describe('composed barrier matrix (A owns, B waits, C opens)', () => {
	for (const profile of PROFILES)
		for (const channel of [true, false])
			describe(`${profile}, ${channel ? 'channel on' : 'channel disabled'}`, () => {
				for (const barrier of BARRIERS)
					for (const event of EVENTS)
						it(
							`barrier ${barrier}, event ${event}`,
							() => cell(barrier, event, channel, profile),
							20_000,
						)
			})
})
