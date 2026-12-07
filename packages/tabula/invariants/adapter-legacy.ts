// Drives the unpatched 0.5.0 (packages/tabula-legacy) through its own API in node. Several tabs
// share one process: every call into a tab, and every callback the harness delivers to it, runs
// inside that tab's AsyncLocalStorage context, so per-tab things (sessionStorage, visibility,
// event listeners, lock ownership, timers) can be told apart. Time is the vitest fake clock.
import { AsyncLocalStorage } from 'node:async_hooks'
import { resetDocumentIdentityForTesting } from '@legacy/runtime'
import { Channel, State, type Workspace, createWorkspace } from '@legacy/tabula'
import { vi } from 'vitest'
import type { Adapter, ClaimOutcome, OpenOutcome, OpenTracker, Peer, TabOptions } from './adapter'

const NS = 'app'
const START = 1_700_000_000_000
const als = new AsyncLocalStorage<LTab | null>()
const cur = (): LTab | null => als.getStore() ?? null
const msg = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Handler = (...args: any[]) => void

class Store implements Storage {
	private map = new Map<string, string>()
	failRemove = false
	faults = 0
	onWrite: ((key: string | null, value: string | null) => void) | null = null
	get length() {
		return this.map.size
	}
	clear() {
		this.map.clear()
		this.onWrite?.(null, null)
	}
	getItem(key: string) {
		return this.map.get(key) ?? null
	}
	key(index: number) {
		return [...this.map.keys()][index] ?? null
	}
	removeItem(key: string) {
		if (this.failRemove) {
			this.faults++
			throw new Error('storage unavailable')
		}
		this.map.delete(key)
		this.onWrite?.(key, null)
	}
	setItem(key: string, value: string) {
		this.map.set(key, value)
		this.onWrite?.(key, value)
	}
}

class LTab {
	hidden = false
	hiddenSince = 0
	dead = false
	frozen = false
	lastTick = Number.NEGATIVE_INFINITY
	readonly session = new Store()
	readonly doc = new Map<string, Set<Handler>>()
	readonly win = new Map<string, Set<Handler>>()
	readonly spaces: Workspace<any>[] = []
	run<T>(fn: () => T): T {
		return als.run(this, fn)
	}
}

interface Req {
	name: string
	tab: LTab | null
	callback: (lock: { name: string; mode: string } | null) => unknown
	resolve: (v: unknown) => void
	reject: (e: unknown) => void
	signal?: AbortSignal
	granted: boolean
}

class FakeBC {
	static all: FakeBC[] = []
	onmessage: ((e: { data: unknown }) => void) | null = null
	closed = false
	readonly owner = cur()
	constructor(readonly name: string) {
		FakeBC.all.push(this)
	}
	postMessage(data: unknown) {
		if (this.owner?.dead) return
		const copy = structuredClone(data)
		for (const other of FakeBC.all) {
			if (other === this || other.name !== this.name) continue
			queueMicrotask(() => {
				if (other.closed || other.owner?.dead || other.owner?.frozen || !other.onmessage) return
				als.run(other.owner, () => other.onmessage?.({ data: copy }))
			})
		}
	}
	close() {
		this.closed = true
	}
}

class Locks {
	readonly held = new Map<string, Req>()
	private queues = new Map<string, Req[]>()
	onGrant: ((name: string, tab: LTab | null) => void) | null = null
	constructor(private hop: (fn: () => void) => void) {}

	request(
		name: string,
		options: { mode?: string; ifAvailable?: boolean; signal?: AbortSignal },
		callback: Req['callback'],
	): Promise<unknown> {
		const tab = cur()
		if (tab?.dead) return new Promise(() => {})
		return new Promise((resolve, reject) => {
			const req: Req = {
				name,
				tab,
				callback,
				resolve,
				reject,
				signal: options.signal,
				granted: false,
			}
			if (options.signal?.aborted) {
				reject(new DOMException('The lock request was aborted.', 'AbortError'))
				return
			}
			if (options.ifAvailable && this.held.has(name)) {
				this.hop(() => {
					als.run(tab, () => Promise.resolve().then(() => callback(null))).then(resolve, reject)
				})
				return
			}
			const queue = this.queues.get(name) ?? []
			queue.push(req)
			this.queues.set(name, queue)
			options.signal?.addEventListener(
				'abort',
				() => {
					if (req.granted) return
					const at = queue.indexOf(req)
					if (at >= 0) queue.splice(at, 1)
					reject(new DOMException('The lock request was aborted.', 'AbortError'))
				},
				{ once: true },
			)
			this.pump(name)
		})
	}

	private pump(name: string): void {
		if (this.held.has(name)) return
		const req = this.queues.get(name)?.shift()
		if (!req) return
		if (req.signal?.aborted) {
			this.pump(name)
			return
		}
		req.granted = true
		this.held.set(name, req)
		this.onGrant?.(name, req.tab)
		this.hop(() => {
			if (this.held.get(name) !== req) return
			Promise.resolve()
				.then(() => als.run(req.tab, () => req.callback({ name, mode: 'exclusive' })))
				.then(req.resolve, req.reject)
				.finally(() => {
					if (this.held.get(name) === req) {
						this.held.delete(name)
						this.pump(name)
					}
				})
		})
	}

	releaseTab(tab: LTab) {
		const freed: string[] = []
		for (const [name, req] of this.held) {
			if (req.tab === tab) {
				this.held.delete(name)
				freed.push(name)
			}
		}
		for (const queue of this.queues.values()) {
			for (let i = queue.length - 1; i >= 0; i--) if (queue[i].tab === tab) queue.splice(i, 1)
		}
		for (const name of freed) this.pump(name)
	}
}

const descriptors = new Map<string, PropertyDescriptor | undefined>()
function define(name: string, value: unknown) {
	if (!descriptors.has(name))
		descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

class LPeer implements Peer {
	constructor(
		readonly adapter: LegacyAdapter,
		readonly tab: LTab,
		readonly ws: Workspace<any>,
		readonly namespace: string,
	) {}
	private in<T>(fn: () => T): T {
		return this.tab.run(fn)
	}
	id() {
		return this.in(() => this.ws.tabs.current().id)
	}
	members() {
		try {
			return this.in(() => this.ws.tabs.list().map((t) => t.id))
		} catch {
			return null
		}
	}
	hide() {
		this.adapter.setHidden(this.tab, true)
	}
	isHidden() {
		return this.tab.hidden
	}
	joinLeaderElection() {}
	isLeader() {
		try {
			return this.in(() => this.ws.isLeader())
		} catch {
			return false
		}
	}
	leaderId() {
		try {
			return this.in(() => this.ws.tabs.leader()?.id ?? null)
		} catch {
			return null
		}
	}
	async claim(role: string): Promise<ClaimOutcome> {
		const pending = this.in(() => this.ws.claim(role))
		await this.adapter.advance(50)
		try {
			const result = await pending
			if (result.status === 'claimed') {
				return { status: 'claimed', release: () => this.in(() => result.handle.release()) }
			}
			return { status: 'held', ownerId: result.owner?.id ?? null }
		} catch (error) {
			return { status: 'other', raw: msg(error) }
		}
	}
	claimNoWait(role: string) {
		const pending = this.in(() => this.ws.claim(role))
		pending.catch(() => {})
		return pending
	}
	ownerOf(role: string) {
		try {
			return this.in(() => this.ws.views.get(role)?.id ?? null)
		} catch {
			return null
		}
	}
	async destroy() {
		this.in(() => this.ws.destroy())
		await this.adapter.advance(10)
	}
	crash() {
		this.adapter.crash(this.tab)
	}
	freeze() {
		this.adapter.freeze(this.tab)
	}
	isFrozen() {
		return this.tab.frozen
	}
	healthy() {
		return this.in(() => this.ws.status().lifecycle) === 'ready'
	}
	sendApp(key: string, value: number) {
		this.in(() => this.ws.state.set(key, value))
	}
	recordApp(keys: string[]) {
		const seen: string[] = []
		this.in(() =>
			this.ws.state.on('*', (key) => {
				if (keys.includes(key)) seen.push(key)
			}),
		)
		return seen
	}
	whenFlushing(key: string, fn: () => void) {
		this.in(() => this.ws.state.on(key, () => fn()))
	}
	sendInvalid() {
		try {
			this.in(() => this.ws.state.set('', 1))
		} catch {
			// 0.5 queues the call before ready and fails later; after ready it throws here
		}
	}
	async reload(): Promise<Peer> {
		this.adapter.fireWindow(this.tab, 'pagehide', { persisted: false })
		await this.adapter.advance(500)
		const next = this.adapter.mount(this.tab, this.namespace, {})
		await this.adapter.advance(2000)
		await next.ws.ready.catch(() => {})
		return next
	}
}

class LegacyAdapter implements Adapter {
	readonly version = '0.5.0' as const
	private readonly local = new Store()
	private readonly tabs: LTab[] = []
	private readonly locks: Locks
	private popupRole: string | null = null
	private probe: { called: boolean } | null = null

	constructor() {
		vi.useFakeTimers({ now: START })
		const fakeSetTimeout = globalThis.setTimeout
		const fakeSetInterval = globalThis.setInterval
		this.locks = new Locks((fn) => void fakeSetTimeout(fn, 1))
		const alive = (tab: LTab | null) => !tab?.dead && !tab?.frozen
		define('setTimeout', (cb: Handler, ms?: number, ...args: unknown[]) => {
			const tab = cur()
			return fakeSetTimeout(() => {
				if (alive(tab)) als.run(tab, () => cb(...args))
			}, ms)
		})
		define('setInterval', (cb: Handler, ms?: number, ...args: unknown[]) => {
			const tab = cur()
			return fakeSetInterval(() => {
				if (!alive(tab)) return
				if (tab?.hidden && Date.now() - tab.hiddenSince >= 300_000) {
					// Intensive throttling of a long-hidden tab: one timer wake-up a minute.
					if (Date.now() - tab.lastTick < 60_000) return
				}
				if (tab) tab.lastTick = Date.now()
				als.run(tab, () => cb(...args))
			}, ms)
		})
		define('BroadcastChannel', FakeBC)
		FakeBC.all = []
		this.local.onWrite = (key, value) => {
			const writer = cur()
			for (const tab of this.tabs) {
				if (tab === writer) continue
				for (const h of tab.win.get('storage') ?? []) {
					queueMicrotask(() => als.run(tab, () => h({ key, newValue: value })))
				}
			}
		}
		const session = {
			get length() {
				return (cur()?.session ?? new Store()).length
			},
			clear: () => cur()?.session.clear(),
			getItem: (k: string) => cur()?.session.getItem(k) ?? null,
			key: (i: number) => cur()?.session.key(i) ?? null,
			removeItem: (k: string) => cur()?.session.removeItem(k),
			setItem: (k: string, v: string) => cur()?.session.setItem(k, v),
		}
		define('localStorage', this.local)
		define('sessionStorage', session)
		const listeners = (kind: 'doc' | 'win') => ({
			addEventListener: (event: string, h: Handler) => {
				const tab = cur()
				if (!tab) return
				const set = tab[kind].get(event) ?? new Set()
				tab[kind].set(event, set)
				set.add(h)
			},
			removeEventListener: (event: string, h: Handler) => cur()?.[kind].get(event)?.delete(h),
		})
		define('document', {
			get visibilityState() {
				return cur()?.hidden ? 'hidden' : 'visible'
			},
			...listeners('doc'),
		})
		const win: Record<string, unknown> = {
			focus: () => {},
			location: { href: 'https://example.test/' },
			open: (url: string) => {
				if (this.probe) this.probe.called = true
				const role = this.popupRole
				if (role) queueMicrotask(() => this.spawnPopup(role, url))
				return {}
			},
			...listeners('win'),
		}
		win.self = win
		win.top = win
		define('window', win)
		define('isSecureContext', true)
		define('navigator', { locks: this.locks })
	}

	private newTab() {
		const tab = new LTab()
		this.tabs.push(tab)
		return tab
	}

	mount(tab: LTab, namespace: string, options: TabOptions): LPeer {
		const ws = tab.run(() => {
			// A new document realm for each first workspace of a tab, as in a real second tab.
			resetDocumentIdentityForTesting()
			return createWorkspace<any>(namespace)
		})
		tab.spaces.push(ws)
		if (options.throwingListeners) {
			const boom = () => {
				throw new Error('app listener failure')
			}
			tab.run(() => {
				ws.on('tab:join', boom)
				ws.on('leader:change', boom)
			})
		}
		return new LPeer(this, tab, ws, namespace)
	}

	private spawnPopup(role: string, _url: string) {
		const tab = this.newTab()
		const peer = this.mount(tab, NS, {})
		tab.run(() => {
			void peer.ws.ready.then(() => peer.ws.claim(role)).catch(() => {})
		})
	}

	setHidden(tab: LTab, hidden: boolean) {
		tab.hidden = hidden
		tab.hiddenSince = Date.now()
		this.fireDocument(tab, 'visibilitychange')
	}
	private fireDocument(tab: LTab, event: string) {
		for (const h of [...(tab.doc.get(event) ?? [])]) tab.run(() => h({}))
	}
	fireWindow(tab: LTab, event: string, init: object) {
		for (const h of [...(tab.win.get(event) ?? [])]) tab.run(() => h(init))
	}
	crash(tab: LTab) {
		tab.dead = true
		for (const bc of FakeBC.all) if (bc.owner === tab) bc.closed = true
		this.locks.releaseTab(tab)
	}
	freeze(tab: LTab) {
		// 0.5 registers no freeze listener; the page simply stops running.
		this.fireDocument(tab, 'freeze')
		tab.frozen = true
	}

	async tab(options: TabOptions = {}): Promise<Peer> {
		const tab = this.newTab()
		if (options.hidden) {
			tab.hidden = true
			tab.hiddenSince = Date.now()
		}
		const peer = this.mount(tab, options.namespace ?? NS, options)
		if (options.awaitReady !== false) {
			await this.advance(2000)
			await peer.ws.ready.catch(() => {})
		}
		return peer
	}
	async advance(ms: number) {
		await vi.advanceTimersByTimeAsync(ms)
	}
	now() {
		return Date.now()
	}
	jumpClock(ms: number) {
		vi.setSystemTime(Date.now() + ms)
	}
	storageKeyCount() {
		return this.local.length
	}
	clearStorage() {
		this.local.clear()
	}
	heldLocks() {
		return [...this.locks.held.keys()].filter((n) => n.startsWith('tabula-js:'))
	}
	popupsClaim(role: string) {
		this.popupRole = role
	}
	open(peer: Peer, role: string): OpenTracker {
		const p = peer as LPeer
		let outcome: OpenOutcome = { kind: 'pending', raw: 'pending' }
		const pending = p.tab.run(() => p.ws.open(role, { url: 'https://example.test/popup' }))
		pending.then(
			() => {
				outcome = { kind: 'opened', raw: 'handle' }
			},
			(error) => {
				const text = msg(error)
				outcome = { kind: /was not claimed/.test(text) ? 'timeout' : 'other', raw: text }
			},
		)
		return { outcome: () => outcome }
	}
	async openCallTiming(peer: Peer, role: string) {
		const p = peer as LPeer
		const probe = { called: false }
		this.probe = probe
		const pending = p.tab.run(() => p.ws.open(role, { url: 'https://example.test/popup' }))
		pending.catch(() => {})
		const syncCall = probe.called
		let waited = 0
		while (!probe.called && waited < 50) {
			waited++
			await Promise.resolve()
		}
		this.probe = null
		return { syncCall, afterMicrotasks: syncCall ? 0 : probe.called ? waited : null }
	}
	internalNameDeliveries(peer: Peer) {
		const p = peer as LPeer
		const got: string[] = []
		p.tab.run(() => p.ws.on('view:intent-claim' as any, () => got.push('event:view:intent-claim')))
		return () => got
	}
	async mutateReads(peer: Peer, what: 'values' | 'members') {
		const p = peer as LPeer
		await peer.claim('r')
		p.tab.run(() => p.ws.state.set('obj', { n: 1, nested: { n: 1 } } as any))
		const snapshot = () =>
			p.tab.run(() =>
				JSON.stringify(
					what === 'values'
						? { state: p.ws.state.get('obj') }
						: {
								visible: p.ws.tabs.current().visible,
								id: p.ws.tabs.current().id,
								list: p.ws.tabs.list().map((t) => [t.id, t.visible, t.view]),
								view: p.ws.views.get('r')?.view,
							},
				),
			)
		const before = snapshot()
		p.tab.run(() => {
			if (what === 'values') {
				const obj = p.ws.state.get('obj') as any
				if (obj) obj.nested.n = 99
			} else {
				const self = p.ws.tabs.current() as any
				self.visible = false
				self.id = 'forged'
				const owner = p.ws.views.get('r') as any
				if (owner) owner.view = 'hacked'
			}
		})
		return { before, after: snapshot() }
	}
	async duplicateInstance(peer: Peer) {
		const p = peer as LPeer
		try {
			const second = p.tab.run(() => createWorkspace<any>(p.namespace))
			p.tab.spaces.push(second)
			const a = p.tab.run(() => p.ws.tabs.current().id)
			const b = p.tab.run(() => second.tabs.current().id)
			return { threw: null, sameId: a === b, detail: `second instance created; ids ${a} and ${b}` }
		} catch (error) {
			return { threw: msg(error), sameId: null, detail: `threw ${msg(error)}` }
		}
	}
	async idsAcrossNamespaces(): Promise<[string, string]> {
		const tab = this.newTab()
		const [one, two] = tab.run(() => {
			resetDocumentIdentityForTesting()
			const a = createWorkspace<any>('one')
			const b = createWorkspace<any>('two')
			tab.spaces.push(a, b)
			return [a.tabs.current().id, b.tabs.current().id] as [string, string]
		})
		return [one, two]
	}
	async sendAfterDestroy() {
		const tab = this.newTab()
		return tab.run(() => {
			const channel = new Channel('app', 'tab-id', 'instance-id')
			channel.close()
			try {
				const sent = channel.send('tab:heartbeat', null)
				return { threw: null, detail: `Channel.send after close returned message ${sent.id}` }
			} catch (error) {
				return { threw: msg(error), detail: `threw ${msg(error)}` }
			}
		})
	}
	async destroyUnderFault(role: string) {
		const peer = (await this.tab()) as LPeer
		await peer.claim(role)
		this.local.failRemove = true
		try {
			await peer.destroy()
		} finally {
			this.local.failRemove = false
		}
		await this.advance(1000)
		return { faultsInjected: this.local.faults }
	}
	async claimWhileVacancyChecked(role: string) {
		await this.tab()
		const owner = (await this.tab()) as LPeer
		const claimant = (await this.tab()) as LPeer
		await owner.claim(role)
		let pending: Promise<ClaimOutcome> | null = null
		let probeObserved = false
		this.locks.onGrant = (name, tab) => {
			if (probeObserved || tab === owner.tab || !name.endsWith(`:view:${role}`)) return
			probeObserved = true
			pending = claimant.claim(role)
		}
		owner.crash()
		await this.advance(20_000)
		this.locks.onGrant = null
		const result = pending ? await (pending as Promise<ClaimOutcome>) : await claimant.claim(role)
		return { result, probeObserved }
	}
	async keyAdmission() {
		const mk = () => {
			const channel = { send: () => ({}), getIdentity: () => ({ tabId: 'r', instanceId: 'r-i' }) }
			return new State<Record<string, unknown>>(channel as any, 'r')
		}
		const from = { tabId: 'w', instanceId: 'w-i' }
		const messages = Array.from({ length: 1025 }, (_, i) => ({
			protocol: { major: 1, revision: 1, minRevision: 0 },
			type: 'state:set',
			from,
			id: `m${i}`,
			sentAt: 1,
			payload: {
				operation: {
					kind: 'set',
					key: `k${i}`,
					value: i,
					clock: { wallTime: 1, logical: i },
					...from,
					operationId: `op${i}`,
				},
			},
		}))
		const first = mk()
		const second = mk()
		for (const m of messages) first.handleMessage(m as any)
		for (const m of [...messages].reverse()) second.handleMessage(m as any)
		const a = new Set(first.keys())
		const b = new Set(second.keys())
		const onlyA = [...a].filter((k) => !b.has(k))
		const onlyB = [...b].filter((k) => !a.has(k))
		return {
			stateSurface: true,
			setsAgree: onlyA.length === 0 && onlyB.length === 0,
			detail: `peer 1 admitted ${a.size} keys, peer 2 admitted ${b.size}; only on 1: ${onlyA.join(',')}; only on 2: ${onlyB.join(',')}`,
		}
	}
	async dispose() {
		for (const tab of this.tabs) {
			for (const ws of tab.spaces) {
				try {
					tab.run(() => ws.destroy())
				} catch {
					// already gone
				}
			}
		}
		await vi.advanceTimersByTimeAsync(10).catch(() => {})
		for (const [name, descriptor] of descriptors) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor)
			else delete (globalThis as any)[name]
		}
		descriptors.clear()
		vi.useRealTimers()
	}
}

export const legacy = () => new LegacyAdapter()
