# Frozen published packages

`fixtures/<version>/package.tgz` holds the exact tarballs published to npm for 0.2.0,
0.3.0, 0.4.0 and 0.5.0. `fixtures/manifest.json` records each one's registry
specification, source commit, npm integrity, shasum and SHA-256. The bytes are never
regenerated.

They are kept because other checks consume them:

- `conformance/mixed.spec.ts` runs a page on the 0.5.0 tarball next to a 0.7.0 page
  (the mixed-deployment test).
- `pnpm docs:check` verifies the 0.5 documentation set against the 0.5.0 tarball.
- The `v1-milestone/api-baselines/0.4.0` and `0.5.0` declarations were restored from
  these tarballs and match their manifests.

The cross-version browser suite that used to live here (frozen protocol participants
for 0.2-0.5 and the synthetic revision-0 and future-major peers) was retired on
2026-12-07 by owner decision. It tested the 0.5 wire protocol, which 0.7.0 does not
speak; the 0.5/0.7 boundary is covered by the mixed-deployment test above.
