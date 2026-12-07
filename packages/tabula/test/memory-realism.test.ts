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
	it('a COOP-severed window throws on closed and focus', () => {
		const w = newWorld()
		const opener = w.document()
		w.onOpen = (url) => w.document({ url, coop: true })
		let win: ReturnType<typeof opener.runtime.open> = null
		opener.gesture(() => {
			win = opener.runtime.open('https://app.test/p', 'name')
		})
		expect(win, 'precondition: a window was opened').not.toBeNull()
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
