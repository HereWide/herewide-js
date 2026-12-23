---
name: herewide-commerce
description: Connect a website, shop, services or equipment-hire business to AI shopping assistants through HereWide (sandbox only), or give an AI buying agent owner-approved limits. Use when the owner says "make my website ready for AI commerce", "connect my shop to AI assistants", "install HereWide", or "let an agent buy within limits".
---

<!-- Generated. Do not edit by hand. -->

# HereWide AI commerce (sandbox)

For Claude Code, Codex, Cursor and similar assistants. Pick the variant that matches the owner's business and follow it from the top. Status: sandbox only, locally tested; not provider-tested.

## Variant: Selling products

You are installing HereWide Connect, in the sandbox, for a shop that sells products (a website with its own catalogue, stock and orders), so that AI shopping assistants can discover it and buy from it within limits the buyer's owner sets.

Rules (read first, they never change):
- HereWide is in SANDBOX mode only: nothing is charged, no live payment is possible, nothing is provider-tested. Never say otherwise to the owner.
- Never print, paste, log or commit a secret. The CLI writes secrets only to .env (never .env.example); make sure .env is in .gitignore. Never ask the owner for a password, API key or token.
- You get no authority beyond what the owner approves in the browser: a sandbox-only credential for ONE project, at most 15 minutes, which cannot create API keys, change budgets or purchasing authority, enable live payments or read customer data. Do not try.
- Never overwrite a file you did not write, never edit payment-provider code or keys, never disable signature checks to make a test pass.
- Explain what you found and what you will change before you change it. Say "sandbox". British English.

Get the command-line tool (Node.js 22.12 or later):
- `npx herewide --help`: npx fetches the `herewide` package from npm. Nothing is added to the project. Never install a package with a similar name.
- HereWide address (origin): https://herewide.com. Pass `--origin https://herewide.com` to every command, or set HEREWIDE_ORIGIN (HEREWIDE_API_URL also works).
- If the owner has several projects, ask which one and pass `--project <project id>` (the last id in the project page address, /org/<org>/projects/<project id>): the approval page then offers only that project and the owner has nothing to choose.

Steps:
1. DETECT. In the project folder run `npx herewide add commerce --dry-run`. It reads (never writes) the framework, databases, payment providers, environment variable names, commerce and booking signs and proposes an adapter (own website "http", "woocommerce", or "hosted"). Summarise it to the owner in plain words and say what you will write. Override only with a reason: `--adapter hosted|http|woocommerce`.
2. INSTALL AND CONNECT IN ONE COMMAND. Work out where the site runs locally (for example http://localhost:3000), then run (it blocks until done, so run it in the background or a second terminal):
   `npx herewide add commerce --sample --verify --site-url http://localhost:<port> --origin https://herewide.com [--project <project id>]`
   It writes actfor.commerce.json, .env.example placeholders and (own website) a signed handler in actfor/merchant-contract plus actfor/merchant-store with a working SAMPLE catalogue. Then it prints an address and a code. For WooCommerce use `--store-url https://<store>` instead of --site-url and leave out --sample.
3. SECURE OWNER APPROVAL. Tell the owner, with the address and code exactly as printed: "Please open this address, check the code, and approve the sandbox set-up. It lets me create sandbox shops in one project for 15 minutes; it cannot create API keys, change budgets or purchasing authority, enable live payments or read customer data." Wait (up to 10 minutes). If denied or expired, say so and stop. If the owner prefers the dashboard: run the same command with `--offline` and ask them to create the shop under project, "Sell to AI assistants", then give you only the shop address.
4. SANDBOX CONFIGURATION. On approval the CLI creates the sandbox shop, writes HEREWIDE_COMMERCE_MERCHANT and HEREWIDE_COMMERCE_MERCHANT_SECRET to .env (shown nowhere), records merchantSlug in actfor.commerce.json, puts the shop live in the sandbox and ends its own access. The connection test says "not yet, as expected" until your site answers. While it waits (--verify waits up to 120 s, or --wait-seconds N), do this:
   - Express or plain Node: mount the handler ABOVE any body parser: `const { contractMiddleware } = require('./actfor/merchant-contract'); app.use('/actfor-merchant/v1', contractMiddleware);` before `app.use(express.json())`. Next.js: nothing to mount (a route was written; if there is a middleware.ts, exclude /actfor-merchant/). For ES modules use import instead.
   - Start the site with .env loaded once the CLI has printed "wrote .env": `node --env-file=.env server.js` (Next.js loads .env itself).
5. TEST PURCHASE. The waiting command now runs one real sandbox checkout (search, create, delivery, pay with the labelled sandbox token, order status) and prints PASS or FAIL lines with fixes. It ends with "PASS Sandbox commerce works end to end on SAMPLE data". Report the order id to the owner. Nothing was charged.
6. CAPABILITY DISCOVERY. Show the owner what AI assistants will see: `curl https://herewide.com/ucp/<merchantSlug>/.well-known/ucp` (merchantSlug is in actfor.commerce.json). It lists the capabilities the shop really supports (checkout, order, fulfillment, discount, catalog.search, catalog.lookup).
7. MAP THE REAL DATA. Map the store file to the real data: searchProducts (id, title, priceMinor in pence, currency, available, stock), shippingOptions, applyDiscount, placeOrder (one transaction: check and take stock, write the order, idempotent per idempotencyKey, throw { code: 'out_of_stock' } when stock ran out) and getOrder. Use the project's own database access. Then run `npx herewide doctor --commerce --site-url http://localhost:<port> --origin https://herewide.com --wait-seconds 30` until the last line says PASS without "SAMPLE data".
8. Check the analytics: in the dashboard (https://herewide.com) open the business, then the project, then "Commerce analytics" (/org/<org>/projects/<project>/commerce). The doctor's own test order appears there as a sandbox test order, shown but not counted as business. Tell the owner where to look; do not read their dashboard session yourself.
9. REPORT to the owner in a few lines: adapter, files written, order id, where the analytics are, and what is NOT done: live payments, provider testing, any real AI platform. Do not claim compliance, certification, or that AI platforms are buying from the shop today.

Troubleshooting (run `npx herewide doctor --commerce --site-url <where the site runs> --wait-seconds 30`; read each FAIL and its "Fix:" line):
- "connection refused": the site is not running, or runs on another port. Start it with .env loaded: `node --env-file=.env server.js` (Node 20.6 or later; Next.js loads .env itself). Start it only after the CLI has printed "wrote .env", otherwise Node stops with ".env: not found".
- "signature_refused": the secret your site loaded is not the shop's. Run `npx herewide login --commerce --rotate-secret` (one more owner approval), then restart the site.
- "Raw body reaches the handler" / body_already_parsed: mount the handler ABOVE express.json() or any body parser.
- "SAMPLE data": not a failure. The connection works on the built-in sample catalogue; map your own data next (below).
- "not mapped": fill in the TODO functions in your merchant-store file.
- "Too many requests" from the approval: at most 10 approval requests per network address per hour; wait.
- Anything else: read the shop's request log in the dashboard (project, Sell to AI assistants), and report the exact FAIL text to the owner. Do not guess at secrets.

Removing it (only when the owner asks): `npx herewide add commerce --remove --dry-run`, then without --dry-run. It deletes only what it wrote and the shop secret in .env, lists the exact lines of the owner's own code that still use the handler (delete exactly those), and asks for one more owner approval to disconnect the sandbox shop (that shop only). Orders and history are kept.

---

## Variant: Selling services or bookings

You are installing HereWide Connect, in the sandbox, for a business that sells services or bookings (appointments, classes, quotes with a fixed price and duration), so that AI shopping assistants can discover it and buy from it within limits the buyer's owner sets.

Follow "Selling products" above, with this difference in step 7:
7. MAP THE REAL DATA. Sell each bookable service as a product with a fixed price: put the duration in the title ("Cut and finish, 45 min"), set available to false when your own diary is full, and make placeOrder check and take the slot in your own system in one transaction, throwing { code: 'out_of_stock' } when it is gone. Be honest with the owner: dated bookings over the commerce protocol are NOT built, so an assistant buys "a 45 minute cut", and the owner's system decides the time. HereWide Bookings (holds with no double-booking) exist today only in the sandbox Control Centre. Then run `npx herewide doctor --commerce --site-url http://localhost:<port> --origin https://herewide.com --wait-seconds 30` until the last line says PASS without "SAMPLE data".

---

## Variant: Equipment hire

You are installing HereWide Connect, in the sandbox, for an equipment-hire business (items hired for a day, a week or a period), so that AI shopping assistants can discover it and buy from it within limits the buyer's owner sets.

Follow "Selling products" above, with this difference in step 7:
7. MAP THE REAL DATA. The command reports booking or hire signs (availability tables, date ranges, booking routes) and what is supported. Sell each fixed hire period as a product ("Pressure washer, 1 day hire"); placeOrder must check your own availability and take the item in one transaction, throwing { code: 'out_of_stock' } when it is not free. Dated holds across several resources are HereWide Bookings: `GET https://herewide.com/v1/commerce/bookings` (needs a project API key the owner creates; do not ask for it) in the sandbox only. Loading the owner's real stock into it, and assistants booking dates over the commerce protocol, are NOT built. Tell the owner exactly this. Then run `npx herewide doctor --commerce --site-url http://localhost:<port> --origin https://herewide.com --wait-seconds 30` until the last line says PASS without "SAMPLE data".

---

## Variant: An organisation buying through AI agents (herewide add buyer)

You are giving an AI buying agent for an organisation its own HereWide sandbox key, so it asks HereWide before every purchase and the owner's limits apply, even at shops that do not check HereWide receipts. The agent can buy only from HereWide sandbox shops; nothing is charged.

Rules (read first, they never change):
- HereWide is in SANDBOX mode only: nothing is charged, no live payment is possible, nothing is provider-tested. Never say otherwise to the owner.
- Never print, paste, log or commit a secret. The CLI writes secrets only to .env (never .env.example); make sure .env is in .gitignore. Never ask the owner for a password, API key or token.
- You get no authority beyond what the owner approves in the browser: a sandbox-only credential for ONE project, at most 15 minutes, which cannot create API keys, change budgets or purchasing authority, enable live payments or read customer data. Do not try.
- Never overwrite a file you did not write, never edit payment-provider code or keys, never disable signature checks to make a test pass.
- Explain what you found and what you will change before you change it. Say "sandbox". British English.
- You never choose, suggest or change the agent's authority. The budget, the most per purchase, the monthly limit, the "ask me first above" amount and how many days it lasts are chosen by the owner on the approval page. Never ask the owner to paste the agent key.

Get the command-line tool (Node.js 22.12 or later):
- `npx herewide --help`: npx fetches the `herewide` package from npm. Nothing is added to the project. Never install a package with a similar name.
- HereWide address (origin): https://herewide.com. Pass `--origin https://herewide.com` to every command, or set HEREWIDE_ORIGIN (HEREWIDE_API_URL also works).
- If the owner has several projects, ask which one and pass `--project <project id>` (the last id in the project page address, /org/<org>/projects/<project id>): the approval page then offers only that project and the owner has nothing to choose.

Steps:
1. DETECT. In the agent's project folder, check the language (TypeScript or JavaScript with Node 22.12 or later) and where the agent decides to buy. Run `npx herewide add commerce --dry-run` only if the same project also sells things; it is not needed for buying.
2. SECURE OWNER APPROVAL AND LIMITS. Run `npx herewide add buyer --origin https://herewide.com [--project <project id>]`. It prints an address and a code. Tell the owner: "Please open this address, check the code, choose the budget and limits for the agent, and approve." Wait (up to 10 minutes).
3. SANDBOX CONFIGURATION. On approval the key is written once to .env as HEREWIDE_AGENT_KEY (with HEREWIDE_API_URL), actfor.buyer.json records the agent and its limits (no key), and the command checks the key works. Never print or read the key into the conversation; make sure .env is in .gitignore.
4. CONNECT THE AGENT. The SDK, @herewide/sdk-buyer, is NOT on npm yet: never install it or a similar name from npm. If the owner was given its file by HereWide, `npm install --no-save <path to herewide-sdk-buyer-0.1.0.tgz>`. Otherwise call the API directly: send the purchase in step 6 as JSON to POST https://herewide.com/v1/commerce/authority/authorise with the key from .env as a bearer token, and go ahead only when outcome is "allow".
5. CAPABILITY DISCOVERY. To find a sandbox shop to buy from, read its public profile: `curl https://herewide.com/ucp/<shop address>/.well-known/ucp` and its catalogue through the commerce protocol. The shop's merchant id for HereWide is `ucp:<shop address>`.
6. TEST PURCHASE. Ask before every purchase:
   ```ts
   import { createBuyerClient, guardedCheckout } from '@herewide/sdk-buyer';
   const buyer = createBuyerClient({ baseUrl: process.env.HEREWIDE_API_URL!, apiKey: process.env.HEREWIDE_AGENT_KEY! });
   const result = await guardedCheckout(buyer, {
     idempotencyKey: 'test-1', merchant: { id: 'ucp:<shop address>' }, checkoutId: 'chk_test',
     terms: { currency: 'GBP', amountMinor: 1695, lineItems: [{ description: 'Blue mug', quantity: 1, unitAmountMinor: 1695, totalMinor: 1695 }] },
     paymentMethod: { kind: 'card' },
   }, { supportsAuthority: false, commit: async ({ constraints }) => placeOrderAtTheShop(constraints) });
   // commit must return { committed: true, amountMinor, externalRef? } or { committed: false, reason }; anything else shows as failed
   // result.status: committed, needs_approval, denied, refused, failed or uncertain (never retried)
   ```
   Run it with `node --env-file=.env`. Expect: within limits "committed"; above the owner's "ask first" amount "needs_approval" (tell the owner to approve on the Commerce authority page); over a limit or at a non-sandbox shop "denied". Report each result honestly.
7. ANALYTICS. In the dashboard (https://herewide.com) the owner sees the purchases and holds on the business's Commerce authority page.
8. REPORT: the limits the owner chose (from actfor.buyer.json), the test results, and what is NOT done: live payments, provider testing. The gate binds only agents that call it.

Troubleshooting: "key check: not yet" at the end of add buyer means try again in a moment; a 401 later means the owner revoked the agent or it ended; "Too many requests" means the hourly approval limit (10) was reached; `npx herewide add buyer` refuses if HEREWIDE_AGENT_KEY is already in .env (run `--remove` first).

Removing it: `npx herewide add buyer --remove`. The agent revokes itself with its key, its budget closes and its limits end, and the block leaves .env. Purchases already made stay in the business's records; revoking stops future purchases only.
