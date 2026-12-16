---
id: P4-004
title: Make api:check fail when baseline declaration files are untracked
phase: 4
status: done
depends_on: [P4-001]
owner: agent
scope: api:check sees every file a baseline manifest lists
---

## Context

`pnpm api:check` regenerates the baseline and fails on `git diff` or on
`git status --porcelain` under `v1-milestone/api-baselines`. Neither command reports
ignored files, and the root `.gitignore` rule `dist` matches every baseline's
`dist/` folder. A baseline's `.d.ts`/`.d.cts` files can therefore stay out of git
while `api:check` passes; only the tracked manifest's sha256 entries guard them.
Observed: the `0.4.0` and `0.5.0` baselines are tracked as `manifest.json` only, and
the `0.7.0` declarations had to be added with `git add -f`. A fresh clone cannot diff
the declaration text of those versions.

## Task

- Stop the `dist` ignore rule from matching baseline folders (a negation for
  `v1-milestone/api-baselines/**/dist/`), so new baselines are tracked by default.
- Make `api:check` assert that every file a baseline manifest lists is tracked by
  git (for example `git ls-files --error-unmatch`, or a check in the snapshot script).
- Restore the missing `0.4.0` and `0.5.0` declaration files from the published
  tarballs and check them against their manifests' sha256 entries.

## Acceptance criteria

- [x] A newly generated baseline's declaration files appear in `git status` without `-f`.
- [x] `api:check` fails, with a negative control, when a listed declaration file is untracked.
- [x] Every baseline under `v1-milestone/api-baselines` has its listed declaration files tracked, and their hashes match the manifest.

## Files

`.gitignore`, `package.json` (`api:check`), `scripts/snapshot-api-baseline.mjs` or a new check script, `v1-milestone/api-baselines/0.4.0/`, `v1-milestone/api-baselines/0.5.0/`.

## Outcome

- `.gitignore` adds `!v1-milestone/api-baselines/*/dist/` after the `dist` rule;
  `git check-ignore` no longer matches baseline declaration files, so a new baseline's
  `dist/` shows in `git status` and the existing porcelain step of `api:check` sees it.
- New `scripts/check-api-baselines.mjs` (logic in `scripts/api-baseline-policy.mjs`,
  five unit tests) runs inside `api:check` after the snapshot: every declaration a
  manifest lists must be tracked by git, present, and match its sha256.
- Negative control on the real repo: with the restored 0.4.0 and 0.5.0 files on disk but
  untracked, `node scripts/check-api-baselines.mjs` exit 1, listing all eight files as
  "not tracked by git".
- The 0.4.0 and 0.5.0 declarations are restored from `compat/fixtures/<version>/package.tgz`
  (the published tarballs); all eight match their manifests' sha256. After commit:
  `{"baselines":6,"problems":0}`, `pnpm api:check` exit 0.
- Expanded files: `scripts/check-api-baselines.mjs`, `scripts/api-baseline-policy.mjs`
  and its test, instead of a check inside the snapshot script, so the rule is unit-tested.

