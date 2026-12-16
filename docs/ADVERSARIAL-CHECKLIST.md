# Manual release checklist (lane 5), Tabula 0.7

Lane 5 covers what no automated lane reaches ([CONTRACT-v2.md](./CONTRACT-v2.md),
section 5): real memory-pressure discard and Firefox tab unloading, OS sleep, headed
hidden tabs, real-click popups in Firefox and Safari, focus across windows and
desktops, PWA windows and private windows. Safari's own checks are in
[SAFARI-CHECKLIST.md](./SAFARI-CHECKLIST.md).

Run against a production build from a recorded commit. Record browser and OS versions,
hardware, profile settings, timestamps, console output, screenshots and issue links. A
checked item without attached evidence does not satisfy the release gate.

Tabula keeps no heartbeats and no storage: membership and ownership come from the
browser's lock table only. In each item, "the peers" means the other open tabs of the
same namespace, and `await navigator.locks.query()` in a console shows the lock table.

## Machine and browser lifecycle (G3, G4, G5)

- [ ] Put the machine to sleep for several minutes, then wake it. Every tab is still listed by its peers with the same `epochId`, there is still exactly one leader, and every read settles to the lock table after wake.
- [ ] Keep tabs hidden behind other tabs in a visible (headed) browser for at least 8 minutes, in Chrome, Firefox and Safari. They stay listed, and no second leader or role owner appears.
- [ ] Chrome: turn on Memory Saver and let it discard a follower tab. The peers drop it once it is discarded; reloading it makes a new member with a new `epochId`.
- [ ] Repeat the discard for the leader tab and for a role owner. Another tab takes over only after the browser released the lock, and `query()` never lists two holders.
- [ ] Firefox: unload a tab from `about:unloads` (follower, then leader). The peers drop it and the leader moves once its lock is released.
- [ ] Force-quit and restart the browser. Restored tabs are new members with new `epochId`s; nothing from before the quit claims to own anything.

## Windows, popups and focus (G17, G18)

- [ ] Firefox and Safari: call `roles.open` from a real click. The window opens and the result is `opened` once it claims the role.
- [ ] Firefox and Safari (a Safari automation session does not block popups, so lane 4 cannot check this): call `roles.open` outside a click. The result is `blocked` and nothing is left pending.
- [ ] Move a window the tab opened with `roles.open` to another monitor or virtual desktop, then call `roles.open` again from a click in the opener. Record whether the result is `focused` and, separately, whether the browser brought the window to the front. From any other tab the result is `already-open`.
- [ ] Open a role from a notification click. Record whether the window is focused.
- [ ] Run the app as an installed PWA window next to browser tabs. Both kinds of window are members of the same namespace and share one leader.

## Domains

- [ ] In each browser, Safari included (lane 4 cannot open a private window): open tabs in a private window next to tabs in a normal window. The two sets never see each other (a private window is a separate coordination domain), and each set has its own leader.

## Result

- Status: pending manual run (owner action 5)
- Commit or deployment:
- Findings and issues:
- Evidence links:
- Reviewer:
