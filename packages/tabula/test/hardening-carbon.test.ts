import { createTabulaOn } from '../src/core'
import {
	NS,
	claimed,
	codeOf,
	gate,
	ids,
	lab,
	leaderName,
	memberName,
	mountActive,
	newWorld,
	popups,
} from './helpers'

// Third critic (agy, Gemini 4 Carbon) findings on the hardened core: reviews/carbon-core.md
// (R1-R12) and reviews/carbon-contract.md (K1-K13). Each test fails on the core before the fix.

const untilAbort = (signal: AbortSignal) =>
	new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))

const isMemberLock = (name: string) => name.includes(':t:') && !name.endsWith(':probe')

describe('R1 nothing is observed before the epoch holds its membership lock (G3, G6, G13)', () => {
	it('a refresh during start does not stand in for the first snapshot: self is listed at active', async () => {
		const w = newWorld()
		const doc = w.document()
		const base = doc.runtime.locks as NonNullable<typeof doc.runtime.locks>
		const sent = gate()
		let asked = false
		// The membership request has not reached the browser yet: the table cannot show it.
		const runtime = {
			...doc.runtime,
			locks: {
				query: () => base.query(),
				request: (name: string, opts: any, cb: (lock: { name: string } | null) => unknown) => {
					if (!isMemberLock(name)) return base.request(name, opts, cb)
					asked = true
					return sent.promise.then(() => base.request(name, opts, cb))
				},
			},
		}
		const t = createTabulaOn(runtime, { namespace: NS })
		let atActive: string[] | undefined
		t.on('status', (s) => {
			if (s === 'active') atActive = ids(t)
		})
		await w.advance(50)
		expect(asked, 'precondition: the membership request is under way').toBe(true)
		doc.fire('focus')
		await w.advance(50)
		sent.open()
		await w.settle()
		expect(t.status()).toBe('active')
		expect(atActive).toEqual([t.epochId()])
	})

	it('a restore behind a slow release requests no watcher on its own previous epoch', async () => {
		const w = newWorld()
		const A = lab(w)
		await w.settle()
		const before = A.t.epochId() as string
		const slow = gate()
		A.knobs.slowRelease = slow.promise
		A.doc.fire('pagehide', true)
		await w.advance(10)
		A.doc.fire('pageshow', true)
		A.doc.fire('focus')
		await w.advance(100)
		expect(A.t.status(), 'precondition: the restore waits for the release').toBe('initializing')
		const watchers = A.requests.filter((r) => r.name === memberName(before))
		expect(watchers, 'no request for the old epoch, held or watched').toHaveLength(1)
		slow.open()
		await w.settle()
		expect(A.t.status()).toBe('active')
		expect(ids(A.t)).toEqual([A.t.epochId()])
	})
})

describe('R2 a snapshot taken before a freeze decides nothing after it (G6, G8, G11, G17)', () => {
	it('a query answered while frozen requests no lock', async () => {
		const w = newWorld()
		const A = lab(w)
		await w.settle()
		const answer = gate()
		A.knobs.holdQuery = answer.promise
		const B = await mountActive(w)
		expect(B.t.status(), 'precondition: the peer is active').toBe('active')
		await w.advance(100)
		expect(A.knobs.queries, 'precondition: A queried after the join').toBeGreaterThan(1)
		A.doc.freeze()
		const count = A.requests.length
		answer.open()
		await w.advance(100)
		expect(A.requests.slice(count).filter((r) => r.docState === 'frozen')).toEqual([])
	})

	it('after resume, reads are unknown until a snapshot taken after the resume', async () => {
		const w = newWorld()
		const A = lab(w)
		const B = await mountActive(w)
		await claimed(w, B.t, 'r')
		await w.settle()
		const dead = B.t.epochId()
		expect(A.t.roles.owner('r'), 'precondition: A sees B').toMatchObject({ epochId: dead })
		const heard: unknown[] = []
		A.t.roles.on('change', (c) => heard.push(c.owner))
		const answer = gate()
		A.knobs.holdQuery = answer.promise
		A.doc.fire('focus')
		await w.advance(100) // captured with B owning r
		A.doc.freeze()
		await B.doc.close()
		await w.advance(100)
		A.doc.resume()
		expect(A.t.roles.owner('r')).not.toMatchObject({ epochId: dead })
		A.knobs.holdQuery = null
		answer.open()
		await w.settle()
		expect(A.t.roles.owner('r')).toEqual({ kind: 'vacant' })
		expect(heard).not.toContainEqual(expect.objectContaining({ epochId: dead }))
	})

	it('an open timeout that waited on a query is not decided while frozen', async () => {
		const w = newWorld()
		const A = lab(w)
		await w.settle()
		popups(w, 'r', { token: false })
		const answer = gate()
		const result = A.doc.gesture(() =>
			A.t.roles.open('r', 'https://app.test/x', { timeoutMs: 300 }),
		)
		A.knobs.holdQuery = answer.promise
		await w.advance(250) // the child claims; A's query of it is held
		const queried = A.knobs.queries
		await w.advance(100) // the timeout fires and waits for that query
		expect(A.knobs.queries, 'precondition: the timer found a query in flight').toBe(queried)
		A.doc.freeze()
		A.knobs.holdQuery = null
		answer.open()
		await w.advance(10)
		let settled = false
		void result.then(() => {
			settled = true
		})
		await w.advance(10)
		expect(settled, 'nothing is decided while frozen').toBe(false)
		A.doc.resume()
		await w.settle()
		expect(await result).toMatchObject({ status: 'owned-unverified' })
	})
})

describe('R3 resume decides on a snapshot taken after it (G1, G15)', () => {
	it('a task registered while frozen does not start under a lock stolen meanwhile', async () => {
		const w = newWorld()
		const A = lab(w, { freeze: 'keep' })
		const B = await mountActive(w)
		await w.settle()
		A.t.leader.run(untilAbort)
		await w.settle()
		expect(A.t.leader.owner(), 'precondition: A leads').toMatchObject({ self: true })
		A.doc.freeze()
		let started = 0
		A.t.leader.run((signal) => {
			started++
			return untilAbort(signal)
		})
		void w.steal(B.doc, leaderName(), () => new Promise(() => {}))
		await w.advance(10)
		A.doc.resume()
		expect(started, 'not at resume').toBe(0)
		expect(A.t.leader.owner()).not.toMatchObject({ self: true })
		await w.settle()
		expect(started, 'not while B holds the stolen lock').toBe(0)
	})
})

describe('R5 a listener is never called after its signal aborted (G20)', () => {
	it('a claim and a listener sharing one signal', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const c = new AbortController()
		const result = t.roles.claim('r', { signal: c.signal })
		await w.settle()
		expect((await result).status, 'precondition').toBe('claimed')
		const heard: unknown[] = []
		t.roles.on('change', (x) => heard.push(x), { signal: c.signal })
		c.abort()
		expect(heard).toEqual([])
	})
})

describe('R6 argument checks throw invalid-argument before anything starts (G16, G17, G21)', () => {
	it('a signal that is not an AbortSignal', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const bad = { signal: {} as AbortSignal }
		expect(codeOf(() => t.roles.claim('r', bad))).toBe('invalid-argument')
		expect(codeOf(() => t.on('status', () => {}, bad))).toBe('invalid-argument')
		expect(codeOf(() => t.leader.run(untilAbort, bad))).toBe('invalid-argument')
		let opened = 0
		w.onOpen = () => {
			opened++
			return null
		}
		expect(codeOf(() => doc.gesture(() => t.roles.open('r', '/x', bad)))).toBe('invalid-argument')
		expect(codeOf(() => doc.gesture(() => t.roles.open('r', '/x', null as never)))).toBe(
			'invalid-argument',
		)
		expect(codeOf(() => t.roles.claim('r', 5 as never))).toBe('invalid-argument')
		await w.settle()
		expect(opened).toBe(0)
		expect(t.roles.owner('r')).toEqual({ kind: 'vacant' })
	})

	it('an open whose window.open ends the instance still settles', async () => {
		const w = newWorld()
		const doc = w.document()
		const base = doc.runtime
		const t = createTabulaOn(
			{
				...base,
				open: (url: string, target: string, features?: string) => {
					void t.destroy()
					return base.open(url, target, features)
				},
			},
			{ namespace: NS },
		)
		await w.settle()
		const result = doc.gesture(() => t.roles.open('r', '/x'))
		await w.settle()
		let value: unknown = 'pending'
		void result.then((v) => {
			value = v
		})
		await w.advance(10)
		expect(value).toMatchObject({ status: 'destroyed' })
	})
})

describe('R7 a destroy that lingers for its releases still closes its channel at pagehide (G10)', () => {
	it('destroy, then pagehide(persisted) before the locks are released', async () => {
		const w = newWorld()
		const A = lab(w)
		await w.settle()
		const slow = gate()
		A.knobs.slowRelease = slow.promise
		void A.t.destroy()
		await w.advance(5)
		const open = () =>
			[...(w.ports.get(`tabula-js:v2:${NS}`) ?? [])].filter((p) => p.doc === A.doc && !p.closed)
		expect(open().length, 'precondition: the channel lingers for the last nudge').toBe(1)
		A.doc.fire('pagehide', true)
		expect(open()).toEqual([])
		slow.open()
		await w.settle()
		expect(w.errors).toEqual([])
	})
})

describe('R8 a refused claim answers what is true when it settles (G16)', () => {
	it('aborted when the signal aborted before the refusal', async () => {
		const w = newWorld()
		const A = await mountActive(w)
		const B = await mountActive(w)
		await claimed(w, B.t, 'r')
		const c = new AbortController()
		const result = A.t.roles.claim('r', { signal: c.signal })
		c.abort()
		await w.settle()
		expect(await result).toEqual({ status: 'aborted' })
	})

	it('unsupported when the request itself was rejected', async () => {
		const w = newWorld()
		const A = lab(w)
		await w.settle()
		A.knobs.failRequest = (name) => (name.includes(':view:') ? new Error('blocked') : null)
		const result = A.t.roles.claim('r')
		await w.settle()
		expect(await result).toEqual({ status: 'unsupported' })
	})
})

describe('R9 restore and query-less peers', () => {
	it('a role that went vacant while suspended is heard as vacant at restore (G6)', async () => {
		const w = newWorld()
		const A = await mountActive(w)
		const B = await mountActive(w)
		const handle = await claimed(w, B.t, 'r')
		await w.settle()
		const heard: Array<{ role: string; owner: { kind: string } }> = []
		A.t.roles.on('change', (c) => heard.push(c))
		await A.doc.enterCache()
		expect(A.t.status(), 'precondition: suspended').toBe('suspended')
		await handle.release()
		await w.settle()
		expect(A.doc.restore()).toBe(true)
		await w.settle()
		expect(A.t.status()).toBe('active')
		expect(heard.at(-1)).toEqual({ role: 'r', owner: { kind: 'vacant' } })
	})

	it('a peer without query still holds its membership lock and is named (G3)', async () => {
		const w = newWorld()
		const A = await mountActive(w)
		const B = await mountActive(w, {}, { query: false })
		expect(B.t.capabilities()).toMatchObject({ locks: 'supported', query: 'unsupported' })
		await claimed(w, B.t, 'r')
		await w.settle()
		expect(A.t.roles.owner('r')).toEqual({ kind: 'owned', epochId: B.t.epochId(), self: false })
	})
})

describe('R11 a second open of a pending role (G17)', () => {
	it('keeps its own signal', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		popups(w, null)
		const first = doc.gesture(() => t.roles.open('r', '/x', { timeoutMs: 60_000 }))
		await w.advance(20)
		const c = new AbortController()
		const second = doc.gesture(() => t.roles.open('r', '/x', { signal: c.signal }))
		c.abort()
		await w.advance(10)
		expect(await second).toMatchObject({ status: 'aborted' })
		let firstDone = false
		void first.then(() => {
			firstDone = true
		})
		await w.advance(10)
		expect(firstDone, 'the first caller still waits').toBe(false)
	})

	it('a confirmation after the caller aborted still binds the window to its owner', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, 'r')
		const c = new AbortController()
		const first = doc.gesture(() => t.roles.open('r', '/x', { signal: c.signal }))
		c.abort()
		expect(await first).toMatchObject({ status: 'aborted' })
		await w.settle()
		expect(children[0]?.handle, 'precondition: the popup claimed').toBeTruthy()
		const again = await doc.gesture(() => t.roles.open('r', '/x'))
		expect(again).toMatchObject({ status: 'focused' })
	})
})

describe('R12 handle listeners after destroy (G13)', () => {
	it('throw destroyed', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const handle = await claimed(w, t, 'r')
		await t.destroy()
		expect(codeOf(() => handle.on('focus-request', () => {}))).toBe('destroyed')
	})
})

describe('K1 a leader invocation aborts its signal however it ends (G15)', () => {
	it('completed and error', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const signals: AbortSignal[] = []
		t.leader.run((signal) => {
			signals.push(signal)
		})
		t.leader.run(async (signal) => {
			signals.push(signal)
			throw new Error('boom')
		})
		await w.settle()
		expect(signals.map((s) => [s.aborted, s.reason])).toEqual([
			[true, 'completed'],
			[true, 'error'],
		])
		w.errors.length = 0
	})

	it('stop() settles at destroy even if the task ignores its signal', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const registration = t.leader.run(() => new Promise(() => {}))
		await w.settle()
		let stopped = false
		void registration.stop().then(() => {
			stopped = true
		})
		await w.advance(10)
		expect(stopped, 'precondition: the task never settles').toBe(false)
		await t.destroy()
		await w.advance(10)
		expect(stopped).toBe(true)
	})
})

describe('K2 a frozen instance says so (G11)', () => {
	it('status is frozen between freeze and resume', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const seen: string[] = []
		t.on('status', (s) => seen.push(s))
		doc.freeze()
		expect(t.status()).toBe('frozen')
		doc.resume()
		expect(t.status()).toBe('active')
		expect(seen).toEqual(['frozen', 'active'])
	})
})

describe('K3 open takes same-origin http(s) URLs only (G17)', () => {
	it('throws invalid-argument for another origin or scheme', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		for (const url of ['https://elsewhere.test/x', 'javascript:alert(1)', 'data:text/html,x'])
			expect(
				codeOf(() => doc.gesture(() => t.roles.open('r', url))),
				url,
			).toBe('invalid-argument')
	})
})

describe('R10 a lock lost to a steal is never read as vacant (G6)', () => {
	it('the leader: unknown until a snapshot taken after the loss, then the thief', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const thief = w.document()
		const release = gate()
		a.t.leader.run(
			(signal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
		)
		await w.settle()
		// precondition: A leads and reads itself as the leader
		expect(a.t.leader.owner()).toMatchObject({ kind: 'owned', self: true })
		const seen: string[] = []
		a.t.leader.on('change', (owner) => seen.push(owner.kind))
		void w.steal(thief, leaderName(), () => release.promise)
		for (let i = 0; i < 40; i++) {
			await w.advance(5)
			seen.push(`read:${a.t.leader.owner().kind}`)
		}
		expect(seen.filter((kind) => kind.endsWith('vacant'))).toEqual([])
		expect(a.t.leader.owner()).toMatchObject({ kind: 'owned', self: false })
		release.open()
		await w.settle()
	})
})
