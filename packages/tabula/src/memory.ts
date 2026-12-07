// In-memory browser: documents, a Web Locks lock table, BroadcastChannel, a virtual
// clock and page lifecycle. It implements what the specs permit, not what one engine
// happened to do: grant order among waiters is a seeded permutation, and the engine
// profiles switch the behaviours the experiments found to differ (S2, S4, S7).
import type {
	LifecycleEvent,
	LockInfo,
	LockMode,
	LockOptions,
	LockTable,
	Locks,
	Port,
	Runtime,
	WindowLike,
} from './runtime'

/**
 * chrome-158 and chromium-145 differ in bfcache and query rules (S2, S4); firefox-161 never
 * caches a page that holds or awaits a lock when navigation starts (S8 A4); webkit-26
 * refuses lock names over 1024 characters (S6 A31).
 */
export type EngineProfile = 'chrome-158' | 'chromium-145' | 'firefox-161' | 'webkit-26' | 'unknown'

export interface WorldOptions {
	seed?: number
	profile?: EngineProfile
	/** 'fifo' grants waiters in request order; 'random' permutes them (default). */
	grantOrder?: 'fifo' | 'random'
	/** Delay between a lock change and the waiter's grant callback, in ms. */
	latency?: number
	/** Delay before a crashed document's locks are released (S1: about 250 ms). */
	crashDelay?: number
	/**
	 * A query() round trip takes 1 ms plus up to this many more (seeded); the table is
	 * captured at a random point inside it, so grants and releases can overtake the answer.
	 */
	queryLatency?: number
	/**
	 * Channel delivery takes the latency plus up to this many ms (seeded). Order per sender
	 * and receiver is kept; across senders, and against lock grants, it is not.
	 */
	channelJitter?: number
	/**
	 * WebKit: a held lock's request settles this many ms before the table drops it, so a
	 * query() in between still lists the lock and waiters still wait (default 0).
	 */
	releaseLag?: number
}

export interface DocumentOptions {
	url?: string
	hidden?: boolean
	locks?: boolean
	query?: boolean
	channel?: boolean
	opener?: MemoryDocument
	/** The client id; a reload keeps it (S1 A2). Defaults to a fresh one. */
	clientId?: string
	/** False models an insecure origin: no navigator.locks and no crypto.randomUUID. */
	secure?: boolean
	/** True: as an opened window, severed from its opener by COOP; its proxy throws (S5 A22). */
	coop?: boolean
}

/** Faults a test can switch on in one document's platform. */
export interface DocumentFaults {
	/** query() rejects with this error while set. */
	query: Error | null
	/** request() rejects with the returned error for a name (it never reaches the table). */
	request: ((name: string) => Error | null) | null
}

type DocState = 'active' | 'frozen' | 'cached' | 'dead'

interface Task {
	at: number
	seq: number
	doc: MemoryDocument | null
	fn: () => void
	/** Runs even while its document is frozen (Chrome delivers channel messages). */
	whileFrozen?: boolean
	cancelled?: boolean
	/** Created by runtime.setTimeout: hidden-tab throttling applies to it. */
	timer?: boolean
	/** A channel delivery to this port (a pending one evicts a page entering the bfcache). */
	port?: MemoryPort
}

interface Request {
	id: number
	name: string
	mode: LockMode
	doc: MemoryDocument
	callback: (lock: { name: string } | null) => unknown
	resolve: (value: unknown) => void
	reject: (error: unknown) => void
	held: boolean
	/** The callback's task has been scheduled (grant made in the table). */
	granted: boolean
}

const domError = (name: string, message: string) => {
	const error = new Error(message)
	error.name = name
	return error
}

/**
 * Drains the microtask queue (and anything it schedules) before the next task. A
 * MessageChannel macrotask works in Node and browsers and is not replaced by fake timers.
 */
const drain = () =>
	new Promise<void>((resolve) => {
		const { port1, port2 } = new MessageChannel()
		port1.onmessage = () => {
			port1.close()
			resolve()
		}
		port2.postMessage(null)
	})

function xorshift(seed: number): () => number {
	let state = seed >>> 0 || 1
	return () => {
		state ^= state << 13
		state ^= state >>> 17
		state ^= state << 5
		return (state >>> 0) / 4294967296
	}
}

export class World {
	now = 0
	readonly profile: EngineProfile
	readonly errors: unknown[] = []
	readonly documents = new Set<MemoryDocument>()
	focused: MemoryDocument | null = null
	/** Called when a document opens a window; returns the new document. */
	onOpen: ((url: string, opener: MemoryDocument) => MemoryDocument | null) | null = null
	popupsAllowed = true
	readonly options: Required<Omit<WorldOptions, 'profile'>>
	private random: () => number
	private uuidRandom: () => number
	private tasks: Task[] = []
	private seq = 0
	private nextId = 0
	private requests: Request[] = []
	readonly ports = new Map<string, Set<MemoryPort>>()

	constructor(options: WorldOptions = {}) {
		this.options = {
			seed: options.seed ?? 1,
			grantOrder: options.grantOrder ?? 'random',
			latency: options.latency ?? 1,
			crashDelay: options.crashDelay ?? 250,
			queryLatency: options.queryLatency ?? 3,
			channelJitter: options.channelJitter ?? 2,
			releaseLag: options.releaseLag ?? 0,
		}
		this.profile = options.profile ?? 'chrome-158'
		this.random = xorshift(this.options.seed)
		// Ids draw from their own stream, so they do not shift the schedule.
		this.uuidRandom = xorshift(this.options.seed ^ 0x9e3779b9)
	}

	/** A seeded version 4 uuid (what getRandomValues gives where randomUUID is missing). */
	uuid(): string {
		const hex = Array.from({ length: 32 }, () => Math.floor(this.uuidRandom() * 16).toString(16))
		hex[12] = '4'
		hex[16] = '89ab'[Math.floor(this.uuidRandom() * 4)] as string
		const h = hex.join('')
		return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
	}

	document(options: DocumentOptions = {}): MemoryDocument {
		const doc = new MemoryDocument(this, options, options.clientId ?? `client-${++this.nextId}`)
		this.documents.add(doc)
		// Every real document load ends with pageshow (persisted false), as a task of its own.
		this.schedule(doc, 0, () => doc.fire('pageshow', false))
		return doc
	}

	/** Schedules fn at now + delay in doc's task queue (null: the browser's own). */
	schedule(doc: MemoryDocument | null, delay: number, fn: () => void, whileFrozen = false): Task {
		const task: Task = { at: this.now + Math.max(0, delay), seq: ++this.seq, doc, fn, whileFrozen }
		this.tasks.push(task)
		return task
	}

	/** The pending timer tasks of doc (hidden-tab throttling moves them). */
	timersOf(doc: MemoryDocument): Task[] {
		return this.tasks.filter((t) => t.timer && t.doc === doc && !t.cancelled)
	}

	/** Whether a channel message is still waiting for an open port of doc. */
	hasPendingDelivery(doc: MemoryDocument): boolean {
		return this.tasks.some((t) => !t.cancelled && t.port && t.port.doc === doc && !t.port.closed)
	}

	private runnable(task: Task): boolean {
		if (task.cancelled) return false
		const doc = task.doc
		if (!doc) return true
		if (doc.state === 'active') return true
		if (doc.state === 'frozen') return task.whileFrozen === true
		return false
	}

	private next(limit: number): Task | null {
		let best: Task | null = null
		for (const task of this.tasks) {
			if (task.at > limit || !this.runnable(task)) continue
			if (!best || task.at < best.at || (task.at === best.at && task.seq < best.seq)) best = task
		}
		return best
	}

	/** Runs every task due within ms of virtual time, draining microtasks between tasks. */
	async advance(ms = 0): Promise<void> {
		const limit = this.now + ms
		await drain()
		for (;;) {
			const task = this.next(limit)
			if (!task) break
			this.tasks.splice(this.tasks.indexOf(task), 1)
			if (task.at > this.now) this.now = task.at
			try {
				task.fn()
			} catch (error) {
				this.errors.push(error)
			}
			await drain()
		}
		this.now = limit
		this.tasks = this.tasks.filter((task) => !task.cancelled && task.doc?.state !== 'dead')
	}

	/** Advances until no task is due within ms, in steps (default: settle). */
	settle(ms = 5000): Promise<void> {
		return this.advance(ms)
	}

	// --- locks -------------------------------------------------------------------

	request(
		doc: MemoryDocument,
		name: string,
		options: LockOptions,
		callback: (lock: { name: string } | null) => unknown,
	): Promise<unknown> {
		const mode = options.mode ?? 'exclusive'
		if (name.startsWith('-'))
			return Promise.reject(domError('NotSupportedError', 'name starts with -'))
		if (options.ifAvailable && options.signal)
			return Promise.reject(domError('NotSupportedError', 'ifAvailable with signal'))
		if (this.profile === 'webkit-26' && name.length > 1024)
			return Promise.reject(domError('NotSupportedError', 'lock name too long'))
		const fault = doc.faults.request?.(name)
		if (fault) return Promise.reject(fault)
		if (options.signal?.aborted) return Promise.reject(options.signal.reason)
		if (doc.state === 'dead') return new Promise(() => {})
		return new Promise((resolve, reject) => {
			const request: Request = {
				id: ++this.nextId,
				name,
				mode,
				doc,
				callback,
				resolve,
				reject,
				held: false,
				granted: false,
			}
			if (options.ifAvailable && !this.grantable(request)) {
				this.schedule(doc, 0, () => this.runCallback(request, null))
				return
			}
			this.requests.push(request)
			options.signal?.addEventListener('abort', () => {
				if (request.held || !this.requests.includes(request)) return
				this.requests.splice(this.requests.indexOf(request), 1)
				reject(options.signal?.reason)
				this.process(name)
			})
			this.process(name)
		})
	}

	/**
	 * Test hook: a `steal: true` request. Every holder of name is dropped (its request
	 * rejects with AbortError, as in the browser) and the stealer is granted first.
	 */
	steal(doc: MemoryDocument, name: string, callback: (lock: { name: string } | null) => unknown) {
		for (const r of this.requests.filter((q) => q.name === name && q.held)) {
			this.requests.splice(this.requests.indexOf(r), 1)
			// The holder hears of it as a task of its own page: a frozen one only at resume.
			this.schedule(r.doc, this.options.latency, () => r.reject(domError('AbortError', 'stolen')))
		}
		return new Promise((resolve, reject) => {
			const request: Request = {
				id: ++this.nextId,
				name,
				mode: 'exclusive',
				doc,
				callback,
				resolve,
				reject,
				held: false,
				granted: false,
			}
			this.requests.push(request)
			this.grant(request)
		})
	}

	/** ifAvailable: grantable only if nothing waits for the name and the held set allows it. */
	private grantable(request: Request): boolean {
		const same = this.requests.filter((r) => r.name === request.name)
		if (same.some((r) => !r.held)) return false
		if (request.mode === 'exclusive') return same.length === 0
		return !same.some((r) => r.mode === 'exclusive')
	}

	/** Grants what the table allows for name. Among waiters the order is permuted. */
	private process(name: string): void {
		for (;;) {
			const held = this.requests.filter((r) => r.name === name && r.held)
			const waiting = this.requests.filter((r) => r.name === name && !r.held)
			if (waiting.length === 0) return
			if (held.some((r) => r.mode === 'exclusive')) return
			const head =
				this.options.grantOrder === 'random'
					? waiting[Math.floor(this.random() * waiting.length)]
					: waiting[0]
			if (head.mode === 'exclusive') {
				if (held.length > 0) return
				this.grant(head)
				return
			}
			// Shared: grant the chosen head and every other shared waiter with it.
			for (const r of waiting) if (r.mode === 'shared') this.grant(r)
			return
		}
	}

	private grant(request: Request): void {
		request.held = true
		request.granted = true
		this.schedule(request.doc, this.options.latency, () =>
			this.runCallback(request, { name: request.name }),
		)
	}

	private runCallback(request: Request, lock: { name: string } | null): void {
		let result: unknown
		try {
			result = request.callback(lock)
		} catch (error) {
			this.finish(request, () => request.reject(error))
			return
		}
		Promise.resolve(result).then(
			(value) => this.finish(request, () => request.resolve(value)),
			(error) => this.finish(request, () => request.reject(error)),
		)
	}

	private finish(request: Request, settle: () => void): void {
		if (request.doc.state === 'dead') return
		if (request.held && this.options.releaseLag > 0) {
			settle()
			this.schedule(null, this.options.releaseLag, () => this.drop(request))
			return
		}
		this.drop(request, settle)
	}

	private drop(request: Request, settle?: () => void): void {
		const index = this.requests.indexOf(request)
		if (index !== -1) this.requests.splice(index, 1)
		settle?.()
		if (request.held) this.process(request.name)
	}

	/** Drops every lock and request of a document, as the browser does at its death. */
	releaseAll(doc: MemoryDocument): void {
		const names = new Set<string>()
		this.requests = this.requests.filter((r) => {
			if (r.doc !== doc) return true
			names.add(r.name)
			return false
		})
		for (const name of names) this.process(name)
	}

	/** Test inspection: every request in the table, held or pending, with its document. */
	lockTable(): Array<{ name: string; mode: LockMode; held: boolean; doc: MemoryDocument }> {
		return this.requests.map((r) => ({ name: r.name, mode: r.mode, held: r.held, doc: r.doc }))
	}

	holds(doc: MemoryDocument): boolean {
		return this.requests.some((r) => r.doc === doc && r.held)
	}

	/** Requests of doc still waiting in the table. */
	waits(doc: MemoryDocument): boolean {
		return this.requests.some((r) => r.doc === doc && !r.held)
	}

	query(doc: MemoryDocument): Promise<LockTable> {
		// Chrome 158: a query evicts any cached page still holding a lock (S4 A5).
		if (this.profile !== 'chromium-145')
			for (const other of this.documents)
				if (other.state === 'cached' && this.holds(other)) other.evict()
		const info = (r: Request): LockInfo => ({
			name: r.name,
			mode: r.mode,
			clientId: r.doc.clientId,
		})
		// The table is read at a random point of the round trip and delivered at its end.
		const total = 1 + this.random() * this.options.queryLatency
		const captureAt = this.random() * total
		return new Promise((resolve) => {
			let table: LockTable | null = null
			this.schedule(doc, captureAt, () => {
				table = {
					held: this.requests.filter((r) => r.held).map(info),
					pending: this.requests.filter((r) => !r.held).map(info),
				}
			})
			this.schedule(doc, total, () => resolve(table as LockTable))
		})
	}

	// --- channel -------------------------------------------------------------------

	post(from: MemoryPort, message: unknown): void {
		const data = structuredClone(message)
		for (const port of this.ports.get(from.name) ?? []) {
			if (port === from) continue
			const target = port.doc
			if (target.state === 'cached') {
				// Any message evicts a cached page that still listens (S2 A12).
				target.evict()
				continue
			}
			// Per sender and receiver the order holds; the delay varies between pairs.
			const earliest = this.now + this.options.latency + this.random() * this.options.channelJitter
			const at = Math.max(earliest, port.lastFrom.get(from) ?? 0)
			port.lastFrom.set(from, at)
			const task = this.schedule(
				target,
				at - this.now,
				() => {
					if (!port.closed && target.state !== 'dead') port.onmessage?.(structuredClone(data))
				},
				this.profile === 'chrome-158',
			)
			task.port = port
		}
	}

	coin(): boolean {
		return this.random() < 0.5
	}

	crashDelay(): number {
		return this.options.crashDelay
	}
}

export class MemoryPort implements Port {
	onmessage: ((data: unknown) => void) | null = null
	closed = false
	/** Latest delivery time per sending port: keeps a sender's messages in order. */
	readonly lastFrom = new Map<MemoryPort, number>()
	constructor(
		readonly world: World,
		readonly doc: MemoryDocument,
		readonly name: string,
	) {
		let set = world.ports.get(name)
		if (!set) {
			set = new Set()
			world.ports.set(name, set)
		}
		set.add(this)
	}
	post(message: unknown): void {
		if (this.closed) throw domError('InvalidStateError', 'channel closed')
		this.world.post(this, message)
	}
	close(): void {
		this.closed = true
		this.world.ports.get(this.name)?.delete(this)
	}
}

export class MemoryDocument {
	state: DocState = 'active'
	hidden: boolean
	readonly url: string
	readonly log: string[] = []
	private hiddenSince: number | null
	activation = false
	readonly faults: DocumentFaults = { query: null, request: null }
	private listeners = new Map<LifecycleEvent, Set<(persisted: boolean) => void>>()
	private readonly registryMap = new Map<string, unknown>()
	windows = new Map<string, { win: MemoryWindow }>()
	readonly runtime: Runtime

	constructor(
		readonly world: World,
		readonly options: DocumentOptions,
		readonly clientId: string,
	) {
		this.url = options.url ?? 'https://app.test/'
		this.hidden = options.hidden ?? false
		this.hiddenSince = this.hidden ? world.now : null
		const doc = this
		const locks: Locks | null =
			options.locks === false || options.secure === false
				? null
				: {
						request: (name, opts, callback) => world.request(doc, name, opts, callback),
						query: () => {
							if (options.query === false)
								return Promise.reject(domError('SecurityError', 'query blocked'))
							if (doc.faults.query) return Promise.reject(doc.faults.query)
							return world.query(doc)
						},
					}
		this.runtime = {
			locks,
			channel: (name) =>
				options.channel === false || doc.state === 'dead' ? null : new MemoryPort(world, doc, name),
			setTimeout: (fn, ms) => {
				const task = world.schedule(doc, doc.timerDelay(ms), fn)
				task.timer = true
				return task
			},
			clearTimeout: (handle) => {
				if (handle) (handle as Task).cancelled = true
			},
			listen(event, fn) {
				let set = doc.listeners.get(event)
				if (!set) {
					set = new Set()
					doc.listeners.set(event, set)
				}
				set.add(fn)
				return () => set?.delete(fn)
			},
			hidden: () => doc.hidden,
			open: (url, target, features) => doc.openWindow(url, target, features),
			location: () => doc.url,
			randomUUID: () => world.uuid(),
			registry: () => doc.registryMap,
			reportError: (error) => world.errors.push(error),
		}
	}

	/** Hidden-tab throttling: 1 s alignment, 60 s after 5 minutes hidden (S3). */
	private timerDelay(ms: number): number {
		return this.alignedAt(this.world.now + ms) - this.world.now
	}

	/** The time a timer due at `at` fires: unchanged while visible, else on the throttle grid. */
	private alignedAt(at: number): number {
		if (!this.hidden || this.hiddenSince === null) return at
		const step = this.world.now - this.hiddenSince >= 300_000 ? 60_000 : 1000
		return Math.ceil(at / step) * step
	}

	/** Test hook: delivers a lifecycle event to this document's listeners. */
	fire(event: LifecycleEvent, persisted = false): void {
		this.dispatch(event, persisted)
	}

	private dispatch(event: LifecycleEvent, persisted = false): void {
		this.log.push(`${event}${persisted ? ':persisted' : ''}`)
		for (const fn of [...(this.listeners.get(event) ?? [])]) {
			try {
				fn(persisted)
			} catch (error) {
				this.world.errors.push(error)
			}
		}
	}

	/** Runs fn synchronously with transient user activation, like a click handler. */
	gesture<T>(fn: () => T): T {
		this.activation = true
		try {
			return fn()
		} finally {
			this.activation = false
		}
	}

	private openWindow(url: string, target: string, _features?: string): WindowLike | null {
		if (!this.world.popupsAllowed || !this.activation) return null
		// Opening a window consumes the transient activation: a second open is blocked.
		this.activation = false
		const existing = this.windows.get(target)
		// A COOP-severed window cannot be found by name any more (S5 A22).
		if (existing && !existing.win.gone && !existing.win.severed) {
			existing.win.navigate(url)
			return existing.win
		}
		const win = new MemoryWindow(this.world, this, url)
		this.windows.set(target, { win })
		return win
	}

	setHidden(hidden: boolean): void {
		if (this.hidden === hidden || this.state === 'dead') return
		this.hidden = hidden
		this.hiddenSince = hidden ? this.world.now : null
		// Timers already scheduled are throttled too, never earlier than they were due.
		if (hidden)
			for (const task of this.world.timersOf(this))
				task.at = Math.max(task.at, this.alignedAt(task.at))
		this.dispatch('visibilitychange')
		if (!hidden) {
			this.world.focused = this
			this.dispatch('focus')
		}
	}

	freeze(): void {
		if (this.state !== 'active') return
		this.dispatch('freeze')
		this.state = 'frozen'
	}

	resume(): void {
		if (this.state !== 'frozen') return
		this.state = 'active'
		this.dispatch('resume')
	}

	/** Navigates away into the bfcache: pagehide(persisted), then cached or evicted. */
	async enterCache(): Promise<void> {
		if (this.state !== 'active') return
		const busy = () => this.world.holds(this) || this.world.waits(this)
		// Firefox decides before pagehide: a page with a lock or a request pending is not cached.
		if (this.world.profile === 'firefox-161' && busy()) return this.close()
		this.dispatch('pagehide', true)
		await drain()
		this.state = 'cached'
		const evicts =
			this.world.profile === 'chromium-145' ||
			((this.world.profile === 'unknown' || this.world.profile === 'webkit-26') &&
				this.world.coin())
		// A pending request blocks caching as a held lock does (S2 A4).
		if (evicts && busy()) this.evict()
		// A message already on its way to an open port evicts the page (S2 A12).
		else if (this.world.hasPendingDelivery(this)) this.evict()
	}

	/**
	 * Reloads: pagehide (not persisted), the document dies, and a new one takes its place
	 * with the same client id on Chrome (S1 A2), a new one on firefox-161 and webkit-26, and
	 * the same named windows. Returns the new document.
	 */
	async reload(): Promise<MemoryDocument> {
		await this.close()
		const keepsId = this.world.profile !== 'firefox-161' && this.world.profile !== 'webkit-26'
		const next = this.world.document({
			...this.options,
			url: this.url,
			clientId: keepsId ? this.clientId : undefined,
		})
		next.windows = this.windows
		for (const { win } of next.windows.values()) win.opener = next
		return next
	}

	/** Returns from the bfcache: pageshow(persisted). False if it was evicted. */
	restore(): boolean {
		if (this.state !== 'cached') return false
		this.state = 'active'
		this.dispatch('pageshow', true)
		return true
	}

	evict(): void {
		if (this.state === 'dead') return
		this.state = 'dead'
		this.closePorts()
		this.world.releaseAll(this)
	}

	/** Closes the tab: pagehide (not persisted), then the document dies. */
	async close(): Promise<void> {
		if (this.state === 'dead') return
		if (this.state === 'active') {
			this.dispatch('pagehide', false)
			await drain()
		}
		this.state = 'dead'
		this.closePorts()
		this.world.releaseAll(this)
	}

	/** Crash or discard: no event runs; locks are released after the crash delay. */
	crash(): void {
		if (this.state === 'dead') return
		this.state = 'dead'
		this.closePorts()
		this.world.schedule(null, this.world.crashDelay(), () => this.world.releaseAll(this))
	}

	private closePorts(): void {
		for (const set of this.world.ports.values())
			for (const port of [...set]) if (port.doc === this) port.close()
	}
}

export class MemoryWindow implements WindowLike {
	doc: MemoryDocument | null = null
	focusCount = 0
	private shut = false
	private loading: Task | null = null
	constructor(
		readonly world: World,
		public opener: MemoryDocument,
		url: string,
	) {
		this.navigate(url)
	}
	/** Whether the window is gone, as the simulation knows it (never throws). */
	get gone(): boolean {
		return this.shut || this.doc?.state === 'dead'
	}
	/** Whether COOP cut the window off from its opener. */
	get severed(): boolean {
		return this.doc?.options.coop === true
	}
	get closed(): boolean {
		if (this.severed) throw domError('SecurityError', 'window severed by COOP')
		return this.gone
	}
	/** The old document closes; the new one loads as a browser task, not inside the call. */
	navigate(url: string): void {
		const old = this.doc
		if (old) void old.close()
		this.doc = null
		if (this.loading) this.loading.cancelled = true
		this.loading = this.world.schedule(null, this.world.options.latency, () => {
			this.doc = this.world.onOpen?.(url, this.opener) ?? null
		})
	}
	/** Closes the window (a test hook, or window.close()). */
	close(): void {
		if (this.loading) this.loading.cancelled = true
		if (this.doc) void this.doc.close()
		this.shut = true
	}
	focus(): void {
		if (this.severed) throw domError('SecurityError', 'window severed by COOP')
		this.focusCount += 1
		// Only the opener's own proxy inside a gesture moves focus (S5, S6 A35).
		if (this.doc && this.opener.activation) this.world.focused = this.doc
	}
}
