import { newWorld, rawHold, rawPort } from './helpers'

// C22: the in-memory platform models the timing that real browsers show, so that the
// core is exercised against it by default.

const never = () => new Promise<void>(() => {})

describe('query is a round trip, not an instant', () => {
	it('a lock requested while a query is in flight is in the answer for some schedules and not for others', async () => {
		const seen = new Set<boolean>()
		for (let seed = 1; seed <= 60; seed++) {
			const w = newWorld({ seed })
			const a = w.document()
			const b = w.document()
			const locks = a.runtime.locks as NonNullable<typeof a.runtime.locks>
			const answer = locks.query()
			await w.advance(0.4)
			rawHold(b, 'x')
			await w.settle()
			const table = await answer
			seen.add(table.held.some((l) => l.name === 'x'))
			await w.settle()
		}
		expect([...seen].sort()).toEqual([false, true])
	})

	it('a query answers after the table was read, never before it was asked', async () => {
		const w = newWorld({ seed: 4 })
		const a = w.document()
		const start = w.now
		const answer = (a.runtime.locks as NonNullable<typeof a.runtime.locks>).query()
		await w.settle()
		await answer
		expect(w.now - start).toBeGreaterThan(0)
	})
})

describe('channel order', () => {
	it('keeps the order of one sender to one receiver on every seed', async () => {
		for (let seed = 1; seed <= 30; seed++) {
			const w = newWorld({ seed })
			const a = rawPort(w.document())
			const c = rawPort(w.document())
			for (let i = 0; i < 20; i++) a.port.post(i)
			await w.settle()
			expect(c.seen, `seed ${seed}`).toEqual(Array.from({ length: 20 }, (_, i) => i))
		}
	})

	it('does not order different senders against each other', async () => {
		const orders = new Set<string>()
		for (let seed = 1; seed <= 60; seed++) {
			const w = newWorld({ seed })
			const a = rawPort(w.document())
			const b = rawPort(w.document())
			const c = rawPort(w.document())
			a.port.post('a')
			await w.advance(0.5)
			b.port.post('b')
			await w.settle()
			orders.add(c.seen.join(''))
		}
		expect([...orders].sort()).toEqual(['ab', 'ba'])
	})
})

describe('bfcache eligibility by engine', () => {
	it('chromium-145: a pending lock request blocks caching', async () => {
		const w = newWorld({ profile: 'chromium-145' })
		const holder = w.document()
		const page = w.document()
		rawHold(holder, 'x')
		void (page.runtime.locks as NonNullable<typeof page.runtime.locks>).request('x', {}, never)
		await w.advance(10)
		await page.enterCache()
		expect(page.state).toBe('dead')
	})

	it('firefox-161: a page holding a lock is not cached, it unloads', async () => {
		const w = newWorld({ profile: 'firefox-161' })
		const page = w.document()
		rawHold(page, 'x')
		await w.advance(10)
		const events: boolean[] = []
		page.runtime.listen('pagehide', (persisted) => events.push(persisted))
		await page.enterCache()
		expect(page.state).toBe('dead')
		expect(events, 'pagehide persisted false, or none').not.toContain(true)
	})

	it('chrome-158: a page with no lock is cached and restores', async () => {
		const w = newWorld({ profile: 'chrome-158' })
		const page = w.document()
		await page.enterCache()
		expect(page.state).toBe('cached')
		expect(page.restore()).toBe(true)
	})
})

describe('a frozen holder hears its steal at resume', () => {
	it('the rejection is delivered only after resume', async () => {
		const w = newWorld()
		const a = w.document()
		const b = w.document()
		let error: unknown = null
		void (a.runtime.locks as NonNullable<typeof a.runtime.locks>)
			.request('x', {}, never)
			.catch((e) => {
				error = e
			})
		await w.advance(10)
		a.freeze()
		void w.steal(b, 'x', never)
		await w.advance(100)
		expect(error, 'nothing runs in a frozen page').toBeNull()
		a.resume()
		await w.advance(10)
		expect((error as { name?: string } | null)?.name).toBe('AbortError')
	})
})

describe('windows and documents', () => {
	it('a COOP-severed window throws on closed and focus', async () => {
		const w = newWorld()
		const opener = w.document()
		w.onOpen = (url) => w.document({ url, coop: true })
		let win: ReturnType<typeof opener.runtime.open> = null
		opener.gesture(() => {
			win = opener.runtime.open('https://app.test/p', 'name')
		})
		expect(win, 'precondition: a window was opened').not.toBeNull()
		await w.advance(10) // the document loads as a browser task
		expect(() => (win as any).closed).toThrow(/severed/)
		expect(() => (win as any).focus()).toThrow(/severed/)
	})

	it('a reload keeps the client id and the named windows', async () => {
		const w = newWorld()
		const first = w.document()
		w.onOpen = (url) => w.document({ url })
		first.gesture(() => first.runtime.open('https://app.test/p', 'name'))
		expect(first.windows.size, 'precondition').toBe(1)
		const second = await first.reload()
		expect(first.state).toBe('dead')
		expect(second.clientId).toBe(first.clientId)
		expect(second.windows).toBe(first.windows)
	})

	it('webkit-26 refuses a lock name over 1024 characters', async () => {
		const w = newWorld({ profile: 'webkit-26' })
		const doc = w.document()
		const locks = doc.runtime.locks as NonNullable<typeof doc.runtime.locks>
		const long = locks.request('x'.repeat(1025), {}, () => {}).catch((e) => e)
		const ok = locks.request('x'.repeat(1024), {}, () => {})
		await w.settle()
		expect(((await long) as { name?: string }).name).toBe('NotSupportedError')
		await expect(ok).resolves.toBeUndefined()
	})
})

describe('an insecure origin', () => {
	it('has no locks, and ids that depend only on the seed', () => {
		const ids = (seed: number, secure?: boolean) => {
			const w = newWorld({ seed })
			const doc = w.document({ secure })
			return { locks: doc.runtime.locks, ids: [doc.runtime.randomUUID(), doc.runtime.randomUUID()] }
		}
		expect(ids(1, false).locks).toBeNull()
		expect(ids(1).ids).toEqual(ids(1, false).ids)
		expect(ids(1).ids).not.toEqual(ids(2).ids)
		expect(ids(1).ids[0]).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		)
	})
})

describe('document loads', () => {
	it('every new document, a reload included, gets pageshow with persisted false as its first task', async () => {
		const w = newWorld()
		const first = w.document()
		expect(first.log, 'precondition: nothing ran yet').toEqual([])
		await w.advance(0)
		expect(first.log).toEqual(['pageshow'])
		const second = await first.reload()
		expect(second.log, 'precondition: the new document has not run yet').toEqual([])
		await w.advance(0)
		expect(second.log).toEqual(['pageshow'])
	})
})

describe('window.open', () => {
	const open = (opener: ReturnType<ReturnType<typeof newWorld>['document']>, target: string) =>
		opener.runtime.open('https://app.test/p', target)

	it('consumes the activation: a second open in the same gesture is blocked', () => {
		const w = newWorld()
		const opener = w.document()
		w.onOpen = (url) => w.document({ url })
		let first: unknown = 'unset'
		let second: unknown = 'unset'
		opener.gesture(() => {
			first = open(opener, 'one')
			second = open(opener, 'two')
		})
		expect(first, 'precondition: the first open succeeds').not.toBeNull()
		expect(second).toBeNull()
	})

	it('a named window severed by COOP is not reused: a new window opens', async () => {
		const w = newWorld()
		const opener = w.document()
		w.onOpen = (url) => w.document({ url, coop: true })
		const first = opener.gesture(() => open(opener, 'name')) as any
		await w.advance(10)
		expect(first.severed, 'precondition: the first window is severed').toBe(true)
		const again = opener.gesture(() => open(opener, 'name')) as any
		expect(again).not.toBeNull()
		expect(again).not.toBe(first)
	})

	it('the new document loads as a browser task, and the window is open while it loads', async () => {
		const w = newWorld()
		const opener = w.document()
		const loaded: string[] = []
		w.onOpen = (url) => {
			loaded.push(url)
			return w.document({ url })
		}
		const win = opener.gesture(() => open(opener, 'name')) as any
		expect(loaded, 'precondition: not loaded inside open()').toEqual([])
		expect(win.closed).toBe(false)
		expect(win.gone).toBe(false)
		await w.advance(10)
		expect(loaded).toEqual(['https://app.test/p'])
		expect(win.doc).not.toBeNull()
		expect(win.closed).toBe(false)
	})

	it('without onOpen the window stays an open blank window until a test closes it', async () => {
		const w = newWorld()
		const opener = w.document()
		const win = opener.gesture(() => open(opener, 'name')) as any
		await w.advance(10)
		expect(win.doc, 'precondition: nothing loaded').toBeNull()
		expect(win.closed).toBe(false)
		win.close()
		expect(win.closed).toBe(true)
	})

	it('navigating a reused window closes the old document and loads the new one as a task', async () => {
		const w = newWorld()
		const opener = w.document()
		const docs: Array<ReturnType<typeof w.document>> = []
		w.onOpen = (url) => {
			const doc = w.document({ url })
			docs.push(doc)
			return doc
		}
		const win = opener.gesture(() => open(opener, 'name')) as any
		await w.advance(10)
		expect(docs.length, 'precondition: the first document loaded').toBe(1)
		const again = opener.gesture(() => open(opener, 'name'))
		expect(again).toBe(win)
		expect(docs.length, 'the second load has not run inside open()').toBe(1)
		await w.advance(10)
		expect(docs.length).toBe(2)
		expect(docs[0]?.state).toBe('dead')
		expect(win.doc).toBe(docs[1])
		expect(win.closed).toBe(false)
	})
})

describe('reload and the client id', () => {
	it.each([
		['chrome-158', true],
		['firefox-161', false],
		['webkit-26', false],
	] as const)('%s: the client id is kept on reload: %s', async (profile, keeps) => {
		const w = newWorld({ profile })
		const first = w.document()
		const second = await first.reload()
		expect(second, 'precondition: a new document').not.toBe(first)
		expect(second.clientId === first.clientId).toBe(keeps)
	})

	it('windows moved to the new document have it as their opener', async () => {
		const w = newWorld()
		const first = w.document()
		w.onOpen = (url) => w.document({ url })
		const win = first.gesture(() => first.runtime.open('https://app.test/p', 'name')) as any
		expect(win.opener, 'precondition').toBe(first)
		const second = await first.reload()
		expect(win.opener).toBe(second)
	})
})

describe('messages and the bfcache', () => {
	it('a message still in flight evicts a page that enters the cache with its port open', async () => {
		const w = newWorld()
		const sender = rawPort(w.document())
		const page = w.document()
		const receiver = rawPort(page)
		sender.port.post('hello')
		expect(receiver.seen, 'precondition: the message has not been delivered').toEqual([])
		await page.enterCache()
		expect(page.state).toBe('dead')
		expect(receiver.seen).toEqual([])
	})

	it('without a message in flight the page stays cached', async () => {
		const w = newWorld()
		const page = w.document()
		rawPort(page)
		await page.enterCache()
		expect(page.state).toBe('cached')
	})
})

describe('hidden timers', () => {
	it('hiding the page aligns the timers it already scheduled, never earlier than due', async () => {
		const w = newWorld()
		const doc = w.document()
		await w.advance(100)
		let fired = 0
		doc.runtime.setTimeout(() => fired++, 500)
		await w.advance(100)
		expect(fired, 'precondition: pending while visible').toBe(0)
		doc.setHidden(true)
		await w.advance(700)
		expect(fired, 'due at 600, aligned to 1000').toBe(0)
		await w.advance(100)
		expect(fired).toBe(1)
	})
})

describe('webkit-26 bfcache', () => {
	it('a busy page is cached on some schedules and evicted on others, like unknown', async () => {
		const seen = new Set<string>()
		for (let seed = 1; seed <= 40; seed++) {
			const w = newWorld({ profile: 'webkit-26', seed })
			const page = w.document()
			rawHold(page, 'x')
			await w.advance(10)
			expect(w.holds(page), 'precondition: the page holds a lock').toBe(true)
			await page.enterCache()
			seen.add(page.state)
		}
		expect([...seen].sort()).toEqual(['cached', 'dead'])
	})
})
