// The conformance scenarios: one list, run by two drivers (memory runtime under vitest,
// real engines under Playwright). Scenarios talk to tabs only through the Driver.
import assert from 'node:assert/strict'
import type { AgentApi, Plain } from './harness/agent'

type Async<T> = {
	[K in keyof T]: T[K] extends (...args: infer A) => infer R
		? (...args: A) => Promise<Awaited<R>>
		: never
}

export interface LockEntry {
	name: string
	mode: string
	clientId: string
}
export interface LockSnapshot {
	held: LockEntry[]
	pending: LockEntry[]
}
export interface Tab {
	readonly agent: Async<AgentApi>
	/** navigator.locks.query() in the tab, or the memory lock table. */
	locks(): Promise<LockSnapshot>
	/** Closes the tab: pagehide, then the browser releases its locks. */
	close(): Promise<void>
}
export interface Driver {
	readonly engine: string
	/** The origin tabs and opened pages are served from, with a trailing slash. */
	readonly baseUrl: string
	open(options?: { locks?: false; query?: false }): Promise<Tab>
	/** Polls cond (real time in browsers, virtual time in memory) until it holds. */
	until(what: string, cond: () => Promise<boolean>): Promise<void>
}
export interface Scenario {
	name: string
	guarantees: string[]
	/** The scenario fails today because of a core bug; drivers expect the failure. */
	knownIssue?: string
	run(driver: Driver): Promise<void>
}

let counter = 0
const unique = (label: string) => `conf-${label}-${Date.now().toString(36)}-${++counter}`
const enc = encodeURIComponent
const leaderName = (ns: string) => `tabula-js:v1:${enc(ns)}:leader`
const roleName = (ns: string, role: string) => `tabula-js:v1:${enc(ns)}:view:${enc(role)}`
const memberPrefix = (ns: string) => `tabula-js:v2:${enc(ns)}:t:`
const named = (list: LockEntry[], name: string) => list.filter((l) => l.name === name)
const kindOf = (value: Plain) => (value as { kind?: string } | null)?.kind

async function ready(tab: Tab, ns: string, options?: { freeze?: 'keep' | 'release-leader' }) {
	const created = await tab.agent.create(ns, options)
	assert.equal(created.ok, true, `create ${ns}: ${JSON.stringify(created)}`)
	const caps = await tab.agent.ready(ns)
	const epochId = await tab.agent.epochId(ns)
	assert.ok(epochId, 'epochId is set once ready')
	return { caps, epochId: epochId as string }
}

export const scenarios: Scenario[] = [
	{
		name: 'leader: exclusion, then handover when the leader tab closes',
		guarantees: ['G1', 'G15'],
		async run(d) {
			const ns = unique('leader')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await ready(b, ns)
			await a.agent.leaderRun(ns)
			await b.agent.leaderRun(ns)
			const logs = async () => [await a.agent.leaderLog(ns), await b.agent.leaderLog(ns)]
			await d.until('one leader task started', async () => {
				const [la, lb] = await logs()
				return la.length + lb.length === 1 && la.concat(lb)[0] === 'start'
			})
			await d.until('the other registration is queued', async () => {
				const snap = await a.locks()
				return named(snap.pending, leaderName(ns)).length === 1
			})
			const snap = await a.locks()
			assert.equal(named(snap.held, leaderName(ns)).length, 1, 'exactly one holder')
			assert.equal(named(snap.held, leaderName(ns))[0]?.mode, 'exclusive')
			const [la] = await logs()
			const [holder, waiter] = la.length ? [a, b] : [b, a]
			// precondition: the holder holds, the waiter is queued, and only one task runs
			assert.deepEqual(await waiter.agent.leaderLog(ns), [])
			await holder.close()
			await d.until('the waiter is granted', async () =>
				(await waiter.agent.leaderLog(ns)).includes('start'),
			)
			const after = await waiter.locks()
			assert.equal(named(after.held, leaderName(ns)).length, 1)
			assert.equal(named(after.pending, leaderName(ns)).length, 0)
		},
	},
	{
		name: 'leader: stop() aborts with stopped and hands over',
		guarantees: ['G1', 'G15'],
		async run(d) {
			const ns = unique('stop')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await ready(b, ns)
			await a.agent.leaderRun(ns)
			await d.until('a leads', async () => (await a.agent.leaderLog(ns)).includes('start'))
			await b.agent.leaderRun(ns)
			await d.until('b queued', async () => {
				const snap = await b.locks()
				return named(snap.pending, leaderName(ns)).length === 1
			})
			assert.deepEqual(await b.agent.leaderLog(ns), [])
			await a.agent.leaderStop(ns)
			assert.deepEqual(await a.agent.leaderLog(ns), ['start', 'abort:stopped'])
			await d.until('b leads', async () => (await b.agent.leaderLog(ns)).includes('start'))
			await d.until('a registration done', async () => (await a.agent.leaderEnd(ns)) !== null)
			assert.deepEqual(await a.agent.leaderEnd(ns), { reason: 'stopped' })
		},
	},
	{
		name: 'roles: claim is claimed or held at once, release frees the role',
		guarantees: ['G1', 'G16'],
		async run(d) {
			const ns = unique('role')
			const a = await d.open()
			const b = await d.open()
			const ea = (await ready(a, ns)).epochId
			await ready(b, ns)
			assert.equal(kindOf(await b.agent.roleOwner(ns, 'editor')), 'vacant')
			assert.deepEqual(await a.agent.claim(ns, 'editor'), { status: 'claimed' })
			const snap = await b.locks()
			assert.equal(named(snap.held, roleName(ns, 'editor')).length, 1, 'role lock held')
			await d.until(
				'b sees the owner',
				async () => kindOf(await b.agent.roleOwner(ns, 'editor')) === 'owned',
			)
			assert.deepEqual(await b.agent.claim(ns, 'editor'), {
				status: 'held',
				owner: { kind: 'owned', epochId: ea, self: false },
			})
			assert.equal(
				named((await b.locks()).held, roleName(ns, 'editor')).length,
				1,
				'still one holder',
			)
			// another role is independent
			assert.deepEqual(await b.agent.claim(ns, 'viewer'), { status: 'claimed' })
			await a.agent.release(ns, 'editor')
			assert.equal(await a.agent.handleEnd(ns, 'editor'), 'released')
			// WebKit can settle a release before query() stops listing the lock (G5 limit).
			await d.until(
				'the lock table drops the role',
				async () => named((await b.locks()).held, roleName(ns, 'editor')).length === 0,
			)
			await d.until(
				'b sees it vacant',
				async () => kindOf(await b.agent.roleOwner(ns, 'editor')) === 'vacant',
			)
			assert.deepEqual(await b.agent.claim(ns, 'editor'), { status: 'claimed' })
		},
	},
	{
		name: 'owner reads carry the owner epochId; unknown before the first snapshot',
		guarantees: ['G6', 'G1'],
		async run(d) {
			const ns = unique('owner')
			const a = await d.open()
			const b = await d.open()
			const created = await a.agent.create(ns)
			assert.equal(created.initial?.status, 'initializing')
			assert.deepEqual(created.initial?.leader, { kind: 'unknown' })
			assert.equal(created.initial?.members, null)
			assert.equal(created.initial?.capabilities, null)
			await a.agent.ready(ns)
			const ea = (await a.agent.epochId(ns)) as string
			const eb = (await ready(b, ns)).epochId
			assert.ok(ea)
			assert.notEqual(ea, eb)
			assert.deepEqual(await b.agent.leaderOwner(ns), { kind: 'vacant' })
			await a.agent.leaderRun(ns)
			await d.until(
				'b reads a as leader',
				async () => kindOf(await b.agent.leaderOwner(ns)) === 'owned',
			)
			assert.deepEqual(await b.agent.leaderOwner(ns), { kind: 'owned', epochId: ea, self: false })
		},
	},
	{
		name: 'regression: the leader reads itself as leader after its own grant',
		guarantees: ['G6', 'G5'],
		// Found here first: a self grant only nudged peers (a channel never delivers to its
		// sender). Local transitions now publish this epoch's own state at once.
		async run(d) {
			const ns = unique('self')
			const a = await d.open()
			const ea = (await ready(a, ns)).epochId
			await a.agent.leaderRun(ns)
			await d.until('a leads', async () => (await a.agent.leaderLog(ns)).includes('start'))
			await d.until(
				'a reads itself as leader',
				async () => kindOf(await a.agent.leaderOwner(ns)) === 'owned',
			)
			assert.deepEqual(await a.agent.leaderOwner(ns), { kind: 'owned', epochId: ea, self: true })
		},
	},
	{
		name: 'members: list, presence meta, late joiner, role and leader flags, departure',
		guarantees: ['G3', 'G4', 'G7', 'G8'],
		async run(d) {
			const ns = unique('members')
			const a = await d.open()
			const ea = (await ready(a, ns)).epochId
			await a.agent.announce(ns, { n: 1 })
			assert.equal(((await a.agent.members(ns)) as any[]).length, 1)
			const own = ((await a.agent.members(ns)) as any[])[0]
			assert.equal(own.self, true)
			assert.deepEqual(own.meta, { n: 1 }, 'own entry reflects announce at once')
			const b = await d.open()
			const eb = (await ready(b, ns)).epochId
			const view = async (tab: Tab) => (await tab.agent.members(ns)) as any[]
			await d.until('late joiner hears the earlier meta', async () => {
				const list = await view(b)
				return list.length === 2 && list.find((m) => m.epochId === ea)?.meta?.n === 1
			})
			const list = await view(b)
			assert.deepEqual(list.map((m) => m.epochId).sort(), [ea, eb].sort())
			assert.deepEqual(
				list.filter((m) => m.self).map((m) => m.epochId),
				[eb],
			)
			await a.agent.announce(ns, { n: 2 })
			await d.until(
				'b sees updated meta',
				async () => (await view(b)).find((m) => m.epochId === ea)?.meta?.n === 2,
			)
			await a.agent.leaderRun(ns)
			assert.deepEqual(await a.agent.claim(ns, 'editor'), { status: 'claimed' })
			await d.until('b sees leader and role flags', async () => {
				const m = (await view(b)).find((x) => x.epochId === ea)
				return m?.isLeader === true && m.roles.join() === 'editor'
			})
			const c = await d.open()
			const ec = (await ready(c, ns)).epochId
			await d.until('everyone lists three', async () => (await view(a)).length === 3)
			await b.close()
			await d.until('departure is discovered', async () => {
				const ids = (await view(a)).map((m) => m.epochId).sort()
				return ids.join() === [ea, ec].sort().join()
			})
		},
	},
	{
		name: 'destroy releases every lock and a waiter is granted',
		guarantees: ['G13', 'G15'],
		async run(d) {
			const ns = unique('destroy')
			const a = await d.open()
			const b = await d.open()
			const ea = (await ready(a, ns)).epochId
			await ready(b, ns)
			await a.agent.leaderRun(ns)
			assert.deepEqual(await a.agent.claim(ns, 'editor'), { status: 'claimed' })
			await d.until('a leads', async () => (await a.agent.leaderLog(ns)).includes('start'))
			await b.agent.leaderRun(ns)
			await d.until(
				'b queued',
				async () => named((await b.locks()).pending, leaderName(ns)).length === 1,
			)
			const before = (await b.locks()).held.filter((l) => l.name.includes(enc(ns)))
			// precondition: a holds leader, role and membership
			assert.ok(named(before, leaderName(ns)).length === 1)
			assert.ok(named(before, roleName(ns, 'editor')).length === 1)
			assert.ok(before.some((l) => l.name === `${memberPrefix(ns)}${enc(ea)}`))
			assert.deepEqual(await a.agent.destroy(ns), { ok: true })
			// destroy() settles once every lock request has settled, but WebKit can settle a release
			// before query() stops listing the lock (G5 limit): the table drains, it is not read once.
			await d.until('the lock table drops every lock of a', async () => {
				const after = await b.locks()
				return (
					after.held.filter((l) => l.name.includes(enc(ea))).length === 0 &&
					named(after.held, roleName(ns, 'editor')).length === 0
				)
			})
			await d.until('the waiter is granted', async () =>
				(await b.agent.leaderLog(ns)).includes('start'),
			)
			assert.equal(await a.agent.status(ns), 'destroyed')
			assert.deepEqual(await a.agent.leaderLog(ns), ['start', 'abort:destroyed'])
			assert.deepEqual(await a.agent.send(ns, 'x', 1), {
				ok: false,
				code: 'destroyed',
				name: 'TabulaError',
			})
			assert.equal(await a.agent.handleEnd(ns, 'editor'), 'destroyed')
		},
	},
	{
		name: 'duplicate namespace in one realm throws; a new instance is allowed after destroy',
		guarantees: ['G14'],
		async run(d) {
			const ns = unique('dup')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			assert.deepEqual(await a.agent.create(ns), {
				ok: false,
				code: 'duplicate',
				name: 'TabulaError',
			})
			assert.equal((await a.agent.create(unique('other'))).ok, true, 'another namespace is fine')
			assert.equal((await b.agent.create(ns)).ok, true, 'another realm is fine')
			await a.agent.destroy(ns)
			assert.equal((await a.agent.create(ns)).ok, true, 'after destroy a new instance starts')
			await a.agent.ready(ns)
			assert.ok(await a.agent.epochId(ns))
		},
	},
	{
		name: 'channel: send delivers to peers, never to the sender',
		guarantees: ['G19'],
		async run(d) {
			const ns = unique('chan')
			const a = await d.open()
			const b = await d.open()
			const c = await d.open()
			const ea = (await ready(a, ns)).epochId
			const eb = (await ready(b, ns)).epochId
			await ready(c, ns)
			for (const tab of [a, b, c]) await tab.agent.listen(ns, 'ping')
			assert.equal(await a.agent.send(ns, 'ping', { n: 1 }), 'sent')
			for (const tab of [b, c])
				await d.until(
					'peer receives',
					async () => (await tab.agent.received(ns, 'ping')).length === 1,
				)
			assert.deepEqual(await b.agent.received(ns, 'ping'), [{ data: { n: 1 }, from: ea }])
			// the sender hears the reply but never its own message
			assert.equal(await b.agent.send(ns, 'ping', { n: 2 }), 'sent')
			await d.until('a receives b', async () => (await a.agent.received(ns, 'ping')).length === 1)
			await d.until(
				'c receives both',
				async () => (await c.agent.received(ns, 'ping')).length === 2,
			)
			assert.deepEqual(await a.agent.received(ns, 'ping'), [{ data: { n: 2 }, from: eb }])
			assert.deepEqual(await b.agent.received(ns, 'ping'), [{ data: { n: 1 }, from: ea }])
			// another namespace is a separate channel
			const other = unique('chan-other')
			await ready(a, other)
			await ready(c, other)
			await c.agent.listen(other, 'ping')
			assert.equal(await a.agent.send(ns, 'ping', { n: 3 }), 'sent')
			await d.until(
				'c gets n3 on ns',
				async () => (await c.agent.received(ns, 'ping')).length === 3,
			)
			assert.deepEqual(await c.agent.received(other, 'ping'), [])
		},
	},
	{
		name: 'channel opens synchronously: send right after create is sent and delivered',
		guarantees: ['G8', 'G19'],
		async run(d) {
			const ns = unique('sync')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await a.agent.listen(ns, 'hello')
			assert.equal(await b.agent.createAndSend(ns, 'hello', { hi: true }), 'sent')
			await d.until(
				'the peer that was up receives it',
				async () => (await a.agent.received(ns, 'hello')).length === 1,
			)
			assert.deepEqual((await a.agent.received(ns, 'hello'))[0], {
				data: { hi: true },
				from: await b.agent.epochId(ns),
			})
		},
	},
	{
		name: 'mixed names: leader, role and membership lock names are the published ones',
		guarantees: ['G1', 'G22'],
		async run(d) {
			const ns = `${unique('names')} ns/é&1`
			const role = 'r ö/1?'
			const a = await d.open()
			const ea = (await ready(a, ns)).epochId
			await a.agent.leaderRun(ns)
			assert.deepEqual(await a.agent.claim(ns, role), { status: 'claimed' })
			await d.until('leader held', async () => (await a.agent.leaderLog(ns)).includes('start'))
			const held = (await a.locks()).held.map((l) => l.name)
			assert.ok(held.includes(`tabula-js:v1:${enc(ns)}:leader`), `leader name in ${held}`)
			assert.ok(held.includes(`tabula-js:v1:${enc(ns)}:view:${enc(role)}`), `role name in ${held}`)
			assert.ok(held.includes(`tabula-js:v2:${enc(ns)}:t:${enc(ea)}`), `member name in ${held}`)
			assert.ok(
				held.every((n) => !n.includes('/') && !n.includes(' ')),
				'no unencoded separators',
			)
		},
	},
	{
		name: 'capabilities: supported with locks, query and channel; unsupported without locks',
		guarantees: ['G2'],
		async run(d) {
			const full = await d.open()
			const nsa = unique('caps')
			const { caps } = await ready(full, nsa)
			assert.deepEqual(caps, { locks: 'supported', query: 'supported', channel: 'supported' })
			assert.deepEqual(await full.agent.capabilities(nsa), caps)

			const bare = await d.open({ locks: false })
			const ns = unique('nolocks')
			const created = await bare.agent.create(ns)
			assert.equal(created.ok, true, 'createTabula never throws for a missing capability')
			const bareCaps = (await bare.agent.ready(ns)) as any
			assert.equal(bareCaps.locks, 'unsupported')
			assert.equal(bareCaps.query, 'unsupported')
			assert.deepEqual(await bare.agent.claim(ns, 'editor'), { status: 'unsupported' })
			assert.equal(kindOf(await bare.agent.leaderOwner(ns)), 'unknown')
			assert.equal(kindOf(await bare.agent.roleOwner(ns, 'editor')), 'unknown')
			assert.equal(await bare.agent.members(ns), null)
			await bare.agent.leaderRun(ns)
			await d.until(
				'leader.run ends unsupported',
				async () => (await bare.agent.leaderEnd(ns)) !== null,
			)
			assert.deepEqual(await bare.agent.leaderEnd(ns), { reason: 'unsupported' })
		},
	},
	{
		name: 'names: over 256 encoded characters throw invalid-argument; 256 is accepted',
		guarantees: ['G21'],
		async run(d) {
			const a = await d.open()
			const bad = { ok: false, code: 'invalid-argument', name: 'TabulaError' }
			assert.deepEqual(await a.agent.create('a'.repeat(257)), bad)
			assert.deepEqual(await a.agent.create('é'.repeat(129)), bad, 'counted after encoding')
			assert.deepEqual(await a.agent.create(''), bad)
			assert.equal((await a.agent.create('b'.repeat(256))).ok, true)
			await a.agent.destroy('b'.repeat(256))
			const ns = unique('long-role')
			await ready(a, ns)
			assert.deepEqual(await a.agent.claim(ns, 'r'.repeat(257)), bad)
			assert.deepEqual(await a.agent.claim(ns, ''), bad)
		},
	},
	{
		name: 'roles.open: a vacant role opens a window that claims it, the opener then focuses it, another tab is told already-open',
		guarantees: ['G17'],
		async run(d) {
			const ns = unique('open')
			const role = 'viewer'
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await ready(b, ns)
			// precondition: nobody holds the role and both tabs read it vacant
			assert.equal(kindOf(await a.agent.roleOwner(ns, role)), 'vacant')
			assert.equal(named((await a.locks()).held, roleName(ns, role)).length, 0)
			const url = `${d.baseUrl}?conf-ns=${enc(ns)}&conf-role=${enc(role)}`
			const first = (await a.agent.open(ns, role, url)) as any
			assert.equal(first.status, 'opened', `open: ${JSON.stringify(first)}`)
			assert.equal(first.window, true, 'the opener holds the window')
			assert.equal(first.owner.kind, 'owned')
			assert.equal(first.owner.self, false, 'the opened page owns it, not the opener')
			assert.equal(named((await b.locks()).held, roleName(ns, role)).length, 1, 'one holder')
			// the same opener holds a live window bound to the owner: it is focused, not reopened
			const second = (await a.agent.open(ns, role, url)) as any
			assert.equal(second.status, 'focused', `second open: ${JSON.stringify(second)}`)
			assert.equal(second.window, true)
			assert.equal(second.owner.epochId, first.owner.epochId)
			assert.equal(named((await b.locks()).held, roleName(ns, role)).length, 1, 'still one holder')
			// another tab has no window of its own for it: already-open, naming the same owner
			await d.until(
				'b sees the owner',
				async () => kindOf(await b.agent.roleOwner(ns, role)) === 'owned',
			)
			const third = (await b.agent.open(ns, role, url)) as any
			assert.equal(third.status, 'already-open', `third open: ${JSON.stringify(third)}`)
			assert.equal(third.window, false)
			assert.equal(third.owner.epochId, first.owner.epochId)
			assert.equal(named((await b.locks()).held, roleName(ns, role)).length, 1, 'still one holder')
		},
	},
	{
		name: 'roles.open: already-open sends a focus request that the owner handle hears',
		guarantees: ['G17'],
		async run(d) {
			const ns = unique('focus')
			const role = 'editor'
			const a = await d.open()
			const b = await d.open()
			const ea = (await ready(a, ns)).epochId
			await ready(b, ns)
			assert.deepEqual(await a.agent.claim(ns, role), { status: 'claimed' })
			// precondition: the owner has heard nothing, and b reads a as the owner
			assert.equal(await a.agent.focusRequests(ns, role), 0)
			await d.until(
				'b sees the owner',
				async () => kindOf(await b.agent.roleOwner(ns, role)) === 'owned',
			)
			const url = `${d.baseUrl}?unused=1`
			assert.deepEqual(await b.agent.open(ns, role, url), {
				status: 'already-open',
				owner: { kind: 'owned', epochId: ea, self: false },
				window: false,
			})
			await d.until(
				'the owner hears the focus request',
				async () => (await a.agent.focusRequests(ns, role)) === 1,
			)
			assert.equal(await b.agent.focusRequests(ns, role), 0, 'the asking tab hears nothing')
			assert.equal(await a.agent.handleEnd(ns, role), null, 'the owner keeps the role')
			assert.equal(named((await b.locks()).held, roleName(ns, role)).length, 1)
		},
	},
	{
		name: 'AbortSignal: an aborted signal answers aborted on claim and open and holds nothing; aborting a claim signal releases',
		guarantees: ['G16', 'G17'],
		async run(d) {
			const ns = unique('abort')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await ready(b, ns)
			const url = `${d.baseUrl}?conf-ns=${enc(ns)}&conf-role=r`
			// claim: an already-aborted signal is answered aborted and the role stays free
			assert.equal(named((await a.locks()).held, roleName(ns, 'r')).length, 0, 'precondition')
			assert.deepEqual(await a.agent.claimSigned(ns, 'r', true), { status: 'aborted' })
			assert.equal(named((await b.locks()).held, roleName(ns, 'r')).length, 0, 'no lock left')
			assert.equal(kindOf(await b.agent.roleOwner(ns, 'r')), 'vacant')
			// open: an already-aborted signal is answered aborted with no window and no claim
			assert.deepEqual(await a.agent.open(ns, 'r', url, true), {
				status: 'aborted',
				owner: null,
				window: false,
			})
			assert.equal(named((await b.locks()).held, roleName(ns, 'r')).length, 0, 'nothing opened')
			// a live signal: the claim succeeds, aborting the signal releases the handle
			assert.deepEqual(await a.agent.claimSigned(ns, 'live', false), { status: 'claimed' })
			assert.equal(named((await b.locks()).held, roleName(ns, 'live')).length, 1, 'precondition')
			assert.equal(await a.agent.handleEnd(ns, 'live'), null)
			await a.agent.abortSignal(ns, 'claim:live')
			await d.until(
				'the handle is released',
				async () => (await a.agent.handleEnd(ns, 'live')) === 'released',
			)
			await d.until(
				'the lock is free',
				async () => named((await b.locks()).held, roleName(ns, 'live')).length === 0,
			)
			assert.deepEqual(await b.agent.claim(ns, 'live'), { status: 'claimed' })
		},
	},
	{
		name: 'AbortSignal: an aborted listener signal never delivers; aborting it later removes only that listener',
		guarantees: ['G19', 'G20'],
		async run(d) {
			const ns = unique('listen-abort')
			const a = await d.open()
			const b = await d.open()
			await ready(a, ns)
			await ready(b, ns)
			await b.agent.listenSigned(ns, 'sig', 'dead', true)
			await b.agent.listenSigned(ns, 'sig', 'gone', false)
			await b.agent.listenSigned(ns, 'sig', 'kept', false)
			// precondition: a live listener receives, the one aborted before the call does not
			assert.equal(await a.agent.send(ns, 'sig', 1), 'sent')
			await d.until('live listeners receive', async () => {
				const list = (await b.agent.received(ns, 'kept')) as unknown[]
				return list.length === 1 && (await b.agent.received(ns, 'gone')).length === 1
			})
			assert.deepEqual(await b.agent.received(ns, 'dead'), [], 'aborted before the call')
			await b.agent.abortSignal(ns, 'gone')
			assert.equal(await a.agent.send(ns, 'sig', 2), 'sent')
			await d.until(
				'the kept listener hears the second message',
				async () => (await b.agent.received(ns, 'kept')).length === 2,
			)
			assert.equal((await b.agent.received(ns, 'gone')).length, 1, 'aborted: removed')
			assert.deepEqual(await b.agent.received(ns, 'dead'), [])
		},
	},
	{
		name: 'query unsupported: locks work, reads are unknown, claim works, open is unsupported',
		guarantees: ['G2', 'G6'],
		async run(d) {
			const plain = await d.open()
			const nsp = unique('query-on')
			assert.equal(((await ready(plain, nsp)).caps as any).query, 'supported', 'precondition')
			const bare = await d.open({ query: false })
			const ns = unique('query-off')
			const created = await bare.agent.create(ns)
			assert.equal(created.ok, true, 'createTabula never throws for a missing query')
			assert.deepEqual(await bare.agent.ready(ns), {
				locks: 'supported',
				query: 'unsupported',
				channel: 'supported',
			})
			assert.equal(await bare.agent.status(ns), 'active')
			// exclusion works: the role is taken and visible in the lock table
			assert.deepEqual(await bare.agent.claim(ns, 'editor'), { status: 'claimed' })
			assert.equal(named((await plain.locks()).held, roleName(ns, 'editor')).length, 1)
			assert.deepEqual(await bare.agent.claim(ns, 'editor'), {
				status: 'held',
				owner: { kind: 'unknown' },
			})
			// reads stay unknown or null, never vacant or empty
			assert.equal(kindOf(await bare.agent.leaderOwner(ns)), 'unknown')
			assert.equal(kindOf(await bare.agent.roleOwner(ns, 'other')), 'unknown')
			assert.equal(await bare.agent.members(ns), null)
			// open cannot confirm anything without observation
			const url = `${d.baseUrl}?conf-ns=${enc(ns)}&conf-role=viewer`
			assert.deepEqual(await bare.agent.open(ns, 'viewer', url), {
				status: 'unsupported',
				owner: null,
				window: false,
			})
			assert.equal(named((await plain.locks()).held, roleName(ns, 'viewer')).length, 0, 'no popup')
			// the leader still runs
			await bare.agent.leaderRun(ns)
			await d.until('the leader task starts', async () =>
				(await bare.agent.leaderLog(ns)).includes('start'),
			)
		},
	},
]
