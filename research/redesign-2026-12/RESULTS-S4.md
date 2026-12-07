# RESULTS-S4: adversarial lock experiments (A5 isolation, A20, A21, A27, A28, A29, A30 first half)

Run 2026-12-06 on macOS (Darwin 27.2), Playwright (`@playwright/test` from the repo `node_modules`), **all headless**
(`headless: true` is hard-coded in `spikes/s4-locks-adversarial/lib.mjs`; no headed launch was made).
Server: `spikes/s4-locks-adversarial/server.mjs`, `http://127.0.0.1:5304` (also serves `/slow` = 3 s delayed response and
`/effect`, both logging arrival time). Raw JSON per experiment/engine: `spikes/s4-locks-adversarial/out/*.json`
(logs `*.log`); `digest.mjs` prints the tables below from them.

Engines (`browser.version()`):

| id | version |
|---|---|
| chromium | Playwright Chromium headless shell 145.0.7632.6 |
| chrome | real Google Chrome 158.0.8127.108, `channel: 'chrome'`, new headless |
| firefox | Playwright Firefox 146.0.1 |
| webkit | Playwright WebKit 26.0 |

bfcache enabled via `ignoreDefaultArgs: ['--disable-back-forward-cache']` (works only in real Chrome headless, per S2).

## Headline surprise: CDP freeze is a NO-OP in headless Chromium 145 and Chrome 158

`Page.setWebLifecycleState {state:'frozen'}` was sent (with and without `Page.enable`, with the page holding a lock or
not, with another tab brought to front). Observed: a `setInterval(50)` counter went 10 -> 30 across a further 1 s
(not frozen), `page.evaluate` still returned, no `freeze` lifecycle event was emitted, `visibilityState` stayed `visible`.
Same in both engines. In the first A29 run the "frozen" page logged 23 ticks during a 2 s "freeze" and its `AbortError`
handler ran during the freeze. **S2's A7 "frozen page" verdict is therefore unverified** (its result only showed the waiter not
being granted, which is true for any page that holds `x`, and messages arriving, which happens without a freeze too).

Stand-in used for every "frozen" row below: `Debugger.pause` (CDP) = renderer main thread blocked, no JS runs (timers, lock
callbacks, message handlers, promise reactions) until `Debugger.resume`. Verified: 0 ticks logged during the pause. It is a
**proxy**, not a freeze: the browser process still processes lock requests, but the page cannot run anything. Real
freeze semantics (e.g. whether lock-grant IPC is delivered to a frozen page) remain DEFERRED-HEADED (see end).

## A20 Watcher integrity

Setup: B holds `tab:B` (exclusive); W1, W2, W3 queue on `tab:B` in that order and release at once on grant (exclusive
variant) or request `mode:'shared'` and release at once (shared variant); C polls `query()` back-to-back (no sleep,
30k polls/0.8 s Chromium, 15k WebKit; max gap between polls 0.8-14 ms) across the close of B. 20 runs per variant
per engine. "Phantom" = any snapshot where `tab:B` is held by a clientId other than B's.

| engine | variant | runs with a non-B holder seen | non-B holder snapshots (total) | runs with a non-B **exclusive** holder | tab:B free after close (ms, range over 20) |
|---|---|---|---|---|---|
| chromium 145 | exclusive watchers | 20/20 | 60 (W1, W2, W3 each seen as exclusive holder) | 20/20 | 1-3 |
| chromium 145 | shared watchers | 20/20 | 23 | **0/20** | 1-2 |
| chrome 158 | exclusive | 20/20 | 60 | 20/20 | 2-4 |
| chrome 158 | shared | 20/20 | 20 | **0/20** | 2-4 |
| firefox 146 | exclusive | 20/20 | 59 | 20/20 | 5-9 |
| firefox 146 | shared | 19/20 | 22 | **0/20** | 5-8 |
| webkit 26 | exclusive | 20/20 | 60 | 20/20 | 2-3 |
| webkit 26 | shared | 20/20 | 26 | **0/20** | 2-4 |

Typical sequence (chromium exclusive): `-49ms B:excl p3 | 3ms W1:excl p2 | 3ms W2:excl p1 | 3ms W3:excl p0 | 3ms free`;
(shared) `-48ms B:excl p3 | 1ms W1:sh,W2:sh,W3:sh | 1ms free`. The phantom window is 0 to 3 ms wide but C's poll hit it in every run.
No run ever left `tab:B` held (never blocked) without a stall.

Stalled watcher (proxy for freeze, Chromium 145 and Chrome 158, 3 runs per cell, resume after 2.5 s; dt from B's close):

| variant | stalled | W1 / W2 / W3 granted (callback ran) at | `tab:B` free at |
|---|---|---|---|
| exclusive | W1 (first in queue) | 2503 / 2503 / 2503 ms (all three only at resume) | 2503 ms (held by W1 exclusive from 1 ms; **W2, W3 not granted**) |
| exclusive | W3 (last) | 2 / 2 / 2503 | 2503 (W3 exclusive holds `tab:B` until resume) |
| shared | W1 | 2502 / 1 / 1 | 2502 (W2, W3 granted at 1 ms, W1 stays a **shared holder** until resume) |
| shared | W3 | 1 / 1 / 2501 | 2501 |

Chrome 158 identical within 1-3 ms. So a stalled watcher always keeps `tab:B` non-free until it resumes. In exclusive mode
it also starves later watchers; in shared mode it starves only an exclusive requester (a new B reacquiring `tab:B`).

B restored from bfcache while watchers are queued (Chrome 158, B releases on `pagehide` with `persisted`, re-requests on
`pageshow` persisted; pageshow persisted was true in all 12 runs; 3 runs per row):

| watchers | holdMs after grant | B regrant after goBack |
|---|---|---|
| exclusive | 0 (release at once; all done 0.8 s before restore) | 3-4 ms |
| exclusive | 1500 each (queue still draining at restore) | 4201-4205 ms (FIFO behind W1 at 1.2 s, W2, W3) |
| shared | 0 | 3-4 ms |
| shared | 1500 | 1197-1203 ms (behind the shared batch) |

B always got its lock back; it waits strictly FIFO behind whatever watchers were queued when it re-requested.

**Verdict A20: PARTIAL.**
- Phantoms exist raw in both variants (the grant window is observable by a tight `query()` poller). With the shared variant
  a filter `mode === 'exclusive'` gave 0 phantoms in 80/80 runs across 4 engines, without needing to know B's clientId.
  With exclusive watchers the filter must compare the holder's clientId with the owner's (mode cannot distinguish them).
- "Never blocks" FAILS under a stalled watcher (proxy): holds `tab:B` until resume, starves peers in exclusive mode.
- bfcache restore of the owner: HOLDS in real Chrome (no deadlock, FIFO wait).
- Real freeze: DEFERRED-HEADED.

## A27 Release-then-nudge ordering (200 runs per variant per engine; stale = B's `query()` in `onmessage` still lists `x`)

| engine | v0 control: nudge posted BEFORE release | v1: nudge right after resolving callback promise (same task) | v2: nudge in outer `request().then` |
|---|---|---|---|
| chromium 145 | 1/200 | **0/200** | **0/200** |
| chrome 158 | 0/200 | 0/200 | 0/200 |
| firefox 146 | 1/200 | **1/200** | 0/200 |
| webkit 26 | 1/200 | 0/200 | 0/200 |

Stale reads cleared after 1-11 `setTimeout(0)` re-queries. 0 timeouts (all 600 acks per engine arrived).

**Verdict A27: v2 HOLDS (0/800 over 4 engines). v1 PARTIAL**: Firefox 146 showed 1 stale read in 200 even when the nudge
is posted after the callback promise is resolved. The control (post before release) shows staleness is real but rare (3 of 800).
Rate evidence is weak (n=200); a stale read is possible, so nudge receivers must treat `query()` as advisory or post from `request().then`.

## A28 Watcher cost at scale (20 pages, each holds `tab:i`; 380 pending in all-pairs, 20 in ring)

Chromium family also run with page 1 killed by `Page.crash` (CDP) as well as `page.close()`. "Known" = time until a survivor
learns `tab:0` is gone, ms after the kill command (via its own watcher grant, or in ring via nudge from page 19 plus its own
`query()`). `query()` over 100 sequential calls from page 5 (min..p95..max in ms; Firefox/WebKit clock is clamped to 1 ms):

| engine | variant | held/pending | query p50 / p95 / max | setup (380 requests) |
|---|---|---|---|---|
| chromium 145 | all-pairs excl | 20 / 380 | 0.2 / 0.5 / 0.8 | 510 ms |
| chromium 145 | all-pairs shared | 20 / 380 | 0.2 / 0.3 / 0.8 | 511 ms |
| chromium 145 | ring | 20 / 20 | 0.1 / 0.2 / 0.3 | 507 ms |
| chrome 158 | all-pairs excl | 20 / 380 | 0.3 / 0.5 / 0.9 | 513 ms |
| chrome 158 | all-pairs shared | 20 / 380 | 0.2 / 0.4 / 0.9 | 512 ms |
| chrome 158 | ring | 20 / 20 | 0.1 / 0.2 / 0.2 | 508 ms |
| firefox 146 | all excl / shared / ring | 20 / 380, 380, 20 | 0 / 1 / 2, 0 / 1 / 2, 0 / 1 / 1 | 538 / 531 / 522 ms |
| webkit 26 | all excl / shared / ring | 20 / 380, 380, 20 | 0 / 1 / 11, 0 / 1 / 1, 0 / 1 / 1 | 512 / 511 / 510 ms |

(the setup time is dominated by a fixed 500 ms settle sleep, not a measurement). JS heap, page 5, before -> after setup
(`performance.memory`): Chromium shell is quantized to 10 MB steps (useless); Chrome 158: all-excl 1.05 -> 3.25 MB,
all-shared 1.05 -> 3.09-3.13 MB, ring 1.05 -> 1.37 MB. The lock manager itself lives in the browser process, which I
could not measure. Firefox/WebKit expose no heap API (null).

Death detection, all 19 survivors (min / median / max ms), not frozen:

| engine | trigger | all-excl | all-shared | ring |
|---|---|---|---|---|
| chromium 145 | close | 1 / 2 / 4 | 1 / 2 / 2 | 4 / 5 / 5 |
| chromium 145 | crash | 1 / 4 / 5 | 1 / 1 / 1 | 1 / 2 / 3 |
| chrome 158 | close | 3 / 6 / 8 | 3 / 3 / 3 | 4 / 6 / 7 |
| chrome 158 | crash | **246 / 255 / 256** | **276 / 276 / 276** | **255 / 264 / 264** |
| firefox 146 | close | 8 / 9 / 10 | 7 / 8 / 8 | 8 / 9 / 10 |
| webkit 26 | close | 2 / 4 / 6 | 2 / 3 / 3 | 2 / 4 / 4 |

Page 2 stalled (Debugger.pause proxy) during the death of page 1, resumed after 2.5 s (Chromium 145 / Chrome 158, close and crash alike):

| variant | survivors knowing BEFORE resume (of 19) | notes |
|---|---|---|
| all-pairs exclusive | **1** | page 2's watcher is granted `tab:0` and cannot release; the 17 watchers queued behind it learn only at resume (max 2505-2516 ms) |
| all-pairs shared | 18 | only the stalled page itself is late (2502-2507 ms) |
| ring | 18 | stalled page 2 never learned within 1.5 s after resume in both engines (18/19 known; the nudge sent while it was stalled was not handled; cause not investigated, may be a Debugger.pause artifact) |

**Verdict A28: cost HOLDS** (380 pending is cheap: query p95 <= 0.5 ms in Chromium family, <= 1 ms elsewhere; ring is 2x cheaper;
no hang). **Death detection under a stalled watcher: FAILS for all-pairs exclusive** (proxy), HOLDS for all-pairs shared and
ring (for the survivors that run). Crash detection in real Chrome 158 takes about 250 ms (close takes 3-8 ms); the Chromium
headless shell takes 1-5 ms for both, so crash timing is not representative there.

## A29 Steal against a stalled holder (Chromium 145 and Chrome 158; proxy, see top). 10 runs each + 3 unstalled controls

A holds `x`, `setInterval(100)` logging ticks; A stalled; B `request('x', {steal:true})`.

| engine | B grant latency | `query()` after steal | A ticks during stall | first events after resume |
|---|---|---|---|---|
| chromium 145 (10 runs) | 0-1 ms | `x` held by B exclusive only, 0 pending | 0 | `tick@+0..4ms`, `rejected:AbortError@+0..5ms`, then ticks every 100 ms (10/10) |
| chrome 158 (10 runs) | 0 ms (10/10) | same | 0 | same (10/10) |
| control, not stalled (3 runs each) | 0 ms | same | n/a | `rejected:AbortError@+1ms`, first tick 46-54 ms later (0 ticks before) |

**Verdict A29: B is granted at once HOLDS (20/20). "No A tick before A observes AbortError" FAILS under the proxy**: in 20/20
runs exactly one already-due interval tick ran before the rejection handler. Real freeze: DEFERRED-HEADED, so overall PARTIAL.

## A21 Revocation vs effects (same engines; A's callback: `await fetch('/slow')` (server holds 3 s), then `fetch('/effect')`)

3 runs per row per engine (identical shape in Chromium 145 and Chrome 158; times are ms after the slow request reached the server; steal at about 610 ms).

| scenario | A events | `/effect` arrived at server | after steal? |
|---|---|---|---|
| stalled 0.6 s -> 4.9 s (resume after the response is ready) | `fetch1-done@4914-4936`, `rejected:AbortError@4914-4937` (same ms or +1), `effect2-done` +1-2 ms | 4916-4939 ms | **yes, 6/6** |
| stalled 0.6 s -> 1.9 s (resume before the response) | `rejected:AbortError@1915-1939`, then `fetch1-done@3002-3003`, `effect2-done` +1-2 ms | 3002-3005 ms | **yes, 6/6** |
| control, never stalled | `rejected:AbortError@601-605`, `fetch1-done@3002-3004`, `effect2-done` +0-1 ms | 3003-3005 ms | yes, 6/6 |

In every run the stolen A's code after `await fetch` ran, and its second request reached the server, 0.0-4.3 s after B was
granted. Order on resume: when a settled fetch is waiting, `fetch1-done` ran before the rejection handler (6/6 runs, both engines;
the rejection followed 0-1 ms later); when the response was not yet ready, the rejection came first.
**Verdict A21: HOLDS** (revocation cannot cancel started effects or code after an `await`; server fencing or an in-callback
check after every await is required; the contract must say so). Caveat: stall by Debugger.pause, not a true freeze; the
control row shows the same effect without any stall.

## A30 first half: clientId across bfcache restore (real Chrome 158 headless, 5 runs per row)

| variant | pageshow.persisted sequence | clientId of the page before `pagehide` vs after `pageshow(persisted)` reacquire |
|---|---|---|
| release on `pagehide(persisted)`, reacquire on `pageshow(persisted)` | [false, true] (5/5) | **identical in 5/5**: `cid()` probe identical, and the clientId of the reacquired `x` lock identical to that of the original `x` lock |
| hold without releasing, no waiter | [false] (5/5, page was not restored from the cache; fresh document) | n/a |

**Verdict A30 (first half): HOLDS in Chrome 158**: the same document keeps its clientId across a bfcache restore, so
a restored page's clientId in `query()` joins to its pre-hide identity. Not testable in Firefox/WebKit (no bfcache here).

Two discrepancies to reconcile: (1) a lock-holding page without a waiter was NOT cached in this setup (A5 below and S2 had it
cached when a waiter existed); notRestoredReasons were not recorded for that row. (2) the clientId of `/other.html`
differed from `/bf.html` in 5/5 same-origin navigations here (fresh probe lock), while S1's A2 says same-origin navigation keeps it
in Chrome 158; I did not re-test reload.

## A5 isolation: does `query()` trigger eviction of a cached lock holder? (real Chrome 158 headless, 3 runs per variant)

P holds `x` (no release) and navigates same-origin away (cached); Q waits for `x`; 7 s observed; `query()` called at 2.0 s where applicable; then goBack.

| variant | Q granted | P on goBack |
|---|---|---|
| (i) nobody calls `query()` | **never in 7 s** (3/3) | `persisted:true`, restored from the cache, still holding `x`, Q still pending |
| (ii) third page calls `query()` once | **2.022 / 2.029 / 2.038 s** after nav commit (3-19 ms after the query) | not restored, `navigation.type back_forward`, `notRestoredReasons: weblocks-contention` (3/3) |
| (iii) Q itself calls `query()` | **2.026 / 2.028 / 2.037 s** (2-8 ms after the query) | same, `weblocks-contention` (3/3) |

**Verdict A5: query() triggers eviction: yes (6/6 versus 0/3 without it). The grant follows within about 10 ms.** A pending
requester's own `query()` is sufficient.

## Design implications

1. **Phantoms are real; shared-mode watchers plus a `mode === 'exclusive'` filter remove them with no identity knowledge.**
   Exclusive watchers need the owner-clientId filter (A2 says clientId is only a join key within one snapshot, so a filter that
   needs the owner's clientId needs it read from that same snapshot's own tab-lock entry).
2. **A watcher that cannot run (frozen, hung, stalled) blocks `tab:B` for as long as it stays so.** Exclusive watchers also
   starve later watchers (all-pairs: 17 of 19 survivors blind until resume). Prefer shared mode, and avoid designs where a
   new owner must acquire the same name the watchers queue on (use a fresh per-document name, or accept a wait).
3. **Ring beats all-pairs on cost (20 vs 380 pending, p95 0.2 vs 0.5 ms) but needs a nudge hop and a stalled node can miss it.**
   Both are cheap enough that cost alone does not decide it.
4. **Nudge after release: post from the outer `request().then`, never before the release; treat the receiver's `query()` as advisory**
   (Firefox 146 can still show the lock held for one read in 200 right after resolve).
5. **Local fencing cannot stop started effects** (A21, 6/6 stolen holders still produced effects, across 2 s to 4.3 s later). The
   contract must state this and require a server-side fence token or a check after every await.
6. **After a steal, a stalled old holder runs one due timer tick before it learns it lost** (A29, 20/20). Fence-checks must
   run at the top of every callback (timers included), not only via the `request()` rejection.
7. **A cached page keeps its lock and blocks waiters until anyone calls `query()`** (A5), so release on `pagehide(persisted)`
   (A4/S2) is the only deterministic way; the watcher's own `query()` fallback frees it in about 10 ms but destroys the cache entry.
8. **Restore with a stable clientId** (A30): a restored page keeps its clientId in Chrome 158; no re-keying needed there.
9. **Crash detection in real Chrome 158 is about 250 ms, versus 3-8 ms for clean close**; budgets must be set from the real
   Chrome figure, not from the headless shell.

## Surprises

- CDP `Page.setWebLifecycleState frozen` does nothing in headless Chromium 145 and Chrome 158 (see top); S2 A7 is unverified.
- Firefox 146 has a stale read in variant 1 (1/200) that Chromium and WebKit did not show.
- In Chrome 158, a crashed page is detected after about 250 ms while a closed page is detected within a few ms.
- A stalled Debugger.paused page never handled the BroadcastChannel nudge sent while it was stalled (ring, 2/2 engines) even after resume.

## Not covered / verdict table

| id | verdict |
|---|---|
| A20 | PARTIAL (phantoms: filter fixes them, HOLDS; never blocks: FAILS under stall proxy; bfcache restore: HOLDS in Chrome; real freeze DEFERRED-HEADED) |
| A21 | HOLDS (stall by Debugger.pause proxy; control shows it needs no stall) |
| A27 | v2 HOLDS (0/800); v1 PARTIAL (Firefox 1/200) |
| A28 | cost HOLDS; stalled-watcher death detection FAILS for exclusive all-pairs (proxy); real freeze DEFERRED-HEADED; browser-process memory UNTESTABLE-HERE |
| A29 | grant HOLDS; "no tick before AbortError" FAILS under proxy; real freeze DEFERRED-HEADED |
| A30 first half | HOLDS in Chrome 158 headless; Firefox/WebKit UNTESTABLE-HERE (no bfcache) |
| A5 isolation | query() evicts: HOLDS (6/6) in Chrome 158 |

DEFERRED-HEADED: real `Page.setWebLifecycleState frozen` (if it works at all headed) for A20/A28/A29/A21. Needs a copy of
`lib.mjs` with `headless:false` in `launch()` and `freeze()` replaced by `Page.setWebLifecycleState` (checking ticks stop first),
then `node exp1.mjs chrome`, `node exp3.mjs chrome`, `node exp45.mjs chrome` with the server running. I did not provide that
copy, to keep a headed launch impossible from this directory. Real Firefox/Safari, OS suspend and renderer memory
discard are UNTESTABLE-HERE.

## Rerun (headless, starts and stops its own server on 127.0.0.1:5304)

`cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s4-locks-adversarial && ./run-all.sh && node digest.mjs`

Individual: start `node server.mjs &`, then `node exp1.mjs <chromium|chrome|firefox|webkit>` (exp2, exp3 likewise),
`node exp45.mjs <chromium|chrome>`, `node exp67.mjs chrome`; stop the server. The first full `run-all.sh` run had WebKit
`exp1` fail with a navigation timeout on a later repetition, so `exp1.mjs` now launches a fresh WebKit per scenario (the
recorded WebKit exp1 result is from that fixed script); the other engines' results are from the original script, which differs only in that line.

## Cleanup

All browsers closed, my server stopped. `lsof -nP -iTCP:5304 -sTCP:LISTEN` printed nothing (exit 1). No files outside
`spikes/s4-locks-adversarial/` were changed apart from this file; nothing committed or installed.
