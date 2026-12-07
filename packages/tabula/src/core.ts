import type { LockTable, Port, Runtime, WindowLike } from './runtime'

// ---------------------------------------------------------------------------------
// Public types (docs/CONTRACT-v2.md section 2)

export type Support = 'supported' | 'unsupported'
export interface Capabilities {
	readonly locks: Support
	readonly query: Support
	readonly channel: Support
}
export type Status = 'initializing' | 'active' | 'suspended' | 'destroyed'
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
export type LeaderAbortReason = 'stopped' | 'lost' | 'frozen' | 'suspended' | 'destroyed'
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
			readonly owner: Owner
			readonly window: WindowLike
	  }
	| { readonly status: 'already-open'; readonly owner: Owner }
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
		announce(meta: P): void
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
		send<K extends keyof M & string>(type: K, data: M[K]): SendResult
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

/** Names are non-empty, well-formed and at most MAX_NAME characters once encoded. */
function checkName(kind: string, value: unknown): string {
	if (typeof value !== 'string' || value.length === 0)
		throw fail('invalid-argument', `${kind} must be a non-empty string`)
	let encoded: string
	try {
		encoded = encodeURIComponent(value)
	} catch (error) {
		throw fail('invalid-argument', `${kind} is not a well-formed string`, error)
	}
	if (encoded.length > MAX_NAME) throw fail('invalid-argument', `${kind} is too long`)
	return value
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
			m.meta === n.meta &&
			m.isLeader === n.isLeader &&
			m.roles.join('\u0000') === n.roles.join('\u0000')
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
const readParam = (href: string, param: string) =>
	attempt(() => new URL(href).searchParams.get(param), null)
const safeDecode = (value: string) => attempt(() => decodeURIComponent(value), null)

type Listener = (...args: any[]) => void

/** Typed emitter. Every listener is isolated: a throw is reported, never propagated (G20). */
class Emitter {
	private map = new Map<string, Set<Listener>>()
	constructor(private report: (error: unknown) => void) {}
	on(type: string, fn: Listener, options?: ListenOptions): () => void {
		if (typeof fn !== 'function') throw fail('invalid-argument', 'listener must be a function')
		const signal = options?.signal
		if (signal?.aborted) return () => {}
		const set = this.map.get(type) ?? new Set<Listener>()
		this.map.set(type, set)
		const entry: Listener = (...args) => fn(...args)
		set.add(entry)
		const off = () => {
			set.delete(entry)
			signal?.removeEventListener('abort', off)
		}
		signal?.addEventListener('abort', off)
		return off
	}
	emit(type: string, ...args: unknown[]): void {
		const set = this.map.get(type)
		if (!set) return
		for (const fn of [...set]) {
			try {
				fn(...args)
			} catch (error) {
				this.report(error)
			}
		}
	}
	clear(): void {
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

/** A lock held until release(): grants are not abortable (S1 A10) and ifAvailable refuses a signal (S1 A9). */
class Hold {
	state: 'pending' | 'held' | 'ended' = 'pending'
	lost = false
	readonly granted = deferred<boolean>()
	readonly done: Promise<void>
	private gate = deferred<void>()
	private released = false
	private abort = new AbortController()

	constructor(
		runtime: Runtime,
		name: string,
		options: { mode?: 'shared'; ifAvailable?: boolean },
		onGrant: (hold: Hold) => void,
		onEnd: (hold: Hold) => void,
	) {
		const locks = runtime.locks as NonNullable<Runtime['locks']>
		const request = options.ifAvailable ? options : { ...options, signal: this.abort.signal }
		let outer: Promise<unknown>
		try {
			outer = locks.request(name, request, (lock) => {
				if (!lock) {
					this.granted.resolve(false)
					return
				}
				if (this.released) {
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
					else if (!isAbort(error)) runtime.reportError(error)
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
	/** The epoch a run started in: a run left over from an older epoch never holds the lock (H13). */
	run: { controller: AbortController; settled: Promise<void>; epoch: Epoch } | null
	done: ReturnType<typeof deferred<{ reason: LeaderEnd; error?: unknown }>>
	stopping: Promise<void> | null
}

interface PendingOpen {
	role: string
	token: string
	window: WindowLike
	promise: Promise<OpenResult>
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
	/** Windows this epoch opened, bound to the owner epoch that confirmed them (F14). */
	readonly windows = new Map<string, { window: WindowLike; owner: string | null }>()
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
	/** Every earlier teardown of this namespace in this realm; teardowns chain (G14, F17). */
	private readonly after: Promise<void>
	private readonly entry: RegistryEntry
	private readyDeferred = deferred<Capabilities>()
	state: Status = 'initializing'
	caps: Capabilities | null = null
	/** The current epoch; set in the constructor and replaced on each bfcache restore. */
	private epoch: Epoch
	private frozen = false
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
			throw fail('duplicate', `a Tabula instance for "${namespace}" is already live here`)
		this.entry = { teardown: null }
		registry.set(namespace, this.entry)
		this.supervise()
		this.after = previous?.teardown ?? Promise.resolve()
		// The port opens now, even behind a predecessor; only the async part waits (H10).
		const epoch = this.openEpoch()
		this.epoch = epoch
		const start = () => {
			if (this.alive(epoch)) void this.runEpoch(epoch, false)
		}
		this.after.then(start, start)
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
					void this.endEpoch('suspended')
					this.setStatus('suspended')
				} else void this.shutdown(true)
			}),
			rt.listen('pageshow', (persisted) => {
				if (persisted && this.state === 'suspended') {
					this.frozen = false
					const epoch = this.openEpoch()
					this.epoch = epoch
					this.setStatus('initializing')
					void this.runEpoch(epoch, true)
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

	/** Synchronous half of an epoch start: id and open channel (H10, H12). */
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
		if (!this.caps) this.caps = await this.probe()
		if (!this.alive(epoch)) return
		const caps = this.caps
		if (caps.query === 'supported') {
			const member = this.hold(epoch, this.names.member(epoch.id), {}, () =>
				this.post(epoch, { k: 'n' }),
			)
			epoch.member = member
			await member.granted.promise
			if (!this.alive(epoch)) return
			this.postPresence()
			await this.refresh()
			if (!this.alive(epoch)) return
		}
		epoch.known = true
		this.setStatus('active')
		this.armBackstop(epoch)
		this.postPresence()
		this.queueLeader()
		this.readyDeferred.resolve(caps) // settles once; a restore resolves again to no effect
		if (!this.frozen) this.events.emit('members', this.members())
		if (restored) this.events.emit('restored')
	}

	/** Locks count as supported only if an ifAvailable request() works; query separately (G2). */
	private async probe(): Promise<Capabilities> {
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
		let query: Support = 'supported'
		try {
			await locks.query()
		} catch {
			query = 'unsupported'
		}
		try {
			await locks.request(`${this.names.memberPrefix}probe`, { ifAvailable: true }, () => {})
		} catch {
			return none
		}
		return Object.freeze({ locks: 'supported', query, channel })
	}

	/** Releases every lock and withdraws every request synchronously (G13), the membership lock last (F16). */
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
		const closePort = () => this.safely(() => port?.close())
		if (!lingerChannel) closePort()
		for (const state of [...epoch.handles.values()]) state.end(reason)
		for (const open of [...epoch.opens.values()])
			open.settle({ status: reason, window: open.window })
		for (const registration of this.registrations) registration.run?.controller.abort(reason)
		const settled = Promise.all(holds.map((hold) => hold.done)).then(() => undefined)
		if (!lingerChannel) return settled
		// Peers learn of the released locks from one last nudge, then the port closes (H14).
		return settled.then(() => {
			this.safely(() => port?.post({ k: 'n' }))
			closePort()
		})
	}

	/** pagehide closes the channel at once: the page may be gone before the locks settle. */
	shutdown(closeChannelNow: boolean): Promise<void> {
		if (this.teardown) return this.teardown
		const released = this.endEpoch('destroyed', !closeChannelNow)
		for (const registration of [...this.registrations])
			this.endRegistration(registration, 'destroyed')
		for (const off of this.detach) off()
		this.setStatus('destroyed')
		this.events.clear()
		this.readyDeferred.reject(fail('destroyed', 'destroyed before ready')) // no effect once resolved
		this.teardown = Promise.all([released, this.after]).then(() => {
			const registry = this.runtime.registry()
			if (registry.get(this.namespace) === this.entry) registry.delete(this.namespace)
		})
		this.entry.teardown = this.teardown
		return this.teardown
	}

	private onFreeze(): void {
		this.frozen = true
		const epoch = this.epoch
		if (this.freezePolicy !== 'release-leader' || !this.alive(epoch)) return
		// A pending request is withdrawn too, not only a held lock (H6).
		const hold = epoch.leaderHold
		if (!hold) return
		epoch.leaderHold = null
		for (const registration of this.registrations) registration.run?.controller.abort('frozen')
		hold.release()
		this.changed(epoch)
	}

	private onResume(): void {
		this.frozen = false
		const epoch = this.epoch
		if (!this.alive(epoch)) return
		for (const data of epoch.inbox.splice(0)) this.receive(epoch, data)
		this.queueLeader()
		this.refresh()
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
			this.armBackstop(epoch)
		})
	}

	private hold(
		epoch: Epoch,
		name: string,
		options: { mode?: 'shared'; ifAvailable?: boolean },
		onGrant: (hold: Hold) => void,
		onEnd?: (hold: Hold) => void,
	): Hold {
		const hold = new Hold(
			this.runtime,
			name,
			options,
			(h) => {
				if (!this.alive(epoch)) h.release()
				else onGrant(h)
			},
			(h) => {
				onEnd?.(h)
				if (this.alive(epoch)) {
					this.post(epoch, { k: 'n' })
					this.refresh()
				}
			},
		)
		epoch.holds.add(hold)
		hold.done.then(() => epoch.holds.delete(hold))
		return hold
	}

	// --- snapshot ------------------------------------------------------------------

	/** Coalesced: one query in flight plus a dirty flag (MASTERPLAN 4.3); none while frozen (G11, F15). */
	refresh(): Promise<void> {
		const epoch = this.epoch
		const locks = this.runtime.locks
		if (!this.alive(epoch) || !locks || this.caps?.query !== 'supported' || this.frozen)
			return Promise.resolve()
		if (epoch.inflight) {
			epoch.dirty = true
			return epoch.inflight
		}
		epoch.inflight = (async () => {
			do {
				epoch.dirty = false
				const seq = ++epoch.seq
				let table: LockTable
				try {
					table = await locks.query()
				} catch (error) {
					this.runtime.reportError(error)
					return
				}
				if (!this.alive(epoch) || seq <= epoch.applied) return
				epoch.applied = seq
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
		for (const lock of table.held) {
			if (lock.mode !== 'exclusive') continue
			const name = lock.name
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
		const previous = epoch.memberIds
		epoch.memberIds = new Set(memberIds)
		let joined = false
		// Only ids seen as members are dropped: early presence for unseen ids is kept (H12).
		for (const id of previous) if (!epoch.memberIds.has(id)) epoch.presence.delete(id)
		for (const id of memberIds) {
			if (id === epoch.id) continue
			if (!previous.has(id)) joined = true
			if (!epoch.watchers.has(id)) this.watch(epoch, id)
		}
		this.publish(epoch)
		if (joined) this.postPresence()
	}

	/** Every local transition of this epoch's own locks (grant, release, loss): reads, refresh, nudge. */
	private changed(epoch: Epoch): void {
		if (!this.alive(epoch)) return
		this.publish(epoch)
		this.post(epoch, { k: 'n' })
		void this.refresh()
	}

	/** Reads = the last snapshot with this epoch's own locks overlaid; emits what changed. */
	private publish(epoch: Epoch): void {
		if (this.frozen) return // resume refreshes and publishes (G11)
		const mine = (o: Owner) => o.kind === 'owned' && o.self
		const leader =
			epoch.leaderHold?.state === 'held'
				? epoch.selfOwner
				: mine(epoch.snapLeader)
					? VACANT
					: epoch.snapLeader
		const roles = new Map<string, Owner>()
		for (const [role, owner] of epoch.snapRoles) if (!mine(owner)) roles.set(role, owner)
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
			this.events.emit('role', Object.freeze(change))
			this.checkOpen(epoch, change.role)
		}
		if (membersChanged) this.events.emit('members', epoch.members)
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
		const watcher = this.hold(epoch, this.names.member(id), { mode: 'shared' }, (hold) =>
			hold.release(),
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
				if (this.rebuild(epoch) && epoch.known && this.state === 'active')
					this.events.emit('members', epoch.members)
				return
			}
			case 'a':
				// App messages reach listeners even while frozen: the browser delivered them (G11).
				if (typeof message.t !== 'string' || typeof message.f !== 'string') return
				this.events.emit(`message:${message.t}`, message.d, Object.freeze({ from: message.f }))
				return
			case 'o': {
				const open = epoch.opens.get(message.r)
				if (!open || open.token !== message.token || typeof message.e !== 'string') return
				const child = message.e
				this.refresh().then(() => this.confirmOpen(epoch, open, child))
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

	listen(type: string, fn: Listener, options?: ListenOptions): () => void {
		this.usable('on')
		return this.events.on(type, fn, options)
	}

	private usable(what: string): void {
		if (this.state === 'destroyed') throw fail('destroyed', `${what} after destroy`)
	}

	/** The epoch whose snapshot reads may use, or null when unknown (G6). */
	private known(): Epoch | null {
		const epoch = this.epoch
		return this.state === 'active' &&
			epoch.known &&
			!this.frozen &&
			this.caps?.query === 'supported'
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
		}
		const result: LeaderRegistration = Object.freeze({
			stop: () => this.stopRegistration(registration),
			done: registration.done.promise,
		})
		const signal = options?.signal
		if (signal?.aborted) {
			registration.ended = true
			registration.done.resolve(Object.freeze({ reason: 'stopped' as const }))
			return result
		}
		signal?.addEventListener('abort', () => void this.stopRegistration(registration), {
			once: true,
		})
		this.registrations.add(registration)
		this.queueLeader()
		return result
	}

	private queueLeader(): void {
		const epoch = this.epoch
		if (!this.alive(epoch) || this.state !== 'active') return
		if (this.caps?.locks !== 'supported') {
			for (const registration of [...this.registrations])
				this.endRegistration(registration, 'unsupported')
			return
		}
		if (this.frozen) return
		// Only a registration ready to run asks for the lock; a run of an older epoch counts for neither (H13).
		const wants = [...this.registrations].some((r) => !r.ended && !r.stopping && r.run === null)
		if (!wants) {
			const hold = epoch.leaderHold
			const busy = [...this.registrations].some((r) => r.run?.epoch === epoch)
			if (hold && !busy) {
				epoch.leaderHold = null
				hold.release()
				this.changed(epoch)
			}
			return
		}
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
				epoch.leaderHold = null
				for (const registration of this.registrations) registration.run?.controller.abort('lost')
				this.changed(epoch)
			},
		)
		epoch.leaderHold = hold
	}

	private startTasks(epoch: Epoch): void {
		for (const registration of this.registrations) {
			// Never while the previous invocation is unsettled (G9, F18).
			if (registration.ended || registration.run || registration.stopping) continue
			const controller = new AbortController()
			const finished = deferred<void>()
			registration.run = { controller, settled: finished.promise, epoch }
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
		// After any abort the outcome is ignored (G15, F2): lost, frozen and suspended rerun on the next grant.
		if (!controller.signal.aborted && !registration.ended) {
			if (failure) this.runtime.reportError(failure.error)
			this.endRegistration(registration, failure ? 'error' : 'completed', failure?.error)
		}
		this.queueLeader()
	}

	private endRegistration(registration: Registration, reason: LeaderEnd, error?: unknown): void {
		if (registration.ended) return
		registration.ended = true
		this.registrations.delete(registration)
		registration.run?.controller.abort(reason === 'destroyed' ? 'destroyed' : 'stopped')
		registration.done.resolve(Object.freeze(reason === 'error' ? { reason, error } : { reason }))
	}

	private stopRegistration(registration: Registration): Promise<void> {
		if (registration.stopping) return registration.stopping
		if (registration.ended) return Promise.resolve()
		registration.stopping = (async () => {
			const run = registration.run
			run?.controller.abort('stopped')
			if (run) await run.settled
			this.endRegistration(registration, 'stopped')
			const hold = this.epoch.leaderHold
			this.queueLeader()
			if (hold && this.epoch.leaderHold !== hold) await hold.done
		})()
		return registration.stopping
	}

	// --- roles ---------------------------------------------------------------------

	claim(role: string, options?: { signal?: AbortSignal }): Promise<ClaimResult> {
		this.usable('claim')
		checkName('role', role)
		const signal = options?.signal
		if (signal?.aborted) return resolved({ status: 'aborted' as const })
		if (this.caps?.locks === 'unsupported') return resolved({ status: 'unsupported' as const })
		const epoch = this.epoch
		if (!this.alive(epoch) || this.state !== 'active' || this.frozen)
			return resolved({ status: 'not-ready' as const })
		if (epoch.handles.has(role))
			return resolved({ status: 'held' as const, owner: this.heldOwner(role) })
		return new Promise<ClaimResult>((resolve) => {
			const hold = this.hold(
				epoch,
				this.names.role(role),
				{ ifAvailable: true },
				() => {
					const state = this.makeHandle(epoch, role, hold)
					epoch.handles.set(role, state)
					// The open confirmation goes before the nudge (changed): F13.
					if (this.openToken)
						this.post(epoch, { k: 'o', e: epoch.id, r: role, token: this.openToken })
					this.changed(epoch)
					signal?.addEventListener('abort', () => void state.handle.release(), { once: true })
					resolve(Object.freeze({ status: 'claimed', handle: state.handle }))
				},
				() => {
					const state = epoch.handles.get(role)
					if (state?.hold === hold) state.end(hold.lost ? 'lost' : 'released')
				},
			)
			hold.granted.promise.then(async (granted) => {
				if (granted) return
				if (!this.alive(epoch)) return resolve(Object.freeze({ status: 'not-ready' }))
				await this.refresh()
				resolve(Object.freeze({ status: 'held', owner: this.heldOwner(role) }))
			})
		})
	}

	/** A refused claim never reports vacant: the holder may have released in between (H1). */
	private heldOwner(role: string): Exclude<Owner, { readonly kind: 'vacant' }> {
		const owner = this.roleOwner(role)
		return owner.kind === 'vacant' ? UNKNOWN : owner
	}

	private makeHandle(epoch: Epoch, role: string, hold: Hold): HandleState {
		const controller = new AbortController()
		const events = new Emitter((error) => this.runtime.reportError(error))
		let reason: EndReason | null = null
		const state: HandleState = {
			hold,
			events,
			end: (why) => {
				if (reason) return
				reason = why
				if (epoch.handles.get(role) === state) epoch.handles.delete(role)
				hold.release()
				events.clear()
				controller.abort(why)
				this.changed(epoch)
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
					if (event !== 'focus-request') throw fail('invalid-argument', `unknown event ${event}`)
					return reason ? () => {} : events.on(event, fn, options)
				},
			}),
		}
		return state
	}

	// --- open ----------------------------------------------------------------------

	open(role: string, url: string | URL, options: OpenOptions = {}): Promise<OpenResult> {
		this.usable('open')
		checkName('role', role)
		const timeoutMs = options.timeoutMs
		if (
			timeoutMs !== undefined &&
			!(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)
		)
			throw fail('invalid-argument', 'timeoutMs must be a finite number above zero')
		let target: URL
		try {
			target = new URL(String(url), this.runtime.location() || undefined)
		} catch (error) {
			throw fail('invalid-argument', 'url is not valid', error)
		}
		const features = options.features
		if (features !== undefined && /\bno(opener|referrer)\b/i.test(features))
			throw fail('invalid-argument', 'noopener and noreferrer leave no window to confirm or focus')
		if (options.signal?.aborted) return resolved({ status: 'aborted' as const, window: null })
		if (this.caps?.locks === 'unsupported') return resolved({ status: 'unsupported' as const })
		const epoch = this.known()
		if (!epoch) return resolved({ status: 'not-ready' as const })
		// Decided synchronously from the current snapshot: nothing is awaited before
		// window.open, so a user gesture is kept (G17, N7, S5 A26).
		const owner = epoch.roles.get(role) ?? VACANT
		if (owner.kind === 'owned') {
			const known = epoch.windows.get(role)
			if (known && !owner.self && owner.epochId && known.owner === owner.epochId) {
				if (live(known.window)) {
					known.window.focus()
					return resolved({ status: 'focused' as const, owner, window: known.window })
				}
			}
			if (known) epoch.windows.delete(role)
			if (owner.epochId && !owner.self) this.post(epoch, { k: 'f', r: role, to: owner.epochId })
			return resolved({ status: 'already-open' as const, owner })
		}
		const previous = epoch.opens.get(role)
		// A live pending window is focused, not reopened: opening again would reload it (H15).
		if (previous && live(previous.window)) {
			previous.window.focus()
			return previous.promise
		}
		previous?.settle({ status: 'superseded', window: previous.window })
		const token = this.runtime.randomUUID()
		target.searchParams.set(this.openParam, token)
		const win = this.runtime.open(
			target.href,
			`${this.names.window}:${encodeURIComponent(role)}`,
			features,
		)
		if (!win) return resolved({ status: 'blocked' as const })
		epoch.windows.set(role, { window: win, owner: null })
		const result = deferred<OpenResult>()
		let settled = false
		const onAbort = () => pending.settle({ status: 'aborted', window: win })
		const pending: PendingOpen = {
			role,
			token,
			window: win,
			promise: result.promise,
			grace: null,
			settle: (outcome) => {
				if (settled) return
				settled = true
				this.runtime.clearTimeout(timeout)
				if (pending.grace) this.runtime.clearTimeout(pending.grace)
				options.signal?.removeEventListener('abort', onAbort)
				if (epoch.opens.get(role) === pending) epoch.opens.delete(role)
				result.resolve(Object.freeze(outcome))
			},
		}
		const timeout = this.timer(epoch, timeoutMs ?? OPEN_TIMEOUT_MS, () => {
			const now = this.roleOwner(role)
			pending.settle(
				now.kind === 'owned' && !now.self
					? { status: 'owned-unverified', owner: now, window: win }
					: { status: 'timeout', window: win },
			)
		})
		options.signal?.addEventListener('abort', onAbort)
		epoch.opens.set(role, pending)
		return result.promise
	}

	/** On a role change during an open: an owner without the token is unverified after a grace period. */
	private checkOpen(epoch: Epoch, role: string): void {
		const open = epoch.opens.get(role)
		const owner = epoch.roles.get(role)
		if (!open || !owner || owner.kind !== 'owned' || owner.self || open.grace) return
		open.grace = this.timer(epoch, UNVERIFIED_GRACE_MS, () => {
			const now = this.roleOwner(role)
			if (now.kind === 'owned' && !now.self)
				open.settle({ status: 'owned-unverified', owner: now, window: open.window })
		})
	}

	private confirmOpen(epoch: Epoch, open: PendingOpen, child: string): void {
		if (!this.alive(epoch)) return
		const owner = this.roleOwner(open.role)
		if (owner.kind !== 'owned' || owner.epochId !== child) return
		const known = epoch.windows.get(open.role)
		if (known?.window === open.window) known.owner = child
		open.settle({ status: 'opened', owner, window: open.window })
	}
}

// ---------------------------------------------------------------------------------
// Public factory

/** Builds an instance on a given runtime: the browser's (index.ts) or the memory one (testing.ts). */
export function createTabulaOn<M extends object = Record<string, unknown>, P = unknown>(
	runtime: Runtime,
	options: TabulaOptions,
): Tabula<M, P> {
	if (!options || typeof options !== 'object')
		throw fail('invalid-argument', 'options are required')
	const namespace = checkName('namespace', options.namespace)
	const freeze = options.freeze ?? 'keep'
	if (freeze !== 'keep' && freeze !== 'release-leader')
		throw fail('invalid-argument', 'freeze must be "keep" or "release-leader"')
	const openParam = checkName('openParam', options.openParam ?? 'tabula-open')
	const engine = new Engine(runtime, namespace, freeze, openParam)
	const change = (type: string) => (event: string, fn: Listener, opts?: ListenOptions) => {
		if (event !== 'change') throw fail('invalid-argument', `unknown event ${event}`)
		return engine.listen(type, fn, opts)
	}
	return Object.freeze({
		ready: engine.ready,
		capabilities: () => engine.caps,
		status: () => engine.state,
		epochId: () => engine.epochId(),
		on: (event: string, fn: Listener, opts?: ListenOptions) => {
			if (event !== 'status' && event !== 'restored')
				throw fail('invalid-argument', `unknown event ${event}`)
			return engine.listen(event, fn, opts)
		},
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
				checkName('message type', type)
				return engine.listen(`message:${type}`, fn, opts)
			},
		}),
		destroy: () => engine.shutdown(false),
	}) as unknown as Tabula<M, P>
}
