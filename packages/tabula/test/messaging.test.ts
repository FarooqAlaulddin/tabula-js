import { TabulaError } from '../src/core'
import { NS, claimed, codeOf, mount, mountActive, newWorld, rawPort, run } from './helpers'

describe('G19 channel', () => {
	it('send reaches every other live instance, never the sender, with the sender epochId', async () => {
		const w = newWorld()
		const tabs = [await mountActive(w), await mountActive(w), await mountActive(w)]
		const got: Array<[number, unknown, string]> = []
		tabs.forEach((tab, i) => tab.t.channel.on('m', (d, meta) => got.push([i, d, meta.from])))
		expect(tabs[0]!.t.channel.send('m', { v: 1 })).toBe('sent')
		await w.settle()
		expect(got.map((g) => g[0]).sort()).toEqual([1, 2])
		for (const g of got) expect(g.slice(1)).toEqual([{ v: 1 }, tabs[0]!.t.epochId()])
	})

	it('order is kept between two documents, and data is a clone', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const seen: number[] = []
		const objs: unknown[] = []
		b.t.channel.on('n', (d: any) => {
			seen.push(d.i)
			objs.push(d)
		})
		const sent = { i: 0 }
		for (let i = 0; i < 50; i++) a.t.channel.send('n', { i })
		a.t.channel.send('n', sent)
		await w.settle()
		expect(seen.slice(0, 50)).toEqual([...Array(50).keys()])
		expect(objs[50]).not.toBe(sent)
	})

	it('namespaces are isolated, types are isolated', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const other = await mountActive(w, { namespace: 'other' })
		const b = await mountActive(w)
		const seen: string[] = []
		other.t.channel.on('x', () => seen.push('other'))
		b.t.channel.on('y', () => seen.push('wrong type'))
		b.t.channel.on('x', () => seen.push('b'))
		a.t.channel.send('x', 1)
		await w.settle()
		expect(seen).toEqual(['b'])
	})

	it('unsupported without BroadcastChannel; suspended while suspended; destroyed throws', async () => {
		const w = newWorld()
		const none = await mountActive(w, {}, { channel: false })
		expect(none.t.channel.send('x', 1)).toBe('unsupported')
		const a = await mountActive(w, { namespace: 'a' })
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		expect(a.t.status()).toBe('suspended')
		expect(a.t.channel.send('x', 1)).toBe('suspended')
		expect(a.doc.restore()).toBe(true)
		await w.settle()
		expect(a.t.channel.send('x', 1)).toBe('sent')
		const d = a.t.destroy()
		expect(codeOf(() => a.t.channel.send('x', 1))).toBe('destroyed')
		await w.settle()
		await d
	})

	it('invalid-argument for data that cannot be cloned, at call time, even while initializing', () => {
		const w = newWorld()
		const { t } = mount(w)
		expect(t.status()).toBe('initializing')
		expect(codeOf(() => t.channel.send('x', () => 1))).toBe('invalid-argument')
		expect(codeOf(() => t.channel.send('x', { f() {} }))).toBe('invalid-argument')
	})

	it('a peer still initializing receives once its channel is open (it opens synchronously); no replay', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = mount(w)
		const got: unknown[] = []
		b.t.channel.on('x', (d) => got.push(d))
		expect(b.t.status()).toBe('initializing')
		a.t.channel.send('x', 'while-init')
		await w.advance(3) // delivery takes 1 ms plus up to 2 of jitter; init takes longer
		expect(b.t.status()).toBe('initializing')
		expect(got).toEqual(['while-init'])
	})
})

describe('G20 isolated listeners', () => {
	it('a throwing listener is reported and does not stop the others or the core', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const calls: string[] = []
		const boom = (label: string) => () => {
			calls.push(label)
			throw new Error(label)
		}
		const ok = (label: string) => () => void calls.push(label)
		b.t.on('status', boom('status-bad'))
		b.t.on('status', ok('status-ok'))
		b.t.members.on('change', boom('members-bad'))
		b.t.members.on('change', ok('members-ok'))
		b.t.leader.on('change', boom('leader-bad'))
		b.t.leader.on('change', ok('leader-ok'))
		b.t.roles.on('change', boom('roles-bad'))
		b.t.roles.on('change', ok('roles-ok'))
		b.t.channel.on('m', boom('msg-bad'))
		b.t.channel.on('m', ok('msg-ok'))
		a.t.leader.run(() => new Promise(() => {}))
		await claimed(w, a.t, 'r')
		a.t.channel.send('m', 1)
		a.t.members.announce('x')
		await w.settle()
		for (const label of ['leader', 'roles', 'msg', 'members'])
			expect(calls, label).toEqual(expect.arrayContaining([`${label}-bad`, `${label}-ok`]))
		expect(w.errors.length).toBeGreaterThanOrEqual(4)
		expect(b.t.leader.owner()).toMatchObject({ kind: 'owned', self: false })
		expect(b.t.roles.owner('r')).toMatchObject({ kind: 'owned', self: false })
		expect(b.t.status()).toBe('active')
	})

	it('a throwing focus-request and restored listener are isolated too', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const handle = await claimed(w, a.t, 'r')
		await w.settle()
		const calls: string[] = []
		handle.on('focus-request', () => {
			calls.push('bad')
			throw new Error('f')
		})
		handle.on('focus-request', () => calls.push('ok'))
		await b.doc.gesture(() => b.t.roles.open('r', 'https://app.test/'))
		await w.settle()
		expect(calls).toEqual(['bad', 'ok'])
		const before = w.errors.length
		b.t.on('restored', () => {
			throw new Error('r')
		})
		await b.doc.enterCache()
		b.doc.restore()
		await w.settle()
		expect(w.errors.length).toBe(before + 1)
		expect(b.t.status()).toBe('active')
	})

	it('internal messages never reach app listeners, whatever the type is called', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const calls: string[] = []
		for (const type of ['n', 'p', 'a', 'o', 'f', 'k', 'e', 'r', 'to', 'token', 'm', 'd', 't'])
			b.t.channel.on(type, () => calls.push(type))
		const hostile = rawPort(w.document())
		hostile.port.post({ k: 'n' })
		hostile.port.post({ k: 'p', e: 'x', v: true, m: 1 })
		hostile.port.post({ k: 'o', e: 'x', r: 'r', token: 't' })
		hostile.port.post({ k: 'f', r: 'r', to: b.t.epochId() })
		hostile.port.post({ k: 'zzz', t: 'n' })
		hostile.port.post(null)
		hostile.port.post('n')
		hostile.port.post({ k: 'a', t: 5, f: 'x' })
		a.t.members.announce('presence')
		await claimed(w, a.t, 'r')
		a.doc.setHidden(true)
		await w.settle()
		expect(calls).toEqual([])
		expect(b.t.status()).toBe('active')
		expect(w.errors).toEqual([])
	})

	it('listeners are removed by the returned function and by an abort signal', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const calls: string[] = []
		const off = b.t.channel.on('x', () => calls.push('off'))
		const c = new AbortController()
		b.t.channel.on('x', () => calls.push('signal'), { signal: c.signal })
		b.t.channel.on('x', () => calls.push('kept'))
		off()
		c.abort()
		a.t.channel.send('x', 1)
		await w.settle()
		expect(calls).toEqual(['kept'])
		const pre = new AbortController()
		pre.abort()
		b.t.channel.on('x', () => calls.push('never'), { signal: pre.signal })
		a.t.channel.send('x', 2)
		await w.settle()
		expect(calls).toEqual(['kept', 'kept'])
		void run
	})
})

describe('G21 errors and reads', () => {
	it('every throw is a TabulaError with a stable code', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const thrown: unknown[] = []
		const grab = (fn: () => unknown) => {
			try {
				fn()
			} catch (e) {
				thrown.push(e)
			}
		}
		grab(() => t.roles.claim(''))
		grab(() => t.channel.send('x', () => 1))
		grab(() => t.members.announce(undefined))
		grab(() => t.roles.open('r', 'https://app.test/', { timeoutMs: 0 }))
		grab(() => mount(w).t && undefined)
		grab(() => t.leader.run(1 as any))
		const d = t.destroy()
		grab(() => t.roles.claim('r'))
		await w.settle()
		await d
		expect(thrown).toHaveLength(6)
		for (const e of thrown) {
			expect(e).toBeInstanceOf(TabulaError)
			expect(['destroyed', 'duplicate', 'invalid-argument']).toContain((e as TabulaError).code)
			expect((e as Error).name).toBe('TabulaError')
		}
		void doc
		void NS
	})

	it('ready rejects with a TabulaError', async () => {
		const w = newWorld()
		const { t } = mount(w)
		const d = t.destroy()
		const e = await t.ready.catch((x) => x)
		expect(e).toBeInstanceOf(TabulaError)
		await w.settle()
		await d
	})

	it('reads return frozen copies', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		a.t.members.announce({ deep: 1 })
		a.t.leader.run(() => new Promise(() => {}))
		const handle = await claimed(w, a.t, 'r')
		await w.settle()
		const list = b.t.members.list()!
		expect(Object.isFrozen(list)).toBe(true)
		for (const m of list) {
			expect(Object.isFrozen(m)).toBe(true)
			expect(Object.isFrozen(m.roles)).toBe(true)
		}
		expect(() => (list as any).push(1)).toThrow()
		expect(() => {
			;(list[0] as any).self = !list[0]!.self
		}).toThrow()
		expect(Object.isFrozen(b.t.leader.owner())).toBe(true)
		expect(Object.isFrozen(b.t.roles.owner('r'))).toBe(true)
		expect(Object.isFrozen(b.t.roles.owner('none'))).toBe(true)
		expect(Object.isFrozen(b.t.capabilities())).toBe(true)
		expect(Object.isFrozen(handle)).toBe(true)
		const again = b.t.members.list()!
		expect(again.map((m) => m.epochId)).toEqual(list.map((m) => m.epochId))
		expect(Object.isFrozen(await run(w, () => b.t.roles.claim('r')))).toBe(true)
	})
})

describe('G21 announced meta', () => {
	it('own and peer meta are copies frozen through, so mutating a read changes nothing', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const mine = { nested: { n: 1 }, list: [1] }
		a.t.members.announce(mine)
		mine.nested.n = 2
		await w.settle()
		const own = a.t.members.list()!.find((m) => m.self)!.meta as typeof mine
		const seen = b.t.members.list()!.find((m) => m.epochId === a.t.epochId())!.meta as typeof mine
		for (const meta of [own, seen]) {
			expect(meta).toEqual({ nested: { n: 1 }, list: [1] })
			expect(Object.isFrozen(meta.nested)).toBe(true)
			expect(() => {
				meta.nested.n = 99
			}).toThrow()
			expect(() => meta.list.push(2)).toThrow()
		}
		expect(own).not.toBe(mine)
		expect(b.t.members.list()!.find((m) => m.epochId === a.t.epochId())!.meta).toEqual({
			nested: { n: 1 },
			list: [1],
		})
	})

	it('a cycle and a typed array are accepted and copied', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const cyclic: Record<string, unknown> = { bytes: new Uint8Array([1, 2]) }
		cyclic.self = cyclic
		a.t.members.announce(cyclic)
		await w.settle()
		const seen = b.t.members.list()!.find((m) => m.epochId === a.t.epochId())!.meta as any
		expect(seen.self).toBe(seen)
		expect(Object.isFrozen(seen)).toBe(true)
		expect(Array.from(seen.bytes)).toEqual([1, 2])
		expect(seen.bytes).not.toBe(cyclic.bytes)
	})
})
