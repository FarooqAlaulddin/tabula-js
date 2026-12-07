import { createTabulaOn } from '../src/core'
import { createTabula } from '../src/testing'
import {
	NS,
	claim,
	claimed,
	holders,
	mount,
	mountActive,
	newWorld,
	popups,
	rawPort,
	roleName,
	run,
	spied,
} from './helpers'

const URL1 = 'https://app.test/popup?keep=1'

describe('G16 claim is immediate and a value', () => {
	it('claimed: the lock is held, and the handle carries role and claimId', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		expect(holders(w, roleName('r')).length).toBe(0)
		const r = await claim(w, t, 'r')
		expect(r.status).toBe('claimed')
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([doc])
		if (r.status !== 'claimed') return
		expect(r.handle).toMatchObject({ role: 'r', reason: null })
		expect(r.handle.claimId).toMatch(/[0-9a-f-]{36}/)
		expect(r.handle.signal.aborted).toBe(false)
	})

	it('held: never waits, names the owner from the latest snapshot', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		await claimed(w, a.t, 'r')
		await w.settle()
		expect(holders(w, roleName('r')).length).toBe(1)
		const r = await claim(w, b.t, 'r')
		expect(r).toEqual({
			status: 'held',
			owner: { kind: 'owned', self: false, epochId: a.t.epochId() },
		})
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([a.doc])
		expect(w.lockTable().filter((l) => l.name === roleName('r') && !l.held)).toEqual([])
	})

	it('held by itself: a second claim of the same role in one epoch', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		await claimed(w, a.t, 'r')
		const again = await claim(w, a.t, 'r')
		expect(again).toEqual({
			status: 'held',
			owner: { kind: 'owned', self: true, epochId: a.t.epochId() },
		})
	})

	it('aborted: an already aborted signal; unsupported: no locks; not-ready: not active', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const c = new AbortController()
		c.abort()
		await expect(t.roles.claim('r', { signal: c.signal })).resolves.toEqual({ status: 'aborted' })
		expect(holders(w, roleName('r')).length).toBe(0)
		const u = mount(w, { namespace: 'u' }, { locks: false })
		await w.settle()
		await expect(u.t.roles.claim('r')).resolves.toEqual({ status: 'unsupported' })
		const n = mount(w, { namespace: 'n' })
		expect(n.t.status()).toBe('initializing')
		await expect(n.t.roles.claim('r')).resolves.toEqual({ status: 'not-ready' })
	})

	it('not-ready while suspended', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		await doc.enterCache()
		expect(doc.state).toBe('cached')
		expect(t.status()).toBe('suspended')
		await expect(t.roles.claim('r')).resolves.toEqual({ status: 'not-ready' })
	})

	it('a handle ends exactly once with released; release() settles when the lock is gone', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const handle = await claimed(w, t, 'r')
		let aborts = 0
		handle.signal.addEventListener('abort', () => aborts++)
		expect(holders(w, roleName('r')).length).toBe(1)
		await run(w, () => handle.release())
		expect(holders(w, roleName('r')).length).toBe(0)
		expect(handle.reason).toBe('released')
		expect(handle.signal.reason).toBe('released')
		await run(w, () => handle.release())
		expect(aborts).toBe(1)
		expect(handle.reason).toBe('released')
		const again = await claim(w, t, 'r')
		expect(again.status).toBe('claimed')
		void doc
	})

	it('aborting options.signal releases', async () => {
		const w = newWorld()
		const { t } = await mountActive(w)
		const c = new AbortController()
		const r = await run(w, () => t.roles.claim('r', { signal: c.signal }))
		expect(r.status).toBe('claimed')
		expect(holders(w, roleName('r')).length).toBe(1)
		c.abort()
		await w.settle()
		expect(holders(w, roleName('r')).length).toBe(0)
		if (r.status === 'claimed') expect(r.handle.reason).toBe('released')
	})

	it('lost on a steal, destroyed on destroy, suspended on a bfcache round trip', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const h1 = await claimed(w, a.t, 'one')
		const h2 = await claimed(w, a.t, 'two')
		const thief = w.document()
		void w.steal(thief, roleName('one'), () => new Promise(() => {}))
		expect(h1.reason).toBeNull()
		await w.settle()
		expect(h1.reason).toBe('lost')
		expect(h1.signal.reason).toBe('lost')
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		expect(h2.reason).toBe('suspended')
		expect(a.doc.restore()).toBe(true)
		await w.settle()
		expect(holders(w, roleName('two')).length).toBe(0)
		const h3 = await claimed(w, a.t, 'three')
		const d = a.t.destroy()
		expect(h3.reason).toBe('destroyed')
		await w.settle()
		await d
		expect(h1.reason).toBe('lost')
	})
})

describe('G17 open decides synchronously', () => {
	it('window.open is called in the same call stack, so a gesture is kept', async () => {
		const w = newWorld()
		const doc = w.document()
		const s = spied(doc)
		const t = createTabulaOn(s.runtime, { namespace: NS })
		await w.settle()
		popups(w, 'r')
		let calledInside = false
		let p!: Promise<any>
		doc.gesture(() => {
			p = t.roles.open('r', URL1)
			calledInside = s.opened.length === 1
		})
		expect(calledInside).toBe(true)
		await w.settle()
		expect((await p).status).toBe('opened')
	})

	it('blocked: no gesture, or popups refused', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		popups(w, 'r')
		await expect(t.roles.open('r', URL1)).resolves.toEqual({ status: 'blocked' })
		w.popupsAllowed = false
		await expect(doc.gesture(() => t.roles.open('r', URL1))).resolves.toEqual({ status: 'blocked' })
	})

	it('opened: the child claims, its opened message carries the token, a snapshot confirms', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, 'r')
		const p = doc.gesture(() => t.roles.open('r', URL1))
		await w.settle()
		const result = await p
		expect(children).toHaveLength(1)
		const child = children[0]!
		expect(child.t.epochId()).toBeTruthy()
		expect(result).toMatchObject({
			status: 'opened',
			owner: { kind: 'owned', self: false, epochId: child.t.epochId() },
		})
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([child.doc])
		expect(result.status === 'opened' && result.window.closed).toBe(false)
	})

	it('the token is appended under openParam and other query parts are kept', async () => {
		const w = newWorld()
		const doc = w.document()
		const s = spied(doc)
		const t = createTabulaOn(s.runtime, { namespace: NS, openParam: 'tok' })
		await w.settle()
		popups(w, null)
		void doc.gesture(() => t.roles.open('my role', URL1))
		const u = new URL(s.opened[0]!.url)
		expect(u.searchParams.get('keep')).toBe('1')
		expect(u.searchParams.get('tok')).toMatch(/[0-9a-f-]{36}/)
		expect(s.opened[0]!.target).toBe(`tabula-js:${NS}:${encodeURIComponent('my role')}`)
		await w.settle(11_000)
	})

	it('focused: a live window bound to the current owner is focused again', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, 'r')
		const first = await run(w, () => doc.gesture(() => t.roles.open('r', URL1)))
		expect(first.status).toBe('opened')
		const win = (first as any).window
		expect(win.focusCount).toBe(0)
		const second = await doc.gesture(() => t.roles.open('r', URL1))
		expect(second).toMatchObject({ status: 'focused', window: win })
		expect(win.focusCount).toBe(1)
		expect(children).toHaveLength(1)
	})

	it('already-open: owned elsewhere sends a focus-request to the owner and opens nothing', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const handle = await claimed(w, b.t, 'r')
		await w.settle()
		const children = popups(w, null)
		let focus = 0
		handle.on('focus-request', () => focus++)
		const r = await a.doc.gesture(() => a.t.roles.open('r', URL1))
		expect(r).toEqual({
			status: 'already-open',
			owner: { kind: 'owned', self: false, epochId: b.t.epochId() },
		})
		expect(children).toHaveLength(0)
		await w.settle()
		expect(focus).toBe(1)
	})

	it('already-open when this epoch owns the role itself, and nothing is sent', async () => {
		const w = newWorld()
		const doc = w.document()
		const s = spied(doc)
		const t = createTabulaOn(s.runtime, { namespace: NS })
		await w.settle()
		await claimed(w, t, 'r')
		await w.settle()
		const children = popups(w, null)
		const before = s.posts.length
		const r = await doc.gesture(() => t.roles.open('r', URL1))
		expect(r).toEqual({
			status: 'already-open',
			owner: { kind: 'owned', self: true, epochId: t.epochId() },
		})
		expect(s.posts.length).toBe(before)
		expect(children).toHaveLength(0)
	})

	it('owned-unverified: the role became owned and no matching opened message arrived', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, 'r', { token: false })
		const p = doc.gesture(() => t.roles.open('r', URL1))
		await w.settle(3000)
		const r = await p
		expect(children).toHaveLength(1)
		expect(r).toMatchObject({
			status: 'owned-unverified',
			owner: { kind: 'owned', epochId: children[0]!.t.epochId() },
		})
	})

	it('timeout: default 10,000 ms, or timeoutMs; a vacant role at the end', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		popups(w, null)
		let status = ''
		void doc
			.gesture(() => t.roles.open('r', URL1))
			.then((r) => {
				status = r.status
			})
		await w.advance(9_990)
		expect(status).toBe('')
		await w.advance(20)
		expect(status).toBe('timeout')
		status = ''
		void doc
			.gesture(() => t.roles.open('q', URL1, { timeoutMs: 300 }))
			.then((r) => {
				status = r.status
			})
		await w.advance(250)
		expect(status).toBe('')
		await w.advance(100)
		expect(status).toBe('timeout')
	})

	it('the owned-unverified grace period is 1,000 ms', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		popups(w, 'r', { token: false })
		let status = ''
		void doc
			.gesture(() => t.roles.open('r', URL1))
			.then((r) => {
				status = r.status
			})
		await w.advance(200)
		expect(holders(w, roleName('r')).length).toBe(1)
		expect(status).toBe('')
		await w.advance(1500)
		expect(status).toBe('owned-unverified')
	})

	it('a second open while pending and live focuses the window and joins the same call', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, null)
		const p1 = doc.gesture(() => t.roles.open('r', URL1))
		const win = (w as any).lastWindow
		void win
		await w.advance(10) // the window's document loads as a browser task
		const p2 = doc.gesture(() => t.roles.open('r', URL1))
		expect(children).toHaveLength(1)
		await w.settle(11_000)
		expect((await p1).status).toBe('timeout')
		expect(await p2).toEqual(await p1)
	})

	it('superseded: the pending window is gone, a new open replaces it', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, null)
		const p1 = doc.gesture(() => t.roles.open('r', URL1))
		await w.advance(10) // the window's document loads as a browser task
		await children[0]!.doc.close()
		expect(children[0]!.doc.state).toBe('dead')
		const p2 = doc.gesture(() => t.roles.open('r', URL1))
		expect(await p1).toMatchObject({ status: 'superseded' })
		await w.advance(10)
		expect(children).toHaveLength(2)
		await w.settle(11_000)
		expect((await p2).status).toBe('timeout')
	})

	it('aborted: before the call and while pending', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		popups(w, null)
		const pre = new AbortController()
		pre.abort()
		await expect(t.roles.open('r', URL1, { signal: pre.signal })).resolves.toEqual({
			status: 'aborted',
			window: null,
		})
		const c = new AbortController()
		const p = doc.gesture(() => t.roles.open('r', URL1, { signal: c.signal }))
		c.abort()
		const r = await p
		expect(r.status).toBe('aborted')
		expect((r as any).window).toBeTruthy()
	})

	it('suspended and destroyed settle a pending open', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		popups(w, null)
		const p = a.doc.gesture(() => a.t.roles.open('r', URL1))
		await a.doc.enterCache()
		expect(a.doc.state).toBe('cached')
		expect(await p).toMatchObject({ status: 'suspended' })
		const b = await mountActive(w, { namespace: 'other' })
		const q = b.doc.gesture(() => b.t.roles.open('r', URL1))
		const d = b.t.destroy()
		expect(await q).toMatchObject({ status: 'destroyed' })
		await w.settle()
		await d
	})

	it('unsupported and not-ready', async () => {
		const w = newWorld()
		const u = mount(w, { namespace: 'u' }, { locks: false })
		await w.settle()
		await expect(u.t.roles.open('r', URL1)).resolves.toEqual({ status: 'unsupported' })
		const n = mount(w, { namespace: 'n' })
		await expect(n.t.roles.open('r', URL1)).resolves.toEqual({ status: 'not-ready' })
	})

	it('limit: a stale vacant opens one extra window whose claim returns held', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { channel: false })
		const b = await mountActive(w)
		const mine = run(w, () => b.t.roles.claim('r'), 100)
		expect((await mine).status).toBe('claimed')
		expect(a.t.roles.owner('r')).toEqual({ kind: 'vacant' })
		const children = popups(w, 'r')
		const p = a.doc.gesture(() => a.t.roles.open('r', URL1))
		await w.settle(12_000)
		expect(children).toHaveLength(1)
		expect((await children[0]!.claim)?.status).toBe('held')
		expect(holders(w, roleName('r')).map((h) => h.doc)).toEqual([b.doc])
		expect(['timeout', 'owned-unverified']).toContain((await p).status)
	})

	it('limit: a stale owned returns already-open', async () => {
		const w = newWorld()
		const a = await mountActive(w, {}, { channel: false })
		const b = await mountActive(w)
		await claimed(w, b.t, 'r')
		a.doc.fire('focus')
		await w.settle(100)
		expect(a.t.roles.owner('r').kind).toBe('owned')
		const h = b as any
		void h
		const r = await a.doc.gesture(() => a.t.roles.open('r', URL1))
		expect(r.status).toBe('already-open')
	})

	it('a reloaded opener has lost its window and gets already-open with a focus-request', async () => {
		const w = newWorld()
		const { t, doc } = await mountActive(w)
		const children = popups(w, 'r')
		await run(w, () => doc.gesture(() => t.roles.open('r', URL1)))
		const handle = children[0]!.handle
		expect(handle).toBeTruthy()
		let focus = 0
		handle.on('focus-request', () => focus++)
		const d = t.destroy()
		await w.settle()
		await d
		const again = createTabula({ namespace: NS }, doc)
		await w.settle()
		const r = await doc.gesture(() => again.roles.open('r', URL1))
		expect(r.status).toBe('already-open')
		await w.settle()
		expect(focus).toBe(1)
	})

	it('a window whose owner changed is dropped instead of focused', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const b = await mountActive(w)
		const children = popups(w, 'r')
		const first = await run(w, () => a.doc.gesture(() => a.t.roles.open('r', URL1)))
		expect(first.status).toBe('opened')
		const win = (first as any).window
		await run(w, () => children[0]!.handle.release())
		await claimed(w, b.t, 'r')
		await w.settle()
		expect(a.t.roles.owner('r')).toMatchObject({ kind: 'owned', epochId: b.t.epochId() })
		const r = await a.doc.gesture(() => a.t.roles.open('r', URL1))
		expect(r.status).toBe('already-open')
		expect(win.focusCount).toBe(0)
	})

	it('the reload of an opened window reuses its token: the opener ignores it', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		const children = popups(w, 'r')
		const r = await run(w, () => a.doc.gesture(() => a.t.roles.open('r', URL1)))
		expect(r.status).toBe('opened')
		const url = children[0]!.doc.url
		await children[0]!.doc.close()
		const reloaded = w.document({ url })
		const t = createTabula({ namespace: NS }, reloaded)
		await w.settle()
		await claimed(w, t, 'r')
		await w.settle()
		expect(w.errors).toEqual([])
		expect(a.t.status()).toBe('active')
	})

	it('every call settles, whatever the barrier', async () => {
		const w = newWorld()
		const a = await mountActive(w)
		popups(w, 'r')
		const p = a.doc.gesture(() => a.t.roles.open('r', URL1, { timeoutMs: 100 }))
		a.doc.freeze()
		a.doc.resume()
		await w.settle(12_000)
		expect(['opened', 'timeout', 'owned-unverified']).toContain((await p).status)
	})
})

void rawPort
