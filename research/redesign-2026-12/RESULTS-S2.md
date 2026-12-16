# RESULTS-S2: lifecycle experiments (A4, A5, A7, A11, A12)

Run on macOS (Darwin 27.2), Playwright 1.58.2, 2026-12-06. Pages served from `http://localhost:5302`
(`spikes/s2-lifecycle/server.mjs`). Raw per-run JSON lines: `spikes/s2-lifecycle/results/*.jsonl`
(logs `*.log`). Pages in `spikes/s2-lifecycle/pages`, tests in `tests/s2.spec.ts`.

Engines actually exercised (userAgent as the page reports it):
- **chromium** (Playwright chromium-1208, v145.0.7632.6): headless is the headless shell
  (`HeadlessChrome/145.0.7632.6`). Headed UA `Chrome/145.0.0.0`.
- **chrome-real** (installed Google Chrome, `browser.version=158.0.8127.108`), run **headless** (new headless).
- **firefox** (Playwright Firefox 146.0.1) and **webkit** (Playwright WebKit 26.0, Safari-like build), headless.
- Real Firefox and real Safari: not run (Playwright cannot drive them; Safari automation not enabled). UNTESTABLE-HERE.

Headed status: chromium headed ran for the full suite before the owner asked for no visible windows
(the run was then killed, so its A12 ordering test aborted; the headless result stands for that). No headed run
of chrome-real, firefox or webkit completed except the single control test noted under A4. After the stop request
everything was headless. Playwright disables bfcache by default in Chromium; the config passes
`ignoreDefaultArgs: ['--disable-back-forward-cache']`. goBack uses `waitUntil: 'commit'` because a bfcache restore
emits no load event and the default hangs headed.

Control (variant iv: nothing on the page, same-origin link click to /other.html, then `page.goBack()`; `pageshow.persisted`):

| engine / mode | control persisted? |
|---|---|
| chromium 145 headless | NO (`notRestoredReasons` only `masked`; bfcache unavailable in the headless shell) |
| chromium 145 headed | YES |
| chrome-real 158 headless | YES |
| firefox 146 headless | NO |
| firefox 146 headed (single control run, before the stop request) | NO (also with bfcache prefs set via `firefoxUserPrefs`) |
| webkit 26.0 headless | NO |
| webkit 26.0 headed (single control run) | NO |

Firefox and WebKit: the control is never persisted in the Playwright builds, so every bfcache result for them is
UNTESTABLE-HERE (the Playwright builds disable it; this says nothing about stock Firefox or Safari).
Chromium headless shell: same, use headed Chromium or chrome-real headless.

## A4 Locks and the bfcache

Variants: i held lock, ii waiting request (another page holds `w`), iii open BroadcastChannel, iv none;
plus i/ii with release on `pagehide` (rel=1: only when `event.persisted`; rel=2: on every pagehide) and re-request on
`pageshow`/reload. Columns: `persisted` after goBack (chromium reason from `notRestoredReasons`).

| variant | chromium 145 headed | chrome-real 158 headless | chromium 145 headless | firefox / webkit |
|---|---|---|---|---|
| iv none | true | true | false (masked) | false (control fails) |
| i held lock | **false, reason `lock`** | true | false (`lock`,`masked`) | false |
| ii waiting | true | true | false (`masked`) | false |
| iii BroadcastChannel | true | true | false (`masked`) | false |
| i, release on persisted pagehide (rel=1) | true | true | false (`lock`) | false |
| i, release on any pagehide (rel=2) | true | true | false (`lock`) | false |
| ii, release/abort on pagehide (rel=1, rel=2) | true (state shows `AbortError` from abort) | true | false (`masked`) | false |

- In Chromium 145 headed, a held lock blocks the bfcache (`reason: lock`), a waiting request and an open
  BroadcastChannel do not, and releasing in `pagehide` restores eligibility, including the variant that only releases
  when `event.persisted` is true (Chromium sets `persisted` true at pagehide time, so the guard works).
- In Chrome 158 a held lock no longer blocks caching (variant i persisted with no release); see A5 for what
  happens to the lock.
- In Chromium 145 headless the page with the held lock reports reason `lock` even though the control is
  uncacheable; the other variants only report `masked`, so there is no information.
- Verdict: **PARTIAL**. Chromium 145 headed: HOLDS. chrome-real 158: HOLDS (trivially, nothing needs releasing).
  Firefox, WebKit, real Safari, real Firefox: UNTESTABLE-HERE. Chromium headless shell: UNTESTABLE-HERE (control fails).
- Surprise: Chrome 145 and 158 differ on held locks, so "lock blocks bfcache" cannot be assumed across Chrome versions.

Rerun (headless Chrome 158): `cd spikes/s2-lifecycle && ../../../../node_modules/.bin/playwright test --project=chrome-real -g "A4"`
DEFERRED-HEADED: chromium 145 headed re-confirmation `HEADED=1 ... --project=chromium -g "A4"`; firefox/webkit
need real browsers (not possible with Playwright builds).

## A5 A cached page holding a lock

Setup: P (`p.html?v=i&lock=x`) holds `x` and never releases. Q has a pending request for `x`. P navigates away; 10 s
observed; then goBack.

| engine | P enters bfcache? | Q granted? | P after back |
|---|---|---|---|
| chromium 145 headed | no (`lock`) | yes, within the first poll (about 1 ms after nav commit; grant 57.7 ms after Q's timer start) | reloaded, not persisted |
| chrome-real 158 headless | **yes** | **NO for the whole 10 s away plus 3 s after restore, unless another page calls `navigator.locks.query()`** | persisted true, still believes it holds (`state.held` true, `query()` lists `x` held), Q still pending |
| chromium 145 headless | no (shell, `lock`) | yes, 0 ms | reloaded |
| firefox 146 / webkit 26 (Playwright, no bfcache) | no | yes, 0-1 ms (page is simply unloaded) | reloaded |

Chrome 158 detail (the important case), runs `A5` and `A5b`:
- With no other page querying locks (`A5_OBS=0`, run twice): Q never granted in 10 s; on goBack P is persisted true
  and still holds `x` (query after restore shows `x` held and Q pending).
- With an observer page calling `navigator.locks.query()` every 500 ms (`A5_OBS=1`, run three times: runs A5b x2 plus
  the first one): Q is granted between about 0 and 558 ms after navigation (first poll showing the grant at 543-559 ms), P is
  evicted, and on goBack `persisted` is false with `notRestoredReasons: weblocks-contention`. The original `A5` test
  ran a `query()` from Q after 10 s and also saw eviction (4 of 4 runs: persisted false, `weblocks-contention`).
- I did not isolate whether the eviction is triggered by the `query()` call itself or by something else the observer
  does; the correlation was 4/4 and 4/4 across modes. Treat "query() evicts" as an observation, not a mechanism.
- Verdict: **FAILS** for the assumption that a cached page cannot block a role: in Chrome 158 a bfcached page holds
  its lock and blocks waiters indefinitely until a contention check evicts it. Chromium 145: HOLDS (not cached).
  Firefox/WebKit/Safari: UNTESTABLE-HERE.

Rerun: `cd spikes/s2-lifecycle && ../../../../node_modules/.bin/playwright test --project=chrome-real -g "A5"`;
quiet variant `A5_OBS=0 ... -g "A5b"`.

## A7 Frozen pages (Chromium only, CDP)

`Page.setWebLifecycleState` frozen for 5.0 s, then active. Page F holds `x` and listens on a BroadcastChannel;
waiter W requests `x`; sender S posts 1..10 during the freeze; S queried locks during the freeze.

| engine | waiter granted during freeze | query during freeze | messages after resume | held after resume |
|---|---|---|---|---|
| chromium 145 headless (5008 ms) | no | `x` held, 1 pending | 1..10 in order, none lost | yes |
| chromium 145 headed (5003 ms) | no | same | 1..10 in order | yes |
| chrome-real 158 headless (5004 ms) | no | same | 1..10 in order | yes |

- Verdict: **HOLDS** (Chromium family). Firefox and WebKit have no CDP equivalent: UNTESTABLE-HERE.
- Limit: freeze was 5 s via CDP on a visible-state page; real browser freezing (background tab timeout, 5 min+) was not tested.
- Rerun: `cd spikes/s2-lifecycle && ../../../../node_modules/.bin/playwright test --project=chromium -g "A7"` (also `--project=chrome-real`).

## A11 window.open named targets

Identical in chromium 145 (headless and headed), chrome-real 158, firefox 146, webkit 26. Counts include the opener page.

| case | observation |
|---|---|
| (a) `open(url,'ledger')` then `open('', 'ledger')` | 2 pages after each call; second call returns the same WindowProxy (non-null, `===` first); ledger document loaded once (load counter 1): same window, not navigated |
| (b) independent tab (`context.newPage()`, ledger url) then A `open(url,'ledger')` | NEW tab: 3 pages; the independent tab untouched; also new when the independent tab sets `window.name='ledger'` |
| (c) `noopener` | returns `null`; call 1 -> 2 pages; second `noopener` call with the same name -> 3 pages (new tab, name not reused); a plain call with that name afterwards -> 4 pages (new) |
| (d) two `window.open` in one click (different names) | both return a WindowProxy (not null); 3 pages (second not blocked) |

- Verdict: **HOLDS** for a-c in all four engines. (d) PARTIAL: not blocked here, but Playwright runs with popup
  blocking relaxed, so real-user popup-blocker behaviour for a second open is UNTESTABLE-HERE.
- Rerun: `cd spikes/s2-lifecycle && ../../../../node_modules/.bin/playwright test --project=<engine> -g "A11"`.

## A12 BroadcastChannel

Ordering: two senders each post 1000 numbered messages in one tight loop; five receiver pages. Latency: sender
timestamp `performance.timeOrigin + performance.now()`, receiver likewise (same machine; Firefox and WebKit time is clamped to 1 ms or so, so
negative minimums and 0 are precision artifacts).

| engine (headless) | order/loss over 5 receivers x 2 senders x 1000 | burst latency p50 / p95 / max (ms, n=10000) | paced 200 msgs/10 ms x 5 receivers p50 / p95 / max (ms, n=1000) |
|---|---|---|---|
| chromium 145 | 0 out of order, 0 missing, 0 duplicate | 15.9 / 30.2 / 32.1 | 0.10 / 0.30 / 0.5 |
| chrome-real 158 | 0 / 0 / 0 | 83.4 / 149.1 / 154.7 | 0.10 / 0.20 / 0.5 |
| firefox 146 | 0 / 0 / 0 | 20 / 34 / 37 | 0 / 1 / 6 |
| webkit 26 | 0 / 0 / 0 | 15.0 / 28.0 / 31 | 0.0 / 1.0 / 4 |

bfcache interaction (receiver page with open BroadcastChannel, navigate away, optionally 5 messages from another page, goBack):

| engine | no messages while cached | 5 messages while cached |
|---|---|---|
| chromium 145 headed | persisted true | **not persisted, `notRestoredReasons: broadcastchannel-message`; page reloaded; messages not delivered to it (new document)** |
| chrome-real 158 headless | persisted true | same eviction, `broadcastchannel-message` |
| chromium 145 headless, firefox, webkit | not cached (control fails) | UNTESTABLE-HERE |

- Verdict: ordering and fan-out latency **HOLDS** in all four engines (burst latency of Chrome 158 is 5x the others, a
  difference of the burst case, not of correctness). Paced delivery is sub-millisecond in Chromium. bfcache:
  **PARTIAL**: in Chromium a cached page is evicted by any incoming message, it does not buffer and replay; Firefox and WebKit UNTESTABLE-HERE.
- Surprise: a hidden cached page is not an inert subscriber: a BroadcastChannel nudge destroys its bfcache entry.
- Rerun: `cd spikes/s2-lifecycle && ../../../../node_modules/.bin/playwright test --project=<engine> -g "A12"`.

## Rerun everything

`cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s2-lifecycle && ./run-all.sh`
(runs headless for all four projects and then a headed pass; the headed pass opens visible windows: to stay
headless run only the first loop, i.e. `../../../../node_modules/.bin/playwright test --project=<name>`).
Server `node server.mjs` is started by Playwright's webServer (port 5302) and was stopped after the runs.

## Not covered / deferred

- DEFERRED-HEADED: chromium 145 headed A12 ordering (aborted by my kill; headless result covers it); headed
  chrome-real (headless new-headless already has bfcache, so not required).
- UNTESTABLE-HERE: real Firefox and real Safari (bfcache cases A4, A5, A12-bfcache), real-user popup blocking in A11 (d).
