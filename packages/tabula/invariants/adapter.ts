// The adapter interface behind the invariant tests. Each property P is written once, in
// user-observable terms, against this interface. adapter-v1.ts drives Tabula 1.0 through its
// own API (memory world); adapter-legacy.ts drives the unpatched 0.5.0 through its own API
// (fake timers, mock locks, mock BroadcastChannel). A property returns null when it holds and
// a description of the observed values when it is violated.

export type Violation = string | null

export type ClaimOutcome =
	| { status: 'claimed'; release(): void }
	| { status: 'held'; ownerId: string | null }
	| { status: 'other'; raw: string }

export type OpenOutcome =
	| { kind: 'opened'; raw: string }
	| { kind: 'timeout'; raw: string }
	| { kind: 'other'; raw: string }
	| { kind: 'pending'; raw: string }

export interface TabOptions {
	/** Mount in a document that is already hidden. */
	hidden?: boolean
	/** Do not wait for the instance to become ready. */
	awaitReady?: boolean
	namespace?: string
	/** 1.0 only; 0.5 has no such option. */
	freeze?: 'keep' | 'release-leader'
	/** App listeners that throw on core events (join, leader change). */
	throwingListeners?: boolean
}

export interface Peer {
	readonly namespace: string
	/** The id other tabs know this tab by (0.5 tab id, 1.0 epoch id). */
	id(): string
	/** Ids of the members listed, self included; null when unknown. */
	members(): string[] | null
	hide(): void
	isHidden(): boolean
	/** Takes part in leader election (0.5: always; 1.0: registers a leader task). */
	joinLeaderElection(): void
	isLeader(): boolean
	/** The leader as this tab sees it, by id. */
	leaderId(): string | null
	claim(role: string): Promise<ClaimOutcome>
	/** claim without waiting for the answer (a claim that waits for its lock). */
	claimNoWait(role: string): Promise<unknown>
	ownerOf(role: string): string | null
	destroy(): Promise<void>
	/** The document dies: no events, locks released by the browser. */
	crash(): void
	freeze(): void
	isFrozen(): boolean
	/** The instance is usable (not failed or destroyed). */
	healthy(): boolean
	/** App-level broadcast of key -> value to every peer. */
	sendApp(key: string, value: number): void
	/** Records, in arrival order, the keys of app updates this tab receives. */
	recordApp(keys: string[]): string[]
	/** Runs fn once while earlier calls queued before ready are being executed. */
	whenFlushing(key: string, fn: () => void): void
	/** Calls that the instance rejects as invalid (never throws out of this method). */
	sendInvalid(): void
	/** Reload: the document goes away and a new one loads in the same tab. */
	reload(): Promise<Peer>
}

export interface OpenTracker {
	outcome(): OpenOutcome
}

export interface Adapter {
	readonly version: '1.0' | '0.5.0'
	tab(options?: TabOptions): Promise<Peer>
	advance(ms: number): Promise<void>
	/** Milliseconds on the clock the library runs on. */
	now(): number
	/** A forward jump of the wall clock with no timers firing in between. */
	jumpClock(ms: number): void
	/** Number of keys currently held by the page-level storage the library could use. */
	storageKeyCount(): number
	clearStorage(): void
	/** Names of exclusive locks currently held that belong to Tabula. */
	heldLocks(): string[]
	/** window.open opens a popup tab that claims `role` as soon as it is ready. */
	popupsClaim(role: string): void
	open(peer: Peer, role: string): OpenTracker
	/** window.open called, and when: synchronously inside open(), or after N microtasks. */
	openCallTiming(
		peer: Peer,
		role: string,
	): Promise<{ syncCall: boolean; afterMicrotasks: number | null }>
	/** Listeners on names that are internal to the protocol; returns what they were given. */
	internalNameDeliveries(peer: Peer): () => string[]
	/** Mutates values returned by reads; reports what a later read returns. */
	mutateReads(peer: Peer, what: 'values' | 'members'): Promise<{ before: string; after: string }>
	/** Two instances for one namespace in one document. */
	duplicateInstance(
		peer: Peer,
	): Promise<{ threw: string | null; sameId: boolean | null; detail: string }>
	/** Two namespaces in one document: the id each reports for this tab. */
	idsAcrossNamespaces(): Promise<[string, string]>
	/** send() on an instance that was destroyed. */
	sendAfterDestroy(): Promise<{ threw: string | null; detail: string }>
	/** Destroy a tab holding a role while the platform faults on the way out. */
	destroyUnderFault(role: string): Promise<{ faultsInjected: number }>
	/** Vacancy handling while another tab claims the role the dead owner held. */
	claimWhileVacancyChecked(
		role: string,
	): Promise<{ result: ClaimOutcome; probeObserved: boolean | null }>
	/** Two peers receive the same 1025 app updates in different orders. */
	keyAdmission(): Promise<{ stateSurface: boolean; setsAgree: boolean | null; detail: string }>
	dispose(): Promise<void>
}
