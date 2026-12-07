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
| API freeze | PENDING | waits on the Codex review |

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

## Owner actions

1. Phase 0b: the same job on GitHub runs only after a push, which this run does not do.
2. Codex reviews (contract before API freeze, core before Phase 5): the Codex account hit its usage limit until 2026-12-09. The prompts are kept in `research/redesign-2026-12/reviews/`; re-run them and resolve the findings.
3. Contract and consumer sign-off for Thread (`CONSUMER-THREAD.md`, `docs/CONTRACT-v2.md`).
