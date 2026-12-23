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
| `find` | no | Looks a request up in your own records by its `idempotencyKey`. Settles a request that was cut off by a crash or a lost connection: found, it is done; not found ten minutes after it began, the agent hears that nothing was done and may send it again. Until then the answer is "unknown", and nothing is repeated. |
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

Anything that changes something is carried out once per request id, also across restarts and several servers when they share a store (or use HereWide).

What this does not do: a request with a new id is a new order, even for the same thing. A request is forgotten after `rememberDays`. When your own booking system or payment provider times out, only `find`, or passing `idempotencyKey` on to it, can tell what happened there.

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
| `sqlStore(query)` | Every server that uses your PostgreSQL. Create the table once with `sqlStoreSchema()`: it switches row-level security on, so a database that also serves tables to browsers (Supabase's Data API) never shows these records. Better, a schema browsers are not served: `sqlStoreSchema('internal.herewide_actions')` and `sqlStore(query, { table: 'internal.herewide_actions' })`. |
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
- While you develop, a loopback name listed without a port (`localhost`) also counts on the port a request came in on (`localhost:3000`). A public name never does: list `cabins.example:8443` itself if you serve there.

Building an agent, or testing your own site as a verified one: `await signAgentRequest(request, { operator: 'agent.example', key })` signs a request exactly the way `verifySignatures` checks it, covering the method, the path and the body too (publish the public key at `https://agent.example/.well-known/http-message-signatures-directory`, or give it to the site as `trust: [{ name, keys }]`).

What it proves: the request was signed recently, for your site, by someone holding a key the named operator publishes. What it does not prove: which person is behind it, or that the order is what that person wants. Any other proof of your own fits the same place: `agents: async (request) => ({ name }) | null`.

## Let an AI agent act for a customer

An agent should never act with your customer's own session. With a grant, a signed-in customer allows one agent to do named actions for them, within limits, until a date, and can withdraw it at once. Your sign-in stays as it is. Status: implemented and locally tested; not tested with any real agent or authorisation server.

Your consent page (after your own sign-in, on your own page) issues it:

```js
import { createActions } from 'herewide/actions';
// once: node -e "import('herewide/actions').then((m) => console.log(m.grantKey().privateKey))"  → GRANT_KEY, with your other secrets
export const actions = createActions({ standalone: true, store, user: mySignIn,
  grants: { audience: 'https://cabins.example/api/actions', signingKey: process.env.GRANT_KEY, user: (sub) => db.users.find(sub) } });

// POST /consent, when the customer presses "Allow"
const { token, id, expiresAt } = await actions.grants.issue({
  user: customer, agent: 'chatgpt.com', actions: ['book_cabin', 'my_bookings'],
  limits: { currency: 'GBP', maxAmountMinor: 20000, maxTotalMinor: 50000, maxCalls: 10 }, expiresIn: 7 * 86400 });
// give token to the agent (your OAuth flow, or the agent's own). Later: actions.grants.revoke(id)
```

The agent sends it as `Authorization: Bearer <token>` (REST, MCP, WebMCP, UCP). Your action runs as for that customer signed in: `context.user` is your user (from `grants.user`), and `context.grant` is `{ id, agent, verified, scope: { actions, limits }, issuer, expiresAt }`.

Already run an OAuth or OpenID server? Let it mint the same token, and give `trust: [{ issuer: 'https://login.cabins.example', jwksUri: 'https://login.cabins.example/jwks.json' }]` instead of (or as well as) `signingKey`.

Checked on every call, on your server, before your code:

| Check | Refused as |
|---|---|
| Signature with a key of an issuer you trust (EdDSA, ES256; RS256 of 2048 bits or more from your JWKS); `typ` is `at+jwt` | `grant_invalid` (401) |
| `aud` is your `audience`; `locations`, if given, name it too: a grant for another business never works here | `grant_invalid` |
| `exp` and `nbf`, with 60 seconds for clocks; no longer than `most.lifetimeSeconds` (30 days unless you say) | `grant_expired`, `grant_not_yet_valid` |
| Not revoked: kept in your store by grant id, so it holds for every server from the next call. Store cannot answer: nothing is done | `grant_revoked`, or 503 |
| The action is in the grant | `grant_scope` (403) |
| The agent is the one the customer chose: proven with a signature (`agents`) when the grant says so, else at least the same name | `grant_agent` |
| A grant to an agent that only says its name cannot buy. The only way round it is `unsafeAllowUnverifiedAgentPurchases: true`, off by default, for demonstrations only, and reported through `onError` when on | `grant_unverified_purchase` |
| A token that reuses the id of a grant already known here: the same person, agent and proof, no other action, no later end; its limits never above the stored grant's | `grant_invalid`, or the stored limits |
| Amount per call, currency, total and number of calls; counted atomically in your store, given back when nothing was done | `grant_limit` |

A grant never skips your `limits`, `policy` or HereWide's approvals: a purchase above your threshold still waits for a person. One grant's counts never touch another's; a grant for one customer acts only for that customer (`sub` is signed).

You stay in control: `actions.grants.list({ user })` (with what each has used), `revoke(id)`, `revoke(id, { user })` for your customer's own account page (only a grant of that person is revoked; anybody else's answers `false` and is left as it is), `revokeAll({ user })` (account at risk, sign out everywhere), `most: { currency, maxAmountMinor, maxTotalMinor, maxCalls, lifetimeSeconds }` caps every grant, `enabled: false` or `actions.grants.disable()` (for every server, at once) turns delegation off. `onEvent` gets `grant: { id, user, agent, verified }` where `user` is a hash of the customer's id, never the id.

Standards, field by field: the token is a JWT (RFC 7519) in the OAuth access token profile (RFC 9068: `iss`, `aud`, `sub` your user's id, `exp`, `nbf`, `iat`, `jti` the grant id, `client_id` the agent); what it allows is one RFC 9396 `authorization_details` element of type `herewide_actions` with `actions`, `locations` and the type's own `limits` (`currency`, `max_amount_minor`, `max_total_minor`, `max_calls`) and `agent_proof` (`signature`, `none`, or `client` for a grant obtained through the authorisation server by an OAuth client that holds it, which is as weak as `none` for buying; missing means `none`); the agent is the RFC 8693 `act` claim (`act.sub`); errors are RFC 6750 (`WWW-Authenticate: Bearer error="invalid_token"` or `"insufficient_scope"`). Revoking stops what the agent can do next; it does not undo what was already done.

### What is kept, and where

Everything a grant needs is in your `store`, the same one that keeps request ids: per grant, whether it is revoked, what it has used (calls and amount), and what it was given (a hash of the person, the agent, whether it proves who it is, the actions, the limits, the end); the list of grants; the off switch. With `sqlStore` (PostgreSQL), `sqliteStore` or `redisStore` all of it survives a restart and is shared by every server. Spending is counted with one conditional update (compare-and-swap) per call, so 20 purchases at once on two servers against a limit for 5 give exactly 5: tested on real PostgreSQL. A retried request (the same request id) is answered from the store and never counted again. `memoryStore` forgets all of it on a restart: development only.

### Discovery for OAuth and MCP clients (RFC 9728)

```js
import { protectedResourceMetadata } from 'herewide/actions';
const meta = protectedResourceMetadata({ resource: 'https://cabins.example/api/actions', authorizationServers: ['https://login.cabins.example'] });
// serve meta.GET at meta.path (/.well-known/oauth-protected-resource/api/actions), on the same host
export const { GET, POST } = actions.http('/api/actions', { resourceMetadata: meta.url });
```

It names your authorisation servers and says grants are bearer tokens with `authorization_details` of type `herewide_actions`. It does not make an authorisation server: for that, see the next section, or keep your own OAuth server with `trust`. Not yet tested with a real AI host.

### Let AI assistants connect with OAuth

AI hosts such as Claude's connectors and ChatGPT's apps do not take a copied token: they sign the customer in with OAuth when your server answers 401. One option gives your actions a small authorisation server of their own, with your own sign-in:

```js
export const actions = createActions({ standalone: true, store, user: mySignIn,
  grants: { audience: 'https://cabins.example/api/actions', signingKey: process.env.GRANT_KEY, user: (sub) => db.users.find(sub) } });
export const { GET, POST } = actions.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } });
```

**What you route.** Everything under `/api/actions` is served already (`/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`). The standards put three discovery documents at the root of your origin, so route these GET addresses to the same handler too:

- `/.well-known/oauth-protected-resource/api/actions` (RFC 9728) and `/.well-known/oauth-protected-resource/api/actions/mcp` (where an MCP client looks when it was not told);
- `/.well-known/oauth-authorization-server/api/actions` (RFC 8414).

Next.js: `app/.well-known/[...path]/route.ts` with `export { GET } from '../../api/actions/[[...path]]/route';` (it answers only those three paths, 404 for the rest). Express and `node:http`: `app.use(listener)` already answers them. Your sign-in must send the customer back to the `{return}` address, which is always a path on your own site.

**What the customer sees.** The assistant sends them to your sign-in (never a password field of HereWide's or of the assistant's), then to a consent page on your site: which assistant (an assistant that registered itself is shown as "says it is …", never as checked; one with a Client ID Metadata Document is shown by the host its document came from), where they go back to, what it may see, change and buy, the most for one order and in total, and for how long. Buying is never ticked for them, needs limits and a tick that they allow spending, and is offered only to an assistant that proves who it is on every request (`provenClients: ['chatgpt.com']` with `agents: verifySignatures(...)`); anybody who copies a plain bearer token could spend with it. Their choice becomes a grant like any other: listed, limited, and revocable by them or you.

**What the host gets.** OAuth 2.1 authorisation code with PKCE (S256 only), exact `redirect_uri` (an error before the customer has seen the consent page is shown on your site, never sent to a return address, which anybody can register), `state`, RFC 8707 `resource` (these actions only) and RFC 9207 `iss`; clients by Client ID Metadata Document (read over https only, 8 KB, 3 seconds, no redirect, never from a private or local address) or RFC 7591 registration (public clients, https or loopback return addresses; nothing is kept for one: the client ID carries what the assistant said about itself, with a tag only you can make, so nobody can fill anything up, and an ID lasts as long as your `signingKey`). New documents are read at most 120 times a minute, 20 for one network address (`clientAddress`, or what your proxy says), with room of its own for an assistant one of your customers allowed; an access token that is the grant (15 minutes by default, `accessTokenSeconds`) and a refresh token that changes on every use. A code is single-use and lasts 60 seconds; a code or refresh token used twice withdraws the grant. RFC 7009 revocation, and `grants.revoke` and `revokeAll` stop refresh too. Scopes: `actions:read`, `actions:write`, `actions:buy` and `action:<name>`; a scope shows choices on the consent page and never grants more than the customer ticked; a refresh can narrow, never widen. Without `mcpNeedsGrant: false`, an MCP request with no grant and nobody signed in is answered 401 so that the host starts the sign-in.

Kept in your `store`, so it survives restarts and is shared by servers: consent requests (10 minutes), codes and refresh tokens as hashes only, and the customer's id sealed (AES-256-GCM, a key derived from `signingKey`). The consent page sends no-store, `X-Frame-Options: DENY` and `frame-ancestors 'none'`, and its form needs both its own token and a SameSite=Strict cookie. Status: implemented; locally tested (a simulated host and browser, every attack above); tested with the official MCP TypeScript SDK's OAuth client and with the official MCP conformance package's authorisation server scenarios. Not yet tested with Claude or ChatGPT: they need your site on a public https address.

### Acting as `context.user` when your data layer trusts only the user's own session

Some data layers decide what a request may see from the signed-in person's own session token, for example Supabase's row-level security (`auth.uid()`). An agent with a grant has no such session: your action gets `context.user`, and nothing else. Two safe ways, both on your server only:

- **Never** run the customer's query with your service key: it skips row-level security, so one missing filter shows another customer's data. **Never** pass the agent's grant token to your database, and never give the agent anything you mint.
- **A token for that person, for that one call.** Sign a short-lived token your data layer accepts for `context.user`, with the signing secret only your server holds (for Supabase, the project's JWT secret, where your project signs with one; if it signs with keys you cannot use, take the second way). Use it for this call, then drop it: not cached, not logged, not returned.

```js
import { SignJWT } from 'jose';
import { createClient } from '@supabase/supabase-js';

async function asUser(user) {   // user: context.user, from grants.user or your own sign-in
  const token = await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id).setAudience('authenticated').setIssuedAt().setExpirationTime('60s')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
}

actions.define({ name: 'my_orders', description: 'Lists my orders.', risk: 'read', access: 'signed-in', input: {},
  run: async (_input, context) => {
    const { data, error } = await (await asUser(context.user)).from('orders').select('id, status');   // row-level security applies as for that person
    if (error) throw error;
    return { result: data };
  } });
```

- **Your own API, as that person.** If your site already has an API that checks the signed-in person, import it with `fromOpenAPI` and give `headers` as a function: it gets the call's `context` (`null` for `request()`), so it can add a short-lived credential for `context.user` made by your own sign-in. Send nothing when there is no user, so your API refuses.

```js
const shop = fromOpenAPI(spec, {
  baseUrl: 'http://127.0.0.1:3000',
  headers: async (context) => (context?.user ? { authorization: `Bearer ${await shortLivedTokenFor(context.user)}` } : {}),
  operations: { listMyOrders: { access: 'signed-in' } },
});
```

## An API you already have

No need to write it again. Name the operations of its OpenAPI description (3.0 or 3.1) and give each an `access`:

```js
import { createActions, fromOpenAPI } from 'herewide/actions';

const inn = fromOpenAPI(spec, {
  baseUrl: 'http://127.0.0.1:4000',                                     // your API as your server reaches it; the description's servers are never used
  headers: () => ({ authorization: `Bearer ${process.env.INN_API_KEY}` }), // your own credential, sent to baseUrl only
  operations: {
    getRoomPrice: { access: 'public', exposeProtected: true },              // agents may use your key for prices: your decision (below)
    createBooking: { access: 'verified-agent', risk: 'purchase', exposeProtected: true, terms: async (input) => ({ amountMinor: await priceOf(input), currency: 'GBP' }) },
    exportGuests: {},                                                    // named without access: your own code only
  },
});
for (const d of inn.definitions) actions.define(d);
```

- Only operations you name are imported, and only those with an `access` are offered, on every interface. A name not in the description stops the import.
- Only declared parameters and body fields are sent on, checked first; anything else is refused. A caller's own headers are never forwarded.
- Anything but GET and HEAD is a change (`write`, or `purchase` if you say so), under the owner's rules, with the same `Idempotency-Key` on every try.
- The answer is checked against the description and only its declared fields are passed on. A timeout, an outage or an answer that does not match on a change is "not certain", never "failed", so it is never done twice.
- What cannot be checked here (`oneOf`, recursion, cookies, non-JSON bodies) stops the import with the operation's name. Give `input` of your own, or leave it out.
- Your credential is never lent to a caller your API would not let in. The description's `security` is respected (the operation's, else the global one; `security: []` is public; `{}` makes sign-in optional). An operation that requires a credential is offered only with `access: 'signed-in'` and `headers` as a function that sends that person's own credential (`context.user`). A caller who is not a signed-in person is sent without your credential headers on any operation that requires one, accepts one, or whose description declares no security at all, and one fixed credential (`headers` as an object) offered beyond signed-in people stops the import.
- `exposeProtected: true` on an operation is your decision that callers with its access may use your credential for it: for example a price list behind your API key, as above. Without it, the cases above stop the import or are sent without the credential. In `herewide.actions.json` it is the field of the same name; `herewide actions check` refuses the same.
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

## Results your server confirms

Pages where people type personal details are rightly kept out of analytics, so HereWide cannot see that an enquiry, a booking or an order arrived. Your server can say so, without anything the person wrote:

```js
// On an action: each request is also an outcome, keyed by its request id (a retry is never a second one). Sent after the answer, never delaying it.
actions.define({ name: 'send_enquiry', outcome: 'enquiry_submitted', /* … */ });

// Anywhere else in your server code:
import { reportOutcome, visitorFrom } from 'herewide/actions';
await reportOutcome({ type: 'enquiry_submitted', idempotencyKey: enquiry.id, attribution: { visitorId: visitorFrom(request) } });
```

Types: `enquiry_submitted`, `enquiry_qualified`, `quote_accepted`, `booking_confirmed`, `order_placed` (taken, payment still due), `order_completed` (taken and paid), `payment_confirmed`, `subscription_started`, `refund_recorded`, `revenue` (the last three with an amount). An `order_placed` amount is not counted as money received until a `payment_confirmed` with the same `reference` says it was paid. State `attempted`, `confirmed` (default), `failed` or `void`. Attribution only from links your server really has (the visitor, the agent action, the campaign it landed with, the website version); anything else is shown as unknown.

The visitor, on your server: add `data-visitor-cookie` to the HereWide script tag. The script then also keeps its visitor id in a cookie of your own domain, `hw_vid` (SameSite=Lax, Secure on https), which the browser sends with your own requests, also from pages you leave out of analytics. It holds the id only while the visitor's consent allows analytics and is removed when they say no or withdraw; it holds nothing else. `visitorFrom(request)` (a Fetch `Request`, a Node request, `Headers` or the `Cookie` header) returns the id, or `null` when there is none or it is not an id. HereWide still ties an outcome to the visit only while the consent it recorded allows analytics. A server on another host than the pages (an API on a subdomain) does not get the cookie: pass `herewide.visitor()` from the page instead, for example in a hidden `herewide_visitor` form field. Needs `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` (scope `analytics.write`).

## Your log

```js
createActions({
  onEvent: (e) => console.log(e.at, e.action, e.via, e.agent, e.identity, e.status, e.reference ?? ''),   // never the input or the person
  onError: (error, about) => console.error(about.action, about.step, error),
});
```

The full types are in `dist/actions/index.d.ts` once installed, and in [`src/actions/index.ts`](../src/actions/index.ts).
