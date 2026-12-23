# herewide

**Build once. Work with people and AI. Grow your business.**

Two things, in one package, both open source (Apache-2.0):

- **`herewide/actions`**: say once what your business does (look up a price, book, order, ask a question) and offer it to your own pages, a REST API, MCP clients and AI shopping platforms (UCP), and as an experiment to browsers with WebMCP switched on, with one set of rules: who may call it, your prices, your limits, and repeats recognised by their request id. No dependencies, no account, nothing sent anywhere unless you connect HereWide.
- **`npx herewide install`**: put HereWide's measurement on your website with one command, see what each change does to visits, forms, errors and sales, and take it out again exactly.

Needs Node.js 22.12 or later.

## Actions in your app (2 minutes)

```bash
npm install herewide
npx herewide actions init                         # finds what your site already does
# start your site as usual, then:
npx herewide actions try http://localhost:3000/api/actions
```

Works in Next.js, SvelteKit, Nuxt, Astro, Express, Fastify, Hono, Koa and `node:http`. **Python, PHP, Ruby, .NET, Java, Go or anything else** that has an OpenAPI description needs no code at all: `npx herewide actions init --from http://localhost:8000/openapi.json`, then `npx herewide actions serve` beside your app ([how](docs/any-language.md)).

`init` finds what your app already does (its routes, or its OpenAPI description) and writes one reviewable file. Reads that anybody may already call are offered straight away; everything your app protects (OpenAPI `security`, sign-in middleware) and every change is offered to nobody until you decide, and `init --dry-run` shows the list first. `try` shows what an AI agent sees on every interface, makes one read the way it would, and says plainly what is not connected yet. See [Actions](docs/actions.md), [installing in an existing app](docs/install-actions.md) and the [examples](#examples).

### Let your coding assistant do it

Paste this into Claude Code, Codex, Cursor or Gemini CLI, in your website's folder:

> Read https://herewide.com/llms.txt and use it to make my website work with AI assistants.

It looks before changing anything, leaves everything your app protects to your decision, checks the result with `actions try`, and says what is not connected rather than claim it works. To keep the instructions in your project: `npx herewide add skill` (`--remove` takes them out).

### Is it the right tool?

- **Use it** when an existing website or API should be usable by AI agents (MCP, WebMCP, UCP, REST) without writing and securing each interface separately, and when you want a repeated request recognised (by its request id), the owner's rules applied first, and confirmed results counted.
- **Tested with** the official MCP client and OpenAI Codex. Not yet with the Claude or ChatGPT apps, nor with any live AI shopping platform.
- **You may not need it** for a single internal MCP tool (the official MCP SDK is enough), or when your platform already sells through the AI shopping channels you care about.
- **Your decisions, never automatic**: which operations agents may use, anything your app protects, purchases and their limits, and whether an agent must prove who it is.

## Measurement on your website

**1. Preview.** In your website's folder (the one with `package.json` or `index.html`):

```bash
npx herewide install --dry-run
```

No account and no sign-in. Nothing is written. On a static site you will see:

```text
HereWide 0.2.3: Static HTML (dry run: nothing is written)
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

**Undo at any time:** `npx herewide remove` puts every file back byte for byte. A file you changed, or one your code uses, stays: it names the lines.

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

`@herewide/sdk-server`, `@herewide/sdk-buyer` and `@herewide/sdk-mcp` are not on npm yet; the commands that need them say so before changing anything.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, check, choose products, undo. |
| [Actions](docs/actions.md) | `herewide/actions`: let AI agents act on your site, under your rules. |
| [Frameworks](docs/frameworks.md) | Next.js, Express, Hono, Koa, node:http, Bun, Deno, Workers: the one line for each. |
| [Command reference](docs/cli-reference.md) | Every command and option, from the real `--help`. |
| [Check our claims](docs/claims.md) | Every claim about Actions, with the test that proves it and the command to run it. |
| [Troubleshooting](docs/troubleshooting.md) | The messages you may see, and what to do. |
| [Security](docs/security.md) | What the command touches, what it sends, how to verify a release. |


## Examples

Each runs on its own (`npm install && npm run check`) and checks its own promises against a running server.

| Example | For | Shows |
|---|---|---|
| [actions-shop](examples/actions-shop) | Retailers | Catalogue, your prices, delivery, UCP checkout and order status; sandbox payments |
| [booking-actions](examples/booking-actions) | Service and booking businesses | One booking for your pages, REST and MCP, and WebMCP as an experiment |
| [actions-saas](examples/actions-saas) | Subscription software | A signed-in customer's assistant; plan changes wait for the customer's yes |
| [actions-marketplace](examples/actions-marketplace) | Marketplaces | Buyers' assistants, sellers' listings, one order under concurrency |
| [actions-existing-api](examples/actions-existing-api) | Any business with an API | An existing OpenAPI API offered over REST, MCP and UCP without rewriting it |

Help with your account: https://herewide.com/developers/support. Security reports: [SECURITY.md](SECURITY.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
