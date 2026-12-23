# Security

What the command touches on your machine, what it sends, and how to check that the package you run is the one built from this repository. To report a problem, see [SECURITY.md](../SECURITY.md).

## What it changes in your project

- **`install`** edits one file (a `<script>` line in the `<head>`) or adds one (Next.js Pages Router, Nuxt, WordPress). Each line it writes is marked `herewide:start` / `herewide:end`.
- Every change is recorded in `.herewide/install.json` with the exact earlier contents of each file. **`remove`** puts those bytes back and deletes what it added. A file you have changed since keeps your changes; only HereWide's lines come out.
- It never overwrites a file it did not write, never edits your application code beyond its marked line, and never edits your Content-Security-Policy unless you pass `--allow-csp`.
- If a run is interrupted, the next run puts back what was half-written before it does anything else.
- `--dry-run` writes nothing. Try every command with it first.

## What it sends, and when

| Command | Network |
|---|---|
| `install --dry-run`, `install --list`, `remove --offline`, `--help`, `--version` | None. |
| `install` without `--project-key` | Asks HereWide for a sign-in request, opens your browser, and waits for you to approve (the device authorisation pattern, RFC 8628). It receives the website's **public** project key. No secret reaches the command or the screen. |
| `install --project-key …` | None to write the files. The check at the end (`doctor`) reads your site and HereWide; skip it with `--no-verify`. |
| `doctor` | Read-only requests to your site and to HereWide. |
| `crawlers import` | Only the lines of crawlers and bots from your log. People's lines are counted and dropped on your machine; `--no-ip` keeps client addresses from leaving it. |
| `add commerce`, `login --commerce`, `add buyer` | Sandbox only. The owner approves one code in the browser; the secret goes into `.env` (never `.env.example`) and is never printed. |

There is no background telemetry. The address used is `https://herewide.com` unless you set `--origin` or `HEREWIDE_ORIGIN`.

## Keys

| Key | Where it belongs |
|---|---|
| Project key `pk_…` | Public by design: it is in your site's HTML. |
| Server API key | Only in your server's environment (`HEREWIDE_API_KEY`). Never in a browser, a chat, a commit or a command line others can see. The command never asks you to paste one. |

## herewide/actions

- An action is offered to nobody until its definition says to whom (`access`).
- With HereWide: if HereWide cannot be reached, nothing that changes something runs and nothing that is not public is read.
- HereWide receives the action's rule, the agent's name and whether you proved it, a hash of the terms, the amount, the outcome with your reference and your optional `summary`. Never the input or the person.
- Stores keep a hash of each request, never its input.
- Agent signatures (RFC 9421) are checked only against keys fetched from operators you list in `trust`.

Details: [actions.md](actions.md).

## Supply chain

- **No runtime dependencies.** `npm ls --omit=dev` in an installed project shows `herewide` alone.
- **New versions wait under `next`.** A release is published with the npm tag `next` and becomes `latest` only after it has been checked against the live service.
- **Provenance.** Releases are built and published by GitHub Actions ([release.yml](../.github/workflows/release.yml)) with npm trusted publishing: no npm token exists, and each version carries a signed statement of the commit and workflow that built it. Check it in your project:

  ```bash
  npm audit signatures
  ```

  The package page on npmjs.com shows the same link. (Versions published before this repository existed, up to 0.2.0, have registry signatures but no provenance.)
- **Every workflow action is pinned** to a full commit SHA; Dependabot proposes updates.
- **Publishing needs a person.** The release job waits in the protected `npm` environment until a maintainer approves it.

## Rebuild a release and compare

The build is reproducible: the same source and the same npm major version give a byte-identical tarball. This works for every version released from this repository; the first is the one after 0.2.0 (0.2.1 below stands for it). Version 0.2.0 and earlier were built before this repository existed: their source is here, but their tarballs were packed elsewhere and differ in layout.

```bash
git clone https://github.com/HereWide/herewide-js.git
cd herewide-js
git checkout v0.2.1          # the tag of the version you want to check
npm ci
npm run pack:check           # packs twice, stops unless identical, prints the SHA-256
npm pack herewide@0.2.1 --pack-destination ..   # the published tarball, for comparison
```

Compare the SHA-256 printed by `pack:check` with that of the published file (`sha256sum ../herewide-0.2.1.tgz`, or `Get-FileHash` in PowerShell). Use the npm major version the release used (the release workflow uses Node 24 and its npm), because npm decides the archive's layout.
