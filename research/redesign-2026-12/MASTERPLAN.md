# Tabula redesign masterplan

Status: DRAFT 3 (2026-12-06), after critique round 2 and spike S7. Nothing here is decided until
the owner answers the decisions listed with this plan.

Inputs:
- `docs/REVIEW-2026-12.md`: verdict, defects M1-M6 and D1-D9, the first plan.
- `ASSUMPTIONS.md`: the assumption register, with every result recorded.
- `RESULTS-S1.md` to `RESULTS-S7.md`: browser experiments. Raw data, scripts and
  rerun commands are under `spikes/`.
- Critiques (read-only reviews of the code, the plan and the results):
  - round 1: Codex, and Gemini via agy;
  - round 2: the same two critics on DRAFT 1.
  - Their findings are cited as (C1), (G1), (C2), (G2).

Evidence labels:
- **measured:** an experiment here observed it. The engine and sample size are
  given where they limit the claim.
- **verified:** read in the source or the spec.
- **gate:** not proven yet. The phase that proves it is named.

---

## 1. What the evidence changed

1. **Heartbeats cannot measure liveness.**
   - Measured in real Chrome 158 headless (one 8-minute run): after minute 5, a
     hidden tab's `setInterval(1500)` ticked at gaps of 34 s and 60 s, and holding a
     lock did not exempt it (S3).
   - Defect M1 reproduces with default settings.
2. **`BroadcastChannel` reaches throttled hidden tabs in about 1 ms** (S3).
   - Between live pages it never reordered, lost or duplicated a message: 2000
     messages to 5 receivers in 4 engines (S2).
   - It is a good wake-up signal and a bad clock.
3. **The lock table is a reliable, cheap read model.**
   - `query()` lists held and pending locks with `clientId` in 4 engines (S1).
   - With 380 pending requests, p95 is at most 1 ms: 0.5 ms in Chromium, the 1 ms
     clock floor in Firefox and WebKit (S4).
   - A waiting request is granted 1-10 ms after its holder closes, and about 250 ms
     after a Chrome crash. Crash was tested in Chromium only (S1, S4).
4. **`clientId` is a join key, not an identity.**
   - Real Chrome 158 can keep it across reload, and keeps it across a bfcache
     restore (S1, S4).
   - Two engines in one document share it (S6).
   - Chromium does not match it to the service worker `Client.id` (S1).
5. **bfcache and locks interact badly, and engines disagree** (S2, S4; Chromium
   family only, because Playwright's Firefox and WebKit never cache pages).
   - Chrome 158 can cache a lock holder that then blocks a waiter indefinitely,
     until any page calls `query()`, which evicts it.
   - Chromium 145 refuses to cache a lock holder.
   - Any channel message evicts a cached page.
6. **Shared watchers detect death without phantom members** (S4: 0 phantoms in 80
   runs).
   - Exclusive watchers produced phantoms in 20 of 20 runs.
   - With one page stalled, exclusive watchers left 18 of 19 survivors blind.
7. **Local fencing cannot stop effects already under way** (S4 A21, including
   unstalled controls). Exclusion with server effects needs server cooperation.
8. **Cross-tab focus works in exactly one case:** the opener's own `WindowProxy`
   `.focus()` inside a real click (S6, real Chrome headless, 3 of 3).
   - It fails without a click.
   - It fails from a `BroadcastChannel` handler (S5).
   - It fails from a service worker outside a notification click (S6).
9. **Faking exclusion where Web Locks is missing produces two owners** in every
   engine (S5).
10. **Our own evidence had holes.**
    - Playwright keeps every page visible (focus emulation). That makes CDP freeze a
      no-op (S4) and hidden-tab tests impossible (S3).
    - Playwright also relaxes popup blocking (S5).
    - Real freeze works only on a hidden page in real Chrome driven over raw CDP
      (S5).
    - So the repo's freeze e2e tests, cited by `docs/BEHAVIOR.md` as evidence, do
      not freeze anything.

---

## 2. Product and scope

**Who it is for.** One person keeps several role-differentiated windows of one web
app open at once, all day, on a desktop. Examples:
- trading, dispatch and control rooms;
- observability tools;
- panel-based design tools;
- a client-side guard in front of a server-side pessimistic edit lock (P5-004).

**Core jobs, all read from one lock table:**

| Job | What the app gets |
|---|---|
| Members | the live documents of this app in this coordination domain, without heartbeats |
| Leader | one document at a time runs a task (one server connection, one poller) |
| Roles | exclusive named roles: claim, observe the owner, release, be told when lost |
| Channel | typed messages between documents, which also wake hidden tabs |
| Open | open a role in a window, or report it already open; focus where the platform allows |

**Removed, and why:**

| Removed | Reason |
|---|---|
| heartbeats, leases, pruning | finding 1 (M1, D3) |
| localStorage (registry, counters, intent mailbox) | R2 (D4-D7) |
| generation counters | snapshot plus claim ids replace them (D4) |
| marker locks (DRAFT 1) | the `clientId` join inside one snapshot is enough; markers added a second release on the bfcache path (G2) |
| sync handshake in the core | shared state is a separate, consumer-gated module (section 6) |
| public `steal` | finding 7 (C1) |
| a promise of focus | finding 8 |
| silent single-tab mode for exclusion | finding 9 (C1, G1) |
| automatic re-claim on reload | M4 |
| always queueing on the leader lock | a tab that never runs a leader task must not hold the queue (G2) |

---

## 3. Principles

1. **The browser's lock table is the only authority.** Tabula reads it and reports
   it.
2. **Messages are hints.** A message is trusted only after a snapshot confirms it.
3. **Clocks measure timeouts, never liveness.** Only monotonic time is used.
4. **Every outcome is a value.** Unknown is a value too: before the first snapshot,
   or when a capability is missing, observations say `unknown`, not "empty".
   Exclusion that cannot be provided is `unsupported`, never faked.
5. **A tab's authority ends at the tab.**
   - Anything with effects outside the page needs server fencing.
   - Loss of a role is reported asynchronously.
   - Tabula provides the claim id for fencing and says all of this plainly.
6. **One lifetime per epoch.** Each load and each bfcache restore starts a new
   epoch. Nothing from an old epoch acts in a new one.
7. **The server owns truth.** Tabs coordinate; they are never the database.
8. **Small enough to read in one sitting.** Enforced by a line and size budget, not
   by taste.

---

## 4. Core mechanism

### 4.1 Lock names

One codec builds every name from `encodeURIComponent` parts. Names are ASCII and
under 512 characters (S6 A31: WebKit rejects names over 1024; a lone surrogate comes
back empty in Chromium; a leading `-` is rejected everywhere).

| Lock | Mode | Held by |
|---|---|---|
| `tabula-js:v1:<ns>:leader` | exclusive, queued | the leader; queued only while `leader.run` is active |
| `tabula-js:v1:<ns>:view:<role>` | exclusive, `ifAvailable` | the role owner |
| `tabula-js:v2:<ns>:t:<epochId>` | exclusive | every epoch, for its whole life (membership) |
| same `t:` name, from peers | shared, queued | watchers (death detection) |

- **The leader and role names are exactly 0.5's** (verified: `tabula.ts:845`,
  `tabula.ts:1402`, `tabula.ts:1966`). So a 0.5 tab and a 1.0 tab exclude each other
  during a deployment (C2: non-colliding names would have allowed two owners).
- **Membership is new,** under `v2`.
- **`epochId`** is a fresh `crypto.randomUUID()` per epoch. It is never stored, so a
  duplicated tab never inherits it (M4).

### 4.2 The snapshot

- **How it is built.** `query()`, then keep held locks in exclusive mode only
  (shared watchers are never members, per S4 A20). Then parse names:
  - members are the `t:` locks;
  - the leader and each role owner are joined to a member by `clientId` within the
    same snapshot.
- **What an owner can be:**
  - `{ kind: 'owned', epochId, self }`;
  - `{ kind: 'owned', epochId: null, self: false }`, when the holder has no `t:`
    lock (a 0.5 tab, or one mid-transition);
  - `{ kind: 'vacant' }`;
  - `{ kind: 'unknown' }`, before the first snapshot, after `suspended`, or when
    `query` is unsupported.
- **Uniqueness of the join:**
  - Within one namespace, one realm can host only one engine, enforced by the
    registry (4.9).
  - Iframes have their own `clientId` (S5, S6).
  - A remount waits for the old epoch's teardown before taking its `t:` lock
    (C2). So one `clientId` maps to at most one live `t:` lock.
- **Refresh triggers:**
  - a channel nudge;
  - a watcher grant;
  - `visibilitychange`, `pageshow`, `resume`, `focus`;
  - one backstop interval. It is throttled to about once a minute when hidden,
    which is acceptable for a backstop.
- **Coalescing.** One query in flight, plus a dirty flag that runs exactly one more.
  Each snapshot carries `(epoch, sequence)`; one from an older epoch or sequence is
  dropped (C2).

### 4.3 Nudges

- **When a lock is acquired,** the nudge is posted from inside the grant callback,
  after the grant (C2, G2).
  - A release cannot be signalled from inside the callback.
  - The outer promise settles only on release.
- **When a lock is released,** the nudge is posted from the outer `request()`
  promise's settlement (S4 A27: stale 0 of 800).
- **Losing a nudge only delays a refresh.** Watchers and the backstop still trigger
  one.
- **The guarantee** is eventual discovery of the current state. It is not
  observation of every short-lived participant (C2).

### 4.4 Lifecycle: supervisor and epochs

- **A document-lifetime supervisor** owns the `pagehide`, `pageshow`, `freeze`,
  `resume` and `visibilitychange` listeners. It survives epochs, so a restored page
  can start a new one (C2).
- **Each epoch owns an `AbortController`** for its listeners, timers and channel.
- **Held locks are not abortable** (S1 A10: abort does not release a granted lock),
  and `signal` cannot be combined with `ifAvailable` (verified, Web Locks spec;
  G2). So every held lock's callback awaits a deferred. Teardown resolves every
  deferred synchronously, in `finally` paths, before any step that can throw (D2,
  N3, C2).

| Event | Action | Evidence |
|---|---|---|
| load | new epoch: probe capabilities, take `t:`, open the channel, start watchers, first snapshot, then `ready` | S1 |
| `pagehide`, any | end the epoch: resolve every held-lock deferred, close the channel; handles end with reason `suspended` (persisted) or `destroyed` | S7 X1(B): with three locks released on `pagehide`, the waiter was granted in 3-9 ms and the page was still restored from bfcache (20 of 20); without release the waiter was never granted |
| `pageshow` with `persisted` | new epoch with a new `epochId`; emit `restored`; roles are not re-claimed (the app decides); `leader.run` registrations rejoin the queue | S4 A20, A30 |
| `freeze` | default `keep`: hold every lock (exclusion over availability, as 0.5's contract does); option `release-leader` | decision 4; S7 X1(A): a release inside the `freeze` listener reached the waiter in 0-1 ms, before resume (25 of 25, Chrome). Firefox and Safari fire no `freeze` event, so the option is a no-op there |
| `resume` | refresh; `release-leader` registrations rejoin the queue (G2: otherwise no leader ever again) | |
| discard | the browser drops the locks; peers learn through watchers in 14-17 ms; the reloaded page is a new document | S5 A23 (forced discard only) |
| `destroy()` | end the epoch; returns a promise that settles when every lock is released | |

Handle end reasons form one terminal enum: `released`, `lost`, `suspended`,
`destroyed`. A handle ends once. After a restore the app claims again (G2: an
`AbortSignal` cannot abort twice).

### 4.5 Roles

`claim(role, { signal? })` returns one of:
- `{ status: 'claimed', handle }`;
- `{ status: 'held', owner }`;
- `{ status: 'unsupported' }`;
- `{ status: 'not-ready' }`.

A handle has:
- `signal`, whose `reason` is the end reason;
- `reason`;
- `claimId`, random and used for server fencing;
- `release(): Promise<void>`, which settles when the lock is released;
- `on('focus-request', fn)`.

The contract states plainly:
- **Loss is reported asynchronously.** Already-scheduled work can run first: one
  tick was observed with a debugger stall standing in for a freeze (S4 A29).
- **Effects already started still happen** (S4 A21).
- **Anything that matters must be enforced by the server** with `claimId`.
  `claimId` is a correlation id, not an ordered fence. The server recipe makes the
  server the arbiter (C2).

Reads:
- `roles.owner(role)` returns the 4.2 owner union.
- `roles.on('change', fn, { signal })` reports owner changes.

### 4.6 Open

`open(role, url, { target?, tokenParam?, features?, timeoutMs?, signal? })`:

1. **Requires `ready`** and a user gesture. The decision is synchronous, from the
   current snapshot, so nothing is awaited before `window.open` in any engine.
   - Chrome allows awaits for about 5 s (S5 A26, 3 trials).
   - Firefox and Safari are a gate (Phase 2).
2. **The role is owned and this epoch holds a live `WindowProxy` for it:**
   - call `w.focus()` (S6 A35);
   - return `{ status: 'focused', owner, window }`.
3. **The role is owned and there is no such proxy:**
   - send a `focus-request` to the owner, which reaches its handle's listener;
   - return `{ status: 'already-open', owner }`.
4. **The role is vacant or unknown:**
   - Build the URL with `new URL()`, and add the open token as a query parameter
     (default `tabula-open`) without disturbing existing params or the hash.
   - The target is an opaque namespaced name, never the raw role. This rules out
     `_self` and `_blank` collisions (C2, G2).
   - If `window.open` returns `null`, the result is `{ status: 'blocked' }`.
5. **Settlement:**
   - The child's claim reads the token from its URL. After its grant it posts
     `opened { token, epochId }`.
   - The opener confirms the message against a snapshot: the role holder's
     `clientId` must join to that `epochId`. Then it returns
     `{ status: 'opened', owner, window }`.
   - If the role becomes owned without the token (a redirect stripped it), the
     result is `{ status: 'owned-unverified', owner, window }`, never `lost` (G2).
   - Otherwise the result is `timeout`, or `superseded` when a later `open()` of
     the same role in this epoch replaced it.
   - A suspended opener settles as `suspended`.
6. **Stale snapshots.**
   - A stale "owned" returns `already-open` without opening. The app may call
     again on the next gesture.
   - A stale "vacant" opens one extra window, whose child gets
     `{ status: 'held' }` from `claim`.
   - Exclusion is never at risk.

### 4.7 Leader

`leader.run(task, { signal? })` returns a registration with:
- `stop(): Promise<void>`;
- `done`.

How it works:
- **Queueing.** The epoch queues on the leader lock only while at least one
  registration is active (G2).
- **Running.** On grant, each task runs with a signal.
- **Stopping.** On a voluntary stop, the lock is released after the task settles.
- **Errors.** A throwing task is reported, and its registration ends with
  `reason: 'error'`.
- **Reads.** `leader.owner()` returns the 4.2 union; `leader.on('change')` reports
  changes.
- **The contract says** that a task can overlap a successor only under the
  `release-leader` freeze policy, and only after resume (C2, G2).

### 4.8 Capabilities

- `createTabula()` never throws for a missing capability.
- `ready: Promise<Capabilities>` probes locks once with a real `query()`. A
  sandboxed opaque-origin iframe exposes `navigator.locks` but throws
  `SecurityError` on use (S5 A24).
- Until then, capabilities read `'unknown'`.

| Missing | Members | Leader | Roles, open | Channel |
|---|---|---|---|---|
| Web Locks, or `query` throws | self only | `unsupported` | `unsupported` | works if the channel works |
| `BroadcastChannel` | from locks; refresh by backstop only | works | claim works; `open` settles only `blocked`, `owned-unverified` or `timeout` | `unsupported` |

### 4.9 Coordination domain, duplicates, registry

- **The domain is the origin's storage bucket in one browser profile** (S5 A22;
  Web Locks spec section 2.2).
  - Separate profiles and private windows are separate domains.
  - Partitioned third-party iframes are their own domain.
  - This is documented, not worked around.
- **A registry refuses a second engine for the same namespace in one realm.** It
  lives at `globalThis[Symbol.for('tabula-js.registry')]`, so a second bundled copy
  is refused too (S5 A25).
  - The memory runtime scopes the registry per simulated document, so tests can
    create many tabs (G2).
  - A remount waits for the old entry's teardown (C2).

### 4.10 Events, errors, reads

- **Events.** One typed emitter. Each listener runs isolated; a throw is reported
  via `reportError`, and core handling continues. `on()` takes a `signal`.
  - It gets its own tests (G2: S1 A9 tested native `EventTarget`, not ours).
  - Fixes M2 and M6.
  - Internal messages never reach the public bus (M5).
- **Errors.** Every rejection is a `TabulaError` with a stable `code`.
  `TimeoutError` and `AbortError` are normalized (S1 A10).
- **Reads** return frozen copies (N1, N5).

### 4.11 Runtime seam

- **One `Runtime` interface:**
  - locks (`request`, `query`);
  - channel factory;
  - monotonic clock and timers;
  - lifecycle events;
  - `window.open`;
  - `randomUUID`;
  - the registry scope.
- **The memory runtime** implements:
  - permitted behaviour, not observed accidents. Grant order is a seeded
    permutation, because FIFO was seen only headless with 5 trials (C2, G2);
  - bfcache, freeze and message eviction as switchable engine profiles: Chrome 158,
    Chromium 145, unknown.
- **`/testing`** exports the real core on the memory runtime.

---

## 5. Public API sketch

```ts
const tab = createTabula({ namespace: 'trading' })
const caps = await tab.ready                 // { locks, query, channel }: 'supported' | 'unsupported'
tab.status()                                 // 'initializing' | 'active' | 'suspended' | 'destroyed'
tab.on('restored', fn, { signal })           // new epoch after bfcache

tab.members.list()                           // readonly [{ epochId, self, visible, isLeader, roles }]
tab.members.on('change', fn, { signal })

const reg = tab.leader.run(async (signal) => { /* one connection */ }, { signal })
tab.leader.owner()                           // owned | vacant | unknown
tab.leader.on('change', fn, { signal })

const r = await tab.roles.claim('editor:42', { signal })
if (r.status === 'claimed') { r.handle.claimId; r.handle.signal; await r.handle.release() }
tab.roles.owner('editor:42')
tab.roles.on('change', fn, { signal })

const o = await tab.roles.open('ledger', '/ledger', { timeoutMs: 10000 })
// opened | owned-unverified | focused | already-open | blocked | timeout | superseded | suspended | unsupported

tab.channel.send('logout', {})               // 'sent' | 'unsupported'; throws TabulaError('destroyed') after destroy
tab.channel.on('logout', (data, { from }) => {}, { signal })   // no self-delivery

await tab.destroy()
```

- **`visible`** in a member comes from a small presence message each epoch sends on
  `visibilitychange`. It is a hint: `unknown` until heard.
- **`self`** comes from the lock join and is authoritative.

---

## 6. Shared state (only if the consumer gate asks for it)

The design is not written here; only the constraints already learned are kept, so
they are not lost:
- reads return frozen clones (N1);
- receivers accept every valid op, and the writer enforces the key cap, so peers
  converge (N2);
- the HLC rejects remote clocks too far ahead (G1);
- snapshots go to joiners from every peer, with jitter, and merging is idempotent
  (no rounds, no leader-only replies);
- an invalid op is rejected at `set()` time, never inside a flush (D1).

---

## 7. Recipes

Recipes are source in `docs/recipes/`, use only the public API, and are written only
for a consumer that uses them:
1. one server connection through the leader;
2. guarded edit in front of a server lock. The server arbitrates with `claimId`;
   the only takeover lives here;
3. deploy version skew;
4. logout everywhere;
5. one notification per event;
6. focus: the opener's `WindowProxy` inside a gesture, and a notification click
   once the Phase 2 check proves it.

---

## 8. Testing strategy

| Lane | What runs | Proves |
|---|---|---|
| 1. Simulation | memory runtime, seeded schedules and engine profiles, every commit | logic, races, epochs, teardown, defect invariants |
| 2. Conformance | one scenario file against the memory runtime and Playwright Chromium, Firefox, WebKit headless | the memory runtime matches real lock and channel semantics |
| 3. Raw-CDP Chrome | real Chrome `--headless=new` over raw CDP, hidden tabs | throttling, real freeze, bfcache, discard, popup blocking, focus, the composed barrier test |
| 4. Safari lane | `safaridriver` (owner enables remote automation; runs visible, so it is scheduled when the owner is away) | lock basics, bfcache, nudges in real Safari |
| 5. Release checklist | manual: real Firefox (bfcache, popups, unloading), OS sleep, PWA window, private windows, notification-click focus | what automation cannot reach |

Rules:
- **Every test asserts its precondition:** `hidden`, a `freeze` event plus zero
  ticks, or `persisted`. A test that cannot prove its precondition fails.
- **Spikes are promoted** into lanes 2 and 3.
- **Every contract guarantee names its lane.**
- **The composed barrier test** comes from C2.
  - Setup: A owns membership, leadership and a role; B observes and waits; C opens
    the role.
  - Barriers: pause A after the role grant, after the grant nudge, and before
    release.
  - Events at each barrier: a real freeze, a bfcache round trip, destroy and
    remount, and a crash. One run has the channel disabled.
  - Assertions: no false `owned`, no old-epoch action, no leaked held or pending
    lock, and `open()` always settles.

---

## 9. Browser floor

| Capability | Chrome/Edge | Firefox | Safari |
|---|---|---|---|
| Web Locks including `query` | 69 | 96 | 15.4 |
| `BroadcastChannel` | 54 | 38 | 15.4 |
| `crypto.randomUUID` | 92 | 95 | 15.4 |
| `structuredClone` | 98 | 94 | 15.4 |

- **Floor:** Chrome/Edge 98, Firefox 96, Safari 15.4. This is today's implied floor,
  now documented.
- **Optional features:** `AbortSignal.any` and `Symbol.dispose` are used only when
  present.
- **A lint check** enforces the allowlist of platform APIs (G2).

---

## 10. Phases

Every phase lists its steps and its exit check. A phase starts only when its
dependencies have exited.

### Phase 0: make the record true (docs only)

1. **README:** add a known-issues section covering M1, D1-D3 and N3, and recommend
   against new adoption until the new core ships.
2. **`docs/BEHAVIOR.md`:** remove the automated-freeze claim, and state why it was
   wrong (finding 10).
3. **Stop the old plan:** stop the 0.7.0 and 0.8.0 train, and mark
   `v1-milestone/PLAN.md` superseded.
4. **Exit:** docs verification passes.

### Phase 0b: CI fix (separate change)

1. **Fix D9:** the release check fails on every PR that does not bump the version.
2. **Exit:** the release workflow passes on a PR against the already-published
   0.5.0.

### Phase 1: consumer and contract

1. **Choose the first consumer** (decision 2).
2. **Write its acceptance scenarios as prose specifications,** with the jobs it
   needs: members, leader, roles, open, channel, state.
3. **Write `docs/CONTRACT-v2.md`:** every guarantee, its limits (finding 7,
   asynchronous loss) and the lane that will prove it. Use the API shape from
   section 5.
4. **API review** with the consumer.
5. **Exit:** the owner and the consumer approve the contract and the API (API
   freeze).

### Phase 2: evidence for the contract

1. **Run every check behind a guarantee in the contract,** and only those (G2):
   - lane 4, real Safari: A1, A3, A12, A20, A27, and bfcache release;
   - lane 5, real Firefox: bfcache, popup after `await query()`, tab unloading;
   - notification-click focus, if the consumer needs focus.
2. **Each guarantee ends in one of two states:**
   - it has HOLDS evidence in every floor engine;
   - or it is narrowed in the contract, with the risk recorded and accepted by the
     owner.
3. **Exit:** no guarantee rests on `gate` evidence.

### Phase 3: runtime, simulation, prototype

1. **Runtime:** define the `Runtime` interface and implement the browser runtime.
2. **Memory runtime:** implement it with permitted schedules and engine profiles.
3. **Conformance:** promote the spikes to the lane 2 suite.
4. **Protocol prototype:** build one in about the size of a spike, then run the
   composed barrier test in lanes 1 and 3.
5. **Exit:**
   - conformance passes on the memory runtime and on three engines;
   - the barrier test passes on the prototype.

### Phase 4: the core

The build order follows dependencies, and every step comes with lane 1 tests:

1. **Supervisor, epochs, held-lock deferreds and teardown** (D2, N3).
2. **Capability probe, `ready`, `status`, and the registry** (M3, N4).
3. **Name codec**, including the 0.5 authority names.
4. **Snapshot:** refresh, coalescing, `(epoch, sequence)`, and nudges.
5. **Members and shared watchers.**
6. **Leader** registrations and the freeze policy.
7. **Roles and handles.**
8. **Open.**
9. **Channel, emitter, errors, and frozen reads.**

**Defect invariants:** each item in section 12 gets a test that fails on 0.5.0
semantics and passes on the new core.

**Exit:**
- lanes 1 and 2 pass;
- the line and gzip budgets hold (decision 5);
- the platform API lint passes;
- every defect invariant passes.

### Phase 5: real-browser hardening

1. **Lane 3 suite:**
   - hidden 8 minutes or more;
   - real freeze;
   - bfcache release and a new epoch;
   - discard;
   - popup inside a gesture;
   - focus;
   - the barrier test on the real core.
2. **Lane 4 run.**
3. **Exit:** every contract guarantee has a passing test in its named lane.

### Phase 6: modules the consumer needs

1. **Build only what Phase 1 required:** `state` (section 6 constraints) and
   recipes.
2. **Exit:** each one passes lanes 1 to 3.

### Phase 7: consumer integration

1. **Install the packed tarball in the consumer,** behind its flag.
2. **Run its acceptance scenarios** against the real app.
3. **Exit:** the scenarios pass and the consumer signs off.

### Phase 8: release 1.0

1. **Migration guide** from 0.5.
2. **Mixed deployment:** a lane 2 test with a 0.5.0 tab next to a 1.0 tab.
   - They exclude each other on the leader and on roles, through the shared names.
   - Each reads the other's role owner as `owned`, with `epochId` null on the 1.0
     side.
3. **Docs:** contract v2, floor, coordination domain, fencing rule, recipes.
4. **Lane 5 release checklist** executed and recorded (dropped as a release gate, owner decision, 2026-12-16).
5. **Publish** 1.0.0, and deprecate 0.5.x with a pointer to the guide.
6. **Exit:** the packed-artifact checks pass and the release is published.

### Dependency order

```
P0 ─┐
P0b ┴─> P1 ──> P2 ──> P3 ──> P4 ──> P5 ──> P6 ──> P7 ──> P8
```

- Phases 0 and 0b can ship at once.
- Phase 1 needs the owner and a consumer.
- Phase 2 needs the Safari setting and a window of time when the owner is away.
- The 3,129-line 0.5 file is not patched. It stays as 0.5.x with documented known
  issues.

---

## 11. Assumption ledger

| ID | Assumption | Verdict (engines, sample) | Design use | If it fails later |
|---|---|---|---|---|
| A1 | `query()` lists held and pending with `clientId` | HOLDS, 4 engines | snapshot | none; standard behaviour |
| A2 | `clientId` new per reload | PARTIAL: Chrome 158 keeps it | identity in `t:` names | applied |
| A3 | waiter granted promptly on holder death | HOLDS: 1-10 ms close; crash 250 ms (Chromium only) | death detection | backstop refresh |
| A4 | releasing on `pagehide` restores bfcache | PARTIAL: Chromium only | release on `pagehide` | Phase 2: Safari, Firefox |
| A5 | a cached page cannot block a role | FAILS in Chrome 158 | release on `pagehide`; `query()` evicts | applied |
| A6 | hidden timers stay regular | FAILS: 34-60 s gaps (one Chrome run) | no heartbeats | applied; no further runs needed |
| A7 | a frozen page keeps its locks; messages arrive | HOLDS (Chrome, raw CDP): locks kept; all 10 messages arrived in order, and were even handled during the freeze, while lock-grant callbacks waited for resume (S7 X2, 20 trials) | freeze `keep` default; a frozen member stays listed | |
| A8, A28 | query and watcher cost | HOLDS to 380 pending; browser-process memory unmeasured | all-pairs shared watchers | cap members watched; measured in Phase 5 |
| A9 | listener isolation | HOLDS for native `EventTarget` | own emitter, own tests | |
| A10 | abort semantics | HOLDS; `TimeoutError` | deferreds; error normalization | |
| A11, A36 | named targets | HOLDS: own windows only, after opener reload too | opaque targets | |
| A12 | channel order | HOLDS live; cached pages evicted by messages | close channel on `pagehide` | |
| A13, A29 | `steal` | works; cannot revoke effects | no public steal | |
| A14 | `clientId` = SW `Client.id` | FAILS in Chromium | not used | |
| A15, A19 | handover latency, FIFO | latency HOLDS; FIFO seen only headless | no fairness promise; seeded order in simulation | |
| A20 | watcher integrity | shared watchers HOLD (80 runs) | shared watchers | |
| A21 | local fencing stops effects | FAILS, as expected | server fencing rule | |
| A22 | domain | HOLDS: storage bucket per profile | documented | |
| A23 | discard releases locks | HOLDS for forced discard | new document on return | Phase 2 manual |
| A24 | degraded exclusion | split brain confirmed | `unsupported` | |
| A25, A33 | duplicates in one document | detectable per realm; shared `clientId` | registry | |
| A26 | activation survives awaits | Chrome HOLDS (3 trials); Firefox/Safari gate | synchronous decision | |
| A27 | nudge freshness | release HOLDS (0/800); acquire nudge from callback | nudge rules | Phase 3 barrier test |
| A30, A35 | focus | only opener proxy plus gesture | `focused` only in that case | |
| A31, A32, A34 | names, marker windows, query order | names HOLD (ASCII under 512); markers cut; order HOLDS | codec | |
| X1, X2 | release inside freeze; multi-lock bfcache release; watchers under real freeze | X1 HOLDS (Chrome); X2 PARTIAL: a frozen watcher's grant runs only at resume, so survivors must not wait on it (they do not: each has its own watcher) | freeze policy, `pagehide` path | Firefox and Safari bfcache in Phase 2 |

---

## 12. Defect ledger

| ID | Disposition |
|---|---|
| M1, D3 | gone: no heartbeats, no wall clock |
| D1, M6 | validation at call time, isolated queue; invariant test |
| D2, N3 | held-lock deferreds resolved in teardown; invariant test |
| M2 | isolated emitter; invariant test |
| M3, N4 | per-epoch ids, registry; invariant test |
| D4-D7 | gone: no localStorage, no counters, no intent key, no vacancy probe, one codec |
| M4 | no automatic re-claim |
| M5 | internal messages never on the public bus |
| N1, N5 | frozen reads |
| N2 | state module constraint |
| N6 | `send` after destroy throws `TabulaError('destroyed')` |
| N7 | synchronous open decision |
| D8 | floor, freeze policy, Safari lane |
| D9 | Phase 0b |

---

## 13. What could still force a rebuild, and the guard

| Risk | Guard |
|---|---|
| Safari or Firefox differ on locks or bfcache | Phase 2 comes before any core code; the design releases everything on `pagehide` under every engine policy |
| releasing inside `freeze` stops committing in a later Chrome | default is `keep`; `release-leader` is covered by a lane 3 test that fails if the waiter is not granted before resume |
| a consumer needs something the contract lacks | Phase 1 contract and API freeze, with the consumer, before any code |
| watcher count at large member counts | measured to 380 pending; Phase 5 measures the consumer's real count |
| Chrome changes its bfcache lock policy again | no lock is ever kept into the cache |
| API churn from `open` | options object, result union with room to grow, `window` returned |
