# Actions: let AI agents act on your site, under your rules

`herewide/actions` lets you say once what your business can do (book a cabin, look up an order) and offers it to your own website, a REST API, MCP clients and browsers with WebMCP switched on (experimental), all from one route. Your code, your database and your prices stay yours. The library handles the part around them that is the same for everybody and easy to get wrong: checking input, deciding who may call, keeping your limits, and carrying out each request once.

Status: implemented and locally tested, with the official MCP TypeScript client and with Chrome's WebMCP. No runtime dependencies.

## Start in your own project

```bash
npm install herewide
npx herewide actions init --from openapi.json     # or without --from: one example action to replace
# serve it: the file says how (Next.js: a route file is written for you)
npx herewide actions try http://localhost:3000/api/actions
```

`init` writes one file that offers your API's reads to everybody and its changes to nobody until you give them an access. `try` shows what an agent sees over REST, OpenAPI, MCP, WebMCP and UCP, and calls one read the way an agent does; your server prints one line per call. In production, set `SITE_HOSTS` to your site's names (see `hosts` below).

## Try it in two minutes

The [booking example](../examples/booking-actions) runs on its own, with nothing sent anywhere. It needs Node.js 22.13 or later (it uses `node:sqlite`).

```bash
cd examples/booking-actions
npm install
npm run start:alone
```

You will see `http://localhost:3000`. Open it and book a night with the form, or from another terminal:

```bash
curl -X POST localhost:3000/api/actions/book_cabin -H 'content-type: application/json' -H 'idempotency-key: ada-5f1c9e7a2b64' -d '{"cabin":"loch","night":"2027-06-05","guest":"Ada"}'
```

```text
{"status":"done","reference":"B-1001","result":{"cabin":"loch","night":"2027-06-05","paid":12000}}
```

Send it again with the same `idempotency-key` and you get the same booking with `"already_done":true`, not a second one. Without the header it is refused (`Send request_id (or the Idempotency-Key header)…`), because nobody is signed in and two customers may want the same night. (On Windows PowerShell, use `curl.exe` and put the JSON in a file: `-d '@body.json'`.)

## Define an action

```js
import { createActions } from 'herewide/actions';

export const actions = createActions({ standalone: true });

actions.define({
  name: 'book_cabin',                         // letters, digits and _; also the REST path
  title: 'Book a cabin',
  description: 'Books one night in a cabin and returns the booking number.',   // how an agent knows when to use it
  risk: 'purchase',                           // 'read', 'write' or 'purchase'
  access: 'signed-in',                        // who may call it from outside. Not said: nobody
  input: { cabin: { type: 'string', enum: ['loch', 'glen'] }, night: { type: 'string', format: 'date' } },
  terms: async ({ cabin }) => ({ amountMinor: await priceOf(cabin), currency: 'GBP', quantity: 1 }),   // your price, never the agent's
  run: async ({ cabin, night }, { idempotencyKey }) => ({ reference: await book(cabin, night, idempotencyKey) }),
});

export const { GET, POST } = actions.http('/api/actions');
```

In Next.js that last line is the whole of `app/api/actions/[[...path]]/route.ts`. Anywhere else, `actions.http(...)` also returns `handler`, one function that takes a standard `Request` and returns a `Response` (Next.js, Hono, Bun, Deno, Cloudflare and Node; the example shows plain Node).

| Field | Required | What it is |
|---|---|---|
| `name` | yes | Small letters, digits and `_`, starting with a letter, up to 60 characters. `mcp`, `openapi` and `webmcp` are taken. |
| `description` | yes | Up to 1,000 characters. |
| `risk` | yes | `read`: nothing changes. `write`: something changes. `purchase`: money or a booking. |
| `input` | yes | A schema: Zod 4.2 or later, any Standard Schema with JSON Schema output, JSON Schema, or just the properties. Must give the same result for the same input: a default of "now" belongs in `run`. |
| `access` | no | Who may call it over REST, MCP and WebMCP. See [Access](#access). |
| `terms` | for a purchase | What it would cost, worked out by your server. Runs before anything else of yours and must change nothing. |
| `run` | yes | Does the work. Returns `{ reference, result, sale }`, all optional. |
| `find` | no | Looks a request up in your own records by its `idempotencyKey`. Settles a request that was cut off by a crash or a lost connection. |
| `untrusted` | no | `true` when the result holds text other people wrote, such as reviews: browser agents are told not to take it for instructions. |
| `rule` | no | Which of the business's rules applies when its name is not the action's: `browse`, `basket`, `buy`, `book`, `cancel`, `read_order`. |
| `offer` | no | `{ rest, mcp, webmcp }`: which ways it is offered. Default: all. |

`define()` returns a function your own code can call directly (for your website's server-side form, for example). That function skips `access`, because it is your code calling.

Throw `NotDone` from `run` (or `terms`) when you are certain nothing happened, such as a night already taken or a card declined. The caller is told your message, and the request may be tried again.

```js
import { NotDone } from 'herewide/actions';
if (!row) throw new NotDone('That night has been taken. Look at free_nights for another.');
```

## What one route serves

With `actions.http('/api/actions')`:

| Request | What it is |
|---|---|
| `GET /api/actions` | The actions this caller may use, with their input. |
| `GET /api/actions/openapi.json` | An OpenAPI description. |
| `GET /api/actions/webmcp.js` | A script that registers the actions with a browser that has WebMCP: `<script type="module" src="/api/actions/webmcp.js"></script>` |
| `POST /api/actions/mcp` | An MCP server (stateless streamable HTTP). |
| `POST /api/actions/{name}` | The action, with JSON input. |

Nobody is shown an action they may not call: lists, descriptions and the script are made for whoever asks. A request from another website is refused unless its origin is listed in `origins`, because a signed-in visitor's cookies would come with it.

Give your site's own names in `hosts` (`actions.http('/api/actions', { hosts: ['shop.example', 'www.shop.example'] })`; a name without a port matches any port): a request for any other name is then refused, so a page on another name that has been pointed at your server cannot use it (DNS rebinding). Without `hosts`, in development (`NODE_ENV=development`, as Next.js and Vite set it), a browser's request is answered only for this computer's names; elsewhere every name is answered.

Answers over REST:

| `status` | HTTP | Meaning |
|---|---|---|
| `done` | 200 | Carried out. `reference` is yours; `already_done: true` means this is the answer to an earlier try of the same request. (In your own code the outcome says `again: true`.) |
| `waiting` | 202 | Waiting for the business to approve. Nothing was done yet. Send exactly the same request again later. |
| `refused` | 403 | Not allowed, with a `reason` and a message to show. 401 when someone must sign in first. |
| `invalid` | 422 | The input was not accepted; `problems` lists why. |
| `failed` | 409 | Not done (for example `NotDone`). May be tried again. |
| `unknown` | 409 | It is not certain whether it was carried out. Do not send it as a new request. |
| `unavailable` | 503 | Nothing was done; try again shortly (`Retry-After: 5`). |

## Access

Until `access` says to whom, an action is not listed, described or served: only the function `define()` returned can run it.

| `access` | Who may call it |
|---|---|
| `'public'` | Everybody. |
| `'signed-in'` | Somebody your own authentication recognises (the `user` option). |
| `'verified-agent'` | An agent that proved who it is with a signed request (see [Signatures](#signatures)). |
| `['signed-in', 'verified-agent']` | Either. |
| `(caller) => boolean` | Whatever your function says. |

Anything but `'public'` is treated as confidential: when HereWide's rules cannot be checked, it is not read either.

Tell it who is signed in with `user`, from your own session:

```js
createActions({ user: async (request) => (await getSession(request))?.user ?? null });
```

The same person must give the same id every time: by default the user itself when it is text or a number, else its `id`, `sub`, `userId` or `user_id`. Otherwise pass `userId: (user) => user.accountNumber`.

Your own website's forms are not agents. Mark them with something an agent cannot claim, such as your CSRF token, and the rules for agents do not apply to them:

```js
actions.http('/api/actions', { website: (request) => request.headers.get('x-form-token') === token });
```

## Standalone or with HereWide

| | `createActions({ standalone: true })` | `createActions()` with HereWide |
|---|---|---|
| Account | None. Nothing is sent anywhere. | `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` (server key, scope `activity.write`; `analytics.write` too to report sales). |
| Input checks, access, once-only | Yes | Yes |
| Your `limits` and `policy` | Yes | Yes, checked first |
| Rules the owner changes without a release | | Yes |
| Approval by a person | Your `policy` can answer `'wait'` | Yes, in HereWide |
| Limits counted across all your servers, agents blocked or paused | | Yes |
| A record of each decision that shows tampering, and what it brought in | | Yes |

`standalone: true` has to be said on purpose: without it, missing keys stop your server at start-up rather than switch the rules off. Call `await actions.check()` at start-up to find a wrong key before the first order.

If HereWide cannot be reached, nothing that changes something runs and nothing that is not public is read; reading public actions goes on. What HereWide receives: the action's rule, the agent's name and whether you proved it, a hash of the terms, the amount, the outcome with your reference and, if you write one, the `summary` for the owner. Never the input or the person.

## Approvals and limits

Checked in this order, before your `run`:

1. **`limits`** (purchases only): `{ currency: 'GBP', maxAmountMinor: 50000, maxQuantity: 2 }`. Over them, the request is refused on your server before anybody is asked.
2. **`policy`**: your own last word on a request by an agent. Answer `'allow'`, `'wait'` (until you have approved it), `'refuse'` or `{ refuse: 'message' }`. If your policy throws, nothing happens.
3. **HereWide's rules** (hosted only): the owner's decision, which may be to ask a person first.

While a request is `waiting`, the agent is told to send exactly the same request again later. An approval is for exactly those terms: if the price changes, it is a new decision.

Put what the owner should read when asked in `terms.summary`, such as `"Loch cabin, 2027-06-05"`. It is sent to HereWide: never put a person's name in it.

## Idempotency: each request carried out once

Anything that changes something is carried out once per request id, also across restarts and several servers when they share a store (or use HereWide). A request with a new id is a new order, even for the same thing.

- An agent sends its own id for each request: the `Idempotency-Key` header or `request_id` in the JSON body. The same id when it tries again; a new one for a new order.
- With nobody signed in, the id is required and must be at least 16 characters (a UUID, for example), because two customers of one assistant may want the same thing.
- A signed-in person's request without an id is known by what it asks for: the same thing asked again is the same request.
- The same id used for something else is refused (`idempotency_conflict`).
- Your `run` receives `idempotencyKey`. Pass it to your payment provider, and store it with the order so `find` can settle a request that was cut off.

## Stores

Where requests are kept so that each is carried out once. What is kept: a hash of the request (never the input), whether it is running or done, your reference and your result.

| Store | Use it for |
|---|---|
| `memoryStore()` | Default. This process only: development, or one server that may forget on restart. |
| `sqliteStore(db)` | One machine, survives restarts (`node:sqlite` or better-sqlite3). Makes its own table. |
| `sqlStore(query)` | Every server that uses your PostgreSQL. Create the table once with `sqlStoreSchema()`. |
| `redisStore(command)` | Every server that uses your Redis (7 or later). |

```js
import { DatabaseSync } from 'node:sqlite';
import { createActions, sqliteStore } from 'herewide/actions';
export const actions = createActions({ standalone: true, store: sqliteStore(new DatabaseSync('actions.db')) });
```

Requests are remembered for `rememberDays` (default 1). Several businesses, or a test and a live site, sharing one store: give each its own `namespace`. In production without a store and without HereWide, a warning says that a restart or a second server could carry out a request twice.

## Signatures

An agent's name is whatever it writes. A signature is proof. `verifySignatures` checks HTTP Message Signatures (RFC 9421) as the IETF webbotauth draft profiles them for agents, Ed25519 only:

```js
import { verifySignatures } from 'herewide/actions';
actions.http('/api/actions', { agents: verifySignatures({ hosts: ['cabins.example'], trust: ['chatgpt.com'] }) });
```

- `hosts`: the names your site is reached by. A signature made for another host proves nothing.
- `trust`: the operators you accept. Their public keys are fetched only from them, never from an address a request brings.
- A signature that does not hold is refused (`bad_signature`, 401), never treated as unsigned.

What it proves: the request was signed recently, for your site, by someone holding a key the named operator publishes. What it does not prove: which person is behind it, or that the order is what that person wants. Any other proof of your own fits the same place: `agents: async (request) => ({ name }) | null`.

## An API you already have

No need to write it again. Name the operations of its OpenAPI description (3.0 or 3.1) and give each an `access`:

```js
import { createActions, fromOpenAPI } from 'herewide/actions';

const inn = fromOpenAPI(spec, {
  baseUrl: 'http://127.0.0.1:4000',                                     // your API as your server reaches it; the description's servers are never used
  headers: () => ({ authorization: `Bearer ${process.env.INN_API_KEY}` }), // your own credential, sent to baseUrl only
  operations: {
    // This API needs the inn's key even for prices. Letting others use that key is your decision, said with exposeProtected.
    getRoomPrice: { access: 'public', exposeProtected: true },
    createBooking: { access: 'verified-agent', risk: 'purchase', exposeProtected: true, terms: async (input) => ({ amountMinor: await priceOf(input), currency: 'GBP' }) },
    exportGuests: {},                                                    // named without access: your own code only
  },
});
for (const d of inn.definitions) actions.define(d);
```

- Only operations you name are imported, and only those with an `access` are offered, on every interface. A name not in the description stops the import.
- Only declared parameters and body fields are sent on, checked first; anything else is refused. A caller's own headers are never forwarded.
- What your API protects stays protected. The description's `security` is respected: an operation that needs a credential is offered only to your own signed-in people, asked for as themselves (`headers: (context) => …`, `context.user`). Your API's credential is never used for anybody else, also when the description says nothing about security, unless you say `exposeProtected: true` for that operation.
- Anything but GET and HEAD is a change (`write`, or `purchase` if you say so), under the owner's rules, with the same `Idempotency-Key` on every try.
- The answer is checked against the description and only its declared fields are passed on. A timeout, an outage or an answer that does not match on a change is "not certain", never "failed", so it is never done twice.
- What cannot be checked here (`oneOf`, recursion, cookies, non-JSON bodies) stops the import with the operation's name. Give `input` of your own, or leave it out.
- An API in the same process: `handler: app.fetch` instead of the network. A plain function needs no adapter: `define({ run })` is one.

## UCP from your actions

Where one action prices an item and another places the order, `actions.ucp()` adds a UCP business profile (`/.well-known/ucp`) and the UCP REST binding on top, in both ratified releases (2026-08-25 and 2026-04-08), under the same access, rules, approvals and once-only requests as REST, MCP and WebMCP. It runs on your own server: HereWide's hosted gateway is not involved.

```js
const ucp = actions.ucp('/ucp', {
  price: { action: 'get_room_price', input: (item) => ({ room: item.id }), read: (r) => ({ title: r.name, unitPriceMinor: r.price_minor, currency: 'GBP' }) },
  order: { action: 'create_booking', input: (o) => ({ room: o.lines[0].id, guest_email: o.buyer?.email }) },
  paymentHandlers: { 'com.example.pay_at_desk': [{ id: 'desk', version: '2026-08-25' }] },
  links: { termsOfService: 'https://inn.example/terms', privacyPolicy: 'https://inn.example/privacy' },
  orderUrl: (reference) => `https://inn.example/bookings/${reference}`,
});
// GET /.well-known/ucp and everything below /ucp go to ucp.handler
```

What is offered, each only when you give what it needs. The profile lists only what is answered here.

| UCP capability | You give | Status |
|---|---|---|
| `dev.ucp.shopping.checkout`: create, get, update, complete, cancel | `price`, `order` | implemented, locally tested |
| `dev.ucp.shopping.fulfillment`: delivery options for goods | `fulfilment`: an action that gives the options and their prices for an address | implemented, locally tested |
| `dev.ucp.shopping.catalog.search`: `POST /catalog/search` | `catalogue.search`: your search action | implemented, locally tested |
| `dev.ucp.shopping.catalog.lookup`: `POST /catalog/lookup`, `POST /catalog/product` | `catalogue.lookup`: your lookup-by-id action | implemented, locally tested |
| `dev.ucp.shopping.order`: `GET /orders/{id}`, signed order webhooks | `orders`: an order-status action and your signing key (EC P-256 JWK with a `kid`) | implemented, locally tested |
| Payment: the platform's credential redeemed by a provider | `payments`: `'sandbox'`, or your own provider with `realPayments: true` | sandbox: simulated (nothing is charged); your own provider: not provided or tested by HereWide |

- Releases: `/.well-known/ucp` is the 2026-08-25 profile. Its `supported_versions` names a 2026-04-08 profile whose endpoint is `<base>/2026-04-08`. A platform you list in `platforms` is answered in its own release (read from the profile in its `UCP-Agent` header), and capabilities are the intersection with its profile; a release neither shares is refused (`version_unsupported`). Any other caller is answered in the release of the endpoint it came to.
- A platform's profile is fetched only for the platforms you list, never from an address a request names: https only (plain http only for a loopback host you listed), no redirects, 5 seconds, 256 KiB, kept 5 minutes. `{ host, profile }` gives a profile without fetching anything.
- Complete places the order once, and only at the total the platform was shown: your order action's own terms are worked out again and must equal it. One checkout is one order, whatever Idempotency-Key the platform sends next. The same request through REST or MCP with the same id is the same order.
- Kinds of business. A service, a booking or anything digital is never asked for a delivery. For goods, your price action says `requiresShipping: true`. Delivery options and their prices then come from your `fulfilment` action for the address the buyer chose, and your order action gets the address and the option chosen (`order.fulfilment`), with the delivery in the total. Nothing is priced by Actions itself. Goods without `fulfilment`, or with a platform that does not take fulfilment, cannot complete through UCP, and the checkout says so.
- Payment. The platform's credential is read only by the provider you give for that handler, and nowhere else. Your order action gets `context.payment` with `token: null` and the provider's `provider`, `reference`, `status`, amount and currency. The credential is never kept, logged, hashed or sent to HereWide, and a refusal never carries it back. Your provider is asked last: only when the price, the customer's permission, your policy, the owner's rules and any approval have said yes, so an order that is refused or waiting never holds money on a card. If your order action then finds that it cannot be done, release the payment there (`context.payment.reference`) before it throws `NotDone`. `'sandbox'` is HereWide's labelled sandbox provider: `success_token` authorises, `fail_token` declines, nothing is charged, and it does not start with `NODE_ENV=production`. A provider of your own that takes real payments needs `realPayments: true`. A handler with no provider takes no credential at all (for example, pay at the desk).
- Orders are readable only by the verified agent that placed them (`agents`); anyone else is told there is no such order. "Order created" is sent at Complete to the webhook URL in the platform's own profile (only a platform you list), signed with your key (RFC 9421, ES256, Content-Digest); your public key is published in the profile. Call `ucp.orderUpdated(reference)` when an order changes. Retries (1, 5 and 30 seconds) happen in this process only: a delivery still being retried when the process stops is not sent again.
- Not offered: discounts, carts, buyer consent, AP2 mandates, identity linking, signed responses, UCP over MCP or A2A, embedded checkout. Cancelling a booking or a support question is not a UCP capability and stays on REST, MCP and WebMCP.
- Checked against the official UCP 2026-04-08 JSON Schemas in the tests. Not tested with any real UCP platform.

## Your log

```js
createActions({
  onEvent: (e) => console.log(e.at, e.action, e.via, e.agent, e.identity, e.status, e.reference ?? ''),   // never the input or the person
  onError: (error, about) => console.error(about.action, about.step, error),
});
```

The full types are in `dist/actions/index.d.ts` once installed, and in [`src/actions/index.ts`](../src/actions/index.ts).
