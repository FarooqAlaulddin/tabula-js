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

## Owner actions

1. Phase 0b: the same job on GitHub runs only after a push, which this run does not do.
