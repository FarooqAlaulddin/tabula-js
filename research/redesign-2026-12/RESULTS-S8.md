# RESULTS-S8: real Firefox over WebDriver BiDi, bfcache with locks, popup activation, lifecycle, unloading, clientId

- **Engine:** real Firefox **161.0.1** (`/Applications/Firefox.app`), macOS (Darwin 27.2), headless (`--headless`, plus `MOZ_HEADLESS=1`), fresh temporary profile per experiment run.
- **Date:** 2026-12-06. **Protocol:** raw WebDriver BiDi over the global `WebSocket` (`session.new`, `browsingContext.create/navigate/traverseHistory/activate/close/getTree`, `script.evaluate` with `awaitPromise` and `userActivation`). No Playwright.
- **Harness:** `spikes/s8-firefox-bidi/{lib,server,run,digest}.mjs`. HTTP server `node:http` on `127.0.0.1:5410`; Firefox BiDi port `5419`. Raw per-trial JSON (full page event logs, `Date.now()` on one clock) in `out/*.json`; counts in `out/digest.md`.
- **Rerun:** `cd research/redesign-2026-12/spikes/s8-firefox-bidi && ./rerun.sh` (runs every experiment in both configs below, then the digest). One experiment: `node run.mjs x1` (ids: `x1,x1b,x1c,iso,x2,x3,x4`); `S8_BLOCKER=1` selects the second config; `S8_TRIALS=n` shrinks trial counts for a smoke run.
- **Two configs.** `default`: Firefox's own remote agent applies its "recommended" automation prefs, which **turn the popup blocker off** (observed: `window.open` with no user activation returns a window, 5/5). `blockeron`: `user.js` forces `dom.disable_open_during_load = true` (observed: the same call returns `null`, 5/5). X2 verdicts use `blockeron`. All other experiments gave identical results in both configs.
- **Install note.** `firefox --version` said 158.0.1 at the start. My first launches with a fresh profile triggered Firefox's own updater (161.0, then 161.0.1; `Info.plist` changed). The harness now writes `app.update.*=false` to every temporary profile. All reported runs are 161.0.1. Earlier smoke runs on 161.0 are discarded.
- **Cleanup:** Firefox was closed with `browser.close` (fallback: kill of its own process group, then `pkill` on its unique profile path), servers closed, temporary profiles removed. After the last run no Firefox process and nothing listening on 5410-5419.
- **Precondition rule:** every bfcache trial asserts its own precondition (`pageshow.persisted === true` on return, same `document` identity, exactly one `load`). Trials that fail it are reported as "not cached" and nothing about restore is claimed from them.

## Finding first: in Firefox, holding or waiting for a Web Lock blocks the bfcache, and releasing on `pagehide` is too late

Isolation run (`iso`, 5 trials per row, A hidden-behind nothing: foreground tab, navigate same-origin and `traverseHistory(-1)`), identical in both configs:

| page A state at navigation | cached on return (persisted true, same document) |
|---|---|
| no locks, no channel | 5/5 |
| open `BroadcastChannel` only | **5/5** (a channel alone does not block) |
| 3 exclusive locks held, no channel | **0/5** |
| 1 pending lock request, nothing held | **0/5** |
| locks + channel, released on `beforeunload` | 0/5 |
| locks + channel, released on `pagehide` | 0/5 |
| locks + channel, released on `visibilitychange` (hidden) | 0/5 |
| locks + channel, never released | 0/5 |
| locks + channel, released by the page **before navigation starts** (X1c) | **10/10** (and 10/10 in the second config) |

So Firefox decides eligibility before `pagehide`/`beforeunload` run; only locks released before the navigation begins (not knowable by a page in real use) keep the page cacheable.

## X1: bfcache, release on `pagehide` (10 trials per config; A holds 3 locks + a channel, B waits on `leader`)

| metric | default | blockeron |
|---|---|---|
| `pagehide.persisted === true` | 0/10 | 0/10 |
| A restored from bfcache (`pageshow.persisted`, same document, 1 load) | **0/10 (precondition not met)** | **0/10 (precondition not met)** |
| A reloaded as a new document (2 `load` events) | 10/10 | 10/10 |
| B granted | 10/10 | 10/10 |
| B grant, ms after A's `pagehide` | 0 to 1 | 0 to 1 |
| B grant, ms after navigation start | 4 to 29 | 4 to 15 |
| A `query()` after return | new document: 3 locks re-requested, `leader` pending behind B | same |

A was never cached, so "A's `query()` after restore" cannot be answered; the page unloaded and its locks died with it. B is granted within 0 to 2 ms of `pagehide` through teardown, not through the page's own release.

## X1b: control, no release (10 trials per config)

| metric | default | blockeron |
|---|---|---|
| A cached (`persisted` on return) | **0/10** | **0/10** |
| B ever granted while A "in cache" | not measurable: A is never in cache; B was granted 10/10, 0 to 2 ms after A's `pagehide`, i.e. before the 3 s wait started | 10/10, 0 to 1 ms |
| B `query()` during the 3 s wait (at 1 s, 2 s, 3 s) | `leader` held by B itself, A's locks gone | same |

The A5 hazard (a cached holder blocking peers for ever, seen in Chrome in S7) cannot occur in Firefox 161.0.1 for a page that holds a lock: the page is not cached, so the locks are released at unload.

## X1c (extra): release before navigation, channel closed too (10 trials per config)

Harness calls `releaseAll()` (all deferreds resolved, channel closed), waits for 3 `released` events, then navigates. On `pageshow(persisted)` the page re-requests all three.

| metric | default | blockeron |
|---|---|---|
| `pagehide.persisted === true` | 10/10 | 10/10 |
| restored from bfcache (same document, 1 load) | **10/10** | **10/10** |
| B granted (before navigation, by the pre-release; grant times in the JSON are negative against `pagehide` for that reason) | 10/10 | 10/10 |
| A `query()` on restore, before re-request | held: only B's `leader`; pending: none (10/10) | same |
| A after re-request | `t:` and `view:x` granted, `leader` pending behind B | same |

## X2: popup activation (5 trials each, new opener tab per trial, `userActivation` via BiDi `script.evaluate`)

Counts are "window returned (non-null) / new browsing context appeared / `navigator.userActivation.isActive` true at the call".

| variant | default (blocker off) | blockeron (blocker on) |
|---|---|---|
| (a) sync, activation true | 5 / 5 / 5 | **5 / 5 / 5** |
| (b) after `await navigator.locks.query()`, activation true | 5 / 5 / 5 | **5 / 5 / 5** |
| (c) after 1.5 s timer, activation true | 5 / 5 / 5 | **5 / 5 / 5** |
| (e) extra: after 6 s timer, activation true | 5 / 5 / 0 | **0 / 0 / 0 (blocked)** |
| (d) sync, activation false | 5 / 5 / 0 | **0 / 0 / 0 (blocked)** |

With the blocker on, activation survives the lock query and a 1.5 s delay and expires before 6 s (`isActive` false), as in Chrome. Caveat: the activation is the one BiDi synthesises for the evaluated script, not a real click.

## X3: lifecycle events and hidden tabs (5 trials per config, two tabs switched with `browsingContext.activate`)

| metric | default | blockeron |
|---|---|---|
| `'onfreeze' in document`, `'onresume' in document` | false, false | false, false |
| `typeof document.onfreeze` / `onresume` | undefined / undefined | undefined / undefined |
| `freeze` or `resume` event fired in any trial | 0/5 | 0/5 |
| background tab `document.hidden === true` | 5/5 | 5/5 |
| `visibilitychange` to hidden fired | 5/5 | 5/5 |
| foreground tab `visibilityState === 'visible'` | 5/5 | 5/5 |
| hidden tab `setInterval(50)` ticks in ~2.5 s | 2 (unthrottled would be ~50) | 2 |

The Page Lifecycle `freeze`/`resume` events and handlers do not exist in Firefox 161.0.1. Hidden tabs are timer-throttled to about one tick per second, so a hidden holder cannot run a heartbeat faster than that.

## X4: tab unloading: NOT MEASURED (cannot be driven over BiDi)

| attempt | result |
|---|---|
| `browsingContext.navigate` to `about:unloads` | refused: `unsupported operation: Navigation to "about:unloads" is not allowed in this context` |
| `location.href = 'about:unloads'` from page script | silently ignored; URL stayed on the page |
| `window.open('about:unloads')` with user activation | `Access to 'about:unloads' from script denied` |
| `browsingContext.discard`, `browsingContext.unload`, `browser.discardTab`, `moz:browsingContext.discard` | `unknown command` (none exist) |

BiDi has no way to unload or discard a tab and cannot load privileged `about:` pages, so no lock-holder was unloaded. The waiter-grant speed after an unload is untested. The only protocol that reaches chrome-privileged code in Firefox is Marionette (chrome context, `gBrowser.discardBrowser`), which is outside this spike's BiDi-only rule; it is the path for a follow-up if wanted.

## X5: `clientId` across navigation and bfcache restore

| measure | result |
|---|---|
| A's 3 locks in one document share one `clientId` | 60/60 trials (all configs and modes) |
| A's `clientId` differs from B's (two tabs) | 60/60 |
| across a bfcache restore (X1c, same document) | **same id 20/20** (10 per config) |
| across a same-origin navigation away and back that is not restored (X1 and X1b, new document) | **different id 40/40** |

## Verdicts

- **A4, Firefox: FAILS.** Releasing on `pagehide` does not restore bfcache eligibility (0/10 in X1, 0/5 in the isolation run for `pagehide`, `beforeunload` and hidden-visibility releases). Any held lock or pending request makes the page ineligible; an open `BroadcastChannel` alone does not. Eligibility returns only if locks are released before navigation starts (10/10), which a page cannot arrange in general. The `persisted`-gated release path in the design is never reached in Firefox for lock-holding pages.
- **A5 (cached holder blocks peers), Firefox: NOT MEASURED, and moot.** A lock holder is never cached here; in the control the peer was granted 0 to 2 ms after `pagehide` because the page was torn down.
- **A26, Firefox: HOLDS (BiDi-synthesised activation).** With the popup blocker on: a popup opens synchronously, after `locks.query()` and after 1.5 s (5/5 each); it is blocked after 6 s and with no activation (5/5 each). Not tested with a real click. The remote agent's default prefs disable the blocker, so a BiDi harness must force `dom.disable_open_during_load` back on or it will report false passes.
- **A23-like unloading, Firefox: NOT MEASURED.** BiDi cannot reach `about:unloads` or any discard command; Marionette would be needed.
- **Freeze absence, Firefox: HOLDS.** No `onfreeze`/`onresume`, no `freeze`/`resume` events. Background tabs report `hidden === true` and fire `visibilitychange` (5/5), with timers throttled to about 1 per second.
- **A2, Firefox: HOLDS.** One document, one `clientId` for all its locks (60/60); different tabs differ (60/60); a new document gets a new id (40/40). `clientId` is a join key inside one `query()` snapshot, not an identity over time.
- **A30 first half (clientId across bfcache restore), Firefox: PARTIAL.** Unchanged across a restore (20/20) but a restore only happens when the page holds no locks at navigation time (X1c); for a lock-holding page there is no restore to observe. A30 focus half: NOT MEASURED.
