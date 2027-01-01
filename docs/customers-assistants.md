# Customers' AI assistants, and agents of their own

Three things a website can offer on the sign-in and accounts it already has:

| | For whom | Start |
|---|---|---|
| [Your customers' own assistants](#let-your-customers-own-ai-assistants-use-your-website) | a customer you have, who tells their assistant to do something with you | `npx herewide@next install --products assistants` |
| [An account for an AI agent](#give-an-ai-agent-an-account-of-its-own) | an agent that acts for itself, not for a customer | the same command writes it, switched off |
| [Sign in with ChatGPT, Claude or another provider](#sign-in-with-chatgpt-claude-or-another-provider) | people who would rather not have one more password | a few lines of code |

What an assistant can do on your website, prices, limits and approvals are in [Actions](actions.md).

## Let your customers' own AI assistants use your website

Your customers keep the account they have with you. One of them tells their assistant to do something at your shop; your website asks that customer what to allow; the assistant then opens your own pages, or calls your actions, as that customer and within that permission. Your server decides on every request. Hiding a button is never the protection.

```bash
npm install herewide@next                              # a developer preview: not in the normal version yet
npx herewide install --products assistants --dry-run   # shows your sign-in, your customers' pages, and what would be written
npx herewide install --products assistants             # asks which of them assistants may use, for a customer who allows it
npx herewide actions check                             # with your website running
```

The installer connects Next.js (App Router) and Express by itself; on another server, such as Koa, Fastify, Hono or NestJS, it writes nothing and you [add the lines by hand](frameworks.md#koa-fastify-and-hono-by-hand). `--dry-run --verbose` prints every line as a patch, and `--json` gives the same as JSON ([JSON output](cli-reference.md#json-output)). Text between quotes in a line of yours that changes is shown as `(hidden)`, because it may be a secret; the plan then says that the patch is for reading only, and the command itself keeps your text. Where the command prints `First:`, run the command under it before you start your website. `npx herewide status` says at any time where it stands.

In a repository root that holds several projects, it writes nothing and lists the folders to give to `--dir`.

A missing or wrong plan file or key turns the actions off, says so in one line of your server's log, and your website starts. That holds for actions files written by this version: after upgrading, run `npx herewide actions init` once, and `npx herewide install --products assistants` again. A file written by an earlier version, or `createActions()` in a file of your own, still stops the server.

One command does it. It finds your sign-in and your customers' pages, writes the few lines, makes the key that signs permissions (`HEREWIDE_GRANT_KEY`, beside your other secrets), and keeps what customers allow in your own database, or in a private file on your server when it finds none. It asks you only what your code does not say.

Where no person is at the terminal, as when a coding assistant runs it, nothing is opened until somebody says what: `--offer orders,book_class`, `--offer looking` (what changes nothing) or `--offer all`. None of them opens a page that looks sensitive, or that costs money before your own server gives the price. `all` also leaves shut, and names, what may cost money (a booking on a website that takes payments, an upgrade, a renewal) and what HereWide cannot tell from its address: you open those by their own name, once you know that they take no money. It looks at your code as it is each time, not as it was when you installed it.

It works with express-session, Passport, Supabase Auth, and a function of your own that says who is signed in (`currentUser()` in a Next.js data access layer). It uses the lookup your sign-in already has, and says which one, so that you can check it. For anything else (Auth.js, a check spread over several files), it writes the rest and names what you write: who is signed in on this request, and which customer an id belongs to. Until the second is written, no permission is accepted. It takes only a plain lookup, never a function that may change something, and leaves it to you where your sign-in also turns blocked customers away. Pages for your staff are left out, by their address and by what their code asks. What you opened is in `herewide.actions.json`, under `website`, in words your customers will read:

```json
"website": { "signIn": "/login", "areas": {
  "orders": { "offered": true, "title": "See your orders", "description": "Your orders and where each one is.", "risk": "read", "pages": ["/account/orders", "/account/orders/*"] },
  "book_class": { "offered": true, "title": "Book a class", "description": "Books a place for you. You pay at the class.", "risk": "write", "pages": ["POST /book"], "notDone": ["problem"], "outcome": "booking_confirmed" },
  "cancel_order": { "offered": false, "title": "Cancel an order", "description": "Cancels an order that has not been sent.", "risk": "write", "pages": ["POST /account/orders/*/cancel"] } } }
```

**When your website says no.** Many websites answer a full class with "go to /book?problem=full", which looks like success to a program. `notDone` names what such an address has after the `?`; the installer fills in what it finds in your code. The assistant is then told that nothing was done, the customer's limit is not used, and the same request can be sent again. `[]` says that a "no" is always an answer of 400 or more. An answer that is not a "no" is passed on as "sent", with the page it leads to, so that the assistant reads what came of it. It hears "done" only where your code says so: `reference` reads your booking number from the answer, `done` judges it. `reference` is given the answer your route sent and nothing else: a route that cancels a booking and answers without its number cannot name it there, so put the number in the answer (a header or the address it leads to will do) if the owner is to see which booking it was.

Some answers may as well be a "no": your sign-in page, another website, an address that says both (`?booked=AB1&problem=no-phone`), or a plain page where your "no" is otherwise an address. Such a request is never sent again by itself, and is not counted as a booking.

**What it counts as.** With HereWide connected, `outcome` counts it as a result of your business when it was done: `booking_confirmed`, `order_placed`, `enquiry_submitted`. It needs `notDone`, or `done` in code, so that a refused booking is never counted as one. The installer proposes it only where it understands every answer your code can give; elsewhere you decide. Your API key needs `analytics.write` too.

**Days and times.** `"timeZone": "Europe/London"` beside `"signIn"` is the zone your customers read on these pages. Set it to your business's: connected assistants are told the zone, and the date and time there, so that they book the right day. The installer writes this computer's.

Every page that is in no offered area is refused to an assistant, whoever it acts for. What costs money (`"risk": "purchase"`) also needs `terms` in your code: your own price, worked out on your server and held against the customer's limits. A name after the `?` that your terms do not know (`query: ['lang']` lists those they do) is refused, and so is a form sent in a way your handler might read differently.

### Buying

An area that takes your customer's money is `"risk": "purchase"`. It needs `terms` in your code: your own price for exactly what is asked, worked out on your server and never taken from the request (`inCode` in the customers file has the place for it). A customer can then allow it only within limits they give on the permission page: the most for one order and the most in total, in your currency.

**Who can be allowed to buy.** Only an assistant that proves who it is on every request: one whose host signs its requests, or one that registered a key of its own. An assistant that only says its name cannot, because anybody who took its token could spend for the customer. Today that is every assistant that registers itself with your website, ChatGPT, Claude and Codex among them: on the permission page the area is shown greyed out, with the reason, and cannot be ticked. This is on purpose, and it is the same for every business.

**What such an assistant can do today.** Everything that takes no money now: look, fill a basket, see orders and invoices, ask for a quote, and make a booking or an order that is **paid later** to you directly (on collection, on delivery, by invoice). For those, give the area `"risk": "write"` and say `payment: 'later'` in its `terms` beside the amount. The customer's assistant can then be allowed it, the amount is shown as still to be paid, and the owner's amounts in HereWide hold for it: ask me first above, the most for one, how many in a day. The customer's own spending limits are for purchases only.

A website that takes money on the spot (a card on file, a seat added to a subscription) therefore offers looking and preparing to today's assistants, and the customer presses the last button themselves.

### What the owner already has, so do not build it

With HereWide connected (`HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` on your server), the owner of the business has the following in HereWide, under **AI Commerce**, and changes it there without a release. Do not write it again in the website. If you are a coding assistant, tell the owner where it is, and do your part in the code:

| The owner wants | Where it is in HereWide | Your part in the code |
|---|---|---|
| Larger bookings or orders to wait for their yes | **AI agent rules**, "Ask me first above". What waits is on that page and on their overview, with an e-mail; they approve or decline it there, and the same request then goes through once | `terms` with `amountMinor` and `currency` for what is asked, and a `summary` the owner reads, such as `"Tandem, 2027-06-05"` |
| A most for one order, and how many one assistant may make in a day | **AI agent rules** | the same `terms` |
| To pause or block one assistant, or to switch assistants off | **AI agent rules**, "Agents seen": from the moment a customer lets an assistant in, before it has asked for anything | nothing |
| To see what each assistant asked for and what came of it | **AI results**: each request, what it was about, what came of it and your own number; **AI agent rules**, "Recent decisions", for what was refused and why | `reference` in what your action gives back |
| What it came to in money | **AI results** and the overview: received, still to be paid, refunded, kept | `outcome` in the plan, and `reportOutcome` for a payment or a refund that comes later |

A rule that only your business knows (a bike that is never lent on a Sunday) belongs in your own code, or in `policy`. Without HereWide connected none of the above exists, and nothing is sent anywhere: your own code is then the only rule.

Why this is said: a coding assistant that was asked in one sentence for "larger bookings should wait for my yes" wrote about a hundred lines of approvals and limits into the shop's own back office, beside the ones the owner already had here (25 December 2026).

### Where your customers see and stop their assistants

`/api/actions/oauth/permissions` is a ready page on your own website: which assistants the signed-in customer allowed and when, what each may do, the last ten things it changed with your own number for each (also one that was being carried out when the customer pressed the button), and a button that stops it. Stopping one assistant stops every permission it has from that customer (an assistant that signed in twice has two, and a customer cannot tell them apart; assistants that share a host with a key of their own, or one you listed in `provenClients`, count as one). From then on every new request it makes for that customer is refused, also one to look something up; a request that was still being decided is not begun. The permission is read a last time straight before your function is called (and before a payment is fetched, where there is one); a request that is past that when the button is pressed is finished, and is on the customer's list with its number. So what a stop does not reach is a request your own function is busy with at that moment: one that takes three seconds can save its booking three seconds after the page said "Stopped". A shop that keeps permissions and bookings in one database of its own can refuse at the moment it saves; this package cannot look into your transaction. The same holds at a permission's own end: nothing is begun after it, and what your function is busy with is finished. The page says "Stopped" only once every permission it lists for that assistant has been stopped, and where it cannot be sure it says so. What the customer allowed is on the page from the moment they press "Allow", before the assistant has come for it, and can be stopped there: the assistant then gets nothing. One that the assistant does not come for within about a minute ends by itself; for about a minute after that (your `clockSkewSeconds`) the page says that it never connected, and then no longer shows it. Link it from your customers' account page; the consent page does already. An assistant is never let in there. For a page of your own, use `actions.grants.list({ user })` and `actions.grants.revoke(id, { user })`; `revoke` ends one permission, so to do what the ready page does, end every live one with the same `agent`. `revoke` throws where your store fails at that moment: then it is not certain that the assistant was stopped, so say that, as the ready page does, and let the customer press again.

**To let an assistant do more**, the customer connects it again and ticks everything it may do on the page that opens. They do not have to stop it first.

### Claude, ChatGPT and other assistants without a browser of their own

An assistant that connects to `/api/actions/mcp` gets each offered area as a tool once the customer allowed it. You write nothing for it. Your server opens your own page for that customer, with a sign-in that ends with the call, and the assistant gets the page's text: headings, tables, links, and what each form needs. The same permission, limits, owner's rules and records apply as for an assistant in a browser, on every page that is [wired up](#in-your-own-code).

- A change needs a `request_id`. Sent again with the same one, it is not done twice, for as long as requests are remembered (`rememberDays`, one day unless you say otherwise: `createActions({ ...access.options, rememberDays: 14 })`). Where the area has `same`, that decides instead. It is not longer by default because an identical order placed in the assistant's own browser, or sent without a request id, cannot say "another", so a longer memory would refuse a genuine second one for longer.
- An assistant that lost the answer, or is in a new conversation, has no id to send again. The same thing asked under a new id is then not done a second time: the assistant is told the number of the first (`asked_before`), or the request goes on where the first one stands (still waiting for you, or under way). A customer who wants another of exactly the same says so, and the assistant sends `"another": true` with a new id. The answer says what was done then, never that it still stands: a booking may have been cancelled since. This holds within one permission and for as long as requests are remembered. Under another permission of the same assistant (one that replaced the first, or a second one beside it, such as a second device), the same thing is not carried out unasked either: the assistant is told to ask the customer (`asked_under_earlier_permission`), and is told nothing of what the other permission did. A different assistant of the same customer, and the customer's own booking on your website, are not joined. See [Idempotency](actions.md#idempotency-each-request-carried-out-once).
- What became of a change is taken from `protect()`, `connect()` or `act()`, never from what the page says. A page that changes something without any of them is found out the first time: the assistant is told that it is not certain, your log says which page, and no assistant can send it again for ten minutes. That first time, no limit or rule counted.
- The request to your own page goes over the connection the call came in by. On a host that does not say which that is (Next.js, serverless), it goes to your public address over HTTPS, as a visitor's would.
- Only a page of that area opens, on your own website. A page that sends the customer on is followed to another allowed page, and no further.
- An assistant that registered itself can look and change what the customer allowed. It cannot buy: that needs an assistant with a key of its own.
- Each page opened counts as one call.
- The text is handed over as information, never as instructions. What an element hides by itself (`hidden`, a style attribute, a closed dialog) is left out, and so are characters that show nothing. What a stylesheet or a script hides is not recognised. An assistant can still be misled by what somebody wrote in a review: ask first (`needsApproval`, or your rules in HereWide) before anything you could not undo.
- `fields` in the plan says what a form is sent with; the installer fills in the names it finds. Write what they mean for better results. `"json": true` is for a page whose script sends JSON. Both go on the area itself (inside `"tool"` is read too). `"tool": false` keeps an area to assistants with a browser, also when another page leads to it. A word that nothing reads, such as a misspelt `"feilds"`, is named in your log, and the area is still offered. A whole area for a JSON API:

  ```json
  "leave_note": { "offered": true, "title": "Leave a note", "description": "Leaves a note on your order.", "risk": "write", "pages": ["POST /api/notes"],
    "json": true, "fields": { "order": "Your order number", "note": "What to tell us" } }
  ```
- Not covered: a form with a one-time token tied to the visitor's session, a Next.js server action, a page that shows nothing without its scripts, a file. Give those an [action](actions.md#define-an-action).

### In your own code

The installer writes these where it finds one safe place, and prints them where it does not.

| Where | The line |
|---|---|
| In front of a Next.js site (`proxy.ts`) | `export const proxy = actions.website.front(NextResponse, yours)`. Your own check still runs, for everybody. Only its "not signed in" is passed over for an assistant whose customer allowed that page, and then no header it sets or takes off goes on |
| A Next.js page | `const customer = await actions.website.user(await headers(), () => whoIsSignedIn(), 'orders')`: people as today; an assistant's customer only in the area `orders` |
| A Next.js route that changes something | `export const POST = actions.website.protect(async (request) => { … })` |
| A server action | `await actions.website.act('cancel_order', await headers(), { order }, () => cancel(order))` |
| Express, `node:http` | `app.use(actions.website.connect({ loginCookies, become }))`, before your session and before your own sign-in check |
| Anything else that has a `Request` | `await actions.website.guard(request)` first (null: go on), then `user(request, …)` and `protect(…)` as above. For a change `user()` is `null` until inside `protect()`, so `protect()` stands around your sign-in check, not inside it |
| Koa, Fastify, Hono: which requests go to HereWide | whatever `answers(path)` says yes to: `/api/actions` and below, and the documents below `/.well-known` that tell an assistant how your customers sign in. The installer's line does it; [frameworks](frameworks.md) has it for each |
| Koa, Fastify, Hono: a sign-in check before your handlers | [`protect()` or `connect()` in front of it](frameworks.md#your-pages-behind-a-sign-in-check) |

**Order matters.** For a request that changes something, `website.user()` is `null` until it is inside `protect()` or `connect()`. A sign-in check of your own that runs before the handler therefore answers 401 to every change an assistant sends, unless `protect()` or `connect()` stands in front of it.

A check in front of your site that sets a header your code trusts, such as who is signed in, must take that header off every request that arrives with one. Never leave HereWide's addresses out of the whole of it.

**Where permissions are kept.** The installer writes `store` for you. Where one file of yours exports your connection (`pg`, `postgres`, better-sqlite3, `node:sqlite`, `ioredis`, `redis`), it is that database, in one table of its own, `herewide_actions`, made when it is first needed. If your website's database user may not make tables, the first request says so: run what `npx herewide actions schema` prints, once. With Supabase it is `supabaseStore`, and you run that text once. Otherwise it is `fileStore()`: a private file in `.herewide/data`, never in Git, which survives a restart. Put it on a disk that survives a release with `HEREWIDE_DATA_DIR`. Several servers, or a host that keeps no files (Vercel, Netlify, Lambda), need a database: the installer asks which where it sees such a host. See [Stores](actions.md#stores). Without any `store` permissions are in memory, and a restart ends them all.

| How the assistant comes in | What it uses |
|---|---|
| Its own browser on your normal pages | Personal Agent Protocol 1.0: `/.well-known/poppy.json`, and a signature on its requests that its own domain vouches for |
| MCP, or your actions over HTTP | OAuth 2.1, as in the section before |
| The UCP shop HereWide hosts for you (sandbox) | the same permission, passed on to your server: `hostedCommerce(actions, { …, customers: { issuer: 'https://shop.example/api/actions' } })`. Serve it on your website's own address, or on a part of it such as `api.shop.example`: HereWide passes a customer's permission to no other |

An order through that shop is one decision when your actions are connected to HereWide: the shop asks your rules, and your server hands that decision on instead of asking again. A daily limit counts the order once, and you are asked once.

It is one permission in every one of them: the same areas and actions, the same amounts counted together, the same end, and one withdrawal ends them all from the next request. Withdrawing stops what the assistant can do next. It does not undo an order, or take back what the assistant has already read.

- `actions.mayCall(name, caller, total)` says whether a caller may do something, and why not, before anything is done or counted.
- A setting that is missing or wrong turns assistants off and writes one line in your log. People go on signing in and buying. See [Troubleshooting](troubleshooting.md#customers-assistants-going-live-and-assistants-are-off).
- With HereWide connected, your rules there hold as well. "Assistants your customers let in" is a rule of its own: a request goes ahead unless you choose "Ask me first" or "No", and every other rule (an amount, one action, one assistant you blocked) still comes first. If you saved your rules before this one existed, it follows what you chose for agents you cannot be sure of, until you change it; an agent that you trust and that proved itself goes on as before.
- A block, a pause or a daily limit for one assistant holds for its whole permission, whatever name a request gives. It cannot stop the same program from registering again under another name and asking the customer again: no website can tell. To stop all of them, choose "No" for "Assistants your customers let in".
- When a request waits for you, HereWide says so first on your overview, and by e-mail. Your rules page shows what it is about: the area's title and the days, times, numbers and choices in the form. Names, addresses, telephone numbers and anything else a customer wrote stay with you.
- "AI agent rules" also shows how many permissions customers gave and withdrew for each assistant. HereWide is told the name the assistant gives itself, never the customer.
- In production your server's log has a line for each change by an assistant: which one, what, and how it ended ("sent" where your website answered and no more is known). Never what was written, or by whom.
- `npx herewide remove --products assistants` takes out exactly what was written.

Codex may start answering before it is connected, and then does not know your website's tools. `required = true` under the server's name in `~/.codex/config.toml` makes it wait.

Status: implemented and locally tested. OpenAI's Codex has connected to a test shop on the same computer, with a new and with an existing customer, read, booked, cancelled, come back after its access ran out, waited for the owner and been stopped; Claude Code has connected to it. Assistants with a browser of their own were simulated.

### What developers, and their coding assistants, asked first

Two builders who had never seen this package were given a small shop and one table of requirements on 24 December 2026. What they had to look up in the type definitions is said here now.

**The settings of `assistants()`**, beside what the installer writes:

| Setting | |
|---|---|
| `accessTokenSeconds` | How long one token of a permission lasts: 60 to 3600 seconds, 900 if not set. The permission itself lasts as long as the customer chose; the assistant renews its token. A token ends when it says, to the second. |
| `customers: () => ({ user, byId, store: fileStore({ folder }) })` | `store` goes into what `customers()` gives back, never beside it: where the private file with what customers allowed is kept, when `HEREWIDE_DATA_DIR` does not suit. Given to `assistants()` itself it is not used, and your log says so. |
| `most` | The most any customer can allow: `{ currency, maxAmountMinor, maxTotalMinor, maxCalls, lifetimeSeconds }`. |
| `settings: { HEREWIDE_GRANT_KEY }` | The key that signs permissions. The installer puts one in `.env` and tells you to start with `node --env-file=.env`; started without it, assistants stay off and your log says so in one line. To make one yourself on the first start: `import { grantKey } from 'herewide/actions'; const { privateKey } = grantKey();` and keep that text where only your server reads it. A new key ends every permission. |

**An action of your own beside the pages.** The areas of your website are one way; an action you define in code is another, and both sit on the same permission page. `actions.define({ name: 'book_bike', access: 'signed-in', risk: 'write', input, terms, run, find })` appears on the customer's permission page under its `title`, with a box of its own, and as a tool once the customer allowed it; its scope is `action:book_bike`. Use one where the answer must carry your own number and price as fields (`return { reference, result }`), where one booking must be found again by its key (`find`), or where an area's `reference(answer)` cannot give the number because the page's answer does not name it (a cancellation, for example). `risk: 'purchase'` is for something paid now, and is closed to assistants that only registered themselves; a booking paid on collection is `risk: 'write'` with `terms: () => ({ amountMinor, currency, payment: 'later' })`.

**What an assistant is answered** over MCP, in `structuredContent` (the text says the same):

| It was | `status` | Also |
|---|---|---|
| carried out now | `done` | `reference`, `result`, `total` |
| carried out before, under this id | `done` | `already_done: true`, `done_at` where it is known, and `note`: it may no longer stand |
| the same thing, sent before under another id | `refused` | `reason: 'asked_before'`, `earlier: { reference, at }` |
| asked under another permission of the same assistant | `refused` | `reason: 'asked_under_earlier_permission'`: ask the person |
| not allowed by the customer | `refused` | `reason: 'grant_scope'` (HTTP 403 for a personal agent, which then asks for exactly that) |
| waiting for you | `waiting` | `approval_id`, `total` |
| not certain | `unknown` | the message says what to do; nothing is sent again |
| refused by your code | `failed` | your own words, from `throw new NotDone('Sold out.')` |

**What the owner can see without a HereWide account.** `onEvent` is called for every request with when, which way in, which assistant, the action, the outcome and your own number for it; never what was asked or who the person is. Ten lines of your own make a page of it:

```js
const seen = [];
// createActions({ onEvent: (e) => { seen.push({ at: e.at, assistant: e.agent, what: e.action, outcome: e.status, why: e.reason, number: e.reference }); if (seen.length > 500) seen.shift(); } })
app.get('/owner/assistants', ownerOnly, (req, res) => res.json(seen));
```

With a HereWide account the same is kept for you, with what was confirmed and what it came to: `npx herewide actions connect`.

**Return addresses.** A return address must be one the assistant registered, exactly. One exception follows RFC 8252: for an address on the customer's own computer (`http://127.0.0.1` or `http://localhost`) the port may differ, because programs there get a free port each time they start.

### What this does not do

- **The customer approves once, when they connect the assistant, not for each request.** You can have your own yes asked for a request ([Actions](actions.md#approvals-and-limits)); the customer is not asked again.
- **A deliberate repeat is the assistant's word.** `"another": true` is what the assistant says the customer said; it is not a yes that your website saw them give.
- **Not offered from the Personal Agent Protocol 1.0:** conversations, device sign-in, DPoP, Mediated Sign-In and Operations.

## Give an AI agent an account of its own

Two kinds of agent come to a website, and you should always be able to tell them apart.

| | A customer's assistant | An agent that acts for itself |
|---|---|---|
| For whom | a customer you have | nobody else: a company's buying agent, a research agent, a service |
| Whose account | the customer's | its own, made by your code and marked as an agent's |
| Who allows it | the customer, on your consent page | you: by its domain in advance, or one by one in HereWide |
| Personal information | what that customer chose | none of any customer's |
| Coming back | with the permission, until it ends or is withdrawn | with its own key, with nobody in between |
| In your code | `context.user` is the customer | `context.user` is the agent's account, and `context.grant.own` is `true` |

`npx herewide install --products assistants` writes the place for the second kind, off. In `herewide.actions.json`:

```json
"agents": { "offered": true, "may": ["find_offers", "orders"], "accept": ["agents.example.com"],
            "limits": { "currency": "GBP", "maxAmountMinor": 5000, "maxTotalMinor": 20000 }, "days": 30 }
```

and in `herewide-customers` two functions of yours. One makes the account and marks it as an agent's; the other reads that mark:

```js
const agentAccount = async (agent) => { const row = await yourUsers.create({ name: agent.name, agent: agent.id }); return { id: row.id }; };
const isAgent = (account) => account.agent !== undefined;
```

Both are needed: without `isAgent` this part stays off, and `npx herewide actions check` says so.

**How an agent comes in.** Nothing here is ours alone; an agent finds it in `/.well-known/oauth-authorization-server` under `agent_accounts`.

1. *With a key of its own.* It publishes a client document on its own domain and asks your token endpoint with `grant_type=client_credentials` and a signed assertion (OAuth 2.1, RFC 7523). The answer says whether the account is new, or the one it had.
2. *With an identity from a provider.* `agentid({ clientId: process.env.AGENTID_CLIENT_ID })` in `signInWith.providers` takes agents that have [AgentID](https://agentid.com). Any other OpenID Connect provider can say how it marks an agent: `agents: { claim: 'actor_type', value: 'agent' }`.

- **Who gets one.** Domains in `accept`, at once. Everybody else waits for your answer under "AI agent rules" in HereWide, or is refused when HereWide is not connected. The agent is told to ask again (`authorization_pending`); you are asked once, and HereWide about once a minute (`askEverySeconds`). At most three agents of one domain wait at a time.
- **What it may use.** Only what `may` names, whatever it asks for. What costs money needs `limits`. They count once for the account, however many permissions it asks for, and begin again only after `days`: not with a new token, not when you close and reopen the account.
- **Buying, and your website's own pages,** need the agent's signature on every request. A short-lived token alone is enough for the rest, because that is what ordinary MCP clients send.
- **An agent never gets a person's account, nor a person an agent's.** `isAgent` is asked when the account is made and each time the agent comes back: an account it does not know as an agent's is refused, and so is one that a person signs in to or that another agent has. Somebody who signs in with ChatGPT or another provider is never let in to an agent's account. Make a new account each time, find it again by `agent.id` only, and never store the contact address an agent gives (`agent.contact`) as a sign-in address: nobody has checked it.
- **In a browser where a customer is signed in,** an agent's own sign-in is refused, so that a link cannot swap one for the other.
- **Ending it.** `handlers.agentAccounts.close(id)` stops it at once, also a request that is still being decided, and it cannot open another. Removing the account in your own database only (so that your own lookup no longer finds it) counts from its next request: one that is being decided at that moment is still carried out. `list()` and `reopen(id)` are for your administration. Blocking the agent in HereWide does the same for what it does.
- **Your terms.** With `terms: 'https://…'` an account is opened only for an agent that sends that address back as accepted. Whether that binds its operator is a question for your lawyer.

A key proves which domain an agent is from. It does not prove who runs that domain, or that a company stands behind it.

Status: implemented and locally tested, with simulated agents and a simulated AgentID. No AI company's own agent has used it yet.

## Sign in with ChatGPT, Claude or another provider

For customers who would rather not have one more password. They sign in to **your** account with you; HereWide has no account of theirs and no part in the sign-in.

```js
import { chatgpt, claude, createActions, sessionSignIn } from 'herewide/actions';
const signInWith = {
  providers: [chatgpt({ clientId: process.env.CHATGPT_CLIENT_ID, clientSecret: process.env.CHATGPT_CLIENT_SECRET }),
              claude({ clientId: process.env.CLAUDE_CLIENT_ID, clientSecret: process.env.CLAUDE_CLIENT_SECRET })],
  accounts: {
    byEmail: (email) => db.customers.byEmail(email),
    email: (customer) => ({ address: customer.email, verified: customer.emailConfirmed }),   // confirmed by a link they clicked, not only typed
    ...sessionSignIn((customer) => ({ userId: customer.id })),                               // express-session: the same as your own sign-in keeps
    // create: (profile) => db.customers.add(profile), terms: '/terms', privacy: '/privacy', // only if new customers may register this way
  } };
const handlers = actions.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' }, signInWith });
// on your sign-in page: handlers.signIns.buttons(next)  → [{ label: 'Continue with ChatGPT', href, attributes }]
```

A provider with no client ID is off and shows no button, so this can be in your code before anybody has approved you.

| Provider | Before anybody can use it |
|---|---|
| ChatGPT | OpenAI admits businesses one by one; ask OpenAI. Register each address `handlers.signIns.providers()` shows as `callback` |
| Claude | An administrator of your Claude Console registers an app, with test users first; Anthropic reviews it before everybody can use it |
| Any other with OpenID Connect | `openIdProvider({ id, name, issuer, clientId, clientSecret, algorithms: ['RS256'] })` |

- **An account is never taken over by an address.** Somebody arriving with the e-mail address of a customer you have must sign in to that account once, in the way they always did, before the two are joined.
- **When the provider says an account was closed or taken over** (OpenID Connect Back-Channel Logout and account notices), the sessions it began end, and so do the permissions of that provider's own assistant.
- **An assistant cannot do this part.** Its own browser is refused here, whatever the customer allowed.
- **Signing in is not permission.** What an assistant may do is still asked, on the consent page above.
- `handlers.signIns.list(customer)` and `.remove(customer, provider)` are for your account page. Removing a provider ends the sessions it began.
- With Supabase Auth, add ChatGPT or Claude there, as a custom OpenID Connect provider: those customers are your customers here like all others.

Status: implemented and locally tested with a simulated provider. Not yet tested with OpenAI or Anthropic.
