# RESULTS-S7: real freeze and bfcache with the proposed release/handoff behaviours (X1A, X1B, X2, X3)

Run 2026-12-06, macOS (Darwin 27.2), **real Google Chrome 158.0.8127.108**, `--headless=new`, raw CDP over WebSocket (no Playwright), fresh
temp profile (`--remote-debugging-port=0 --user-data-dir=<tmp> --no-first-run --no-default-browser-check`, no throttling-disabling flags),
all subject tabs hidden behind a foreground tab (`visibilityState === 'hidden'` recorded per trial). Server `node:http` on `127.0.0.1:5308` only.
Code: `spikes/s7-freeze-bfcache/{server,lib,run,digest}.mjs`; raw per-trial JSON (full page event logs, timestamps = `Date.now()`, one clock) in `out/*.json`;
full tables in `out/digest.md`. Chrome was closed with `Browser.close`, temp profile removed, server stopped, `lsof -nP -iTCP:5308 -sTCP:LISTEN` empty.

Freeze mechanisms: **cdp** = `Page.enable` + `Page.setWebLifecycleState {state:'frozen'}` (resume: `'active'`); **discards** = `chrome://discards` row "[Freeze]" button
(after enabling internal debugging pages via `chrome://chrome-urls`, S5 recipe), CDP sessions to A and B detached first, resume by `Target.activateTarget(A)`.

Precondition per freeze trial (all measured from the subject's own log): `freeze` event fired, `resume` event fired, **0** of A's `setInterval(50)` ticks with timestamp between the
freeze and resume events, freeze duration >= 3 s (X1A) / ~5 s (X2), `visibilityState === 'hidden'` before freeze. Note: a hidden tab's `setInterval(50)` is already throttled to ~1/s, so
"0 ticks in 3 s" is evidence against ~3 expected ticks, not 60; the `freeze` event plus the identical-ms timestamps are the stronger proof. Precondition result: X1A cdp 20/20, X1A discards 5/5, X2 20/20
(the harness flagged 3 X2 trials false only because the freeze lasted 4999 ms against a hard-coded 5000 ms cut; freeze event, resume event and 0 ticks all held in them).
For bfcache: `pageshow.persisted === true` on goBack in 20/20 (and 3/3 control).

## X1(A) release inside freeze

A holds `l`, `setInterval(50)`; its `freeze` listener resolves the deferred that ends the lock callback; the outer `request().then` posts a BroadcastChannel nudge. B waits on `l` (listens on the channel). C (or the discards tab) foreground. Frozen 3 s.

| metric | cdp (20) | discards Freeze (5) |
|---|---|---|
| precondition met | 20/20 | 5/5 |
| B granted before A resumed | **20/20** | **5/5** |
| B grant latency from A's freeze event | 0-1 ms (0 in 10, 1 in 10) | 0-1 ms |
| B received nudge before A resumed | **20/20** | 5/5 |
| nudge latency from freeze event | 0-1 ms | 0-1 ms |
| A's `resolved-in-freeze`, `cb-end`, `request-then`, `posted` timestamps vs freeze event | all 0-1 ms (ran inside the freeze event task) | 0-1 ms |
| A ticks between freeze and resume events | 0 in 20/20 | 0 in 5/5 |

Per-trial rows: `out/digest.md`. **Verdict X1(A): HOLDS** (Chrome 158 headless, both freeze paths). Releasing a lock and posting a message from inside the `freeze` handler completes in the same task: the lock callback's promise chain, the release, and the
`postMessage` all execute before the page is actually suspended; the peer is granted in 0-1 ms and the nudge arrives; no A timer ticks ran before resume. What is not tested: whether the same holds when the freeze handler's work is heavier than a couple of microtasks, or in Firefox/Safari.

## X1(B) bfcache with three held locks (`t/<id>`, `l`, `r/x`) plus an open BroadcastChannel

B waits on `r/x` and never calls `query()`; nobody calls `query()`. A navigated same-origin (`Page.navigate`) to `/away.html`, then `Page.navigateToHistoryEntry` back.

| run | trials | pagehide.persisted | pageshow.persisted on goBack | B granted | B grant latency after navigation | notRestoredReasons on A after back | A after back |
|---|---|---|---|---|---|---|---|
| release on pagehide(persisted), re-request on pageshow(persisted) | 20 | true 20/20 | **true 20/20** (single document, `load` logged once; also an initial `pageshow` persisted=false) | **20/20** | 3-4 ms in 17, 8 and 9 ms in two; range 3-9 | `null` 20/20 (restored) | 5 `held` total: 3 initial + `t/id1` and `l` re-granted, `r/x` queued behind B (B owns it); 3 `released` |
| control: no release | 3 | true 3/3 | true 3/3 | **0/3 within 3 s (and after 3 s)** | n/a | `null` | locks still held (3), 0 released |

**Verdict X1(B): HOLDS.** With release-on-pagehide(persisted), a waiter that never polls is granted within ~3-9 ms of the navigation, and the page restores from bfcache with `persisted === true`. Control confirms the hazard: a page that keeps its locks into
bfcache stays in bfcache (not evicted: Chrome does not treat a held Web Lock or an open channel as a blocker here) and **blocks B indefinitely** (0/3). So release on `pagehide` is required, not optional, for Chrome. Not tested: pagehide with `persisted === false` (page destroyed, locks die with it, trivially), and any eviction path.

## X2 shared watcher and channel under real freeze

B holds `t/B` exclusive; A and C each have a pending SHARED `t/B` request (grant callback only logs). A frozen (cdp, 5 s), 1 s later B closed (`Target.closeTarget`); D (foreground) `query()`s, then posts 10 BroadcastChannel nudges (20 ms apart); A resumed at 5 s. 20 trials, all hidden A/B/C.

| metric | result (20 trials) |
|---|---|
| C watcher granted after B closed | 2-10 ms (every trial) |
| D `query()` while A frozen | `t/B` listed **held, mode `shared`, exactly one holder, clientId == A's** (A's own `self/A` lock clientId), `pending` empty: **20/20** |
| A's watcher callback ran | only at resume (0-1 ms after the resume event); the browser had already granted it while A was frozen |
| A received all 10 nudges, in order | **20/20** (seq 1..10) |
| A received nudges *before* resume | **10/10 delivered before resume in all 20 trials**: the BroadcastChannel handler ran while A was frozen (timestamps during the freeze window, 0 ticks, no `resume` event yet) |
| C received 10 nudges | 20/20 |

**Verdict X2: PARTIAL.** Holds: shared watcher semantics under freeze (peer watcher fires at once; no exclusive phantom; a frozen holder keeps a *granted shared* entry that D can see in `query()`, so a "who still holds a watcher" census would count a frozen tab as holding, and a frozen watcher can never be the one that blocks, because shared); no message loss or reordering on the channel. Fails the naive model: a frozen tab's lock-grant callback is deferred to resume (the grant is made browser-side), while BroadcastChannel messages are still **delivered and handled during the freeze**.
So BroadcastChannel is a live channel to a frozen tab but lock grant callbacks are not.

## X3 Firefox and WebKit

**UNTESTABLE-HERE** (no freeze API and no bfcache in the Playwright builds, per S2). Not attempted.

## Design implications

- Releasing every held lock (and posting any final message) synchronously in `freeze` is viable on Chrome: peers are granted in about 1 ms. It does cost the holder its lock identity; it must re-acquire on `resume` (not exercised here: after resume A had already finished its callback).
- Locks must be released on `pagehide` when `persisted` is true. Do not rely on bfcache eviction; a retained lock blocks peers forever in Chrome. Re-request on `pageshow` persisted. Close/reopen the BroadcastChannel across bfcache as specified (channel closure was part of the working configuration; whether an open channel alone would block bfcache or not was not isolated).
- Waiters need no polling and no `query()`: lock grant itself is the signal.
- Shared watchers on a frozen tab: do not use "present in `query()` as holder" as liveness; a frozen tab will hold a granted shared watcher entry. Use only the grant of an exclusive request, or messages, for liveness. Do not expect the frozen tab's grant callback before resume, but channel handlers do run.
- Because BroadcastChannel handlers run in a frozen page (observed, 0 timers), code in the handler must not assume the page is "live" (no timers will fire; locks callbacks pending).

## Surprises

- BroadcastChannel `onmessage` runs inside a CDP- and discards-frozen page (X2, 20/20); lock-grant callbacks do not.
- A hidden holder's lock with an open channel entered bfcache (control 3/3) rather than being rejected.
- Hidden tabs throttle `setInterval(50)` to ~1/s before the freeze, so tick counts alone are weak freeze evidence.
- Initial `pageshow` has `persisted:false` as expected; the second has `persisted:true`; the page logs `load` once.

## Rerun

```
cd research/redesign-2026-12/spikes/s7-freeze-bfcache
node run.mjs all            # x1a (20), x1b (20 + 3 control), x2 (20), x1a-discards (5); arg2 overrides trial count
node run.mjs x1b 5          # single experiment (x1a | x1a-discards | x1b | x2)
node digest.mjs             # raw tables from out/*.json
lsof -nP -iTCP:5308 -sTCP:LISTEN   # must print nothing afterwards
```
