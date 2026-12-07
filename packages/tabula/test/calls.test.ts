import { TabulaError } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	claim,
	claimed,
	codeOf,
	holders,
	locksOf,
	memberName,
	mount,
	mountActive,
	newWorld,
	roleName,
	run,
	statuses,
} from './helpers'

describe('calls: destroyed', () => {
	it('every method except the reads and destroy throws TabulaError(destroyed)', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		await run(w, () => t.destroy())
		expect(t.status()).toBe('destroyed')
		const calls: Array<[string, () => unknown]> = [
			['on status', () => t.on('status', () => {})],
			['on restored', () => t.on('restored', () => {})],
			['members.announce', () => t.members.announce({})],
			['members.on', () => t.members.on('change', () => {})],
			['leader.run', () => t.leader.run(() => {})],
			['leader.on', () => t.leader.on('change', () => {})],
			['roles.claim', () => t.roles.claim('r')],
			['roles.open', () => t.roles.open('r', 'https://app.test/x')],
			['roles.on', () => t.roles.on('change', () => {})],
			['channel.send', () => t.channel.send('x', 1)],
			['channel.on', () => t.channel.on('x', () => {})],
		]
		for (const [label, call] of calls) expect(codeOf(call), label).toBe('destroyed')
	})

	it('status, epochId, capabilities, owner and list reads and destroy still work', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const caps = t.capabilities()
		await run(w, () => t.destroy())
		expect(t.status()).toBe('destroyed')
		expect(t.epochId()).toBeNull()
		expect(t.capabilities()).toEqual(caps)
		expect(t.leader.owner()).toEqual({ kind: 'unknown' })
		expect(t.roles.owner('r')).toEqual({ kind: 'unknown' })
		expect(t.members.list()).toBeNull()
		await expect(run(w, () => t.destroy())).resolves.toBeUndefined()
	})
})

describe('calls: name validation', () => {
	const bad = ['', 'a'.repeat(257), '/'.repeat(86), '\ud800', 'x\udc00y', 'ok\ud83d']
	const good = ['a'.repeat(256), '/'.repeat(85), '😀', 'name with space']

	it('namespace: rejects empty, over 256 encoded characters, lone surrogates, non-strings', () => {
		const w = newWorld()
		for (const ns of bad) {
			const doc = w.document()
			expect(
				codeOf(() => createTabula({ namespace: ns }, doc)),
				JSON.stringify(ns),
			).toBe('invalid-argument')
		}
		for (const ns of [undefined, null, 5, {}] as any[])
			expect(codeOf(() => createTabula({ namespace: ns }, w.document()))).toBe('invalid-argument')
		expect(codeOf(() => createTabula(undefined as any, w.document()))).toBe('invalid-argument')
	})

	it('namespace: accepts up to exactly 256 encoded characters', () => {
		const w = newWorld()
		for (const ns of good) {
			const doc = w.document()
			expect(encodeURIComponent(ns).length).toBeLessThanOrEqual(256)
			expect(
				codeOf(() => createTabula({ namespace: ns }, doc)),
				ns,
			).toBeUndefined()
		}
	})

	it('freeze and openParam are validated; openParam follows the name rules', () => {
		const w = newWorld()
		expect(codeOf(() => createTabula({ namespace: 'n1', freeze: 'x' as any }, w.document()))).toBe(
			'invalid-argument',
		)
		for (const p of ['', 'a'.repeat(257), '\ud800'])
			expect(codeOf(() => createTabula({ namespace: 'n2', openParam: p }, w.document()))).toBe(
				'invalid-argument',
			)
		expect(codeOf(() => createTabula({ namespace: 'n3', openParam: 'tok' }, w.document()))).toBe(
			undefined,
		)
	})

	it('role (claim, open, owner) and message type (send, on) use the same rules', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		for (const name of bad) {
			expect(
				codeOf(() => t.roles.claim(name)),
				`claim ${JSON.stringify(name)}`,
			).toBe('invalid-argument')
			expect(codeOf(() => t.roles.open(name, 'https://app.test/'))).toBe('invalid-argument')
			expect(codeOf(() => t.roles.owner(name))).toBe('invalid-argument')
			expect(codeOf(() => t.channel.send(name, 1))).toBe('invalid-argument')
			expect(codeOf(() => t.channel.on(name, () => {}))).toBe('invalid-argument')
		}
		for (const name of good)
			expect(
				codeOf(() => t.channel.send(name, 1)),
				name,
			).toBeUndefined()
		expect(codeOf(() => t.roles.claim(5 as any))).toBe('invalid-argument')
	})

	it('a long but valid role name is usable end to end', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const role = '/'.repeat(85)
		const handle = await claimed(w, t, role)
		expect(holders(w, roleName(role)).length).toBe(1)
		expect(encodeURIComponent(roleName(role)).length).toBeGreaterThan(0)
		await run(w, () => handle.release())
	})
})

describe('calls: data validation', () => {
	it('send and announce require structured-cloneable data; announce refuses undefined', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		expect(codeOf(() => t.channel.send('x', () => 1))).toBe('invalid-argument')
		expect(codeOf(() => t.channel.send('x', Symbol('s')))).toBe('invalid-argument')
		expect(codeOf(() => t.members.announce(() => 1))).toBe('invalid-argument')
		expect(codeOf(() => t.members.announce(undefined))).toBe('invalid-argument')
		expect(t.channel.send('x', { fine: [1, 2, new Date()] })).toBe('sent')
		expect(codeOf(() => t.members.announce(null))).toBeUndefined()
		expect(codeOf(() => t.members.announce({ a: 1 }))).toBeUndefined()
	})

	it('leader.run requires a function; unknown events and non-function listeners are refused', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		expect(codeOf(() => t.leader.run(5 as any))).toBe('invalid-argument')
		expect(codeOf(() => (t as any).on('nope', () => {}))).toBe('invalid-argument')
		expect(codeOf(() => t.status() && (t.members as any).on('nope', () => {}))).toBe(
			'invalid-argument',
		)
		expect(codeOf(() => t.channel.on('x', 5 as any))).toBe('invalid-argument')
	})
})

describe('calls: open argument checks', () => {
	it('throws invalid-argument for an invalid URL, noopener, noreferrer and a bad timeoutMs', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const url = 'https://app.test/x'
		expect(t.status()).toBe('active')
		expect(codeOf(() => t.roles.open('r', 'http://[bad'))).toBe('invalid-argument')
		expect(codeOf(() => t.roles.open('r', url, { features: 'noopener' }))).toBe('invalid-argument')
		expect(codeOf(() => t.roles.open('r', url, { features: 'width=1,NoReferrer' }))).toBe(
			'invalid-argument',
		)
		for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '5' as any])
			expect(
				codeOf(() => t.roles.open('r', url, { timeoutMs })),
				String(timeoutMs),
			).toBe('invalid-argument')
	})

	it('validates before the state check, so it throws while initializing too', () => {
		const w = newWorld()
		const { t } = mount(w)
		expect(t.status()).toBe('initializing')
		expect(codeOf(() => t.roles.open('r', 'https://app.test/', { features: 'noopener' }))).toBe(
			'invalid-argument',
		)
	})

	it('accepts a URL object and benign features', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		doc.gesture(() => {
			void t.roles.open('r', new URL('https://app.test/x'), { features: 'width=400' })
		})
		await w.settle(11_000)
	})
})

describe('calls: channel, announce and leader.run in any state', () => {
	it('send works from the first line, while initializing', async () => {
		const w = newWorld()
		const peer = await mountActive(w)
		const got: Array<[unknown, string]> = []
		peer.t.channel.on('hello', (d, m) => got.push([d, m.from]))
		const { t } = mount(w)
		expect(t.status()).toBe('initializing')
		expect(t.channel.send('hello', 1)).toBe('sent')
		await w.settle()
		expect(got).toEqual([[1, t.epochId()]])
	})

	it('a peer that has not opened its channel does not receive, and there is no replay', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		expect(a.t.channel.send('early', 1)).toBe('sent')
		await w.settle()
		const got: unknown[] = []
		const b = mount(w)
		b.t.channel.on('early', (d) => got.push(d))
		await w.settle()
		expect(b.t.status()).toBe('active')
		expect(got).toEqual([])
	})

	it('announce records before ready and shows once the list is not null', async () => {
		const w = newWorld()
		const { t } = mount(w)
		expect(t.members.list()).toBeNull()
		t.members.announce({ n: 1 })
		expect(t.members.list()).toBeNull()
		await w.settle()
		expect(t.members.list()?.[0]?.meta).toEqual({ n: 1 })
	})

	it('leader.run before active waits, and claim and open return not-ready', async () => {
		const w = newWorld()
		const { t, doc } = mount(w)
		expect(t.status()).toBe('initializing')
		let ran = 0
		t.leader.run(() => {
			ran += 1
		})
		expect(ran).toBe(0)
		expect(holders(w, `tabula-js:v1:${NS}:leader`).length).toBe(0)
		await expect(t.roles.claim('r')).resolves.toEqual({ status: 'not-ready' })
		await expect(doc.gesture(() => t.roles.open('r', 'https://app.test/'))).resolves.toEqual({
			status: 'not-ready',
		})
		await w.settle()
		expect(ran).toBe(1)
	})
})

describe('calls: ready', () => {
	it('resolves with the capabilities once, when the first epoch is active', async () => {
		const w = newWorld()
		const { t, doc } = mount(w)
		expect(t.capabilities()).toBeNull()
		let value: unknown
		void t.ready.then((v) => {
			value = v
		})
		await w.settle()
		expect(t.status()).toBe('active')
		expect(value).toEqual({ locks: 'supported', query: 'supported', channel: 'supported' })
		expect(t.capabilities()).toEqual(value)
		const first = t.ready
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		expect(doc.restore()).toBe(true)
		await w.settle()
		expect(t.status()).toBe('active')
		expect(t.ready).toBe(first)
		await expect(t.ready).resolves.toBe(value)
	})

	it('rejects with TabulaError(destroyed) if destroy comes first', async () => {
		const w = newWorld()
		const { t } = mount(w)
		expect(t.status()).toBe('initializing')
		const settled = t.ready.then(
			() => 'resolved',
			(e) => e,
		)
		const d = t.destroy()
		await w.settle()
		await d
		const error = await settled
		expect(error).toBeInstanceOf(TabulaError)
		expect(error.code).toBe('destroyed')
	})

	it('does not reject after it resolved, even on destroy', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		await expect(t.ready).resolves.toBeTruthy()
		await run(w, () => t.destroy())
		await expect(t.ready).resolves.toBeTruthy()
	})
})

describe('calls: restore order', () => {
	it('suspended -> initializing -> active, then restored', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const seen: string[] = []
		t.on('status', (s) => seen.push(s))
		t.on('restored', () => seen.push('restored'))
		const before = t.epochId()
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		expect(seen).toEqual(['suspended'])
		expect(doc.restore()).toBe(true)
		expect(t.status()).toBe('initializing')
		await w.settle()
		expect(seen).toEqual(['suspended', 'initializing', 'active', 'restored'])
		expect(t.epochId()).not.toBe(before)
	})

	it('a non-persisted pagehide destroys the instance', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const seen = statuses(t)
		await doc.close()
		expect(doc.state).toBe('dead')
		expect(seen).toEqual(['destroyed'])
		expect(codeOf(() => t.roles.claim('r'))).toBe('destroyed')
	})
})

describe('calls: task rerun rules', () => {
	it('after lost the registration stays; outcome ignored; the task reruns on the next grant', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const thief = w.document()
		const name = `tabula-js:v1:${NS}:leader`
		const starts: Array<{ signal: AbortSignal; claimId: string }> = []
		const reg = t.leader.run((signal, lease) => {
			starts.push({ signal, claimId: lease.claimId })
			return new Promise((_, reject) =>
				signal.addEventListener('abort', () => reject(new Error('x'))),
			)
		})
		await w.settle()
		expect(starts.length).toBe(1)
		expect(holders(w, name)[0]?.doc).toBe(doc)
		let release!: () => void
		const stolen = w.steal(
			thief,
			name,
			() =>
				new Promise<void>((r) => {
					release = r
				}),
		)
		void stolen
		await w.settle()
		expect(holders(w, name)[0]?.doc).toBe(thief)
		expect(starts[0]?.signal.reason).toBe('lost')
		expect(w.errors).toEqual([])
		let ended = false
		void reg.done.then(() => {
			ended = true
		})
		await w.settle()
		expect(ended).toBe(false)
		release()
		await w.settle()
		expect(starts.length).toBe(2)
		expect(starts[1]?.claimId).not.toBe(starts[0]?.claimId)
		expect(holders(w, name)[0]?.doc).toBe(doc)
	})

	it('an unsettled previous invocation does not queue for the lock at all', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const name = `tabula-js:v1:${NS}:leader`
		const thief = w.document()
		let starts = 0
		let finish!: () => void
		t.leader.run(() => {
			starts += 1
			return new Promise<void>((r) => {
				finish = r
			})
		})
		await w.settle()
		expect(starts).toBe(1)
		let release!: () => void
		void w.steal(
			thief,
			name,
			() =>
				new Promise<void>((r) => {
					release = r
				}),
		)
		await w.settle()
		expect(holders(w, name)[0]?.doc).toBe(thief)
		release()
		await w.settle()
		expect(locksOf(w, doc).filter((l) => l.name === name)).toEqual([])
		expect(starts).toBe(1)
		finish()
		await w.settle()
		expect(starts).toBe(2)
		expect(holders(w, name)[0]?.doc).toBe(doc)
	})

	it('after stopped or destroyed the registration ends', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const a = t.leader.run((s) => new Promise((r) => s.addEventListener('abort', () => r(0))))
		const b = t.leader.run((s) => new Promise((r) => s.addEventListener('abort', () => r(0))))
		await w.settle()
		await run(w, () => a.stop())
		await expect(a.done).resolves.toEqual({ reason: 'stopped' })
		const d = t.destroy()
		await expect(b.done).resolves.toEqual({ reason: 'destroyed' })
		await w.settle()
		await d
	})
})

describe('calls: open token', () => {
	const tokenUrl = 'https://app.test/page?tabula-open=tok-1'

	it('is read at creation, so a later URL rewrite does not lose it', async () => {
		const w = newWorld()
		const opener = await mountActive(w)
		const seen: any[] = []
		const spy = rawSpy(opener.doc)
		const doc = w.document({ url: tokenUrl })
		let url = tokenUrl
		const runtime = { ...doc.runtime, location: () => url }
		const { createTabulaOn } = await import('../src/core')
		const t = createTabulaOn(runtime, { namespace: NS })
		url = 'https://app.test/page'
		await w.settle()
		await claimed(w, t, 'r')
		expect(spy.seen.find((m) => m.k === 'o')).toMatchObject({
			k: 'o',
			r: 'r',
			token: 'tok-1',
			e: t.epochId(),
		})
		void seen
	})

	it('a token that appears only after creation is not used', async () => {
		const w = newWorld()
		const opener = await mountActive(w)
		const spy = rawSpy(opener.doc)
		const doc = w.document({ url: 'https://app.test/page' })
		let url = 'https://app.test/page'
		const { createTabulaOn } = await import('../src/core')
		const t = createTabulaOn({ ...doc.runtime, location: () => url }, { namespace: NS })
		url = tokenUrl
		await w.settle()
		await claimed(w, t, 'r')
		expect(spy.seen.filter((m) => m.k === 'o')).toEqual([])
	})

	it('the confirmation names the role, so claiming another role first is harmless', async () => {
		const w = newWorld()
		const opener = await mountActive(w)
		const spy = rawSpy(opener.doc)
		const doc = w.document({ url: tokenUrl })
		const t = createTabula({ namespace: NS }, doc)
		await w.settle()
		await claimed(w, t, 'first')
		await claimed(w, t, 'second')
		const roles = spy.seen.filter((m) => m.k === 'o').map((m) => m.r)
		expect(roles).toEqual(['first', 'second'])
	})
})

function rawSpy(doc: import('../src/testing').MemoryDocument) {
	const port = doc.runtime.channel(`tabula-js:v2:${NS}`)
	const seen: any[] = []
	if (port) port.onmessage = (d) => seen.push(d)
	return { seen }
}

void claim
void memberName
