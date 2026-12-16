---
id: P4-005
title: Stop api:check from deleting the prepared release tarball
phase: 4
status: done
depends_on: [P4-001, P3-001]
owner: agent
scope: api snapshot packs to its own temporary path
---

## Context

`scripts/snapshot-api-baseline.mjs` packs to `release-artifacts/<name>-<version>.tgz`,
the same path `node scripts/release.mjs prepare` writes, and removes that file before
packing and again in its `finally` block. Running `pnpm api:check` after
`release:prepare` deletes the prepared artifact, and `release.mjs verify` then fails
with "release artifacts are incomplete". Observed during the 0.7.0 pack (2026-12-07);
the working rule today is to run `api:check` before `release:prepare`.

## Task

- Pack the snapshot's tarball into its own temporary directory (the script already
  creates `tempRoot`) and never write to or remove anything in `release-artifacts/`.
- Remove the "run `pnpm api:check` before `release:prepare`" ordering note from
  `research/redesign-2026-12/STATUS.md` (owner action 8) once the order no longer matters.

## Acceptance criteria

- [x] `release:prepare`, then `api:check`, then `release:verify` passes, and the artifact's sha256 is unchanged.
- [x] The snapshot script writes and removes only paths under its own temporary directory and the baseline folder.

## Files

`scripts/snapshot-api-baseline.mjs`, `research/redesign-2026-12/STATUS.md`.

## Outcome

- The snapshot packs into its own `tabula-api-baseline-*` temporary folder and removes
  only that folder; it no longer touches `release-artifacts/`.
- `verify-package.mjs` takes its output-path rule from `validatePackageOutput` in
  `scripts/package-policy.mjs`: the release folder, or a direct child of the OS temp
  folder named `tabula-api-baseline-*`. Unit tests cover both accepted folders and seven
  refused paths (outside both, nested, wrong extension, `..` escape).
- Evidence (2026-12-07): `node scripts/release.mjs prepare --tag next` exit 0, sha256
  `2b7ef4e6...f6c85`; then `pnpm api:check` exit 0; then
  `node scripts/release.mjs verify --tag next` -> `verified thinkly-tabula-js-0.7.0.tgz
  (2b7ef4e6...f6c85)`. No `tabula-api-baseline-*` folder is left in the temp folder.

