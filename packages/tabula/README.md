# Tabula

**Coordinate the tabs and windows of one web app.**

`@thinkly/tabula-js` 1.0 lets the same-origin tabs of an app see each other, elect
one leader for background work, hold exclusive named roles, open or focus the window
that owns a role, and send typed messages to each other. It has zero runtime
dependencies.

Authority comes from the browser's Web Locks lock table, not from heartbeats or
storage: a tab that holds a lock owns it, and a closed or crashed tab's locks are
released by the browser. Messages are hints that make other tabs look again.

> **Status: 1.0.0-next, unreleased.** The behaviour is specified in
> [docs/CONTRACT-v2.md](../../docs/CONTRACT-v2.md): every guarantee, its limits, and
> the test lane that proves it. The 0.5 documentation is in
> [packages/tabula-legacy/README.md](../tabula-legacy/README.md).

Supported browsers: Chrome and Edge 98, Firefox 96, Safari 15.4 and later.

## Quick start

```ts verify=browser
import { createTabula } from '@thinkly/tabula-js'

interface Messages {
	'cache-cleared': { at: number }
}

const tabs = createTabula<Messages>({ namespace: 'my-app' })
await tabs.ready

// Members: every live tab of this namespace, this one included.
tabs.members.on('change', (members) => {
	console.log('tabs open:', members?.length ?? 'unknown')
})

// Leader: one tab at a time runs the task; it stops when the signal aborts.
tabs.leader.run(
	(signal) =>
		new Promise<void>((resolve) => {
			signal.addEventListener('abort', () => resolve(), { once: true })
		}),
)

// Roles: at most one tab owns a role.
const result = await tabs.roles.claim('editor')
if (result.status === 'claimed') {
	result.handle.signal.addEventListener('abort', () => {
		console.log('no longer the editor:', result.handle.reason)
	})
} else if (result.status === 'held') {
	console.log('another tab is the editor:', result.owner)
}

// Channel: typed messages to every other tab of the namespace.
tabs.channel.on('cache-cleared', ({ at }, { from }) => {
	console.log(`tab ${from} cleared the cache at ${at}`)
})
tabs.channel.send('cache-cleared', { at: Date.now() })
```

Every read can be `unknown`: before the first snapshot, while the page is frozen or
in the back-forward cache, and when the browser lacks `navigator.locks.query()`. Code
that acts on ownership checks the result of `claim`, not a read.

## Testing

`@thinkly/tabula-js/testing` runs the same core on a simulated runtime with a
virtual clock, so tests are deterministic and need no browser.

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
assert.deepEqual(b.roles.owner('editor'), { kind: 'owned', epochId: a.epochId(), self: false })
```

## API

Main entry, `@thinkly/tabula-js`:

<!-- api-table:main:start -->
| Export | Kind |
|---|---|
| `createTabula` | function: the instance for one namespace in this document |
| `TabulaError` | class: every throw and rejection, with a stable `code` |
| `Tabula` | type: the instance |
| `TabulaOptions` | type: `namespace`, `freeze`, `openParam` |
| `Capabilities` | type: what the browser supports |
| `Support` | type: `'supported' \| 'unsupported'` |
| `Status` | type: `initializing`, `active`, `suspended`, `destroyed` |
| `Owner` | type: `owned`, `vacant` or `unknown` |
| `Member` | type: one live tab |
| `ClaimResult` | type: result of `roles.claim` |
| `RoleHandle` | type: a held role |
| `EndReason` | type: why a role handle ended |
| `OpenOptions` | type: options of `roles.open` |
| `OpenResult` | type: result of `roles.open` |
| `WindowLike` | type: the window in an `OpenResult` (the `WindowProxy` in a browser) |
| `LeaderRegistration` | type: result of `leader.run` |
| `LeaderAbortReason` | type: why a leader task's signal aborted |
| `LeaderEnd` | type: why a registration ended |
| `SendResult` | type: result of `channel.send` |
| `ListenOptions` | type: `signal` for listeners |
| `ErrorCode` | type: `destroyed`, `duplicate`, `invalid-argument` |
<!-- api-table:main:end -->

Testing entry, `@thinkly/tabula-js/testing`:

<!-- api-table:testing:start -->
| Export | Kind |
|---|---|
| `createTabula` | function: an instance inside a simulated document |
| `World` | class: the simulated browser: clock, locks, channel, documents |
| `MemoryDocument` | class: one simulated document, with lifecycle controls |
| `MemoryWindow` | class: a window opened by `roles.open` |
| `TabulaError` | class: as in the main entry |
| `WorldOptions` | type: seed, engine profile, grant order, latency |
| `DocumentOptions` | type: URL, hidden, and which platform APIs exist |
| `DocumentFaults` | type: faults to inject into one document's `query` and lock requests |
| `EngineProfile` | type: the engine whose timing the world follows |
<!-- api-table:testing:end -->

## License

[MIT](./LICENSE)
