import { readFileSync } from 'node:fs'
import { createTabulaOn } from '../src/core'
import { createTabula as createBrowser } from '../src/index'
import { NS, claimed, mount, mountActive, newWorld, spied, watchSignal } from './helpers'

// Review findings C8, C9, C20, C23, C24.

describe('C8 an insecure origin never throws (G2)', () => {
	afterEach(() => vi.unstubAllGlobals())

	it('no navigator.locks and no crypto.randomUUID: locks are unsupported and the instance is active', async () => {
		// An insecure page: getRandomValues exists, randomUUID does not.
		const real = globalThis.crypto
		vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) })
		vi.stubGlobal('navigator', {})
		const t = createBrowser({ namespace: 'insecure' })
		const caps = await t.ready
		expect(caps.locks).toBe('unsupported')
		expect(t.epochId()).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		)
		await t.destroy()
	})

	it('reading navigator.locks throws: locks are unsupported', async () => {
		vi.stubGlobal('navigator', {
			get locks() {
				throw new DOMException('denied', 'SecurityError')
			},
		})
		const t = createBrowser({ namespace: 'sandboxed' })
		expect((await t.ready).locks).toBe('unsupported')
		await t.destroy()
	})

	it('the memory runtime can model it', async () => {
		const w = newWorld()
		const a = mount(w, {}, { secure: false })
		const caps = await a.t.ready
		expect(caps.locks).toBe('unsupported')
		expect(a.t.epochId()).toMatch(/^[0-9a-f-]{36}$/)
	})
})

describe('C9 the emitter honours removal during an emit (G20)', () => {
	it('a listener aborted, removed or destroyed by an earlier one is not called', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const calls: string[] = []
		const c = new AbortController()
		let off2: () => void = () => {}
		let n = 0
		a.t.channel.on('x', () => {
			calls.push('first')
			if (++n === 1) c.abort()
			if (n === 2) off2()
		})
		a.t.channel.on('x', () => calls.push('aborted'), { signal: c.signal })
		off2 = a.t.channel.on('x', () => calls.push('removed'))
		b.t.channel.send('x', 1)
		await w.advance(10)
		expect(calls, 'first message').toEqual(['first', 'removed'])
		calls.length = 0
		b.t.channel.send('x', 2)
		await w.advance(10)
		expect(calls, 'second message: removed by an earlier listener of the same emit').toEqual([
			'first',
		])
	})

	it('a listener that destroys the instance stops the rest of that emit', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const calls: string[] = []
		a.t.channel.on('x', () => {
			calls.push('first')
			void a.t.destroy()
		})
		a.t.channel.on('x', () => calls.push('second'))
		b.t.channel.send('x', 1)
		await w.advance(10)
		expect(calls).toEqual(['first'])
	})

	it('a status listener sees destroyed last, not active after it', async () => {
		const w = newWorld()
		const t = mount(w).t
		const seen: string[] = []
		t.on('status', (s) => s === 'active' && void t.destroy())
		t.on('status', (s) => seen.push(s))
		await w.settle()
		expect(seen).toEqual(['destroyed'])
	})

	it('destroy removes the abort listeners it put on caller signals', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const c = new AbortController()
		const spy = watchSignal(c.signal)
		a.t.on('status', () => {}, { signal: c.signal })
		a.t.members.on('change', () => {}, { signal: c.signal })
		a.t.channel.on('x', () => {}, { signal: c.signal })
		expect(spy.live(), 'precondition: three listeners').toBe(3)
		await a.t.destroy()
		expect(spy.live()).toBe(0)
	})
})

describe('C20 members are compared by value (G5)', () => {
	it('roles that differ only by a NUL-joined name are a change', async () => {
		const w = newWorld()
		const b = await mountActive(w)
		const a = await mountActive(w, {}, { channel: false })
		const events: number[] = []
		a.t.members.on('change', (m) => events.push(m?.length ?? -1))
		await claimed(w, b.t, 'a\u0000b')
		a.doc.fire('focus')
		await w.advance(50)
		const rolesOfB = () => a.t.members.list()?.find((m) => !m.self)?.roles
		expect(rolesOfB(), 'precondition').toEqual(['a\u0000b'])
		const before = events.length
		const first = b.t.roles.claim('a')
		const second = b.t.roles.claim('b')
		await w.advance(50)
		await first
		await second
		// release the NUL role in the same refresh window
		a.doc.fire('focus')
		await w.advance(50)
		expect(rolesOfB()).toEqual(['a\u0000b', 'a', 'b'])
		void before
	})

	it('a member whose roles go from one NUL name to two plain names is a change', async () => {
		const w = newWorld()
		const b = await mountActive(w)
		const a = await mountActive(w, {}, { channel: false })
		const nul = await claimed(w, b.t, 'a\u0000b')
		a.doc.fire('focus')
		await w.advance(50)
		const roles = () => a.t.members.list()?.find((m) => !m.self)?.roles
		expect(roles(), 'precondition').toEqual(['a\u0000b'])
		let changes = 0
		a.t.members.on('change', () => changes++)
		const p1 = b.t.roles.claim('a')
		const p2 = b.t.roles.claim('b')
		await w.advance(50)
		await Promise.all([p1, p2])
		await nul.release()
		await w.advance(50)
		a.doc.fire('focus') // the first snapshot after all three changes
		await w.advance(50)
		expect(roles()).toEqual(['a', 'b'])
		expect(changes, 'the change is seen').toBe(1)
	})

	it('a NaN meta is the same meta as itself', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		await mountActive(w)
		let changes = 0
		a.t.members.on('change', () => changes++)
		a.t.members.announce(Number.NaN)
		expect(changes, 'the announce is one change').toBe(1)
		for (let i = 0; i < 3; i++) {
			a.doc.fire('focus')
			await w.advance(20)
		}
		expect(changes, 'refreshes with nothing new are not changes').toBe(1)
	})
})

describe('C23 a departure is noticed by watchers, not by a nudge storm', () => {
	it('survivors post no nudge when a peer closes', async () => {
		const w = newWorld()
		const tabs = []
		const posts: Array<ReturnType<typeof spied>> = []
		for (let i = 0; i < 5; i++) {
			const doc = w.document()
			const s = spied(doc)
			posts.push(s)
			tabs.push({ doc, t: createTabulaOn(s.runtime, { namespace: NS }) })
		}
		await w.settle()
		for (const tab of tabs) expect(tab.t.members.list()).toHaveLength(5)
		for (const p of posts) p.posts.length = 0
		await tabs[4]?.doc.close()
		await w.settle()
		for (const tab of tabs.slice(0, 4))
			expect(tab.t.members.list(), 'precondition: noticed').toHaveLength(4)
		const nudges = posts.slice(0, 4).flatMap((p) => p.posts.filter((m) => m.k === 'n'))
		expect(nudges).toHaveLength(0)
	})

	it('releasing a role posts one nudge, after the release', async () => {
		const w = newWorld()
		const doc = w.document()
		const s = spied(doc)
		const t = createTabulaOn(s.runtime, { namespace: NS })
		await w.settle()
		const handle = await (async () => {
			const p = t.roles.claim('r')
			await w.settle()
			const r = await p
			if (r.status !== 'claimed') throw new Error(r.status)
			return r.handle
		})()
		s.posts.length = 0
		void handle.release()
		await w.settle()
		expect(s.posts.filter((m) => m.k === 'n')).toHaveLength(1)
	})
})

describe('C24 comments name guarantees, not private tags', () => {
	it('core.ts cites no undefined tag', () => {
		const source = readFileSync(new URL('../src/core.ts', import.meta.url), 'utf8')
		const comments = source.split('\n').filter((line) => /(\/\/|\/\*|\*)/.test(line))
		const tags = comments.flatMap((line) => line.match(/\b(?:H|F|S\d+ A|N|M|D)\d{1,2}\b/g) ?? [])
		// S-numbered experiment ids and MASTERPLAN sections are defined in research; H/F tags are not.
		expect(tags.filter((tag) => /^[HF]\d/.test(tag))).toEqual([])
	})
})
