# RESULTS-S1: Web Locks spike (A1, A2, A3, A8, A9, A10, A13, A14, A15, A19)

Run date 2026-12-06, macOS (Darwin 27.2), headless, one browser context per test, separate pages sharing one lock manager, origin `http://localhost:5301`.

Engines (browser.version() / navigator.userAgent tail):
- chromium: Playwright Chromium 145.0.7632.6 (UA `Chrome/145.0.7632.6`)
- firefox: Playwright Firefox 146.0.1 (UA `Firefox/146.0.1`)
- webkit: Playwright WebKit 26.0 (UA `Version/26.0 Safari/605.1.15`). Not real Safari.
- chrome-real: Google Chrome 158.0.8127.108 (browser.version()). The UA string reports `Chrome/145.0.7632.6` because the Playwright "Desktop Chrome" device descriptor overrides the UA; the browser version is the real one.
- Real Safari and real Firefox: not run (UNTESTABLE-HERE, Safari automation not enabled; Playwright Firefox used).

Raw per-test JSON (ids redacted to 8 chars): `spikes/s1-locks/out/<project>-<test>.json`.

## Summary

| ID | chromium 145 | firefox 146 | webkit 26 | chrome 158 | Verdict |
|----|----|----|----|----|----|
| A1 | OK | OK | OK | OK | HOLDS |
| A2 | OK | OK | OK | FAIL (id survives reload) | PARTIAL |
| A3 | OK (max 25 ms) | OK (a,b,c,e; d untestable) | OK (max 258 ms; d untestable) | OK (max 258 ms) | HOLDS (crash only tested in Chromium family) |
| A8 | p95 0.1 ms | p95 1 ms | p95 1 ms | p95 0.1 ms | HOLDS |
| A9 | OK | OK | OK | OK | HOLDS |
| A10 | OK | OK | OK | OK | HOLDS |
| A13 | OK | OK | OK | OK | HOLDS |
| A14 | FAIL | OK | OK | FAIL | FAILS (Chromium family) |
| A15 | 0-2 ms | 4-9 ms | 1-12 ms | 2-4 ms | HOLDS |
| A19 | FIFO 20/20 | FIFO 20/20 | FIFO 20/20 | FIFO 20/20 | HOLDS (observed FIFO everywhere) |

## A1 query() shape. HOLDS (all four)

Page A holds `x`, B waits on `x`, C queries. Every engine: exactly 1 held and 1 pending entry, `name:"x"`, `mode:"exclusive"`, non-empty distinct `clientId`.
Example (chromium): held `1851905c`, pending `3fae388b`. firefox: `b6c4fe1a` / `fbf1a191`. webkit: `539ac57b` / `08e2135c`. chrome 158: `3EC90F9D` / `24E96DB1`.
Surprising: real Chrome 158 clientIds are UPPERCASE hex; the other three are lowercase. Do not compare ids case-sensitively against anything external.

## A2 one clientId per document, new id on reload. PARTIAL

Test: A holds a1,a2; B holds b1; reload A; re-acquire a1 and query.
- chromium 145: a1==a2 (`44955348`), b1 differs (`8593299a`), after reload a1 = `80c9f2c3`. HOLDS.
- firefox 146: a1==a2 (`4bce108e`), b1 `1654334e`, after reload `190be292`. HOLDS.
- webkit 26: a1==a2 (`b159d242`), b1 `14a3913e`, after reload `da546f54`. HOLDS.
- chrome 158: a1==a2 (`E4636275`), b1 differs (`AAA6FE9D`), after reload a1 = `E4636275` (UNCHANGED). FAILS the "new id on reload" clause.

Follow-up A2b (id after a sequence of navigations in one tab, 8 samples each):
- chromium, firefox, webkit: 8 of 8 distinct ids (new id on every navigation of any kind).
- chrome 158: initial `21A7570B`, same after Playwright reload, location.reload(), goto same URL, goto another same-origin page (all `21A7570B`); cross-origin goto -> `E3C2B83C`; back to origin -> `678B3F07`; reload -> `678B3F07`. 3 distinct of 8.
Interpretation (observed, not proven): in Chrome 158 the lock clientId is stable across same-origin navigations and reloads of a tab (looks tab- or browsing-context-scoped), and changes only on cross-origin navigation. Design implication: "reload gets a new id" cannot be relied on in Chrome; an id that survives reload comes free there but not in Firefox/WebKit.

## A3 watcher death. HOLDS (crash case Chromium family only)

B holds `tab:B-*`, A waits, then B goes away. Latency = grant timestamp in A minus Node `Date.now()` taken just before the action (ms).

| case | chromium | firefox | webkit | chrome 158 |
|----|----|----|----|----|
| a page.close() | 1 | 5 | 2 | 4 |
| b goto other origin (127.0.0.1) | 25 | 4 | 96 | 6 |
| c goto same-origin page | 2 | 8 | 258 | 4 |
| d renderer crash (CDP Page.crash) | 1 | UNTESTABLE-HERE (no crash API) | UNTESTABLE-HERE | 243 |
| d' goto chrome://crash | 1 (ERR_ABORTED reported by goto, grant happened) | n/a | n/a | 258 |
| e window.close() from script (popup opened via window.open) | 1 | 5 | 3 | 4 |

All granted, all under 1000 ms. Surprising: WebKit same-origin navigation took 258 ms and cross-origin 96 ms (still within bound). `cdp.send('Page.crash')` never resolves for a crashed target (awaiting it hangs the test), so the test fires it without awaiting. Headless only; no bfcache retention observed in these cases (grants came promptly, so pages holding locks were not kept alive).

## A8 query() cost. HOLDS

20 pages, each holding 3 locks (60 held), 20 pending requests; 100 sequential query() calls from one page after 5 warmups. Query result confirmed 60 held / 20 pending in every engine.

| engine | min | p50 | p95 | p99 | max | mean (ms) |
|----|----|----|----|----|----|----|
| chromium | 0 | 0 | 0.1 | 0.3 | 0.3 | 0.044 |
| firefox | 0 | 0 | 1 | 1 | 1 | 0.09 |
| webkit | 0 | 0 | 1 | 1 | 1 | 0.11 |
| chrome 158 | 0 | 0.1 | 0.1 | 0.3 | 0.3 | 0.062 |

Caveat: performance.now() is coarsened (0.1 ms Chromium, 1 ms Firefox/WebKit), so values are upper-bounded by resolution. p95 is far below 5 ms everywhere.

## A9 EventTarget listener isolation. HOLDS (all four)

Three listeners, second throws: log `["1","2","3"]`, `dispatchEvent` returned `true` without throwing, error delivered to both `window.onerror` and an `error` event listener exactly once, `reportError` exists. Message text differs: Chromium/Chrome `Uncaught Error: boom`, Firefox/WebKit `Error: boom`.

## A10 AbortSignal teardown. HOLDS (all four)

- `addEventListener(..., {signal})`: listener ran once before abort, not after (count 1 -> 1).
- Pending `locks.request({signal})`: rejects `AbortError`, callback never ran, pending count 2 -> 0 after abort.
- `AbortSignal.any([ac.signal, AbortSignal.timeout(60000)])` exists in all four; pending request rejects `AbortError`, not granted.
- A granted lock with a signal that is aborted afterwards stays held (still in `query().held`), its promise not settled early.
Surprising: when the signal fires from `AbortSignal.timeout(100)` (alone or via `any`), the request rejects with `TimeoutError`, not `AbortError` (the signal reason propagates). Code must test `signal.aborted`/reason, not just `e.name === 'AbortError'`.

## A13 steal. HOLDS (all four)

B `request('x', {steal:true})` granted in chromium 2 ms, firefox 3 ms, webkit 2 ms, chrome 2 ms (Node-clock based). A's held-lock promise rejected `AbortError` in all four; query afterwards shows only B holding `x`, no pending.

## A14 LockInfo.clientId equals SW Client.id. FAILS in Chromium family; HOLDS in Firefox and WebKit

Service worker `/sw.js` (scope `/`, clients.claim) replies with `e.source.id` and `clients.matchAll({type:'window', includeUncontrolled:true})` ids; page controlled by the SW.
- chromium 145: page A lock `d561cdd1` vs SW source `a48aec7f`; page B lock `51c6f24a` vs SW `5ae3f9e5`; matchAll ids `[5ae3f9e5, a48aec7f]`. Lock ids NOT in matchAll. After reload: lock `f98d2f59` vs SW `c980858a`. FAIL.
- chrome 158: A lock `013EB89B` vs SW `152a801b`; B `8464C78C` vs `f7208c78`; not in matchAll; after reload lock still `013EB89B` (see A2) vs SW `5f377b63`. FAIL.
- firefox 146: A `6da6b479` == SW source, B `075c4c81` == SW source, both in matchAll, equal after reload (`c42438df`). HOLDS.
- webkit 26: A `4a55fa78` == SW, B `e5a12874` == SW, equal after reload (`942efe4d`). HOLDS.
Implication: a Chromium lock clientId cannot be mapped to a service worker Client. Chrome's lock ids are in a different id space (uppercase in 158), so no join between locks and `clients.matchAll()` in Chromium-family browsers.

## A15 leader handover latency and A19 grant order. HOLDS

5 pages opened in order, each requested `leader` (queue position confirmed before the next page opened). The holder was closed, then the next holder closed, etc. (4 handovers per trial, 5 trials = 20 handovers per engine). Latency = in-page grant timestamp minus Node timestamp before `page.close()`.
- A19: grant order was `0,1,2,3,4` (FIFO, oldest waiter first) in all 5 trials in every engine (20/20 handovers each). Informational; only observed headless with ordered queueing.
- A15 latency (ms), n=20 each: chromium min 0 / median 1 / max 2; firefox 4 / 6 / 9; webkit 1 / 3 / 12; chrome 158 2 / 2 / 4.
Per-trial latencies, webkit (largest spread): `[3,12,6,8] [1,1,1,3] [2,2,6,9] [2,2,4,10] [1,12,12,2]`.

## Not covered / caveats
- Headless only; no hidden-tab throttling, bfcache or freezing here (A4-A7 belong to another spike).
- WebKit is Playwright's build, not Safari. Renderer-crash case untestable outside Chromium.
- Timings include Playwright page.close() round trip skew (Node vs page clock on the same machine, ms resolution).

## Rerun
```
cd /Users/fsa/Projects/tabula-js/research/redesign-2026-12/spikes/s1-locks && /Users/fsa/Projects/tabula-js/node_modules/.bin/playwright test
```
(Starts `node server.mjs` on http://localhost:5301 automatically. Add `--project=chromium|firefox|webkit|chrome-real` or `-g A14` to narrow. Outputs in `out/`.)
