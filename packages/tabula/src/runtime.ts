// The only seam between the core and the platform: the browser runtime wraps the globals, memory.ts simulates them.

export type LockMode = 'exclusive' | 'shared'
export interface LockInfo {
	readonly name: string
	readonly mode: LockMode
	readonly clientId: string
}
export interface LockTable {
	readonly held: readonly LockInfo[]
	readonly pending: readonly LockInfo[]
}
export interface LockOptions {
	mode?: LockMode
	ifAvailable?: boolean
	signal?: AbortSignal
}
export interface Locks {
	request(
		name: string,
		options: LockOptions,
		callback: (lock: { name: string } | null) => unknown,
	): Promise<unknown>
	query(): Promise<LockTable>
}
export interface Port {
	onmessage: ((data: unknown) => void) | null
	post(message: unknown): void
	close(): void
}
export interface WindowLike {
	readonly closed: boolean
	focus(): void
}
export type LifecycleEvent =
	| 'pagehide'
	| 'pageshow'
	| 'freeze'
	| 'resume'
	| 'visibilitychange'
	| 'focus'

export interface Runtime {
	readonly locks: Locks | null
	channel(name: string): Port | null
	now(): number
	setTimeout(fn: () => void, ms: number): unknown
	clearTimeout(handle: unknown): void
	listen(event: LifecycleEvent, fn: (persisted: boolean) => void): () => void
	hidden(): boolean
	open(url: string, target: string, features?: string): WindowLike | null
	location(): string
	randomUUID(): string
	registry(): Map<string, unknown>
	reportError(error: unknown): void
}

const g = globalThis as any

export function browserRuntime(): Runtime {
	const win = typeof window === 'undefined' ? null : (window as any)
	const doc = typeof document === 'undefined' ? null : (document as any)
	const nativeLocks = g.navigator?.locks
	const locks: Locks | null = nativeLocks
		? {
				request: (name, options, callback) => nativeLocks.request(name, options, callback),
				query: async () => {
					const table = await nativeLocks.query()
					return { held: table.held ?? [], pending: table.pending ?? [] }
				},
			}
		: null
	return {
		locks,
		channel(name) {
			if (typeof g.BroadcastChannel !== 'function') return null
			try {
				const native = new g.BroadcastChannel(name)
				const port: Port = {
					onmessage: null,
					post: (message) => native.postMessage(message),
					close: () => native.close(),
				}
				native.onmessage = (event: MessageEvent) => port.onmessage?.(event.data)
				return port
			} catch {
				return null
			}
		},
		now: () => g.performance?.now() ?? Date.now(),
		setTimeout: (fn, ms) => g.setTimeout(fn, ms),
		clearTimeout: (handle) => g.clearTimeout(handle),
		listen(event, fn) {
			const target =
				event === 'freeze' || event === 'resume' || event === 'visibilitychange' ? doc : win
			if (!target) return () => {}
			const handler = (e: any) => fn(e?.persisted === true)
			target.addEventListener(event, handler)
			return () => target.removeEventListener(event, handler)
		},
		hidden: () => doc?.visibilityState === 'hidden',
		open: (url, target, features) => win?.open(url, target, features) ?? null,
		location: () => win?.location?.href ?? '',
		randomUUID: () => g.crypto.randomUUID(),
		registry() {
			const key = Symbol.for('tabula-js:v2:registry')
			if (!g[key]) g[key] = new Map()
			return g[key]
		},
		reportError(error) {
			if (typeof g.reportError === 'function') g.reportError(error)
			else g.console?.error(error)
		},
	}
}
