# RESULTS S3 - hidden-tab timer throttling (assumption A6, defect M1)

Date 2026-12-06. Raw data: `spikes/s3-throttling/out/*.json`. Analysis: `spikes/s3-throttling/analyze.mjs`.

## Status

- **Headed run (the requested main run): DEFERRED.** The coordinator ordered all headed browsers closed mid-run (owner at the computer). One headed attempt was aborted and its data discarded (`out/chrome-headed-aborted.json` = a 0.6 min smoke run only, ignore). The owner must allow a headed run while away.
- **Headless real Google Chrome run: DONE, 8.00 min.** Every number below for Chrome is HEADLESS (`--headless=new`), not headed. Whether headed Chrome throttles identically is not observed here.
- Firefox / WebKit headless: DONE but INVALID for throttling: pages never became `hidden`.

## Setup

- Server: `spikes/s3-throttling/server.mjs`, node:http on 127.0.0.1:5313, serves `h.html` and `f.html` only.
- Four pages opened as tabs in one window/browser: H1 plain (+own BroadcastChannel listener), H2 holds a Web Lock for the whole run, H3 pending (never granted) request for the lock H2 holds, H4 BroadcastChannel listener. Then F opened and activated (`Target.activateTarget`); F posts `{seq, t: Date.now()}` every 2 s on channel `tabula-s3`. Each H page records `setInterval(1500)` tick times, `visibilitychange` log, and (H1, H4) receive time per message. No evaluate on H pages until the end except one visibility check at t0+20 s.
- Minute windows measured from t0 (F activation); gap bucketed by the tick that ends it. H pages became hidden ~0.5-2 s before t0.
- Chrome: raw CDP over Node WebSocket, not Playwright. Reason: Playwright always calls `Emulation.setFocusEmulationEnabled`, and with it every tab in a Playwright-driven Chrome (even headed, same window, window.open tabs, bringToFront) reported `visibilityState: 'visible'` (observed in a probe), so no throttling could be tested through Playwright. Chrome was spawned directly with only: `--headless=new --remote-debugging-port=9533 --user-data-dir=<tmp> --no-first-run --no-default-browser-check`. Hence no throttling-disabling flags at all; Playwright's defaults that would have disabled throttling (`--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`) were never passed (Playwright path in `run.mjs` removes them via ignoreDefaultArgs for chrome, but that path is not what produced the data).
- Firefox/WebKit: `node run.mjs firefox|webkit 8` (Playwright, headless).

## Versions / userAgents

- Chrome 158.0.8127.108 (real Google Chrome, `/Applications/Google Chrome.app`), UA `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36`
- Firefox 146.0.1 (Playwright build), UA `... rv:146.0) Gecko/20100101 Firefox/146.0`
- WebKit 26.0 (Playwright build), UA `... AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15`
- Firefox/WebKit are not release browsers.

## Visibility verification

- Chrome headless: H1-H4 `hidden`, F `visible` at t0+20 s; H visibility log `visible` -> `hidden` ~1.5 s before t0, never changed after.
- Firefox, WebKit: all pages `visible` the whole run (Playwright headless, no real hiding). Their results show nothing about throttling.

## Chrome 158 headless, 8.00 min (hidden from ~minute 0)

| page | ticks | max gap min 0-5 (s) | max gap min 5-8 (s) | gaps > 15 s | BC msgs received min 5-8 | latency p50 / p95 / max (ms), min 5-8 |
|---|---|---|---|---|---|---|
| H1 plain+BC | 202 | 2.095 | 59.997 | 3 | 91 | 0 / 1 / 2 |
| H2 holds lock | 203 | 2.093 | 60.016 | 3 | n/a (no channel) | n/a |
| H3 pending lock | 203 | 2.081 | 60.016 | 3 | n/a (no channel) | n/a |
| H4 BC | 202 | 2.093 | 60.070 | 3 | 91 | 0 / 1 / 2 |

Gaps > 15 s (ms), start->end offset from t0:
- H1: 298 s->333 s 34082; 333->393 s 59981; 393->453 s 59997
- H2: 298->333 34048; 333->393 60016; 393->453 59996
- H3: 300->333 33021; 333->393 60016; 393->453 59996
- H4: 299->333 34005; 333->392 59959; 392->453 60070

The 34 s gap starts just before minute 5 so it is bucketed into 5-8 (ends at 333 s). Only 3 ticks per page after minute 5 (once per ~60 s, 1 s alignment). All 240 F messages posted; H1/H4 each received 240 (0 lost), max latency 2 ms over the whole run. Lock held/pending state had no visible effect on throttling (H2/H3 identical to H1).

## Firefox 146.0.1 headless (invalid: never hidden)
All pages visible. Max tick gap 1.5-1.7 s in both windows, 0 gaps > 15 s, BC p50/p95/max 0/1/1 ms (H1, H4).

## WebKit 26.0 headless (invalid: never hidden)
All pages visible. Max tick gap 1.505 s both windows, 0 gaps > 15 s, BC p50/p95/max 0/1/6 ms.

## Verdict

- **A6 (headless Chrome 158 only): intensive throttling reproduced.** After 5 min hidden, `setInterval(1500)` fires about once per 60 s (gaps 59.96-60.07 s) in every variant, including a page holding a Web Lock and a page with a pending lock request. Locks/BC do not exempt a page.
- **Defect M1 reproduces under default Chrome throttling settings in headless Chrome:** a heartbeat written by `setInterval(1500)` goes 34-60 s stale, well past the 15 s prune threshold, so a hidden tab >5 min would be pruned while alive. Whether headed Chrome behaves the same is NOT observed (deferred); documented Chrome behavior says intensive throttling applies to hidden headed tabs too, but that is not evidence from this run. Note intensive throttling is exempted by Chrome for pages with active WebRTC / audio playback etc., not tested.
- **BroadcastChannel delivery is not throttled:** latency p50 0 ms, max 2 ms in minutes 5-8 while timers were at 60 s. Nudges via BroadcastChannel reach hidden tabs promptly (the receiver's own timers are not needed for message receipt). Lock-based liveness (held lock released on page death) is not affected by timer throttling either (H2 kept its lock all run; not queried).

## Surprises

- Playwright-driven Chrome never reports `hidden`, even for non-foreground tabs in headed mode (focus emulation); any Playwright test of throttling needs raw CDP or a non-emulated launch.
- Headless Chrome (`--headless=new`) does honor tab hidden state when tabs are created in one window and another is activated.
- Playwright headless Firefox/WebKit: all pages remain visible.

## Rerun

```
cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s3-throttling
node server.mjs &                                   # 127.0.0.1:5313
HEADLESS=1 node run-chrome-cdp.mjs 8                # headless Chrome -> out/chrome-headless.json
node analyze.mjs chrome-headless
node run.mjs firefox 8 ; node analyze.mjs firefox   # (webkit likewise; headless, not hidden)
# DEFERRED headed run (owner must be away; opens visible Chrome windows):
node run-chrome-cdp.mjs 8                           # note: writes out/chrome-headless.json too; rename/copy output after
kill %1; lsof -nP -iTCP:5313 -sTCP:LISTEN           # must print nothing
```
(Headed run writes to the same output filename; copy `out/chrome-headless.json` to a different name first.)

## Cleanup check
Server stopped; every browser closed; `lsof -nP -iTCP:5313 -sTCP:LISTEN` printed nothing. Port 5303 (owner's process) untouched.
