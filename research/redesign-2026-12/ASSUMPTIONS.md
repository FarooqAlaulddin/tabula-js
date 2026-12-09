# Redesign assumption register

Every load-bearing assumption of the proposed Tabula redesign, with the experiment
that confirms or kills it. Results are recorded in `RESULTS.md` next to this file,
one section per assumption ID, with engine, version, raw observation and verdict
(HOLDS, FAILS, PARTIAL, UNTESTABLE-HERE).

Engines:
- Playwright Chromium, Firefox and WebKit (installed).
- Real Google Chrome (`channel: 'chrome'`, /Applications/Google Chrome.app).
- Real Firefox (/Applications/Firefox.app, only where Playwright Firefox is not
  representative).
- Real Safari 27.2 needs "Allow remote automation" enabled by the owner; until
  then, Safari is UNTESTABLE-HERE and WebKit results are labelled as WebKit only.

Each experiment runs over HTTPS or `http://localhost` (a secure context), in
separate pages of one browser context (same profile = same lock manager).

## Core read model (Web Locks)

- **A1. `navigator.locks.query()` reports `held` and `pending` with `name`, `mode`
  and `clientId`.**
  - Experiment: page A holds `x`, page B waits on `x`, page C queries.
  - Holds if C sees one held entry and one pending entry for `x`, each with a
    non-empty `clientId`.
- **A2. One document reports one `clientId` for all its locks.** Different
  documents (tabs) report different ids, and a reload gets a new id.
  - Experiment: A holds `a1` and `a2`; B holds `b1`; reload A; query before and
    after.
  - Holds if `a1` and `a2` share an id, `b1` differs, and A's id changes after the
    reload.
- **A3. Watcher death detection.** A pending request for a peer's lock is granted
  promptly after that peer goes away.
  - Experiment: B holds `tab:B`; A requests `tab:B` (waiting). B then goes away
    each way: (a) `page.close()`, (b) navigation to another origin, (c) navigation
    within the origin, (d) renderer crash (Chromium: `page.goto('chrome://crash')`
    or CDP `Page.crash`), (e) `window.close()` from script.
  - Record grant latency (ms) for each.
  - Holds if every case grants within 1000 ms.
- **A4. Locks and the back/forward cache.**
  - Experiment, per engine: a page that (i) holds a lock, (ii) has a waiting lock
    request, (iii) has an open `BroadcastChannel`, (iv) has none of these. Navigate
    away within the origin and back.
  - Record `pageshow.persisted`, and in Chromium
    `performance.getEntriesByType('navigation')[0].notRestoredReasons`.
  - Repeat (i) and (ii) with the page releasing its locks on `pagehide` (when
    `persisted` is true) and requesting again on `pageshow`.
  - Holds (for the design) if releasing on `pagehide` restores bfcache
    eligibility in every engine where (iv) is eligible.
- **A5. What a page in the bfcache does to its locks.**
  - Experiment: a page holding `x` enters the bfcache without releasing it. Does
    another page's waiting request for `x` get granted (lock released or page
    evicted), and how fast?
  - Result informs whether a cached page can block a role.
- **A6. Hidden-tab timer throttling.**
  - Experiment, in real Chrome headed: page H runs `setInterval(1500)` and records
    gaps between ticks. It is hidden by bringing another tab of the same window to
    the front, for at least 7 minutes. Run variants: H plain; H holding a Web Lock;
    H with a pending lock request; H with an open `BroadcastChannel` receiving one
    message every 2 s.
  - Record the maximum tick gap after minute 5.
  - Also record: is a `BroadcastChannel` message delivered to H promptly while
    throttled (latency from post to `onmessage`)?
  - Repeat a shorter variant in Firefox and WebKit if feasible.
  - Confirms or refutes defect M1 and tells whether nudges reach hidden tabs.
- **A7. Frozen pages.**
  - Experiment, Chromium CDP `Page.setWebLifecycleState({ state: 'frozen' })`:
    does the frozen page keep its held locks (no false death)? Are
    `BroadcastChannel` messages sent while it is frozen delivered on resume, and in
    order?
  - Holds if locks stay held and messages arrive on resume.
- **A8. `query()` cost.**
  - Experiment: 20 pages, each holding 3 locks, plus 20 pending requests; time 100
    sequential `query()` calls from one page.
  - Holds if p95 is under 5 ms.
- **A13. `steal`.**
  - Experiment: A holds `x`; B requests `x` with `{ steal: true }`.
  - Holds if B is granted immediately and A's held-lock promise rejects with
    `AbortError`, so A can observe that it lost the role.
- **A14. `LockInfo.clientId` equals the service worker `Client.id`** of the same
  page.
  - Experiment: register a service worker, hold a lock, compare
    `query().held[i].clientId` with the id from `clients.matchAll()` posted back to
    the page.
- **A15. Leader handover latency.**
  - Experiment: five pages queue on `leader`; close the holder; measure time until
    the next callback runs.
- **A19. Fairness or order of lock grants.** Is the next leader the oldest waiter
  (FIFO) in each engine? (Informational; the contract must not promise it if it
  differs.)

## Platform building blocks

- **A9. `EventTarget` listener isolation.**
  - Experiment: three listeners on one `EventTarget` event, the second throws.
  - Holds if the third runs, `dispatchEvent` returns normally, and the error
    reaches `window.onerror` / `reportError`.
- **A10. `AbortSignal` teardown.**
  - Experiment: one controller's signal passed to `addEventListener`, to a pending
    `navigator.locks.request`, and to `AbortSignal.any` with a timeout; then abort.
  - Holds if the listeners are removed, the pending request rejects with
    `AbortError` without being granted, and a lock already granted is not affected
    (documents what abort does and does not do).
- **A11. `window.open` named targets.**
  - Experiment: (a) page A opens `url` with target `ledger`, then calls
    `window.open('', 'ledger')` again: same window (no new tab)? (b) the user opens
    the ledger in an independent tab (`context.newPage()`), then A calls
    `window.open(url, 'ledger')`: reused or new? (c) with `noopener`: reused? (d)
    two `window.open` calls in one click: is the second blocked?
- **A12. `BroadcastChannel` delivery.**
  - Experiment: per-sender order is preserved, delivery to five pages with
    latency, and whether a page in the bfcache receives (or is evicted by)
    messages.

## Added after Codex round 1

- **A20. Watcher integrity.**
  - A watcher granted a dead peer's tab lock briefly holds that identity, which can
    show as a phantom member.
  - Experiment, exclusive watchers versus `mode: 'shared'` watchers:
    1. three pages watch B;
    2. close B;
    3. query from C during the grant window;
    4. freeze watcher A via CDP before B closes, and check that other watchers are
       still granted and that A does not block anything;
    5. restore B through bfcache while watchers are queued on its name.
  - Holds if a filter (exclusive holder equals the owner's `clientId`, or watchers
    use shared mode) never reports a phantom and never blocks.
- **A21. Revocation versus app effects.**
  - Steal a role from a frozen holder that has an in-flight `fetch` to a test
    endpoint, then resume it. Record whether the old callback keeps running and
    whether its effect still lands after the steal.
  - Establishes that local fencing cannot stop already-started effects, so the
    contract must say so or require server fencing.
- **A22. Coordination domains.** Lock visibility, `BroadcastChannel` reach and
  named-target reuse across:
  - two windows of one persistent profile (`launchPersistentContext`, then a second
    window);
  - two separate contexts (separate profiles or private sessions);
  - a COOP `same-origin` page opening another;
  - an installed-app window if automatable (otherwise UNTESTABLE-HERE).
- **A23. Real resource interventions.** Chromium memory discard
  (`chrome://discards`, or CDP `Page.setWebLifecycleState`, which only freezes)
  and OS suspend are not covered by CDP freeze. Record what can be automated; the
  rest goes to the manual checklist.
- **A24. Degraded participants.** One page with `navigator.locks` deleted
  (simulating no support) next to a normal page: neither may silently claim the
  same role. Verifies the capability policy design.
- **A25. Two bundled copies in one document.** Two copies of the core module
  loaded in one page with the same namespace: a `Symbol.for` guard on
  `globalThis` must detect it.

New defects found by Codex round 1 (verified in code, 2026-12-06):

- **N1.** State getters return stored object references, so mutating a returned
  value changes local state with no operation and no broadcast.
- **N2.** Key-cap admission depends on arrival order, so peers can permanently
  disagree on which keys exist.
- **N3.** `releaseLocal()` calls `releaseLock()` last; a throw earlier (storage,
  channel) skips the release and terminal cleanup swallows it.

## Added after Gemini round 1

- **A26. User activation survives the awaits before `window.open`.** Inside a
  click handler, call `window.open` (a) synchronously, (b) after
  `await Promise.resolve()`, (c) after `await navigator.locks.query()`, (d) after
  a 1.5 s and a 6 s delay. Record popup success or `null` per engine. Today's
  `open()` already crosses an async boundary before `window.open`.
- **A27. Release-then-nudge ordering.** A holds a lock, releases it and posts a
  nudge (1) straight after resolving the callback, (2) in the outer
  `request()` promise's `finally`. B runs `query()` in `onmessage`. 200 runs per
  engine; count reads that still show the lock held.
- **A28. Watcher cost at scale.** 20 pages, all-pairs watchers (380 pending), in
  exclusive and in shared mode, versus a ring where each page watches only its
  successor. Measure `query()` p95, memory, and death-detection latency on the
  survivors when one page crashes while another watcher is frozen.
- **A29. Steal against a frozen holder.** A holds `x` and runs a 100 ms timer;
  freeze A; B steals. Is B granted at once? On resume, does any A timer tick run
  before A observes the `AbortError`?
- **A30. `clientId` across bfcache restore** (same id before `pagehide` and after
  `pageshow`?) and **cross-window `focus()` efficacy** (a page asked over
  `BroadcastChannel` to `window.focus()`: does it become focused, same window and
  separate windows, opener-created and independent).

New defects found by Gemini round 1 (verified in code, 2026-12-06):

- **N4.** `getTabId()` uses the un-namespaced `tabula:tab-id` sessionStorage key,
  so two namespaces in one tab share and repair each other's tab id.
- **N5.** `tabs.current()`, `tabs.list()` and `views.get()` return live internal
  `TabMeta` objects that callers can mutate.
- **N6.** `Channel.send()` silently does nothing after close and still returns a
  message.
- **N7.** `open()` calls `window.open` inside `runWhenReady(async ...)`, after at
  least one microtask and possibly after initialization; user activation may be
  lost (A26 decides how badly).

## Results already in (2026-12-06)

- **S1 (`RESULTS-S1.md`).** A1, A3, A8, A9, A10, A13, A15 and A19 hold in
  Chromium 145, Firefox 146, WebKit 26 and real Chrome 158. Notes:
  - **A2 is PARTIAL.** Rerun by the lead and confirmed: in real Chrome 158 a
    document's `clientId` survives reload and same-origin navigation and changes
    only on cross-origin navigation. Playwright's Chromium 145 behaves like
    Firefox and WebKit, giving a new id each time.
    - Consequence: `clientId` is a join key inside one snapshot, never an
      identity over time. Document identity must be a random id held in the
      tab lock name.
  - **A14 FAILS in Chromium.** The lock `clientId` is not the service worker
    `Client.id`, so locks cannot be joined to service worker clients.
  - **A10.** A timeout signal rejects with `TimeoutError`, not `AbortError`.
  - **A3 caveat.** No crash API exists for Firefox or WebKit, so renderer crash
    was covered in Chromium only.
  - All runs were headless.

- **S2 (`RESULTS-S2.md`).** Lead-reviewed. bfcache could be measured only in
  Chromium 145 headed and real Chrome 158 headless; Playwright Firefox and WebKit
  never cache the control page (UNTESTABLE-HERE).
  - **A5 FAILS in Chrome 158.** A cached page keeps a held lock and blocks a
    waiter indefinitely, until some page calls `query()`; the page is then
    evicted (`weblocks-contention`) and the waiter is granted in about 0.5 s.
    In Chromium 145 a lock holder is never cached (reason `lock`). Engines
    disagree, so the design must release locks on `pagehide` when `persisted`.
  - **A4 PARTIAL.** Releasing on `pagehide` restores eligibility in Chromium 145.
  - **A12 bfcache.** Any `BroadcastChannel` message arriving at a cached page
    evicts it (`broadcastchannel-message`); there is no buffering. Nudges would
    evict cached peers, so a cached page must close its channel on `pagehide`
    and reopen it on `pageshow`.
  - **A12 ordering HOLDS** in all four engines: 2000 messages to 5 receivers,
    none out of order, missing or duplicated.
  - **A7 HOLDS.** A 5 s CDP freeze keeps the held lock; messages sent while
    frozen arrive on resume, in order.
  - **A11 (a)-(c) HOLD identically in all four engines.** A named target is
    reused only for a window this page opened. An independent tab named
    `ledger` is never reused. `noopener` returns `null` and always opens new.
    (d) is untested for real users (Playwright relaxes popup blocking).

- **S3 (`RESULTS-S3.md`).** Real Chrome 158 `--headless=new` driven over raw
  CDP for 8 minutes. Playwright-driven pages never report `hidden` because
  Playwright turns on focus emulation, so Playwright cannot test hidden-tab
  behaviour.
  - **A6: M1 reproduces with default settings.** After minute 5, a
    `setInterval(1500)` in a hidden page ticked at gaps of 34 s and 60 s.
    Holding a lock or a pending lock request did not exempt the page.
  - `BroadcastChannel` delivered all 240 messages to throttled hidden pages,
    with p95 latency of 1 ms. Nudges reach hidden tabs; timers do not run on
    time.
  - **Not covered:** headed Chrome was DEFERRED. Firefox and WebKit headless
    never became hidden, so those runs are invalid.

- **S5 (`RESULTS-S5.md`).** Real Chrome 158 headless over raw CDP, plus Playwright
  engines. Playwright engines relax popup blocking, so only real Chrome counts for
  A26.
  - **A26 HOLDS in Chrome 158.** A popup opens synchronously, or after
    `Promise.resolve()`, `locks.query()`, `locks.request(ifAvailable)` or a
    1.5 s timer. It is blocked after 6 s, when activation expires (about 5 s).
    Real Firefox and Safari are MANUAL.
  - **A22 HOLDS.** The coordination domain is the browser profile. Locks,
    `query()` and `BroadcastChannel` reach across windows, persistent contexts and
    COOP. Separate profiles or private sessions share nothing, and each grants
    the same lock. COOP only cuts `opener` and named-target reuse.
  - **A24 HOLDS.** A "claim always succeeds" fallback produced two owners of one
    role in every engine; reporting `unsupported` produced one.
    `navigator.locks` is missing on insecure LAN http. In a sandboxed
    opaque-origin iframe it exists, but `query` and `request` throw
    `SecurityError`.
  - **A25 HOLDS within one realm.** A `Symbol.for` registry on `globalThis`
    catches a second bundled copy. A same-origin iframe has its own registry and
    its own `clientId`, so it is a separate participant.
  - **A30 (focus) FAILS for same-window tabs.** A tab asked over
    `BroadcastChannel` to call `window.focus()` does not come forward, whether
    it was opened by the asker or not. Separate windows are DEFERRED-HEADED.
  - **A23 PARTIAL.** A forced discard (via `chrome://discards`) released the lock:
    the peer's watcher was granted in 14-17 ms, and `wasDiscarded` read true after
    reactivation. Chrome lists "holding a Web Lock" as a reason not to discard a
    tab on its own, so natural discards of lock holders should be rare. Real
    memory-pressure discard and OS suspend are MANUAL.

- **S4 (`RESULTS-S4.md`).**
  - **CDP freeze is a no-op in headless Chromium.** Lead-verified with a separate
    script: ticks kept running during a "freeze" (20 ticks of 50 ms in 1 s) and
    no `freeze` or `resume` event fired.
    - So S2's A7 verdict and the repo's `e2e/tests/chromium-lifecycle.spec.ts` (removed 2026-12-07)
      (cited by `docs/BEHAVIOR.md` as automated freeze evidence) do not prove
      freezing. A real freeze is DEFERRED-HEADED.
    - S4 used `Debugger.pause` as a stand-in for a stalled page.
  - **A20 PARTIAL. Use shared watchers.**
    - Phantom holders appear with exclusive watchers.
    - Shared watchers plus an "exclusive holders only" filter gave 0 phantoms in
      80 of 80 runs.
    - A stalled shared watcher blocks only a new exclusive owner of the same
      name. So a page restored from bfcache must take a fresh tab-lock name.
  - **A21 HOLDS.** It confirms the limit: a holder whose lock was stolen still
    ran the code after its `await fetch`, and its next request reached the
    server. Local fencing cannot stop effects that are already under way.
  - **A27.** Sending the nudge in the outer `request()` promise's `then` was
    stale 0 times in 800. Other orderings were occasionally stale.
    - **Narrowed for WebKit (2026-12-07).** The ported e2e suite found Playwright
      WebKit stale 3 times in 300 with that ordering: the request settles before
      `query()` stops listing the lock. The core now re-reads while its own snapshot
      lists a lock it released and nudges again once none does (G5); 300 of 300
      after the fix. Real Safari is lane 4.
  - **A28.**
    - `query()` with 380 pending requests stays under 1 ms at p95.
    - Detection: 1-10 ms on close; about 250 ms on a Chrome 158 crash.
    - With one page stalled, all-pairs exclusive watchers blinded 18 of 19
      survivors. Shared watchers and the ring held.
  - **A29 PARTIAL.** A steal is granted within 1 ms. On resume, the stolen holder
    ran one timer tick before it saw the `AbortError`.
  - **A30 (first half) HOLDS.** `clientId` is unchanged across a bfcache restore.
  - **A5 isolated:** `query()` from any page evicts a cached lock holder
    (`weblocks-contention`). The waiter is then granted about 10 ms later.
  - **Not resolved:** same-origin navigation gave a new `clientId` here (S1 saw
    the id kept). Either way, `clientId` is only a join key inside one snapshot.

- **S6 (`RESULTS-S6.md`).**
  - **A31 PARTIAL.**
    - Names up to 512 characters containing `:`, `/`, unicode and JSON
      round-trip exactly in all four engines.
    - WebKit rejects names over 1024 characters.
    - Chromium returns "" for a lone surrogate.
    - A leading `-` is rejected everywhere.
    - Rule: names are built from encoded ASCII and kept under 512 characters.
  - **A32 HOLDS as a bounded transient.**
    - "Role held, marker not yet" appears in almost every claim, for under 1 ms.
    - Releasing the marker before the role gave 0 "marker without role"
      snapshots; the reverse order gave 5-222.
    - The `clientId` join never mismatched.
  - **A33 HOLDS.** Two instances in one document share a `clientId` and differ
    only by lock name.
  - **A34 HOLDS.** 0 out-of-order `query()` resolutions in 1000 trials per
    engine.
  - **A35 PARTIAL** (real Chrome 158 headless):
    - **Works:** focus through the opener's `WindowProxy.focus()` inside a
      genuine click.
    - **Fails:** the same call without a click.
    - **Fails:** service worker `WindowClient.focus()` outside a notification
      click (`InvalidAccessError`).
    - **Deferred:** a notification click is DEFERRED-HEADED.
  - **A36 HOLDS.** `window.open('', name)` reaches the same window after the
    opener reloads or navigates.
  - Also resolved: CDP freeze works in real Chrome on a hidden page driven over
    raw CDP (S5 A23: `freeze` and `resume` fire, the lock stays held). It is a
    no-op only on pages Playwright keeps visible, so the repo's Playwright
    freeze tests still prove nothing.

- **S7 (`RESULTS-S7.md`).** Real Chrome 158 headless over raw CDP, hidden tabs.
  - Precondition: a `freeze` event plus zero ticks.
  - **X1(A) HOLDS.** A lock released inside the `freeze` listener reached the
    waiter in 0-1 ms, before resume. The same happened with its nudge
    (25 of 25).
  - **X1(B) HOLDS.** With `t:`, `l` and `r/x` released on `pagehide`, the waiter
    was granted in 3-9 ms. The page was still restored from bfcache, with
    `notRestoredReasons` null (20 of 20).
    - Without release, the page was cached and the waiter was never granted.
  - **X2 PARTIAL.** A frozen page's shared watcher shows as held in `query()`, and
    its grant callback runs only at resume. `BroadcastChannel` messages were
    handled even during the freeze, in order (20 of 20).

## Design-level assumptions to challenge (reasoning plus the evidence above)

- **D-A. Membership can be derived from locks alone**, without heartbeats, in
  every engine (from A1–A3, A5–A7).
- **D-B. Per-tab identity can be per document** (new id on reload). Does any
  feature need an id that survives reload? Today the contract preserves `tabId`
  across reload via sessionStorage; duplicated tabs copy sessionStorage.
- **D-C. Fencing can be local** (random `claimId` checked inside the holder),
  without a stored generation counter.
- **D-D. `open()` can be "wait until another page holds `view:X`"**, with no
  intent record, including when two tabs open the same role at once.
- **D-E. Shared state is separable** from roles, leader and presence without
  losing the late-join guarantee.
- **D-F. The browser floor can follow Baseline Widely Available** without excluding
  the target users (desktop, current browsers).
