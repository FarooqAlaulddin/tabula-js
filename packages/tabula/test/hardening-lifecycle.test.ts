import { createTabulaOn } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	claimed,
	gate,
	holders,
	lab,
	leaderName,
	locksOf,
	memberName,
	mountActive,
	newWorld,
} from './helpers'

// Review findings C4, C5, C6, C7, C11, C14, C19.

const untilAbort = (signal: AbortSignal) =>
	new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))

async function activeLab(options = {}, docOptions = {}) {
	const w = newWorld()
	const L = lab(w, options, docOptions)
	await w.settle()
	return { w, ...L }
}

describe('C4 destroy and restore wait for every release (G13, G14)', () => {
	it('destroy() after pagehide(persisted) settles only when the locks are released', async () => {
		const { w, t, doc, knobs } = await activeLab()
		t.leader.run(untilAbort)
		await claimed(w, t, 'r').catch(() => {})
		await w.settle()
		const slow = gate()
		knobs.slowRelease = slow.promise
		doc.fire('pagehide', true)
		await w.advance(20)
		expect(t.status()).toBe('suspended')
		expect(locksOf(w, doc).length, 'precondition: the browser still holds them').toBeGreaterThan(0)
		let done = false
		void t.destroy().then(() => {
			done = true
		})
		await w.advance(20)
		expect(done, 'destroy waits for the release already under way').toBe(false)
		slow.open()
		await w.advance(20)
		expect(done).toBe(true)
		expect(locksOf(w, doc)).toHaveLength(0)
	})

	it('a restore does not request locks while the previous epoch is still releasing', async () => {
		const { w, t, doc, knobs, requests } = await activeLab()
		const slow = gate()
		knobs.slowRelease = slow.promise
		const before = t.epochId()
		doc.fire('pagehide', true)
		await w.advance(10)
		expect(locksOf(w, doc).length, 'precondition: still held').toBeGreaterThan(0)
		doc.fire('pageshow', true)
		const after = t.epochId()
		expect(after).not.toBe(before)
		await w.advance(50)
		expect(
			requests.filter((r) => r.name === memberName(after as string)),
			'no membership request for the new epoch yet',
		).toEqual([])
		slow.open()
		await w.settle()
		expect(t.status()).toBe('active')
		expect(requests.some((r) => r.name === memberName(after as string))).toBe(true)
	})

	it('a restore behind a slow predecessor teardown waits for it too', async () => {
		const w = newWorld()
		const L = lab(w)
		await w.settle()
		const slow = gate()
		L.knobs.slowRelease = slow.promise
		void L.t.destroy()
		const t2 = createTabulaOn(L.runtime, { namespace: NS })
		L.doc.fire('pagehide', true)
		L.doc.fire('pageshow', true)
		const id = t2.epochId() as string
		await w.advance(50)
		expect(L.requests.filter((r) => r.name === memberName(id))).toEqual([])
		slow.open()
		await w.settle()
		expect(t2.status()).toBe('active')
	})
})

describe('C5 teardown state is set before any callback runs', () => {
	it('destroy() from a status listener returns the one teardown', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		let inner: Promise<void> | null = null
		t.on('status', (s) => {
			if (s === 'destroyed') inner = t.destroy()
		})
		const outer = t.destroy()
		expect(inner, 'precondition: the listener ran').not.toBeNull()
		expect(inner).toBe(outer)
		await outer
	})

	it('a remount from an abort or status listener sees the teardown, not duplicate', async () => {
		for (const via of ['abort', 'status'] as const) {
			const w = newWorld()
			const a = await mountActive(w)
			const handle = await claimed(w, a.t, 'r')
			let error: unknown = null
			let next: ReturnType<typeof createTabula> | null = null
			const remount = () => {
				try {
					next = createTabula({ namespace: NS }, a.doc)
				} catch (e) {
					error = e
				}
			}
			if (via === 'abort') handle.signal.addEventListener('abort', remount)
			else a.t.on('status', (s) => s === 'destroyed' && remount())
			const done = a.t.destroy()
			expect(error, via).toBeNull()
			expect(next, `${via}: the remount happened`).not.toBeNull()
			await done
			await w.settle()
			expect((next as any).status()).toBe('active')
			expect(holders(w, memberName((next as any).epochId())).map((h) => h.doc)).toEqual([a.doc])
		}
	})
})

describe('C6 no request and no read without a snapshot (G6, G11)', () => {
	it('a first snapshot that fails turns query unsupported and publishes nothing empty', async () => {
		const w = newWorld()
		const L = lab(w)
		L.knobs.failQuery = (call) => call === 2 // 1 is the probe
		const members: unknown[] = []
		L.t.members.on('change', (m) => members.push(m))
		await w.settle()
		expect(
			L.knobs.queries,
			'precondition: the snapshot query was made and failed',
		).toBeGreaterThanOrEqual(2)
		expect(L.t.capabilities()).toEqual({
			locks: 'supported',
			query: 'unsupported',
			channel: 'supported',
		})
		expect(L.t.status()).toBe('active')
		expect(L.t.members.list()).toBeNull()
		expect(L.t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(L.t.leader.owner()).toEqual({ kind: 'unknown' })
		expect(members).toEqual([])
	})

	it('a membership lock that cannot be taken turns locks unsupported', async () => {
		const w = newWorld()
		const L = lab(w)
		const id = L.t.epochId() as string
		L.knobs.failRequest = (name) => (name === memberName(id) ? new Error('denied') : null)
		await w.settle()
		expect(L.t.capabilities()).toMatchObject({ locks: 'unsupported', query: 'unsupported' })
		expect(L.t.status()).toBe('active')
		expect(L.t.members.list()).toBeNull()
		expect((await L.t.roles.claim('r')).status).toBe('unsupported')
		expect(w.errors.map((e) => (e as Error).message)).toContain('denied')
	})

	it('a freeze that reaches startup waits for resume before the probe lock', async () => {
		const w = newWorld()
		const L = lab(w)
		const hold = gate()
		L.knobs.holdQuery = hold.promise // the probe's query answer is held back
		await w.advance(20)
		expect(L.requests, 'precondition: nothing requested yet').toEqual([])
		L.doc.freeze()
		hold.open() // the continuation runs after the freeze event
		await w.advance(20)
		expect(L.doc.state).toBe('frozen')
		expect(
			L.requests.filter((r) => r.docState === 'frozen'),
			'no request while frozen',
		).toEqual([])
		L.knobs.holdQuery = null
		L.doc.resume()
		await w.settle()
		expect(L.t.status()).toBe('active')
		expect(L.t.members.list()?.map((m) => m.epochId)).toEqual([L.t.epochId()])
	})

	it('a freeze before the first snapshot lands emits nothing; resume completes the start', async () => {
		const w = newWorld()
		const L = lab(w)
		const hold = gate()
		L.knobs.holdCall = (call) => (call === 2 ? hold.promise : null) // 1 is the probe
		const members: unknown[] = []
		L.t.members.on('change', (m) => members.push(m))
		while (L.knobs.queries < 2) await w.advance(1)
		await w.advance(5)
		expect(L.t.status(), 'precondition: the first snapshot is still under way').toBe('initializing')
		L.doc.freeze()
		hold.open() // the answer is handled after the freeze event
		await w.advance(10)
		expect(L.doc.state).toBe('frozen')
		expect(L.t.members.list(), 'unknown while frozen').toBeNull()
		expect(L.t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(members).toEqual([])
		L.doc.resume()
		await w.settle()
		expect(L.t.status()).toBe('active')
		expect(L.t.members.list()).toHaveLength(1)
		expect(members, 'the start is announced once, at resume').toHaveLength(1)
	})
})

describe('C7 own releases show after resume, before the first refresh (G6)', () => {
	it('a leader lock released at a release-leader freeze is not read as self at resume', async () => {
		const w = newWorld()
		const a = await mountActive(w, { freeze: 'release-leader' })
		const b = await mountActive(w)
		a.t.leader.run(untilAbort)
		await w.settle()
		b.t.leader.run(untilAbort)
		await w.settle()
		expect(a.t.leader.owner()).toMatchObject({ kind: 'owned', self: true })
		a.doc.freeze()
		await w.advance(50)
		expect(
			holders(w, leaderName()).map((h) => h.doc),
			'precondition: B took it',
		).toEqual([b.doc])
		a.doc.resume()
		const owner = a.t.leader.owner()
		expect(owner.kind === 'owned' && owner.self, 'not self before the refresh').toBe(false)
		await w.settle()
		expect(a.t.leader.owner()).toMatchObject({ kind: 'owned', self: false })
	})

	it('a role released inside a frozen listener is not read as self at resume', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const handle = await claimed(w, a.t, 'r')
		a.t.channel.on('go', () => void handle.release())
		a.doc.freeze()
		b.t.channel.send('go', 1)
		await w.advance(20)
		expect(handle.reason, 'precondition: released while frozen').toBe('released')
		a.doc.resume()
		const owner = a.t.roles.owner('r')
		expect(owner.kind === 'owned' && owner.self).toBe(false)
	})
})

describe('C11 the probe belongs to the epoch (G9, G13)', () => {
	it('destroy during the probe query requests nothing afterwards', async () => {
		const w = newWorld()
		const L = lab(w)
		const hold = gate()
		L.knobs.holdQuery = hold.promise
		await w.advance(20)
		let done = false
		void L.t.destroy().then(() => {
			done = true
		})
		hold.open()
		await w.settle()
		expect(done).toBe(true)
		expect(L.requests, 'an ended epoch issues no request').toEqual([])
	})

	it('destroy waits for a probe request that is in flight', async () => {
		const w = newWorld()
		const L = lab(w)
		const hold = gate()
		L.knobs.holdResult = (name) => (name.endsWith(':probe') ? hold.promise : null)
		await w.advance(20)
		expect(
			L.requests.filter((r) => r.name.endsWith(':probe')),
			'precondition: the probe lock is requested',
		).toHaveLength(1)
		let done = false
		void L.t.destroy().then(() => {
			done = true
		})
		await w.advance(50)
		expect(done).toBe(false)
		hold.open()
		await w.settle()
		expect(done).toBe(true)
	})
})

describe('C14 a status listener that ends the epoch during activation', () => {
	it('leaves no backstop timer behind', async () => {
		const w = newWorld()
		const L = lab(w)
		L.t.on('status', (s) => {
			if (s === 'active') void L.t.destroy()
		})
		await w.settle()
		expect(L.t.status()).toBe('destroyed')
		expect([...L.timers.values()], 'no timer outlives the epoch').toEqual([])
	})

	it('and emits neither members nor restored after it', async () => {
		const w = newWorld()
		const L = lab(w)
		const seen: string[] = []
		L.t.on('status', (s) => {
			if (s === 'active') void L.t.destroy()
		})
		L.t.on('restored', () => seen.push('restored'))
		L.t.members.on('change', () => seen.push('members'))
		await w.settle()
		expect(seen).toEqual([])
	})
})

describe('C19 the first snapshot is a change from unknown (G6)', () => {
	it('leader and role listeners hear what the first snapshot shows; members is not emitted when unsupported', async () => {
		const w = newWorld()
		const b = await mountActive(w)
		b.t.leader.run(untilAbort)
		await claimed(w, b.t, 'r')
		await w.settle()
		const a = lab(w)
		const events: string[] = []
		a.t.leader.on('change', (o) => events.push(`leader:${o.kind}`))
		a.t.roles.on('change', (c) => events.push(`role:${c.role}:${c.owner.kind}`))
		await w.settle()
		expect(events.sort()).toEqual(['leader:owned', 'role:r:owned'])

		const q = lab(w, {}, { query: false })
		const m: unknown[] = []
		q.t.members.on('change', (x) => m.push(x))
		await w.settle()
		expect(q.t.status()).toBe('active')
		expect(m, 'no members event with query unsupported').toEqual([])
	})

	it('a restore hears what changed while the page was cached', async () => {
		const w = newWorld({ profile: 'chrome-158' })
		const a = await mountActive(w)
		const b = await mountActive(w)
		const c = await mountActive(w)
		b.t.leader.run(untilAbort)
		await w.settle()
		const events: string[] = []
		a.t.leader.on('change', (o) => events.push(o.kind === 'owned' ? `owned:${o.epochId}` : o.kind))
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		const gone = b.t.destroy()
		c.t.leader.run(untilAbort)
		await w.settle()
		await gone
		events.length = 0
		a.doc.restore()
		await w.settle()
		expect(events).toContain(`owned:${c.t.epochId()}`)
	})
})

// C25: a steal combined with the other lifecycle events (G11, G12, G13, G15).
describe('C25 steal x freeze / bfcache / remount', () => {
	const hang = () => new Promise<void>(() => {})
	async function stolen(policy: 'keep' | 'release-leader') {
		const w = newWorld()
		const a = await mountActive(w, { freeze: policy })
		const thief = w.document()
		const gateOpen = gate()
		const lost: string[] = []
		let runs = 0
		a.t.leader.run((signal) => {
			runs++
			signal.addEventListener('abort', () => lost.push(String(signal.reason)))
			return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
		})
		await w.settle()
		expect(runs, 'precondition').toBe(1)
		return { w, a, thief, gateOpen, lost, runs: () => runs }
	}

	for (const policy of ['keep', 'release-leader'] as const) {
		it(`stolen while frozen (${policy}): the loss is heard at resume and the task reruns after the thief leaves`, async () => {
			const { w, a, thief, gateOpen, lost, runs } = await stolen(policy)
			a.doc.freeze()
			void w.steal(thief, leaderName(), () => gateOpen.promise)
			await w.advance(100)
			a.doc.resume()
			await w.advance(100)
			expect(lost.length, 'aborted once for the freeze and/or the loss').toBeGreaterThan(0)
			expect(a.t.leader.owner()).toMatchObject({ kind: 'owned', self: false })
			gateOpen.open()
			await w.settle()
			expect(runs()).toBe(2)
			expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
			expect(w.errors).toEqual([])
		})
	}

	it('stolen, then the page enters the bfcache and restores: one hold, one running task', async () => {
		const { w, a, thief, gateOpen, runs } = await stolen('keep')
		void w.steal(thief, leaderName(), () => gateOpen.promise)
		await w.advance(50)
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		a.doc.restore()
		await w.advance(100)
		gateOpen.open()
		await w.settle()
		expect(a.t.status()).toBe('active')
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
		expect(runs()).toBeGreaterThanOrEqual(2)
		expect(w.errors).toEqual([])
	})

	it('stolen, then destroyed and remounted: the new instance leads once the thief leaves', async () => {
		const { w, a, thief, gateOpen } = await stolen('keep')
		void w.steal(thief, leaderName(), () => gateOpen.promise)
		await w.advance(50)
		const gone = a.t.destroy()
		const next = createTabula({ namespace: NS }, a.doc)
		let ran = 0
		next.leader.run((signal) => {
			ran++
			return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
		})
		await gone
		gateOpen.open()
		await w.settle()
		expect(ran).toBe(1)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
		void hang
	})
})
