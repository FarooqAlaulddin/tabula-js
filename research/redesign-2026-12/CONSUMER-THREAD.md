# First consumer: Thread (feed frontend)

Decision: the first consumer is Thread (owner decision, 2026-12-06). This file states
what Thread needs from Tabula 1.0 as acceptance scenarios, written before any code.
Phase 7 runs them against Thread's real frontend bundle using the packed tarball.

## What Thread does today (read from `~/Projects/Threads`, `main`, 2026-12-06)

- **Tab count.** `apps/feed/frontend/src/core/presence/index.ts` counts how many of
  this browser's tabs show a workspace. The workspace page says "open in {n} tabs"
  (`src/pages/workspaces/handoff.ts`, words `workspaces.hand.tabs`). It is a
  `BroadcastChannel` beat every 5 s with a 150 s stale window, chosen "because a
  browser slows a hidden tab's timers to one a minute". A tab hidden longer than the
  window, or frozen, drops out of the count while it is still open.
- **Live stream.** Every tab opens its own `EventSource` on `api/feed/events`
  (`src/core/live/stream.ts`, started in `src/shell/index.ts`). N tabs make N server
  connections and N change-feed reads.
- **Version skew.** The API client compares `X-Feed-Schema` with the build's
  fingerprint; a mismatch shows the "updated" banner and reloads that tab only
  (`src/shell/updated.ts`).
- **Logout.** A form POST from one tab; other tabs learn only on their next failing
  request.
- No `window.open`, no notifications, no shared client state, no feature flags.

## Jobs Thread needs

| Job | Needed | Why |
|---|---|---|
| Members | yes | the tab count, with a per-member hint of which workspace it shows |
| Leader | yes | one `EventSource` per browser instead of one per tab |
| Channel | yes | relay stream events; logout everywhere; version skew everywhere |
| Roles | no | no exclusive window today |
| Open | no | no `window.open` today |
| State | no | the server owns all state; tabs only relay events |

Consequences for the plan:
- Phase 6 builds no `state` module (MASTERPLAN section 6 stays a constraint list).
- Recipes written for Thread: 1 (one server connection through the leader), 3 (deploy
  version skew), 4 (logout everywhere). Roles and open stay in the core because they
  are core jobs of the product (MASTERPLAN section 2); their guarantees are proved in
  lanes 1 to 3, not by Thread.
- Members need an app-supplied hint per member (Thread's "which workspace"). This is
  added to the API as `members.announce(meta)`; `meta` travels with the existing
  presence message and is a hint, like `visible`.

## Acceptance scenarios

Each runs in real Chromium headless against Thread's built frontend with the flag on,
with Tabula installed from the packed tarball. The server side is Thread's feed API
or a stub that serves the same `/boot` and `api/feed/events` contract.

- **T1. Count.** Two tabs on workspace W both say "open in 2 tabs". A third tab on
  workspace V leaves W's count at 2 and says 1 for V. Moving a tab from W to V updates
  both counts in every tab without a reload.
- **T2. Count survives throttling.** A tab that stays hidden is still counted. Lane 3
  proves the mechanism over 8 minutes in real Chrome; T2 checks Thread wiring: the
  count reads the member list, never a timer.
- **T3. Count drops a closed tab.** Closing one of two tabs on W makes the other say
  "open in 1 tab" without waiting on any timer (discovered by the watcher grant).
- **T4. One stream.** With three tabs open, the server sees exactly one open
  `api/feed/events` connection, and every tab receives every event it would have
  received with its own stream.
- **T5. Stream handover.** Closing the tab that holds the stream makes another tab
  open one, resuming from the last event id it relayed, and no event delivered after
  the handover is missed by any remaining tab. Also run with the successor being a
  tab that joined after the last event (it learns the cursor from a peer).
- **T5f. Handover under real freeze (lane 3).** In real Chrome headless with
  `release-leader`, freeze the tab that holds the stream over CDP (the test asserts
  the page's `freeze` event fired), let another tab take the stream while events
  keep arriving, then resume the frozen tab. Every tab's applied event ids are
  strictly increasing and gap-free against the server's log: none applied twice, none
  missed.
- **T6. Logout everywhere.** Logging out in one tab makes every other live tab of
  the origin show the signed-out state; a tab restored from the bfcache afterwards
  shows it after its re-check.
- **T7. Version skew everywhere.** When one tab sees a schema mismatch, every tab
  shows the "updated" banner.
- **T8. Flag off.** With the flag off, Thread behaves exactly as today: its own
  presence counter and one stream per tab.
- **T9. Degraded.** Without Web Locks (or with `query` throwing), each tab runs its
  own stream and counts itself, as today; nothing throws.

## Wiring rules (from the contract review, agy F11, F12)

- **Gate.** Thread takes the Tabula path only when `capabilities()` reports
  `locks`, `query` and `channel` all `supported`. With locks but no channel, one
  leader would hold the stream and followers would hear nothing (T9 covers both).
- **Freeze.** Thread creates its instance with `freeze: 'release-leader'`: a frozen
  background leader would otherwise keep the stream lock while its `EventSource`
  stalls. Firefox and Safari fire no `freeze` event; there a hidden leader keeps the
  stream, which matches today's per-tab behaviour.
- **Cursor.** The leader relays every frame that moves the cursor, `caught_up`
  included, so every follower holds the last event id. A newly granted leader that
  has no cursor asks peers for theirs on the channel and waits a short bounded time;
  with no answer it connects with the server's re-anchor path (the existing `gap`
  handling), never with `newest=0` silently. Scenario T5 runs with a tab that joined
  after the last event.
- **Duplicates are dropped by event id.** Under `release-leader` a resumed old leader
  and the new leader can both deliver frames for a moment, and the cursor catch-up can
  repeat an event a follower already has. Every tab, the leader included, applies an
  event only if its id is above the last id it applied, and ignores it otherwise. The
  leader task closes its `EventSource` synchronously as the first statement of its
  signal's `abort` handler, before anything else.
- **Logout and skew reach live tabs only.** A tab in the bfcache or still
  initializing misses the broadcast. On `restored` and at boot, Thread re-checks the
  session and the schema against the server (it already does at boot). The logout
  tab calls `channel.send('logout')` synchronously in the submit handler, before the
  form POST navigates.

## Flag

Thread has no feature-flag mechanism. Phase 7 adds one: the `<meta name="feed-tabs"
content="tabula">` tag (absent means off), read once at boot like the existing
`feed-base` meta tag. The server, a test page or a deploy decides it; the frontend
code ships both paths.

## Sign-off

Thread's sign-off of the contract and of the Phase 7 results is an owner action:
Thread is the owner's own project. See STATUS.md, "Owner actions".
