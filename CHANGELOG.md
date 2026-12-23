# Changelog

## 0.2.2

- Security: an OpenAPI description's own `security` is respected. What it protects is offered to nobody beyond its own people, and your API's credential is never used for a caller your API would not let in, unless you say `exposeProtected: true` for that operation. Where the description declares no security, one fixed credential of yours is never lent to callers without the same decision.
- Security: `sqlStoreSchema()` switches row-level security on, so a database that also serves tables to browsers never shows these records.
- `fromOpenAPI`: `headers(context)` gets the call's context, so your API can be asked as the signed-in person; an answer listed without a body (`204`) is a success.
- UCP: a Complete waiting for the owner's approval is never kept under its Idempotency-Key, so the same key after the approval completes the order, once.
- `payments` (UCP): your payment provider is asked last, once everything else has said yes, so an order that is refused or waits for approval never holds money on a card.
- `package.json` names the MCP Registry entry (`mcpName: com.herewide/herewide`), so `herewide mcp` can be listed there.

- `herewide/actions`: `fromOpenAPI(description, { baseUrl, operations })` brings an API you already have into Actions without writing it again. Only the operations you name are imported, and only those you give an `access` are offered, on every interface. Only declared parameters are sent on, your own credential goes to `baseUrl` only, answers are checked against the description and only their declared fields passed on. Anything but GET and HEAD is a change under the owner's rules; a timeout or outage on a change is answered as "not certain" and never carried out twice. An API in the same process can be called without the network (`handler`).
- `herewide/actions`: `actions.ucp(basePath, options)` serves a UCP business profile (`/.well-known/ucp`) and the UCP REST binding from your own actions, in UCP 2026-08-25 and 2026-04-08: checkout from an action that prices and one that orders, and, only when you give the action for it, delivery options for goods (fulfilment), catalogue search and lookup, and orders (get order, and order webhooks signed with your key). A platform you list is answered in its own release, with capabilities intersected with its profile; nothing else is fetched. The platform's payment credential goes only to the payment provider you give for that handler (HereWide's labelled sandbox provider, or your own with `realPayments: true`). The same access, limits, policy, approvals, request ids and events as every other interface; Complete is refused when your own price no longer equals the total shown. Honours UCP's Idempotency-Key on every change to a checkout. Checked against the official UCP 2026-08-25 and 2026-04-08 JSON Schemas and the official UCP conformance suite (2026-08-25: no failures; 2026-04-08: 4 tests that need a signed-in buyer's stored addresses, which UCP from actions does not offer); not tested with a UCP platform.
- `herewide actions init [--from openapi.json]` writes the actions file for your project (and, in Next.js, its route): the reads anybody may already call offered to everybody; what your API protects, what looks sensitive and every change to nobody until you give them an access, and one line per call in your server's log. `herewide actions try <address>` shows what an agent sees over REST, OpenAPI, MCP, WebMCP and UCP, and calls one read the way an agent does.
- `herewide/actions`: DNS rebinding. Without `hosts`, in development (`NODE_ENV=development`), a browser's request is answered only for this computer's names; production is unchanged. A name in `hosts` without a port matches any port. Found by the official MCP conformance suite, which now shows no genuine failure for 2025-11-25 and 2026-07-28.
- `herewide/actions`: faster on every request (one read about 20 % less work), with the same answers and the same checks.
- `herewide/actions`: `context.payment` tells your action how a UCP Complete was paid: the handler, and the payment provider's reference and status. The platform's credential itself stops at the provider (`token` is always null), and is never kept, logged or sent to HereWide. `call()` takes `expect` (the total the caller was shown). Input schemas may say a value may be null (`["string", "null"]`).

## 0.2.1 (21 December 2026)

- `install` asks a person at the terminal once whether to add HereWide's address to the site's Content-Security-Policy, instead of saying to run the command again with `--allow-csp`. An AI assistant or a script is never asked: it is told what to ask the owner, as before.
- `--allow-csp` is suggested only where it can change the file and undo it exactly. A policy in `_headers` or `.htaccess` is named for the owner to edit by hand.

## 0.2.0 (20 December 2026)

- New: `herewide/actions`. Define what your business can do once, and offer it to your website, a REST API, MCP clients and browser agents (WebMCP), with an OpenAPI description. No dependencies. See https://herewide.com/developers/actions
  - Nothing is offered until the definition says to whom: `access: 'public' | 'signed-in' | 'verified-agent'` or a function.
  - Works on its own (`createActions({ standalone: true })`, no account, nothing sent anywhere): input checked, your limits and policy, each request carried out once across restarts and servers (`sqliteStore`, `sqlStore`, `redisStore`), an event for your log. Strangers have to send a random request id, and cannot use up what known callers need (`perMinute`).
  - With HereWide, without changing an action: rules the owner changes without a release, approvals, limits counted over all servers, agents blocked or paused, a record of every decision.
  - An agent's name is only what it says. `verifySignatures` proves who signed a request (HTTP Message Signatures, RFC 9421, as the IETF draft for bots uses them).
  - When HereWide cannot be reached, nothing that changes something runs, and nothing that is not public is read.
- `install`: on a site with no list of private pages of its own, HereWide stays off its sign-in, account and admin pages, and says which. `--include-private-pages` measures them too.
- `install`: where a page's `<body>` or `<head>` shares its line with other code, the script goes in on that line instead of breaking the layout of the file.
- The coding assistant's example for reporting a sale includes what was sold, so that wrong totals, wrong prices and overselling can be proven.

## 0.1.1

- `npx herewide install` with no arguments is the whole story: it finds the site's address in the project, opens the browser and, after one approval, installs.
- A short, calm ending (what was added, how to undo it, the website's own page in HereWide, what to do next). `--verbose` gives the full account.
- Safer: every file's earlier contents are saved before it is written. A failed write, Ctrl+C or a killed terminal never leaves a half-changed project: the files go back, and the next run puts right anything left over.
- Said before anything is written: an empty or unsupported folder; a website chosen in the browser that is not this site (`--force-site` to install anyway); `@herewide/sdk-mcp` and `@herewide/sdk-buyer` not being on npm yet.
- Plainer errors: what happened, what it means, one next step (denied, expired or lost approval; network down; service busy).
- `--dry-run` needs no sign-in and creates nothing in HereWide.
- Private pages (the ones your analytics leaves out) make no request to HereWide at all where the command writes a component.
- A project that pays others out with Stripe Connect is told not to connect Stripe, which would count each whole sale as its own, and how to report its commission.
- `remove` also recognises its own files after Git has changed their line endings (Windows).
- README rewritten as the front page.

## 0.1.0

- `herewide install` for any website (architecture detection, products, version wiring, `.herewide/install.json` record, doctor), `herewide remove` with exact restoration, `install --list`, and `add skill --assistant claude|codex|cursor|gemini|all`.
- Commands: `verify`, `init`, `setup`, `add commerce`, `add buyer`, `add mcp`.
