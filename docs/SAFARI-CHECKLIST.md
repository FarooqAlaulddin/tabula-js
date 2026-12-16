# Safari checklist (lane 4), Tabula 0.7

Lane 4 is real Safari on macOS. It covers the guarantees whose Safari behaviour no
automated lane reaches ([CONTRACT-v2.md](./CONTRACT-v2.md), section 5): the lock table
and watchers (A1, A3, A20), channel delivery and release-then-nudge order (A12, A27),
bfcache release (G9, G10), hidden tabs and freeze (G3, G11), popups (G17) and focus
(G18). Playwright WebKit is not Safari evidence. Safari automation runs visible, so
this lane is run by the owner.

Record for a completed run: macOS and Safari versions, hardware, date, tester, the
commit or deployment under test, and any setting that differs from the defaults.
Attach console output and screenshots for every failure.

Setup: serve the demo (`pnpm demo`, bound to 127.0.0.1) or use the deployed demo, and
open Safari's Web Inspector console in each tab. `await navigator.locks.query()`
shows the lock table. Tabula's lock names are `tabula-js:v1:<namespace>:leader`,
`tabula-js:v1:<namespace>:view:<role>` and `tabula-js:v2:<namespace>:t:<epochId>`.

## Lock table and watchers (A1, A3, A20, G3, G4)

- [ ] With three tabs open, `query()` in any tab lists one held membership lock per tab, each with a non-empty `clientId`, one held leader lock, and pending shared watcher requests (A1).
- [ ] Close one tab. Within a second every other tab's Connected Tabs list drops it, and `query()` lists no membership lock for it (A3, G4).
- [ ] Navigate one tab to another origin, then one within the origin. Each time the peers drop it, and no tab shows a member that is not open (no phantom member, A20).
- [ ] Close the leader tab. Exactly one other tab becomes leader, and `query()` never lists two holders of the leader lock.

## Channel and release order (A12, A27, G5)

- [ ] Send a burst of channel messages from one tab. Every other tab receives them once, in order (A12).
- [ ] Claim a role in one tab, then release it. Every other tab reads it vacant within a second, without waiting for the 15 s backstop. Repeat 20 times (A27, G5: WebKit can settle a release before `query()` drops the lock).

## bfcache (G9, G10)

- [ ] In a tab that holds a role, navigate to another page, then go back. Record whether Safari restored the page from the bfcache (`pageshow` with `persisted` true).
- [ ] While that tab is away, another tab's claim of the role succeeds: the cached page released its locks at `pagehide` (G10).
- [ ] After a restore the instance has a new `epochId`, becomes active, and does not hold the role it held before (G9).

## Hidden tabs and freeze (G3, G11)

- [ ] Keep a member tab hidden for at least 8 minutes. Every other tab keeps listing it (G3).
- [ ] Keep the leader tab hidden for at least 8 minutes. No second leader appears. Record whether Safari fired `freeze` and `resume` (Safari's freeze behaviour is not measured, G11).

## Popups and focus (G17, G18)

- [ ] Call `roles.open` from a real click. The window opens, and the result is `opened` once it claims the role.
- [ ] Call `roles.open` outside a click. Record the result (`blocked` is expected) and that nothing is left pending.
- [ ] From the tab that opened the role's window, call `roles.open` again from a click. Record whether the result is `focused` and whether Safari brought the window to the front (G18 promises the call, not the focus). From any other tab the result is `already-open`.

## Domains

- [ ] Open tabs in a private window next to tabs in a normal window. The two sets never see each other: a private window is a separate coordination domain.

## Result

- Status: pending Safari run (owner action 4)
- Findings and issues:
- Evidence links:
- Reviewer:
