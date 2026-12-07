# RESULTS S5 - platform behaviour (A22, A23, A24, A25, A26, A30 second half)

Date 2026-12-06. Everything ran HEADLESS. No headed browser was launched. Raw data: `spikes/s5-platform/out/*.json`. Scripts: `spikes/s5-platform/`.

## Setup

- Server: `spikes/s5-platform/server.mjs`, node:http on 127.0.0.1:5305 and 5306 (`?coop=1` adds `Cross-Origin-Opener-Policy: same-origin`). For the insecure-origin check only, 5306 was temporarily bound to this Mac's LAN IP (<lan-ip>, static test pages only) and then restarted on loopback.
- Drivers (`lib.mjs`): Playwright 1.58.2 (`@playwright/test`) headless for chromium, firefox, webkit; and real Google Chrome driven over raw CDP with `--headless=new`, a temp profile and `--remote-debugging-port=0` (same approach as S3). Real Chrome got real input via `Input.dispatchMouseEvent`; Playwright via `page.mouse.click`.
- Versions: Chromium 145.0.7632.6 (Playwright build), Firefox 146.0.1, WebKit 26.0, real Chrome 158.0.8127.108 (UA `HeadlessChrome/158`). Node v22.23.5. Firefox/WebKit are Playwright builds, not release browsers.
- "popup blocking relaxed?" was measured per engine by calling `window.open` with no gesture first (see A26): relaxed in all three Playwright engines, NOT relaxed in real Chrome.

## A26. User activation survives awaits before window.open

Genuine click on a button; handler runs the await variant, then `window.open('/blank.html')`. 3 repetitions per cell, each on a fresh page. Cell = popups that actually opened / attempts. `act@open` is `navigator.userActivation.isActive` read right before the open.

| engine | popup blocking relaxed? (no-gesture `window.open`) | a sync | b `await Promise.resolve()` | c `await locks.query()` | d 1.5 s timer | e 6 s timer | f `await locks.request(ifAvailable)` |
|---|---|---|---|---|---|---|---|
| real Chrome 158 | NO: returned `null`, no page (with `userGesture:true` eval: window) | 3/3 | 3/3 | 3/3 (9-18 ms) | 3/3 (act=true) | **0/3, returned `null`** (act=false) | 3/3 (5-6 ms) |
| chromium 145 (PW) | YES: opened | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 (act=false; invalid, relaxed) | 3/3 |
| firefox 146 (PW) | YES: opened | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 (act=false; invalid, relaxed) | 3/3 |
| webkit 26 (PW) | YES: opened | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 (act=false; invalid, relaxed) | 3/3 |

Verdict A26: **HOLDS for Chrome 158 (headless, real blocking)**. `await` of microtasks, `locks.query()` and `locks.request({ifAvailable})` do not consume transient activation; the 5 s activation window (act true at 1.5 s, false at 6 s) is what blocks the open. Firefox and WebKit: activation expiry reads identically (`isActive` false at 6 s) but their real popup blocking is **MANUAL** (Playwright relaxes it, so the 6 s success there is not evidence).

Implication (N7): the current `open()` async boundary is safe only if the whole chain from click to `window.open` stays under about 5 s in Chrome. Anything that can wait on slow init (`runWhenReady`) risks `null`. Safer: call `window.open` synchronously inside the call stack of the click and navigate or fill afterwards, and document `null` as a normal outcome.

## A22. Coordination domains

Per pair: X holds exclusive lock `s5-excl`; Y tries `request(ifAvailable)`, then `query()`; X posts on a `BroadcastChannel`; X opens a named target `s5-tgt` then Y opens the same name (new page count). All four engines gave the same result for every pair type (24 rows in `out/exp2-all.json`; Firefox P4b in `out/exp2-firefox-P4b.json`).

| pair | exclusion across | `query()` shows other's lock | BroadcastChannel crosses | named target reused |
|---|---|---|---|---|
| P1 two pages, one context (all 4 engines; real Chrome also two windows P1b) | YES | yes | yes | no (Y opens a new window; only the opener reuses, as S2 A11) |
| P2 two separate contexts (PW `newContext`, Chrome `Target.createBrowserContext`) | **NO (lock granted to both)** | **no** | **no** | no |
| P3 `launchPersistentContext` two pages (PW; real Chrome default profile == P1/P1b) | YES | yes | yes | no |
| P4a COOP same-origin page opens COOP same-origin page | YES | yes | yes | opener re-open of same name reuses (yes); `Z.opener` kept |
| P4b COOP page opens non-COOP same-origin page | YES | yes | yes | opener re-open opens new window; `Z.opener === null`, `Z.name === ''` |
| P4c non-COOP page opens COOP same-origin page | YES | yes | yes | same as P4b |

Observations on COOP severing: `window.open()` still returned a non-null WindowProxy to the opener in all engines. Seen from the opener, the severed popup is `closed: true` (Firefox, WebKit) or throws `SecurityError` on access (Chromium and Chrome). So `w !== null` does not detect a severed opener.

Verdict A22: **HOLDS**. The coordination domain is the browser profile (storage partition) for the origin: locks, `query()` and `BroadcastChannel` cross every window and COOP boundary inside one profile and never cross profiles/contexts (private-session equivalent). COOP only breaks opener references and named-target lookup. Installed-app (PWA) window: **UNTESTABLE-HERE** (see MANUAL). Real Chrome has no separate "P3"; its default CDP context is the persistent profile.

Harness note: Playwright Firefox `page.goto` to a COOP page timed out after a COOP-severed popup had been closed (2 of 3 iterations in `ff-coop-debug.mjs`); P4b for Firefox was therefore rerun in a fresh browser (result above).

Implication: design must treat two profiles/private windows as two independent worlds (two owners of a role is correct there, not a bug), and must not rely on `opener` or on named-window lookup for discovery; discovery is lock `query()` plus `BroadcastChannel`.

## A24. Degraded participant

Toy in `site/toy.js`: `claimP1` (no `navigator.locks` -> `{status:'owner'}`), `claimP2` (no locks -> `{status:'unsupported'}`); with locks both use `request('role:editor', {ifAvailable:true})` and hold forever. Page N has `Object.defineProperty(navigator,'locks',{value:undefined})`, page L normal.

| engine | p1 N-first | p1 L-first | p2 N-first | p2 L-first |
|---|---|---|---|---|
| chromium, firefox, webkit, real Chrome | 2 owners | 2 owners | 1 owner (N `unsupported`) | 1 owner (N `unsupported`) |

Environment checks (`navigator.locks`):

| context | chromium 145 | firefox 146 | webkit 26 | real Chrome 158 |
|---|---|---|---|---|
| `http://127.0.0.1:5305` | present, works | present, works | present, works | present, works |
| insecure `http://<lan-ip>:5306` (`isSecureContext` false) | **undefined** | **undefined** | **undefined** | **undefined** |
| `<iframe sandbox="allow-scripts">` (opaque origin) | defined; `query()` and `request()` **throw SecurityError** | same | same | same |
| `<iframe sandbox="allow-scripts allow-same-origin">` | works | works | works | works |
| `data:` URL iframe | **undefined** (`isSecureContext` false) | defined; throws SecurityError | undefined | undefined |

`BroadcastChannel` constructs fine in all of these, including the insecure origin (cross-delivery with the real origin was not tested).

Verdict A24: **HOLDS**. p1 produces two simultaneous owners of `editor` in all four engines in both orders; p2 never does. Plain-HTTP LAN deployments are a real source of degraded participants (locks undefined, BroadcastChannel present).

Implication: capability detection must be `typeof navigator.locks === 'undefined'` OR a try/catch around the first `query()`/`request()` mapping `SecurityError` to the same `unsupported` outcome; the result must be reported to the caller, never turned into a claim. Do not use `BroadcastChannel` presence as a substitute for exclusion.

## A25. Two bundled copies in one document

`copy-a.js` and `copy-b.js` are byte-identical (`cmp`); each reads or creates `globalThis[Symbol.for('tabula.registry')]` (a Map keyed by namespace `app`), refuses a duplicate, otherwise registers and takes lock `tabula:doc:<random uuid>`.

| check | chromium | firefox | webkit | real Chrome |
|---|---|---|---|---|
| second copy in same page detects first | yes | yes | yes | yes |
| registry size in top document | 1 | 1 | 1 | 1 |
| same-origin iframe loads one copy: `Symbol.for` equal across realms | true | true | true | true |
| iframe `globalThis[sym]` is the parent's Map | **false** | false | false | false |
| iframe copy registers (does not see the parent's) | yes, own Map, own docId | same | same | same |
| `query()` clientIds for the two doc locks | 2 distinct | 2 distinct | 2 distinct | 2 distinct |
| iframe-realm `navigator.locks.query()` sees both doc locks | yes (2) | yes | yes | yes |

Verdict A25: **HOLDS** for the same-document case; **the guard does not cover iframes** (as expected): the Symbol is shared across realms but the property lives on each realm's `globalThis`. The iframe is a separate participant with its own `clientId`, distinguishable by the per-document random id in the lock name. Implication: the `Symbol.for` guard protects against double bundling in one realm only; an embedded same-origin frame running the library is a legitimate separate tab-like participant and the design should count it as one.

## A30 (second half). Cross-tab focus via BroadcastChannel

Real Chrome 158 `--headless=new`, raw CDP. A posts `focus-req` on a BroadcastChannel; B calls `window.focus()`. A was first activated with `Target.activateTarget`, so B starts in the background. Format `hasFocus/visibility`. Controls use `Target.activateTarget`. Data: `out/exp5.json`.

| variant | window | before (A, B) | after `focus()` on B (A, B) | control activateTarget(B) |
|---|---|---|---|---|
| V1 independent tabs | same window | true/visible, false/hidden | true/visible, **false/hidden** | A false/hidden, B true/visible |
| V3 B opened by A (`_blank`, tab) | same window | true/visible, false/hidden | true/visible, **false/hidden** | A false/hidden, B true/visible |
| V2 independent, 2 windows | separate | true/visible, true/visible | unchanged | unchanged |
| V4 B opened by A (`popup` features) | separate | true/visible, true/hidden | unchanged | unchanged |

B's handler ran every time (`bLog` length 1). In V1 and V3 B read `hasFocus() === false` and `hidden` immediately after calling `window.focus()`; in V2 and V4 it read `true` (headless windows always report focus).

Verdict: same-window tabs, B independent or opened by A: **`window.focus()` from a BroadcastChannel handler does not bring B forward (headless Chrome 158)**. Separate windows: headless reports `hasFocus() === true` for every window regardless, so the test is meaningless: **DEFERRED-HEADED**. Headed Chrome, Firefox and Safari: **MANUAL**.

Implication: a "focus the editor tab" feature cannot be built on remote `window.focus()`; it needs the target page itself to call `focus()` in response to a user gesture, or the opener-held WindowProxy, or a notification click. Document as best effort.

## A23. Real resource interventions (real Chrome 158 headless)

What is automatable:

| mechanism | automatable? | observation |
|---|---|---|
| CDP `Page.setWebLifecycleState frozen` | yes | holder's lock stays held, peer watcher never granted, `freeze` event fires, `resume` fires on reactivation (matches S2 A7) |
| `chrome://discards` | **yes, after one setup step**: it shows "Internal debugging pages are currently disabled" until the button on `chrome://chrome-urls` ("Enable internal debugging pages") is clicked (done via DOM click with a user-gesture eval, temp profile only) | page lists tabs with Urgent Discard, Proactive Discard, Freeze actions; clicking them works (`click` on the `[is=action-link]` div) |
| `chrome://discards` Freeze | yes | row goes `frozen`, lock stays held, `freeze`/`resume` events |
| `Memory.simulatePressureNotification` moderate and critical | accepted | hidden lock-holding tab not discarded within 4 s (stayed loaded, lock held) |
| `Target.*` | none discards | `Target.closeTarget` closes, it does not discard |

Discard result (`out/exp6-long.json`, hidden tab V holds `s5-victim-<tag>`; peer W has a pending request; both tabs hidden behind the discards tab; CDP sessions detached before the click):

| action | peer W granted after | lock query after | V row state | `document.wasDiscarded` after `Target.activateTarget(V)` |
|---|---|---|---|---|
| Urgent Discard (V holds lock) | 17 ms (also 6 ms and 16 ms in earlier runs) | held 1 (W), pending 0 | `unloaded`, `discarded (urgent)` | **true** |
| Proactive Discard (V holds lock) | 14 ms (one run) | held 1 (W), pending 0 | `unloaded`, `discarded (proactive)` | **true** |
| Urgent Discard, no lock (control) | n/a | held 0 | `discarded (urgent)` | true |

Further observations: a discarded tab gets a new CDP target id; `Runtime.evaluate` against the discarded target hangs (3 s timeout); activating it reloads the page, the new document sees `wasDiscarded === true`, runs its script again and its lock request queues behind W (no `heldAt`).

Chrome's own eligibility reasons (tooltips, `out/exp6-long-dwell400-bugged.log`): discard blocked by `recently visible`, `holding Web Lock` (listed for V holding a lock and also for W with only a pending request), `most recently used`; freeze blocked by `recently visible` and `using DevTools` (while CDP attached). After a 400 s hidden dwell the reasons were unchanged apart from DevTools. The chrome://discards buttons discarded anyway, so they are a forced path, not the natural heuristic.

Verdict A23: **PARTIAL**. Forced discard is automatable and shows: lock released promptly (tens of ms), peers' watchers fire, `wasDiscarded` true on return. NOT observed: a discard chosen by Chrome's own policy under real memory pressure (its own reason list says a lock holder is protected, which this run suggests but does not prove), OS suspend/sleep, Firefox tab unloading, Safari tab suspension: **MANUAL**.

Implication: a discarded holder looks like a clean death to lock peers (watcher granted), so lock-based liveness covers discard; the discarded tab comes back as a new document and must re-join (new document id), using `wasDiscarded` only as a diagnostic. No `pagehide`/unload work is possible on discard (not observed here either way; not asserted).

## Surprises

- Playwright's chromium, firefox and webkit all open popups with no gesture and after a 6 s expired activation; only raw-CDP real Chrome blocked (`null`). Every Playwright popup claim about blocking is invalid.
- `navigator.locks` is `undefined` on a plain-HTTP LAN origin in all four engines, but present and throwing `SecurityError` in sandboxed (opaque-origin) frames; `data:` frames differ by engine (Firefox: defined and throws; others: undefined).
- `window.open` from a COOP page returns a non-null proxy even when the opener relationship is severed.
- `chrome://discards` is gated behind an in-profile toggle but is fully scriptable in headless afterwards.
- Chrome lists "holding Web Lock" as a discard-protection reason, including for a tab with only a pending request.

## Rerun

```
cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s5-platform
node server.mjs &                                  # 127.0.0.1:5305 and :5306
node exp1-activation.mjs                           # A26 (about 2 min)
node exp2-domains.mjs [engine[,engine]] [labelRegex]   # A22 (engines: chromium firefox webkit real-chrome)
LAN_ORIGIN=http://<LAN-IP>:5306 node exp3-degraded.mjs # A24; start server as LAN_IP=<LAN-IP> node server.mjs for the insecure-origin rows
node exp4-copies.mjs                               # A25
node exp5-focus.mjs                                # A30 focus
node exp6-discard.mjs                              # A23 first pass (freeze, discards, memory pressure; see note)
node exp6-discard-long.mjs 15                      # A23 discard run (arg = dwell seconds; 400 reproduces the dwell run)
node tables.mjs                                    # markdown tables for exp1/exp2
kill %1; lsof -nP -iTCP:5305-5306 -sTCP:LISTEN     # must print nothing
```
Note: `exp6-discard.mjs` (first pass) uses a shared lock name per page pair and its Urgent/Proactive clicks did not take effect (marker bug); its useful content is the freeze and memory-pressure rows. `exp6-discard-long.mjs` is the authoritative discard run. `exp2-all.json` holds the full run; `exp6-long.log` is from the 400 s dwell run whose click step had a script bug (only its reasons output is used).

## MANUAL checklist

1. Headed cross-window focus (A30): open two Chrome windows of the same profile on `/focus.html?role=A` and `?role=B`, put A in front and another app in front of both, trigger `bc.postMessage({type:'focus-req',to:'B'})` from A's console, observe whether B's window or tab raises; repeat with B opened by `window.open`. Repeat in Firefox and Safari.
2. Real popup blocking in Firefox and Safari (A26): open `site/click.html?mode=a|c|d|e` headed, click the button by hand, record whether the popup opens for each of sync, after `locks.query()`, 1.5 s, 6 s. Also run a chain longer than 1 s in Safari.
3. Installed PWA window (A22): install the origin as an app in Chrome, open it, hold a lock there, then check from a normal tab `query()`, `BroadcastChannel` and exclusion.
4. Real private window vs normal window (A22): confirm lock and BroadcastChannel isolation matches P2 in headed Chrome incognito, Firefox private, Safari private.
5. Memory-pressure discard (A23): headed Chrome with a hidden lock-holding tab, `chrome://discards` -> check "Can discard" reasons, or load the machine until Chrome discards; confirm natural discards skip lock holders and record whether the peer is granted.
6. OS sleep/suspend (A23): hold a lock in tab A, peer B waiting, sleep the Mac with the lid or `pmset sleepnow`, wake, record whether A's lock survived and B's grant.
7. Firefox tab unloading (`about:unloads`) and Safari tab suspension: same watcher-grant check as item 5.
8. Plain-HTTP insecure origin on Safari/Firefox desktop with a real LAN host outside Playwright builds (A24), confirm `navigator.locks` undefined.

## Cleanup check

All browsers closed (Playwright contexts and browsers closed; every real Chrome spawned here closed via `Browser.close`, temp profiles removed), servers stopped, and `lsof -nP -iTCP:5305-5306 -sTCP:LISTEN` printed nothing (see final report). Ports 5303 and 5304 and the owner's own Chrome were never touched.
