# Contributing

Thanks for your interest in Tabula. Bug reports, questions and pull requests are welcome.

## Reporting a bug

Open an issue with the browser and version, the Tabula version, what you expected and
what happened. A minimal page that reproduces it helps most. For a security problem,
follow [SECURITY.md](./SECURITY.md) instead.

## Development

The repository is a pnpm workspace; use the pnpm version pinned in `packageManager`.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm lint
pnpm typecheck
pnpm test               # unit tests on the in-memory browser simulation
pnpm test:conformance   # conformance suite in Chromium, Firefox and WebKit
pnpm test:e2e           # browser suite in Chromium, Firefox and WebKit
```

Run `pnpm exec playwright install` once before the browser suites.

The package also has size, API and documentation checks that CI runs:

```bash
pnpm package:check   # bundle size budget and package contents
pnpm api:check       # public API matches the recorded baseline
pnpm docs:check      # documentation samples compile against the packed package
```

## Pull requests

- Keep a pull request to one change, with tests for any behaviour change.
- The behaviour Tabula promises is written down in [docs/CONTRACT-v2.md](./docs/CONTRACT-v2.md).
  A change that alters a guarantee updates the contract in the same pull request.
- Add a changeset (`pnpm changeset`) when the change affects the published package.
- CI must pass before a pull request is merged.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](./LICENSE).
