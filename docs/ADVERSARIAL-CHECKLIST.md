# Manual release checklist (lane 5), Tabula 0.7

Lane 5 covers what no automated lane reaches ([CONTRACT-v2.md](./CONTRACT-v2.md),
section 5): real memory-pressure discard and Firefox tab unloading, OS sleep, headed
hidden tabs, real-click popups in Firefox and Safari, focus across windows and
desktops, PWA windows and private windows. Safari's own checks are in
[SAFARI-CHECKLIST.md](./SAFARI-CHECKLIST.md).

**Not a release gate (owner decision, 2026-12-16).** Every open item checks browser or OS behaviour
that Tabula does not control, or records it, and lanes 1-4 plus the scripted run cover the
lock paths they depend on: sleep pauses a browser without releasing locks and Tabula keeps no
heartbeat; headed hiding only throttles timers further; Firefox unloading destroys the
document, the same release path as discard and force-quit; window focus on another desktop or
from a notification is browser policy; an installed PWA shares the profile's lock manager;
private-window isolation is the browser's. Safari popup blocking outside a click is the one
item that would exercise Tabula's reading of `window.open`, which passed in Firefox. The items
stay below as an optional walkthrough.

Run against a production build from a recorded commit. Record browser and OS versions,
hardware, profile settings, timestamps, console output, screenshots and issue links. A
checked item without attached evidence does not satisfy the release gate.

Tabula keeps no heartbeats and no storage: membership and ownership come from the
browser's lock table only. In each item, "the peers" means the other open tabs of the
same namespace, and `await navigator.locks.query()` in a console shows the lock table.

`node lane5/run.mjs` runs the items a script can reach, in headless Chrome and Firefox with
temporary profiles (it opens no window and never touches the user's own browsers). An item
marked "(scripted)" below was checked that way; what it does not cover stays open and is
named in the item.

## Machine and browser lifecycle (G3, G4, G5)

- [ ] Put the machine to sleep for several minutes, then wake it. Every tab is still listed by its peers with the same `epochId`, there is still exactly one leader, and every read settles to the lock table after wake.
- [ ] Keep tabs hidden behind other tabs in a visible (headed) browser for at least 8 minutes, in Chrome, Firefox and Safari. They stay listed, and no second leader or role owner appears. (Scripted: headless Chrome and Firefox passed; Safari passed in lane 4. A headed Chrome and Firefox run is still open.)
- [x] (scripted, Urgent Discard from `chrome://discards`, the browser's own discard path; Memory Saver itself not waited for) Chrome: turn on Memory Saver and let it discard a follower tab. The peers drop it once it is discarded; reloading it makes a new member with a new `epochId`.
- [x] (scripted) Repeat the discard for the leader tab and for a role owner. Another tab takes over only after the browser released the lock, and `query()` never lists two holders.
- [ ] Firefox: unload a tab from `about:unloads` (follower, then leader). The peers drop it and the leader moves once its lock is released.
- [x] (scripted, Chrome and Firefox: SIGKILL, then relaunch on the same profile with session restore) Force-quit and restart the browser. Restored tabs are new members with new `epochId`s; nothing from before the quit claims to own anything.

## Windows, popups and focus (G17, G18)

- [ ] (Firefox scripted with a WebDriver BiDi trusted click: passed, and `focused` / `already-open` on later opens; Safari passed in lane 4) Firefox and Safari: call `roles.open` from a real click. The window opens and the result is `opened` once it claims the role.
- [ ] (Firefox scripted: passed, with Firefox's default popup blocker; Safari still open) Firefox and Safari (a Safari automation session does not block popups, so lane 4 cannot check this): call `roles.open` outside a click. The result is `blocked` and nothing is left pending.
- [ ] Move a window the tab opened with `roles.open` to another monitor or virtual desktop, then call `roles.open` again from a click in the opener. Record whether the result is `focused` and, separately, whether the browser brought the window to the front. From any other tab the result is `already-open`.
- [ ] Open a role from a notification click. Record whether the window is focused.
- [ ] Run the app as an installed PWA window next to browser tabs. Both kinds of window are members of the same namespace and share one leader.

## Domains

- [ ] (Chrome scripted with an off-the-record browser context, the one an incognito window uses: passed; Firefox and Safari still open) In each browser, Safari included (lane 4 cannot open a private window): open tabs in a private window next to tabs in a normal window. The two sets never see each other (a private window is a separate coordination domain), and each set has its own leader.

## Result

- Status: scripted part PASS (2026-12-16); by-hand part not run, dropped as a release gate
  (owner decision, 2026-12-16)
- Commit or deployment: `3337250` (main after lane 4), local build served on 127.0.0.1
- Scripted run: `node lane5/run.mjs`, Chrome 159.0.8154.107 and Firefox 162.0.1, headless,
  macOS 27.2.1, Apple M4 Pro: 14 passed, 0 failed.
  - Hidden 8 min (Chrome, Firefox): 17 samples each, leader, role owner and members stable,
    the hidden tabs hidden throughout, no leader change.
  - Chrome discard: the peers dropped a discarded follower 56 ms after Urgent Discard; another
    tab claimed the role 43 ms and took the lead 42 ms after the owner's and the leader's
    discard; never more than one holder of the leader or role lock; the reloaded tab joined
    with a new `epochId`.
  - Force-quit: Chrome and Firefox restored 2 tabs each, all with new `epochId`s, and the
    lock table held nothing from before the quit.
  - Firefox popups: outside a click `blocked` with no window and nothing pending; from a
    click `opened`; again from the opener `focused`; from another tab `already-open` with a
    focus request at the owner.
  - Chrome off-the-record context: each set listed only its own 2 members and had its own leader.
- Still by hand (they need a screen or the OS): sleep and wake; headed hidden tabs in
  Chrome and Firefox; Firefox `about:unloads` (WebDriver cannot open it); Safari popup
  blocking outside a click; another monitor or desktop; notification click; installed PWA
  (Chrome 159 offers no `PWA.install` over CDP); private windows in Firefox and Safari.
- Findings and issues: none.
- Evidence links:
- Reviewer:
