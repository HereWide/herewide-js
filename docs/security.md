# Security

What the command touches on your machine, what it sends, and how to check that the package you run is the one built from this repository. To report a problem, see [SECURITY.md](../SECURITY.md).

## What it changes in your project

`install` has six products (`measurement`, `forms`, `errors`, `commerce`, `mcp`, `assistants`), and `actions init` is an install of its own. They change different amounts. Run any of them with `--dry-run` first: it writes nothing to your project and prints what it would write.

| Install | What it adds or edits | Your application code | Removed by |
|---|---|---|---|
| Measurement (`install`; also `forms`, `errors`) | One `<script>` line in the `<head>` of one file, or one new file (Next.js Pages Router, Nuxt, WordPress). Each line is marked `herewide:start` / `herewide:end`. With `errors`, a Next.js app also gets `lib/herewide.ts`, `instrumentation.ts` and setting lines for the server key. | Its marked lines only. | `herewide remove` |
| Actions (`actions init`) | New files `herewide.actions.json` and `herewide-actions.ts` (or `.mjs`), a new route file or one line in your server file that serves them (marked `// herewide:actions`). | One line, or a new route file. Your handlers are not touched. | `herewide actions remove` |
| Customers' assistants (`install --products assistants`) | The actions files above and a file that says who your customers are. It edits your server files: your proxy or middleware, route handlers (wrapped in `website.protect()`), pages that ask your sign-in (Supabase), or your Express app. It puts `HEREWIDE_GRANT_KEY` into `.env` or `.env.local`, and, where your project has Supabase migrations, adds one migration for the table `herewide_actions`. | Yes, as listed, each line marked. | `herewide remove --products assistants` |
| MCP measurement (`install --products mcp`; also `add mcp`) | Node.js MCP server: one import and one `instrument()` call where your server is created, settings in `.env.example`, and the package `@herewide/sdk-mcp` (not on npm yet: then your server is not changed, unless you pass `--package`). Python: the one file `actfor_mcp.py` and settings in `.env.example`. Where your pages register WebMCP tools, one script line. | Node.js: the marked lines. Python: none, you add the lines yourself. | `herewide remove --products mcp`, or `herewide add mcp --remove` |
| Commerce, sandbox only (`install --products commerce`; also `add commerce`) | `actfor.commerce.json`, settings in `.env.example` and, after you approve, the shop's secret in `.env`. For your own website also an endpoint and a store file that you fill in. | Next.js: a new route. Express or Node: you mount the endpoint yourself. | `herewide remove --products commerce` |

- Every file change is recorded in `.herewide/install.json` with the exact earlier contents. Removal puts those bytes back and deletes what was added. A file you changed since keeps your changes; only HereWide's lines come out. A file your own code now uses stays, and you are told.
- Keys are never written into `.herewide/install.json`. Removing the assistants takes `HEREWIDE_GRANT_KEY` out of `.env` (unless your code reads it; the file itself goes only where HereWide made it and nothing in the project names it) and deletes `.herewide/data`. A database table stays for you to drop, and settings on your production server stay for you to delete.
- It never overwrites a file it did not write and never edits your Content-Security-Policy unless you pass `--allow-csp`.
- If a run is interrupted, the next run puts back what was half-written before it does anything else.

## What leaves your machine when you run a command

| Command | Network |
|---|---|
| `install --list`, `remove --offline`, `actions remove`, `actions schema`, `actions key`, `supabase` (it prints SQL), `init`, `setup`, `add skill`, `--help`, `--version` | None. |
| `install --dry-run` | None. |
| `add mcp` | Asks registry.npmjs.org whether `@herewide/sdk-mcp` is there (the package name is all that is sent), also in a Python project; not with `--dry-run`, `--package` or `--remove`. `install --products mcp` asks the same in a Node.js MCP project. In a Node.js project your package manager then installs or removes the package, as it does for `install --products mcp`. |
| `add buyer` | Asks registry.npmjs.org for `@herewide/sdk-buyer`. It is not there yet, so the command stops. |
| `install` without `--project-key` | Asks HereWide for a sign-in request (a label, and your site's address if you gave one), opens your browser and waits for you to approve (the device authorisation pattern, RFC 8628). It receives the website's **public** project key. |
| `install --project-key …` | None to write the files (but see `mcp` above, and `commerce` below). The check at the end (`doctor`) reads your site and HereWide; skip it with `--no-verify`. |
| `install --products assistants` (`remove` of it too) | None. It needs no account. |
| `remove` | None for measurement, forms and errors. A connected sandbox shop is disconnected with one approval (`--keep-shop` leaves it). |
| `status` | Reads your site and your running actions, where it knows their addresses, and asks HereWide what `doctor` asks. It changes nothing. |
| `actions init` | None, unless `--from` is an address: then it reads that description. |
| `actions check` | Asks your own running app, at `--url` or the address in the proposal. |
| `actions try <address>`, `actions serve` | `try` talks to your app at that address and reads one page of it; with a project key it also runs the `doctor` checks against HereWide. `serve` calls your app. |
| `actions connect` | Signs in as `install` does, then checks your server key with two requests to HereWide: the rules list, and a deliberately incomplete result that is refused. Writes the key into `.env` or `.env.local`. |
| `add --check` | Asks your own site, at `--site-url`. |
| `doctor` | Requests to your site and to HereWide that change nothing. `doctor --commerce` also calls your shop's endpoint and makes a sandbox purchase; no money moves. |
| `mcp` | With `HEREWIDE_API_KEY` set: reads your project from HereWide and can add a note to an improvement, when your assistant asks. |
| `verify` | Requests to the sign-in address you give. |
| `crawlers import` | Only the lines of crawlers and bots from your log. People's lines are counted and dropped on your machine; `--no-ip` keeps client addresses from leaving it. |
| `add commerce`, `login --commerce`, `add buyer` | Sandbox only. The owner approves one code in the browser; the secret goes into `.env` (never `.env.example`) and is never printed. |

There is no background telemetry. The address used for HereWide is `https://herewide.com` unless you set `--origin` or `HEREWIDE_ORIGIN`.

## What leaves your servers while they run

Your server sends HereWide something only through what you put in it:

- `herewide/actions`, when you connect it (not with `createActions({ standalone: true })`, and not by the assistants install alone);
- your own calls of `reportOutcome()`;
- the server error reporting that `install --products errors` adds to a Next.js app;
- the MCP measurement that `install --products mcp` or `add mcp` puts in your MCP server, when its keys are set;
- the files that `herewide add order-status` and the like write. They need `@herewide/sdk-server`, which is not on npm yet.

The sandbox shop of `install --products commerce` works the other way round: HereWide calls an endpoint on your site, and what your store file answers (products, prices, stock, order numbers) goes to HereWide.

Every request in this table carries your server key in the `Authorization` header.

| Sent to | When | Fields |
|---|---|---|
| `/v1/agent-actions/decide` | Before an agent's call is carried out. Not for a person on your own website. | `project_key`, `action` (the rule's name), `risk`, `protocol`, `agent` (its name), `agent_verified`, `terms_hash`, `request_hash`, `idempotency_key`, `attempt`, `person_known` (yes or no, never who), `customer_allowed`, `amount_minor`, `currency`, `quantity`, `summary` (your `terms.summary`; for a form on a page of yours that has none, one line the package makes from what was chosen in the form, never text somebody typed; for an agent's own account its name and host; not for reads), `summary_kept` (yes where the summary is your own: HereWide then keeps it with the request for 90 days, from 0.3.0-preview.1 of this package on; any other is kept only with a request that waited for the owner's answer, for about 90 days after it), `gateway_decision_id` |
| `/v1/agent-actions/report` | After it | `decision_id`, `outcome`, `reference` (your order or booking number) |
| `/v1/agent-actions/access` | A customer allows or withdraws an assistant; somebody signs in with a provider, or that sign-in is refused; an AI agent's own account is opened or closed; an assistant sent the same request again and was answered with what the first try came to (`repeated`) | `project_key`, `kind`, `name` of the assistant or the provider, or the agent's host. Never which customer, and nothing of what was asked. |
| `/v1/agent-actions/rules` | Only when you call `actions.check()` | `project_key` |
| `/v1/analytics/conversions` | Only if your `run` returns `sale` | `project_key`, `reference`, `kind`, `amount_minor`, `currency`, `customer_ref`, `visitor_id`, `lines` (`item`, `quantity`, prices, `available`, `slot`), tax, delivery, discount, fees and charged amounts |
| `/v1/analytics/outcomes` | Only for a definition with `outcome` | `project_key`, `type`, `state`, `idempotency_key` (a hash), `reference`, `amount_minor`, `currency`, `payment_due`, `attribution` (decision id, `via`, agent name, whether verified, and where your code gives them: `visitor_id`, `utm_source`, `utm_medium`, `utm_campaign`, referring host, release) |
| `/v1/analytics/outcomes` from `reportOutcome()` | When your code calls it | `project_key`, `type`, `state`, `idempotency_key` (your id, as you give it), `reference`, `amount_minor`, `currency`, `payment_due`, `occurred_at`, `correction`, `attribution` (`visitor_id`, `agent_action_id`, `via`, `utm_*`, `referrer_host`, `release`) |
| `/v1/errors` (server errors, Next.js with `errors`) | When your server throws and `HEREWIDE_API_KEY` is set | `project_key`, error `type`, `message`, `stack`, `environment`, `release`, `path`, `customer_ref` if your code gives one |
| `/v1/activity` (MCP measurement) | When a client uses your MCP server; sent in batches | `project_key`, `product`, and for each event: `id`, `kind` (session, tool list, tool call, and in Node.js also resource and prompt requests), `protocol`, `source_id`, `source_version`, `occurred_at`, `name` (of the tool or prompt; of a resource only its scheme, unless you name it), `status`, `error_category`, `duration_ms`, `session_ref`, `client_name`, `client_version`, `intent`, `actor_class`, `actor_confidence`, `actor_provider`, `attrs` (`protocol_version`). Only where your code gives them: more `attrs` you list, `customer_ref`, `correlation_ref`, `amount_minor`, `currency`, `amount_verified`, `check_result`, `check_reason`, `parent_ref`, `outcome`, `outcome_reason`. Never a tool's arguments or result, or an error's message. |
| `/v1/interaction-actions`, `/v1/interactions/…`, `/v1/records` | Only from the files of `herewide add order-status` and the like | The actions you offer, the progress of a request, and the records your own `recordsToReport` returns (your reference for the customer, title, state, dates, amount, items) |

The error message and stack are whatever your code put in them.

**When HereWide does not take it.** A report, a sale or an outcome that HereWide has not taken within a second of your code finishing is kept in your own `store`, exactly as it would have been sent (the rows above), and sent again later, for three days at most; the lists it is kept in are removed after thirty days without a change. Nothing else is added to it. So while it waits, your store holds what those rows name: your reference, the amount, the name the assistant gave itself and, for a sale, the `customer_ref`, `visitor_id` and lines your code gave. Never the input of the call, the request id or your API key. See [actions.md](actions.md#when-herewide-is-slow-or-away-after-your-code-has-run).

**What is and is not in there.** The input of a call and the signed-in person's own id are not sent: the two `_hash` fields are one-way hashes computed from them. The fields your own code fills can name a person or a thing: `reference`, `summary`, `customer_ref`, `visitor_id`, `lines.item` and `idempotencyKey` of `reportOutcome()`. Put your own record numbers there, never a name or an email address.

**Without an account**, a running server sends HereWide nothing. It may fetch other things, only where you switch the feature on: the public keys of agent operators you list in `trust`; the metadata and keys an assistant publishes about itself when it registers; a sign-in provider (`signInWith`); UCP platform profiles and order webhooks; your own database. The assistants also read your own site's pages.

### The website script (`herewide.js`)

It runs only where you installed it. It sends to HereWide; like any web request, HereWide's server also sees the visitor's IP address and browser. It reads which products are on from `/v1/collect/config` and sends what follows, only for the products that are on and as your consent settings allow.

| Endpoint | What |
|---|---|
| `/v1/collect` | Page views (address with query values removed except `utm_*`; referrer without its query; HTTP status), your named events and their properties, clicks on downloads and outbound links, form names, field names, types, timing and errors (never what is typed), failed requests of your own site, page speed, release, environment, connection type, a few signals that tell robots from people, and after consent a random visitor and session id |
| `/v1/collect/consent` | A random consent id, what was chosen and the policy version |
| `/v1/collect/errors` | Error type, message and stack (cut to a length), page path, release, environment, and after consent the visitor id, so an error can be linked to a person |
| `/v1/collect/heat` | Click positions and scroll depth, the path of the element and its label (email addresses and long numbers replaced) |
| `/v1/collect/replay` | Only if recording is on and the visitor gave analytics consent: the page's structure and text with inputs, email addresses and long numbers replaced by `*` |
| `/v1/collect/surveys` | The answers a visitor gives, and the page path |
| `/v1/collect/flags` | Which visitor asks for feature flags |
| `/v1/collect/activity` | With the separate WebMCP script: tool names, outcomes and durations |

Anything you pass to `herewide.track()` is sent as you give it.

## Stop everything now

| To stop | Do this | It does not stop |
|---|---|---|
| Every customer's assistant | From your own server code: `await actions.grants.disable()` (`enable()` undoes it). It is kept in your store, so with several servers the store must be shared. | Actions that need no permission (public or verified agents), and people on your website. |
| One agent or one action, when connected | In HereWide, **AI agent rules**: set the action to No, or pause or block the agent. | A person on your own website, and your code calling the function itself. |
| Everything HereWide is asked about, when connected | Revoke the server key in HereWide. Every call by an agent is then refused, public reads too. | The same as above. A standalone server is not affected. |
| Everything | `npx herewide actions remove` (or `remove` for all), then deploy. | Nothing of HereWide stays in the running app once deployed. |

If HereWide cannot be reached, changes and anything not public are refused; public reads go on.

## Leaving

1. `npx herewide remove`, then deploy. It takes HereWide's lines, files and settings out of the project. Where your own code still needs what it would take out, nothing of the actions or assistants is changed: each line is listed as `file:line` and it ends `Not finished` (exit code 1). Code you wrote by hand is listed, not removed: take it out before you uninstall the package. Settings in `.env` that HereWide did not write are named. Delete `HEREWIDE_*` from your production server too.
2. Before you revoke a server key or close the business, take `standalone: true` back into your actions or remove them: a connected server whose key stops working refuses changes.
3. Export what you want to keep as CSV from the reports in HereWide.
4. Delete data in the project's **Settings, Data** page. Deletion cannot be undone; database backups expire on their schedule.
5. An owner can close the business from its profile: collection and keys stop at once, the team can read and export for 30 days, then its projects are deleted.

## Keys

| Key | Where it belongs |
|---|---|
| Project key `pk_…` | Public by design: it is in your site's HTML. |
| Server API key | Only in your server's environment (`HEREWIDE_API_KEY`). Never in a browser, a chat, a commit or a command line others can see. The command never asks you to paste one. |

## herewide/actions

- An action is offered to nobody until its definition says to whom (`access`).
- With HereWide: if HereWide cannot be reached, nothing that changes something runs and nothing that is not public is read.
- What HereWide receives is listed field by field [above](#what-leaves-your-servers-while-they-run).
- Stores keep a hash of each request, never its input. They do keep what your code answered (your reference and result), so that a retry gets the same answer.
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
