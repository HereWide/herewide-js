# herewide

Put HereWide on your website with one command, and see what each change you make does to visits, forms, errors and sales.

Needs Node.js 22.12 or later. Nothing else to install.

## Quick start (60 seconds)

**1. Preview.** In your website's folder (the one with `package.json` or `index.html`):

```bash
npx herewide install --dry-run
```

No account and no sign-in. Nothing is written. On a static site you will see:

```text
HereWide 0.2.0: Static HTML (dry run: nothing is written)
  No sign-in and nothing is created in HereWide. The key shown is a placeholder (pk_XXXX…); a real run asks you to approve in the browser and writes the real one.

  would update index.html (Static HTML)
      + <!-- herewide:start -->
      + <script defer src="https://herewide.com/herewide.js" data-project="pk_XXXXXXXXXXXXXXXXXXXXXXXX"></script>
      + <!-- herewide:end -->

Dry run: nothing was changed. Run again without --dry-run to make these changes.
```

**2. Install.**

```bash
npx herewide install
```

Your browser opens. Sign in to HereWide, choose the website and approve. Then the terminal shows:

```text
  updated index.html (Static HTML)
  Recorded in .herewide/install.json. Undo any time: npx herewide remove

Done. HereWide is in your code; it is live once you deploy.
```

**3. Deploy your site and open any page.** Your first visit appears on the website's page in HereWide. To check from the terminal:

```bash
npx herewide doctor --site-url https://your-site.example
```

**Undo at any time:** `npx herewide remove` puts every file back byte for byte.

## What it changes

- One `<script>` line in your site's `<head>`, or one new file for Next.js Pages Router, Nuxt and WordPress. Nothing else in your code.
- Every change is recorded in `.herewide/install.json`, with the exact earlier contents of each file. A second `install` changes nothing.
- It never changes your Content-Security-Policy without `--allow-csp`, never prints a secret and sends no background telemetry. The project key it writes is public by design.

Works with Next.js (App and Pages Router), Vite, Astro, React Router, Remix, Nuxt, SvelteKit, static HTML, PHP and other server templates, and WordPress and Shopify themes. In any other folder it says so, changes nothing and prints the one line to add by hand.

## More commands

Run each as `npx herewide …` in your website's folder (shortened to `herewide` below):

```bash
herewide install --list                                         # what this site is and what is installed; writes nothing
herewide install --products forms                               # add a product: measurement, forms, errors, commerce, mcp
herewide remove --products errors                               # remove just one
herewide add skill --assistant claude                           # teach your AI coding assistant to install HereWide
herewide add commerce                                           # let AI assistants buy from your shop (sandbox only)
herewide doctor --commerce                                      # checks and one sandbox purchase
herewide --help                                                 # everything
```

For developers, `herewide/actions` offers what your business can do to your website, a REST API and MCP clients, and as an experiment to browsers with WebMCP switched on, under your rules. An API you already have can be brought in from its OpenAPI description with `fromOpenAPI` (only the operations you name, offered only to whom you say), and where two actions form a checkout, `actions.ucp()` adds a UCP business profile and UCP checkout under the same rules. See [Actions](docs/actions.md).

`@herewide/sdk-server`, `@herewide/sdk-buyer` and `@herewide/sdk-mcp` are not on npm yet; the commands that need them say so before changing anything.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, check, choose products, undo. |
| [Actions](docs/actions.md) | `herewide/actions`: let AI agents act on your site, under your rules. |
| [Command reference](docs/cli-reference.md) | Every command and option, from the real `--help`. |
| [Check our claims](docs/claims.md) | Every claim about Actions, with the test that proves it and the command to run it. |
| [Troubleshooting](docs/troubleshooting.md) | The messages you may see, and what to do. |
| [Security](docs/security.md) | What the command touches, what it sends, how to verify a release. |
| [Example](examples/booking-actions) | One booking action offered to a website, REST, MCP and WebMCP. |

Help with your account: https://herewide.com/developers/support. Security reports: [SECURITY.md](SECURITY.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
