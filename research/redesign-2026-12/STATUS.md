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
| Codex review of the contract | REPLACED | `codex exec` -> `ERROR: You've hit your usage limit ... try again at Dec 9th, 2026 11:59 PM.` Owner decision 2026-12-07: Codex is skipped and replaced by agy `gemini-4-carbon-high` (a third model, no Claude models); see "Third critic" below |
| Substitute second critic (agy, `gemini-4-hydrogen-xhigh`, a different model from the first agy run; no Claude models) | PASS | same prompt and files; 16 findings (H1-H16), output `reviews/hydrogen-contract.md`; resolutions below; contract changes landed first, then the core |
| API freeze | PASS on three critics | frozen on agy and the substitute critic; the third critic (Codex's replacement) changed the API after the freeze, and every change is listed under "API changes after the freeze" with 0.7.0 re-packed and its checks re-run |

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
| Firefox tab unloading (A23-like) | NOT MEASURED (lane 5 dropped, owner decision, 2026-12-16) | BiDi cannot open `about:unloads` and has no discard command; owner checklist |
| Real Safari (lane 4: A1, A3, A12, A20, A27, bfcache) | PASS (2026-12-16) | `node lane4/run.mjs` on Safari 27.2 -> 14 passed, 0 failed; results in `docs/SAFARI-CHECKLIST.md`; popup blocking and private windows not run (lane 5 dropped, owner decision, 2026-12-16) |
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

### Release gates

The three release gates check the 1.0 package on this branch and are green; none is carried red into later phases.

- `pnpm package:check` packs `packages/tabula` and checks the exact tarball file list (a stable `dist/core.js` shared ESM chunk; self-contained `index.d.ts` and `testing.d.ts`), runs a strict TypeScript consumer and Node ESM and CJS consumers of the tarball, a browser smoke test, and the 8,192 B gzip budget.
- `pnpm docs:check` runs twice. The 1.0 run checks every Markdown link, the `packages/tabula/README.md` samples (compiled, and the browser sample executed headless) and its API tables against the packed exports, and compiles the API block of `docs/CONTRACT-v2.md` against the packed declarations: each of 16 named contract types, `createTabula` and the error code is mutually assignable with the packed type (negative control: adding `'evicted'` to the contract's `EndReason` fails it with TS2344 on `EndReason` and the four types that contain it). The `--legacy` run checks the 0.5 READMEs (`README.md`, `packages/tabula-legacy/README.md`) against the published 0.5.0 tarball.
- `pnpm api:check` regenerates the baseline from the packed declarations and fails on any difference or on an untracked baseline directory. The new API was first frozen under the working label `1.0.0-next.0`; after the owner's decision it is frozen as `v1-milestone/api-baselines/0.7.0`, the only baseline for the new core. The 0.5.0 baseline is kept. Rule: a commit that changes the public API updates the baseline in the same commit and adds a line under "API changes after the freeze" below, with the reason. Negative control: a commit that adds one export (`LockTable`) in a throwaway worktree fails `api:check` with exit 1 on the baseline diff.

Output on commit 9e2c9f1 (2026-12-07):

```
$ pnpm package:check   -> exit 0
{"package":"@thinkly/tabula-js@1.0.0-next.0","tarballFiles":18,"typescript":{"minimum":"5.7.2","latest":"7.0.2"},"bundle":{"gzipBytes":7052,"minifiedBytes":20862},"gzipBudgetBytes":8192}
$ pnpm docs:check      -> exit 0
{"browserSamples":1,"contractTypes":18,"documentedPackage":"@thinkly/tabula-js","docSet":"1.0","markdownFiles":66,"relativeLinks":257,"samples":2,"tarball":"thinkly-tabula-js-1.0.0-next.0.tgz"}
{"browserSamples":3,"contractTypes":0,"documentedPackage":"@thinkly/tabula-js","docSet":"0.5","markdownFiles":66,"relativeLinks":257,"samples":7,"tarball":"package.tgz"}
$ pnpm api:check       -> exit 0
```

API changes after the freeze:

- Commit `fix: core review findings C1-C25` (testing entry only; the main entry's declarations are unchanged): `DocumentFaults` exported; `WorldOptions.queryLatency` and `channelJitter`; `EngineProfile` adds `firefox-161`, `webkit-26`; `DocumentOptions.clientId`, `secure`, `coop`; `MemoryDocument.faults`, `reload()`, `windows`; `MemoryWindow.gone`; `World.uuid()`, `World.waits()`. Reason: the review found the simulation kinder than browsers (C22); the realistic simulation and its fault injection are what reproduce C1-C25. The baseline `1.0.0-next.0` was regenerated in the same commit.
- Commit `chore: version 1.0.0`: no API change. The baseline `v1-milestone/api-baselines/1.0.0` is added in the same commit; `diff -r` against `1.0.0-next.0` differs only in the version, the package tree hash and the tarball file name.
- Commit `chore: release the new core as 0.7.0, not 1.0.0` (owner decision, 2026-12-07: the redesign is a large change, not a stable 1.0): no API change. Baseline `1.0.0` removed (never published), `v1-milestone/api-baselines/0.7.0` added in the same commit; `diff -r` against `1.0.0-next.0` differs only in the version, the package tree hash and the tarball file name.
- Commit `fix: third critic findings K1-K14 and R1-R18`, baseline `0.7.0` regenerated in the same commit (`diff` against `1.0.0-next.0`). Main entry: `Status` adds `frozen` (K2: a frozen instance says so); `LeaderAbortReason` adds `completed` and `error` (K1: the task signal aborts however the invocation ends); `OpenResult`'s `owner` narrowed to the owned case (K13: an open result always names a holder); `WindowLike.close()` (K3: a window that is not ours is closed); `announce(meta: P & ({} | null))` (K4a: `undefined` is refused, and now by the type too); `send` takes no data argument when the message type allows `undefined` (K4b). Testing entry: the same, plus `Runtime.now()` removed (nothing called it), `Runtime.clearTimeout` documented to ignore null, and the memory runtime's test hooks used by the R10 cells and R14-R16 (`Task.timer` and `port`, `World.options` readable, `World.timersOf`, `World.hasPendingDelivery`, `MemoryWindow.severed` and `close()`, `MemoryWindow.opener` reassignable). The `0.7.0` declaration files are now tracked (`git add -f`: a `dist` ignore rule had kept them out of the commit that created the baseline; its manifest's hashes were already checked).
- Commit `chore: remove the 1.0.0-next.0 API snapshot` (owner decision: no 1.0.0): no API change. The pre-decision snapshot `1.0.0-next.0` is removed; `0.7.0` is the frozen baseline. The lines above that cite it are the record of what was compared at the time.
- Commit `fix: re-nudge peers once the lock table stops listing a release` (owner decision, 2026-12-07), baseline `0.7.0` regenerated in the same commit. Testing entry only (the main entry's declarations are unchanged): `WorldOptions.releaseLag`, which models WebKit settling a release before `query()` drops the lock, and the private `World.drop` it uses.
- Commit `docs: bring the checklists, banners and package metadata up to 0.7`: no API change. The package description and keywords change, so the baseline `0.7.0` records the new package tree hash and nothing else.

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
| After G21 meta copying and freezing (N1) and the `WindowLike` export | 1,346 + 32 + 115 = 1,493 | 7,038 B |
| After the core review fixes C1-C25 (see Core hardening) | 1,516 + 32 + 132 = 1,680 | 7,835 B |
| After the third critic's fixes K1-K14 and R1-R18 (see Third critic) | 1,623 + 32 + 125 = 1,780 | 8,160 B (8,179 B as the package gate measures it) |
| After the WebKit trailing-release fix (G5, found by the e2e port) | 1,644 + 32 + 125 = 1,801 | 8,238 B (8,265 B as the package gate measures it) |

The third row's step removed duplicated paths (four shared helpers replacing repeated try/catch, rebuild and freeze-and-resolve code), dead state (an unread registry version, a write-only hold state, a settled flag made redundant by promises settling once, and a flag that always equalled `frozen`) and pass-through wrappers, and shortened multi-line comments to one line each with their guarantee ids kept. The wire envelope's one-letter keys are a deliberate size choice and carry a legend in `core.ts`. Command output (2026-12-07):

```
$ wc -l packages/tabula/src/core.ts packages/tabula/src/index.ts packages/tabula/src/runtime.ts
    1346 packages/tabula/src/core.ts
      32 packages/tabula/src/index.ts
     115 packages/tabula/src/runtime.ts
    1493 total
$ pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c
    7038
```

**Owner decision: the line limit (decided 2026-12-07: the limit is raised to the measured size of the reviewed core, 1,680 lines; the 8,192 B size limit stands).** The C1-C25 fixes take the core to 1,680 lines, 180 over the 1,500 target; the size, 7,835 B, stays under 8,192 B. What pushed it over: the abort check inside the claim grant and handle-scoped signal listeners (C1), hold-scoped leader bookkeeping (C2, C10, C12), the teardown chain that destroy and restore wait on (C4, C5), the snapshot-first start with freeze and fault handling (C6, C11, C14), the overlay republish at resume (C7), the guarded platform reads and the insecure-origin id fallback (C8), emitter removal during an emit (C9), fresh-snapshot open decisions (C13, C15) and first-snapshot events (C19). Each is a contract rule with a test that failed before it. The code was not compressed to fit. Command output (2026-12-07):

```
$ wc -l packages/tabula/src/core.ts packages/tabula/src/index.ts packages/tabula/src/runtime.ts
    1516 packages/tabula/src/core.ts
      32 packages/tabula/src/index.ts
     132 packages/tabula/src/runtime.ts
    1680 total
$ pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c
    7835
```

**Owner decision: the line limit after the third critic (decided 2026-12-07: the limit is raised to 1,780 lines, the measured size after the third critic's fixes; the 8,192 B size limit stands).** The fixes take the core from 1,680 to 1,780 lines; the size, 8,160 B from source and 8,179 B as the package gate measures the packed bundle, stays under 8,192 B. What pushed it over, each a contract rule with a test that failed before it (`test/hardening-carbon.test.ts`): no observation before the membership lock is held (R1); nothing turns active, is requested or applied while frozen, including a snapshot read before a freeze (R2); reads unknown and no leader task after `resume` until a fresh snapshot, with the `frozen` status (R3, K2); a listener never called after its signal aborted (R5); argument checks for options, signals and handle listeners (R12.1, K6); the lingering channel closed at `pagehide` (R7); claim refusal order (R8); the membership lock wherever locks work, and vacant events after a restore (R9); joined opens with per-caller signals and confirmation by token (R11, K13); the task signal aborted on completion (K1); same-origin `open` URLs and `WindowLike.close` (K3); a lock lost to a steal read as unknown, never vacant, until a later snapshot (R10). The size went over 8,192 B on the way (8,284 B) and was brought back by removing code, not by compressing it: duplicated argument checks merged into one rule each (name, URL, `features`, the `on` methods), a redundant `frozen` test where the status already says it, a settled flag that duplicated the pending-open map, `Runtime.now()`, which nothing called, a browser lock adapter that only repeated the native `navigator.locks` shape, a listener wrapper that repeated the destroyed check every `on` already makes, null guards around `clearTimeout`, which ignores null, wrappers around the native timers (now bound), and a separate options check that the namespace check already makes (no options has no namespace: the same `invalid-argument`). The package gate measures the built `dist` bundle, 19 B above the source measure, so both are recorded. Command output (2026-12-07):

```
$ wc -l packages/tabula/src/core.ts packages/tabula/src/index.ts packages/tabula/src/runtime.ts
    1623 packages/tabula/src/core.ts
      32 packages/tabula/src/index.ts
     125 packages/tabula/src/runtime.ts
    1780 total
$ pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c
    8160
```

**Owner decision: both limits after the WebKit trailing-release fix (decided 2026-12-07: the line limit is raised to 1,801 and the size limit to 8,265 B as the package gate measures it, the measured size after the fix).** Porting `e2e/` to 0.7.0 found a WebKit failure: in 3 of 300 runs of the roles spec a peer read a released role as owned for more than 5 s. Cause, from traces of failing runs: WebKit settles a lock request (the releaser then sends its nudge) before `locks.query()` stops listing the lock, so a peer that refreshes on that nudge reads the old owner and keeps it until the 15 s backstop. What pushed the core over: the releaser now remembers the lock names it released with a nudge; while its own snapshot still lists one of them as held by this client it reads the table again, and once no snapshot does it nudges the peers a second time (G5). The set is limited to locks this instance released, so a lock taken by a steal or a re-claim is never chased (an earlier draft that checked every lock the client was listed for looped on a stolen role and failed R10). Proof: lane 1 `observation.test.ts` (a role release and a leader release under a simulated 50 ms table lag; both fail without the fix), the WebKit roles spec 300 of 300 with the fix. The memory runtime gains a `releaseLag` option that models the lag. The code was not compressed to fit. Command output (2026-12-07):

```
$ wc -l packages/tabula/src/core.ts packages/tabula/src/index.ts packages/tabula/src/runtime.ts
    1644 packages/tabula/src/core.ts
      32 packages/tabula/src/index.ts
     125 packages/tabula/src/runtime.ts
    1801 total
$ pnpm exec esbuild packages/tabula/src/index.ts --bundle --minify --format=esm | gzip -9 | wc -c
    8238
```

Before the review fixes, 1,493 lines left 7 under the limit. A further fix that crosses it is recorded here as an owner decision with its size and cause; the code is not compressed to fit.
## Phase 4: the core

| Build step | State | Lane 1 proof (`packages/tabula/test`) |
|---|---|---|
| 1. Supervisor, epochs, held-lock deferreds and teardown | PASS | `lifecycle.test.ts` (G9 one lifetime per epoch, G13 teardown leaves no lock), `barrier.test.ts` (48 cells); invariants D2, N3 |
| 2. Capability probe, `ready`, `status`, registry | PASS | `calls.test.ts` (ready, restore order, destroyed), `lifecycle.test.ts` (G14 one instance per namespace per realm); invariants M3, N4 |
| 3. Name codec, including the 0.5 authority names | PASS | `contract.test.ts` (wire compatibility and names), `calls.test.ts` (name validation); lane 2 G21 names on three engines |
| 4. Snapshot: refresh, coalescing, (epoch, sequence), nudges | PASS | `observation.test.ts` (G2-G8), `local-overlay.test.ts` |
| 5. Members and shared watchers | PASS | `observation.test.ts` (G4 departure discovered, G5 eventual discovery); invariants M1, D3 |
| 6. Leader registrations and the freeze policy | PASS | `leader.test.ts` (G12, G15), `lifecycle.test.ts` (G11 freeze), `frozen.test.ts`; invariant D8 |
| 7. Roles and handles | PASS | `roles.test.ts` (G16), `g01-exclusion.test.ts` (G1, 60 seeded schedules); invariants D5, D6, D7, M4 |
| 8. Open | PASS | `roles.test.ts` (G17 open decides synchronously), `calls.test.ts` (open token, open argument checks); invariant N7 |
| 9. Channel, emitter, errors and frozen reads | PASS | `messaging.test.ts` (G19, G20, G21), `frozen.test.ts` (G11); invariants M2, M5, N1, N2, N5, N6 |

### Defect invariants (MASTERPLAN section 12)

`packages/tabula/invariants/` runs every property twice through one adapter interface: on the 1.0 core (memory runtime) the property must hold, and on 0.5.0 (`packages/tabula-legacy`, simulated locks, channel and storage) the test asserts that the property is violated and that the violation matches the defect. Each check asserts its own preconditions (for example, B is listed before it hides; the clock really moved; A is leader before it freezes) before it measures the property. All 22 ledger ids are covered.

| ID | Property | 1.0 | Observed on 0.5.0 |
|---|---|---|---|
| M1 | a hidden tab that keeps its document is never dropped from the member list by peers | PASS | after 360 s hidden, A lists only itself, without B |
| D3 | after a forward clock jump of 1 h, peers still list each other | PASS | A lists only itself; B lists both |
| D1 | an invalid call made before ready does not drop the valid calls queued after it | PASS | peer received [k1] of [k1,k2]; the sender is unusable |
| M6 | calls run in the order the app made them, also a call issued by a listener during the flush | PASS | peer received the updates in the order a,c,b |
| D2 | destroy while a claim waits leaves no lock held, and a remount can claim | PASS | after destroy, `tabula-js:v1:app:view:editor` is still held; the remount's claim returns held |
| N3 | destroy while the platform faults on the way out still releases every lock | PASS | after a faulting destroy, the view lock is still held |
| M2 | a throwing app listener does not stop core handling | PASS | after throwing listeners the instance is unusable, not leader, and does not list B |
| M3 | a second instance for one namespace in one document is refused, not silently merged | PASS | a second instance is created and shares the first one's id |
| N4 | two namespaces in one document keep independent tab identities | PASS | namespaces `one` and `two` report the same id |
| D4 | clearing localStorage does not change who owns the leader or a role | PASS | after the clear, peers see the new leader as null |
| D5 | when two tabs open one role at once and it ends up claimed, neither reports a timeout | PASS | the role is owned, but one open reported a timeout |
| D6 | a claim made while peers verify that a dead owner is gone succeeds | PASS | the claim returns `held` with owner null |
| D7 | a namespace that is a prefix of another never sees, or damages, the other's roles | PASS | a later tab of `a:view` sees `editor` owned by null |
| M4 | a freshly loaded document owns no role until its app claims one | PASS | the reloaded document owns `editor` without any claim() call |
| M5 | no protocol-internal event reaches a public listener | PASS | public listeners were given `event:view:intent-claim` |
| N1 | mutating a value returned by a read does not change what later reads return | PASS | a nested value read back as 99 after a caller mutated it |
| N5 | mutating a member or owner object returned by a read does not change later reads | PASS | a later read returned `visible: false` and a forged id |
| N2 | peers that receive the same app updates in different orders agree on the set of keys | PASS | each peer admitted 1,024 keys, and the two sets differ (k0 against k1024) |
| N6 | a send after destroy is reported to the caller instead of being accepted silently | PASS | `Channel.send` after close returned a message id |
| N7 | open decides synchronously: the window opens in the same call stack as open() | PASS | window.open was first called after 1 microtask |
| D8 | a frozen leader under the release-leader policy lets another tab lead | PASS | 30 s after A froze, B is not leader |
| D9 | the release dry-run step passes on an already-published version | PASS | `release.mjs` before 9443bc7 ran `npm publish --dry-run`, which npm refuses for the published 0.5.0 (reconstructed from that script's text, not re-run against the registry) |

Defect found by the invariants and fixed at the root: N1 showed that a peer's announced `meta` was returned live, so a caller could change what later reads returned. G21 was narrowed first (announced meta, one's own and peers', is copied on entry and frozen through plain objects and arrays; Map, Set, Date and typed-array contents are copies but cannot be frozen), then the core copied and froze it. Three tests failed on 1.0 before the fix (the N1 check, which ran as an expected failure until then, and the new meta tests) and pass after; the expected-failure option was then removed from the invariant helper, so no invariant can be marked as failing; `messaging.test.ts` "G21 announced meta" covers own and peer meta, a cycle, and a typed array.

### Exit

| Check | State | Command and result (2026-12-07) |
|---|---|---|
| Lane 1 | PASS | `pnpm exec vitest run packages/tabula/test` -> `Test Files 11 passed (11)`, `Tests 343 passed (343)` |
| Defect invariants | PASS | `pnpm exec vitest run packages/tabula/invariants` -> `Test Files 5 passed (5)`, `Tests 46 passed (46)` |
| Lane 2, memory runtime | PASS | `pnpm exec vitest run --config conformance/vitest.config.ts` -> `Tests 13 passed (13)` |
| Lane 2, browsers | PASS | `pnpm exec playwright test --config conformance/playwright.config.ts` -> `39 passed` (Chromium, Firefox, WebKit; server 127.0.0.1:54137) |
| Budgets | PASS | 1,493 lines (limit 1,500), 7,038 B gzipped (limit 8,192); see Budget |
| Platform API lint | PASS | `pnpm lint:platform` -> `platform API lint: 5 files, no violations` |
| Typecheck | PASS | `pnpm typecheck` exit 0 (package: `tsc --noEmit && tsc -p tsconfig.test.json`, covering src, test and invariants) |
| Whole repository tests | PASS | `pnpm test` -> `Test Files 33 passed (33)`, `Tests 662 passed (662)` |
| Release gates | PASS | see Release gates |

## Core hardening (review findings C1-C25)

The core reviews (agy and the substitute critic, `reviews/core-agy.md`, `reviews/core-hydrogen.md`) were merged into one ledger, C1-C25. Order of work, as asked: the simulation was made realistic first (C22) and lane 1 rerun on the unchanged core (62 failed, 411 passed); each finding was then reproduced by a test that failed on the unchanged core, fixed at its rule, and the contract updated. Tests are in `packages/tabula/test/hardening-*.test.ts` and `memory-realism.test.ts`.

| ID | Result | Rule that now holds (contract) | Before the fix |
|---|---|---|---|
| C1 | FIXED | a claim aborted before its grant releases the lock and returns `aborted`; signal listeners end with the handle or registration (G16, G15) | claim returned `claimed`; a lock and a listener stayed |
| C2 | FIXED | the leader lock is held for the active registrations' hold, not for an older run's epoch (G15) | lock held after the last registration stopped |
| C3 | FIXED | releasing is allowed while frozen; only requests wait (G11, G15) | `stop()` while frozen kept the lock |
| C4 | FIXED | destroy, restore and the next instance wait for every earlier release, including a pagehide-ended epoch (G13, G14) | destroy resolved with locks held; restore requested first |
| C5 | FIXED | teardown state is set before any callback, so re-entrant destroy shares one promise (G13) | a second promise; remount threw `duplicate` |
| C6 | FIXED | no lock request and no read without a snapshot; a throwing first query makes `query` unsupported; freeze during start waits for resume (G2, G6, G11) | empty reads published; probe requested while frozen |
| C7 | FIXED | this epoch's own releases show at resume, before the refresh (G6) | owner read as self after resume (11 seeds) |
| C8 | FIXED | an insecure or sandboxed origin starts: `locks` unsupported, ids from `getRandomValues` (G2) | `TypeError: g.crypto.randomUUID is not a function` |
| C9 | FIXED | a listener removed, aborted or destroyed during an emit is not called (G20) | called in the same emit; `active` after `destroyed` |
| C10 | FIXED | tasks start only under the grant that is still live (G15) | tasks started after suspend or freeze |
| C11 | FIXED | the capability probe belongs to its epoch (G9, G13) | probe requested after destroy |
| C12 | FIXED | a failed leader request is asked again at the backstop (G15) | the queue wedged |
| C13 | FIXED | open timeouts and confirmations are decided on a fresh snapshot (G11, G17) | `timeout` instead of `opened` |
| C14 | FIXED | an epoch ended during activation starts nothing (G13) | a live backstop timer after destroy |
| C15 | FIXED | the `owned-unverified` grace restarts when the role goes vacant (G17) | never settled |
| C16 | ALREADY FIXED | announced meta is copied and frozen (G21), commit 8efb0df | n/a |
| C17 | FIXED | locks without `query` make `open` answer `unsupported` (G2, G17) | `not-ready` |
| C18 | FIXED | `open` checks its URL type; a throwing `window.open` is `blocked`, a throwing `focus` marks the window gone (G17, G21) | invalid URLs accepted; throws escaped |
| C19 | FIXED | the first snapshot, and the first after restore, is reported as a change from unknown (G6) | no leader or role events |
| C20 | FIXED | member lists compare roles element-wise and meta with `Object.is` (G8) | `['a\0b']` equal to `['a','b']`; NaN meta changed every refresh |
| C21 | FIXED | `destroyed` is checked before arguments; not-ready before aborted before unsupported (calls list) | wrong code or order |
| C22 | DONE | the simulation is realistic: query timing, delivery jitter, engine bfcache and name rules, faults (`memory-realism.test.ts`, 12 tests) | n/a |
| C23 | FIXED | departures are noticed by watchers; the one nudge follows the real release (G4) | survivors posted nudge storms |
| C24 | FIXED | `core.ts` cites no undefined review tag | many |
| C25 | COVERED, not reproduced | steal x freeze, bfcache, remount, and paused grants under keep and release-leader: all cells pass before and after (`hardening-leader`, `hardening-lifecycle`) | passed |

Rejected: none. Not reproduced on the unchanged core, naming the test that should have caught it: freeze before the first snapshot (`hardening-lifecycle`, reachable only through a held query answer), C14 "emits neither members nor restored", the C1 refused-claim listener balance, the C18 COOP window, the first C20 NUL case, and every C25 cell.

Tests broken by the realistic simulation on the unchanged core:

| Test | Verdict |
|---|---|
| `local-overlay.test.ts` "reads reflect this epoch's own grants and releases", 11 seeds | real core defect, C7; green after the fix |
| `messaging.test.ts` "a peer still initializing receives once its channel is open" | test assumed 1 ms delivery; now advances 3 ms |
| `barrier.test.ts` "barrier grant, event remount" (chrome-158, chromium-145) | test oracle recorded the grant at callback time; now at request time |

Exit (2026-12-07, commit `fix: core review findings C1-C25`):

| Check | State | Command and result |
|---|---|---|
| Lane 1 | PASS | `pnpm exec vitest run packages/tabula/test` -> `Test Files 16 passed (16)`, `Tests 427 passed (427)` |
| Defect invariants | PASS | `pnpm exec vitest run packages/tabula/invariants` -> `Tests 46 passed (46)` |
| Lane 2, memory runtime | PASS | `pnpm exec vitest run --config conformance/vitest.config.ts` -> `Tests 13 passed (13)` |
| Lane 2, browsers | PASS | `pnpm test:conformance` -> `63 passed` (scenarios 39, recipes 12, mixed 0.5.0 and 1.0 9, insecure origin 3) |
| Typecheck, lint | PASS | `pnpm typecheck` exit 0; `pnpm lint:platform` -> `5 files, no violations`; `pnpm exec biome check .` -> no errors |
| Whole repository tests | PASS | `pnpm test` -> `Test Files 39 passed (39)`, `Tests 755 passed (755)` |
| Budget | PASS | 1,680 lines (limit raised by the owner from 1,500 to the measured 1,680), 7,835 B (limit 8,192); see Budget |

## Third critic (agy `gemini-4-carbon-high`): findings K1-K14 and R1-R18

Codex was skipped by owner decision (2026-12-07) and replaced by agy on `gemini-4-carbon-high`, a third model. It reviewed the contract (`reviews/carbon-contract.md`, findings F1-F14, here K1-K14) and the core (`reviews/carbon-core.md`, F1-F18, here R1-R18), both with the same prompts as the first two critics. Each fixed finding has a test in `packages/tabula/test/hardening-carbon.test.ts` (21 tests) that fails on the core before the fix (checked with the fix stashed) and passes after it; the simulation findings (R13-R16) were fixed in `memory.ts` first, with `memory-realism.test.ts`.

### Core (R1-R18)

| ID | Result | Rule that now holds (contract) | Before the fix |
|---|---|---|---|
| R1 | FIXED | nothing is observed before this epoch holds its membership lock (G3, G13) | a restore read the old epoch's locks as live owners |
| R2 | FIXED | nothing turns active, is requested or applied while frozen; a snapshot read before a freeze is not applied after it (G11) | `active`, `ready`, presence and a watcher request while frozen |
| R3 | FIXED | after `resume`, reads are unknown and no leader task starts until a fresh snapshot (G1, G6, G15) | own `self: true` published while another tab led; a task started after a steal |
| R4 | NARROWED | a lock granted just before `freeze` or `pagehide`, whose callback has not run, cannot be released then (no handle before the callback, S1 A10); stated in G10 and G11 limits | n/a: platform limit |
| R5 | FIXED | a listener is never called once its signal aborted, even when another abort listener emits first (G20) | called with an aborted signal |
| R6 | FIXED | options, signals and `features` are checked at call time and throw `invalid-argument` before anything starts; an `open` whose `window.open` ends the instance settles `destroyed` or `suspended` (G16, G17, G21) | a claim that never settled, a raw `TypeError`, a popup and a timer left behind |
| R7 | FIXED | a `destroy()` still waiting for releases closes its lingering channel at `pagehide` (G10) | the open port kept the page out of the bfcache |
| R8 | FIXED | a refused claim answers not-ready, then aborted, then unsupported, then held (G16) | `held` after an abort; `held` for a rejected request |
| R9 | FIXED | the membership lock is held wherever locks work; after a restore, roles last heard owned and now vacant are announced (G3, G6) | no membership with `query` unsupported; no vacant event |
| R10 | FIXED, cells added | untested cells added (below); one found a defect: a lock of this epoch's lost to a steal reads unknown until a snapshot taken after the loss, never vacant (G6) | the stolen tab emitted and read its role, and the leader, as vacant for one snapshot round |
| R11 | FIXED | joined opens keep each caller's signal; a late confirmation binds the window by token (G17) | one caller's abort settled the other; `already-open` instead of `focused` |
| R12.1 | FIXED | `RoleHandle.on` checks `destroyed` first, then its arguments (calls list) | `() => {}` after destroy |
| R12.2 | FIXED (text) | `ready` settles when the instance first becomes active, also when the first epoch was suspended first | contract said "for the first epoch" |
| R12.3 | REJECTED | a task returning synchronously settles a microtask later; only a sibling's `stop()` or `destroy()` can abort in between, and then that is the true end | n/a |
| R12.4 | REJECTED | `send` posts on a live port; the only failure left is `DataCloneError`, which the call-time clone check already reports as `invalid-argument` | n/a |
| R12.5 | REJECTED | the pending request's signal is Tabula's own, so an `AbortError` there is always Tabula's withdrawal | n/a |
| R13 | REJECTED | releases go through one ordered pipe, the membership lock last; a crash releases all at once in the browser. The mid-release reading is the G13 limit already stated | n/a |
| R14 | FIXED (simulation) | an initial `pageshow(false)` task on every new document | never fired |
| R15 | FIXED (simulation) | one popup per activation; severed named windows not reused; `onOpen` as a task; reload changes `clientId` on Firefox and WebKit profiles and updates `opener` | kinder than browsers |
| R16 | FIXED (a, c), REJECTED (b) (simulation) | (a) a message pending at bfcache entry evicts; (c) hidden timers realigned, `webkit-26` bfcache as unknown; (b) a grant whose callback is queued before a steal runs, as in browsers (S1 A10) | |
| R17 | FIXED | teardown is a plain deferred resolved after the registry cleanup | relied on promise assimilation |
| R18 | FIXED by R1, R3 | (a) commented; (b) the R1 guard; (c) no publish at resume | |

### Contract (K1-K14)

| ID | Result | Change |
|---|---|---|
| K1 | FIXED | a task's signal aborts with `completed` or `error` when the task ends; `stop()` settles at `destroy()` for a task that ignores its signal; a registration made under a held lock starts at once (G15). Rejected: typing `task` as returning `PromiseLike` (any return is allowed) |
| K2 | FIXED | `Status` adds `frozen` (calls list, G11) |
| K3 | FIXED | `WindowLike.close()`; `OpenResult.owner` narrowed to owned; `open` URLs must be same-origin `http(s)` |
| K4 | FIXED (a, b), REJECTED and NARROWED (c) | `announce` refuses `undefined` in its type; `send` data optional only where the message type allows `undefined`. Per-run freeze policy rejected (one leader lock per namespace, so one policy); prerendered documents recorded as an unmeasured G3 limit |
| K5 | FIXED (text) | G2: a throwing probe `query()` makes only `query` unsupported; G6: unknown after resume, no change events when reads go unknown, which vacant roles a restore announces |
| K6 | FIXED, NARROWED | options, signals and listeners are checked at call time; `Map`, `Set`, `Date` and typed-array contents stay mutable copies (G21) |
| K7 | FIXED (text) | limits added: G3 discarded and prerendered tabs, G4 N(N-1) watchers measured to 20 tabs, G5 15 s visible backstop, G11 Safari unmeasured and sockets through a freeze, G12 the server keeps the current `claimId`, G17 one popup per click, G18 popup focus 0 of 3, G22 a 0.5 tab holds the leader, the registry not seeing 0.5 |
| K8 | RECORDED (consumer) | Thread's 2.5 s `ready` wait, hidden-leader handover and cursorless takeover are consumer design items for the owner's consumer sign-off (Owner action 3); T4, T5 and T5f pass |
| K9 | RECORDED (consumer), REJECTED (announce) | the integration always announces an object (`{ ws }`), never `undefined`; logout ordering and skew reload are consumer items (Owner action 3) |
| K10 | NARROWED | the in-flight grant at freeze (R4); a claim in flight resolves `not-ready` if suspended or destroyed meanwhile (G11, G16) |
| K11 | REJECTED | presence from an unseen epoch is kept at any time, not only before the first snapshot; G8 text clarified |
| K12 | REJECTED | (1) the own-lock overlay wins over an older snapshot by design (G6); (2) as R13 |
| K13 | NARROWED, FIXED, FIXED (text) | (1) a copied popup URL can confirm the token (G17 limit); (2) joined opens and `superseded` defined; (3) a reloaded opener gets `already-open`, recovery by name rejected (it opens a blank popup) |
| K14 | REJECTED, FIXED (text) | an ended epoch drops channel messages, so a remount overlap acts on nothing; the registry shape is now stated |

### R10: untested cells

The critic named cells the suites did not cross. Each is now a test, and every test asserts its own precondition (who holds the lock, what each tab reads, the document state) before the event under test.

| Lane | Cells added | Result |
| --- | --- | --- |
| 1 (simulation) | `test/r10-cells.test.ts`: a role stolen by another tab crossed with freeze (both policies), bfcache (stolen then cached, cached then stolen), destroy (after and in the same turn as the loss) and remount (after and before the loss is heard); each checks the handle ends exactly once with the right reason, no tab reads the thief's role as vacant while the thief holds it, and no tabula lock is left after teardown. `test/hardening-carbon.test.ts`: the same rule for the leader. `test/barrier.test.ts`: the composed barrier runs on every engine profile (`chrome-158`, `chromium-145`, `firefox-161`, `webkit-26`, `unknown`), with Firefox asserting its closed-not-cached pages | `pnpm vitest run test/barrier.test.ts test/r10-cells.test.ts` -> `Tests  129 passed (129)`; whole package `Tests  589 passed (589)` |
| 2 (conformance) | five scenarios on the memory runtime and Chromium, Firefox, WebKit: `roles.open` opened / focused / already-open; the focus request heard by the owner; aborted signals on claim and open; aborted listener signals; `query()` unsupported with locks working | `pnpm test:conformance` -> `78 passed`; memory runtime `Tests  18 passed (18)` |
| 3 (real Chrome) | the barrier matrix gains the freeze policy: 2 policies x 2 channel modes x 3 barriers x 4 events = 48 cells, each sampling the lock table (at most one leader holder in every sample); the freeze event checks, while A is frozen, that `keep` holds the leader lock with no abort and `release-leader` hands it to B with exactly one abort with reason `frozen`. Two allowances removed: the 250 ms slack after an epoch died (now any message from a dead epoch after its death fails) and the self-vacant waiver (now a failure) | `node lane3/run.mjs barrier` -> `SUMMARY 48 passed, 0 failed of 48`, twice, both on the current core |

The steal cells found one defect, fixed in the core (row R10 above): a tab whose lock was stolen read and emitted its role, or the leader, as vacant for one snapshot round. The 5 tests that showed it failed before the fix and pass after it.

## Phase 5: real-browser hardening

Lane 3 runs the real core, unbundled from `packages/tabula/src`, in real Chrome headless over raw CDP (`lane3/run.mjs`, server 127.0.0.1:54200, Chrome for Testing 158.0.8127.108). Each scenario asserts its precondition in the page before its outcome. Run on the hardened core (commit `fix: core review findings C1-C25`), 2026-12-07: `node lane3/run.mjs all` -> `SUITE 9 passed, 0 failed, 0 not produced of 9`, `SUMMARY 24 passed, 0 failed of 24`, exit 0.

| Step | State | Scenario | Precondition asserted | Outcome (from the run) |
|---|---|---|---|---|
| Hidden 8 minutes or more | PASS | `hidden-8min` | `visibilityState === 'hidden'` in A and B (made hidden by activating a third tab); 50 ms interval throttled to 0.60/s, 1 s interval at about 60 s after 5.5 min | held 510,081 ms, 17 samples: leader A, members A+B, role owner A at every sample, 0 change events |
| Real freeze | PASS | `freeze` (keep and release-leader) | the page's `freeze` event fired; 20,050 ms gap; 50 ms ticks unchanged across the freeze | keep: A held the leader at 2, 8 and 19 s; release-leader: B led, A aborted `frozen`, three distinct claimIds; frozen reads unknown and `claim` not-ready |
| bfcache release and a new epoch | PASS | `bfcache` (with a peer and alone) | `pagehide.persisted` and `pageshow.persisted` true, `notRestoredReasons` null; 3 locks and 1 pending watcher at navigation | 0 locks while cached; B led 57 ms after navigation; new epochId; suspended > initializing > active, `restored` after active; no old-epoch message after pagehide |
| Discard | PASS | `discard` | forced through `chrome://discards` (CDP cannot discard headless); row shows `discarded`, the tab reports `document.wasDiscarded` | B led 22 ms after the discard click; 0 locks left |
| Crash (G4) | PASS | `crash` | `Target.targetCrashed` | peers dropped A and B led about 230 ms after `Page.crash` |
| Popup inside a gesture | PASS | `popup-gesture` | `navigator.userActivation.isActive` true at the call inside a real `Input.dispatchMouseEvent` click | `opened` in 24 ms and the popup claimed the role; control: a timer call 7.5 s later, `isActive` false, returned `blocked` with no popup target |
| Focus | PASS | `focus` | popup `hidden` and unfocused before the second open, inside a real click | `focused`: popup visible and `hasFocus`; a tab without the `WindowProxy` got `already-open` and the owner one `focus-request` |
| Barrier test on the real core | PASS | `lane3/run.mjs barrier` | each cell pauses the real core at its barrier (grant, nudge, release) and fires its event (freeze, bfcache, destroy, crash), channel on and off, under both freeze policies; every cell samples the lock table (at most one leader holder in any sample); the freeze cells check who holds the leader lock while A is frozen (keep: A, no abort; release-leader: B, one abort `frozen`) | 48 of 48 on the final core; no message from an epoch after it died, no tab ever reads the leader or a role vacant while it is held (no slack, no waiver; see R10) |
| Insecure origin (G2, peer request) | PASS | `insecure-origin` | `isSecureContext === false`, no `navigator.locks`, `crypto.randomUUID` undefined, host `insecure.test` mapped to 127.0.0.1 | `createTabula` did not throw; locks and query unsupported; claim and leader `unsupported`; reads unknown; send `sent`; destroy resolved |
| Consumer T5f, harness and recipe consumers | PASS | `t5f-handover`, `t5f-recipe` | `freeze` event fired, ticks unchanged for 6 s while the server went from event 15 to 74 | the frozen leader's stream closed 0 ms after the freeze; B took it 2-3 ms later from cursor 15; A, B and C each applied ids 1..150, no gap, no duplicate |
| Lane 4 run | PASS (2026-12-16) | Safari 27.2 | `node lane4/run.mjs` | `SUMMARY 14 passed, 0 failed, 3 recorded, 1 manual` |

Lane 2 on the same core also covers the insecure origin on all three engines (each engine launched with a proxy on 127.0.0.1 that sends `insecure.test` to the vite server; `isSecureContext === false` asserted first): `pnpm test:conformance` -> `63 passed`.

Tab visibility in lane 3 (found during the final verification): a scenario hides a tab by bringing another to the front, and the switch reaches each renderer asynchronously, so `Chrome.activate(front, hidden)` now waits until the front page reads `visible` and every named page reads `hidden`, and fails the scenario if that is not reached in 5 s; the fixed sleeps after a switch are gone from every scenario and the barrier. Waiting exposed an environment fault the sleeps had hidden: on macOS, once the display turns off, a running headless Chrome reports every tab as visible until it turns on again (one run's freeze precondition failed at 03:45, when the display turned off; a run whose display turned off at 04:05 failed every later cell with `activate: front visible, back [visible, visible]`; a fresh Chrome with the display off was not affected). `lane3/run.mjs` therefore keeps the display on for the run (`caffeinate -d -u -w <pid>`, started and ended by the run). Run on the final core: `node lane3/run.mjs all` -> `SUITE 10 passed, 0 failed, 0 not produced of 10`, `SUMMARY 48 passed, 0 failed of 48`, exit 0.

### Exit: every guarantee has a passing test in its named lane

A read-only audit (haiku) mapped G1-G22 against every test in lanes 1-3: every lane a guarantee names has at least one test that targets it, and section 5 of the contract agrees with every Lane line. Two contract corrections came out of it: G12 named a guarded-edit recipe that 1.0 does not ship (now a stated limit: server fencing has no browser lane, S4 A21), and G22 now states that a 0.5 release is read at the next refresh. Weaker cells, recorded: G3's "throttled profile" is the memory runtime's hidden-timer throttle; G5's L2 "watcher grants" is shown by departures discovered under an 8 s bound, below the 15 s backstop; G18 rests on headless Chrome exposing focus, which it did. Guarantees whose remaining risk is in Safari or Firefox are listed under lanes 4 and 5 in contract section 5 and in Owner actions.

| Check | State | Command and result (2026-12-07) |
|---|---|---|
| Lane 3 suite and barrier | PASS | `node lane3/run.mjs all` -> suite 9 of 9, barrier 24 of 24, exit 0 |
| Lane 3 T5f on the recipe | PASS | `node lane3/run.mjs suite t5f` -> `SUITE 2 passed, 0 failed, 0 not produced of 2` |
| Lane 2 browsers | PASS | `pnpm test:conformance` -> `63 passed` |
| Coverage | PASS | G1-G22: no gap in any named lane (audit above) |
| Lane 4 | PASS (2026-12-16) | `node lane4/run.mjs`, Safari 27.2 |

## Phase 6: modules the consumer needs

Phase 1 required recipes 1, 3 and 4 for Thread and no `state` module (`CONSUMER-THREAD.md`, "Jobs Thread needs": the server owns all state). Recipe 2 (guarded edit) is not required by the consumer and is not written; G12 says so.

| Module | Lane 1 | Lane 2 | Lane 3 | State |
|---|---|---|---|---|
| Recipe 1, one server connection through the leader (`docs/recipes/leader-connection.ts`) | `docs/recipes/recipes.test.ts`: one connection and every event applied once (T4); handover on close with the cursor (T5); a late joiner learns the cursor from a peer (T5); a frozen leader under release-leader hands over; direct mode without locks or channel (T9); stop hands over | `conformance/recipes.spec.ts` on Chromium, Firefox, WebKit with a real event stream from 127.0.0.1: three tabs hold one stream and apply each event once, closing the leader hands over with cursor 3; yield hands over to a late joiner with cursor 2 | `t5f-recipe`: real freeze, gap-free ids 1..150 in every tab | PASS |
| Recipe 3, version skew (`version-skew.ts`) | report reaches others once, a cached tab learns on restore; a late tab learns at start | a report reaches every other tab once; a tab started after the deploy learns at start | none named: no freeze or bfcache-specific path beyond lane 1's restore case | PASS |
| Recipe 4, logout everywhere (`logout-everywhere.ts`) | reaches others and a cached tab on restore | reaches every other tab once; a tab started after it is logged out at start | none named, as recipe 3 | PASS |
| `state` | not built: no consumer asked for it (contract section 4) | | | n/a |

Exit (2026-12-07, hardened core): `pnpm exec vitest run docs/recipes` -> `Tests 9 passed (9)`; `pnpm exec playwright test --config conformance/playwright.config.ts recipes` -> part of `63 passed`; `node lane3/run.mjs suite t5f` -> 2 of 2; `pnpm typecheck` (includes `tsc -p docs/recipes/tsconfig.json`) exit 0; `pnpm docs:check` compiles the three recipes strict against the packed tarball (`"recipes":3`). Recipes 3 and 4 have no lane 3 scenario: their behaviour across bfcache is the `restored` re-check, proved in lane 1 and by the core's G9 lane 3 run; a real-bfcache run of the recipe is part of Thread's T6 in Phase 7.

## Phase 7: consumer integration (Thread)

Worktree `/Users/fsa/Projects/Threads-wt-tabula`, branch `feed-tabs-tabula` (not pushed), commits `65607f035` (Tabula 1.0.0 from a vendored tarball pinned by integrity; replaced by 0.7.0 in `116c10714`), `7b98a7ec7` (shared stream, tab count, logout and skew through Tabula behind the `feed-tabs` meta flag; the flag off keeps today's code), `5379a6896` (acceptance scenarios). The scenarios drive the built frontend in Chrome 158 headless over CDP, with a stub server on 127.0.0.1:54301.

| Step | State | Evidence (2026-12-07) |
|---|---|---|
| 1. Install the packed tarball behind the flag | PASS | commit `116c10714` (`chore: vendor Tabula 0.7.0 in place of 1.0.0`): `shasum -a 256 apps/feed/frontend/vendor/thinkly-tabula-js-0.7.0.tgz` -> `2b7ef4e6b326679122d3a40a4c5354a38524b4e34c97f9915fa913ea085f6c85`, the Phase 8 release artifact; the lockfile resolves `file:vendor/thinkly-tabula-js-0.7.0.tgz` (`version` 0.7.0) with its integrity |
| 2. Acceptance scenarios against the real app | PASS | on the 0.7.0 install: `npm run test:tabs` (from `apps/feed/frontend`) -> `PASS T1` `PASS T2` `PASS T3` `PASS T4` `PASS T5` `PASS T5f` `PASS T6` `PASS T7` `PASS T8` `PASS T9`, exit 0, run by the main session; afterwards no listener on 54300-54349 and no Chrome on those ports. Thread's own gates: `npm run check` exit 0, `npm test` -> `# pass 1037`, `# fail 0` |
| 3. Consumer sign-off | DROPPED (owner decision, 2026-12-16) | Owner actions 3 |

Precondition and outcome per scenario (from the agent's report, the run above reproduces the verdicts):

| Scenario | Precondition asserted first | Outcome |
|---|---|---|
| T1 count | flag meta in every page; `navigator.locks.query` and `BroadcastChannel` present | 2, 2, 1 across two workspaces; moves update every tab with no reload; 0 old presence messages |
| T2 count survives throttling | `visibilityState === 'hidden'` in A and B at start, after 6 s and after a third tab joined and left | both read 2 when shown; no timer feeds the count |
| T3 closed tab dropped | A reads 2 | A reads 1, 30 ms after B closed (old stale window 150 s) |
| T4 one stream | server: 1 connection with 3 tabs | events 1..20 applied in order, gap-free, in all 3 tabs |
| T5 handover | the leader is the tab holding the one EventSource | successor opened with the last cursor, 1..45 gap-free; a late joiner resumed from cursor 5 and applied 6, 7, 8 |
| T5f handover under real freeze | `freeze` event fired, 6,004 ms frozen, 0 ticks, all tabs hidden, server 15 -> 74 while frozen | stream closed 0 ms after the freeze, a peer took it within 1 ms, every tab applied 1..150 gap-free |
| T6 logout everywhere | server kept the session, exactly 1 logout POST | other tabs reached sign-in; real bfcache restore (`persisted=true`, `notRestoredReasons` null) reached sign-in 60 ms after back |
| T7 skew | no banner before; exactly 1 skewed answer served | banner in every tab; a later tab on another build saw it at boot |
| T8 flag off | meta absent | old counter and one stream per tab, no Tabula message, no page error |
| T9 degraded | in the page: `navigator.locks` undefined; `locks.query()` throws; `BroadcastChannel` undefined | locks and query variants fall back to the old counter and a stream per tab; channel variant reads 1; no page errors |

Tabula defects or contract gaps found by the consumer: none. Harness limits recorded by the agent: applied ids are derived from the frames each tab receives under the hub's own rule (no test hook added to product code); hidden tabs paint nothing, so a tab is brought to the front before it is read; the order of the logout message before the form POST is unit-tested, not proved in the browser.

## Phase 8: release (0.7.0, by owner decision; the plan said 1.0)

| Step | State | Evidence (2026-12-07) |
|---|---|---|
| 1. Migration guide from 0.5 | PASS | `docs/MIGRATION.md`: floor, mixed-deployment limits, one version per document, the API map, leader, roles, `open`, presence, channel, effects outside the page (`claimId`), tests. Its 1.0 samples compile strict against the packed tarball: `pnpm docs:check` -> 1.0 set `"samples":8` (package README plus the guide), `"browserSamples":1`, `"contractTypes":18`, `"recipes":3`; 0.5 set `"samples":6` |
| 2. Mixed deployment (lane 2) | PASS | `conformance/mixed.spec.ts`, a page on the published 0.5.0 artifact (`compat/fixtures/0.5.0/package.tgz`) next to a 1.0 page, one namespace, Chromium, Firefox and WebKit: a 0.5 leader excludes 1.0, which reads it as `{ kind: 'owned', epochId: null, self: false }` and takes over when it leaves; a 1.0 leader excludes 0.5, which leads once 1.0 stops; roles exclude both ways (1.0 `claim` -> `held` with that owner; 0.5 `claim` -> `conflict`). Precondition asserted: the 0.5 page holds the shared lock name in the lock table. `pnpm exec playwright test --config conformance/playwright.config.ts` -> `63 passed` |
| 2a. "Each reads the other's role owner as owned" | NARROWED | measured on all three engines: the 0.5 side is excluded but cannot name a 1.0 owner (`conflict`, `owner: null`, `views.has` false), because 0.5 builds owners from its own broadcasts and 1.0 sends none. 0.5.x is not patched (fixed choice), so this is a G22 limit in the contract and the guide, and the test asserts the measured reading |
| 3. Docs | PASS | root `README.md` is the 1.0 entry (contract v2, floor, coordination domain, fencing rule, recipes, migration; 0.5 demos labelled 0.5.0); `docs/CONTRACT-v2.md` states the floor (Chrome/Edge 98, Firefox 96, Safari 15.4), the coordination domain and the fencing rule (G12); `docs/recipes/` holds the three recipes; `docs/BEHAVIOR.md` is marked 0.5.x and says 0.5.x has no automated freeze proof (`grep -n "automated freeze proof" docs/BEHAVIOR.md` -> line 66, "Version 0.5.x has no automated freeze proof.") |
| 3a. Version 0.7.0 | PASS | commit `chore: release the new core as 0.7.0, not 1.0.0` (owner decision, 2026-12-07: a large change, not a stable 1.0): `packages/tabula/package.json` 0.7.0, a `## 0.7.0` CHANGELOG section, the install command `@next`; API baseline `0.7.0` in place of `1.0.0` (never published). The third critic's API changes regenerate it in commit `fix: third critic findings K1-K14 and R1-R18` (listed under "API changes after the freeze"); `pnpm api:check` exit 0 |
| 3b. Pack 0.7.0 and check the artifact | PASS | Re-packed after the WebKit trailing-release fix (commit `fix: re-nudge peers once the lock table stops listing a release`, owner decision 2026-12-07). `node scripts/release.mjs prepare --tag next` exit 0 (0.x goes under `next`; `latest` still serves 0.5.0): `thinkly-tabula-js-0.7.0.tgz`, 169,156 bytes, sha256 `6388732e4a9060ca5652c37fe3f83034c1aaa58f937c862d95bd56968cf550ad`, source commit `d1f6019` (re-packed again after the package description and keywords change; the `6f974b7` pack, sha256 `076d47d0...86d25`, is superseded); package check -> `{"package":"@thinkly/tabula-js@0.7.0","tarballFiles":18,"typescript":{"minimum":"5.7.2","latest":"7.0.2"},"bundle":{"gzipBytes":8265,"minifiedBytes":24519},"gzipBudgetBytes":8265}`; `node scripts/release.mjs verify --tag next` -> `verified thinkly-tabula-js-0.7.0.tgz (6388732e...)`, run again after the full verification below. The earlier pack (sha256 `2b7ef4e6...f6c85`, 166,621 bytes, from `a9feb59`) is superseded. `release:dry-run` is not run: it calls the registry and needs the CI OIDC identity; it is part of the owner's publish |
| 4. Lane 5 release checklist | DROPPED (owner decision, 2026-12-16) | Owner actions 5 |
| 5. Publish and deprecate 0.5.x | OWNER ACTION | Owner actions 8; this run does not publish |

## Final verification (2026-12-07, branch `redesign-1.0`, commit `6f974b7`, after the WebKit trailing-release fix and the 0.5 suite ports)

| Gate | State | Command and result |
|---|---|---|
| Typecheck | PASS | `pnpm typecheck` exit 0 (packages, tests, invariants, recipes) |
| Lint | PASS | `pnpm lint` -> `Checked 154 files ... No fixes applied.`; `pnpm lint:platform` -> `5 files, no violations` |
| Unit and lane 1 | PASS | `pnpm test` -> `Test Files 42 passed (42)`, `Tests 887 passed (887)` (lane 1 with the trailing-release tests, section 12 invariants, memory conformance, recipes) |
| Lane 2 browsers | PASS | `pnpm test:conformance` -> `78 passed` (Chromium, Firefox, WebKit: conformance, recipes, mixed deployment, insecure origin); memory runtime `Tests 18 passed (18)` |
| Lane 3 | PASS | `node lane3/run.mjs all` -> `SUITE 10 passed, 0 failed, 0 not produced of 10` (hidden 8 min, freeze, bfcache, discard, crash, popup in a gesture, focus, T5f handover and recipe, insecure origin), `SUMMARY 48 passed, 0 failed of 48`, exit 0 |
| e2e (ported to 0.7.0) | PASS | `pnpm test:e2e` -> `126 passed` (Chromium, Firefox, WebKit); the WebKit roles spec with `--repeat-each=25` -> `300 passed` (3 of 300 failed before the fix) |
| Docs | PASS | `pnpm docs:check` -> 0.7 set against `thinkly-tabula-js-0.7.0.tgz` (`"samples":8`, `"recipes":3`, `"contractTypes":18`) and 0.5 set; `"relativeLinks":489` |
| API | PASS | `pnpm api:check` exit 0 (baseline `0.7.0`) |
| Budget | PASS | 8,238 B from source and 8,265 B packed, the owner's raised limit; 1,801 counted lines, the owner's raised limit (see Budget) |
| Artifact | PASS | `node scripts/release.mjs prepare --tag next` and `verify --tag next` on 0.7.0; not published |
| Consumer | PASS | Thread re-vendored the `d1f6019` artifact (integrity pinned in the lockfile; installed `dist` identical to the tarball): `npm test` -> `tests 1037`, `pass 1037`; `npm run test:tabs` -> T1-T9 and T5f PASS, 10 of 10 |

## Re-verification (2026-12-16, commit `d2ce4aa`, after the docs, test-name and metadata commits)

| Gate | State | Command and result |
|---|---|---|
| Typecheck, lint | PASS | `pnpm typecheck` exit 0; `pnpm lint` no fixes; `pnpm lint:platform` 5 files, no violations |
| Unit and lane 1 | PASS | `pnpm test` -> `Tests 887 passed (887)` |
| Lane 2 browsers | PASS | `pnpm test:conformance` -> `78 passed`; memory runtime `Tests 18 passed (18)` |
| e2e | PASS | `pnpm test:e2e` -> `126 passed` |
| Docs, package, API | PASS | `pnpm docs:check` exit 0 (`"samples":8`, `"recipes":3`, `"contractTypes":18`, `"relativeLinks":501`); `pnpm package:check` 8,265 B of 8,265 B; `pnpm api:check` exit 0 |
| Lane 3 | PASS | Chrome 159: `node lane3/run.mjs all` -> `SUITE 10 passed`, `SUMMARY 48 passed, 0 failed of 48`, exit 0. Four earlier runs while the machine was at load average 40-115 (other processes) failed 2-4 of the 48 barrier cells, a different set each run, all timing-bound; the suite stayed 10/10 |

Lane 3 ran in CI on pull requests into `main` until it was removed (owner decision, 2026-12-16) (job `lane3`, `macos-latest`, which ships Google Chrome at the path `lane3/lib.mjs` uses).

## WebKit conformance failure on PR #6 (2026-12-16)

CI on PR #6 (commit `2c36374`) failed one WebKit lane 2 scenario, "destroy releases every lock and a waiter is granted" (G13, G15): right after `destroy()` settled, the peer's `locks.query()` still listed the destroyed instance's membership lock (`1 !== 0`). `main` at `3337250` passed with the same library and test code, and 40 local WebKit repeats passed. Cause: the documented G5 limit, WebKit settles a release before `query()` stops listing the lock; `destroy()` itself waited for every lock request to settle, so this is not a return of C4. Fix (commit `81730b9`, test only): the destroy scenario and the role-release scenario wait up to 8 s for the lock table to drop the released locks instead of reading it once; a lock that is never released still fails. Proof: conformance `78 passed` on Chromium, Firefox and WebKit, memory runtime `18 passed`, then CI on PR #6 green and merged (`5d56666`).

## Owner actions

Owner decision (2026-12-16): the release is checked the way popular libraries check theirs, by lint, typecheck, build, unit tests, the Playwright suites on three engines, the package size and API checks, the docs sample check and the demo smoke. Lanes 3, 4 and 5 (`lane3/`, `lane4/`, `lane5/`, the Safari and adversity checklists and the lane 3 CI job) are removed; what only they reached is named in the contract as not tested in a real browser. The results recorded below for those lanes are history. No owner sign-off gates the release.


1. Phase 0b: the same job on GitHub runs only after a push, which this run does not do.
2. DONE (2026-12-07): Codex was replaced by agy `gemini-4-carbon-high` by owner decision; its findings are resolved under "Third critic".
3. DROPPED (2026-12-16, owner decision): no sign-off gates the release; the contract stands as written. Was: contract and consumer sign-off for Thread (`CONSUMER-THREAD.md`, `docs/CONTRACT-v2.md`).
4. DONE (2026-12-16): lane 4 ran on Safari 27.2, macOS 27.2.1, through `node lane4/run.mjs` (remote automation enabled by the owner): 14 passed, 0 failed. Recorded: Safari restored from the bfcache, fired no `freeze` or `resume` in 8 hidden minutes, and brought the popup to the front on `focused`. Popup blocking outside a click (the automation session does not block popups) and private windows move to the lane 5 checklist. Results in `docs/SAFARI-CHECKLIST.md`.
5. DROPPED (2026-12-16, owner decision): the lane 5 checklist is no longer a release gate; its open items are browser-defined and not tested (reasons in `docs/ADVERSARIAL-CHECKLIST.md`). Scripted part PASS (2026-12-16): `node lane5/run.mjs` on headless Chrome 159 and Firefox 162 -> 14 passed, 0 failed (hidden 8 min, Chrome discard of follower, role owner and leader, force-quit restore in both, Firefox popup blocking and click opens, Chrome off-the-record domain). Still by hand: OS sleep and wake, headed hidden tabs in Chrome and Firefox, Firefox `about:unloads`, Safari popup blocking outside a click, another monitor or desktop, notification-click focus, installed PWA window, private windows in Firefox and Safari. Results in `docs/ADVERSARIAL-CHECKLIST.md`.
6. DROPPED (2026-12-16, owner decision): no sign-off gates the release; the risk stays recorded as a G10 limit. Was: accept the recorded Firefox bfcache risk (G10: a Tabula page is never bfcached in Firefox).
7. DONE (2026-12-07, owner decision): every 0.5 suite is ported or retired. `compat/` (the 0.2-0.5 cross-version suite) is retired, since 0.7 does not speak the 0.5 wire protocol and the Phase 8 mixed-deployment test covers the 0.5/0.7 boundary; the published 0.2.0-0.5.0 tarballs and their manifest stay (the mixed-deployment test, the 0.5 docs check and the API baselines use them). `e2e/` is ported to 0.7.0: shared-state tests and the 0.5 protocol-version test are removed, a channel spec is added, and it still runs against a packed or published entry. Evidence: `pnpm exec playwright test --config e2e/playwright.config.ts` -> `126 passed` (the four Chromium CDP freeze tests, which always skipped because Playwright pages do not freeze (S4/S6), are removed by owner decision; lane 3 `freeze` proves real freeze); the same suite against a packed 0.7.0 entry -> `126 passed`. DONE (2026-12-07, owner decision): `demo/` and `packages/example-excalidraw` are ported to 0.7.0. `scripts/build-demo.mjs` packs `packages/tabula` again; 0.7 has no shared state, so the demo keeps a per-tab store over `channel` (`demo/shared.js`); the five demo scenarios keep their assertions (one status string changed to the 0.7 wording). Evidence: `pnpm demo:test` -> `15 passed` (Chromium, Firefox, WebKit); `pnpm --filter example-excalidraw build` exit 0; `tsc -p packages/example-excalidraw/tsconfig.json --noEmit` exit 0 (a missing Vite type reference fixed); lint, typecheck, `pnpm test` (885) and `pnpm docs:check` exit 0.
8. Publish 0.7.0 to npm under the `next` tag (by [docs/RELEASING.md](../../docs/RELEASING.md), from a clean checkout of the reviewed branch; the artifact above is the re-pack from `d1f6019`; since P4-005, `pnpm api:check` no longer touches the packed file, so the two run in either order) and deprecate 0.5.x with a pointer to `docs/MIGRATION.md` when 0.7 becomes `latest`. This run packs 0.7.0 and checks the artifact; it does not publish.
9. DONE (2026-12-07): the owner raised the core line limit to the measured 1,680 lines. The honest-reduction pass (1,642 lines, commit `2ec9ef6` on local branch `worktree-agent-ae097979382dd5329`) is not adopted. After the third critic's fixes, the owner raised it again to the measured 1,780 lines (same day); the 8,192 B size limit stands. After the WebKit trailing-release fix, the owner raised both limits to the measured 1,801 lines and 8,265 B (package gate).
