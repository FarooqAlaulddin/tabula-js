# Migrating from 0.5 to 0.7

Tabula 0.7 is a new API on a new core. It keeps what 0.5 got right: the leader and
the named-view locks, which keep their exact 0.5 names. It removes what could not be
made correct: heartbeats, storage leases, the localStorage registry and shared state.
The behaviour of 0.7 is specified, guarantee by guarantee, in
[CONTRACT-v2.md](./CONTRACT-v2.md). This guide maps the 0.5 API onto it.

## Before you start

- **Browser floor.** Chrome and Edge 98, Firefox 96, Safari 15.4. Below it, or where
  a capability is missing, 0.7 reports `unsupported` instead of throwing.
  `createTabula` never throws for a missing capability. 0.5 threw `CapabilityError`.
- **Mixed deployment works for exclusion only.** During a rollout, a 0.5 tab and a
  0.7 tab of the same namespace exclude each other on the leader and on every role,
  because the lock names are the same (G22). A 0.7 tab reads a 0.5 owner as
  `{ kind: 'owned', epochId: null, self: false }`. A 0.5 tab gets `conflict` for a
  role a 0.7 tab holds, but cannot name the owner: `owner` is `null` and
  `views.has(role)` is false. Nothing else crosses between
  versions: no state, no presence, no channel messages, no focus requests. A 0.5 tab
  sends 0.7 no hint when it releases a lock, so a 0.7 tab reads that release at its
  next refresh. Refreshes come from lifecycle events or the backstop, which runs
  every 15 s while the tab is visible. A 0.7 `claim()` is never stale: it asks the
  browser's lock table directly.
- **One version per document.** Do not load 0.5 and 0.7 in the same page. Both use
  the document's lock `clientId`, so 0.7 would read the 0.5 owner as itself.
- **0.5.x is not patched.** Its known issues are listed in the
  [0.5 README](../packages/tabula-legacy/README.md#known-issues-in-05x).

## API map

| 0.5 | 0.7 |
|---|---|
| `createWorkspace(namespace, options)` | `createTabula({ namespace, freeze, openParam })` |
| `workspace.ready` | `tabs.ready`: resolves with the capabilities when the instance is active |
| `workspace.status()` | `tabs.status()`: `initializing`, `active`, `frozen`, `suspended` or `destroyed` (`frozen` from a `freeze` event to `resume`) |
| `workspace.state` | removed: keep truth on the server; use `channel` for notifications |
| `workspace.tabs.list()` | `tabs.members.list()`: `null` while unknown |
| `workspace.tabs.current().id` | `tabs.epochId()`: new on every load and every bfcache restore |
| `workspace.tabs.leader()`, `isLeader()` | `tabs.leader.owner()`: `owned` with `self`, `vacant` or `unknown` |
| `workspace.onLeader(setup)` | `tabs.leader.run(task)`: the task stops when its `signal` aborts |
| `workspace.views.get(name)`, `has(name)` | `tabs.roles.owner(role)` |
| `workspace.claim(name)` | `tabs.roles.claim(role)`: `claimed`, `held`, `aborted`, `unsupported` or `not-ready` |
| `handle.release()` | `handle.release()`: settles when the lock is released |
| `handle.on('conflict')` | `handle.signal`: aborts once, with `handle.reason` |
| `workspace.open(name, options)` | `tabs.roles.open(role, url, options)`: call it inside a user gesture |
| `workspace.focus(name)` | `tabs.roles.open(role, url)`: focuses the window when the platform allows |
| `tab:join`, `tab:leave` events | `tabs.members.on('change')` |
| `leader:change` event | `tabs.leader.on('change')` |
| `view:claimed`, `view:vacant` events | `tabs.roles.on('change')` |
| `view:conflict`, `protocol:incompatible`, `sync:status` | removed |
| `heartbeat`, `timeout`, `readyTimeout`, `openTimeout` | removed: `roles.open` takes `timeoutMs` |
| `CapabilityError`, `Storage*Error`, `ViewAlreadyClaimedError`, `Workspace*Error` | `TabulaError` with `code` `destroyed`, `duplicate` or `invalid-argument` |
| `createMockWorkspace`, `createTestCluster` | `World` and `createTabula` from `@thinkly/tabula-js/testing` |

## Leader work

In 0.5, `onLeader(setup)` ran `setup` while this tab held the leader lock and called
its cleanup on transfer. In 0.7 the task receives an `AbortSignal` and must stop when
it aborts. The registration keeps competing for leadership until `stop()` is called.

```text
// 0.5
workspace.onLeader(() => {
	const socket = new WebSocket('/feed')
	return () => socket.close()
})
```

```ts verify=ts
import { createTabula } from '@thinkly/tabula-js'

const tabs = createTabula({ namespace: 'my-app' })

const registration = tabs.leader.run(
	(signal, lease) =>
		new Promise<void>((resolve) => {
			const socket = new WebSocket(`/feed?claim=${lease.claimId}`)
			signal.addEventListener(
				'abort',
				() => {
					socket.close()
					resolve()
				},
				{ once: true },
			)
		}),
)

// Later: stop competing; settles when the task settled and the lock is released.
void registration.stop()
```

The signal's reason says why the task stopped: `stopped`, `lost`, `frozen`,
`suspended` or `destroyed`, or `completed` and `error` when the task itself returned
or threw; the signal aborts however the invocation ends, so cleanup bound to it always
runs. A leader keeps its lock while its page is frozen.
`createTabula({ namespace, freeze: 'release-leader' })` gives the lock up on
freeze so another tab can lead. That is only safe when the leader's work is
idempotent, because the frozen task can overlap its successor after resume (G11).

## Named views become roles

The lock behind a role is the 0.5 view lock. A 0.7 tab may own several roles, so
`ViewAlreadyClaimedError` is gone.

```text
// 0.5
const claim = await workspace.claim('editor')
if (claim.status === 'conflict') console.log('owned by', claim.owner)
else claim.handle.on('conflict', (event) => console.log(event.incoming))
```

```ts verify=ts
import { createTabula } from '@thinkly/tabula-js'

const tabs = createTabula({ namespace: 'my-app' })
await tabs.ready

const result = await tabs.roles.claim('editor')
if (result.status === 'claimed') {
	result.handle.signal.addEventListener('abort', () => {
		console.log('no longer the editor:', result.handle.reason)
	})
} else if (result.status === 'held') {
	console.log('another tab is the editor', result.owner)
} else {
	console.log('cannot claim now:', result.status)
}
```

There is no steal. A role ends with `released`, `lost`, `suspended` or `destroyed`.
In 0.7 a reload is a new document: it does not reclaim the role its previous load
held.

## Opening and focusing a role's window

`roles.open(role, url)` opens the role's page in a named window, or reports that
another tab already owns it. Call it synchronously inside a click handler, because
browsers block popups outside a user gesture. Focus works only through the window
this tab opened. Every other owner gets a `focus-request` on its handle, which the
app can turn into a notification.

```ts verify=ts
import { createTabula } from '@thinkly/tabula-js'

const tabs = createTabula({ namespace: 'my-app' })

document.querySelector('#open-editor')?.addEventListener('click', async () => {
	const result = await tabs.roles.open('editor', '/editor')
	if (result.status === 'blocked') console.log('the browser blocked the popup')
})
```

The editor page claims the role when it loads. The open token in its URL ties that
claim to the opener's call.

## Presence

0.5 inferred presence from heartbeats and storage leases. A throttled tab could be
pruned (M1). In 0.7 a member is a document that holds its membership lock, so a
hidden or frozen tab stays a member until it is closed, discarded or crashes.
`members.list()` returns `null` while the instance cannot know, for example before
its first snapshot or while frozen. Treat `null` as unknown, never as empty.

```ts verify=ts
import { createTabula } from '@thinkly/tabula-js'

interface Meta {
	view: string
}

const tabs = createTabula<Record<string, unknown>, Meta>({ namespace: 'my-app' })
tabs.members.announce({ view: 'inbox' })
tabs.members.on('change', (members) => {
	if (members === null) return
	console.log(members.map((member) => member.meta?.view ?? 'not heard yet'))
})
```

## Shared state

0.7 has no shared state. Keep the truth on the server, and use the channel to tell
other tabs to look again. The [recipes](./recipes/README.md) show the common cases:

- one server connection shared by every tab;
- telling every tab that a new version is deployed;
- logging out everywhere.

```ts verify=ts
import { createTabula } from '@thinkly/tabula-js'

interface Messages {
	'settings:changed': { theme: 'light' | 'dark' }
}

const tabs = createTabula<Messages>({ namespace: 'my-app' })
tabs.channel.on('settings:changed', ({ theme }) => {
	document.documentElement.dataset.theme = theme
})
tabs.channel.send('settings:changed', { theme: 'dark' })
```

The sender does not receive its own message. `send` returns `sent`, `unsupported`
(without `BroadcastChannel`) or `suspended` (while in the back-forward cache).

## Effects outside the page

A tab learns that it lost a role or leadership asynchronously, and work it already
started still runs. If a role or a leader task writes to a server, send its `claimId`
(`handle.claimId`, or `lease.claimId` for a leader task) and let the server arbitrate
(G12).

## Tests

`@thinkly/tabula-js/testing` runs the same core on a simulated browser with a
virtual clock. `World` replaces `createTestCluster`. Each `world.document()` is a
tab, with controls for hidden, freeze, bfcache, discard and crash.

```mjs verify=esm
import { strict as assert } from 'node:assert'
import { World, createTabula } from '@thinkly/tabula-js/testing'

const world = new World()
const a = createTabula({ namespace: 'app' }, world.document())
const b = createTabula({ namespace: 'app' }, world.document())
await world.settle()

const claim = a.roles.claim('editor')
await world.settle()
assert.equal((await claim).status, 'claimed')
assert.equal(b.roles.owner('editor').kind, 'owned')
```
