# Tabula 0.7 contract (v2)

Status: API frozen for 0.7.0; owner and consumer sign-off pending. Replaces [CONTRACT.md](./CONTRACT.md) (0.5.x) for 0.7.
Design and evidence: [MASTERPLAN.md](../research/redesign-2026-12/MASTERPLAN.md),
[ASSUMPTIONS.md](../research/redesign-2026-12/ASSUMPTIONS.md).

Every guarantee below has an id, the lane whose tests prove it, and its limits.
Lanes: **L1** simulation (memory runtime), **L2** conformance (memory runtime and
Playwright Chromium, Firefox, WebKit headless), **L3** real Chrome headless over raw
CDP, **L4** real Safari (`safaridriver`), **L5** an optional scripted run in headless Chrome and Firefox
(`node lane5/run.mjs`); the manual release checklist was dropped as a release gate
(owner decision, 2026-12-16), so what only it reached is browser-defined and not tested. A
guarantee that rests on an engine the automated lanes cannot reach says so and names
the risk.

## 1. Scope and terms

- **Coordination domain.** The origin's storage bucket in one browser profile (Web
  Locks section 2.2). Separate profiles, private windows and partitioned third-party
  iframes are separate domains. Tabula does not bridge them.
- **Document.** A browsing context's active document. An iframe is its own document.
- **Epoch.** One lifetime of a Tabula instance inside one document: from creation, or
  from a bfcache restore, to `pagehide`, `destroy()` or document death. Each epoch has
  a fresh random `epochId` that is never stored.
- **Namespace.** An app-chosen string that scopes every lock and message name.
- **Authority.** Exclusion (leader, roles) comes only from the browser's lock table.
  Messages are hints and are trusted only after a lock-table snapshot confirms them.
- **Browser floor.** Chrome/Edge 98, Firefox 96, Safari 15.4. Below the floor, or
  where a capability is missing, Tabula reports `unsupported`; it never fakes
  exclusion.

## 2. API

```ts
function createTabula<M extends object = Record<string, unknown>, P = unknown>(
  options: {
    namespace: string
    freeze?: 'keep' | 'release-leader'      // default 'keep'
    openParam?: string                      // default 'tabula-open'
  },
): Tabula<M, P>

interface Tabula<M, P> {
  readonly ready: Promise<Capabilities>     // settles once, when the instance first becomes active
  capabilities(): Capabilities | null       // null until probed
  status(): Status
  epochId(): string | null
  on(event: 'status', fn: (status: Status) => void, options?: ListenOptions): () => void
  on(event: 'restored', fn: () => void, options?: ListenOptions): () => void
  members: {
    list(): readonly Member<P>[] | null         // null: unknown
    announce(meta: P & ({} | null)): void       // structured-cloneable hint; never undefined
    on(event: 'change', fn: (members: readonly Member<P>[] | null) => void, options?: ListenOptions): () => void
  }
  leader: {
    run(task: (signal: AbortSignal, lease: { claimId: string }) => unknown,
        options?: { signal?: AbortSignal }): LeaderRegistration
    owner(): Owner
    on(event: 'change', fn: (owner: Owner) => void, options?: ListenOptions): () => void
  }
  roles: {
    claim(role: string, options?: { signal?: AbortSignal }): Promise<ClaimResult>
    owner(role: string): Owner
    open(role: string, url: string | URL, options?: OpenOptions): Promise<OpenResult>
    on(event: 'change', fn: (change: { role: string; owner: Owner }) => void, options?: ListenOptions): () => void
  }
  channel: {
    send<K extends keyof M & string>(type: K,   // data may be left out where M[K] allows undefined
      ...data: undefined extends M[K] ? [data?: M[K]] : [data: M[K]]): 'sent' | 'unsupported' | 'suspended'
    on<K extends keyof M & string>(type: K, fn: (data: M[K], meta: { from: string }) => void, options?: ListenOptions): () => void
    // meta.from: the sender's epochId
  }
  destroy(): Promise<void>
}

type Capabilities = { locks: Support; query: Support; channel: Support }
type Support = 'supported' | 'unsupported'
type Status = 'initializing' | 'active' | 'frozen' | 'suspended' | 'destroyed'
type ListenOptions = { signal?: AbortSignal }
type Owner =
  | { kind: 'owned'; epochId: string | null; self: boolean }
  | { kind: 'vacant' }
  | { kind: 'unknown' }
type Member<P> = { epochId: string; self: boolean; visible: boolean | 'unknown';
                   meta: P | undefined; isLeader: boolean; roles: readonly string[] }
type EndReason = 'released' | 'lost' | 'suspended' | 'destroyed'
type ClaimResult =
  | { status: 'claimed'; handle: RoleHandle }
  | { status: 'held'; owner: Exclude<Owner, { kind: 'vacant' }> }
  | { status: 'aborted' | 'unsupported' | 'not-ready' }
interface RoleHandle {
  readonly role: string
  readonly claimId: string
  readonly signal: AbortSignal                // aborts once; reason is the EndReason
  readonly reason: EndReason | null
  release(): Promise<void>                    // settles when the lock is released
  on(event: 'focus-request', fn: () => void, options?: ListenOptions): () => void
}
type LeaderAbortReason = 'stopped' | 'lost' | 'frozen' | 'suspended' | 'destroyed' | 'completed' | 'error'
interface LeaderRegistration {
  stop(): Promise<void>                       // settles when the task settled (or the registration
                                              // ended by destroy) and the lock is released
  readonly done: Promise<{ reason: 'stopped' | 'completed' | 'error' | 'destroyed' | 'unsupported'; error?: unknown }>
}
type OpenOptions = { features?: string; timeoutMs?: number; signal?: AbortSignal }
interface WindowLike { readonly closed: boolean; focus(): void; close(): void }  // the WindowProxy in a browser
type OpenResult =
  | { status: 'opened' | 'owned-unverified' | 'focused'; owner: Extract<Owner, { kind: 'owned' }>; window: WindowLike }
  | { status: 'already-open'; owner: Extract<Owner, { kind: 'owned' }> }
  | { status: 'timeout' | 'superseded' | 'aborted' | 'suspended' | 'destroyed'; window: WindowLike | null }
  | { status: 'blocked' | 'unsupported' | 'not-ready' }

class TabulaError extends Error {
  readonly code: 'destroyed' | 'duplicate' | 'invalid-argument'
}
```

Open and closed unions. Open (a minor version may add a member; switch with a
default branch): every `status` of a result, `send`'s result, `TabulaError.code`,
`EndReason`, `LeaderAbortReason`, and `done.reason`. Closed (changed only in a major
version): `Owner.kind`, `status()`, `Support`, and `visible`.

Calls and their failure modes:

- Every method except `status()`, `epochId()`, `capabilities()`, the owner and list
  reads, and `destroy()` throws `TabulaError('destroyed')` after `destroy()`; that
  check comes first, before any argument check, in every `on` and every call.
- `namespace`, `role` and message `type` must be non-empty, well-formed strings
  (no lone surrogates) of at most 256 characters once `encodeURIComponent` encoded;
  otherwise `TabulaError('invalid-argument')` is thrown at call time (WebKit refuses
  lock names over 1024 characters, S6 A31). Data passed to `send` and `announce` must
  be structured-cloneable; otherwise `TabulaError('invalid-argument')`. `announce`
  also refuses `undefined`, which means "not heard". `openParam` follows the same
  name rules. An `options` argument that is not an object, a `signal` that is not an
  `AbortSignal` and a listener that is not a function throw
  `TabulaError('invalid-argument')` at call time, before anything is requested.
- `open` resolves `url` against the document URL and throws
  `TabulaError('invalid-argument')` for an invalid URL, for a `url` that is neither a
  string nor a `URL`, for a URL that is not `http:` or `https:` on the document's own
  origin (a popup elsewhere cannot join the namespace, and the open token must not
  leave the origin), for `features` that is not a string, and for
  `features` containing `noopener` or `noreferrer` (the opener then gets no
  `WindowProxy`, so focus and confirmation cannot work), and for a `timeoutMs` that
  is not a finite number above 0. `timeoutMs` defaults to 10,000 ms; the
  `owned-unverified` grace period is 1,000 ms. When this epoch owns the role itself,
  `open` returns `already-open` and sends nothing. A second `open` of a role while
  one is pending and its window is live does not open or reload anything: it focuses
  that window and joins the pending open, settling with its result; the first call's
  URL and `timeoutMs` stay in force, and each call's own `signal` ends only its own
  wait (the open is given up when every joined call has aborted). When the pending
  window is gone, a new `open` replaces it and the earlier call settles `superseded`.
  A confirmation that arrives after the caller stopped waiting still binds the window
  to its owner, so a later `open` gets `focused`. `window` in a result is the
  window this call opened, not a claim that its document owns the role; only
  `focused` and `opened` imply that. A reloaded opener has lost its `WindowProxy`
  and gets `already-open` (with a `focus-request` to the owner): recovering the window
  by name (`window.open('', name)`, S6 A36) would open a blank popup when it is
  closed, so it is not used. A `window.open` that
  throws is `blocked` and reported; a `focus()` that throws, or a `closed` that
  throws, marks the window gone.
- The channel opens synchronously in `createTabula` (and in the `pageshow` listener
  on restore), before any lock is requested, so `send` works from the first line:
  `sent`, or `unsupported` without `BroadcastChannel`, or `suspended` while
  suspended. A peer that has not yet opened its channel does not receive it.
- `status()` is `frozen` from a `freeze` event to the next `resume` of an active
  instance (a freeze while `initializing` leaves `initializing`). After `resume`
  the status is `active` again at once, while reads stay unknown until the first
  snapshot taken after the resume (G6).
- Before the first snapshot (`initializing`), while `suspended`, and while frozen,
  `claim` and `open` return `not-ready`, before any `unsupported` or `aborted`
  answer (only an already aborted `signal` on `claim` or `open` answers `aborted`
  first in an active instance); owner reads return `{ kind: 'unknown' }` and
  `members.list()` returns `null`, also after `destroy()`. `announce` and
  `leader.run` may be called in any state before `destroy()`: `announce` records the
  value (kept across epochs, sent with presence once a channel is open, shown in
  `members.list()` once it is not `null`), and a registration waits for the instance
  to become active.
- A failed locks probe does not hold the instance back: it still becomes `active` and
  `ready` resolves, with `locks` (and `query`) `unsupported`. `locks: 'supported'`
  with `query: 'unsupported'` is possible: exclusion works (`claim` and `leader.run`
  work), observation is unknown, and `open` returns `unsupported` because it could
  not confirm anything. The same holds when the first snapshot's `query()` throws
  (`query` becomes `unsupported`, nothing empty is published), and when the
  membership lock cannot be requested (`locks` becomes `unsupported`). No lock is
  requested and no read is published before a snapshot exists; a document frozen
  while starting waits for `resume`. `createTabula` never throws for a missing
  capability, including a missing `crypto.randomUUID` or an unreadable
  `navigator.locks`.
- `pagehide` with `persisted` false destroys the instance, as `destroy()` does.
- `ready` settles once, with the capabilities, when the instance first becomes
  `active` (if the first epoch was suspended before that, the epoch after the
  restore settles it); it rejects with `TabulaError('destroyed')` if `destroy()` comes first. A
  bfcache restore does not re-settle it: watch `status` or `restored` instead. On
  restore the status moves `suspended` -> `initializing` -> `active`, and `restored`
  is emitted after `active`.
- `leader.run` task signals abort with a `LeaderAbortReason`, however the invocation
  ends: a task that returns or throws gets `completed` or `error` on its signal, so
  cleanup bound to the signal always runs (a synchronous setup that returns at once
  therefore ends its registration, and its signal aborts, at once). After `lost`, `frozen`
  or `suspended` the registration stays active: whatever the task then returns or
  throws is ignored (not reported, not an end), and the task runs again on the next
  grant. A registration whose previous invocation is still unsettled does not queue
  for the lock at all, so it never holds the leader idle. After `stopped` (also from
  aborting `options.signal`) or `destroyed` the registration ends; `done` settles at
  once on `destroy()`, without waiting for a task that ignores its signal. Each
  invocation gets a fresh `claimId` for server fencing (G12).
- The open token is read from `openParam` in the document URL once, when
  `createTabula` runs, so a router that rewrites the URL later does not lose it. The
  confirmation names the role it was claimed for, so claiming another role first is
  harmless. Tabula does not strip the parameter from the URL (that is the router's
  business); a reload reuses a token whose open has already settled, which the opener
  ignores.
- Running 0.5 and 0.7 in the same document is not supported: both use the document's
  `clientId`, so 0.7 would read a 0.5 owner in its own document as itself, and the
  registry (G14) does not see a 0.5 instance.

`@thinkly/tabula-js/testing` exports the same core running on an in-memory runtime
(simulated documents, lock table, channel, clock and lifecycle), so app tests exercise
the real protocol.

### Lock, channel and registry names

| Name | Mode | Holder |
|---|---|---|
| `tabula-js:v1:<ns>:leader` | exclusive, queued | the leader; queued only while a `leader.run` registration is active |
| `tabula-js:v1:<ns>:view:<role>` | exclusive, `ifAvailable` | the role owner |
| `tabula-js:v2:<ns>:t:<epochId>` | exclusive | every epoch, for its whole life (membership) |
| the same `t:` name, from peers | shared, queued | watchers (death detection) |
| channel `tabula-js:v2:<ns>` | | nudges, presence, open and focus messages, app messages |
| `globalThis[Symbol.for('tabula-js:v2:registry')]` | | live instances per namespace in this realm |

`<ns>`, `<role>` and `<epochId>` are `encodeURIComponent` encoded. The leader and role
names are exactly the 0.5 names, so 0.5 and 0.7 tabs exclude each other. The window
name used by `open` is derived from the namespace and role and is not configurable.

Wire compatibility: channel messages carry no version field. A receiver ignores a message
kind it does not know and any extra keys on a kind it knows, so a later 1.x may add kinds
and keys and still share the channel with 0.7 tabs. A change that 0.7 would misread
moves to a new channel name (`tabula-js:v3:<ns>`), and a change to the meaning of a lock
name moves to a new lock name. The registry is a `Map` from namespace to
`{ teardown: Promise<void> | null }` (`null` while the instance is live); later 1.x
bundles in the same realm keep that shape, so they chain on each other (G14).

## 3. Guarantees

### Exclusion

- **G1. One leader, one owner per role.** Within one coordination domain and one
  namespace, at most one document holds the leader lock, and at most one holds each
  role lock, at any time, including mixed 0.5.x and 0.7 deployments. This is the
  browser's Web Locks guarantee; Tabula adds no second path to authority.
  - Lane: L1 (seeded schedules), L2 (three engines; mixed 0.5.0 and 0.7).
  - Limits: the lock is exclusive; the work it guards is not. Loss is reported
    asynchronously (G12), so an old task or role owner can overlap its successor
    after `destroy()`, `pagehide`, a steal by another tab, or a `release-leader`
    freeze, until it observes its aborted signal. No fairness or grant order (see
    non-guarantees).
- **G2. Never faked.** Where Web Locks are missing, or `request()` throws in the
  probe (for example a sandboxed opaque-origin iframe, S5 A24),
  `capabilities().locks` is `unsupported`, `claim` returns `unsupported`,
  `leader.run` ends with `unsupported`, `open` returns `unsupported`, owner reads
  return unknown and `members.list()` returns `null`. A `query()` that throws in the
  probe makes only `query` `unsupported`: locks supported with `query()` unsupported
  is a state of its own, where exclusion works, reads are unknown and `open` returns
  `unsupported`. Such an instance still holds its membership lock, so its peers name
  it as an owner. `createTabula` never throws
  for a missing capability.
  - Lane: L1, L2 (capability removed in the page).

### Observation

- **G3. No heartbeats.** Membership, leader and role owners are read from the lock
  table (`query()`, joined by `clientId` within one snapshot). A live document stays
  a member while it holds its membership lock, which nothing times out: no timer,
  heartbeat or visibility state removes it.
  - Lane: L1 (throttled profile), L3 (a tab hidden 8 minutes or more stays listed;
    a really frozen tab stays listed).
  - Limits: headed browsers, natural memory-pressure discard and OS sleep are
    browser-defined and not tested. Firefox fires no `freeze` and throttles hidden
    timers to about one tick per second (S8); membership needs no timer, so it
    holds there by the lock model. Safari hidden-tab behaviour is measured
    by L4 only (8 minutes hidden). A discarded tab leaves the list (its document is gone) while it still
    shows in the tab strip; reloading it makes a new member. A prerendered document
    (speculation rules) runs Tabula before activation and is a member then; this is
    not measured.
- **G4. Departure is discovered, not timed out.** When a document closes, crashes or
  is discarded, the browser releases its locks; every peer's shared watcher on its
  membership lock is granted, and the peer refreshes. No timer decides departure.
  Every member is watched, so N tabs keep N(N-1) shared requests pending; scale was
  measured up to 20 tabs and 380 pending watchers (S4 A28), and nothing above that is
  measured.
  - Lane: L1, L2 (close, three engines), L3 (discard, crash; Chrome only).
  - Limits: a frozen peer's watcher grant runs only at its resume (S7 X2); every
    other peer watches independently. Discard was forced through `chrome://discards`
    (S5 A23), not by memory pressure. Crash and discard in Firefox and Safari are
    browser-defined and not tested.
- **G5. Eventual discovery.** Each instance refreshes on a channel nudge, a watcher
  grant, `visibilitychange`, `pageshow`, `resume`, `focus`, and a backstop interval
  (15 s while visible, about once a minute when hidden, by browser throttling). A
  frozen instance does not refresh; it does at `resume`. After the lock table
  stops changing, every running instance reports it on its next refresh. Tabula
  promises the current state eventually, not observation of every short-lived
  participant.
  - Lane: L1 (lost nudges, every lifecycle trigger, seeded schedules), L2 (nudges
    and watcher grants on three engines; Playwright does not produce real hidden,
    freeze or bfcache transitions).
  - Limits: without `BroadcastChannel` there are no nudges: joins and owner changes
    are seen at the next lifecycle event or backstop (up to about a minute hidden).
    WebKit can settle a release before `query()` stops listing the lock (3 of 300
    Playwright WebKit runs), so a peer that reads at the release nudge can still see
    the old owner. The releaser therefore reads again while its own snapshot lists a
    lock it released, and nudges again once none does.
- **G6. Unknown is a value.** Before the first snapshot, while `suspended`, while
  frozen, after `resume` until the first snapshot taken after it, after `destroy()`,
  and when locks or `query()` are unsupported, reads return `{ kind: 'unknown' }`
  (owners) or `null` (members), never "vacant" or "empty". A snapshot whose query
  started before a freeze is not applied after it. Whenever reads are known, this
  epoch's own grants and releases show in them at once, before any refresh, laid
  over the snapshot. A lock of this epoch's lost to another tab (a steal) is never
  read as vacant: its owner reads `{ kind: 'unknown' }`, and is emitted as such,
  until a snapshot taken after the loss names the new owner. The whole of the reads
  becoming unknown emits no change event (`status` tells: `frozen`, `suspended`,
  `destroyed`). The first snapshot, and the first one after a
  restore, is reported as a change from unknown: the `leader` listener hears its
  owner, `role` listeners hear every role it shows owned and, after a restore, every
  role last heard as owned that is now vacant (a role vacant all along is not
  announced), and `members` is emitted once, when the list first becomes non-`null`.
  - Lane: L1. Reads are platform-independent core logic; L2 and L3 scenarios read
    owners and members throughout.
  - Limits: a crash or discard releases a document's locks in the browser, not in
    the page's order, so a snapshot taken meanwhile can show its role owned with
    `epochId: null` until the next refresh (see G13).
- **G7. Snapshots are ordered.** A snapshot from an older epoch or an older sequence
  is dropped, so the lock-derived fields (membership, `self`, `isLeader`, `roles`,
  owners) never move back to an older state.
  - Lane: L1.
  - Limits: `visible` and `meta` are hints (G8) and follow message order.
- **G8. Hints are hints.** `visible` and `meta` in a member come from messages; they
  are `'unknown'` / `undefined` until heard and may lag. An instance re-sends its
  presence (visibility and last announced `meta`) when it starts an epoch, when its
  visibility changes, when it calls `announce`, and when a snapshot shows a new
  member, so a late joiner hears every live peer's meta. The channel opens before
  the membership lock is requested, and presence from an epoch that no snapshot has
  shown yet is kept (at any time, not only before the first snapshot) until a
  snapshot shows it and later drops it, so a peer that sees the new member first
  cannot be missed. Its own entry
  reflects `announce` at once whenever `members.list()` is not `null`. `self`, `isLeader` and `roles` come from the lock table.
  - Lane: L1, L2.
  - Limits: a peer that is frozen when a new member appears answers at its resume
    (Chrome delivers channel messages to frozen pages, S7 X2, but Tabula defers its
    own work while frozen).

### Lifecycle

- **G9. One lifetime per epoch.** A bfcache restore starts a new epoch with a new
  `epochId` and emits `restored`. Nothing from the old epoch acts in the new one: its
  handles have ended with `suspended`, its listeners on internal events, timers and
  channel are gone, and its tasks' signals aborted with `suspended`. Roles are not
  re-claimed (the app decides); `leader.run` registrations rejoin the queue, and a
  task whose previous invocation has not settled is not started again until it does.
  - Lane: L1, L3 (real bfcache round trip).
  - Limits: Firefox never restores a Tabula page from the bfcache (S8 A4: a page
    holding any lock at navigation is not cached, and every member holds its
    membership lock), so there going back is a fresh load and a new instance;
    nothing from the old document survives to act. Safari bfcache is not reached
    by L2 or L3 (L4).
- **G10. Tabula keeps nothing into the bfcache.** On `pagehide` every held lock is
  released and every pending request aborted, and the channel is closed, so waiters
  are granted and Tabula does not block caching in Chrome (in Firefox the page is
  not eligible at all: see Limits). A `destroy()` that is still waiting for its
  releases closes its lingering channel at `pagehide`. The app's own resources (an
  open `EventSource`, an unload handler) can still prevent it.
  - Lane: L1, L3 (Chrome: waiter granted and page restored, with held locks and
    pending watchers).
  - Limits: narrowed for Firefox by S8 A4 (Firefox 161, raw BiDi, 10/10 trials):
    Firefox decides bfcache eligibility before `pagehide`, so a page that holds a
    lock or has a lock request pending when navigation starts is never cached,
    and releasing in `pagehide`, `beforeunload` or on hidden does not change that
    (0/5 each). Every Tabula member holds its membership lock, so in Firefox a
    page using Tabula is not bfcache-eligible: it unloads, `pagehide` has
    `persisted` false, the instance is destroyed and its locks are released by
    the browser at unload (S8 X1b: the peer was granted 0-2 ms after `pagehide`).
    The cost is lost back-forward speed in Firefox, not exclusion or liveness.
    Accepted risk: releasing earlier would need the page to know a navigation is
    coming, which it cannot. Safari bfcache is not reachable by L2 (Playwright's
    WebKit never caches pages); checked by L4 (owner action).
  - Limits: a lock the browser granted just before `pagehide`, whose callback has
    not run yet, cannot be released in `pagehide`: Web Locks gives no handle before
    the callback, and aborting a granted request does nothing (S1 A10). It is
    released when the callback runs, at restore, or by the browser at eviction.
- **G11. Freeze.** Default `freeze: 'keep'`: a frozen document keeps every lock, so
  exclusion is kept over availability. With `freeze: 'release-leader'` the leader
  lock is released inside the `freeze` listener, the running tasks' signals abort
  with `frozen`, a pending leader request is withdrawn too (a frozen page could
  otherwise be granted the lock and hold it unused until resume, S7 X2), and the
  registrations rejoin the queue on `resume`; a successor can be granted before the
  frozen page resumes. While frozen, Tabula starts no query and
  no lock request (releasing a held lock is not one); channel messages that the browser delivers are recorded and
  handled at `resume`, except app messages, which reach `channel.on` listeners as
  the browser delivers them. Inside such a listener `claim` and `open` return
  `not-ready`; `send` and `announce` work. `status()` is `frozen` meanwhile. At
  `resume` reads stay unknown and no leader task starts until the first snapshot
  taken after the resume, so a lock stolen or a peer gone while frozen is learned
  first; a lock grant the browser made while frozen is delivered at resume (a claim
  in flight then resolves `claimed`, or `not-ready` if the instance was suspended or
  destroyed meanwhile).
  - Lane: L1, L3 (real freeze in Chrome).
  - Limits: Firefox fires no `freeze` event (S8), so `release-leader` is a no-op
    there; Safari's behaviour is not measured. A grant the browser made
    just before the freeze, whose callback has not run, cannot be released by
    `release-leader` (no handle exists before the callback, S1 A10); it is released
    when the callback runs at resume. A frozen page's sockets and fetches stay as
    they were: a `release-leader` task that checks its signal only after an `await`
    leaves its connection open through the freeze, next to its successor's. `release-leader` trades exclusion for availability: after resume the
    old task can overlap its successor until it observes its aborted signal, so for
    that moment two tabs may run leader work. That is why it is an option and not the
    default. Choose it only when the leader's effects are idempotent or deduplicated
    (Thread's are: followers drop events by id), never for work that must not run
    twice.
- **G12. A tab's authority ends at the tab.** Loss of a role or of leadership is
  reported asynchronously (`handle.signal`, the task's `signal`); already-scheduled
  work can run first, and effects already started still happen. Anything with effects
  outside the page must be fenced by the server using `claimId` (a correlation id,
  not an ordered fence: the server arbitrates, so it must record which `claimId` it
  accepted as current to reject a stale one; ids carry no order). Roles carry it on the handle; each
  leader task invocation receives one as `lease.claimId`.
  - Lane: L1 (loss by steal, by teardown).
  - Limits: no browser lane can prove server fencing; S4 A21 showed local fencing
    cannot stop an effect already under way. The rule is stated for apps in
    [MIGRATION.md](./MIGRATION.md) and the root README; no guarded-edit recipe ships
    with 0.7.
- **G13. Teardown leaves no lock.** `destroy()` and `pagehide` resolve every held
  lock's callback synchronously and abort every pending request before any step that
  can throw; role and leader locks are released before the membership lock, so a
  peer does not see a departing 0.7 owner as a 0.5 owner (`epochId: null`).
  `destroy()` settles only when every lock this instance requested is released or
  withdrawn, including those of an epoch that `pagehide` already ended; a restore
  or a following instance requests nothing before that. Teardown state is set
  before any callback runs, so a callback that calls `destroy()` gets the same
  promise and one that creates an instance sees it chained. A lock granted after teardown began is released at once. `pagehide`
  closes the channel synchronously, so peers learn of the departure from their
  watcher grants, not from a release nudge; `destroy()` keeps the channel open until
  its locks are released, then sends a final nudge and closes it.
  - Lane: L1 (destroy at every await point), L2.
  - Limits: release order is a request to the browser; a peer snapshot taken between
    two releases can still see a role owner whose membership is already gone, read
    as `epochId: null`, until its next refresh.
- **G14. One instance per namespace per realm.** A second `createTabula` with a live
  namespace in the same realm (also from a second bundled copy of 1.x) throws
  `TabulaError('duplicate')`. After `destroy()` has been called, a new instance may
  be created; it starts only after every earlier instance of that namespace has
  finished its teardown (teardowns chain, so `t1.destroy(); t2 = create();
  t2.destroy(); t3 = create()` starts `t3` after `t1` and `t2`). The chain, not the
  registry check alone, is what keeps two instances from holding one namespace.
  - Lane: L1, L2.

### Leader

- **G15. Leader tasks.** The instance queues for the leader lock only while at least
  one registration is active and the instance is active. On grant every active task
  runs with its own signal; a registration made while this instance already holds
  the lock starts at once. Every invocation's signal aborts when it ends, with
  `completed` or `error` if the task itself ended it. `stop()` aborts the task's
  signal with `stopped` and releases the lock after the task settles (if no other
  registration is active); a task that never settles keeps the lock until
  `destroy()` or `pagehide`, and its `stop()` settles at `destroy()`. A task that
  throws or rejects without an abort is reported via `reportError` and its
  registration ends with `error`; a task that returns without an abort ends with
  `completed`. `done` never rejects. The lock is held for the registrations that are
  active, not for the epoch of an older run: `stop()` or a completion releases it
  when no other registration remains, also while frozen (a release is not a
  request). A leader request that fails is reported and asked again at the next
  backstop tick.
  - Lane: L1, L2, L3 (`release-leader` under real freeze).

### Roles and open

- **G16. Claim is immediate and a value.** `claim` never waits for another holder: it
  returns `claimed`, `held` (with the owner from the latest snapshot), `aborted`
  (signal already aborted, or aborted before the lock was granted or before a
  refusal settled: a granted lock is then released at once), `unsupported` (also
  when the lock request itself was rejected), or `not-ready` (before the first
  snapshot, while suspended or frozen, or when the instance was suspended, frozen or
  destroyed while the claim waited). A refusal answers in the call's own order:
  `not-ready`, then `aborted`, then `unsupported`, then `held`. A handle ends exactly once, with
  `released`, `lost`, `suspended` or `destroyed`; aborting `options.signal` releases
  it, and a signal left behind never keeps a listener on it.
  - Lane: L1, L2.
- **G17. Open decides synchronously.** `open` makes its decision from the current
  snapshot and calls `window.open` in the same call stack, before any `await`, so a
  call made inside a user gesture keeps the gesture. Results: `focused` (this epoch
  holds a live `WindowProxy` bound to the current owner's `epochId`: `focus()` is
  called on it), `already-open` (owned elsewhere; a `focus-request` is sent to the
  owner), `opened` (the opened document claimed the role and its `opened` message,
  carrying the token and its `epochId`, is confirmed by a snapshot),
  `owned-unverified` (the role became owned and no matching `opened` message arrived
  within a grace period, which restarts each time the role goes vacant and is owned
  again; an open timeout that falls due while frozen is decided from the snapshot
  taken at `resume`), `blocked` (`window.open` returned `null`), `timeout`,
  `superseded`, `suspended`, `destroyed`, `aborted`, `unsupported`, `not-ready`.
  Every call settles. The opened document posts `opened` inside its grant callback,
  before its general nudge.
  - Lane: L1 (every outcome, settle under every barrier), L3 (popup allowed inside a
    real gesture, `null` without one, in real Chrome).
  - Limits: Chrome keeps activation for about 5 s across awaits (S5 A26); Firefox
    161 allows a popup synchronously and after 1.5 s of awaits, and blocks it after
    6 s or with no activation (S8 A26, BiDi-synthesised activation, popup blocker
    forced on); Safari is not measured. Nothing is awaited in any engine. A stale `owned` returns
    `already-open`; a stale `vacant` opens one extra window whose claim returns
    `held`. A `WindowProxy` whose owner changed, or that a cross-origin-opener policy
    severed (S5 A22), is dropped instead of focused. `focus-request` reaches the
    owner only if it runs 0.7 with a channel and is live and not frozen; a 0.5 owner
    never gets it. Exclusion is never at risk. A click allows one popup: the first
    `window.open` consumes the activation (S2), so a second `open` in the same
    gesture is `blocked`. An `owned-unverified` window is not bound to its owner, so
    a later `open` returns `already-open` for it, not `focused`. The open token stays
    in the opened document's URL: a copy of that URL loaded in another tab before the
    popup claims can confirm the token and be bound to the opener's window, so a
    later `focused` focuses the popup while another tab owns the role (not measured;
    exclusion is not at risk).
- **G18. Focus.** `focused` is reported only when `focus()` was called on this
  epoch's own `WindowProxy` for that window. Tabula does not promise that the
  browser foregrounds it. `focus-request` is delivery of a request, not focus.
  - Lane: L1 (`focused` only after `focus()` on the bound window), L3 (a tab opened
    by the opener is foregrounded by `focus()` inside a real click in real Chrome,
    S6 A35).
  - Limits: focus of a separate popup window was inconclusive in S6 (not
    foregrounded in 3 of 3 trials) and is browser-defined, not tested; no
    automated lane reaches Firefox focus, and L4 recorded Safari bringing the popup
    to the front on `focused`.

### Channel, events, errors, reads

- **G19. Channel.** `send` delivers to every other live instance of the namespace in
  the domain, never to the sender. It returns `unsupported` without
  `BroadcastChannel`, `suspended` while suspended,
  and throws `TabulaError('destroyed')` after `destroy()`, and
  `TabulaError('invalid-argument')` for data that cannot be cloned, at call time.
  Messages are hints: order and delivery between live documents were never broken in
  2,000-message runs on four engines (S2), but delivery to a document that is frozen,
  cached or dying is not promised. In Chrome a frozen page's `channel.on` listeners
  can run while it is frozen (S7 X2).
  - Lane: L1 (suspended, initializing), L2 (delivery on three engines).
  - Limits: a peer that is still initializing receives a message only once its
    channel is open; there is no replay.
- **G20. Isolated listeners.** A throwing app listener is reported via `reportError`
  and does not stop core handling or other listeners. A listener removed, aborted or
  ended by `destroy()` during an emit is not called by that emit, and a listener is
  never called once its own `signal` has aborted, even when another abort listener
  on that signal emits first. Internal messages never reach app listeners.
  - Lane: L1.
  - Limits: errors go to the runtime's `reportError` (the global one in browsers,
    `console.error` where it is missing; the memory runtime collects them).
- **G21. Errors and reads.** Every rejection or throw from Tabula is a `TabulaError`
  with a stable `code`. Arrays and objects returned by reads are frozen copies.
  Announced `meta`, one's own and peers', is copied when it enters Tabula and frozen
  through its plain objects and arrays; the contents of a `Map`, `Set`, `Date` or typed
  array inside it are copies but cannot be frozen.
  - Lane: L1.
- **G22. Mixed deployment.** A 0.5.x tab and a 0.7 tab of one namespace exclude each
  other on the leader and on every role. The 0.7 tab reads a 0.5 owner as
  `{ kind: 'owned', epochId: null, self: false }`; 0.5.x is not changed. Nothing
  else bridges: 0.5 tabs are not members, and channel messages and `focus-request`
  do not cross between 0.5 and 0.7.
  - Lane: L2 (a published 0.5.0 page next to a 0.7 page).
  - Limits: a 0.5 tab sends 0.7 no nudge and holds no membership lock, so a 0.7 tab
    reads a 0.5 release at its next refresh (G5): a lifecycle event or the backstop,
    15 s while visible. `claim` asks the lock table and is never stale. Exclusion is
    never at risk.
  - Limits: every 0.5 tab requests the leader lock when it starts, so while a 0.5
    tab is open it may hold leadership and 0.7 `leader.run` registrations wait until
    it leaves; that is the shared exclusion working, and the 0.5 tab does the leader
    work meanwhile.
  - Limits: the 0.5 side cannot name a 0.7 owner. 0.5 builds its owner view from its
    own broadcasts, which 0.7 does not send, so a 0.5 `claim` of a role a 0.7 tab
    holds returns `conflict` with `owner: null`, and `views.has(role)` is false.
    Measured on all three engines; 0.5.x is not patched, so this stays.

## 4. Non-guarantees

- Liveness of any kind of work: a hidden or frozen tab runs late or not at all.
- That work guarded by a lock stops the moment the lock is lost (G1, G12).
- Fairness or order of lock grants (FIFO was observed only headless; the memory
  runtime permutes grants).
- Focus of a window other than through the opener's `WindowProxy` in a gesture.
- Coordination across profiles, private windows, origins or partitioned iframes.
- Persistence: nothing is stored; a reload is a new document and a new epoch.
- Shared state: not in 0.7 (no consumer asked for it).

## 5. Evidence by lane

| Guarantee | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| G1 | yes | yes, mixed | | |
| G2 | yes | yes | | |
| G3 | yes | | hidden 8 min, freeze | not tested: headed, natural discard, OS sleep |
| G4 | yes | close | discard, crash | not tested: Firefox, Safari discard |
| G5-G8 | yes | G5, G8 | | |
| G9 | yes | | bfcache | Safari bfcache (Firefox never restores: narrowed) |
| G10 | yes | | bfcache with pending watchers | Safari bfcache (Firefox not eligible: narrowed) |
| G11 | yes | | freeze | |
| G12-G14 | yes | G13, G14 | | |
| G15 | yes | yes | freeze | |
| G16 | yes | yes | | |
| G17 | yes | | popup | Safari popups; Firefox real click |
| G18 | yes | | tab focus | popup-window focus; Firefox, Safari focus |
| G19 | yes | yes | | |
| G20, G21 | yes | | | |
| G22 | | yes | | |

The test files and their results are listed in
[STATUS.md](../research/redesign-2026-12/STATUS.md).
