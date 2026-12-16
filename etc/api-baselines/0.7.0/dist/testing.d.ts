type LockMode = 'exclusive' | 'shared';
interface LockInfo {
    readonly name: string;
    readonly mode: LockMode;
    readonly clientId: string;
}
interface LockTable {
    readonly held: readonly LockInfo[];
    readonly pending: readonly LockInfo[];
}
interface LockOptions {
    mode?: LockMode;
    ifAvailable?: boolean;
    signal?: AbortSignal;
}
interface Locks {
    request(name: string, options: LockOptions, callback: (lock: {
        name: string;
    } | null) => unknown): Promise<unknown>;
    query(): Promise<LockTable>;
}
interface Port {
    onmessage: ((data: unknown) => void) | null;
    post(message: unknown): void;
    close(): void;
}
interface WindowLike {
    readonly closed: boolean;
    focus(): void;
    close(): void;
}
type LifecycleEvent = 'pagehide' | 'pageshow' | 'freeze' | 'resume' | 'visibilitychange' | 'focus';
interface Runtime {
    readonly locks: Locks | null;
    channel(name: string): Port | null;
    setTimeout(fn: () => void, ms: number): unknown;
    /** Ignores a handle that is null, as the browser's does. */
    clearTimeout(handle: unknown): void;
    listen(event: LifecycleEvent, fn: (persisted: boolean) => void): () => void;
    hidden(): boolean;
    open(url: string, target: string, features?: string): WindowLike | null;
    location(): string;
    randomUUID(): string;
    registry(): Map<string, unknown>;
    reportError(error: unknown): void;
}

type Support = 'supported' | 'unsupported';
interface Capabilities {
    readonly locks: Support;
    readonly query: Support;
    readonly channel: Support;
}
type Status = 'initializing' | 'active' | 'frozen' | 'suspended' | 'destroyed';
type Owner = {
    readonly kind: 'owned';
    readonly epochId: string | null;
    readonly self: boolean;
} | {
    readonly kind: 'vacant';
} | {
    readonly kind: 'unknown';
};
interface Member<P = unknown> {
    readonly epochId: string;
    readonly self: boolean;
    readonly visible: boolean | 'unknown';
    readonly meta: P | undefined;
    readonly isLeader: boolean;
    readonly roles: readonly string[];
}
type EndReason = 'released' | 'lost' | 'suspended' | 'destroyed';
interface ListenOptions {
    signal?: AbortSignal;
}
interface RoleHandle {
    readonly role: string;
    readonly claimId: string;
    readonly signal: AbortSignal;
    readonly reason: EndReason | null;
    release(): Promise<void>;
    on(event: 'focus-request', fn: () => void, options?: ListenOptions): () => void;
}
type ClaimResult = {
    readonly status: 'claimed';
    readonly handle: RoleHandle;
} | {
    readonly status: 'held';
    readonly owner: Exclude<Owner, {
        readonly kind: 'vacant';
    }>;
} | {
    readonly status: 'aborted' | 'unsupported' | 'not-ready';
};
type LeaderEnd = 'stopped' | 'completed' | 'error' | 'destroyed' | 'unsupported';
interface LeaderRegistration {
    stop(): Promise<void>;
    readonly done: Promise<{
        readonly reason: LeaderEnd;
        readonly error?: unknown;
    }>;
}
interface OpenOptions {
    features?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}
type OpenResult = {
    readonly status: 'opened' | 'owned-unverified' | 'focused';
    readonly owner: Extract<Owner, {
        readonly kind: 'owned';
    }>;
    readonly window: WindowLike;
} | {
    readonly status: 'already-open';
    readonly owner: Extract<Owner, {
        readonly kind: 'owned';
    }>;
} | {
    readonly status: 'timeout' | 'superseded' | 'aborted' | 'suspended' | 'destroyed';
    readonly window: WindowLike | null;
} | {
    readonly status: 'blocked' | 'unsupported' | 'not-ready';
};
type SendResult = 'sent' | 'unsupported' | 'suspended';
interface TabulaOptions {
    namespace: string;
    freeze?: 'keep' | 'release-leader';
    openParam?: string;
}
type ErrorCode = 'destroyed' | 'duplicate' | 'invalid-argument';
declare class TabulaError extends Error {
    readonly code: ErrorCode;
    constructor(code: ErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
interface Tabula<M extends object = Record<string, unknown>, P = unknown> {
    readonly ready: Promise<Capabilities>;
    capabilities(): Capabilities | null;
    status(): Status;
    epochId(): string | null;
    on(event: 'status', fn: (status: Status) => void, options?: ListenOptions): () => void;
    on(event: 'restored', fn: () => void, options?: ListenOptions): () => void;
    readonly members: {
        list(): readonly Member<P>[] | null;
        announce(meta: P & ({} | null)): void;
        on(event: 'change', fn: (members: readonly Member<P>[] | null) => void, options?: ListenOptions): () => void;
    };
    readonly leader: {
        run(task: (signal: AbortSignal, lease: {
            readonly claimId: string;
        }) => unknown, options?: {
            signal?: AbortSignal;
        }): LeaderRegistration;
        owner(): Owner;
        on(event: 'change', fn: (owner: Owner) => void, options?: ListenOptions): () => void;
    };
    readonly roles: {
        claim(role: string, options?: {
            signal?: AbortSignal;
        }): Promise<ClaimResult>;
        owner(role: string): Owner;
        open(role: string, url: string | URL, options?: OpenOptions): Promise<OpenResult>;
        on(event: 'change', fn: (change: {
            readonly role: string;
            readonly owner: Owner;
        }) => void, options?: ListenOptions): () => void;
    };
    readonly channel: {
        send<K extends keyof M & string>(type: K, ...data: undefined extends M[K] ? [data?: M[K]] : [data: M[K]]): SendResult;
        on<K extends keyof M & string>(type: K, fn: (data: M[K], meta: {
            readonly from: string;
        }) => void, options?: ListenOptions): () => void;
    };
    destroy(): Promise<void>;
}

/**
 * chrome-158 and chromium-145 differ in bfcache and query rules (S2, S4); firefox-161 never
 * caches a page that holds or awaits a lock when navigation starts (S8 A4); webkit-26
 * refuses lock names over 1024 characters (S6 A31).
 */
type EngineProfile = 'chrome-158' | 'chromium-145' | 'firefox-161' | 'webkit-26' | 'unknown';
interface WorldOptions {
    seed?: number;
    profile?: EngineProfile;
    /** 'fifo' grants waiters in request order; 'random' permutes them (default). */
    grantOrder?: 'fifo' | 'random';
    /** Delay between a lock change and the waiter's grant callback, in ms. */
    latency?: number;
    /** Delay before a crashed document's locks are released (S1: about 250 ms). */
    crashDelay?: number;
    /**
     * A query() round trip takes 1 ms plus up to this many more (seeded); the table is
     * captured at a random point inside it, so grants and releases can overtake the answer.
     */
    queryLatency?: number;
    /**
     * Channel delivery takes the latency plus up to this many ms (seeded). Order per sender
     * and receiver is kept; across senders, and against lock grants, it is not.
     */
    channelJitter?: number;
    /**
     * WebKit: a held lock's request settles this many ms before the table drops it, so a
     * query() in between still lists the lock and waiters still wait (default 0).
     */
    releaseLag?: number;
}
interface DocumentOptions {
    url?: string;
    hidden?: boolean;
    locks?: boolean;
    query?: boolean;
    channel?: boolean;
    opener?: MemoryDocument;
    /** The client id; a reload keeps it (S1 A2). Defaults to a fresh one. */
    clientId?: string;
    /** False models an insecure origin: no navigator.locks and no crypto.randomUUID. */
    secure?: boolean;
    /** True: as an opened window, severed from its opener by COOP; its proxy throws (S5 A22). */
    coop?: boolean;
}
/** Faults a test can switch on in one document's platform. */
interface DocumentFaults {
    /** query() rejects with this error while set. */
    query: Error | null;
    /** request() rejects with the returned error for a name (it never reaches the table). */
    request: ((name: string) => Error | null) | null;
}
type DocState = 'active' | 'frozen' | 'cached' | 'dead';
interface Task {
    at: number;
    seq: number;
    doc: MemoryDocument | null;
    fn: () => void;
    /** Runs even while its document is frozen (Chrome delivers channel messages). */
    whileFrozen?: boolean;
    cancelled?: boolean;
    /** Created by runtime.setTimeout: hidden-tab throttling applies to it. */
    timer?: boolean;
    /** A channel delivery to this port (a pending one evicts a page entering the bfcache). */
    port?: MemoryPort;
}
declare class World {
    now: number;
    readonly profile: EngineProfile;
    readonly errors: unknown[];
    readonly documents: Set<MemoryDocument>;
    focused: MemoryDocument | null;
    /** Called when a document opens a window; returns the new document. */
    onOpen: ((url: string, opener: MemoryDocument) => MemoryDocument | null) | null;
    popupsAllowed: boolean;
    readonly options: Required<Omit<WorldOptions, 'profile'>>;
    private random;
    private uuidRandom;
    private tasks;
    private seq;
    private nextId;
    private requests;
    readonly ports: Map<string, Set<MemoryPort>>;
    constructor(options?: WorldOptions);
    /** A seeded version 4 uuid (what getRandomValues gives where randomUUID is missing). */
    uuid(): string;
    document(options?: DocumentOptions): MemoryDocument;
    /** Schedules fn at now + delay in doc's task queue (null: the browser's own). */
    schedule(doc: MemoryDocument | null, delay: number, fn: () => void, whileFrozen?: boolean): Task;
    /** The pending timer tasks of doc (hidden-tab throttling moves them). */
    timersOf(doc: MemoryDocument): Task[];
    /** Whether a channel message is still waiting for an open port of doc. */
    hasPendingDelivery(doc: MemoryDocument): boolean;
    private runnable;
    private next;
    /** Runs every task due within ms of virtual time, draining microtasks between tasks. */
    advance(ms?: number): Promise<void>;
    /** Advances until no task is due within ms, in steps (default: settle). */
    settle(ms?: number): Promise<void>;
    request(doc: MemoryDocument, name: string, options: LockOptions, callback: (lock: {
        name: string;
    } | null) => unknown): Promise<unknown>;
    /**
     * Test hook: a `steal: true` request. Every holder of name is dropped (its request
     * rejects with AbortError, as in the browser) and the stealer is granted first.
     */
    steal(doc: MemoryDocument, name: string, callback: (lock: {
        name: string;
    } | null) => unknown): Promise<unknown>;
    /** ifAvailable: grantable only if nothing waits for the name and the held set allows it. */
    private grantable;
    /** Grants what the table allows for name. Among waiters the order is permuted. */
    private process;
    private grant;
    private runCallback;
    private finish;
    private drop;
    /** Drops every lock and request of a document, as the browser does at its death. */
    releaseAll(doc: MemoryDocument): void;
    /** Test inspection: every request in the table, held or pending, with its document. */
    lockTable(): Array<{
        name: string;
        mode: LockMode;
        held: boolean;
        doc: MemoryDocument;
    }>;
    holds(doc: MemoryDocument): boolean;
    /** Requests of doc still waiting in the table. */
    waits(doc: MemoryDocument): boolean;
    query(doc: MemoryDocument): Promise<LockTable>;
    post(from: MemoryPort, message: unknown): void;
    coin(): boolean;
    crashDelay(): number;
}
declare class MemoryPort implements Port {
    readonly world: World;
    readonly doc: MemoryDocument;
    readonly name: string;
    onmessage: ((data: unknown) => void) | null;
    closed: boolean;
    /** Latest delivery time per sending port: keeps a sender's messages in order. */
    readonly lastFrom: Map<MemoryPort, number>;
    constructor(world: World, doc: MemoryDocument, name: string);
    post(message: unknown): void;
    close(): void;
}
declare class MemoryDocument {
    readonly world: World;
    readonly options: DocumentOptions;
    readonly clientId: string;
    state: DocState;
    hidden: boolean;
    readonly url: string;
    readonly log: string[];
    private hiddenSince;
    activation: boolean;
    readonly faults: DocumentFaults;
    private listeners;
    private readonly registryMap;
    windows: Map<string, {
        win: MemoryWindow;
    }>;
    readonly runtime: Runtime;
    constructor(world: World, options: DocumentOptions, clientId: string);
    /** Hidden-tab throttling: 1 s alignment, 60 s after 5 minutes hidden (S3). */
    private timerDelay;
    /** The time a timer due at `at` fires: unchanged while visible, else on the throttle grid. */
    private alignedAt;
    /** Test hook: delivers a lifecycle event to this document's listeners. */
    fire(event: LifecycleEvent, persisted?: boolean): void;
    private dispatch;
    /** Runs fn synchronously with transient user activation, like a click handler. */
    gesture<T>(fn: () => T): T;
    private openWindow;
    setHidden(hidden: boolean): void;
    freeze(): void;
    resume(): void;
    /** Navigates away into the bfcache: pagehide(persisted), then cached or evicted. */
    enterCache(): Promise<void>;
    /**
     * Reloads: pagehide (not persisted), the document dies, and a new one takes its place
     * with the same client id on Chrome (S1 A2), a new one on firefox-161 and webkit-26, and
     * the same named windows. Returns the new document.
     */
    reload(): Promise<MemoryDocument>;
    /** Returns from the bfcache: pageshow(persisted). False if it was evicted. */
    restore(): boolean;
    evict(): void;
    /** Closes the tab: pagehide (not persisted), then the document dies. */
    close(): Promise<void>;
    /** Crash or discard: no event runs; locks are released after the crash delay. */
    crash(): void;
    private closePorts;
}
declare class MemoryWindow implements WindowLike {
    readonly world: World;
    opener: MemoryDocument;
    doc: MemoryDocument | null;
    focusCount: number;
    private shut;
    private loading;
    constructor(world: World, opener: MemoryDocument, url: string);
    /** Whether the window is gone, as the simulation knows it (never throws). */
    get gone(): boolean;
    /** Whether COOP cut the window off from its opener. */
    get severed(): boolean;
    get closed(): boolean;
    /** The old document closes; the new one loads as a browser task, not inside the call. */
    navigate(url: string): void;
    /** Closes the window (a test hook, or window.close()). */
    close(): void;
    focus(): void;
}

/**
 * Creates a Tabula instance inside a simulated document of a memory World. It runs the
 * same core as the browser build; only the runtime (locks, channel, clock, lifecycle)
 * is simulated.
 */
declare function createTabula<M extends object = Record<string, unknown>, P = unknown>(options: TabulaOptions, document: MemoryDocument): Tabula<M, P>;

export { type DocumentFaults, type DocumentOptions, type EngineProfile, MemoryDocument, MemoryWindow, TabulaError, World, type WorldOptions, createTabula };
