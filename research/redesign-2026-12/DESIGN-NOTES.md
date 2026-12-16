# Redesign notes (draft input for the masterplan)

Status: proposals collected on 2026-12-06. Inputs: `docs/REVIEW-2026-12.md` (verdict,
defects, first plan) and `ASSUMPTIONS.md` (what must be proven). Nothing here is
decided.

## Goal

A redesign that does not need redoing: built on platform primitives, small
modules, every guarantee tested against sleep, throttling, reload, bfcache and
crashes, and every assumption backed by a browser experiment.

## Layers

| Layer | Content | Stability |
|---|---|---|
| 1. Primitives | `roles` (exclusive named views: claim, focus-or-open, release, steal), `leader`, `presence` (members, active tab), `channel` (typed messages) on one small core | Stable early, opinion-free, degrade to single-tab |
| 2. Recipes | shared server connection via leader, one notification in the active tab, deploy version skew, guarded edit in front of a server lock, logout everywhere, layout restore | Each marked experimental until a real consumer uses it; built only from public layer 1 API; copyable source |
| 3. Workspace | `createWorkspace()` composing the above with defaults, and the multi-window app design guide | Opinionated |

Optional module: `state` (HLC LWW, tombstones), outside the core.

## Principles (draft)

1. An app is a set of role windows, not one page repeated.
2. The server owns truth; tabs coordinate, they never become the database.
3. The browser decides authority; Tabula only reports it.
4. One of each: one connection, one leader, one owner per role, one notification.
5. Fail down to one tab, never to a broken app.
6. Every outcome is a value; every guarantee is tested against sleep, throttling,
   reload and bfcache.
7. Small enough to read in one sitting, easy to remove.

## Core mechanism (proposed)

- Each document holds `ns:tab:<docId>` exclusively for its life. The leader lock is
  `ns:leader`, and each role is `ns:role:<name>` taken with `ifAvailable`.
- Read model: `navigator.locks.query()`. Members are the held tab locks. The leader
  and role owners are joined to tabs through `clientId`.
- Death detection by watcher requests: each tab queues a request on every peer's
  tab lock. The grant means the peer is gone, so the watcher releases it at once and
  nudges.
- `BroadcastChannel` carries "changed, re-query" nudges, typed app messages and
  optional per-tab metadata (visibility, focus, app version). It is not a liveness
  signal.
- Re-query on: nudge, `visibilitychange`, `pageshow`, `resume`, and a slow safety
  interval.
- bfcache: release all locks on `pagehide` when `persisted` is true; on `pageshow`
  re-acquire the tab lock, then try to reclaim the role (it may be taken; the result
  is reported).
- Fencing: a random `claimId` per claim is checked locally in the holder. Remote
  requests (focus, release, send) are addressed to the holder's `clientId` and
  `claimId` as seen in `query()`; a holder ignores requests for an older claimId.
- `open(role)`:
  1. `window.open(url, role)` (a named target reuses a window this tab opened);
  2. wait until `query()` shows another document holding `ns:role:<name>`, or a
     timeout;
  3. return a result union: `opened`, `focused`, `blocked`, `timeout`.
- Teardown: one `AbortController` per workspace lifetime. Its signal goes to every
  listener, lock request and timer; `destroy()` and the bfcache suspend abort it.
  Every async continuation checks it.
- Events: a native `EventTarget`, so a throwing app listener does not stop core
  handling.
- Errors: every error has a stable `code`.
- Capability policy: if Web Locks or `BroadcastChannel` are missing, run as a
  single tab with `capabilities` reported; never throw at creation.
- Testing: an internal `Runtime` seam (clock, timers, locks with `query`, channel,
  lifecycle events, `window.open`); `/testing` is the real core on an in-memory
  runtime.
- Nothing in localStorage. sessionStorage only if a feature needs an id that
  survives reload (open question D-B).

## Platform features by layer

**Core:**
- Web Locks: `request`, `ifAvailable`, `steal`, `signal`, `query`.
- `BroadcastChannel`, `AbortController` / `AbortSignal` (including `timeout`),
  `EventTarget` / `CustomEvent`.
- Page lifecycle: `pagehide` / `pageshow` (`persisted`), `visibilitychange`,
  `freeze` / `resume`, `document.wasDiscarded`.
- `crypto.randomUUID`, `structuredClone`, and an optional `Symbol.dispose`.

**Recipes:**
- Notification `tag`.
- `window.open` named targets.
- PWA `launch_handler` (`focus-existing`).
- Service worker `clients.matchAll` and `WindowClient.focus`.
- Cookie Store `change` events.
- Window Management `getScreenDetails`.
- Document Picture-in-Picture.

**Diagnostics:** `notRestoredReasons`.

**Rejected for the core:**
- SharedWorker: not stable on Android, and needs a worker URL.
- localStorage.
- Idle Detection.

## Known risks

- `clientId` semantics are not defined in plain words by the spec; behaviour per
  engine must be measured (A1, A2, A14).
- Chromium is moving to evict cached pages that hold locks; releasing on `pagehide`
  is the mitigation (A4, A5).
- Watchers are O(N squared) pending requests (A8 measures `query()` cost; the
  number of requests is bounded by `MAX_PRESENCE_PEERS`).
- Hidden-tab throttling and frozen pages (A6, A7) decide whether nudges and
  re-queries arrive late or never.
- Real Safari is untested until the owner enables remote automation.
