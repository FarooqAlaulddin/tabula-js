---
id: P5-004
title: Feedback from a Plone/Volto application evaluated for adoption
phase: 5
status: done
depends_on: [P5-001]
owner: agent
scope: external adoption review of a production site; no library change
---

## Context

P5-001 recorded a successful dogfood integration in Thread Workspaces, an application
built by the same maintainer. That is positive evidence from a friendly host. It is not
evidence about how Tabula reads to an adopter evaluating it against an application it was
not designed alongside, where the host architecture is fixed and the library must fit it
rather than the reverse.

On 2026-08-30 Tabula was evaluated for adoption by **PRC Portals**: three United States
Department of Energy policy-document archives -- Technical Standards, Directives, and
NNSA -- rebuilt as domain-agnostic **Plone 6.2.1 + Volto 19.1.5** archives and served in
seamless mode from one backend with three Volto frontends, publicly at
`archives.{standards,directives,nnsa}.doxcelerate.com`. It is a live production site with
real traffic, not a sample application.

The adopter's question was specific: Volto uses horizontal window space poorly, so could
Tabula give a site administrator a dedicated full-window view for writing rich text, or a
dedicated window for editing a menu?

The answer was **do not adopt**, and the reasons are worth keeping. Every blocker sits in
the host application or is a documented non-goal behaving exactly as specified. Two
findings are positive evidence that the v1 contract is stated correctly. Three are
documentation gaps the milestone can close without touching the API.

## Task

Record the review as durable Phase 5 evidence, covering:

- The generalizable precondition that decides integration cost in a host application.
- Which documented boundaries held under an independent read, and which were discovered
  only by reading source.
- The non-technical test that actually decided adoption, stated so it transfers to other
  evaluations.
- The concrete defect class in the host that Tabula does fix, kept as a positioning
  example even though this adopter declined.
- Documentation-only recommendations, each scoped so none blocks the 0.8.0 milestone.

## Acceptance criteria

- [x] Names the application, its stack, its deployment, and the evaluation date.
- [x] States the adoption verdict and separates library defects from host constraints
      and from documented non-goals working as intended.
- [x] Every claim about the host application cites a file and line read during the review.
- [x] Records which v1 contract statements held under an independent reader.
- [x] Recommendations are individually scoped, docs-only, and marked non-blocking.
- [x] Distinguishes this review from a burn-in anomaly; no invariant was exercised.

## Files

This file and the `v1-milestone/PLAN.md` index row. No source, package, or documentation
file was modified by this task; the recommendations below are proposals, not changes.

## Outcome

Completed 2026-08-30. Verdict: **do not adopt in PRC Portals.** No library defect was
found. The library was read, not executed, in this evaluation.

### Finding 1 -- the host-architecture precondition, and it is the generalizable one

Tabula integrates cheaply into an application whose UI is already **loosely-coupled
panels over a shared model**, and expensively into one whose UI is **a single
tightly-coupled form**. This single distinction predicted every cost in the evaluation and
is a better filter than any feature comparison.

Volto's edit view is the second kind. `Form.jsx:260` holds `formData` in a class
component's `this.state`; `Edit.jsx` passes `content` down and receives changes back
through `onChangeFormData` callbacks. There is no Redux slice, no context, and nothing
that `useSyncExternalStore` can attach to. Mirroring a live editing session into a second
view therefore requires shadowing and forking a core class component of roughly nine
hundred lines inside the site's add-on, and then re-reconciling that fork on every Volto
upgrade. The cost is entirely the host's, but an adopter experiences it as Tabula's
integration cost and will attribute it accordingly.

The shipped Excalidraw example is the first kind: a canvas over a scene object, panels
already separable, and the integration reduces to a `syncKeys` list. Same library,
opposite outcome, and the whole difference is host architecture.

**Recommendation A (docs, non-blocking).** Put this precondition in the README positioning
above the capability list, in the adopter's own terms -- roughly: *Tabula fits applications
whose UI is already separable panels over a shared model. If your view is one
tightly-coupled form, the cost is in splitting that form, not in Tabula.* It disqualifies
the wrong adopters in thirty seconds and is honest about where the work lands.

### Finding 2 -- the LWW boundary held under an independent read

Before the non-goals were read, the design that suggested itself was the wrong one: sync
`formData` in both directions so either window can type. The README forecloses it
directly -- *"State is not durable and is not a collaborative document data type. Do not
use multiple LWW writers for rich text"* -- and the Excalidraw example demonstrates the
correct shape, one claimed writer with read-only mirrors.

This is P2-001 working as intended on a reader who had never seen P2-001. Its acceptance
criterion about examples no longer implying collaborative merge semantics is satisfied by
evidence from outside the project. No action.

### Finding 3 -- payload ceilings are real for CMS documents and are undocumented

`protocol.ts:5-8` sets `MAX_MESSAGE_BYTES` at 1 MiB, `MAX_STRUCTURE_NODES` at 10,000,
`MAX_STRUCTURE_DEPTH` at 64, and `MAX_STATE_KEYS` at 1024. A Volto Slate blocks payload
for a long DOE directive is a deep JSON tree, and at roughly four to six nodes per
paragraph the node ceiling lands in the low thousands of paragraphs. That is not a blocker
for this application, and the ceilings are the right call for a coordination layer.

The gap is that they are discoverable only by opening `protocol.ts`. The README documents
the four timing defaults in a table and documents no payload ceiling anywhere, so an
adopter sizing a payload has no answer short of reading source.

**Recommendation B (docs, non-blocking).** Publish the four ceilings alongside the existing
Defaults table, each with its observable failure mode -- what a caller sees when `set()`
exceeds one, tied to the already-documented rule that clone or transport failure leaves
local state unchanged.

### Finding 4 -- SSR ergonomics against the frameworks most likely to adopt

`runtime.ts:134` throws `CapabilityError('a browser window', 'Server and worker runtimes
are unsupported.')`, and `runtime.ts:136` rejects non-top-level contexts. Both are correct
and both are documented.

The ergonomic problem is the interaction with the shipped example.
`packages/example-excalidraw/src/workspace.ts` creates the workspace at module scope.
Volto server-renders its routes in Node, as do Next, Remix, and Nuxt. Copying that idiom
into any of them crashes the **server** render of a page the developer thinks of as
client-only. The message is accurate; it simply arrives at the least expected moment, and
the example that taught the idiom carries no warning that it is browser-only.

This touches the 2026-08-07 decision to defer a React wrapper past v1 (`DECISIONS.md`;
executed by P0-002). That decision is not being re-litigated here -- direct core
consumption with an application-owned subscription boundary is the right v1 stance, and it
is what the Thread integration proved. But deferring the wrapper leaves a documentation
cost that a short section pays in full.

**Recommendation C (docs, non-blocking).** Add one SSR paragraph showing lazy creation
inside an effect or behind a client guard, and label the module-scope example as
browser-only. No API surface, no wrapper, no reversal of P0-002.

*Incidental, not a finding:* the working tree carries an untracked
`packages/tabula-react/dist/` dated 2026-08-07, a build artifact left over from the
wrapper P0-002 removed. It is in no commit and affects nothing, but anyone browsing the
tree will read it as a React wrapper that exists.

### Finding 5 -- the test that actually decided adoption, and it is not technical

All three PRC sites have **zero local users**. A read-only `zconsole` enumeration on
2026-08-30 returned zero users in `acl_users` for `directives`, `nnsa`, and `standards`;
editing is performed by the single Zope root administrator. There is no editorial team to
coordinate, and one person cannot conflict with themselves except by opening two tabs of
their own. The site's own backlog is simultaneously over its caps in all three buckets,
with every open UI ticket public-facing.

So the deciding question was never a capability question. The qualifying test is not *does
this application get opened in several tabs* -- almost everything does. It is:

> **Does one person keep several role-differentiated windows of this application open at
> once, all day, on a desktop?**

PRC Portals fails that test. A trading terminal, a dispatch or logistics console, a
broadcast control surface, an observability console, and a panel-based design tool all
pass it, and each is a better prospect than any content management system.

**Recommendation D (docs, non-blocking).** Consider that sentence as the README's opening
line. It is the shortest honest statement of who the library is for, and it costs nothing
to disqualify the rest.

### The host defect Tabula does fix, kept as a positioning example

Recorded because it is the strongest concrete case the evaluation produced, even though
this adopter declined it.

Volto locks content on edit-route entry (`Edit.jsx:527`), unlocks on unmount
(`Edit.jsx:244-252`), and sends `Lock-Token` on save (`Edit.jsx:262-264`). The
`plone.locking` behavior is enabled on every PRC content type (`Standard.xml:32`,
`Directive.xml:32`, `Policy.xml:32`, and the remainder of the profile). With two tabs open
on the same object, closing the second unlocks the object the first is still editing, and
the first tab then saves with a stale token.

`claim('edit:' + uid)` on route entry, plus a guard so a non-owning tab never calls
`unlockContent`, fixes that with no shared state, no `syncKeys`, and no fork of
`Form.jsx`. It is the one cheap Tabula integration this application has, and it was
declined on Finding 5, not on feasibility.

Generalized, this is a reusable headline: **named views as a client-side guard in front of
a server-side pessimistic lock.** Every content management system, ticketing system, and
record editor with per-object locking has this defect shape, and none of them solve it
today.

### What this review is not

No `burn-in` anomaly. Nothing was installed, no package was consumed, no invariant was
exercised, and no browser session was run against the library. The source, the published
README, `DECISIONS.md`, and the Excalidraw example were read; the host application was
read on its own server. Recommendations A through D are documentation-only, individually
optional, and none of them blocks the 0.8.0 milestone.
