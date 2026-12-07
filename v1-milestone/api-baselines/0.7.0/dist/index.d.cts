interface WindowLike {
    readonly closed: boolean;
    focus(): void;
    close(): void;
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
type LeaderAbortReason = 'stopped' | 'lost' | 'frozen' | 'suspended' | 'destroyed' | 'completed' | 'error';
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

/** Creates the Tabula instance for one namespace in this document (docs/CONTRACT-v2.md). */
declare function createTabula<M extends object = Record<string, unknown>, P = unknown>(options: TabulaOptions): Tabula<M, P>;

export { type Capabilities, type ClaimResult, type EndReason, type ErrorCode, type LeaderAbortReason, type LeaderEnd, type LeaderRegistration, type ListenOptions, type Member, type OpenOptions, type OpenResult, type Owner, type RoleHandle, type SendResult, type Status, type Support, type Tabula, TabulaError, type TabulaOptions, type WindowLike, createTabula };
