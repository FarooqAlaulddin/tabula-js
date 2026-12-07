import type { LockTable, Port, Runtime, WindowLike } from './runtime'

// ---------------------------------------------------------------------------------
// Public types (docs/CONTRACT-v2.md section 2)

export type Support = 'supported' | 'unsupported'
export interface Capabilities {
	readonly locks: Support
	readonly query: Support
	readonly channel: Support
}
export type Status = 'initializing' | 'active' | 'frozen' | 'suspended' | 'destroyed'
export type Owner =
	| { readonly kind: 'owned'; readonly epochId: string | null; readonly self: boolean }
	| { readonly kind: 'vacant' }
	| { readonly kind: 'unknown' }
export interface Member<P = unknown> {
	readonly epochId: string
	readonly self: boolean
	readonly visible: boolean | 'unknown'
	readonly meta: P | undefined
	readonly isLeader: boolean
	readonly roles: readonly string[]
}
export type EndReason = 'released' | 'lost' | 'suspended' | 'destroyed'
export interface ListenOptions {
	signal?: AbortSignal
}
export interface RoleHandle {
	readonly role: string
	readonly claimId: string
	readonly signal: AbortSignal
	readonly reason: EndReason | null
	release(): Promise<void>
	on(event: 'focus-request', fn: () => void, options?: ListenOptions): () => void
}
export type ClaimResult =
	| { readonly status: 'claimed'; readonly handle: RoleHandle }
	| { readonly status: 'held'; readonly owner: Exclude<Owner, { readonly kind: 'vacant' }> }
	| { readonly status: 'aborted' | 'unsupported' | 'not-ready' }
export type LeaderAbortReason =
	| 'stopped'
	| 'lost'
	| 'frozen'
	| 'suspended'
	| 'destroyed'
	| 'completed'
	| 'error'
export type LeaderEnd = 'stopped' | 'completed' | 'error' | 'destroyed' | 'unsupported'
export interface LeaderRegistration {
	stop(): Promise<void>
	readonly done: Promise<{ readonly reason: LeaderEnd; readonly error?: unknown }>
}
export interface OpenOptions {
	features?: string
	timeoutMs?: number
	signal?: AbortSignal
}
export type OpenResult =
	| {
			readonly status: 'opened' | 'owned-unverified' | 'focused'
			readonly owner: Extract<Owner, { readonly kind: 'owned' }>
			readonly window: WindowLike
	  }
	| { readonly status: 'already-open'; readonly owner: Extract<Owner, { readonly kind: 'owned' }> }
	| {
			readonly status: 'timeout' | 'superseded' | 'aborted' | 'suspended' | 'destroyed'
			readonly window: WindowLike | null
	  }
	| { readonly status: 'blocked' | 'unsupported' | 'not-ready' }
export type SendResult = 'sent' | 'unsupported' | 'suspended'
export interface TabulaOptions {
	namespace: string
	freeze?: 'keep' | 'release-leader'
	openParam?: string
}
export type ErrorCode = 'destroyed' | 'duplicate' | 'invalid-argument'

export class TabulaError extends Error {
	readonly code: ErrorCode
	constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
		super(message, options)
		this.name = 'TabulaError'
		this.code = code
	}
}

export interface Tabula<M extends object = Record<string, unknown>, P = unknown> {
	readonly ready: Promise<Capabilities>
	capabilities(): Capabilities | null
	status(): Status
	epochId(): string | null
	on(event: 'status', fn: (status: Status) => void, options?: ListenOptions): () => void
	on(event: 'restored', fn: () => void, options?: ListenOptions): () => void
	readonly members: {
		list(): readonly Member<P>[] | null
		// biome-ignore lint/complexity/noBannedTypes: `{} | null` is every value but undefined, which announce refuses
		announce(meta: P & ({} | null)): void
		on(
			event: 'change',
			fn: (members: readonly Member<P>[] | null) => void,
			options?: ListenOptions,
		): () => void
	}
	readonly leader: {
		run(
			task: (signal: AbortSignal, lease: { readonly claimId: string }) => unknown,
			options?: { signal?: AbortSignal },
		): LeaderRegistration
		owner(): Owner
		on(event: 'change', fn: (owner: Owner) => void, options?: ListenOptions): () => void
	}
	readonly roles: {
		claim(role: string, options?: { signal?: AbortSignal }): Promise<ClaimResult>
		owner(role: string): Owner
		open(role: string, url: string | URL, options?: OpenOptions): Promise<OpenResult>
		on(
			event: 'change',
			fn: (change: { readonly role: string; readonly owner: Owner }) => void,
			options?: ListenOptions,
		): () => void
	}
	readonly channel: {
		send<K extends keyof M & string>(
			type: K,
			...data: undefined extends M[K] ? [data?: M[K]] : [data: M[K]]
		): SendResult
		on<K extends keyof M & string>(
			type: K,
			fn: (data: M[K], meta: { readonly from: string }) => void,
			options?: ListenOptions,
		): () => void
	}
	destroy(): Promise<void>
}

// ---------------------------------------------------------------------------------
// Helpers

const UNKNOWN = Object.freeze({ kind: 'unknown' as const })
const VACANT: Owner = Object.freeze({ kind: 'vacant' })
const BACKSTOP_MS = 15_000
const UNVERIFIED_GRACE_MS = 1000
const OPEN_TIMEOUT_MS = 10_000
const MAX_NAME = 256

const fail = (code: ErrorCode, message: string, cause?: unknown) =>
	new TabulaError(code, message, cause === undefined ? undefined : { cause })

/** Names are non-empty, well-formed (no lone surrogate) and at most MAX_NAME characters once encoded. */
function checkName(kind: string, value: unknown): string {
	const encoded = attempt(() => (typeof value === 'string' ? encodeURIComponent(value) : ''), '')
	if (!encoded || encoded.length > MAX_NAME)
		throw fail(
			'invalid-argument',
			`${kind} must be a well-formed string of 1 to ${MAX_NAME} encoded characters`,
		)
	return value as string
}

/** Options are absent or an object whose signal, if any, is an AbortSignal (G21). */
function signalOf(options: unknown): AbortSignal | undefined {
	if (options === undefined) return undefined
	const signal = (options as { signal?: AbortSignal } | null)?.signal
	if (
		!options ||
		typeof options !== 'object' ||
		(signal !== undefined && typeof signal?.addEventListener !== 'function')
	)
		throw fail('invalid-argument', 'options must be an object, its signal an AbortSignal')
	return signal
}

/** A structured clone, or invalid-argument if the value cannot be cloned. */
function cloneable<T>(value: T): T {
	try {
		return structuredClone(value)
	} catch (error) {
		throw fail('invalid-argument', 'data cannot be cloned', error)
	}
}

/**
 * Freezes plain objects and arrays all the way down, so reads cannot change state (G21).
 * Frozen first, then walked, so a cycle stops at a frozen node. Typed arrays cannot be
 * frozen and Map, Set and Date stay mutable inside; they are copies all the same.
 */
function deepFreeze<T>(value: T): T {
	if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
	if (ArrayBuffer.isView(value)) return value
	Object.freeze(value)
	for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
	return value
}

const resolved = <T extends object>(value: T) => Promise.resolve(Object.freeze(value))

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === 'AbortError'

const sameOwner = (a: Owner, b: Owner) =>
	a.kind === b.kind &&
	(a.kind !== 'owned' || (b.kind === 'owned' && a.epochId === b.epochId && a.self === b.self))

const sameMembers = (a: readonly Member[], b: readonly Member[]) =>
	a.length === b.length &&
	a.every((m, i) => {
		const n = b[i] as Member
		return (
			m.epochId === n.epochId &&
			m.visible === n.visible &&
			Object.is(m.meta, n.meta) &&
			m.isLeader === n.isLeader &&
			m.roles.length === n.roles.length &&
			m.roles.every((role, j) => role === n.roles[j])
		)
	})

function attempt<T, F>(fn: () => T, fallback: F): T | F {
	try {
		return fn()
	} catch {
		return fallback
	}
}

/** A window proxy whose opener was severed (COOP) can throw on access: treat it as gone. */
const live = (win: WindowLike) => attempt(() => !win.closed, false)
/** A window whose focus() throws is as good as gone. */
const focusWindow = (win: WindowLike) =>
	attempt(() => {
		win.focus()
		return true
	}, false)
const readParam = (href: string, param: string) =>
	attempt(() => new URL(href).searchParams.get(param), null)
const safeDecode = (value: string) => attempt(() => decodeURIComponent(value), null)

type Listener = (...args: any[]) => void

/** Typed emitter. Every listener is isolated: a throw is reported, never propagated (G20). */
class Emitter {
	private map = new Map<string, Set<Listener>>()
	/** Every live listener's removal, so clear() also detaches the abort listeners on caller signals. */
	private offs = new Set<() => void>()
	constructor(private report: (error: unknown) => void) {}
	on(type: string, fn: Listener, options?: ListenOptions): () => void {
		if (typeof fn !== 'function') throw fail('invalid-argument', 'listener must be a function')
		const signal = signalOf(options)
		if (signal?.aborted) return () => {}
		const set = this.map.get(type) ?? new Set<Listener>()
		this.map.set(type, set)
		// An abort listener that runs before ours (a claim on the same signal) may emit first (G20).
		const entry: Listener = (...args) => signal?.aborted || fn(...args)
		set.add(entry)
		const off = () => {
			set.delete(entry)
			this.offs.delete(off)
			signal?.removeEventListener('abort', off)
		}
		this.offs.add(off)
		signal?.addEventListener('abort', off)
		return off
	}
	emit(type: string, ...args: unknown[]): void {
		const set = this.map.get(type)
		if (!set) return
		for (const fn of [...set]) {
			if (!set.has(fn)) continue // removed, aborted or cleared by an earlier listener of this emit
			try {
				fn(...args)
			} catch (error) {
				this.report(error)
			}
		}
	}
	clear(): void {
		for (const off of [...this.offs]) off()
		this.map.clear()
	}
}

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

/**
 * A lock held until release(): grants are not abortable (S1 A10) and ifAvailable refuses a
 * signal (S1 A9). `failure` is set when the request itself was rejected; `quiet` keeps that
 * from being reported.
 */
class Hold {
	state: 'pending' | 'held' | 'ended' = 'pending'
	lost = false
	failure: { error: unknown } | null = null
	readonly granted = deferred<boolean>()
	readonly done: Promise<void>
	private gate = deferred<void>()
	private released = false
	private abort = new AbortController()

	constructor(
		runtime: Runtime,
		name: string,
		options: { mode?: 'shared'; ifAvailable?: boolean; quiet?: boolean },
		onGrant: (hold: Hold) => void,
		onEnd: (hold: Hold) => void,
	) {
		const locks = runtime.locks as NonNullable<Runtime['locks']>
		const { quiet, ...lockOptions } = options
		const request = lockOptions.ifAvailable
			? lockOptions
			: { ...lockOptions, signal: this.abort.signal }
		let outer: Promise<unknown>
		try {
			outer = locks.request(name, request, (lock) => {
				// Not available, or released before the grant: the callback returns and the lock goes.
				if (!lock || this.released) {
					this.granted.resolve(false)
					return
				}
				this.state = 'held'
				this.granted.resolve(true)
				onGrant(this)
				return this.gate.promise
			})
		} catch (error) {
			outer = Promise.reject(error)
		}
		this.done = outer
			.then(
				() => undefined,
				(error) => {
					// A held lock whose request rejects was stolen.
					if (this.state === 'held' && !this.released) this.lost = true
					else if (!isAbort(error)) {
						this.failure = { error }
						if (!quiet) runtime.reportError(error)
					}
				},
			)
			.then(() => {
				const wasHeld = this.state === 'held'
				this.state = 'ended'
				this.granted.resolve(false)
				if (wasHeld) onEnd(this)
			})
	}

	/** Synchronous: resolves the held callback, or withdraws the pending request. */
	release(): void {
		if (this.released) return
		this.released = true
		this.gate.resolve()
		if (this.state === 'pending') this.abort.abort()
	}
}

// ---------------------------------------------------------------------------------
// Engine state

interface Registration {
	task: (signal: AbortSignal, lease: { readonly claimId: string }) => unknown
	ended: boolean
	/** The hold a run started under: a run left over from an older hold never keeps the lock busy. */
	run: { controller: AbortController; settled: Promise<void>; hold: Hold } | null
	done: ReturnType<typeof deferred<{ reason: LeaderEnd; error?: unknown }>>
	stopping: Promise<void> | null
	/** Removes the abort listener this registration put on the caller's signal. */
	detach: (() => void) | null
}

interface PendingOpen {
	window: WindowLike
	/** One caller's wait for the outcome; its own signal ends only its own wait (G17). */
	join: (signal?: AbortSignal) => Promise<OpenResult>
	settle: (result: OpenResult) => void
	grace: unknown
}

interface HandleState {
	handle: RoleHandle
	hold: Hold
	end: (reason: EndReason) => void
	events: Emitter
}

class Epoch {
	readonly holds = new Set<Hold>()
	readonly watchers = new Map<string, Hold>()
	readonly handles = new Map<string, HandleState>()
	readonly opens = new Map<string, PendingOpen>()
	/**
	 * Windows this epoch opened: `child` is the epoch an `o` message with the window's token named,
	 * `owner` that epoch once a snapshot shows it owning the role.
	 */
	readonly windows = new Map<
		string,
		{ window: WindowLike; token: string; child: string | null; owner: string | null }
	>()
	readonly timers = new Set<unknown>()
	port: Port | null = null
	member: Hold | null = null
	leaderHold: Hold | null = null
	ended = false
	/** Non-app envelopes received while frozen, in arrival order, handled at resume (G11). */
	inbox: unknown[] = []
	seq = 0
	applied = 0
	inflight: Promise<void> | null = null
	dirty = false
	known = false
	selfClient: string | null = null
	/**
	 * Own locks lost to another tab (a steal), by role name ('' for the leader), with the last query
	 * started before the loss: until a later snapshot they read as unknown, never vacant (G6).
	 */
	readonly lost = new Map<string, number>()
	/**
	 * Lock names this epoch released with a nudge and a snapshot may still list (WebKit settles a
	 * release before query() drops it). Once one does not, peers that read at the nudge are nudged again.
	 */
	readonly released = new Set<string>()
	trailed = false
	members: readonly Member[] = Object.freeze([])
	memberIds = new Set<string>()
	/** `snap*` is the last snapshot; `leader` and `roles` are what reads show (snapshot plus own locks). */
	snapLeader: Owner = UNKNOWN
	snapRoles = new Map<string, Owner>()
	leader: Owner = UNKNOWN
	roles = new Map<string, Owner>()
	readonly selfOwner: Owner
	presence = new Map<string, { visible: boolean; meta: unknown }>()
	constructor(readonly id: string) {
		this.selfOwner = Object.freeze({ kind: 'owned', epochId: id, self: true })
	}
}

/**
 * Channel wire format; keys are short because every envelope crosses the channel.
 * n: nudge (refresh now). p: presence (e epoch, v visible, m meta). a: app message
 * (t topic, d data, f sender epoch). o: open confirmation (e epoch, r role, token).
 * f: focus request (r role, to target epoch).
 * Unknown k and extra keys are ignored, so new kinds are additive within v2; a breaking
 * wire change moves to a v3 channel name.
 */
type Envelope =
	| { k: 'n' }
	| { k: 'p'; e: string; v: boolean; m: unknown }
	| { k: 'a'; t: string; d: unknown; f: string }
	| { k: 'o'; e: string; r: string; token: string }
	| { k: 'f'; r: string; to: string }

interface RegistryEntry {
	teardown: Promise<void> | null
}

class Engine {
	readonly events: Emitter
	readonly ready: Promise<Capabilities>
	private readonly names
	private readonly openToken: string | null
	/**
	 * Settles when every earlier teardown of this namespace in this realm and every release
	 * of an epoch that pagehide ended has settled: the next epoch starts behind it (G13, G14).
	 */
	private tail: Promise<void>
	private thaw: ReturnType<typeof deferred<void>> | null = null
	private readonly entry: RegistryEntry
	private readyDeferred = deferred<Capabilities>()
	state: Status = 'initializing'
	caps: Capabilities | null = null
	/** The current epoch; set in the constructor and replaced on each bfcache restore. */
	private epoch: Epoch
	private frozen = false
	/** Set at resume until a snapshot taken after it is applied: reads stay unknown (G6, G11). */
	private stale = false
	/** Counts freezes: a table read before one is not applied after it. */
	private freezes = 0
	/** Roles that listeners last heard as owned: a restore tells them of those now vacant (G6). */
	private heard = new Set<string>()
	private meta: unknown = undefined
	private registrations = new Set<Registration>()
	private detach: Array<() => void> = []
	private teardown: Promise<void> | null = null

	constructor(
		readonly runtime: Runtime,
		readonly namespace: string,
		readonly freezePolicy: 'keep' | 'release-leader',
		private readonly openParam: string,
	) {
		this.events = new Emitter((error) => runtime.reportError(error))
		const ns = encodeURIComponent(namespace)
		this.names = {
			leader: `tabula-js:v1:${ns}:leader`,
			role: (role: string) => `tabula-js:v1:${ns}:view:${encodeURIComponent(role)}`,
			member: (id: string) => `tabula-js:v2:${ns}:t:${encodeURIComponent(id)}`,
			memberPrefix: `tabula-js:v2:${ns}:t:`,
			rolePrefix: `tabula-js:v1:${ns}:view:`,
			channel: `tabula-js:v2:${ns}`,
			window: `tabula-js:${ns}`,
		}
		this.ready = this.readyDeferred.promise
		this.ready.catch(() => {})
		this.openToken = readParam(runtime.location(), openParam)
		const registry = runtime.registry()
		const previous = registry.get(namespace) as RegistryEntry | undefined
		if (previous && !previous.teardown)
			throw fail('duplicate', `namespace "${namespace}" is already live in this realm`)
		this.entry = { teardown: null }
		registry.set(namespace, this.entry)
		this.supervise()
		this.tail = previous?.teardown ?? Promise.resolve()
		// The port opens now, even behind a predecessor; only the async part waits.
		const epoch = this.openEpoch()
		this.epoch = epoch
		this.begin(epoch, false)
	}

	private begin(epoch: Epoch, restored: boolean): void {
		const start = () => {
			if (this.alive(epoch)) void this.runEpoch(epoch, restored)
		}
		this.tail.then(start, start)
	}

	/** Resolves at once, or at the next resume while frozen: nothing is requested in between (G11). */
	private thawed(): Promise<void> {
		if (!this.frozen) return Promise.resolve()
		this.thaw ??= deferred<void>()
		return this.thaw.promise
	}

	// --- lifecycle -----------------------------------------------------------------

	private setStatus(next: Status): void {
		if (this.state === next) return
		this.state = next
		this.events.emit('status', next)
	}

	private supervise(): void {
		const rt = this.runtime
		this.detach.push(
			rt.listen('pagehide', (persisted) => {
				if (this.state === 'destroyed') return
				if (persisted) {
					const released = this.endEpoch('suspended')
					this.tail = Promise.all([this.tail, released]).then(() => undefined)
					this.setStatus('suspended')
				} else void this.shutdown(true)
			}),
			rt.listen('pageshow', (persisted) => {
				if (persisted && this.state === 'suspended') {
					this.frozen = false
					const epoch = this.openEpoch()
					this.epoch = epoch
					this.setStatus('initializing')
					this.begin(epoch, true)
				} else void this.refresh()
			}),
			rt.listen('freeze', () => this.onFreeze()),
			rt.listen('resume', () => this.onResume()),
			rt.listen('visibilitychange', () => {
				this.postPresence()
				this.refresh()
			}),
			rt.listen('focus', () => this.refresh()),
		)
	}

	/** Synchronous half of an epoch start: id and open channel. */
	private openEpoch(): Epoch {
		const rt = this.runtime
		const epoch = new Epoch(rt.randomUUID())
		const port = rt.channel(this.names.channel)
		if (port) {
			port.onmessage = (data) => this.receive(epoch, data)
			epoch.port = port
		}
		return epoch
	}

	private async runEpoch(epoch: Epoch, restored: boolean): Promise<void> {
		if (!this.caps) {
			const caps = await this.probe(epoch)
			if (!caps) return
			this.caps = caps
		}
		if (!this.alive(epoch)) return
		// The membership lock is held wherever locks work, so peers can name this epoch (G3).
		if (this.caps.locks === 'supported') {
			// No lock request and no read without a snapshot; a frozen document waits for resume (G6, G11).
			await this.thawed()
			if (!this.alive(epoch)) return
			const member = this.hold(epoch, this.names.member(epoch.id), {}, () =>
				this.post(epoch, { k: 'n' }),
			)
			epoch.member = member
			if (!(await member.granted.promise)) {
				if (!this.alive(epoch)) return
				// The membership lock cannot be taken: nothing can be observed or excluded (G2).
				this.caps = Object.freeze({ ...this.caps, locks: 'unsupported', query: 'unsupported' })
			} else {
				if (!this.alive(epoch)) return
				this.postPresence()
				while (this.caps.query === 'supported' && !epoch.applied) {
					await this.thawed()
					if (!this.alive(epoch)) return
					await this.refresh()
					if (!this.alive(epoch)) return
				}
			}
		}
		await this.thawed() // nothing turns active while frozen (G11)
		if (!this.alive(epoch)) return
		epoch.known = true
		this.setStatus('active')
		if (!this.alive(epoch)) return // a status listener ended this epoch
		const caps = this.caps
		this.armBackstop(epoch)
		this.postPresence()
		this.queueLeader()
		this.readyDeferred.resolve(caps) // settles once; a restore resolves again to no effect
		if (caps.query === 'supported' && !this.frozen) {
			// The first snapshot is a change from unknown (G6); frozen, resume publishes it.
			this.events.emit('leader', epoch.leader)
			for (const role of new Set([...this.heard, ...epoch.roles.keys()]))
				this.emitRole(role, epoch.roles.get(role) ?? VACANT)
			this.events.emit('members', this.members())
		}
		if (restored) this.events.emit('restored')
	}

	/**
	 * Locks count as supported only if an ifAvailable request() works; query separately (G2).
	 * The probe belongs to the epoch: nothing is requested once it has ended or while frozen.
	 */
	private async probe(epoch: Epoch): Promise<Capabilities | null> {
		const rt = this.runtime
		const port = rt.channel(`${this.names.channel}:probe`)
		const channel: Support = port ? 'supported' : 'unsupported'
		port?.close()
		const none: Capabilities = Object.freeze({
			locks: 'unsupported',
			query: 'unsupported',
			channel,
		})
		const locks = rt.locks
		if (!locks) return none
		await this.thawed()
		let query: Support = 'supported'
		try {
			await locks.query()
		} catch {
			query = 'unsupported'
		}
		await this.thawed()
		if (!this.alive(epoch)) return null
		const hold = this.hold(
			epoch,
			`${this.names.memberPrefix}probe`,
			{ ifAvailable: true, quiet: true },
			(h) => h.release(),
			undefined,
			'none',
		)
		await hold.granted.promise
		if (!this.alive(epoch)) return null
		if (hold.failure) return none
		return Object.freeze({ locks: 'supported', query, channel })
	}

	/** Releases every lock and withdraws every request synchronously (G13), the membership lock last. */
	private endEpoch(reason: 'suspended' | 'destroyed', lingerChannel = false): Promise<void> {
		const epoch = this.epoch
		if (epoch.ended) return Promise.resolve()
		epoch.ended = true
		const holds = [...epoch.holds]
		for (const hold of holds) if (hold !== epoch.member) hold.release()
		epoch.member?.release()
		epoch.leaderHold = null
		for (const timer of epoch.timers) this.runtime.clearTimeout(timer)
		epoch.timers.clear()
		const port = epoch.port
		epoch.port = null
		let open = !!port
		const closePort = () => {
			if (open) this.safely(() => port?.close())
			open = false
		}
		if (!lingerChannel) closePort()
		for (const state of [...epoch.handles.values()]) state.end(reason)
		for (const open of [...epoch.opens.values()])
			open.settle({ status: reason, window: open.window })
		for (const registration of this.registrations) registration.run?.controller.abort(reason)
		const settled = Promise.all(holds.map((hold) => hold.done)).then(() => undefined)
		if (!lingerChannel) return settled
		// Peers learn of the released locks from one last nudge, then the port closes; a navigation
		// closes it at once, as an open port keeps the page out of the bfcache (G10).
		const off = this.runtime.listen('pagehide', closePort)
		return settled.then(() => {
			off()
			if (open) this.safely(() => port?.post({ k: 'n' }))
			closePort()
		})
	}

	/** pagehide closes the channel at once: the page may be gone before the locks settle. */
	shutdown(closeChannelNow: boolean): Promise<void> {
		if (this.teardown) return this.teardown
		// Set before any callback runs: a listener that destroys or remounts sees the teardown (G13, G14).
		const done = deferred<void>()
		this.teardown = done.promise
		this.entry.teardown = this.teardown
		const released = this.endEpoch('destroyed', !closeChannelNow)
		for (const registration of [...this.registrations])
			this.endRegistration(registration, 'destroyed')
		for (const off of this.detach) off()
		this.setStatus('destroyed')
		this.events.clear()
		this.readyDeferred.reject(fail('destroyed', 'destroyed before ready')) // no effect once resolved
		void Promise.all([released, this.tail]).then(() => {
			const registry = this.runtime.registry()
			if (registry.get(this.namespace) === this.entry) registry.delete(this.namespace)
			done.resolve()
		})
		return this.teardown
	}

	private onFreeze(): void {
		this.frozen = true
		this.freezes++
		if (this.state === 'active') this.setStatus('frozen')
		const epoch = this.epoch
		if (this.freezePolicy !== 'release-leader' || !this.alive(epoch)) return
		// A pending request is withdrawn too, not only a held lock.
		const hold = epoch.leaderHold
		if (!hold) return
		epoch.leaderHold = null
		for (const registration of this.registrations) registration.run?.controller.abort('frozen')
		hold.release()
		this.changed(epoch, false)
	}

	private onResume(): void {
		this.frozen = false
		const thaw = this.thaw
		this.thaw = null
		const epoch = this.epoch
		if (this.alive(epoch)) {
			// Reads stay unknown, and no task starts, until a snapshot taken after the resume: a lock
			// stolen or a peer gone meanwhile is learned first (G1, G6, G15).
			this.stale = this.caps?.query === 'supported'
			for (const data of epoch.inbox.splice(0)) this.receive(epoch, data)
			if (this.state === 'frozen') this.setStatus('active')
			void this.refresh().then(() => this.queueLeader())
		}
		thaw?.resolve() // after the replay: anything waiting decides from the snapshot taken here
	}

	private alive(epoch: Epoch): boolean {
		return !epoch.ended && this.epoch === epoch && this.state !== 'destroyed'
	}

	private timer(epoch: Epoch, ms: number, fn: () => void): unknown {
		const handle = this.runtime.setTimeout(() => {
			epoch.timers.delete(handle)
			if (this.alive(epoch)) fn()
		}, ms)
		epoch.timers.add(handle)
		return handle
	}

	private armBackstop(epoch: Epoch): void {
		this.timer(epoch, BACKSTOP_MS, () => {
			this.refresh()
			this.queueLeader() // a leader request that failed is asked again
			this.armBackstop(epoch)
		})
	}

	/** `after` is what a release of this lock tells the others: a nudge, a refresh only, or nothing. */
	private hold(
		epoch: Epoch,
		name: string,
		options: { mode?: 'shared'; ifAvailable?: boolean; quiet?: boolean },
		onGrant: (hold: Hold) => void,
		onEnd?: (hold: Hold) => void,
		after: 'nudge' | 'refresh' | 'none' = 'nudge',
	): Hold {
		const hold = new Hold(
			this.runtime,
			name,
			options,
			(h) => {
				epoch.released.delete(name)
				if (!this.alive(epoch)) h.release()
				else onGrant(h)
			},
			(h) => {
				onEnd?.(h)
				if (!this.alive(epoch) || after === 'none') return
				if (after === 'nudge') {
					epoch.released.add(name)
					this.post(epoch, { k: 'n' })
				}
				this.refresh()
			},
		)
		epoch.holds.add(hold)
		hold.done.then(() => epoch.holds.delete(hold))
		return hold
	}

	// --- snapshot ------------------------------------------------------------------

	/** Coalesced: one query in flight plus a dirty flag; none while frozen (G11). */
	refresh(): Promise<void> {
		const epoch = this.epoch
		const locks = this.runtime.locks
		// Nothing is observed before this epoch holds its membership lock (G3, G13), nor while frozen.
		if (
			!this.alive(epoch) ||
			!locks ||
			this.caps?.query !== 'supported' ||
			this.frozen ||
			epoch.member?.state !== 'held'
		)
			return Promise.resolve()
		if (epoch.inflight) {
			epoch.dirty = true
			return epoch.inflight
		}
		epoch.inflight = (async () => {
			do {
				epoch.dirty = false
				const seq = ++epoch.seq
				const freezes = this.freezes
				let table: LockTable
				try {
					table = await locks.query()
				} catch (error) {
					this.runtime.reportError(error)
					// No first snapshot is possible: observation is unsupported, nothing empty is shown (G2).
					if (!epoch.known && this.caps)
						this.caps = Object.freeze({ ...this.caps, query: 'unsupported' })
					return
				}
				if (!this.alive(epoch) || seq <= epoch.applied || this.frozen) return
				// A table read before a freeze is stale after it: read again (G6, G11).
				if (freezes !== this.freezes) {
					epoch.dirty = true
					continue
				}
				epoch.applied = seq
				this.stale = false
				this.apply(epoch, table)
			} while (epoch.dirty && this.alive(epoch) && !this.frozen)
		})().finally(() => {
			epoch.inflight = null
		})
		return epoch.inflight
	}

	private apply(epoch: Epoch, table: LockTable): void {
		const names = this.names
		const byClient = new Map<string, string>()
		const memberIds: string[] = []
		let leaderClient: string | null = null
		const roleClients = new Map<string, string>()
		const trailing = new Set<string>()
		for (const lock of table.held) {
			if (lock.mode !== 'exclusive') continue
			const name = lock.name
			if (epoch.released.has(name) && lock.clientId === epoch.selfClient) trailing.add(name)
			if (name.startsWith(names.memberPrefix)) {
				const id = safeDecode(name.slice(names.memberPrefix.length))
				if (id === null || id === 'probe') continue
				memberIds.push(id)
				byClient.set(lock.clientId, id)
				if (id === epoch.id) epoch.selfClient = lock.clientId
			} else if (name === names.leader) leaderClient = lock.clientId
			else if (name.startsWith(names.rolePrefix)) {
				const role = safeDecode(name.slice(names.rolePrefix.length))
				if (role !== null) roleClients.set(role, lock.clientId)
			}
		}
		const owner = (clientId: string | null): Owner =>
			clientId === null
				? VACANT
				: Object.freeze({
						kind: 'owned',
						epochId: byClient.get(clientId) ?? null,
						self: clientId === epoch.selfClient,
					})
		epoch.snapLeader = owner(leaderClient)
		epoch.snapRoles = new Map([...roleClients].map(([role, id]) => [role, owner(id)]))
		// A lock we released is still listed as ours: the table trails the release, read it again (G5).
		for (const name of epoch.released) if (!trailing.has(name)) epoch.released.delete(name)
		if (trailing.size > 0) {
			epoch.trailed = true
			epoch.dirty = true
		} else if (epoch.trailed) {
			epoch.trailed = false
			this.post(epoch, { k: 'n' })
		}
		const previous = epoch.memberIds
		epoch.memberIds = new Set(memberIds)
		let joined = false
		// Only ids seen as members are dropped: early presence for unseen ids is kept.
		for (const id of previous) if (!epoch.memberIds.has(id)) epoch.presence.delete(id)
		for (const id of memberIds) {
			if (id === epoch.id) continue
			if (!previous.has(id)) joined = true
			if (!epoch.watchers.has(id)) this.watch(epoch, id)
		}
		this.publish(epoch)
		if (joined) this.postPresence()
	}

	/**
	 * Every local transition of this epoch's own locks: reads, refresh, and a nudge for a grant.
	 * A release nudges from the hold's end instead, once the lock is really gone.
	 */
	private changed(epoch: Epoch, nudge = true): void {
		if (!this.alive(epoch)) return
		this.publish(epoch)
		if (nudge) this.post(epoch, { k: 'n' })
		void this.refresh()
	}

	/** Reads = the last snapshot with this epoch's own locks overlaid; emits what changed. */
	private publish(epoch: Epoch): void {
		if (this.frozen || this.stale) return // the snapshot after resume publishes (G6, G11)
		const mine = (o: Owner) => o.kind === 'owned' && o.self
		// Shown as ours, no longer held: lost since the applied snapshot is unknown (undefined >= n is false), else vacant.
		const gone = (key: string) =>
			(epoch.lost.get(key) as number) >= epoch.applied ? UNKNOWN : VACANT
		const leader =
			epoch.leaderHold?.state === 'held'
				? epoch.selfOwner
				: mine(epoch.snapLeader)
					? gone('')
					: epoch.snapLeader
		const roles = new Map<string, Owner>()
		for (const [role, owner] of epoch.snapRoles) {
			const shown = mine(owner) ? gone(role) : owner
			if (shown.kind !== 'vacant') roles.set(role, shown)
		}
		for (const role of epoch.handles.keys()) roles.set(role, epoch.selfOwner)
		const changes: Array<{ role: string; owner: Owner }> = []
		for (const role of new Set([...epoch.roles.keys(), ...roles.keys()])) {
			const next = roles.get(role) ?? VACANT
			if (!sameOwner(next, epoch.roles.get(role) ?? VACANT)) changes.push({ role, owner: next })
		}
		const leaderChanged = !sameOwner(leader, epoch.leader)
		epoch.leader = leader
		epoch.roles = roles
		const membersChanged = this.rebuild(epoch)
		if (!epoch.known) return
		if (leaderChanged) this.events.emit('leader', leader)
		for (const change of changes) {
			this.emitRole(change.role, change.owner)
			this.checkOpen(epoch, change.role)
		}
		for (const role of [...epoch.windows.keys()]) this.confirmOpen(epoch, role)
		if (membersChanged) this.events.emit('members', epoch.members)
	}

	private emitRole(role: string, owner: Owner): void {
		if (owner.kind === 'owned') this.heard.add(role)
		else this.heard.delete(role)
		this.events.emit('role', Object.freeze({ role, owner }))
	}

	/** Rebuilds the member list; true when it differs from the one before. */
	private rebuild(epoch: Epoch): boolean {
		const before = epoch.members
		epoch.members = this.buildMembers(epoch)
		return !sameMembers(before, epoch.members)
	}

	private buildMembers(epoch: Epoch): readonly Member[] {
		const list: Member[] = []
		for (const id of epoch.memberIds) {
			const presence = epoch.presence.get(id)
			const self = id === epoch.id
			const roles: string[] = []
			for (const [role, owner] of epoch.roles)
				if (owner.kind === 'owned' && owner.epochId === id) roles.push(role)
			list.push(
				Object.freeze({
					epochId: id,
					self,
					visible: self ? !this.runtime.hidden() : (presence?.visible ?? 'unknown'),
					meta: self ? this.meta : presence?.meta,
					isLeader: epoch.leader.kind === 'owned' && epoch.leader.epochId === id,
					roles: Object.freeze(roles),
				}),
			)
		}
		return Object.freeze(list)
	}

	/** A shared watcher on a peer's membership lock is granted only when the peer is gone (G4). */
	private watch(epoch: Epoch, id: string): void {
		// Each peer's watcher is granted on its own: a departure needs no nudge, only a refresh.
		const watcher = this.hold(
			epoch,
			this.names.member(id),
			{ mode: 'shared' },
			(hold) => hold.release(),
			undefined,
			'refresh',
		)
		epoch.watchers.set(id, watcher)
		watcher.done.then(() => {
			if (epoch.watchers.get(id) === watcher) epoch.watchers.delete(id)
		})
	}

	// --- channel -------------------------------------------------------------------

	/** Runs a platform call whose failure is reported, never thrown. */
	private safely(fn: () => void): boolean {
		try {
			fn()
			return true
		} catch (error) {
			this.runtime.reportError(error)
			return false
		}
	}

	private post(epoch: Epoch, envelope: Envelope): boolean {
		const port = epoch.port
		return !!port && this.alive(epoch) && this.safely(() => port.post(envelope))
	}

	private postPresence(): void {
		const epoch = this.epoch
		this.post(epoch, { k: 'p', e: epoch.id, v: !this.runtime.hidden(), m: this.meta })
	}

	private receive(epoch: Epoch, data: unknown): void {
		if (!this.alive(epoch) || typeof data !== 'object' || data === null) return
		const message = data as Envelope
		if (this.frozen && message.k !== 'a') {
			epoch.inbox.push(data)
			return
		}
		switch (message.k) {
			case 'n':
				this.refresh()
				return
			case 'p': {
				if (typeof message.e !== 'string' || message.e === epoch.id) return
				// The channel delivered a private clone; freezing it is enough (G21).
				epoch.presence.set(message.e, { visible: message.v === true, meta: deepFreeze(message.m) })
				if (!epoch.memberIds.has(message.e)) {
					this.refresh()
					return
				}
				// Unknown reads (frozen, or before the snapshot after resume) rebuild at that snapshot.
				if (this.known() && this.rebuild(epoch)) this.events.emit('members', epoch.members)
				return
			}
			case 'a':
				// App messages reach listeners even while frozen: the browser delivered them (G11).
				if (typeof message.t !== 'string' || typeof message.f !== 'string') return
				this.events.emit(`message:${message.t}`, message.d, Object.freeze({ from: message.f }))
				return
			case 'o': {
				// Bound to the window opened with that token, even after its caller stopped waiting.
				const known = epoch.windows.get(message.r)
				if (!known || known.token !== message.token || typeof message.e !== 'string') return
				known.child = message.e
				this.refresh().then(() => this.confirmOpen(epoch, message.r))
				return
			}
			case 'f':
				if (message.to === epoch.id) epoch.handles.get(message.r)?.events.emit('focus-request')
				return
		}
	}

	send(type: string, data: unknown): SendResult {
		this.usable('send')
		checkName('message type', type)
		cloneable(data)
		if (this.caps?.channel === 'unsupported') return 'unsupported'
		if (this.state === 'suspended') return 'suspended'
		const epoch = this.epoch
		if (!epoch.port) return 'unsupported'
		try {
			epoch.port.post({ k: 'a', t: type, d: data, f: epoch.id })
		} catch (error) {
			throw fail('invalid-argument', 'data cannot be sent', error)
		}
		return 'sent'
	}

	// --- reads ---------------------------------------------------------------------

	usable(what: string): void {
		if (this.state === 'destroyed') throw fail('destroyed', `${what} after destroy`)
	}

	/** The epoch whose snapshot reads may use, or null when unknown (G6). */
	private known(): Epoch | null {
		const epoch = this.epoch
		// `active` excludes frozen: the status is `frozen` from freeze to resume.
		return this.state === 'active' && epoch.known && !this.stale && this.caps?.query === 'supported'
			? epoch
			: null
	}

	members(): readonly Member[] | null {
		return this.known()?.members ?? null
	}

	announce(meta: unknown): void {
		this.usable('announce')
		if (meta === undefined) throw fail('invalid-argument', 'meta must not be undefined')
		this.meta = deepFreeze(cloneable(meta))
		const epoch = this.known()
		if (epoch && this.rebuild(epoch)) this.events.emit('members', epoch.members)
		this.postPresence()
	}

	leaderOwner(): Owner {
		return this.known()?.leader ?? UNKNOWN
	}

	roleOwner(role: string): Owner {
		checkName('role', role)
		const epoch = this.known()
		return epoch ? (epoch.roles.get(role) ?? VACANT) : UNKNOWN
	}

	epochId(): string | null {
		const epoch = this.epoch
		return epoch.ended ? null : epoch.id
	}

	// --- leader --------------------------------------------------------------------

	run(
		task: (signal: AbortSignal, lease: { readonly claimId: string }) => unknown,
		options?: { signal?: AbortSignal },
	): LeaderRegistration {
		this.usable('leader.run')
		if (typeof task !== 'function') throw fail('invalid-argument', 'task must be a function')
		const registration: Registration = {
			task,
			ended: false,
			run: null,
			done: deferred(),
			stopping: null,
			detach: null,
		}
		const result: LeaderRegistration = Object.freeze({
			stop: () => this.stopRegistration(registration),
			done: registration.done.promise,
		})
		const signal = signalOf(options)
		if (signal?.aborted) {
			this.endRegistration(registration, 'stopped')
			return result
		}
		if (signal) {
			const onAbort = () => void this.stopRegistration(registration)
			signal.addEventListener('abort', onAbort, { once: true })
			registration.detach = () => signal.removeEventListener('abort', onAbort)
		}
		this.registrations.add(registration)
		this.queueLeader()
		return result
	}

	private queueLeader(): void {
		const epoch = this.epoch
		if (!this.alive(epoch) || (this.state !== 'active' && this.state !== 'frozen')) return
		if (this.caps?.locks !== 'supported') {
			for (const registration of [...this.registrations])
				this.endRegistration(registration, 'unsupported')
			return
		}
		// A request that failed left an ended hold behind: ask again (the backstop does too).
		if (epoch.leaderHold?.state === 'ended') epoch.leaderHold = null
		// Only a registration ready to run asks for the lock; a run of an older hold counts for neither.
		const wants = [...this.registrations].some((r) => !r.ended && !r.stopping && r.run === null)
		if (!wants) {
			// Releasing is not a request: it also happens while frozen (G11).
			const hold = epoch.leaderHold
			const busy = [...this.registrations].some((r) => r.run && r.run.hold === hold)
			if (hold && !busy) {
				epoch.leaderHold = null
				hold.release()
				this.changed(epoch, false)
			}
			return
		}
		if (this.frozen || this.stale) return // resume asks again after its snapshot
		if (epoch.leaderHold) {
			if (epoch.leaderHold.state === 'held') this.startTasks(epoch)
			return
		}
		const hold = this.hold(
			epoch,
			this.names.leader,
			{},
			() => {
				this.changed(epoch)
				this.startTasks(epoch)
			},
			() => {
				if (epoch.leaderHold !== hold) return
				epoch.lost.set('', epoch.seq)
				epoch.leaderHold = null
				for (const registration of this.registrations) registration.run?.controller.abort('lost')
				this.changed(epoch, false)
			},
		)
		epoch.leaderHold = hold
	}

	/** Runs under the hold that is still live: a listener may have ended or frozen it meanwhile. */
	private startTasks(epoch: Epoch): void {
		const hold = epoch.leaderHold
		for (const registration of [...this.registrations]) {
			if (!this.alive(epoch) || !hold || epoch.leaderHold !== hold || hold.state !== 'held') return
			// Never while the previous invocation is unsettled (G9).
			if (registration.ended || registration.run || registration.stopping) continue
			const controller = new AbortController()
			const finished = deferred<void>()
			registration.run = { controller, settled: finished.promise, hold }
			let outcome: Promise<unknown>
			try {
				const lease = Object.freeze({ claimId: this.runtime.randomUUID() })
				outcome = Promise.resolve(registration.task(controller.signal, lease))
			} catch (error) {
				outcome = Promise.reject(error)
			}
			outcome.then(
				() => this.taskSettled(registration, controller, null, finished.resolve),
				(error) => this.taskSettled(registration, controller, { error }, finished.resolve),
			)
		}
	}

	private taskSettled(
		registration: Registration,
		controller: AbortController,
		failure: { error: unknown } | null,
		finished: () => void,
	): void {
		registration.run = null
		finished()
		const counts = !controller.signal.aborted && !registration.ended
		// The signal aborts however the invocation ends, so cleanup bound to it runs (G15).
		controller.abort(failure ? 'error' : 'completed')
		// After any abort the outcome is ignored (G15): lost, frozen and suspended rerun on the next grant.
		if (counts) {
			if (failure) this.runtime.reportError(failure.error)
			this.endRegistration(registration, failure ? 'error' : 'completed', failure?.error)
		}
		this.queueLeader()
	}

	private endRegistration(registration: Registration, reason: LeaderEnd, error?: unknown): void {
		if (registration.ended) return
		registration.ended = true
		registration.detach?.()
		this.registrations.delete(registration)
		registration.run?.controller.abort(reason === 'destroyed' ? 'destroyed' : 'stopped')
		registration.done.resolve(Object.freeze(reason === 'error' ? { reason, error } : { reason }))
	}

	private stopRegistration(registration: Registration): Promise<void> {
		if (registration.stopping) return registration.stopping
		if (registration.ended) return Promise.resolve()
		registration.stopping = (async () => {
			const run = registration.run
			// The hold this stop may release, taken now: the settling task itself can release it.
			const hold = run?.hold ?? this.epoch.leaderHold
			run?.controller.abort('stopped')
			// A task that ignores its signal still lets stop() settle once the registration ends.
			if (run) await Promise.race([run.settled, registration.done.promise])
			this.endRegistration(registration, 'stopped')
			this.queueLeader()
			if (hold && this.epoch.leaderHold !== hold) await hold.done
		})()
		return registration.stopping
	}

	// --- roles ---------------------------------------------------------------------

	claim(role: string, options?: { signal?: AbortSignal }): Promise<ClaimResult> {
		this.usable('claim')
		checkName('role', role)
		const signal = signalOf(options)
		const epoch = this.epoch
		// Not-ready outranks every other answer; an aborted signal outranks unsupported.
		if (!this.alive(epoch) || this.state !== 'active')
			return resolved({ status: 'not-ready' as const })
		if (signal?.aborted) return resolved({ status: 'aborted' as const })
		if (this.caps?.locks === 'unsupported') return resolved({ status: 'unsupported' as const })
		if (epoch.handles.has(role))
			return resolved({ status: 'held' as const, owner: this.heldOwner(role) })
		return new Promise<ClaimResult>((resolve) => {
			const hold = this.hold(
				epoch,
				this.names.role(role),
				{ ifAvailable: true },
				(h) => {
					// ifAvailable takes no signal: an abort that came first is honoured at the grant.
					if (signal?.aborted) {
						h.release()
						return resolve(Object.freeze({ status: 'aborted' }))
					}
					const state = this.makeHandle(epoch, role, h, signal)
					epoch.handles.set(role, state)
					// The open confirmation goes before the nudge (changed).
					if (this.openToken)
						this.post(epoch, { k: 'o', e: epoch.id, r: role, token: this.openToken })
					this.changed(epoch)
					resolve(
						Object.freeze(
							signal?.aborted
								? { status: 'aborted' as const }
								: { status: 'claimed' as const, handle: state.handle },
						),
					)
				},
				(h) => {
					const state = epoch.handles.get(role)
					if (h.lost) epoch.lost.set(role, epoch.seq)
					if (state?.hold === h) state.end(h.lost ? 'lost' : 'released')
				},
			)
			hold.granted.promise.then(async (granted) => {
				if (granted) return
				// The order of the call's own answers: not-ready, aborted, unsupported (G16).
				const now = () =>
					!this.alive(epoch) || this.state !== 'active'
						? ('not-ready' as const)
						: signal?.aborted
							? ('aborted' as const)
							: null
				let status = now() ?? (hold.failure ? ('unsupported' as const) : null)
				if (!status) {
					await this.refresh()
					// Suspended, destroyed or frozen while the refusal waited for its snapshot.
					status = now()
				}
				resolve(
					Object.freeze(status ? { status } : { status: 'held', owner: this.heldOwner(role) }),
				)
			})
		})
	}

	/** A refused claim never reports vacant: the holder may have released in between. */
	private heldOwner(role: string): Exclude<Owner, { readonly kind: 'vacant' }> {
		const owner = this.roleOwner(role)
		return owner.kind === 'vacant' ? UNKNOWN : owner
	}

	private makeHandle(epoch: Epoch, role: string, hold: Hold, signal?: AbortSignal): HandleState {
		const controller = new AbortController()
		const events = new Emitter((error) => this.runtime.reportError(error))
		let reason: EndReason | null = null
		const onAbort = () => void state.handle.release()
		const state: HandleState = {
			hold,
			events,
			end: (why) => {
				if (reason) return
				reason = why
				signal?.removeEventListener('abort', onAbort)
				if (epoch.handles.get(role) === state) epoch.handles.delete(role)
				hold.release()
				events.clear()
				controller.abort(why)
				this.changed(epoch, false)
			},
			handle: Object.freeze({
				role,
				claimId: this.runtime.randomUUID(),
				signal: controller.signal,
				get reason() {
					return reason
				},
				release: () => {
					state.end('released')
					return hold.done
				},
				on: (event: 'focus-request', fn: () => void, options?: ListenOptions) => {
					this.usable('on')
					if (event !== 'focus-request') throw fail('invalid-argument', `unknown event ${event}`)
					// The emitter checks the arguments; on an ended handle the listener is dropped at once.
					const off = events.on(event, fn, options)
					if (reason) off()
					return off
				},
			}),
		}
		signal?.addEventListener('abort', onAbort, { once: true })
		return state
	}

	// --- open ----------------------------------------------------------------------

	open(role: string, url: string | URL, options: OpenOptions = {}): Promise<OpenResult> {
		this.usable('open')
		checkName('role', role)
		const signal = signalOf(options)
		const timeoutMs = options.timeoutMs
		if (
			timeoutMs !== undefined &&
			!(Number.isFinite(timeoutMs) && timeoutMs > 0) // isFinite is false for a non-number
		)
			throw fail('invalid-argument', 'timeoutMs must be a finite number above 0')
		// A popup elsewhere cannot join this namespace, and the open token stays on this origin (G17).
		const location = this.runtime.location()
		const here = attempt(() => new URL(location).origin, null)
		const target = attempt(
			() =>
				typeof url === 'string' || url instanceof URL ? new URL(url, location || undefined) : null,
			null,
		)
		if (!target || (here && target.origin !== here) || !/^https?:$/.test(target.protocol))
			throw fail('invalid-argument', 'url must be a same-origin http(s) URL')
		// noopener and noreferrer leave no window to confirm or focus.
		const features = options.features
		if (
			features !== undefined &&
			(typeof features !== 'string' || /\bno(opener|referrer)\b/i.test(features))
		)
			throw fail('invalid-argument', 'features must be a string without noopener or noreferrer')
		if (!this.alive(this.epoch) || this.state !== 'active')
			return resolved({ status: 'not-ready' as const })
		if (signal?.aborted) return resolved({ status: 'aborted' as const, window: null })
		// Without observation nothing can be confirmed: open is unsupported there too (G2).
		if (this.caps?.locks === 'unsupported' || this.caps?.query === 'unsupported')
			return resolved({ status: 'unsupported' as const })
		const epoch = this.known()
		if (!epoch) return resolved({ status: 'not-ready' as const })
		// Decided synchronously from the current snapshot: nothing is awaited before
		// window.open, so a user gesture is kept (G17, S5 A26).
		const owner = epoch.roles.get(role) ?? VACANT
		if (owner.kind === 'owned') {
			const known = epoch.windows.get(role)
			if (known && !owner.self && owner.epochId && known.owner === owner.epochId) {
				if (live(known.window) && focusWindow(known.window))
					return resolved({ status: 'focused' as const, owner, window: known.window })
			}
			if (known) epoch.windows.delete(role)
			if (owner.epochId && !owner.self) this.post(epoch, { k: 'f', r: role, to: owner.epochId })
			return resolved({ status: 'already-open' as const, owner })
		}
		const previous = epoch.opens.get(role)
		// A live pending window is focused, not reopened (that would reload it): this call joins its wait.
		if (previous && live(previous.window) && focusWindow(previous.window))
			return previous.join(signal)
		previous?.settle({ status: 'superseded', window: previous.window })
		const token = this.runtime.randomUUID()
		target.searchParams.set(this.openParam, token)
		let win: WindowLike | null = null
		try {
			win = this.runtime.open(
				target.href,
				`${this.names.window}:${encodeURIComponent(role)}`,
				features,
			)
		} catch (error) {
			this.runtime.reportError(error)
		}
		if (!win) return resolved({ status: 'blocked' as const })
		// window.open can run page code that ends this epoch before it returns.
		if (!this.alive(epoch))
			return resolved({
				status:
					(this.state as Status) === 'destroyed' ? ('destroyed' as const) : ('suspended' as const),
				window: win,
			})
		const opened = win
		epoch.windows.set(role, { window: opened, token, child: null, owner: null })
		const waiters = new Set<(result: OpenResult) => void>()
		const pending: PendingOpen = {
			window: opened,
			grace: null,
			join: (callerSignal) =>
				new Promise<OpenResult>((resolve) => {
					const done = (result: OpenResult) => {
						waiters.delete(done)
						callerSignal?.removeEventListener('abort', onAbort)
						resolve(Object.freeze(result))
					}
					const onAbort = () => {
						done({ status: 'aborted', window: opened })
						// The open is given up only when no caller waits for it any longer.
						if (waiters.size === 0) pending.settle({ status: 'aborted', window: opened })
					}
					waiters.add(done)
					callerSignal?.addEventListener('abort', onAbort, { once: true })
				}),
			settle: (outcome) => {
				// Settles once: a pending open is listed until it settles.
				if (epoch.opens.get(role) !== pending) return
				epoch.opens.delete(role)
				this.runtime.clearTimeout(timeout)
				this.runtime.clearTimeout(pending.grace)
				for (const done of [...waiters]) done(outcome)
			},
		}
		const timeout = this.timer(epoch, timeoutMs ?? OPEN_TIMEOUT_MS, () =>
			this.fresh(epoch, () => {
				const now = this.roleOwner(role)
				pending.settle(
					now.kind === 'owned' && !now.self
						? { status: 'owned-unverified', owner: now, window: opened }
						: { status: 'timeout', window: opened },
				)
			}),
		)
		epoch.opens.set(role, pending)
		return pending.join(signal)
	}

	/** Runs `fn` on a snapshot taken after any freeze or in-flight refresh, so a stale read never decides. */
	private async fresh(epoch: Epoch, fn: () => void): Promise<void> {
		// A freeze can come again while a refresh is awaited: decide only when neither is pending.
		while (this.frozen || epoch.inflight) {
			await this.thawed()
			if (!this.alive(epoch)) return
			await this.refresh()
		}
		if (this.alive(epoch)) fn()
	}

	/** On a role change during an open: an owner without the token is unverified after a grace period. */
	private checkOpen(epoch: Epoch, role: string): void {
		const open = epoch.opens.get(role)
		const owner = epoch.roles.get(role)
		if (!open || !owner) return
		if (owner.kind !== 'owned' || owner.self) {
			// The role went vacant: the next owner gets a full grace period.
			this.runtime.clearTimeout(open.grace) // clearTimeout ignores null
			open.grace = null
			return
		}
		if (open.grace) return
		open.grace = this.timer(epoch, UNVERIFIED_GRACE_MS, () =>
			this.fresh(epoch, () => {
				open.grace = null
				const now = this.roleOwner(role)
				if (now.kind === 'owned' && !now.self)
					open.settle({ status: 'owned-unverified', owner: now, window: open.window })
			}),
		)
	}

	/** A window is bound to the epoch its token named once a snapshot shows that epoch owning the role. */
	private confirmOpen(epoch: Epoch, role: string): void {
		const known = epoch.windows.get(role)
		if (!this.alive(epoch) || !known?.child || known.owner) return
		const owner = this.roleOwner(role)
		if (owner.kind !== 'owned' || owner.epochId !== known.child) return
		known.owner = known.child
		const open = epoch.opens.get(role)
		if (open?.window === known.window)
			open.settle({ status: 'opened', owner, window: known.window })
	}
}

// ---------------------------------------------------------------------------------
// Public factory

/** Builds an instance on a given runtime: the browser's (index.ts) or the memory one (testing.ts). */
export function createTabulaOn<M extends object = Record<string, unknown>, P = unknown>(
	runtime: Runtime,
	options: TabulaOptions,
): Tabula<M, P> {
	// No options, or not an object, has no namespace: invalid-argument from checkName.
	const namespace = checkName('namespace', options?.namespace)
	const freeze = options.freeze === undefined ? 'keep' : options.freeze
	if (freeze !== 'keep' && freeze !== 'release-leader')
		throw fail('invalid-argument', 'freeze must be "keep" or "release-leader"')
	const openParam = checkName(
		'openParam',
		options.openParam === undefined ? 'tabula-open' : options.openParam,
	)
	const engine = new Engine(runtime, namespace, freeze, openParam)
	/** An `on` method for the given event names; `type` renames the event inside the engine. */
	const on =
		(events: readonly string[], type?: string) =>
		(event: string, fn: Listener, opts?: ListenOptions) => {
			engine.usable('on')
			if (!events.includes(event)) throw fail('invalid-argument', `unknown event ${event}`)
			return engine.events.on(type ?? event, fn, opts)
		}
	const change = (type: string) => on(['change'], type)
	return Object.freeze({
		ready: engine.ready,
		capabilities: () => engine.caps,
		status: () => engine.state,
		epochId: () => engine.epochId(),
		on: on(['status', 'restored']),
		members: Object.freeze({
			list: () => engine.members(),
			announce: (meta: unknown) => engine.announce(meta),
			on: change('members'),
		}),
		leader: Object.freeze({
			run: (...args: Parameters<Engine['run']>) => engine.run(...args),
			owner: () => engine.leaderOwner(),
			on: change('leader'),
		}),
		roles: Object.freeze({
			claim: (role: string, opts?: { signal?: AbortSignal }) => engine.claim(role, opts),
			owner: (role: string) => engine.roleOwner(role),
			open: (role: string, url: string | URL, opts?: OpenOptions) => engine.open(role, url, opts),
			on: change('role'),
		}),
		channel: Object.freeze({
			send: (type: string, data: unknown) => engine.send(type, data),
			on: (type: string, fn: Listener, opts?: ListenOptions) => {
				engine.usable('on')
				checkName('message type', type)
				return engine.events.on(`message:${type}`, fn, opts)
			},
		}),
		destroy: () => engine.shutdown(false),
	}) as unknown as Tabula<M, P>
}
