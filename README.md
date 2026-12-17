# Tabula

**Coordinate the tabs and windows of one web app.**

`@thinkly/tabula-js` lets the same-origin tabs of an app see each other, elect one
leader for background work, hold exclusive named roles, open or focus the window that
owns a role, and send typed messages to each other. It has zero runtime dependencies.

Authority comes from the browser's Web Locks lock table, not from heartbeats or
storage. A tab that holds a lock owns it, and the browser releases the locks of a
tab that closes or crashes. Messages are only hints that make other tabs look again.
Where the browser cannot provide exclusion, Tabula reports `unsupported`; it never
fakes it.

Supported browsers: Chrome and Edge 98, Firefox 96, Safari 15.4 and later.

## Install

```bash
npm install @thinkly/tabula-js@next
```

The quick start, the API reference and the testing entry are in the
[package README](./packages/tabula/README.md).

## Who it is for

One person keeps several windows of one web app open at once, on one desktop
browser. Each window has its own job: a trading, dispatch or control-room screen, an
observability tool, or a panel-based design tool. Tabula coordinates those windows:

- **Members:** the live tabs of the app, without heartbeats.
- **Leader:** one tab at a time runs a task, such as the app's one server connection.
- **Roles:** exclusive named roles. A tab claims a role, sees who owns it, releases
  it, and is told when it loses it.
- **Channel:** typed messages between tabs. A message also makes hidden tabs look
  again.
- **Open:** opens a role in a window, or reports that it is already open. It focuses
  that window where the platform allows.

It is not a database, a server lock, a cross-device transport or shared state. The
server owns the truth. A tab's authority ends at the tab: work with effects outside
the page must be fenced by the server, using the claim id Tabula provides.

## Documentation

- [Package README: quick start, API, testing](./packages/tabula/README.md)
- [Behaviour contract for 0.7](./docs/CONTRACT-v2.md): every guarantee, its limits,
  and the test lane that proves it
- [Migrating from 0.5](./docs/MIGRATION.md)
- [Recipes](./docs/recipes/README.md): one shared server connection, version skew,
  logout everywhere
- [Design decisions and non-goals](./DECISIONS.md)
- [Release procedure](./docs/RELEASING.md)

The [live demo](https://farooqalaulddin.github.io/tabula-js/) and the
[Excalidraw example](https://farooqalaulddin.github.io/tabula-js/excalidraw/) are built
from this repository's 0.7 source and deployed on every push to `main`.

### Version 0.5

0.5.x is superseded and is not patched. Its documentation and known issues are in
the [0.5 README](./packages/tabula-legacy/README.md). Its operational guide is
[BEHAVIOR.md](./docs/BEHAVIOR.md) and its contract is [CONTRACT.md](./docs/CONTRACT.md).
A 0.5 tab and a 0.7 tab of one namespace exclude each other on the leader and on
roles. Nothing else crosses between versions.

## Development

The repository uses the pnpm version pinned in `packageManager`. The lanes are those of
[CONTRACT-v2.md](./docs/CONTRACT-v2.md):

- lane 1 simulates browsers in memory (`pnpm test`);
- lane 2 runs the conformance suite on the memory runtime and on headless Chromium,
  Firefox and WebKit through Playwright (`pnpm test:conformance`; the browser suite
  in `e2e/` is `pnpm test:e2e`);
- lane 3 drives real headless Chrome over raw CDP, for hidden tabs, freeze, bfcache,
  discard, crash, popups and focus (`node lane3/run.mjs all`; CI runs it on pull requests into `main`);
- lane 4 is real Safari through `safaridriver` (`node lane4/run.mjs`; [SAFARI-CHECKLIST.md](./docs/SAFARI-CHECKLIST.md)) and lane 5
  is an optional scripted run, `node lane5/run.mjs` (headless Chrome and Firefox). Its manual
  checklist ([ADVERSARIAL-CHECKLIST.md](./docs/ADVERSARIAL-CHECKLIST.md)) is no longer a release gate
  (owner decision, 2026-12-16); what only it reached is browser-defined and not tested.

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm docs:check
pnpm package:check
pnpm api:check
```

## License

[MIT](./LICENSE)
