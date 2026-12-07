### 1. Breaking-change risks

- **F1 [blocker]** — `OpenOptions.tokenParam` vs `roles.claim` ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L54), [#L92-L93](docs/CONTRACT-v2.md#L92-L93)). Opener can override `tokenParam`, but neither `createTabula` nor `roles.claim` accepts `tokenParam` or an explicit `token`. Any custom `tokenParam` (or an SPA router that strips query params before `claim()`) degrades every open to `owned-unverified`.
  - *Change:* Move `tokenParam` to `createTabula` options and add optional `token?: string | null` to `roles.claim`.

- **F2 [blocker]** — `leader.run` lifecycle across `restored` and `freeze: 'release-leader'` ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L49), [#L88-L91](docs/CONTRACT-v2.md#L88-L91), G9, G11, G15). `task`'s `signal.reason` is unspecified, `done` has no `'suspended'` or `'not-ready'` reason, and G15 states any return ends the registration with `'completed'` and any throw/reject calls `reportError` and ends with `'error'`—directly conflicting with aborting `task` on `pagehide`/`freeze` and re-running it on `pageshow`/`resume`. Calling `leader.run` before `ready` or after `destroy()` is also unspecified.
  - *Change:* Define `LeaderAbortReason` (`'stopped' | 'suspended' | 'frozen' | 'lost' | 'destroyed'`) on `signal.reason`; specify that settling (returning or rejecting with `signal.reason`) after a `'suspended'`/`'frozen'` abort does not end `done` or invoke `reportError` and re-runs `task` on next grant; allow queueing before `ready`; throw `TabulaError('destroyed')` after `destroy()`.

- **F3 [major]** — `createTabula<M>` constraint and `members.announce` signature ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L33-L35), [#L45](docs/CONTRACT-v2.md#L45)). TypeScript `interface` types fail `extends Record<string, unknown>` (TS2344). `members.announce(meta: unknown): void` leaves `meta` untyped and omits error/status semantics for uncloneable values, `suspended`, or `destroyed`.
  - *Change:* Relax `M` to `M extends object` (or a mapped constraint), add optional `Meta = unknown` generic on `createTabula`/`Member<Meta>`, and specify `TabulaError('destroyed' | 'invalid-argument')` for `announce`.

- **F4 [major]** — Missing synchronous capability read, `ready` reuse after bfcache, and `channel.send` during `initializing` ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L38-L42), [#L60](docs/CONTRACT-v2.md#L60), [MASTERPLAN.md](research/redesign-2026-12/MASTERPLAN.md#L313)). `ready` resolves once on initial load, so during bfcache restore `await tab.ready` resolves immediately even while `claim()`/`open()` return `'not-ready'`. Synchronous readers cannot inspect capabilities without caching `ready`. `channel.send` has no `'not-ready'` return while `initializing`.
  - *Change:* Add synchronous `capabilities(): Capabilities | null`, specify `status()` transitions on restore (`'suspended' -> 'initializing' -> 'active'`, emitting `'restored'` only once `'active'`), and specify `channel.send` behavior while `initializing` (return `'not-ready'` or open channel synchronously).

- **F5 [major]** — `OpenResult` drops `window` on non-opened settlements and mishandles `noopener`/COOP ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L92-L99), [RESULTS-S5.md](research/redesign-2026-12/RESULTS-S5.md#L40)). `features: 'noopener'` makes `window.open` return `null`, misreported as `'blocked'` despite opening a tab. COOP severing returns a non-null proxy whose `.closed` throws `SecurityError` in Chrome (S5 A22). `timeout`/`aborted`/`superseded` omit `window`, leaking the opened `WindowProxy`. Exposing `OpenOptions.target` also contradicts [MASTERPLAN.md §4.6](research/redesign-2026-12/MASTERPLAN.md#L268-L269)'s opaque-target guarantee.
  - *Change:* Remove `OpenOptions.target` (or reject reserved names), reject `noopener` in `features` with `TabulaError('invalid-argument')`, add `window?: WindowProxy` to `timeout`/`aborted`/`superseded`, and wrap proxy inspection in `try/catch` (severed proxy falls back to `already-open`).

- **F6 [minor]** — Unspecified name limits and post-`destroy()` behavior ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L53-L57), [#L101-L103](docs/CONTRACT-v2.md#L101-L103), G16, G21, [RESULTS-S6.md](research/redesign-2026-12/RESULTS-S6.md#L27-L28)). S6 A31 shows WebKit rejects names >1024 chars and Chrome collapses lone surrogates to `""` (`encodeURIComponent` throws `URIError`). Post-`destroy()` behavior is specified only for `channel.send`, not `claim`/`open`/`leader.run`/`announce`.
  - *Change:* Specify `TabulaError('invalid-argument')` for empty, lone-surrogate, or >512-byte encoded `namespace`/`role`, and `TabulaError('destroyed')` across all mutating methods after `destroy()`.

---

### 2. Guarantees (G1–G22): errors, lane gaps, missing limits

- **F7 [blocker]** — Leader overlap contradiction across G1, G11, G13, G15 and [MASTERPLAN.md §4.7](research/redesign-2026-12/MASTERPLAN.md#L304-L305). G13 releases the leader lock synchronously on `destroy()` and `pagehide` without awaiting the running task, so a task can overlap its successor on `destroy()` (e.g. SPA remount), `pagehide`, or external/0.5 steal—not only under `freeze: 'release-leader'`. Conversely, `stop()` (G15) waits for the task to settle before releasing, so a hung task pins the leader lock indefinitely.
  - *Change:* Cross-reference G11/G12/G13 in G1 and G15 to list all overlap windows, and document that an unsettled task under `stop()` holds the lock until settled or `destroy()`.

- **F8 [major]** — G2 vs G6 contradiction and incomplete capability failure check ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L136-L140), [#L163-L165](docs/CONTRACT-v2.md#L163-L165), [RESULTS-S5.md](research/redesign-2026-12/RESULTS-S5.md#L62)). G2 makes `members.list()` return `[self]` when locks are unsupported, conflicting with G6's "unknown is a value" principle (consumers cannot distinguish "1 tab" from "unsupported" from `members.list()` alone). G2 also omits `navigator.locks.request()` throwing `SecurityError`.
  - *Change:* Return `null` from `members.list()` when locks are unsupported (or pair `[self]` with synchronous `capabilities()` and narrow G6), and treat `request()` failure the same as `query()` failure.

- **F9 [major]** — Overclaimed or unprovable guarantees in named lanes ([CONTRACT-v2.md §3, §5](docs/CONTRACT-v2.md#L130-L310)):
  - **G1**: omits "per namespace" and no-fairness/starvation cross-reference.
  - **G3**: claims "however long it is hidden, throttled or frozen," but L3 only ran 8 min hidden (not frozen), [RESULTS-S3.md](research/redesign-2026-12/RESULTS-S3.md#L58) never queried H2's lock, headed Chrome/Firefox/Safari are untested, and natural memory discard/OS sleep are manual ([RESULTS-S5.md](research/redesign-2026-12/RESULTS-S5.md#L129)).
  - **G4**: crash and discard are Chromium-only (discard was forced via `chrome://discards`), and [MASTERPLAN.md §11 A8/A28](research/redesign-2026-12/MASTERPLAN.md#L614)'s fallback ("cap members watched") would violate G4 above the cap.
  - **G5**: omits that without `BroadcastChannel`, joins and role/leader changes take up to the ~60 s throttled backstop (watchers only detect death).
  - **G7**: overclaims "never moves back to an older state"—only lock-derived fields are snapshot-ordered, not message-driven `visible`/`meta`.
  - **G10**: promises "the page stays restorable" (Tabula can only promise *it* does not block bfcache; app resources like `EventSource` still can) and [RESULTS-S7.md X1(B)](research/redesign-2026-12/RESULTS-S7.md#L35-L45) tested 3 held locks with zero pending watchers.
  - **G17**: promises "`focus-request` reaches the owner's handle" on `already-open`—false without `BroadcastChannel`, across 0.5/1.0, or when the owner is bfcached/dying.
  - **G18**: L3 ([RESULTS-S6.md A35](research/redesign-2026-12/RESULTS-S6.md#L90)) only proved same-window tab focus; separate popup-window focus was inconclusive.
  - **G19**: Lane L2 cannot test `suspended` (Playwright has no bfcache), and hides [RESULTS-S7.md X2](research/redesign-2026-12/RESULTS-S7.md#L57-L61)'s finding that `channel.on` executes *during* Chrome freeze.
  - **G22**: omits that `channel`, `members`, and `focus-request` do not bridge 0.5 (`v1`) and 1.0 (`v2`).
  - *Change:* Narrow each guarantee's claim and record these limits and lane bounds in `§3` and `§5`.

---

### 3. First consumer (Thread, T1–T9)

- **F10 [blocker]** — **T1 fails for late-joining and bfcache-restored tabs** ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L45), G8, [CONSUMER-THREAD.md](research/redesign-2026-12/CONSUMER-THREAD.md#L52-L54)). Tab 1 opens workspace `W` and calls `announce({ ws: 'W' })`; Tab 2 opens later on `W`. With message-only `meta` and no specified replay protocol, Tab 2 sees Tab 1 with `meta: undefined` until Tab 1 moves. It is also unspecified whether `self.meta` updates synchronously (channel has no self-delivery) or re-announces on `restored`.
  - *Change:* Retain the last `meta` in memory per instance, reflect it immediately on `self` in `members.list()`, and automatically re-broadcast `(visible, meta)` when a new member appears in a snapshot and on `restored`.

- **F11 [blocker]** — **T4/T5 fail under default `freeze: 'keep'`, non-FIFO election, and channel-only degradation** ([CONTRACT-v2.md](docs/CONTRACT-v2.md#L34), §4, [CONSUMER-THREAD.md](research/redesign-2026-12/CONSUMER-THREAD.md#L60-L65), [stream.ts](../Threads/apps/feed/frontend/src/core/live/stream.ts#L55-L140)).
  1. Under default `freeze: 'keep'`, a frozen background leader keeps the lock while its `EventSource` stalls, starving foreground tabs. Thread needs `freeze: 'release-leader'` (which is a no-op in Firefox/Safari).
  2. When the leader closes, a newly joined tab with `lastCursor = null` can win the non-FIFO leader lock and connect with `?newest=0`, dropping events and failing T5 (and any follower joined during a quiet period also lacks the leader's `cursor`, including `caught_up` cursors).
  3. If `locks` is supported but `channel` is not, `leader.run` still elects one leader while `channel.send` returns `'unsupported'`, stranding followers.
  - *Change:* Require Thread (and recipe 1) to gate on `locks === 'supported' && channel === 'supported'`, use `freeze: 'release-leader'`, relay `caught_up` cursors, and add a cursor-sync hello on member join (or fall back to `gap`/re-anchor when a cursorless tab wins).

- **F12 [major]** — **T6 (logout) and T7 (version skew) miss bfcached/initializing tabs and form-POST teardown** ([CONSUMER-THREAD.md](research/redesign-2026-12/CONSUMER-THREAD.md#L66-L69), [shell/index.ts](../Threads/apps/feed/frontend/src/shell/index.ts#L113), [updated.ts](../Threads/apps/feed/frontend/src/shell/updated.ts#L17-L37)). Bfcached tabs close their channel (G10) and miss fire-and-forget broadcasts, returning signed-in/stale on Back. Thread's logout is a form POST whose navigation can fire `pagehide` before a deferred `send`.
  - *Change:* Document in recipes 3–4 that `restored` tabs must re-check session/schema against the server (or query live peers), and `send('logout', ...)` must run synchronously before form navigation.

---

### 4. Hidden protocol races

- **F13 [blocker]** — **Happy-path `open()` races to false `owned-unverified`** ([MASTERPLAN.md §4.6](research/redesign-2026-12/MASTERPLAN.md#L271-L278), G5, G17). Calling `window.open()` hides/blurs the opener, firing `visibilitychange` -> `query()`. If that snapshot sees the child's newly granted `view:<role>` lock before the child's `opened { token, epochId }` channel message arrives (sub-ms window, S6 A32), the opener settles `owned-unverified` on a normal open.
  - *Change:* Post `opened { token, epochId }` inside the child's grant callback before the general nudge, and defer `owned-unverified` by a short confirmation window (or wait for a `no-token` signal) when ownership transitions during an active `open()`.

- **F14 [blocker]** — **Stale `WindowProxy` focuses the wrong window** ([MASTERPLAN.md §4.6](research/redesign-2026-12/MASTERPLAN.md#L259-L261), G17, G18). Opener A opens `R` in W1; W1 releases `R` (or navigates elsewhere while staying open); Tab B claims `R`. A's next `open(R, url)` sees `R` owned (by B) and a live proxy W1, focusing W1 and returning `{ status: 'focused', owner: B, window: W1 }`.
  - *Change:* Bind each cached `WindowProxy` to the verified `owner.epochId` from `opened`; if `owner.epochId !== cached.epochId` (or `null`), drop the proxy and return `already-open`.

- **F15 [major]** — **`BroadcastChannel` fires while frozen** ([RESULTS-S7.md X2](research/redesign-2026-12/RESULTS-S7.md#L57-L61), [MASTERPLAN.md §4.2, §4.4](research/redesign-2026-12/MASTERPLAN.md#L175-L183)). In Chrome 158, nudges and app messages execute `onmessage` during freeze while timers and lock grants stall (and `query()` during freeze was never tested in S7). A nudge can trigger `query()` and emit app `on('change')` callbacks while frozen; an app calling `leader.run()` inside `channel.on` while frozen re-queues under `freeze: 'release-leader'`.
  - *Change:* Track a `frozen` flag across `freeze`/`resume`, suppress refresh and leader queueing while frozen (running one refresh on `resume`), and document that `channel.on` can run during freeze.

- **F16 [major]** — **Teardown lock release order causes transient `epochId: null` owners** ([MASTERPLAN.md §4.4](research/redesign-2026-12/MASTERPLAN.md#L206-L208), G13, [RESULTS-S6.md A32](research/redesign-2026-12/RESULTS-S6.md#L43-L54)). Releasing `t:<epochId>` before `leader`/`view:<role>` lets peers snapshot a tearing-down 1.0 tab as `{ kind: 'owned', epochId: null, self: false }` (mimicking a 0.5 tab).
  - *Change:* Require teardown (`destroy()` and `pagehide`) to resolve role and leader deferreds strictly before `t:<epochId>`.

- **F17 [major]** — **Chained remount race and unversioned registry ABI** ([MASTERPLAN.md §4.2, §4.9](research/redesign-2026-12/MASTERPLAN.md#L173-L174), [#L327-L332](research/redesign-2026-12/MASTERPLAN.md#L327-L332), G14). Rapid `t1.destroy(); t2 = createTabula(); t2.destroy(); t3 = createTabula()` races `t3` against `t1` if the registry stores only a single teardown promise—yielding two `t:` locks on one `clientId`. `globalThis[Symbol.for('tabula-js.registry')]` is also unversioned across bundled copies.
  - *Change:* Chain teardown promises per namespace in the registry, version the symbol (`tabula-js:v2:registry`), and explicitly scope snapshot `t:` parsing to `<ns>` before joining `clientId`.

- **F18 [minor]** — **Fast bfcache round-trip overlaps same registration's `task`** ([MASTERPLAN.md §4.4](research/redesign-2026-12/MASTERPLAN.md#L213-L214), G9). Because `pagehide` releases `leader` immediately without awaiting `task`, a rapid `pageshow(persisted)` can re-acquire `leader` and start a second invocation of `task` before the prior invocation's async cleanup settles.
  - *Change:* Await the prior invocation's settlement per registration before re-invoking `task` on the next grant (or document intra-registration overlap).
