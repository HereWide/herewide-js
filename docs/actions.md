# Actions: let AI agents act on your site, under your rules

`herewide/actions` lets you say once what your business can do (book a cabin, look up an order) and offers it to your own website, a REST API, MCP clients and browsers with WebMCP switched on (experimental), all from one route. Your code, your database and your prices stay yours. The library handles the part around them that is the same for everybody and easy to get wrong: checking input, deciding who may call, keeping your limits, and carrying out each request once.

Status: implemented and locally tested, with the official MCP TypeScript client and with Chrome's WebMCP. No runtime dependencies.

## Start in your own project

```bash
npm install herewide@next                          # a developer preview: the normal version, 0.2.0, has no `actions` command
npx herewide actions init --from openapi.json     # or without --from: one example action to replace
# serve it: the file says how (Next.js: a route file is written for you)
npx herewide actions try http://localhost:3000/api/actions
```

`init` writes one file that offers your API's reads to everybody and its changes to nobody until you give them an access. `try` shows what an agent sees over REST, OpenAPI, MCP, WebMCP and UCP, and calls one read the way an agent does; your server prints one line per call. In production, set `SITE_HOSTS` to your site's names (see `hosts` below). `npx herewide status` says at any time where it stands; `actions check` and `actions try` take `--json`. `init` does not read the routes of NestJS, React Router or Remix yet: see [what works there](frameworks.md#nestjs-react-router-and-remix).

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

In Next.js that last line is the whole of `app/api/actions/[[...path]]/route.ts`. Anywhere else, `actions.http(...)` also returns `handler`, one function that takes a standard `Request` and returns a `Response` (Next.js, Hono, Bun, Deno, Cloudflare and Node; the example shows plain Node), and `answers(path)`, which says whether a path is to be handed to it: the route and what is below it, and the documents at the root of your website that tell an assistant how your customers sign in ([frameworks](frameworks.md)).

| Field | Required | What it is |
|---|---|---|
| `name` | yes | Small letters, digits and `_`, starting with a letter, up to 60 characters. `mcp`, `openapi` and `webmcp` are taken. |
| `description` | yes | Up to 1,000 characters. |
| `risk` | yes | `read`: nothing changes. `write`: something changes. `purchase`: money or a booking. |
| `input` | yes | A schema: Zod 4.2 or later, any Standard Schema with JSON Schema output, JSON Schema, or just the properties. Must give the same result for the same input: a default of "now" belongs in `run`. |
| `access` | no | Who may call it over REST, MCP and WebMCP. See [Access](#access). |
| `terms` | for a purchase | What it would cost, worked out by your server. Runs before anything else of yours and must change nothing. `payment: 'later'` with the amount says that it is agreed now and paid afterwards (on collection, on invoice): the answer says "to be paid later", and the outcome is reported as still to be paid, never as money received. |
| `run` | yes | Does the work. Returns `{ reference, result, sale }`, all optional. |
| `find` | no | Looks a request up in your own records by its `idempotencyKey`. Settles a request that was cut off by a crash or a lost connection: found, it is done; not found ten minutes after it began, the agent hears that your records do not show it and may send it again. Until then the answer is "unknown", and nothing is repeated. For a customer's assistant over MCP it is also asked when the store no longer knows what came of a request that was begun, and before a request that waited is carried out; over REST a request that waited is carried out without asking. Where your records have the request, it gives back its `reference`, or a `result` that says something (`{ reference }`, `{ result: { cancelled: true } }`); where they do not, `null`, or nothing at all. Everything else is taken for a `find` that went wrong: a database driver's list of rows, also an empty one, its own answer object, a text, `true`, `false` or `0`, an empty object, a reference that is missing or empty with nothing beside it (which is what `{ reference: row?.ref }` gives when there was no row), and a result that holds nothing (`{ result: { rows: [] } }`, `{ result: { booking: row?.id } }`). A result that holds something counts for whatever it holds, so give one only where there is a row, and never a query's own answer; your `reference` is the better evidence. The caller then hears "not certain" or "try again", your log says why, and nothing is claimed either way. It must answer: one that never does keeps that request waiting in that server. **Give back a booking or order that was made and later cancelled too**, with whatever your records say of it: `null` means "nothing was ever done under this key", and what was cancelled would then be made again. |
| `untrusted` | no | `true` when the result holds text other people wrote, such as reviews: browser agents are told not to take it for instructions. |
| `rule` | no | Which of the business's rules applies when its name is not the action's: `browse`, `basket`, `buy`, `book`, `cancel`, `read_order`. |
| `offer` | no | `{ rest, mcp, webmcp }`: which ways it is offered. Default: all. |

`define()` returns a function your own code can call directly (for your website's server-side form, for example). That function skips `access`, because it is your code calling. The `result` it gives back is the JSON copy of what `run` gave, for a read as for a change: a `Date` is text there, an instance of a class a plain object, and a `Map` or a `Set` is empty.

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
| `waiting` | 202 | Waiting for the business to approve. Nothing new was done by this call. Send exactly the same request again later. |
| `refused` | 403 | Not allowed, with a `reason` and a message to show. 401 when someone must sign in first. |
| `invalid` | 422 | The input was not accepted; `problems` lists why. |
| `failed` | 409 | Not done (for example `NotDone`). May be tried again. |
| `unknown` | 409 | It is not certain whether it was carried out. Do not send it as a new request. |
| `unavailable` | 503 | Nothing new was done by this call (an earlier try of the same request may have been); try again shortly (`Retry-After: 5`). |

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

To go from one to the other: `npx herewide actions connect`. It signs you in, takes a server key without showing it, writes both settings and takes the line out.

`standalone: true` has to be said on purpose: without it, missing keys never switch the rules off and carry on. In an actions file written by this version of `actions init`, the actions are then off, one line in your log says why, and your website starts. With `createActions()` in a file of your own, or in a file written by an earlier version, your server stops at start-up. After upgrading, run `npx herewide actions init` once (and `npx herewide install --products assistants` if customers' assistants are set up). Call `await actions.check()` at start-up to find a wrong key before the first order.

If HereWide cannot be reached, nothing that changes something runs and nothing that is not public is read; reading public actions goes on. What HereWide receives: the action's rule, the agent's name and whether you proved it, a hash of the terms, the amount, the outcome with your reference and, if you write one, the `summary` for the owner. Never the input or the person, with one exception that is kept short: for a form on a page of yours that an assistant fills in for a customer, and for which you wrote no summary, the package makes one line from what was chosen in it (the choices, days, times and numbers; never text somebody typed), so that an owner who is asked for their yes can see what about. HereWide keeps that line only with a request that waited for the owner's answer (with the answer, for about 90 days after it), and not with any other. Give the area `terms` that return a `summary` of your own to decide the words yourself.

### When HereWide is slow or away after your code has run

What your own code did is done, and the caller's answer does not wait for HereWide. Once your `run` has finished, HereWide is told how the request ended, of the sale and of the outcome, all at once, and the answer waits **one second at most** for that. Before 0.3.0-preview.1 it could wait some twenty seconds, long enough for an assistant to give up on a booking that existed.

What HereWide has not taken within that second is not dropped. It is written down in your `store` before the answer goes out (the action's name and exactly what would have been sent: your reference, the amount, the decision's id; never the input or the person), so a host that stops your code with the answer loses nothing. An outcome that says only "attempted" is the exception: it is not kept, because by the time it went out the request has usually ended. The rest is then sent again by itself: after five seconds, then twice as long each time, at most once an hour. While your server process lives this needs no further request; on a host that stops your code between requests it goes out with the next request, or with `catchUp()` from a scheduled job. Each of these can be sent twice without harm: HereWide knows a report by its decision, a sale by its reference and an outcome by its key.

| | |
|---|---|
| HereWide answers "busy" (429, 5xx) or not at all | Kept and sent again. Your log (`onError`) says so, at most once a minute. HereWide may ask for a longer wait (`Retry-After`), never for a shorter one than five seconds. |
| Something in front of HereWide answers in its place with a page: a proxy, a network's sign-in page, a host's error page, whatever number it gives (200 too) | The same: kept and sent again. Only an answer that is a JSON object, as every answer of HereWide's is, counts as its own. One that answers 200 with a JSON object of its own is still taken for HereWide. |
| HereWide refuses the time something happened (your server's clock runs more than five minutes ahead) | Sent once more without the time, so HereWide dates it by its arrival: late, and not lost. |
| Your store cannot be read when what waits is looked at | Looked at again by itself, after longer each time, for some twenty minutes; after that with the next request. |
| A key HereWide does not know (401) | Kept and sent again: put the key right within three days and nothing is lost. |
| A key without the scope for it (403: `analytics.write` for sales and outcomes) | Not sent again. One line in your log for each, naming the scope. Reports of how requests ended are kept apart and sent first, so sales that cannot be delivered never hold them back. |
| HereWide refuses it for good (another 4xx) | Not sent again. One line in your log. |
| A sale or an outcome your code gave back that cannot be sent (a field that throws when read, lines that are no list, more than 16,000 characters) | That one thing is left out, with a line in your log. The answer, the report and the rest go out. |
| Three days without success | Given up, with one line in your log for each that names the action and your reference. HereWide's record lacks it; what was done on your side stands. |
| Your store cannot write it down, or takes more than two seconds to | The answer still goes out. One line in your log for each: HereWide may never hear of it. |
| More than 150 reports, or about 450 sales and outcomes, waiting | The next is not kept: one line in your log. |
| Your server stops within the second in which HereWide is being told | What had not been written down yet is lost without a line: the sale and the outcome. HereWide still counts the request as made, so it is not carried out twice. |
| Your server stops while your function runs, after your database saved it | Nothing was told yet. When the same request comes again and you gave `find`, your records answer it, and the outcome is confirmed to HereWide then, with the amount that was agreed when the request began and the time it began (both kept with the request in your `store`, for a day). Where your store has lost them, the price your `terms` give on that call stands for the amount while the request began within the last ten minutes. Found again later than that, it is confirmed without an amount: never with what your prices say on a later day. Without `find`, or when nobody asks again, HereWide does not hear of it: report it from your own records with `reportOutcome()`. A `sale` is not sent this way. |

`await actions.catchUp()` sends what is due now and answers `{ sent, waiting, givenUp }`. Call it from a scheduled job where your host stops your code between requests and few requests come, or to watch how much waits. With `memoryStore` what waits is lost on a restart, like everything else in it.

## Approvals and limits

Checked in this order, before your `run`:

1. **`limits`** (purchases only): `{ currency: 'GBP', maxAmountMinor: 50000, maxQuantity: 2 }`. Over them, the request is refused on your server before anybody is asked.
2. **`policy`**: your own last word on a request by an agent. Answer `'allow'`, `'wait'` (until you have approved it), `'refuse'` or `{ refuse: 'message' }`. If your policy throws, nothing happens.
3. **HereWide's rules** (hosted only): the owner's decision, which may be to ask a person first. The owner's amounts ("ask me first above", "never more than, for one order", "orders from one agent in 24 hours") hold for a purchase and for any other change whose `terms` state an amount, such as a booking that is paid later (`payment: 'later'`). A change that states no amount is not held to them. Needs HereWide's server with migration 1090; before it, they held for purchases only.

While a request is `waiting`, the agent is told to send exactly the same request again later. An approval is for exactly those terms: if the price changes, it is a new decision.

Put what the owner should read in `terms.summary`, such as `"Loch cabin, 2027-06-05"`. It is sent to HereWide: never put a person's name in it. The owner reads it when asked, and beside each request an assistant made, also one that was refused: "Book: Loch cabin, 2027-06-05" instead of "Book". HereWide keeps it for 90 days (its server from migration 1110; an earlier one keeps it only for what waits). Only a line you wrote is kept like that, and only from this version of the package on: it says so with each request (`summary_kept`). An earlier version's line, and a line this one made itself from a page's form, are kept only with a request that waited for the owner.

## Idempotency: each request carried out once

Anything that changes something is carried out once per request id, also across restarts and several servers when they share a store (or use HereWide).

What this does not do over REST: a request with a new id is a new order, even for the same thing. A request is forgotten after `rememberDays`. When your own booking system or payment provider times out, only `find`, or passing `idempotencyKey` on to it, can tell what happened there.

- An agent sends its own id for each request: the `Idempotency-Key` header or `request_id` in the JSON body. The same id when it tries again; a new one for a new order.
- With nobody signed in, the id is required and must be at least 16 characters (a UUID, for example), because two customers of one assistant may want the same thing.
- A signed-in person's request without an id is known by what it asks for: the same thing asked again is the same request.
- The same id used for something else is refused (`idempotency_conflict`).
- **An assistant over MCP may lose its id**: the answer never reached it, or the conversation is a new one. So there, for a customer who allowed it, a request is what is asked (who, what, with which input), whatever id it comes under, or none. It is carried out once. An id that was used before gets its own answer again. A new id is told what there is: if the request is still waiting for you or under way, it goes on with it (one question to the owner, one booking); if it was carried out, the answer is `refused` with reason `asked_before` and `earlier: { reference, at }`, and nothing is done. A person who does want another of exactly the same says so, and the assistant sends `"another": true` with a new id (at most 19 of them in a day under one permission, and 200 for one request in all while it is remembered; a second one is sent after the first is answered, because sent at the same moment the two are one request; an id that has its answer already is sent back as `invalid`). The first and each second one are carried out once each, and your code is given one `idempotencyKey` for each. That key stays the same however often the request is tried, also after a certain no, and it is never used for a later order: once the request is forgotten (`rememberDays`), the same thing asked again is a new request with a new key. Each permission knows only its own requests.
- **What an answer about an earlier request says, and what it does not.** "It was carried out" is said with the time it was carried out, where the store still has it, and always with the words that it may have been changed or cancelled since: this package knows what was done then, not what stands now. Where the store no longer has what came of a request that its record still shows as begun (a day later, by default; sooner where the store itself lost it, such as an older copy brought back), your `find` is asked; without one the answer is `unknown`, "what came of it is no longer known here", and nothing is carried out unless the person asks for it with `"another": true`. When the store cannot be read, the answer is that nothing *new* was done by this call, never that nothing was done.
- **A permission that was replaced** (the customer stopped the assistant and allowed it again; it ran out and was given anew; it was withdrawn because a renewal's answer was lost and the old refresh token came a second time): the new permission is told nothing of what the earlier one did. So that the same thing is not carried out again unasked, the first time the new permission asks for something that the same assistant asked for the same person before, and something may have come of it, the answer is `refused` with reason `asked_under_earlier_permission`: ask the person; `"another": true` with a new id then goes through. This is looked at every time before anything is carried out, so two copies at one moment, two servers, or two live permissions of one assistant (two devices, say) cannot both pass. It holds whatever came of the earlier request, also where it was sold out or declined: the other permission is not told which, and the answer says so ("it may have been carried out then, may have been waiting, or may have come to nothing"), never that a booking exists. The rule is: the permission that went on with a request last goes by its own requests like any other; every other permission of that assistant and person is told to ask, and with the person's yes becomes the last itself. So where two are live and take turns with the same request, each turn is asked once. What a permission carried out itself is always answered: an id gets its own number again, whoever went on since. A request of its own that was still waiting for you when another permission went on is not carried out unasked either. The same holds for an id that came with `"another": true`, once it was about to be carried out: sent again under another permission it is not a new yes, and is told to ask (in words about the id, which is all that is known of it: "this request id was sent with another before"); a new id with the word is. An id that only waited for you, or that your rules refused, may be sent again under the other permission, and is carried out once. The person's yes stays in force when the try that carried it came to nothing (sold out, declined): that permission is then the last, and a later plain request under it is carried out like any first one, beside whatever the earlier permission did. The note behind this holds no number, no outcome and no time, only which permission went on last; it is kept for thirty days. A program over REST that sends no id is told the same for thirty days, each time: it sends the request with an id of its own, as the answer says. Over REST the same holds for the same request id; a new id is a new order there, as always, and the word `"another"` means nothing there or over WebMCP: it is taken out of the input and opens nothing. "The same assistant" is the one that registered under the same name and return addresses: one that registers anew with other return addresses is another assistant here, because a name alone is anybody's to give. The port of a return address on the customer's own computer does not count, whichever it is (also 80, and none): a program there is given a free port each time it starts, and some register anew each time (OpenAI's Codex does), so with the port counted every sign-in would be a new assistant. The order of several return addresses does not count either. `localhost`, `127.0.0.1` and `[::1]` are three different addresses. An assistant known by its own document, or by a key of its own, is known by its address or host; two assistants that share one host are one here when they have a key of their own, or when you listed the host in `provenClients`. And two changes of yours make every assistant another one, so that the same thing asked again is carried out once more without a question: a new `signingKey`, and listing an assistant's host in `provenClients` after it was let in.
- **What a customer's limit counts.** A request is counted when it is about to be carried out, at the amount it has then, and given back when it certainly was not carried out (sold out, declined, the price moved). A request that is sent again and recognised is not counted again, and neither is one that waits for you. Two things stay counted although nothing may have come of them, so that a limit is never passed: a try of which nobody can say what came of it (your code threw something other than `NotDone`), and a try whose server stopped after counting. The first is given back, once, when your `find` says ten minutes or more after it began that nothing came of it, as long as the request is still remembered; without `find` it stays. The second stays: the customer may have to allow the assistant again, and the answer that the try came to nothing says so. Counting it once however many servers stop was tried and taken out, because it could let a limit be passed. Two more stay for the same reason, both after a fault in your store: a count that was written while the store's answer was lost, and a count that could not be given back because the store failed at that moment. An agent's own account is counted per period: what a try counted is given back only while that period lasts, never into the next one, and a try that another permission of the same account settles stays counted until the period ends. Looking something up is counted each time.
- **MCP and REST do not know each other's requests.** The same id, or the same thing without one, sent once over MCP and once over REST under one permission is two requests, and a permission that replaced another is told to ask only on the way in the earlier one used. An assistant uses one of them.
- **Ten minutes.** Your `run` must end, or its order must show in `find`, within ten minutes of its start; your `terms`, `policy` and `find` must end too (one that never answers keeps that request waiting in that server, under any id). A run that is still going after that, and that your records do not show, is taken for one that came to nothing: the same request can then be carried out again (a limit of one call still stops it).
- **What your store must do: keep what it is given.** Everything above stands on it. A store that pushes entries out when it is full (Redis with an eviction policy other than `noeviction`), or one brought back from an older copy, can lose what this rule stands on, and what is promised then is less:
  - *The outcome of a request is gone, the record that it was begun is there* (over MCP): your `find` is asked. It has the booking: that is the answer. It has not: for ten minutes after the request was begun the answer is that it may still be under way, and after that it is carried out anew. Without `find` nothing is carried out and nothing is claimed ("no longer known"); the person can still ask for it with `"another": true`.
  - *The record of a request itself is gone*, or its entry over REST: nothing says that it was ever asked, so the same thing asked again is carried out again. This is the reason to give your own system the `idempotencyKey` and a unique key on it: that protection does not depend on this store. (Telling a lost record from one that had run out was tried and taken out: it answered "no longer known" where nothing was lost.)
  - *A permission's own record is gone*: the permission is refused, for tokens of this server and of a sign-in server you trust alike. It is never begun again with nothing used, and one that was stopped stays stopped. It is listed as one that no longer works; what it had used is not known any more.
  - *What cannot be helped*: the one entry that lists all permissions (your customers' pages and `revokeAll` read it; a permission that is not listed can still be stopped by its id; a permission of a sign-in server you trust whose first use here met a failing store, or a full list, is listed at its next use); the switch of `grants.disable()` (`enabled: false` in your code does not depend on the store); what an agent's own account has used in its period, and that you withdrew its permission, where that record is lost before the agent next asks for a token (the account is closed for good only from then); and the note about which permission went on last. Lost, each of these is as if it had never been written. A copy of the store from before a request was first written knows nothing of it.
- What this does not cover: a different assistant of the same customer, and the customer's own booking on your website. Each is a deliberate act of its own, and telling one about the other would show an assistant more of the account than the customer allowed. A request in other words (another spelling, a note that differs, an optional field that is once empty, once `null` and once left out, a list in another order) is another request: joining them would be a guess. Where your own fields have such doubles, tidy them in the input's schema (`default`, an `enum`), which is applied before a request is compared. After `rememberDays` without a call, a request is forgotten altogether. Connecting assistants are told these limits.
- Your `run` receives `idempotencyKey`. Pass it to your payment provider, and store it with the order so `find` can settle a request that was cut off.

## Stores

Where requests are kept so that each is carried out once. What is kept: a hash of the request (never the input), whether it is running or done, your reference and your result.

| Store | Use it for |
|---|---|
| `memoryStore()` | Default. This process only: development, or one server that may forget on restart. |
| `fileStore()` | One server with a disk, survives restarts. Nothing to set up: a private file, `.herewide/data` or `HEREWIDE_DATA_DIR`. Needs Node.js 22.13 or later. Where a host keeps no files it says so once and goes on in memory. A file that is there and cannot be opened (damaged, locked) lets no assistant in until it can: bring it back from a copy, since without it what was stopped would count again. What was asked for since that copy was made is not in it: such a request may be carried out again when it is repeated, unless your `find` knows it. |
| `sqliteStore(db)` | One machine, survives restarts (`node:sqlite` or better-sqlite3), and several processes on it may share the file. Makes its own table. Give it a connection of its own (below); on one it shares, your website's own statements wait for a lock as they did before. A request waits up to five seconds for another process's write, longer behind others that wait, and your server goes on answering meanwhile; under constant writing by several processes a few are refused all the same, and the caller may try again. |
| `sqlStore(query)` | Every server that uses your PostgreSQL. It makes its table when it is first needed; if your website's database user may not, run once what `npx herewide actions schema` prints (`sqlStoreSchema()` in code). It switches row-level security on, so a database that also serves tables to browsers (Supabase's Data API) never shows these records. Better, a schema browsers are not served: `sqlStoreSchema('internal.herewide_actions')` and `sqlStore(query, { table: 'internal.herewide_actions' })`. |
| `redisStore(command)` | Every server that uses your Redis (7 or later). It must keep what it is given: `maxmemory-policy noeviction`. Where your Redis lets it be read and it says otherwise, one line in your log says so (`say` to send it elsewhere). |

Which one your host needs: [Where your server runs](frameworks.md#where-your-server-runs).

```js
import { DatabaseSync } from 'node:sqlite';
import { createActions, sqliteStore } from 'herewide/actions';
export const actions = createActions({ standalone: true, store: sqliteStore(new DatabaseSync('actions.db')) });
```

**A connection of its own, or a pool.** A store that shares one connection with your website's own transactions (one `node:sqlite` database object, one `pg` Client) loses what it wrote while such a transaction was open when that transaction is rolled back: a booking's record, and a customer's stop. A `pg` Pool, or a second connection for the store, does not have this.

**Clocks.** Keep the clocks of servers that share a store within a few seconds of each other. More than ten minutes apart, and with `find` given, a request that one server is still carrying out can be carried out again by another.

Requests are remembered for `rememberDays` (default 1). That is also true of what a customer's assistant asks for: a longer memory would refuse for longer a genuine second order that cannot say `"another"` (one placed in the assistant's own browser, or sent without a request id). Several businesses, or a test and a live site, sharing one store: give each its own `namespace`. In production without a store and without HereWide, a warning says that a restart or a second server could carry out a request twice.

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

`agent` as a name alone means an agent that proves that name on every request with a signature (`verifySignatures`): a request under that permission without the proof is refused as `grant_agent`. An assistant that only says its name, which today is every assistant that registers itself, is `agent: { name: 'chatgpt.com', verified: false }`; it can do what you allow but cannot be let buy unless you say so.

The agent sends it as `Authorization: Bearer <token>` (REST, MCP, WebMCP, UCP). Your action runs as for that customer signed in: `context.user` is your user (from `grants.user`), and `context.grant` is `{ id, agent, verified, scope: { actions, limits }, issuer, expiresAt }`.

Already run an OAuth or OpenID server? Let it mint the same token, and give `trust: [{ issuer: 'https://login.cabins.example', jwksUri: 'https://login.cabins.example/jwks.json' }]` instead of (or as well as) `signingKey`.

Two claims decide whether a token that is renewed is still the same permission, and both are needed where your server gives short tokens and renews them:

- `jti` is the permission's id, **the same in every token of that permission**. A server that gives each token an id of its own makes every renewal a new permission here: its limits would begin again, and a request sent again after a renewal would not be recognised.
- `grant_end` (a time, like `exp`) is when the permission itself ends. It may lie no further ahead than `most.lifetimeSeconds` (30 days unless you say; up to 365): a token whose permission ends later is refused, and your log says how to allow it. This holds for a sign-in server you trust; lowering `most.lifetimeSeconds` later does not end a permission this server gave before: it ends when it was given to end, stays on the customer's list until then, and can be stopped there. A permission of a sign-in server you trust that ends later than the lowered limit is refused, is still shown on the list meanwhile, and works again once its end is no further ahead than the limit: to end it, revoke it. Without `grant_end`, a later token of the same `jti` that ends later than the first is refused (your log says why).
- A permission that was let in here, or stopped here, is remembered by its `jti` for 800 days from when it was first let in and from when it was stopped, and from anew whenever it comes without its record. So one that the customer stopped stays stopped, and one that used all it was allowed does not begin again from nothing, for as long as the sign-in server goes on sending it.

Clocks: a token of a server you trust is let in for `clockSkewSeconds` (60 by default) after its `exp`, because that server's clock may differ from yours. A token this package issued itself ends when it says, to the second.

Checked on every call, on your server, before your code:

| Check | Refused as |
|---|---|
| Signature with a key of an issuer you trust (EdDSA, ES256; RS256 of 2048 bits or more from your JWKS); `typ` is `at+jwt` | `grant_invalid` (401) |
| `aud` is your `audience`; `locations`, if given, name it too: a grant for another business never works here | `grant_invalid` |
| `exp` and `nbf`, with 60 seconds for clocks; neither `exp` nor `grant_end` further ahead than `most.lifetimeSeconds` (30 days unless you say; a permission this server gave itself was held to the limit of the day it was given) | `grant_expired`, `grant_not_yet_valid`, `grant_invalid` |
| Not revoked: kept in your store by grant id, so it holds for every server from the next call. Store cannot answer: nothing is done | `grant_revoked`, or 503 |
| The action is in the grant | `grant_scope` (403) |
| The agent is the one the customer chose: proven with a signature (`agents`) when the grant says so, else at least the same name | `grant_agent` |
| A grant to an agent that only says its name cannot buy. The only way round it is `unsafeAllowUnverifiedAgentPurchases: true`, off by default, for demonstrations only, and reported through `onError` when on | `grant_unverified_purchase` |
| A token that reuses the id of a grant already known here: the same person, agent and proof, no other action, no later end; its limits never above the stored grant's | `grant_invalid`, or the stored limits |
| Amount per call, currency, total and number of calls; counted atomically in your store, given back when nothing was done. The message says whether the number of uses or the money was reached | `grant_limit` |

A grant never skips your `limits`, `policy` or HereWide's approvals: a purchase above your threshold still waits for a person. One grant's counts never touch another's; a grant for one customer acts only for that customer (`sub` is signed).

You stay in control (a stop is read again straight before a request is begun and before something is looked up, so a request that was still being decided is not begun; one that has passed that look is finished, which on a slow or locked store can be a few seconds after the stop was answered): `actions.grants.list({ user })` (with what each has used; `connected: false` for one the customer allowed that the assistant has not come for yet, `lost: true` where its record is gone from your store and what it did is not known any more), `revoke(id)`, `revoke(id, { user })` for your customer's own account page (only a grant of that person is revoked; anybody else's answers `false` and is left as it is), `revokeAll({ user })` (account at risk, sign out everywhere: one that cannot be stopped just now does not keep the others from being stopped). `revoke` and `revokeAll` throw where your store fails at that moment. Then it is not certain that the assistant was stopped: say so to whoever pressed the button, and call it again. Further: `most: { currency, maxAmountMinor, maxTotalMinor, maxCalls, lifetimeSeconds }` caps every grant, `enabled: false` or `actions.grants.disable()` (for every server, at once) turns delegation off. `onEvent` gets `grant: { id, user, agent, verified }` where `user` is a hash of the customer's id, never the id.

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

**What you route.** Everything under `/api/actions` is served already (`/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`). The standards put discovery documents at the root of your origin, so route these GET addresses to the same handler too:

- `/.well-known/oauth-protected-resource/api/actions` (RFC 9728) and `/.well-known/oauth-protected-resource/api/actions/mcp` (where an MCP client looks when it was not told);
- `/.well-known/oauth-authorization-server/api/actions` (RFC 8414);
- with `personalAgents` (the installer turns it on), also `/.well-known/poppy.json` and `/.well-known/oauth-protected-resource`.

A refused MCP client is sent to the MCP address's document, any other refused caller to the first.

Next.js: `app/.well-known/[...path]/route.ts` with `export { GET } from '../../api/actions/[[...path]]/route';` (it answers only HereWide's own documents, 404 for the rest). Express and `node:http`: `app.use(listener)` already answers them. Your sign-in must send the customer back to the `{return}` address, which is always a path on your own site.

**What the customer sees.** The assistant sends them to your sign-in (never a password field of HereWide's or of the assistant's), then to a consent page on your site: which assistant (an assistant that registered itself is shown as "says it is …", never as checked; one with a Client ID Metadata Document is shown by the host its document came from), where they go back to, what it may see, change and buy, the most for one order and in total, and for how long. Buying is never ticked for them, needs limits and a tick that they allow spending, and is offered only to an assistant that proves who it is on every request (`provenClients: ['chatgpt.com']` with `agents: verifySignatures(...)`); anybody who copies a plain bearer token could spend with it. Their choice becomes a grant like any other: listed, limited, and revocable by them or you.

**What the host gets.** OAuth 2.1 authorisation code with PKCE (S256 only), exact `redirect_uri` (an error before the customer has seen the consent page is shown on your site, never sent to a return address, which anybody can register), `state`, RFC 8707 `resource` (these actions only) and RFC 9207 `iss`; clients by Client ID Metadata Document (read over https only, 8 KB, 3 seconds, no redirect, never from a private or local address) or RFC 7591 registration (public clients, https or loopback return addresses; nothing is kept for one: the client ID carries what the assistant said about itself, with a tag only you can make, so nobody can fill anything up, and an ID lasts as long as your `signingKey`). New documents are read at most 120 times a minute, 20 for one network address (`clientAddress`, or what your proxy says), with room of its own for an assistant one of your customers allowed; an access token that is the grant (15 minutes by default, `accessTokenSeconds`) and a refresh token that changes on every use. A code is single-use and lasts 60 seconds from the moment the customer pressed "Allow"; a code used a second time within ten minutes of its first use, or one of the last 50 refresh tokens used a second time, withdraws the grant (two uses of one code at the very same moment give one set of tokens and withdraw nothing; an older code or refresh token is refused and withdraws nothing). What a customer allowed is a permission from the moment they press "Allow": it is on the ready page and in `list` at once (`connected: false`), and the page's button, `revoke` and `revokeAll` stop it before the assistant has come for it; its code then gives nothing. One that the assistant does not come for within about a minute ends by itself; it is still shown, and holds its place among the 2,000 on the list, for `clockSkewSeconds` more (60 unless you say), and no longer. RFC 7009 revocation, and `grants.revoke` and `revokeAll` stop refresh too; an assistant that gives its token back while your store fails is answered 503 and tries again, and "the grant has been withdrawn" is said only where it was. Scopes: `actions:read`, `actions:write`, `actions:buy` and `action:<name>`; a scope shows choices on the consent page and never grants more than the customer ticked; a refresh can narrow, never widen. An MCP request with no grant and nobody signed in is answered 401 so that the host starts the sign-in. With `mcpNeedsGrant: false`, anybody may connect and use your public actions; those for a customer are listed with a mark that they need a sign-in (`securitySchemes`), and only calling one is answered 401. `'auto'` chooses that wherever you offer a public action over MCP, and is what `npx herewide install --products assistants` uses.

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

## Your customers' own AI assistants, and agents of their own

Your customers can let their own assistant use your website, on the account they have with you, and an AI agent can have an account of its own. That is one command and a page of its own: [Customers' AI assistants](customers-assistants.md).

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
- The `title`, `description` and `examples` your description gives a request field are passed to the assistant (a long one is cut), so write there what a value looks like.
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
- Complete places the order once, and only at the total the platform was shown: your order action's own terms are worked out again and must equal it. One checkout is one order, whatever Idempotency-Key the platform sends next and whoever sends it: while an order may have come of it, a Complete by another caller, or with another permission of the customer or without it, is told so and orders nothing. Until that is settled the checkout stays `complete_in_progress` and cannot be cancelled. A try whose outcome nobody could tell is known for as long as requests are remembered (a day, or `rememberDays`): the same caller's Complete after that is carried out again, so look at your own records first. The same request through REST with the same id, by the same caller, is the same order. Through MCP it is too, except under a customer's permission: MCP keeps a list of its own there, so it is a second order.
- Kinds of business. A service, a booking or anything digital is never asked for a delivery. For goods, your price action says `requiresShipping: true`. Delivery options and their prices then come from your `fulfilment` action for the address the buyer chose, and your order action gets the address and the option chosen (`order.fulfilment`), with the delivery in the total. Nothing is priced by Actions itself. Goods without `fulfilment`, or with a platform that does not take fulfilment, cannot complete through UCP, and the checkout says so.
- Payment. The platform's credential is read only by the provider you give for that handler, and nowhere else. Your order action gets `context.payment` with `token: null` and the provider's `provider`, `reference`, `status`, amount and currency. The credential is never kept, logged, hashed or sent to HereWide, and a refusal never carries it back. Your provider is asked last: only when the price, the customer's permission, your policy, the owner's rules and any approval have said yes, so an order that is refused or waiting never holds money on a card. If your order action then finds that it cannot be done, release the payment there (`context.payment.reference`) before it throws `NotDone`. `'sandbox'` is HereWide's labelled sandbox provider: `success_token` authorises, `fail_token` declines, nothing is charged, and it does not start with `NODE_ENV=production`. A provider of your own that takes real payments needs `realPayments: true`. A handler with no provider takes no credential at all (for example, pay at the desk).
- Orders are readable only by the verified agent that placed them (`agents`); anyone else is told there is no such order. "Order created" is sent at Complete to the webhook URL in the platform's own profile (only a platform you list), signed with your key (RFC 9421, ES256, Content-Digest); your public key is published in the profile. Call `ucp.orderUpdated(reference)` when an order changes. Retries (1, 5 and 30 seconds) happen in this process only: a delivery still being retried when the process stops is not sent again.
- Not offered: discounts, carts, buyer consent, AP2 mandates, identity linking, signed responses, UCP over MCP or A2A, embedded checkout. Cancelling a booking or a support question is not a UCP capability and stays on REST, MCP and WebMCP.
- Checked against the official UCP 2026-04-08 JSON Schemas in the tests. Not tested with any real UCP platform.

### The hosted shop

`hostedCommerce(actions, { sandbox: true, secret, store, price, order })` lets the UCP shop HereWide hosts for you price and order through the same two actions, on your own server. It is sandbox only: nothing is ever charged.
Each request must carry HereWide's signature. HereWide sends one idempotency key for an order, and the same key again is the same order: the repeat gets the first answer, except as listed below.
A key belongs to the caller it first reached your order action for: the customer's permission it came with, or none. With another permission, or without it, the answer is 409 and nothing new is placed.
A try that is turned away because it has no permission, or one that is no good, does not use up the key: the customer can give a good one and the same key goes on.

### Known limits of these two doors (experimental, sandbox only)

- A checkout can stay `complete_in_progress` although nothing was ordered, and can then be neither cancelled nor changed. It happens where a try was refused before your order action looked for an earlier one (the customer had stopped the permission, for example) while an earlier try was still open, such as one whose first write to the store lost its answer. Look at your own records, then begin a new checkout.
- The same Complete, or the same key in the hosted shop, sent again at the same price after requests are forgotten (a day, or `rememberDays`) is a new order, also where you give `find`. Set `rememberDays` to as long as a repeat may come.
- After "not certain", a Complete whose input could not be prepared (your schema gave back a value that cannot be read) frees the checkout. Cancel then answers `canceled` although the earlier order may stand.
- The repeat of a hosted order that stands is refused, not given its number, where your `order.input` now says no. The same happens where the key was first sent with another total, the price has changed again since, and your `order.input` passes a price on.
- A Complete that hangs for more than two minutes in your own code before the order action begins (your look-up of the customer, or an async `order.input`) can still complete a checkout that was told `canceled` meanwhile.
- The first `Idempotency-Key` of a Complete stays with its checkout. One shorter than 16 characters, sent without a customer's permission, blocks that checkout: begin a new one. One key used by one caller for two checkouts of the same thing is one order, and for two different things the second is refused.
- Where only the write of the order's record fails, `GET /orders/{id}` does not find that order, although its checkout is `completed`.
- In the hosted shop, a permission that is found to be used up only as the order is placed does use up the key: a new permission then needs a new key.

## Results your server confirms

Pages where people type personal details are rightly kept out of analytics, so HereWide cannot see that an enquiry, a booking or an order arrived. Your server can say so, without anything the person wrote:

```js
// On an action: each request is also an outcome, keyed by its request id (a retry is never a second one). The answer waits a second at most for it;
// what HereWide has not taken by then is kept in your store and sent again (see "When HereWide is slow or away after your code has run").
actions.define({ name: 'send_enquiry', outcome: 'enquiry_submitted', /* … */ });

// Anywhere else in your server code:
import { reportOutcome, visitorFrom } from 'herewide/actions';
await reportOutcome({ type: 'enquiry_submitted', idempotencyKey: `enquiry-${enquiry.id}`, attribution: { visitorId: visitorFrom(request) } });

// Called off, by a person or an assistant: your own number finds it, also when an action reported it.
await reportOutcome({ type: 'booking_confirmed', state: 'void', correction: 'cancelled', reference: booking.number, idempotencyKey: `cancelled-${booking.number}` });
```

`idempotencyKey` is your own id for the outcome, 8 to 200 visible characters without spaces, and the same every time you send it again, so that it is counted once. Put a word before a short number (`enquiry-42`, not `42`): a shorter key is refused before anything is sent. Taking something back (`state: 'void'`) needs no amount, also for a payment, a refund or income.

`reportOutcome()` has no store to keep anything in: it tries twice within five seconds, then answers `{ recorded: false, status }` or throws when HereWide could not be reached. Nothing is retried after that, so where it matters send it again later with the same `idempotencyKey` (from a job of your own); it is counted once however often it arrives. An outcome on an action (`outcome:` in `define`) is kept and sent again by itself, as described under [When HereWide is slow or away after your code has run](#when-herewide-is-slow-or-away-after-your-code-has-run).

Types: `enquiry_submitted`, `enquiry_qualified`, `quote_accepted`, `booking_confirmed`, `order_placed` (taken, payment still due), `order_completed` (taken and paid), `payment_confirmed`, `subscription_started`, `refund_recorded`, `revenue` (the last three with an amount). An `order_placed` amount is not counted as money received until a `payment_confirmed` with the same `reference` says it was paid. The same holds for any other outcome sent with `paymentDue: true`, such as a booking that is paid on collection: its amount is shown as still to be paid, less what the payments with the same reference have brought in. Payments with one reference are added up, so report each payment once, under one key of its own; and give each order or booking a reference of its own. A HereWide older than migration 1080 is told of such an outcome without its amount. State `attempted`, `confirmed` (default), `failed` or `void`. Attribution only from links your server really has (the visitor, the agent action, the campaign it landed with, the website version); anything else is shown as unknown.

The visitor, on your server: add `data-visitor-cookie` to the HereWide script tag. The script then also keeps its visitor id in a cookie of your own domain, `hw_vid` (SameSite=Lax, Secure on https), which the browser sends with your own requests, also from pages you leave out of analytics. It holds the id only while the visitor's consent allows analytics and is removed when they say no or withdraw; it holds nothing else. `visitorFrom(request)` (a Fetch `Request`, a Node request, `Headers` or the `Cookie` header) returns the id, or `null` when there is none or it is not an id. HereWide still ties an outcome to the visit only while the consent it recorded allows analytics. A server on another host than the pages (an API on a subdomain) does not get the cookie: pass `herewide.visitor()` from the page instead, for example in a hidden `herewide_visitor` form field. Needs `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` (scope `analytics.write`).

## Your log

```js
createActions({
  onEvent: (e) => console.log(e.at, e.action, e.via, e.agent, e.identity, e.uncertain ? 'sent' : e.status, e.reference ?? ''),   // never the input or the person
  onError: (error, about) => console.error(about.action, about.step, error),
});
```

`e.reference` is your own number where something was carried out, and with `reason: 'asked_before'` the number the caller was told. A request that was not allowed (`grant_scope`) has no `e.grant`: nothing was done under any permission.

The full types are in `dist/actions/index.d.ts` once installed, and in [`src/actions/index.ts`](../src/actions/index.ts).
