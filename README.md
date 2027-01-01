# herewide

**Build once. Work with people and AI. Grow your business.**

Let AI assistants book, order and look things up on the website or API you already have, under your rules, and see what each change to the site does to the business. Open source (Apache-2.0).

- **Use it when** your customers' assistants, or AI agents, should be able to use what your site already does.
- **Not when** one internal MCP tool is all you need (the official MCP SDK is enough). Customers' assistants cannot be connected to a sign-in only the browser knows; with Clerk, Auth0, WorkOS, Kinde or server-side Firebase the installer cannot do it by itself and [you add a few lines](docs/frameworks.md#your-customers-sign-in) (not tried with a real project of theirs). An assistant that registered itself cannot buy: that needs one with a key of its own.

| You want | Start with (writes nothing) | Version |
|---|---|---|
| Your customers' own assistants on their accounts | `npx herewide@next install --products assistants --dry-run` | 0.3.0-preview.1 or later |
| Any agent to look up or book, with no account | `npx herewide@next actions init --dry-run` | 0.2.2 or later |
| To see what each change does | `npx herewide install --list` | 0.2.0 or later |

> **Developer preview, 0.3.0-preview.1.** Get it by name: `npm install herewide@next`. `npm install herewide` gives the normal version, 0.2.0 today: it has neither of the first two commands above. Not yet for a website that takes real orders.

A coding assistant should read [its instructions](skills/herewide/AGENTS.md) first.

## Three things in one package

- **`npx herewide@next install --products assistants`**: let your customers' own AI assistants use the website you have, on the account each customer has with you, within what that customer allows and what you allow. It finds your sign-in and your customers' pages, writes what is needed, and offers nothing until you say so.
- **`herewide/actions`**: say once what your business does (look up a price, book, order, ask a question) and offer it to your own pages, a REST API, MCP clients and AI shopping platforms (UCP), and as an experiment to browsers with WebMCP switched on, with one set of rules: who may call it, your prices, your limits, and repeated requests recognised. No dependencies, no account, nothing sent anywhere unless you connect HereWide.
- **`npx herewide install`**: put HereWide's measurement on your website with one command, see what each change does to visits, forms, errors and sales, and take it out again exactly.

Needs Node.js 22.12 or later.

### What is settled, what is a preview, what is an experiment

| Part | State today | What that means for you |
|---|---|---|
| Measurement on your website, releases, results your server confirms (`npx herewide install`) | **Normal version** (`npm install herewide`) | Words and settings stay as they are |
| Actions for AI agents over REST and MCP (`herewide/actions`, `actions init`, `actions try`) | **Normal version** | Tested with the official MCP client and OpenAI's Codex |
| Your customers' own assistants: their sign-in through your website, the permission page, your rules and approvals | **Developer preview** (`herewide@next`) | Works, tested by us and with OpenAI's Codex. Not yet tried with the Claude or ChatGPT apps. Words and settings may still change. Not yet for a website that takes real orders |
| Sign in with ChatGPT, Claude or another provider; an agent with an account of its own | **Developer preview** | Tested with simulated providers and agents only. Off until you switch it on |
| An assistant with a browser of its own (Personal Agent Protocol 1.0) | **Developer preview** | Simulated only: no real assistant has used it here |
| Checkout for AI shopping platforms (UCP) from your actions, HereWide's hosted shop | **Experiment, sandbox only** | No real payment is possible. Not tested with a live AI shopping platform. [Its known limits](docs/actions.md) are listed |
| Actions in the browser (WebMCP) | **Experiment** | Only in a browser with WebMCP switched on |


## Your customers' AI assistants on your website

```bash
npm install herewide@next
npx herewide install --products assistants              # says what it found and every file it changes, and asks which of your pages assistants may use
# start your website as usual, then:
npx herewide actions try http://localhost:3000/api/actions   # one customer's assistant from end to end: you sign in as a test customer and press Allow
```

`--dry-run` on the first command shows everything and writes nothing. The last command says how far it is, in four words that are never mixed up: installed, configured, answering, and seen working. It says "seen working" only after a customer (you, signed in to your own website) allowed a test assistant and your own page came back to it. It asks for one page that only looks, changes nothing, and gives the permission back.

Commit your project before you install: every change is listed, and `npx herewide remove` takes them out again, but your own record is the one you can always go back to. `npx herewide actions check` reads your files only and says what it could not check; an install is shown to work when `actions try` has seen one assistant working.

A customer tells their assistant "book the pottery class on Saturday". Your website asks that customer, once, what the assistant may do. It books on your own page, as that customer, and comes back later without asking again until that permission ends. The customer sees what it did and can stop it: from then on nothing new is begun for them. People without an assistant notice nothing. No HereWide account is needed; with one, your own rules hold as well and you see what assistants did.

Next.js (App Router) and Express, with express-session, Passport, Supabase Auth or a sign-in of your own. On another server, such as Koa, Fastify or Hono, the command writes nothing and you [add the lines by hand](docs/frameworks.md#koa-fastify-and-hono-by-hand). [What it does, and what it does not](docs/customers-assistants.md).

### If the answer is lost

Over MCP, for a customer who allowed the assistant, a request is known by what is asked (who, what, with which details), whatever request id it comes under. So the same booking asked again after a lost answer, or in a new conversation, is not made again: the assistant is told the number of the one that was made. It is not told that the booking still stands. A second one on purpose needs the customer's word.

The limits:

- Over REST, UCP and ACP a new request id is a new order. The same thing sent once over MCP and once over REST is two requests.
- Another assistant of the same customer, the customer's own booking on your website, and a request in other words are each a request of their own.
- A request is remembered for one day unless `rememberDays` says otherwise.
- If your store loses its record, the same thing can be carried out again. Give your own system the `idempotencyKey` your code receives, with a unique key on it.

[Every limit](docs/actions.md#idempotency-each-request-carried-out-once) and [the tests](docs/claims.md). Over MCP and customers' pages only; locally tested.

Status: locally tested, with OpenAI's Codex on test websites. Not yet with the Claude or ChatGPT apps.

## Actions in your app (2 minutes)

```bash
npx herewide@next actions init --dry-run          # what it found and would write; changes nothing
npm install herewide@next                         # 0.2.0 has no `actions` command
npx herewide actions init                         # finds what your site already does
# start your site as usual, then:
npx herewide actions try http://localhost:3000/api/actions
```

Works in Next.js, SvelteKit, Nuxt, Astro, Express, Fastify, Hono, Koa and `node:http`. **Python, PHP, Ruby, .NET, Java, Go or anything else** that has an OpenAPI description needs no code at all: `npx herewide@next actions init --from http://localhost:8000/openapi.json`, then `npx herewide@next actions serve` beside your app ([how](docs/any-language.md)).

`init` finds what your app already does (its routes, or its OpenAPI description) and writes one reviewable file. Reads that anybody may already call, and whose code plainly answers JSON, are offered straight away; everything your app protects (OpenAPI `security`, sign-in middleware) and every change is offered to nobody until you decide, and `init --dry-run` shows the list first. NestJS, React Router and Remix routes are not read yet ([what works there](docs/frameworks.md#nestjs-react-router-and-remix)). `try` shows what an AI agent sees on every interface, makes one read the way it would, and says plainly what is not connected yet. See [Actions](docs/actions.md), [installing in an existing app](docs/install-actions.md) and the [examples](#examples).

### Let your coding assistant do it

Paste this into Claude Code, Codex, Cursor or Gemini CLI, in your website's folder:

> Read https://herewide.com/llms.txt and use it to make my website work with AI assistants.

It looks before changing anything, leaves everything your app protects to your decision, checks the result with `actions try`, and says what is not connected rather than claim it works. To keep the instructions in your project: `npx herewide add skill` (`--remove` takes them out).

### Is it the right tool?

- **Use it** when an existing website or API should be usable by AI agents (MCP, WebMCP, UCP, REST) without writing and securing each interface separately, and when you want a repeated request recognised, the owner's rules applied first, and confirmed results counted.
- **Tested with** the official MCP client and OpenAI Codex. Not yet with the Claude or ChatGPT apps, nor with any live AI shopping platform.
- **Instead of writing it yourself**: letting a customer's assistant in safely takes an OAuth server with registration, PKCE and rotating keys, a consent page, limits counted once under many requests at the same moment, withdrawal that works on the next request, an MCP server that announces all this, and protection against the same booking twice. HereWide adds those to the sign-in and pages you have, tested against the protocols' own checkers, and takes them out again exactly.
- **You may not need it** for a single internal MCP tool (the official MCP SDK is enough), or when your platform already sells through the AI shopping channels you care about.
- **Your decisions, never automatic**: which operations agents may use, anything your app protects, purchases and their limits, and whether an agent must prove who it is.

### I already have a sign-in service

Keep it: HereWide uses your sign-in and does not replace it. For some sign-ins a small function or route is left for you to add, and the dry run names it.

| Question | A sign-in service alone | With HereWide |
|---|---|---|
| Who is asking, and did they agree? | It can do this | Your sign-in says who; a consent page asks what the assistant may do |
| Which pages or actions become tools? | Yours to build | Found in your site; you choose which are offered |
| Are a customer's limits counted once? | Yours to build | Counted before anything is carried out |
| The answer is lost: is it booked twice? | Yours to build | Over MCP, not made again, [with limits](#if-the-answer-is-lost) |
| What was confirmed? | Yours to build | Counted once your server confirms it |

## Measurement on your website

**1. Preview.** In your website's folder (the one with `package.json` or `index.html`):

```bash
npx herewide install --dry-run
```

No account and no sign-in. Nothing is written. On a static site you will see:

```text
HereWide 0.3.0-preview.1: Static HTML (dry run: nothing is written)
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

**Where does it stand?** `npx herewide status` (0.3.0-preview.1 or later) says at any time what is installed, configured, reachable and seen working, and the one thing to do next. It changes nothing.

**Undo at any time:** `npx herewide remove` puts every file back byte for byte. A file you changed, or one your code uses, stays: it names the lines.

## What it changes

Each of the three installs changes a different amount. `--dry-run` shows it first and writes nothing.

| Install | What it adds or edits | Undo |
|---|---|---|
| Measurement (`install`) | One `<script>` line in your site's `<head>`, or one new file (Next.js Pages Router, Nuxt, WordPress). With `errors`, a Next.js app also gets `lib/herewide.ts`, `instrumentation.ts` and setting lines. | `herewide remove` |
| Actions (`actions init`) | New files (`herewide.actions.json`, an actions file) and a new route file or one line in your server file. Your handlers are not touched. | `herewide actions remove` |
| Customers' assistants (`install --products assistants`) | The actions files and one that says who your customers are. **It edits your server code**: proxy or middleware, route handlers (wrapped in `website.protect()`), Supabase pages or your Express app. It puts `HEREWIDE_GRANT_KEY` in `.env` or `.env.local` and, where you have Supabase migrations, adds one for a table. | `herewide remove --products assistants` |

- File changes are recorded in `.herewide/install.json` with the earlier contents. A second run changes nothing. A database table, and settings on your production server, stay for you to delete.
- It never changes your Content-Security-Policy without `--allow-csp`, never prints a secret and sends no background telemetry. The project key measurement writes is public by design.
- [Security](docs/security.md) lists every file and every request.

Works with Next.js (App and Pages Router), Vite, Astro, React Router, Remix, Nuxt, SvelteKit, static HTML, PHP and other server templates, and WordPress and Shopify themes. In any other folder it says so, changes nothing and prints the one line to add by hand.

## More commands

Run each as `npx herewide …` in your website's folder (shortened to `herewide` below):

```bash
herewide status                                                 # where it stands and what is next; --json for a script (0.3.0-preview.1)
herewide install --list                                         # what this site is and what is installed; writes nothing
herewide install --products forms                               # add a product: measurement, forms, errors, commerce, mcp
herewide remove --products errors                               # remove just one
herewide install --products assistants                          # your customers' own AI assistants, within what each customer allows
herewide add skill --assistant claude                           # teach your AI coding assistant to install HereWide
herewide add commerce                                           # let AI assistants buy from your shop (sandbox only)
herewide doctor --commerce                                      # checks and one sandbox purchase
herewide --help                                                 # everything
```

`@herewide/sdk-server`, `@herewide/sdk-buyer` and `@herewide/sdk-mcp` are not on npm yet; the commands that need them say so before changing anything.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Install, check, choose products, [upgrade](docs/getting-started.md#upgrading), undo. |
| [Actions](docs/actions.md) | `herewide/actions`: let AI agents act on your site, under your rules. |
| [Customers' AI assistants](docs/customers-assistants.md) | Your customers' own assistants on the account they have with you, accounts for agents, and sign-in with ChatGPT or Claude. |
| [Frameworks](docs/frameworks.md) | Next.js, SvelteKit, Express, Hono, Koa, Fastify, node:http, Bun and Deno: the line for each. Workers: not yet. |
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
