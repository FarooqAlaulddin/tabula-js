# Recipe 4: logout everywhere

Source: [logout-everywhere.ts](./logout-everywhere.ts).

Logging out in one tab should end the session in every tab, not only on each tab's
next failing request.

## How it works

- Call `logout()` synchronously in the logout form's submit handler, before the POST
  navigates. A message sent after the page starts unloading may never leave it.
  `logout()` returns the `SendResult` (`sent`, `unsupported` or `suspended`).
- Every other live tab calls `onLoggedOut` once when the message arrives. The tab that
  logs out is not told: there is no self-delivery, and its own POST response handles it.
- **Missed broadcasts.** A tab in the back-forward cache, frozen, or still starting
  misses the message. The recipe checks the session with the server at start and on
  `restored` (`checkSession`) and logs the tab out if it is no longer valid.

## Limits

- Logout is enforced by the server. The message only makes the other tabs notice
  sooner.
