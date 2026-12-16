# RESULTS S6 - names, transition windows, focus (A31-A36)

Date 2026-12-06. Everything ran HEADLESS; server bound to 127.0.0.1:5307 only. Raw data `spikes/s6-names-focus/out/*.json`, scripts `spikes/s6-names-focus/`.

## Setup

- Drivers: s5 `lib.mjs` (read-only import). Playwright 1.58.2 headless chromium 145.0.7632.6, firefox 146.0.1, webkit 26.0 (`browser.version()`); real Google Chrome 158.0.8127.108 `--headless=new`, temp profile, raw CDP, genuine `Input.dispatchMouseEvent` clicks.
- Pages: one origin, one browser context (shared), each page in its own window (real Chrome `newWindow`) so no tab is throttled. Page code `site/t.js`.
- A35/A36 (focus, popups) real Chrome only for verdicts; Playwright rows in A36 are labelled RELAXED (Playwright relaxes popup blocking and enables focus emulation).
- Timestamps are `performance.timeOrigin + now()`: resolution 0.1 ms Chrome, 1 ms Firefox/WebKit, so "0" means below resolution.

## A31 lock name limits (request succeeds AND `query()` returns the name exactly)

| name | chromium 145 | firefox 146 | webkit 26 | real Chrome 158 |
|---|---|---|---|---|
| 64 / 512 chars | ok/exact | ok/exact | ok/exact | ok/exact |
| 2048 / 16384 chars | ok/exact | ok/exact | **rejected NotSupportedError "Lock name cannot cannot be long"** | ok/exact |
| 32768, 65536, 262144, 1048576 chars | ok/exact | ok/exact | rejected | ok/exact |
| max accepted length (binary search; chromium/firefox probe stopped at 2048) | >= 1048576 | >= 2048 | **1024** (1025 rejected) | >= 1048576 |
| `r:a:b::c:`, `r:a/b\c//d`, `m:R:doc:claim:tok` | exact | exact | exact | exact |
| CJK, astral emoji, combining mark, RTL Hebrew | exact | exact | exact | exact |
| JSON 48 chars; JSON 2027 chars | exact; exact | exact; exact | exact; **rejected (too long)** | exact; exact |
| space/newline/tab, `%2F%00`, embedded NUL, empty string | exact | exact | exact | exact |
| lone surrogate `r:a\ud800b` | request ok, **returned name is "" (empty)** | exact | exact | request ok, **returned name is ""** |
| name starting `-` | NotSupportedError | NotSupportedError | NotSupportedError | NotSupportedError |

Verdict A31: **PARTIAL.** Names up to 512 chars with `:` `/` unicode JSON NUL hold in all four. WebKit caps names at 1024 chars; Chrome turns a lone-surrogate name into "" (two such names would collide on one empty name, and a join by name would fail). Names must not start with `-`.
Implication: keep every name (role + ids + tokens) well under 1024 chars (budget e.g. 512), constrain ids to ASCII/base64url, never put unvalidated user text in a name; JSON-in-names only if short and well-formed (no lone surrogates).

## A32 transition windows (500 claim/release cycles by A, C polls `query()` continuously)

Claim = request `r:R` ifAvailable, inside the callback hold marker `m:R:docA:<claimId>:<token>`. Counts are SNAPSHOTS (10-19k per run); runs = contiguous snapshot sequences. "span" = first to last snapshot of a run, "bound" = previous clean snapshot to next clean snapshot (upper bound). ms.

Marker-first release (design order):

| engine | snapshots | (a) role only | runs | (b) marker only | (c) both | span p50/max | bound p50/max | A-side claim gap p95/max | clientId join in (c) ok/mismatch |
|---|---|---|---|---|---|---|---|---|---|
| chromium | 17183 | 795 | 496 | 0 | 798 | 0 / 0.40 | 0.10 / 0.5 | 0.10 / 0.20 | 798 / 0 |
| firefox | 18393 | 643 | 482 | 0 | 812 | 0 / 1 | 0 / 1 | 0 / 1 | 812 / 0 |
| webkit | 10111 | 505 | 475 | 0 | 1189 | 0 / 1 | 0 / 1 | 1 / 1 | 1189 / 0 |
| real Chrome 158 | 18691 | 909 | 503 | 0 | 734 | 0 / 0.20 | 0.10 / 0.70 | 0.10 / 0.50 | 734 / 0 |

Role-first release (variant):

| engine | snapshots | (a) role only | (b) marker only | runs b | (c) both | bound b max |
|---|---|---|---|---|---|---|
| chromium | 17496 | 606 | **201** | 201 | 781 | 0.20 |
| firefox | 19889 | 538 | **36** | 36 | 754 | 0 (<1) |
| webkit | 10332 | 517 | **5** | 5 | 1102 | 0 (<1) |
| real Chrome 158 | 18461 | 704 | **222** | 222 | 723 | 0.20 |

All 500 claims succeeded in every run (0 failed ifAvailable). No snapshot ever held two `r:R`. In every "both" snapshot role and marker had the same `clientId` (0 mismatches).

Verdict A32: **HOLDS as a bounded transient.** Window (a) "role held, no marker" is observed in about 95-100% of cycles in all engines (475-503 runs per 500 cycles): it is real, not rare, and shorter than timer resolution (under 0.5 ms Chromium family, under 1 ms others). With marker-first release, (b) never occurs (0 in all four engines); with role-first release it does (5-222 snapshots). So marker-first is the correct order and removes the only hazard "marker without role". An observer must treat "role without marker" as "claim in progress / owner not yet known", resolve by `clientId` join in the same snapshot or re-query once, and never treat it as unclaimed or as a crash.
Caveat: durations are upper bounds quantised to 0.1/1 ms; the window is an ordering fact, not a latency to tune against.

## A33 same-document duplicates

Two instances in one document each hold `t:s6-d1` and `t:s6-d2`; a second page holds two more; a same-origin iframe holds one.

| engine | both instances in query | same clientId | two documents differ | iframe differs from parent | names distinct |
|---|---|---|---|---|---|
| chromium, firefox, webkit, real Chrome | yes | yes | yes | yes | yes |

Verdict A33: **HOLDS** in all four. `clientId` identifies the document, not the instance, so instance identity must come from lock names. (A same-origin iframe is a separate client with its own `clientId`.)

## A34 snapshot coherence (2 overlapping `query()`, 1000 trials per engine per variant)

| engine | plain: older resolved after newer | with lock churn (acquire next before releasing previous; 1.9k-4.9k steps): older resolved after newer | later snapshot shows older lock sequence than earlier one |
|---|---|---|---|
| chromium | 0 / 1000 | 0 / 1000 | 0 |
| firefox | 0 / 1000 | 0 / 1000 | 0 |
| webkit | 0 / 1000 | 0 / 1000 | 0 |
| real Chrome 158 | 0 / 1000 | 0 / 1000 | 0 |

Verdict A34: **HOLDS** (no out-of-order resolution, no stale-later snapshot). Scope: one document, two queries issued back to back; cross-document ordering not tested. A first churn variant that released before acquiring gave false "stale" counts (held set momentarily empty); the final run overlaps the hold windows.

## A35 focus paths (real Chrome 158, headless, one window, tabs A and B; 3 reps each, fresh pair each)

Judge = `visibilityState`. Opening B with `window.open` from a click makes B visible and A hidden (all reps); the harness then `Target.activateTarget(A)` so before = A visible, B hidden, then waits 5.6 s so the opening click's activation expired (`userActivation.isActive` false confirmed for the no-click rows). Control: `Target.activateTarget(B)` flips to A hidden / B visible, so the measure works.

| path | before -> after (A,B) | reps | verdict |
|---|---|---|---|
| (a) genuine click in A -> `w.focus()` on the WindowProxy from `window.open` | visible,hidden -> **hidden,visible** | 3/3 | HOLDS (works in headless Chrome 158) |
| (b) no click, `w.focus()` from evaluate | unchanged (visible,hidden) | 3/3 | FAILS (silently ignored, no exception) |
| (b2) no click, `w.focus()` from timer | unchanged | 3/3 | FAILS |
| (c) genuine click -> `postMessage` -> SW `matchAll` -> `WindowClient.focus()` | unchanged; SW saw B (hidden, focused=false) and threw `InvalidAccessError: Not allowed to focus a window.` | 3/3 | FAILS |
| (c2) same without click | same `InvalidAccessError` | 3/3 | FAILS |
| (d) SW `showNotification` + `notificationclick` -> `client.focus()` | not automatable headless | - | DEFERRED-HEADED / MANUAL |
| extra x1: B in a separate popup window, click -> `w.focus()` | unchanged (A visible, B hidden) | 3/3 | inconclusive (window-level focus is not well observed through `visibilityState`) |

(d) MANUAL steps (headed, owner only): serve `spikes/s6-names-focus/site` on 127.0.0.1:5307, open `/page.html?id=A` in Chrome, grant notifications, extend `sw.js` with `registration.showNotification(...)` and a `notificationclick` handler calling `clients.matchAll()` then `client.focus()` on the client whose URL has `id=B` (B open in a background tab); click the notification, also with the browser in the background, and record whether B comes forward. Per the observed error this is the path Chrome is expected to allow for `WindowClient.focus()`.

Verdict A35: **PARTIAL.** `w.focus()` works only with user activation and only if A holds the WindowProxy; a service worker cannot focus a window from a page message, with or without a click ((d) untested).

## A36 named target after opener reload

A opens `window.open(url,'ledger')` from a genuine click; variants change A or the ledger window; A then clicks and calls `window.open('', 'ledger')` (variant 3 passes a URL). Result = page count before/after and the returned window's id (`L1` = original window).

| variant | real Chrome 158 (genuine click) | chromium / firefox / webkit (Playwright, RELAXED) |
|---|---|---|
| 1 control, no reload | REUSED (id L1, page count unchanged) | REUSED |
| 2 A reloads (`typeof __w` undefined afterwards) | **REUSED** (L1) | REUSED |
| 3 A reloads, `open(url2,'ledger')` | REUSED and navigated (ledger id L2 afterwards) | REUSED, navigated |
| 4 A same-origin navigates to another page | REUSED | REUSED |
| 5 ledger window reloads | REUSED | REUSED |
| 6 A reloads twice | REUSED | REUSED |

Verdict A36: **HOLDS** in all four engines (real Chrome with genuine clicks; Playwright rows relaxed but agree). The named target belongs to the opener browsing context, so it survives opener reload and same-origin navigation; consistent with S2 A11.
Implication: after a reload a page regains its ledger window by name alone. `open('', name)` with no match would create a blank window (not tested for a user-closed window); `open(url, name)` navigates the existing window.

## Design implications

1. Names carry identity: fine for ids and short claim metadata. Budget under 1024 chars (WebKit), ASCII, no leading `-`, reject lone surrogates (Chrome returns "").
2. Claim = role then marker inside the callback; release = marker then role. Role-without-marker is a sub-millisecond transient seen in nearly every cycle; marker-without-role never occurs with this order but does with the reverse. Observers join by `clientId` in one snapshot, treat missing marker as "claiming", and re-query rather than act.
3. `clientId` is per document, not per instance: duplicates in one document are told apart only by names (`t:<docId>`).
4. Two overlapping `query()` calls in one document resolve in order and never go backwards (1000 trials x 2 variants x 4 engines).
5. Focus: only `w.focus()` inside a real click works; no-click focus and SW `WindowClient.focus()` fail in Chrome. A "bring the other tab forward" feature must be user-initiated from the page holding the WindowProxy (or via a notification click, MANUAL). It cannot be done from a non-opener tab.
6. An opener can recover its named window after reload by name alone.

## Surprises

- Chrome returns an empty string for a name containing a lone surrogate (Firefox and WebKit return it unchanged).
- WebKit rejects names above 1024 chars while Chrome accepted a 1 MiB name.
- The "role without marker" window shows up in nearly every cycle.
- SW `focus()` fails even right after a genuine click in the page.

## Not covered / limits

- (d) notification click (MANUAL). Real-user popup behaviour in Firefox/WebKit (Playwright relaxed). Focus only in Chrome 158; popup-window focus not observable here. A32 durations are quantised and use one polling page; a busy machine could widen the windows. A34 does not test queries from two different documents.

## Rerun

```
cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s6-names-focus
node server.mjs &                                          # 127.0.0.1:5307
node exp-locks.mjs chromium firefox webkit real-chrome     # A31-A34 (CYCLES / TRIALS env)
node exp-focus.mjs                                         # A35 real Chrome headless (REPS env)
node exp-named.mjs                                         # A36 (real-chrome, chromium, firefox, webkit)
node probe-webkit-limit.mjs; node probe-surrogate.mjs
kill %1; lsof -nP -iTCP:5307 -sTCP:LISTEN                  # must print nothing
```
