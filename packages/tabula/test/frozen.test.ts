import { createTabula } from '../src/testing'
import { NS, claimed, mountActive, newWorld, popups, rawPort } from './helpers'

// G6 and G11: a frozen document has no knowledge. Reads are unknown, nothing is emitted,
// and every non-app envelope waits, in arrival order, until resume.

async function pair() {
	const w = newWorld()
	const a = await mountActive(w)
	const b = await mountActive(w)
	return { w, a, b }
}

describe('G11 frozen reads and receive queue', () => {
	it('reads are unknown while frozen and are known again after resume', async () => {
		const { w, a, b } = await pair()
		b.t.leader.run(() => new Promise(() => {}))
		await claimed(w, b.t, 'r')
		await w.settle()
		expect(a.t.leader.owner().kind).toBe('owned')
		expect(a.t.roles.owner('r').kind).toBe('owned')
		expect(a.t.members.list()).toHaveLength(2)

		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		expect(a.t.leader.owner()).toEqual({ kind: 'unknown' })
		expect(a.t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(a.t.roles.owner('never-claimed')).toEqual({ kind: 'unknown' })
		expect(a.t.members.list()).toBeNull()

		a.doc.resume()
		await w.settle()
		expect(a.doc.state).toBe('active')
		expect(a.t.leader.owner().kind).toBe('owned')
		expect(a.t.roles.owner('r').kind).toBe('owned')
		expect(a.t.members.list()).toHaveLength(2)
	})

	it('no change event while frozen; the normal events follow on resume', async () => {
		const { w, a, b } = await pair()
		const seen: string[] = []
		a.t.leader.on('change', (o) => seen.push(`leader:${o.kind}`))
		a.t.roles.on('change', (c) => seen.push(`role:${c.role}:${c.owner.kind}`))
		a.t.members.on('change', (m) => seen.push(`members:${m ? m.length : 'null'}`))
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')

		b.t.leader.run(() => new Promise(() => {}))
		await claimed(w, b.t, 'r')
		const c = await mountActive(w)
		b.t.members.announce('hello')
		await w.settle()
		expect(a.doc.state).toBe('frozen')
		expect(seen).toEqual([])
		expect(a.t.leader.owner()).toEqual({ kind: 'unknown' })

		a.doc.resume()
		await w.settle()
		expect(seen).toContain('leader:owned')
		expect(seen).toContain('role:r:owned')
		expect(seen).toContain('members:3')
		expect(a.t.members.list()?.find((m) => m.epochId === b.t.epochId())?.meta).toBe('hello')
		void c
	})

	it('a change that comes and goes while frozen emits nothing on resume', async () => {
		const { w, a, b } = await pair()
		const seen: string[] = []
		a.t.roles.on('change', (c) => seen.push(`${c.role}:${c.owner.kind}`))
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		const handle = await claimed(w, b.t, 'r')
		await handle.release()
		await w.settle()
		a.doc.resume()
		await w.settle()
		expect(seen).toEqual([])
	})

	it('presence is recorded and applied in arrival order at resume', async () => {
		const { w, a, b } = await pair()
		const raw = rawPort(b.doc)
		const bid = b.t.epochId() as string
		const seen: Array<unknown> = []
		a.t.members.on('change', (m) => seen.push(m?.find((x) => x.epochId === bid)?.meta))
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		raw.port.post({ k: 'p', e: bid, v: false, m: 'first' })
		raw.port.post({ k: 'p', e: bid, v: true, m: 'second' })
		await w.settle()
		expect(a.doc.state).toBe('frozen')
		expect(seen).toEqual([])
		a.doc.resume()
		await w.settle()
		expect(seen.length).toBeGreaterThan(0)
		expect(seen.at(-1)).toBe('second')
		const member = a.t.members.list()?.find((m) => m.epochId === bid)
		expect(member).toMatchObject({ meta: 'second', visible: true })
	})

	it('a nudge received while frozen refreshes nothing until resume', async () => {
		const { w, a, b } = await pair()
		const seen: string[] = []
		a.t.roles.on('change', (c) => seen.push(c.role))
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		await claimed(w, b.t, 'r')
		await w.settle()
		expect(seen).toEqual([])
		a.doc.resume()
		await w.settle()
		expect(seen).toEqual(['r'])
	})

	it('a focus request received while frozen reaches the handle at resume', async () => {
		const { w, a, b } = await pair()
		const handle = await claimed(w, a.t, 'r')
		let focused = 0
		handle.on('focus-request', () => focused++)
		const raw = rawPort(b.doc)
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		raw.port.post({ k: 'f', r: 'r', to: a.t.epochId() })
		await w.settle()
		expect(focused).toBe(0)
		a.doc.resume()
		await w.settle()
		expect(focused).toBe(1)
	})

	it('an open confirmation received while frozen settles the open at resume', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const children = popups(w, null)
		const opening = a.doc.gesture(() =>
			a.t.roles.open('r', 'https://app.test/child', { timeoutMs: 600_000 }),
		)
		let result: unknown = null
		void opening.then((r) => {
			result = r
		})
		await w.settle()
		const child = children[0] as NonNullable<(typeof children)[number]>
		await child.t.ready
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		await claimed(w, child.t, 'r')
		await w.settle()
		expect(result).toBeNull()
		a.doc.resume()
		await w.settle()
		expect(result).toMatchObject({ status: 'opened' })
	})

	it('app messages reach listeners while frozen; claim and open are not-ready, send and announce work', async () => {
		const { w, a, b } = await pair()
		const inside: Array<{ claim: string; open: string; send: string; announced: boolean }> = []
		const results: Promise<void>[] = []
		a.t.channel.on('hi', () => {
			const record = { claim: '', open: '', send: '', announced: false }
			inside.push(record)
			results.push(
				a.t.roles.claim('x').then((r) => {
					record.claim = r.status
				}),
				a.t.roles.open('x', 'https://app.test/x').then((r) => {
					record.open = r.status
				}),
			)
			record.send = a.t.channel.send('hi', 1)
			a.t.members.announce('while frozen')
			record.announced = true
		})
		const echoes: unknown[] = []
		b.t.channel.on('hi', (d) => echoes.push(d))
		a.doc.freeze()
		expect(a.doc.state).toBe('frozen')
		b.t.channel.send('hi', 0)
		await w.settle()
		expect(a.doc.state).toBe('frozen')
		expect(inside).toHaveLength(1)
		await Promise.all(results)
		expect(inside[0]).toEqual({
			claim: 'not-ready',
			open: 'not-ready',
			send: 'sent',
			announced: true,
		})
		expect(echoes).toContain(1)
	})
})

void createTabula
void NS
