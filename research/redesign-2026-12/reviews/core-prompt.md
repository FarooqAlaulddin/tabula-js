You are a read-only critic reviewing the core of Tabula 1.0, a small browser library that coordinates several tabs/windows of one web app (members, a leader tab, exclusive named roles, open-or-focus a role window, a typed message channel). Authority is the Web Locks lock table (`navigator.locks.query()` snapshots, shared watchers on per-epoch membership locks); BroadcastChannel messages are hints only. Do not edit any file.

Read these files in /Users/fsa/Projects/tabula-js:
- docs/CONTRACT-v2.md (the contract the core must meet: API in section 2, guarantees G1-G22 in section 3, lanes in section 5)
- packages/tabula/src/core.ts (the protocol: the code under review)
- packages/tabula/src/runtime.ts (the only path to platform APIs) and packages/tabula/src/index.ts
- packages/tabula/src/memory.ts (the simulated runtime used by the lane 1 tests; review it only for places where it is kinder than real browsers)
- packages/tabula/test/*.test.ts (lane 1), conformance/scenarios.ts (lane 2), lane3/barrier.mjs (lane 3)
- research/redesign-2026-12/MASTERPLAN.md sections 4, 5 and 12, and research/redesign-2026-12/ASSUMPTIONS.md for the browser facts

Answer these questions, each finding numbered (F1, F2, ...), with severity (blocker / major / minor), file and line, a concrete failing schedule or input, and a proposed change:
1. Where can the core violate a guarantee: two owners believed at once, a dead epoch reported as owner, an action taken by an ended epoch, a lock leaked after destroy, pagehide or a lost grant, a promise that never settles, a listener called after its signal aborted?
2. Which interleavings of grant, release, steal, nudge, query, freeze/resume, pagehide/pageshow, destroy and remount are not covered by a test, and which of those break?
3. Where does code disagree with the contract text (results, errors, ordering, what reads return while initializing, frozen, suspended or destroyed)?
4. Where is the memory runtime more forgiving than Chrome, Firefox or Safari, so a lane 1 pass would hide a real failure?
5. Anything hard to read: a step whose invariant is not evident from the code or its comment.

Be specific and terse. No praise. Under 1500 words.
