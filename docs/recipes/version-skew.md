# Recipe 3: deploy version skew

Source: [version-skew.ts](./version-skew.ts).

When one tab learns that the server runs a newer build, for example from a schema
header that differs from the build's fingerprint, every tab should show the "updated"
banner, not only the tab that happened to make the request.

## How it works

- The API client calls `report(serverVersion)` with the version it sees on any
  response. On a mismatch the recipe sends `app:outdated` first, then calls
  `onOutdated` in this tab: `onOutdated` may reload, and a reload ends the channel.
- Every other live tab calls `onOutdated` when the message arrives. Each tab calls it
  at most once.
- **Missed broadcasts.** A tab in the back-forward cache, frozen, or still starting
  misses the message. The recipe therefore asks the server itself at start and on
  `restored` (`checkServer`), which is the boot check an app already has.

## Limits

- The channel reaches live tabs of the same origin only. A tab that is closed and
  reopened later runs the start check.
