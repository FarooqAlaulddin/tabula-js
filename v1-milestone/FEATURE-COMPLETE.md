# Tabula V1 Feature-Completeness Matrix

> **Superseded (2026-12-07).** This matrix belongs to the stopped 0.8.0 plan and
> describes the 0.5 implementation. The new core ships as 0.7.0; its guarantees and the
> lane that proves each one are in [CONTRACT-v2.md](../docs/CONTRACT-v2.md) (section 5),
> with results in [STATUS.md](../research/redesign-2026-12/STATUS.md). P6-001, P6-002
> and P7-001, which would have consumed this matrix, are dropped.

This matrix defines the v1-quality feature contract shipped by the `0.8.0` milestone.
It deliberately does not make the semver `1.0.0` compatibility commitment. Rows may
be marked complete only with links to the implementation, automated tests, and public
documentation required by the row. `not-applicable` requires a written reason.

This matrix had a Burn-in column requiring production evidence for every row. It was
removed on 2026-08-30 with the gate that fed it; P5-003 records why. Nothing replaced
it, and nothing should: the obligation it carried that automation cannot discharge is
the manual run, and that now lives in the Browser cell of each row that needs one.

| Area | Required v1 behavior | Implementation | Unit | Browser | Docs | Status |
|------|-----------------------|----------------|------|---------|------|--------|
| Workspace | Namespace validation and isolation | [coordinator](../packages/tabula-legacy/src/tabula.ts) | [coordinator](../packages/tabula-legacy/src/__tests__/coordinator.test.ts) | state namespace (removed in the 0.7 port: 0.7 has no shared state) | [behavior](../docs/BEHAVIOR.md#runtime-admission-and-tested-engines) | todo |
| Workspace | `ready` settles after a bounded initial round; incomplete status repairs | [lifecycle](../packages/tabula-legacy/src/tabula.ts) | [lifecycle](../packages/tabula-legacy/src/__tests__/lifecycle.test.ts) | state matrix (removed in the 0.7 port: 0.7 has no shared state) | [behavior](../docs/BEHAVIOR.md#shared-state-boundary) | todo |
| Workspace | `destroy()` terminal, idempotent, and safe before ready | [lifecycle](../packages/tabula-legacy/src/tabula.ts) | [lifecycle](../packages/tabula-legacy/src/__tests__/lifecycle.test.ts) | [adversarial](../e2e/tests/adversarial.spec.ts) | [behavior](../docs/BEHAVIOR.md#close-crash-refresh-bfcache-and-restart) | todo |
| Identity | New tab gets a new id; refresh preserves it | [identity](../packages/tabula-legacy/src/tabula.ts) | [coordinator/regression](../packages/tabula-legacy/src/__tests__/regressions.test.ts) | [lifecycle/storm](../e2e/tests/adversarial.spec.ts) | [behavior](../docs/BEHAVIOR.md#close-crash-refresh-bfcache-and-restart) | todo |
| Identity | Opened-child refresh and bfcache restore are correct | [identity](../packages/tabula-legacy/src/tabula.ts) | [lifecycle](../packages/tabula-legacy/src/__tests__/lifecycle.test.ts) | [lifecycle](../e2e/tests/lifecycle.spec.ts) | [behavior](../docs/BEHAVIOR.md#tabs-windows-popups-and-focus) | todo |
| State | Typed set/get/subscription and wildcard subscription | [state](../packages/tabula-legacy/src/tabula.ts) | [state](../packages/tabula-legacy/src/__tests__/state.test.ts) | state (removed in the 0.7 port: 0.7 has no shared state) | [package README](../packages/tabula-legacy/README.md#shared-state) | todo |
| State | Value domain, `undefined`, and clone/send failure are deterministic | [state](../packages/tabula-legacy/src/tabula.ts) | [state values](../packages/tabula-legacy/src/__tests__/state.test.ts) | state clone (removed in the 0.7 port: 0.7 has no shared state) | [package README](../packages/tabula-legacy/README.md#shared-state) | todo |
| State | HLC-ordered set/delete and cohort-lifetime tombstones converge | [state](../packages/tabula-legacy/src/tabula.ts) | [state convergence](../packages/tabula-legacy/src/__tests__/state.test.ts) | state tombstones (removed in the 0.7 port: 0.7 has no shared state) | [behavior](../docs/BEHAVIOR.md#shared-state-boundary) | todo |
| State | `setAll` is an atomic batch with post-commit notifications | [state](../packages/tabula-legacy/src/tabula.ts) | [state batch](../packages/tabula-legacy/src/__tests__/state.test.ts) | state batch (removed in the 0.7 port: 0.7 has no shared state) | [package README](../packages/tabula-legacy/README.md#shared-state) | todo |
| State | Delayed, duplicate, reordered, and multi-responder sync converges | [state sync](../packages/tabula-legacy/src/tabula.ts) | [lifecycle/state](../packages/tabula-legacy/src/__tests__/lifecycle.test.ts) | state repair (removed in the 0.7 port: 0.7 has no shared state) | [behavior](../docs/BEHAVIOR.md#shared-state-boundary) | todo |
| Presence | Join/leave/list/current converge without ghosts | [presence](../packages/tabula-legacy/src/tabula.ts) | [presence](../packages/tabula-legacy/src/__tests__/presence.test.ts) | [presence](../e2e/tests/presence.spec.ts) | [behavior](../docs/BEHAVIOR.md#scheduling-presence-and-time) | todo |
| Presence | Background/freeze/sleep recovery follows documented bounds | [presence](../packages/tabula-legacy/src/tabula.ts) | [presence/lifecycle](../packages/tabula-legacy/src/__tests__/presence.test.ts) | [automated](../e2e/tests/adversarial.spec.ts) / manual (`docs/ADVERSARIAL-CHECKLIST.md`, removed 2026-12-16) | [behavior](../docs/BEHAVIOR.md#scheduling-presence-and-time) | todo |
| Leader | Exactly one Web Lock holder and observable identity | [leader](../packages/tabula-legacy/src/tabula.ts) | [leader](../packages/tabula-legacy/src/__tests__/leader.test.ts) | [contention](../e2e/tests/leader.spec.ts) | [package README](../packages/tabula-legacy/README.md#presence-and-leadership) | todo |
| Leader | Close/crash/destroy transfer and `onLeader` cleanup | [leader](../packages/tabula-legacy/src/tabula.ts) | [leader/lifecycle](../packages/tabula-legacy/src/__tests__/leader.test.ts) | [termination](../e2e/tests/adversarial.spec.ts) | [behavior](../docs/BEHAVIOR.md#close-crash-refresh-bfcache-and-restart) | todo |
| Leader | Frozen-holder behavior and non-exactly-once boundary documented | [leader](../packages/tabula-legacy/src/tabula.ts) | [leader](../packages/tabula-legacy/src/__tests__/leader.test.ts) | Chromium (removed in the 0.7 port: Playwright pages do not freeze; real freeze is lane 3 (`lane3/scenarios/freeze.mjs`, removed 2026-12-16)) / manual (`docs/ADVERSARIAL-CHECKLIST.md`, removed 2026-12-16) | [behavior](../docs/BEHAVIOR.md#scheduling-presence-and-time) | todo |
| Views | Web Lock claim, one view per tab, and deterministic conflict result | [views](../packages/tabula-legacy/src/tabula.ts) | [views](../packages/tabula-legacy/src/__tests__/views.test.ts) | [views](../e2e/tests/views.spec.ts) | [package README](../packages/tabula-legacy/README.md#named-views) | todo |
| Views | Claim token fences stale handles/messages/releases | [views](../packages/tabula-legacy/src/tabula.ts) | [views fencing](../packages/tabula-legacy/src/__tests__/views.test.ts) | [views fencing](../e2e/tests/views.spec.ts) | [contract](../docs/CONTRACT.md#72-fencing-and-release-authority) | todo |
| Views | `open`, pending handoff, timeout cleanup, focus, and vacancy | [views](../packages/tabula-legacy/src/tabula.ts) | [views/lifecycle](../packages/tabula-legacy/src/__tests__/views.test.ts) | [views open/focus](../e2e/tests/views.spec.ts) | [behavior](../docs/BEHAVIOR.md#tabs-windows-popups-and-focus) | todo |
| Views | Refresh, crash, freeze, and re-claim have no ghost owner | [views](../packages/tabula-legacy/src/tabula.ts) | [views/lifecycle](../packages/tabula-legacy/src/__tests__/views.test.ts) | [automated](../e2e/tests/adversarial.spec.ts) / manual (`docs/ADVERSARIAL-CHECKLIST.md`, removed 2026-12-16) | [behavior](../docs/BEHAVIOR.md#close-crash-refresh-bfcache-and-restart) | todo |
| Protocol | Envelope and payload validation cannot corrupt state | [protocol](../packages/tabula-legacy/src/protocol.ts) | [protocol fuzz](../packages/tabula-legacy/src/__tests__/protocol.test.ts) | [adversarial](../e2e/tests/adversarial.spec.ts) | [contract](../docs/CONTRACT.md#8-protocol-validation-and-deployment-i8-and-i9) | todo |
| Protocol | Major 1 revisions 0-1 interoperate through validated ranges | [protocol](../packages/tabula-legacy/src/protocol.ts) | [protocol](../packages/tabula-legacy/src/__tests__/protocol.test.ts) | [compat (retired 2026-12-07)](../compat/README.md) | [behavior](../docs/BEHAVIOR.md#mixed-deployments-and-recovery) | todo |
| Protocol | Unsupported versions surface one recovery signal | [protocol](../packages/tabula-legacy/src/protocol.ts) | [protocol](../packages/tabula-legacy/src/__tests__/protocol.test.ts) | [mixed protocol](../e2e/tests/adversarial.spec.ts) / [compat (retired 2026-12-07)](../compat/README.md) | [behavior](../docs/BEHAVIOR.md#mixed-deployments-and-recovery) | todo |
| Protocol | Long-lived message/bookkeeping stress remains bounded | [protocol/dedup](../packages/tabula-legacy/src/protocol.ts) | [10k/1k stress](../packages/tabula-legacy/src/__tests__/protocol.test.ts) / [dedup](../packages/tabula-legacy/src/__tests__/dedup.test.ts) | [demo smoke](../demo/tests/demo.spec.ts) | [contract](../docs/CONTRACT.md#84-bounded-bookkeeping) | todo |
| Storage | Creation probes and later blocked/corrupt/quota failures are atomic and clear | [storage](../packages/tabula-legacy/src/tabula.ts) | [lifecycle/registry](../packages/tabula-legacy/src/__tests__/lifecycle.test.ts) | [capability](../e2e/tests/capability.spec.ts) / manual (`docs/ADVERSARIAL-CHECKLIST.md`, removed 2026-12-16) | [behavior](../docs/BEHAVIOR.md#storage-and-privacy-modes) | todo |
| Frameworks | React and vanilla apps consume the core API directly; no framework wrapper is part of v1 | [exports](../packages/tabula-legacy/src/index.ts) | [docs samples](../scripts/verify-docs.mjs) | [demo/excalidraw](../demo/tests/demo.spec.ts) | [package README](../packages/tabula-legacy/README.md#framework-integration) | todo |
| Testing | Mock workspace and cluster cover every public capability | [testing](../packages/tabula-legacy/src/testing.ts) | [testing](../packages/tabula-legacy/src/__tests__/testing.test.ts) | not-applicable: deterministic Node test adapter | [package README](../packages/tabula-legacy/README.md#testing) | todo |
| Packages | ESM/CJS/types/subpath/tree-shaking from packed tarballs | [manifest](../packages/tabula/package.json) / [API baseline](./api-baselines/0.2.0-alpha.0/manifest.json) | [package policy](../scripts/package-policy.test.js) | [package gate](../scripts/verify-package.mjs) | [releasing](../docs/RELEASING.md) | todo |
| Packages | Core dependency-free and gzip budgets respected | [manifest](../packages/tabula/package.json) | [package policy](../scripts/package-policy.test.js) | [CI gate](../.github/workflows/ci.yml) | [releasing](../docs/RELEASING.md) | todo |
| Support | Chromium, Firefox, WebKit CI and Safari/macOS manual pass | [playwright configs](../e2e/playwright.config.ts) | [package policy](../scripts/package-policy.test.js) | [matrix](../docs/BEHAVIOR.md#runtime-admission-and-tested-engines) / Safari pending (`docs/SAFARI-CHECKLIST.md`, removed 2026-12-16) | [behavior](../docs/BEHAVIOR.md) | todo |
| Security | Same-origin trust model and server-validation boundary | [protocol/state validation](../packages/tabula-legacy/src/protocol.ts) | [protocol/state validation](../packages/tabula-legacy/src/__tests__/protocol.test.ts) | [adversarial](../e2e/tests/adversarial.spec.ts) | [contract](../docs/CONTRACT.md#1-scope-and-trust-model) | todo |
| Examples | Every sample compiles; browser samples execute from package artifacts | [demo build](../scripts/build-demo.mjs) | [docs samples](../scripts/verify-docs.mjs) | [demo tests](../demo/tests/demo.spec.ts) | [root README](../README.md) / [package README](../packages/tabula-legacy/README.md) | todo |

## Completion rule

P4-001 owns this file until `0.3.0`. After that release, each correction updates
affected evidence links and returns the row to `todo` until the replacement release
passes. P6-001 snapshots the fully linked matrix into its Outcome; P6-002 must reject
the 0.8.0 gate if any row is not `done` or an approved `not-applicable`.

A row whose Browser cell records a pending manual run cannot be marked `done` on the
strength of its automated cells. The Support row is the live instance: it reads
Safari pending (`docs/SAFARI-CHECKLIST.md`, removed 2026-12-16), every box in that checklist is still
unchecked, and the checklist itself states that Linux Playwright WebKit results are not
Safari evidence. Dropping the Burn-in column must not quietly close that gap.
