import {
	NS,
	claimed,
	holders,
	leaderName,
	locksOf,
	mount,
	mountActive,
	newWorld,
	pendingOn,
	roleName,
	run,
} from './helpers'

const neverSettles = () => new Promise<void>(() => {})
const onAbort = (signal: AbortSignal, after = 0) =>
	new Promise<void>((resolve) => signal.addEventListener('abort', () => setTimeout(resolve, after)))

describe('G12 a tab authority ends at the tab', () => {
	it('loss of a role is reported asynchronously with lost; claimId is a stable correlation id', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const handle = await claimed(w, t, 'r')
		const id = handle.claimId
		const thief = w.document()
		void w.steal(thief, roleName('r'), () => new Promise(() => {}))
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([thief])
		expect(handle.signal.aborted, 'the signal has not been delivered yet').toBe(false)
		await w.settle()
		expect(handle.signal.aborted).toBe(true)
		expect(handle.reason).toBe('lost')
		expect(handle.claimId).toBe(id)
		const second = await claimed(w, (await mountActive(w, { namespace: 'x' })).t, 'r')
		expect(second.claimId).not.toBe(id)
	})

	it('loss of leadership aborts the task with lost; each invocation gets a fresh lease', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const runs: Array<{ signal: AbortSignal; claimId: string }> = []
		t.leader.run((signal, lease) => {
			runs.push({ signal, claimId: lease.claimId })
			return neverSettles()
		})
		await w.settle()
		const thief = w.document()
		let giveBack!: () => void
		void w.steal(
			thief,
			leaderName(),
			() =>
				new Promise<void>((r) => {
					giveBack = r
				}),
		)
		expect(runs[0]!.signal.aborted).toBe(false)
		await w.settle()
		expect(runs[0]!.signal.reason).toBe('lost')
		giveBack()
		await w.settle()
		expect(locksOf(w, doc).some((l) => l.name === leaderName())).toBe(false)
		expect(runs).toHaveLength(1)
	})

	it('teardown ends handles and tasks with destroyed, and stolen effects already started still happen', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const effects: string[] = []
		let signal!: AbortSignal
		t.leader.run(async (s) => {
			signal = s
			effects.push('started')
			await Promise.resolve()
			effects.push('after-await')
			return neverSettles()
		})
		const handle = await claimed(w, t, 'r')
		await w.settle()
		const d = t.destroy()
		expect(signal.reason).toBe('destroyed')
		expect(handle.reason).toBe('destroyed')
		expect(effects).toEqual(['started', 'after-await'])
		await w.settle()
		await d
	})
})

describe('G15 leader tasks', () => {
	const leaderRequests = (w: any) => w.lockTable().filter((l: any) => l.name === leaderName())

	it('queues only while a registration is active and the instance is active', async () => {
		const w = newWorld()
		const { t } = mount(w)
		const reg = t.leader.run((s) => onAbort(s))
		expect(leaderRequests(w)).toEqual([])
		await w.settle()
		expect(t.status()).toBe('active')
		expect(leaderRequests(w).length).toBe(1)
		await run(w, () => reg.stop())
		expect(leaderRequests(w)).toEqual([])
	})

	it('without a registration the instance never touches the leader lock', async () => {
		const w = newWorld()
		await mountActive(w)
		expect(leaderRequests(w)).toEqual([])
	})

	it('on grant every active task runs with its own signal and lease', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const seen: Array<{ s: AbortSignal; id: string }> = []
		for (let i = 0; i < 3; i++)
			t.leader.run((s, lease) => {
				seen.push({ s, id: lease.claimId })
				return neverSettles()
			})
		await w.settle()
		expect(seen).toHaveLength(3)
		expect(new Set(seen.map((x) => x.s)).size).toBe(3)
		expect(new Set(seen.map((x) => x.id)).size).toBe(3)
		expect(leaderRequests(w).length).toBe(1)
	})

	it('stop() aborts with stopped and releases the lock only after the task settled', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		let signal!: AbortSignal
		const reg = t.leader.run((s) => {
			signal = s
			return new Promise<void>((resolve) =>
				s.addEventListener('abort', () => doc.runtime.setTimeout(resolve, 100)),
			)
		})
		await w.settle()
		expect(holders(w, leaderName()).length).toBe(1)
		let stopped = false
		const p = reg.stop().then(() => {
			stopped = true
		})
		expect(signal.reason).toBe('stopped')
		await w.advance(50)
		expect(stopped).toBe(false)
		expect(holders(w, leaderName()).length).toBe(1)
		await w.advance(100)
		await p
		expect(holders(w, leaderName())).toEqual([])
		await expect(reg.done).resolves.toEqual({ reason: 'stopped' })
	})

	it('the lock stays while another registration is active', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const a = t.leader.run((s) => onAbort(s))
		t.leader.run(neverSettles)
		await w.settle()
		await run(w, () => a.stop())
		expect(holders(w, leaderName()).length).toBe(1)
	})

	it('a task that never settles keeps the lock until destroy, and done settles at once on destroy', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const reg = t.leader.run(neverSettles)
		await w.settle()
		let stopped = false
		void reg.stop().then(() => {
			stopped = true
		})
		await w.settle(60_000)
		expect(stopped).toBe(false)
		expect(holders(w, leaderName()).length).toBe(1)
		const d = t.destroy()
		await expect(reg.done).resolves.toEqual({ reason: 'destroyed' })
		await w.settle()
		await d
		expect(holders(w, leaderName())).toEqual([])
	})

	it('a task that throws or rejects without an abort is reported and ends with error', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const boom = new Error('boom')
		const sync = t.leader.run(() => {
			throw boom
		})
		await w.settle()
		await expect(sync.done).resolves.toEqual({ reason: 'error', error: boom })
		expect(w.errors).toEqual([boom])
		const bad = new Error('bad')
		const async_ = t.leader.run(() => Promise.reject(bad))
		await w.settle()
		await expect(async_.done).resolves.toEqual({ reason: 'error', error: bad })
		expect(w.errors).toEqual([boom, bad])
		expect(holders(w, leaderName())).toEqual([])
	})

	it('a task that returns without an abort completes, and releases the lock', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const reg = t.leader.run(() => 'ok')
		await w.settle()
		await expect(reg.done).resolves.toEqual({ reason: 'completed' })
		expect(holders(w, leaderName())).toEqual([])
		expect(w.errors).toEqual([])
	})

	it('a throw after an abort is ignored: not reported, not an end', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const reg = t.leader.run(
			(s) => new Promise((_, rej) => s.addEventListener('abort', () => rej(new Error('late')))),
		)
		await w.settle()
		const thief = w.document()
		void w.steal(thief, leaderName(), () => new Promise(() => {}))
		await w.settle()
		expect(w.errors).toEqual([])
		let ended = false
		void reg.done.then(() => {
			ended = true
		})
		await w.settle()
		expect(ended).toBe(false)
	})

	it('options.signal aborting stops the registration', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const c = new AbortController()
		let signal!: AbortSignal
		const reg = t.leader.run(
			(s) => {
				signal = s
				return onAbort(s)
			},
			{ signal: c.signal },
		)
		await w.settle()
		c.abort()
		await w.settle()
		expect(signal.reason).toBe('stopped')
		await expect(reg.done).resolves.toEqual({ reason: 'stopped' })
		expect(holders(w, leaderName())).toEqual([])
		const pre = new AbortController()
		pre.abort()
		const none = t.leader.run(() => 1, { signal: pre.signal })
		await expect(none.done).resolves.toEqual({ reason: 'stopped' })
	})

	it('done never rejects and stop() twice is the same call', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const reg = t.leader.run((s) => onAbort(s))
		await w.settle()
		const a = reg.stop()
		expect(reg.stop()).toBe(a)
		await w.settle()
		await a
		await expect(reg.stop()).resolves.toBeUndefined()
		await expect(reg.done).resolves.toEqual({ reason: 'stopped' })
	})

	it('a waiting registration is granted when the leader goes away', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.t.leader.run(neverSettles)
		await w.settle()
		let ran = false
		b.t.leader.run(() => {
			ran = true
		})
		await w.settle()
		expect(ran).toBe(false)
		expect(pendingOn(w, leaderName()).map((p) => p.doc)).toEqual([b.doc])
		a.doc.crash()
		await w.settle()
		expect(ran).toBe(true)
		void NS
	})
})
