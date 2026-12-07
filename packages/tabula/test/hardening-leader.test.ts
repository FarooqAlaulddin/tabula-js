import { createTabulaOn } from '../src/core'
import { NS, gate, holders, lab, leaderName, mountActive, newWorld, watchSignal } from './helpers'

// Review findings C2, C3, C10, C12 (leader queue), and the leader half of C1/C25.

const never = () => new Promise<void>(() => {})
const untilAbort = (signal: AbortSignal) =>
	new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))

async function activeLab(options = {}, docOptions = {}, seed = 1) {
	const w = newWorld({ seed })
	const L = lab(w, options, docOptions)
	await w.settle()
	return { w, ...L }
}

describe('C2 the leader lock is idle only by the hold, not by the epoch', () => {
	it('stopping the one running registration releases the lock though an older run is unsettled (G15)', async () => {
		const { w, t, doc } = await activeLab({ freeze: 'release-leader' })
		let signal1!: AbortSignal
		let runs2 = 0
		const reg1 = t.leader.run((s) => {
			signal1 = s
			return never()
		})
		const reg2 = t.leader.run((s) => {
			runs2++
			return untilAbort(s)
		})
		await w.settle()
		expect(runs2).toBe(1)

		doc.freeze()
		await w.advance(10)
		// precondition: the frozen run aborted, reg1 never settles, the lock went away
		expect(signal1.aborted).toBe(true)
		expect(holders(w, leaderName())).toHaveLength(0)
		doc.resume()
		await w.settle()
		expect(runs2, 'reg2 ran again under the new hold').toBe(2)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])

		await reg2.stop()
		expect(
			holders(w, leaderName()),
			'no registration is running, the lock is released',
		).toHaveLength(0)
		void reg1
	})

	it('after a steal the same holds', async () => {
		const { w, t, doc } = await activeLab()
		let signal1!: AbortSignal
		let runs2 = 0
		t.leader.run((s) => {
			signal1 = s
			return never()
		})
		const reg2 = t.leader.run((s) => {
			runs2++
			return untilAbort(s)
		})
		await w.settle()
		const thief = gate()
		void w.steal(mountThief(w), leaderName(), () => thief.promise)
		await w.settle()
		expect(signal1.aborted, 'precondition: lost').toBe(true)
		expect(holders(w, leaderName()).map((h) => h.doc)).not.toContain(doc)
		thief.open()
		await w.settle()
		expect(runs2, 'reg2 ran again after the thief left').toBe(2)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
		await reg2.stop()
		expect(holders(w, leaderName())).toHaveLength(0)
	})
})

function mountThief(w: ReturnType<typeof newWorld>) {
	return w.document()
}

describe('C3 releasing while frozen under keep (G11, G15)', () => {
	it('stop() inside a frozen channel listener releases the leader lock before it resolves', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		let stopped = false
		const reg = a.t.leader.run(untilAbort)
		await w.settle()
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
		a.t.channel.on('go', () => {
			expect(a.doc.state, 'the listener runs while frozen').toBe('frozen')
			void reg.stop().then(() => {
				stopped = true
			})
		})
		a.doc.freeze()
		b.t.channel.send('go', 1)
		await w.advance(20)
		expect(stopped).toBe(true)
		expect(holders(w, leaderName()), 'the lock is released').toHaveLength(0)
	})

	it('a task completing while frozen releases the lock', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		let finish!: () => void
		const reg = a.t.leader.run(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve
				}),
		)
		await w.settle()
		a.t.channel.on('go', () => finish())
		a.doc.freeze()
		b.t.channel.send('go', 1)
		await w.advance(20)
		expect(a.doc.state).toBe('frozen')
		await expect(reg.done).resolves.toEqual({ reason: 'completed' })
		expect(holders(w, leaderName())).toHaveLength(0)
	})
})

describe('C10 tasks start only under the grant that is still live', () => {
	it('a leader listener that suspends the page leaves the tasks unstarted', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		let ran = 0
		a.t.leader.on('change', () => a.doc.fire('pagehide', true))
		a.t.leader.run(() => {
			ran++
			return never()
		})
		await w.settle()
		expect(a.t.status(), 'precondition: the listener ran').toBe('suspended')
		expect(ran).toBe(0)
		expect(holders(w, leaderName())).toHaveLength(0)
	})

	it('a leader listener that freezes a release-leader tab leaves them unstarted until the next grant', async () => {
		const w = newWorld()
		const a = await mountActive(w, { freeze: 'release-leader' })
		let ran = 0
		let first = true
		a.t.leader.on('change', () => {
			if (first) a.doc.freeze()
			first = false
		})
		a.t.leader.run((s) => {
			ran++
			return untilAbort(s)
		})
		await w.advance(30)
		expect(a.doc.state, 'precondition: frozen by the listener').toBe('frozen')
		expect(ran, 'no task runs without the lock').toBe(0)
		expect(holders(w, leaderName())).toHaveLength(0)
		a.doc.resume()
		await w.settle()
		expect(ran).toBe(1)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([a.doc])
	})

	it('a task that suspends the page synchronously stops the loop: the next registration never starts', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		let second = 0
		a.t.leader.run(() => {
			a.doc.fire('pagehide', true)
			return never()
		})
		a.t.leader.run(() => {
			second++
			return never()
		})
		await w.settle()
		expect(a.t.status()).toBe('suspended')
		expect(second).toBe(0)
	})
})

describe('C12 a leader request that fails does not wedge the queue', () => {
	it('the failure is reported, and the next registration asks again', async () => {
		const { w, t, doc, knobs, requests } = await activeLab()
		let failed = 0
		knobs.failRequest = (name) =>
			name === leaderName() && failed++ === 0 ? new Error('denied') : null
		let first = 0
		let second = 0
		t.leader.run((s) => {
			first++
			return untilAbort(s)
		})
		await w.settle()
		expect(requests.filter((r) => r.name === leaderName())).toHaveLength(1)
		expect(w.errors.map((e) => (e as Error).message)).toContain('denied')
		expect(first).toBe(0)

		t.leader.run((s) => {
			second++
			return untilAbort(s)
		})
		await w.settle()
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
		expect([first, second]).toEqual([1, 1])
	})

	it('the next backstop tick asks again with no new registration', async () => {
		const { w, t, doc, knobs } = await activeLab()
		let failed = 0
		knobs.failRequest = (name) =>
			name === leaderName() && failed++ === 0 ? new Error('denied') : null
		let ran = 0
		t.leader.run((s) => {
			ran++
			return untilAbort(s)
		})
		await w.settle()
		expect(ran).toBe(0)
		await w.advance(16_000)
		expect(ran).toBe(1)
		expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([doc])
	})
})

describe('C1 leader.run abort listener', () => {
	it('is removed when the registration ends', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const c = new AbortController()
		const spy = watchSignal(c.signal)
		const reg = a.t.leader.run(untilAbort, { signal: c.signal })
		await w.settle()
		expect(spy.live(), 'precondition: listening').toBe(1)
		await reg.stop()
		expect(spy.live()).toBe(0)
	})

	it('is removed when the task completes and when the instance is destroyed', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const c1 = new AbortController()
		const s1 = watchSignal(c1.signal)
		a.t.leader.run(() => 1, { signal: c1.signal })
		const c2 = new AbortController()
		const s2 = watchSignal(c2.signal)
		a.t.leader.run(never, { signal: c2.signal })
		await w.settle()
		expect(s2.live(), 'precondition: still registered').toBe(1)
		expect(s1.live()).toBe(0)
		await a.t.destroy()
		expect(s2.live()).toBe(0)
	})
})

// Barrier-style: the leader grant callback and the first start are paused, then an event hits.
type Event = 'freeze' | 'bfcache' | 'destroy' | 'crash'
describe('C25 barriers on leader.run grant and on startup', () => {
	for (const event of ['freeze', 'bfcache', 'destroy', 'crash'] as Event[]) {
		for (const policy of ['keep', 'release-leader'] as const) {
			it(`the leader grant is paused, then ${event} (${policy})`, async () => {
				const w = newWorld()
				const L = lab(w, { freeze: policy })
				const b = await mountActive(w)
				await w.settle()
				const hold = gate()
				L.knobs.holdGrant = (name) => (name === leaderName() ? hold.promise : null)
				let runs = 0
				const signals: AbortSignal[] = []
				L.t.leader.run((s) => {
					runs++
					signals.push(s)
					return untilAbort(s)
				})
				b.t.leader.run(untilAbort)
				await w.advance(20)
				expect(
					L.granted,
					'precondition: the browser granted, the page has not run it',
				).not.toContain(leaderName())
				expect(holders(w, leaderName()).length).toBeLessThanOrEqual(1)
				if (event === 'freeze') {
					L.doc.freeze()
					await w.advance(10)
				} else if (event === 'bfcache') await L.doc.enterCache()
				else if (event === 'destroy') void L.t.destroy()
				else L.doc.crash()
				hold.open()
				await w.advance(50)
				if (L.doc.state === 'frozen') L.doc.resume()
				if (L.doc.state === 'cached') L.doc.restore()
				await w.settle(20_000)
				// at most one holder, and a running task always means its page holds the lock
				expect(holders(w, leaderName()).length).toBeLessThanOrEqual(1)
				const running = L.doc.state === 'dead' ? 0 : signals.filter((s) => !s.aborted).length
				const mine = holders(w, leaderName()).some((h) => h.doc === L.doc)
				if (running > 0) expect(mine, 'a live task holds the lock').toBe(true)
				if (event === 'destroy') {
					expect(runs, 'no task runs after teardown').toBe(0)
					expect(holders(w, leaderName()).some((h) => h.doc === L.doc)).toBe(false)
				}
			})
		}
	}

	for (const event of ['destroy', 'bfcache', 'freeze'] as const) {
		it(`the membership grant is paused (runEpoch), then ${event}`, async () => {
			const w = newWorld()
			const L = lab(w)
			const hold = gate()
			L.knobs.holdGrant = (name) =>
				name.includes(':t:') && !name.endsWith(':probe') ? hold.promise : null
			let runs = 0
			L.t.leader.run((s) => {
				runs++
				return untilAbort(s)
			})
			await w.advance(30)
			expect(L.granted.filter((n) => n.includes(':t:') && !n.endsWith(':probe'))).toEqual([])
			expect(L.t.status()).toBe('initializing')
			if (event === 'destroy') void L.t.destroy()
			else if (event === 'bfcache') await L.doc.enterCache()
			else L.doc.freeze()
			hold.open()
			await w.advance(50)
			if (L.doc.state === 'frozen') L.doc.resume()
			if (L.doc.state === 'cached') L.doc.restore()
			await w.settle(20_000)
			if (event === 'destroy') {
				expect(runs).toBe(0)
				expect(w.lockTable().filter((l) => l.doc === L.doc)).toEqual([])
			} else {
				expect(L.t.status()).toBe('active')
				expect(holders(w, leaderName()).map((h) => h.doc)).toEqual([L.doc])
			}
		})
	}
})
void createTabulaOn
void NS
