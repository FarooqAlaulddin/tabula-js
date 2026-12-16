import { type OpenResult, createTabulaOn } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	claimed,
	codeOf,
	gate,
	holders,
	lab,
	mountActive,
	newWorld,
	popups,
	roleName,
	watchSignal,
} from './helpers'

// Review findings C1 (claim), C13, C15, C17, C18, C21.

const URL1 = 'https://app.test/popup'

async function activeLab(options = {}, docOptions = {}) {
	const w = newWorld()
	const L = lab(w, options, docOptions)
	await w.settle()
	return { w, ...L }
}

describe('C1 claim and its signal (G16)', () => {
	it('aborted before the grant callback runs: the lock is released and the result is aborted', async () => {
		const { w, t, granted, requests } = await activeLab()
		const c = new AbortController()
		const p = t.roles.claim('r', { signal: c.signal })
		expect(
			requests.some((r) => r.name === roleName('r')),
			'precondition: requested',
		).toBe(true)
		expect(granted, 'precondition: the grant callback has not run').not.toContain(roleName('r'))
		c.abort()
		await w.settle()
		await expect(p).resolves.toEqual({ status: 'aborted' })
		expect(holders(w, roleName('r'))).toHaveLength(0)
		expect(t.roles.owner('r')).toEqual({ kind: 'vacant' })
	})

	it('aborted by a change listener during the grant: the handle ends and the result is aborted', async () => {
		const { w, t } = await activeLab()
		const c = new AbortController()
		t.roles.on('change', (e) => {
			if (e.owner.kind === 'owned') c.abort()
		})
		const p = t.roles.claim('r', { signal: c.signal })
		await w.settle()
		expect(c.signal.aborted, 'precondition: the listener aborted').toBe(true)
		await expect(p).resolves.toEqual({ status: 'aborted' })
		expect(holders(w, roleName('r'))).toHaveLength(0)
	})

	it('aborting after the claim releases the handle, and the listener is gone once it ends', async () => {
		const { w, t } = await activeLab()
		const c = new AbortController()
		const spy = watchSignal(c.signal)
		const r = await Promise.all([t.roles.claim('r', { signal: c.signal }), w.settle()]).then(
			([x]) => x,
		)
		if (r.status !== 'claimed') throw new Error(r.status)
		expect(spy.live(), 'precondition: listening').toBe(1)
		await r.handle.release()
		expect(spy.live()).toBe(0)
		const second = await Promise.all([t.roles.claim('r', { signal: c.signal }), w.settle()]).then(
			([x]) => x,
		)
		if (second.status !== 'claimed') throw new Error(second.status)
		c.abort()
		await w.settle()
		expect(second.handle.reason).toBe('released')
		expect(holders(w, roleName('r'))).toHaveLength(0)
	})

	it('a refused claim leaves no listener on the signal', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await claimed(w, a.t, 'r')
		const c = new AbortController()
		const spy = watchSignal(c.signal)
		const result = await Promise.all([b.t.roles.claim('r', { signal: c.signal }), w.settle()]).then(
			([x]) => x,
		)
		expect(result.status).toBe('held')
		expect(spy.live()).toBe(0)
	})
})

describe('C21 precedence and arguments', () => {
	it('every on() after destroy throws destroyed, before any argument check', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		await t.destroy()
		const fn = () => {}
		expect(codeOf(() => t.channel.on('', fn))).toBe('destroyed')
		expect(codeOf(() => t.on('bad' as any, fn))).toBe('destroyed')
		expect(codeOf(() => t.members.on('bad' as any, fn))).toBe('destroyed')
		expect(codeOf(() => t.leader.on('bad' as any, fn))).toBe('destroyed')
		expect(codeOf(() => t.roles.on('bad' as any, fn))).toBe('destroyed')
		expect(codeOf(() => t.roles.claim(''))).toBe('destroyed')
		expect(codeOf(() => t.roles.open('', URL1))).toBe('destroyed')
	})

	it('claim and open answer not-ready while frozen or suspended, even with locks unsupported', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { locks: false })
		expect(await a.t.roles.claim('r')).toEqual({ status: 'unsupported' })
		a.doc.freeze()
		expect(await a.t.roles.claim('r'), 'frozen claim').toEqual({ status: 'not-ready' })
		expect(await a.t.roles.open('r', URL1), 'frozen open').toEqual({ status: 'not-ready' })
		a.doc.resume()
		a.doc.fire('pagehide', true)
		expect(a.t.status()).toBe('suspended')
		expect(await a.t.roles.claim('r'), 'suspended claim').toEqual({ status: 'not-ready' })
		expect(await a.t.roles.open('r', URL1), 'suspended open').toEqual({ status: 'not-ready' })
	})

	it('a refused claim that is overtaken by suspension or destroy reports not-ready', async () => {
		for (const event of ['destroy', 'suspend'] as const) {
			const w = newWorld()
			const a = await mountActive(w)
			const L = lab(w)
			await w.settle()
			await claimed(w, a.t, 'r')
			const hold = gate()
			L.knobs.holdQuery = hold.promise
			const p = L.t.roles.claim('r')
			await w.advance(10) // refused, now waiting for the snapshot
			expect(
				holders(w, roleName('r')).map((h) => h.doc),
				'precondition: refused',
			).toEqual([a.doc])
			if (event === 'destroy') void L.t.destroy()
			else L.doc.fire('pagehide', true)
			hold.open()
			await w.settle()
			expect(await p, event).toEqual({ status: 'not-ready' })
		}
	})

	it('null freeze or openParam is invalid, only undefined takes the default', () => {
		const w = newWorld()
		const doc = w.document()
		expect(codeOf(() => createTabula({ namespace: NS, freeze: null as any }, doc))).toBe(
			'invalid-argument',
		)
		expect(codeOf(() => createTabula({ namespace: NS, openParam: null as any }, doc))).toBe(
			'invalid-argument',
		)
		const t = createTabula({ namespace: NS, freeze: undefined, openParam: undefined }, doc)
		expect(t.status()).toBe('initializing')
	})
})

describe('C17 locks supported, query unsupported (G2)', () => {
	it('claim works, open answers unsupported, observation stays unknown', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { query: false })
		expect(a.t.capabilities()).toEqual({
			locks: 'supported',
			query: 'unsupported',
			channel: 'supported',
		})
		expect((await Promise.all([a.t.roles.claim('r'), w.settle()]))[0].status).toBe('claimed')
		expect(await a.doc.gesture(() => a.t.roles.open('r2', URL1))).toEqual({ status: 'unsupported' })
		expect(a.t.roles.owner('r2')).toEqual({ kind: 'unknown' })
	})
})

describe('C18 open arguments and platform failures (G21)', () => {
	it('url must be a string or a URL', async () => {
		const { t } = await activeLab()
		for (const bad of [null, 5, undefined, {}, ['a']])
			expect(
				codeOf(() => t.roles.open('r', bad as any)),
				String(bad),
			).toBe('invalid-argument')
		expect(codeOf(() => t.roles.open('r', new URL(URL1)))).not.toBe('invalid-argument')
	})

	it('focus() throwing on a pending window does not escape', async () => {
		const w = newWorld()
		const L = lab(w)
		await w.settle()
		const win = {
			closed: false,
			close: () => {},
			focus: () => {
				throw new Error('severed')
			},
		}
		const t = createTabulaOn({ ...L.runtime, open: () => win }, { namespace: 'other' })
		await w.settle()
		const seen: string[] = []
		void L.doc.gesture(() => t.roles.open('r', URL1)).then((r) => seen.push(r.status))
		expect(() => {
			void L.doc.gesture(() => t.roles.open('r', URL1))
		}).not.toThrow()
		await w.advance(5)
		expect(seen, 'the window that cannot be focused is replaced').toEqual(['superseded'])
	})

	it('window.open throwing is a blocked result, reported', async () => {
		const w = newWorld()
		const L = lab(w)
		await w.settle()
		const t = createTabulaOn(
			{
				...L.runtime,
				open: () => {
					throw new Error('popup refused')
				},
			},
			{ namespace: 'other' },
		)
		await w.settle()
		let result: OpenResult | undefined
		expect(() => {
			result = undefined
			void L.doc
				.gesture(() => t.roles.open('r', URL1))
				.then((r) => {
					result = r
				})
		}).not.toThrow()
		await w.settle()
		expect(result).toEqual({ status: 'blocked' })
		expect(w.errors.map((e) => (e as Error).message)).toContain('popup refused')
	})

	it('a COOP-severed window is dropped, not focused or thrown on', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		w.onOpen = (url) => w.document({ url, coop: true })
		const first = a.doc.gesture(() => a.t.roles.open('r', URL1, { timeoutMs: 100 }))
		expect(() => a.doc.gesture(() => a.t.roles.open('r', URL1, { timeoutMs: 100 }))).not.toThrow()
		await w.settle()
		expect((await first).status).toMatch(/superseded|timeout/)
	})
})

describe('C15 the unverified grace restarts when the role goes vacant', () => {
	it('a later unverified owner is reported after one grace period, not the open timeout', async () => {
		const w = newWorld()
		popups(w, null) // the opened window never claims
		const a = await mountActive(w)
		const b = await mountActive(w)
		const c = await mountActive(w)
		let result: OpenResult | null = null
		void a.doc
			.gesture(() => a.t.roles.open('r', URL1))
			.then((r) => {
				result = r
			})
		await w.advance(20)
		const claiming = b.t.roles.claim('r')
		await w.advance(20)
		const handle = await claiming
		if (handle.status !== 'claimed') throw new Error(handle.status)
		expect(a.t.roles.owner('r').kind, 'precondition: B owns it').toBe('owned')
		await handle.handle.release()
		await w.advance(20)
		expect(a.t.roles.owner('r').kind, 'precondition: vacant again').toBe('vacant')
		await w.advance(1500)
		expect(result, 'precondition: the first grace passed without settling').toBeNull()
		void c.t.roles.claim('r')
		await w.advance(1200)
		expect((result as OpenResult | null)?.status).toBe('owned-unverified')
	})
})

describe('C13 open confirmation across freeze (G11, G17)', () => {
	it('an overdue open timeout waits for the snapshot taken at resume', async () => {
		const w = newWorld()
		popups(w, 'r')
		const a = await mountActive(w)
		let result: OpenResult | null = null
		void a.doc
			.gesture(() => a.t.roles.open('r', URL1, { timeoutMs: 2000 }))
			.then((r) => {
				result = r
			})
		a.doc.freeze()
		await w.advance(500)
		expect(holders(w, roleName('r')), 'precondition: the child claimed').toHaveLength(1)
		await w.advance(5000)
		expect(result, 'precondition: nothing settled while frozen').toBeNull()
		a.doc.resume()
		await w.settle()
		expect((result as OpenResult | null)?.status).toBe('opened')
	})

	it('an open confirmation caught by a freeze is replayed at resume', async () => {
		const w = newWorld()
		popups(w, 'r')
		const L = lab(w)
		await w.settle()
		let result: OpenResult | null = null
		const hold = gate()
		L.doc.fire('focus') // a snapshot in flight that predates the child's claim
		L.knobs.holdQuery = hold.promise
		void L.doc
			.gesture(() => L.t.roles.open('r', URL1))
			.then((r) => {
				result = r
			})
		await w.advance(200)
		expect(holders(w, roleName('r')), 'precondition: the child claimed meanwhile').toHaveLength(1)
		L.doc.freeze()
		hold.open() // the stale answer reaches the page after the freeze
		await w.advance(10)
		L.knobs.holdQuery = null
		expect(result).toBeNull()
		L.doc.resume()
		await w.settle()
		expect((result as OpenResult | null)?.status).toBe('opened')
	})
})
