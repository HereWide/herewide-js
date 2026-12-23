# Contributing

Thank you for helping. Issues and small pull requests are welcome.

## Before you start

- **Issues:** say what you ran, what you saw and what you expected. The issue form asks for exactly that.
- **Pull requests:** small fixes (a typo, a clearer message, a failing case with its test) are welcome as they are. For anything larger, open an issue first: this package is developed in a private repository and exported here for each release, so a change is carried over by hand before it ships. You keep the credit in the commit.
- **Security problems:** never in an issue. See [SECURITY.md](SECURITY.md).

## Set up

Needs Node.js 22.12 or later and npm.

```bash
npm ci
npm run build
npm test
```

## Checks before a pull request

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript, strict. |
| `npm test` | The unit tests (Vitest). |
| `npm run build` | Builds `dist/` (esbuild and tsc). |
| `npm run docs:cli -- --check` | `docs/cli-reference.md` still matches `herewide --help`. After changing the help, run `npm run docs:cli`. |
| `npm run pack:check` | Packs twice; the two tarballs must be byte-identical. Leaves `herewide-<version>.tgz`. |
| `npm run smoke` | Runs that tarball as a user would (npx on Linux and macOS; installed into a temporary folder on Windows) in a static, a Next.js and a Vite site, then checks that `remove` puts every file back exactly. |

CI runs all of them on Node 22, 24 and the current release, on Linux, Windows and macOS.

## Reproducible builds

`npm ci && npm run build && npm pack` gives a byte-identical tarball every time, on a fresh clone too, for the same npm major version:

```bash
npm ci
npm run pack:check    # builds and packs twice from scratch, stops unless identical, writes herewide-<version>.tgz.sha256
```

Nothing in the build reads the clock: esbuild and tsc are deterministic, npm pack gives every entry the same fixed time and mode and gzips without a timestamp, and `.gitattributes` keeps line endings LF on every system. `SOURCE_DATE_EPOCH` is set anyway (to the last commit's time) for any tool that reads it. CI compares the checksum across Linux, Windows and macOS.

## How the code is laid out

| Path | What it is |
|---|---|
| `src/main.ts` | The `herewide` command: options and dispatch. |
| `src/site-install.ts`, `src/install.ts`, `src/manifest.ts` | `install` and `remove`, and the record that makes removal exact. |
| `src/architecture.ts`, `src/detect.ts` | Recognising the kind of site. |
| `src/actions/` | The `herewide/actions` library. |
| `vendor/` | The few helpers the command uses from HereWide's other packages, copied in so this repository builds on its own. |
| `templates/`, `skills/` | Files the command writes into a project. |
| `tests/unit/` | Unit tests. |
| `examples/booking-actions/` | A working example of `herewide/actions`. |

## Licence

By contributing you agree that your contribution is licensed under the Apache License 2.0, like the rest of this repository (see [LICENSE](LICENSE)).
