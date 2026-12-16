You are a read-only critic reviewing the proposed public API and behavioural contract of Tabula 1.0, a small browser library for coordinating several tabs/windows of one web app (members, a leader tab, exclusive named roles, open-or-focus a role window, a typed message channel), rebuilt on the Web Locks lock table instead of heartbeats. Do not edit any file.

Read these files in the repository root:
- docs/CONTRACT-v2.md (the contract and API under review)
- research/redesign-2026-12/MASTERPLAN.md (the design, sections 4 and 5 in particular)
- research/redesign-2026-12/CONSUMER-THREAD.md (the first consumer's acceptance scenarios)
- research/redesign-2026-12/ASSUMPTIONS.md and research/redesign-2026-12/RESULTS-S1.md through RESULTS-S7.md (browser experiment results)
- Optionally the first consumer's current code: ../Threads/apps/feed/frontend/src/core/presence/index.ts, src/core/live/stream.ts, src/shell/index.ts, src/shell/updated.ts.

Answer these questions, each finding numbered (F1, F2, ...), with severity (blocker / major / minor), the exact contract section or API member, and a concrete proposed change:
1. Which consumer need, browser change or spec ambiguity would force a BREAKING change to this API within the next year? Look at every type, result union, option, event and default.
2. Which guarantee (G1-G22) is wrong, unprovable in its named lane, or contradicted by the experiment results? Which promise is missing a stated limit (asynchronous loss, effects already started, coordination domain, no fairness)?
3. Can the first consumer (Thread: tab count per workspace, one EventSource through the leader with handover from the last event id, logout and version skew everywhere) implement every scenario T1-T9 with this API alone? What is missing or awkward?
4. Any race in the mechanism described (snapshot join by clientId, nudges, shared watchers, epochs on bfcache, freeze policy, open token confirmation, registry and remount) that the contract hides.

Be specific and terse. No praise. Under 1200 words.
