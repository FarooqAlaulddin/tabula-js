# Tabula 1.0 redesign: status

Branch: `redesign-1.0`. Plan: [MASTERPLAN.md](./MASTERPLAN.md). Every step lists the
command that proves its exit check and the result observed when it was run.

## Phase 0: make the record true

| Step | State | Proof |
|---|---|---|
| README known issues (M1, D1, D2/N3, D3), floor, no-new-adoption line | PASS | `README.md`, `packages/tabula/README.md` |
| BEHAVIOR.md drops the automated-freeze claim and says why | PASS | `grep -n "Not evidence" docs/BEHAVIOR.md` -> line 56 |
| Old plan stopped: PLAN.md superseded, P6-001, P6-002, P7-001 blocked | PASS | `node v1-milestone/validate.mjs` -> `Milestone valid: 31 tasks, acyclic dependencies, synchronized index.` |
| Exit: docs verification | PASS | `node scripts/verify-docs.mjs` -> exit 0, `{"browserSamples":3,...,"samples":7,"tarball":"thinkly-tabula-js-0.5.0.tgz"}` |

## Phase 0b: CI fix (D9)

| Step | State | Proof |
|---|---|---|
| Publish dry-run skipped only when `name@version` is already on npm; pack and verify still run; real publish of a published version fails; an unclear `npm view` result fails | PASS | `pnpm exec vitest run scripts/release-policy.test.js` -> 16 passed |
| Exit: the PR job's steps against the published 0.5.0 | PASS | `node scripts/release.mjs prepare --tag next` -> exit 0; `node scripts/release.mjs dry-run --tag next` -> `publish dry-run skipped: @thinkly/tabula-js@0.5.0 is already published ...; artifact verification passed`, exit 0 |

## Phase 1: consumer, contract, API review

| Step | State | Proof |
|---|---|---|
| First consumer named (Thread), its jobs and scenarios T1-T9 cite its code | PASS | `CONSUMER-THREAD.md` |
| Contract: every guarantee names its lane and limits | PASS | `docs/CONTRACT-v2.md` G1-G22, section 5 table |
| agy review of the contract, every finding resolved | PASS | 18 findings below, 17 accepted, 1 partly accepted |
| Codex review of the contract | BLOCKED | `codex exec` -> `ERROR: You've hit your usage limit ... try again at Dec 9th, 2026 11:59 PM.` Re-run the same prompt when the quota returns; see Owner actions |
| Substitute second critic (agy, `gemini-4-hydrogen-xhigh`, a different model from the first agy run; no Claude models) | PASS | same prompt and files; 16 findings (H1-H16), output `reviews/hydrogen-contract.md`; resolutions below; contract changes landed first, then the core |
| API freeze | PROVISIONAL | frozen on two critics; the Codex review re-runs when its quota returns (2026-12-09). Rule: any breaking Codex finding is fixed before Phase 8 (pack) |

### Question asked (both critics, read-only)

Files given: `docs/CONTRACT-v2.md`, `MASTERPLAN.md`, `CONSUMER-THREAD.md`,
`ASSUMPTIONS.md`, `RESULTS-S1.md` to `RESULTS-S7.md`, and Thread's presence, stream,
shell and updated sources. Questions, verbatim:

1. Which consumer need, browser change or spec ambiguity would force a BREAKING
   change to this API within the next year? Look at every type, result union, option,
   event and default.
2. Which guarantee (G1-G22) is wrong, unprovable in its named lane, or contradicted by
   the experiment results? Which promise is missing a stated limit (asynchronous loss,
   effects already started, coordination domain, no fairness)?
3. Can the first consumer (Thread: tab count per workspace, one EventSource through
   the leader with handover from the last event id, logout and version skew
   everywhere) implement every scenario T1-T9 with this API alone? What is missing or
   awkward?
4. Any race in the mechanism described (snapshot join by clientId, nudges, shared
   watchers, epochs on bfcache, freeze policy, open token confirmation, registry and
   remount) that the contract hides.

Commands: `agy -p "$(cat contract-prompt.md)" --model gemini-4-neon-high --mode plan
--sandbox --print-timeout 1200s` (exit 0); `codex exec -s read-only -C <repo> -o
codex-contract.md "$(cat contract-prompt.md)"` (exit 1, usage limit).

### agy findings and resolutions

| # | Sev | Finding | Resolution |
|---|---|---|---|
| F1 | blocker | `tokenParam` only on the opener side; a router can strip the token before `claim` | Accepted. `openParam` moved to `createTabula` options; the token is read once at creation |
| F2 | blocker | leader task lifecycle across suspend and freeze unspecified, conflicts with G15 | Accepted. `LeaderAbortReason` on the task signal; settling after `lost`/`frozen`/`suspended` is ignored and the task reruns; `run` allowed before ready, throws `destroyed` after |
| F3 | major | `M extends Record<string, unknown>` rejects interfaces; `meta` untyped; `announce` errors unspecified | Accepted. `M extends object`, second generic `P` for meta, `announce` throws `destroyed`/`invalid-argument` |
| F4 | major | no synchronous capability read; `ready` meaning after restore; `send` while initializing | Accepted. `capabilities()`, restore status order `suspended -> initializing -> active` then `restored`, `send` returns `not-ready` |
| F5 | major | `noopener` reads as `blocked`; COOP-severed proxy; window dropped on timeout; `target` breaks opaque name | Accepted. `target` removed, `noopener`/`noreferrer` rejected, `window` kept on timeout/superseded/aborted/suspended/destroyed, severed proxy dropped |
| F6 | minor | name limits and post-destroy behaviour unspecified | Accepted. 256 encoded chars, well-formed strings, `destroyed` from every mutating method |
| F7 | blocker | G1 hides overlap windows; a hung task pins the leader under `stop()` | Accepted. G1 limits list every overlap window; G15 states a never-settling task keeps the lock until destroy or pagehide |
| F8 | major | `members.list()` returning `[self]` when unsupported contradicts G6; `request()` throwing not probed | Accepted. `null` when unsupported; probe covers `request()` |
| F9 | major | G1, G3, G4, G5, G7, G10, G17, G18, G19, G22 overclaim or miss lane bounds | Accepted. Each narrowed in section 3 and the section 5 table |
| F10 | blocker | late joiner never hears earlier `meta`; self meta and restore unspecified | Accepted. G8: presence re-sent on epoch start, visibility, announce, and new member; self reflects `announce` at once |
| F11 | blocker | Thread T4/T5: frozen leader starves, cursorless successor, locks without channel | Partly accepted, in the consumer wiring (`CONSUMER-THREAD.md`, recipe 1): gate on all three capabilities, `release-leader`, relay `caught_up`, cursor request from peers. Rejected as a core change: the core cannot know an app's cursor; a cursor protocol is recipe material |
| F12 | major | logout and skew miss cached and initializing tabs; form POST can outrun `send` | Accepted in the consumer wiring and recipes 3 and 4: re-check on `restored` and boot, `send` synchronously before submit |
| F13 | blocker | snapshot can see the child's role before its `opened` message, giving false `owned-unverified` | Accepted. Child posts `opened` inside its grant callback before the nudge; `owned-unverified` only after a grace period |
| F14 | blocker | stale `WindowProxy` focuses the wrong window after ownership moved | Accepted. Proxy bound to the confirmed owner `epochId`; mismatch drops it and returns `already-open` |
| F15 | major | channel handlers run while frozen and can start queries and leader requests | Accepted. Frozen flag: no query or lock request while frozen, deferred to resume; app messages still delivered and documented |
| F16 | major | membership released before roles makes a departing owner look like 0.5 | Accepted. Roles and leader released before membership; residual window recorded in G13 |
| F17 | major | chained remount races; registry symbol unversioned | Accepted. Teardowns chain per namespace; symbol `tabula-js:v2:registry` |
| F18 | minor | fast bfcache round trip can rerun a task before the old run settles | Accepted. A registration never starts while its previous invocation is unsettled (G9, G15) |

### Substitute critic findings and resolutions

The critic labels them F1-F16; they are H1-H16 here to keep them apart from the agy table.

| # | Sev | Finding | Resolution |
|---|---|---|---|
| H1 | major | `held` can carry a `vacant` owner after the holder released | Accepted. `held.owner` excludes `vacant`; a vacant re-read reports `unknown` |
| H2 | major | `meta.from` undefined; open and closed unions unstated | Accepted. `from` is the sender's `epochId`; contract lists open and closed unions |
| H3 | major | `announce` per state; `undefined` meta ambiguous; token reuse and role binding | Accepted. `announce` allowed in every state before destroy and refuses `undefined`; the confirmation names its role; token stripping left to the router, a reused settled token is ignored |
| H4 | major | `timeoutMs` validation and grace default; self-owned `open`; window meaning; `pagehide(persisted false)` | Accepted. Validated, 10,000 ms default, 1,000 ms grace, self-owned returns `already-open` with no message, `window` is the opened window, non-persisted `pagehide` destroys |
| H5 | major | `options.signal` mapping; `claimId` for leader tasks; `done` on destroy with a hung task | Accepted. Signal maps to `stopped`; each task invocation gets `lease.claimId`; `done` settles at once on destroy |
| H6 | blocker | pending leader request survives `release-leader` freeze (S7 X2); API inside frozen `channel.on` | Accepted. Pending request withdrawn in the freeze listener; `claim`/`open` return `not-ready` while frozen, `send`/`announce` work |
| H7 | major | `query` capability, failed-probe `ready`, reads after destroy | Accepted. Failed probe still reaches `active` and resolves `ready`; `locks` supported with `query` unsupported is legal; reads after destroy are unknown/`null` |
| H8 | major | lanes overstated for G3, G4, G5, G9, G10 | Accepted. G3 Firefox/Safari hidden limit, G4 "no cap" replaced by the measured scale and forced-discard note, G5 lanes stated, G9 Firefox/Safari bfcache limit, G10 L3 includes pending watchers |
| H9 | minor | `reportError` fallback; G8 immediacy when unknown | Accepted. Fallback to `console.error` (already in the browser runtime) recorded in G20; G8 self entry stated only when `list()` is not `null` |
| H10 | blocker | `send` returning `not-ready` while initializing breaks Thread T6/T7 boot-time skew and logout | Accepted. Channel opens synchronously in `createTabula`; `send` returns `sent` from the first line; `not-ready` removed from `send` |
| H11 | major | no leader `yield()`; hidden-leader timer throttling in T5 | Partly accepted: recipe 1 documents throttling (server-side resume by cursor, not a timer) and yielding as `stop()` then `run()` again, which re-queues. Rejected as a core API: a `yield()` adds a second way to end a run with no case `stop()` plus `run()` does not cover |
| H12 | blocker | presence before the channel opens is lost; late hello race | Accepted. Channel opens before the membership lock; presence heard before the first snapshot is kept; presence posted at grant and at active |
| H13 | major | an unsettled task across suspend or freeze makes the registration hold the leader idle | Accepted. A registration with an unsettled invocation does not queue for the lock; leftover runs from an older epoch never keep it |
| H14 | major | release nudge lost when the channel closes synchronously | Accepted. `destroy()` keeps the channel until its locks are released, then sends a final nudge; `pagehide` relies on watcher grants (G13) |
| H15 | major | second `open` while pending reloads the popup; proxy misbinding; reload recovery | Accepted. A second `open` with a live pending window focuses it and returns the pending result; the reloaded-opener path (no proxy, `already-open` plus `focus-request`) stated |
| H16 | minor | registry schema; `decodeURIComponent` guard; 0.5 and 1.0 in one realm | Accepted. Registry entries are `{ version: 2, teardown }`; decode already guarded; same-document 0.5 plus 1.0 declared unsupported |

## Phase 2: evidence for the contract

| Step | State | Proof |
|---|---|---|
| Real Firefox (S8, headless, raw WebDriver BiDi, Firefox 161.0.1): bfcache with locks, popup after awaits, lifecycle events, `clientId` | PASS | `cd research/redesign-2026-12/spikes/s8-firefox-bidi && ./rerun.sh` -> `RESULTS-S8.md`, `out/digest.md` |
| A4 Firefox (release on `pagehide` restores bfcache) | FAILS -> contract narrowed | `iso`: held locks 0/5 cached, one pending request 0/5, release on `pagehide`/`beforeunload`/hidden 0/5 each, channel alone 5/5. G9 and G10 narrowed: a Tabula page is not bfcache-eligible in Firefox; cost is back-forward speed, not exclusion (S8 X1b: peer granted 0-2 ms after `pagehide`). Risk recorded in G10 |
| A26 Firefox (popup activation across awaits) | HOLDS | 5/5 sync, after `query()`, after 1.5 s; 6 s and no activation blocked 5/5 (blocker forced on). G17 limit updated |
| Firefox freeze absence and hidden throttling | HOLDS | no `freeze`/`resume`, `visibilitychange` 5/5, hidden timers about 1 tick/s. G3 and G11 limits updated |
| A2 Firefox (one `clientId` per document) | HOLDS | 60/60 same across a document's locks, 60/60 distinct per tab, 40/40 new per document |
| Firefox tab unloading (A23-like) | NOT MEASURED -> L5 | BiDi cannot open `about:unloads` and has no discard command; owner checklist |
| Real Safari (lane 4: A1, A3, A12, A20, A27, bfcache) | OWNER ACTION | needs Safari remote automation enabled; G9, G10, G17 Safari limits stay recorded as L4 |
| Exit: no guarantee rests on gate evidence | PASS | every Firefox/Safari dependency is either HOLDS evidence (S8) or a named limit with its lane (L4, L5) in `docs/CONTRACT-v2.md` section 3 and the section 5 table |

Note: at the first S8 launches Firefox's own updater moved the installed Firefox from 158.0.1 to 161.0.1; the harness then disabled updates in every temporary profile.

## Restructure (between Phase 2 and Phase 3)

The 0.5 source moves to `packages/tabula-legacy` (private, unpatched: import paths only) so the
defect invariants can run against 0.5 semantics while `packages/tabula` becomes 1.0. The 0.5
suites stay, pinned to 0.5 (Owner action 7).

| Step | State | Proof |
|---|---|---|
| Docs verify on the 0.5 docs | PASS | `node scripts/verify-docs.mjs --package compat/fixtures/0.5.0/package.tgz` -> exit 0, `{"browserSamples":3,...,"markdownFiles":64,"relativeLinks":254,"samples":7}` |

Rule: this proves the 0.5 docs only. The Phase 4 and Phase 8 exits run `node scripts/verify-docs.mjs`
with no `--package`, so it packs the fresh 1.0 tarball; a stale tarball cannot hide broken 1.0
links or API examples.

## Phase 3: runtime, simulation, prototype

| Step | State | Proof |
|---|---|---|
| Runtime interface and browser runtime | PASS | `packages/tabula/src/runtime.ts`; `node scripts/lint-platform-api.mjs` -> `platform API lint: 5 files, no violations` (the core reaches the platform only through the runtime); `pnpm exec vitest run scripts/lint-platform-api.test.js` -> `Tests 3 passed (3)` |
| Memory runtime with permitted schedules and engine profiles | PASS | `packages/tabula/src/memory.ts`; lane 1: `pnpm exec vitest run packages/tabula/test` -> `Test Files 11 passed (11)`, `Tests 341 passed (341)` (includes 60-seed G1 exclusion, 40-seed self-grant property, frozen reads, wire compatibility, contract-union drift guard) |
| Conformance promoted to lane 2 | PASS | `pnpm exec vitest run --config conformance/vitest.config.ts` -> `Tests 13 passed (13)`; `pnpm exec playwright test --config conformance/playwright.config.ts` -> `39 passed` (13 scenarios x Chromium, Firefox, WebKit, server 127.0.0.1:54137) |
| Composed barrier test, lane 1 | PASS | `packages/tabula/test/barrier.test.ts`: 48 cells (grant, nudge, release barriers x freeze, bfcache, destroy, crash x channel on/off x engine profile), each asserting it reached its barrier |
| Composed barrier test, lane 3 (raw CDP, real Chrome `--headless=new`) | PASS | `node lane3/run.mjs barrier` -> `chrome Chrome/158.0.8127.108 ... server 127.0.0.1:54200`, `SUMMARY 24 passed, 0 failed of 24`; each cell asserts its precondition (freeze/resume fired with a >= 1 s frozen gap, `pageshow.persisted`, `Target.targetCrashed`, the gate waiting at the barrier); no Chrome or listener left after the run |
| Defect found by lane 2 and fixed at the root: a leader read itself as vacant after its own grant | PASS | every local lock transition goes through one function and reads overlay this epoch's own locks; seeded property test failed 41/42 seeds before the fix, passes 40/40 after; named regression in conformance scenario 13 |
| Contract mismatch fixed: reads and presence while frozen | PASS | `packages/tabula/test/frozen.test.ts`: 6 of 8 failed before the fix, 8/8 after; G6 states that a frozen epoch reads unknown |
| Contract drift fixed: `send` declared an unreachable `not-ready` | PASS | the current epoch is created synchronously and never cleared, so the result is removed; `test/contract.test.ts` compares 11 public unions between the contract and `core.ts` (re-adding `not-ready` fails it) |
| Lane 1 tests typechecked | PASS | `pnpm --filter @thinkly/tabula-js typecheck` runs `tsc --noEmit && tsc -p tsconfig.test.json`, both clean |
| Exit: conformance passes on the memory runtime and three engines; the barrier test passes on the prototype | PASS | rows above |

Release gates that still describe 0.5 and are red on this branch until Phase 8 regenerates them:
`pnpm package:check` (`tarball contents differ; unexpected=[package/dist/core-<hash>.d.cts, package/dist/core-<hash>.d.ts]`,
the file list is 0.5's), `pnpm api:check` (the baseline in `v1-milestone/api-baselines` is the 0.5 API) and
`pnpm docs:check` (the package docs are 0.5's until Phase 8). The Phase 8 exit requires all three green on the 1.0 tarball.

### Budget

Measurement rules, fixed so the number cannot drift:

- Files that count: `packages/tabula/src/core.ts`, `index.ts` and `runtime.ts`, i.e. everything a browser build ships. `memory.ts` and `testing.ts` are test support and do not count.
- Lines: every physical line, blank and comment lines included, as `wc -l` prints them.
- Size: `pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c`.
- Limits: 1,500 lines and 8,192 B. They were recommended by the plan review and are not yet confirmed by the owner. The budget is met with readable code or not at all: no merged statements, one-letter names, clever chaining, or removal of comments that state an invariant. If honest code goes over, the measured size and what pushed it over are recorded here as an owner decision; features and readability are not cut to fit.

| Point | Lines | Gzipped |
|---|---|---|
| First prototype (core + runtime only; index.ts was not measured then) | 1,291 + 118 = 1,409 | 6,640 B |
| After H1-H16 (core + runtime only) | 1,349 + 117 = 1,466 | 6,871 B |
| After the self-grant and frozen-read fixes, then removal of duplication and dead code (core + index + runtime) | 1,330 + 31 + 115 = 1,476 | 6,988 B |
| After removing the unreachable `send` result and adding the wire-compatibility rule | 1,332 + 31 + 115 = 1,478 | 6,970 B |

The last step removed duplicated paths (four shared helpers replacing repeated try/catch, rebuild and freeze-and-resolve code), dead state (an unread registry version, a write-only hold state, a settled flag made redundant by promises settling once, and a flag that always equalled `frozen`) and pass-through wrappers, and shortened multi-line comments to one line each with their guarantee ids kept. The wire envelope's one-letter keys are a deliberate size choice and carry a legend in `core.ts`. Command output (2026-12-06):

```
$ wc -l packages/tabula/src/core.ts packages/tabula/src/index.ts packages/tabula/src/runtime.ts
    1332 packages/tabula/src/core.ts
      31 packages/tabula/src/index.ts
     115 packages/tabula/src/runtime.ts
    1478 total
$ pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c
    6970
```

## Owner actions

1. Phase 0b: the same job on GitHub runs only after a push, which this run does not do.
2. Codex reviews (contract before API freeze, core before Phase 5): the Codex account hit its usage limit until 2026-12-09. The prompts are kept in `research/redesign-2026-12/reviews/`; re-run them and resolve the findings.
3. Contract and consumer sign-off for Thread (`CONSUMER-THREAD.md`, `docs/CONTRACT-v2.md`).
4. Lane 4: enable Safari remote automation (`safaridriver --enable`) and run the Safari checks (A1, A3, A12, A20, A27, bfcache release); it runs visible.
5. Lane 5 manual checklist: real Firefox tab unloading (`about:unloads`), real-click popups in Firefox and Safari, OS sleep, PWA window, private windows, notification-click focus, headed hidden tabs.
6. Accept the recorded Firefox bfcache risk (G10: a Tabula page is never bfcached in Firefox).
7. Port or retire the 0.5 suites: `demo/` (with `scripts/build-demo.mjs`), `packages/example-excalidraw`, `e2e/` (the 0.5 browser suite) and `compat/` (the 0.2-0.4 cross-version suite, which the Phase 8 mixed-deployment test supersedes). Until the owner decides they are kept, pinned to 0.5: dev configs resolve `packages/tabula-legacy/src`, and the demo and compat builds install the published 0.5.0 tarball (`compat/fixtures/0.5.0/package.tgz`) instead of packing `packages/tabula`.
