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

Automated run: `node lane4/run.mjs` drives real Safari through `safaridriver` (needs
`sudo safaridriver --enable`, or Develop > Allow Remote Automation) with the lane 3
harness page on 127.0.0.1, and checks every item below except the two marked as manual.
Safari opens visibly while it runs; do not use Safari during a run.

Setup for a manual run: serve the demo (`pnpm demo`, bound to 127.0.0.1) or use the deployed demo, and
open Safari's Web Inspector console in each tab. `await navigator.locks.query()`
shows the lock table. Tabula's lock names are `tabula-js:v1:<namespace>:leader`,
`tabula-js:v1:<namespace>:view:<role>` and `tabula-js:v2:<namespace>:t:<epochId>`.

## Lock table and watchers (A1, A3, A20, G3, G4)

- [x] With three tabs open, `query()` in any tab lists one held membership lock per tab, each with a non-empty `clientId`, one held leader lock, and pending shared watcher requests (A1).
- [x] Close one tab. Within a second every other tab's Connected Tabs list drops it, and `query()` lists no membership lock for it (A3, G4).
- [x] Navigate one tab to another origin, then one within the origin. Each time the peers drop it, and no tab shows a member that is not open (no phantom member, A20).
- [x] Close the leader tab. Exactly one other tab becomes leader, and `query()` never lists two holders of the leader lock.

## Channel and release order (A12, A27, G5)

- [x] Send a burst of channel messages from one tab. Every other tab receives them once, in order (A12).
- [x] Claim a role in one tab, then release it. Every other tab reads it vacant within a second, without waiting for the 15 s backstop. Repeat 20 times (A27, G5: WebKit can settle a release before `query()` drops the lock).

## bfcache (G9, G10)

- [x] In a tab that holds a role, navigate to another page, then go back. Record whether Safari restored the page from the bfcache (`pageshow` with `persisted` true).
- [x] While that tab is away, another tab's claim of the role succeeds: the cached page released its locks at `pagehide` (G10).
- [x] After a restore the instance has a new `epochId`, becomes active, and does not hold the role it held before (G9).

## Hidden tabs and freeze (G3, G11)

- [x] Keep a member tab hidden for at least 8 minutes. Every other tab keeps listing it (G3).
- [x] Keep the leader tab hidden for at least 8 minutes. No second leader appears. Record whether Safari fired `freeze` and `resume` (Safari's freeze behaviour is not measured, G11).

## Popups and focus (G17, G18)

- [x] Call `roles.open` from a real click. The window opens, and the result is `opened` once it claims the role.
- [ ] (manual) Call `roles.open` outside a click. Record the result (`blocked` is expected) and that nothing is left pending.
- [x] From the tab that opened the role's window, call `roles.open` again from a click. Record whether the result is `focused` and whether Safari brought the window to the front (G18 promises the call, not the focus). From any other tab the result is `already-open`.

## Domains

- [ ] (manual) Open tabs in a private window next to tabs in a normal window. The two sets never see each other: a private window is a separate coordination domain.

## Result

- Status: automated run PASS, `node lane4/run.mjs` -> `SUMMARY 14 passed, 0 failed, 3 recorded, 1 manual`, exit 0. The two manual items are not run: lane 5 was dropped as a release gate (owner decision, 2026-12-16).
- Run: 2026-12-16, Safari 27.2, macOS 27.2.1, Apple M4 Pro (Mac16,8), commit `836cbaa` (main after the 0.7.0 merge) plus the lane 4 runner; default Safari settings in the automation session.
- Findings:
  - Lock table (A1): 3 membership locks with distinct non-empty `clientId`s, 1 leader holder, 6 pending shared watchers.
  - Close (A3, G4): the peer dropped the closed tab 45 ms after the close command; no membership lock left.
  - Navigate (A20): peers dropped the tab 35 ms (other origin) and 38 ms (same origin) after navigation; no phantom member, the member list matched the lock table.
  - Leader close: the remaining tab became leader; never more than 1 holder of the leader lock.
  - Channel (A12): 50 of 50 messages to each of two tabs, once and in order.
  - Release (A27, G5): 20 of 20 releases read vacant by the peer within 1 s (11-43 ms, including the driver's tab switch).
  - bfcache (G9, G10): Safari restored the page from the bfcache (`pageshow` persisted true); a peer claimed the role 29 ms after the navigation; after the restore the epoch was new, status active, the role not held, the old handle `suspended`.
  - Hidden (G3, G11): a leader tab and a member tab hidden for 8 minutes 5 s, 17 samples: members, leader and role owner stable, 0 leader changes. Safari fired no `freeze` or `resume` event.
  - Popups (G17): from a click, `opened`. Outside a click (timer, `isActive` false) the automation session still opened the window: it does not apply Safari's default popup blocking, so `blocked` stays a manual check.
  - Focus (G18): a second open from the opener returned `focused`, and Safari brought the popup window to the front (it logged window focus and `visible`); from another tab, `already-open` and one `focus-request` at the owner.
- Driver limits found while writing the runner: a click reaches only a tab whose window has focus, and minimizing a window makes `safaridriver` stop answering; the runner moves the popup aside and switches windows instead.
- Evidence links: the run's console output is in the commit message that adds this result.
- Reviewer: owner
