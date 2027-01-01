# Add Actions to an app you already have

Let AI agents use what your app already does, through the routes it already has. Nothing is offered until you say so, and nothing is sent anywhere. No AI is involved: the same code always gives the same result.

```bash
npx herewide@next actions init --dry-run   # what it found, and exactly which files and lines it would change
npm install herewide@next             # the normal version on npm, 0.2.0, has no `actions` command
npx herewide actions init             # writes it
npx herewide actions check            # what is offered, what is missing, what your code defines, and what the running app answers (--url <address>)
# start your app as usual, then:
npx herewide actions try http://localhost:3000/api/actions
```

Your site is not written in JavaScript? See [Actions for a site in any language](any-language.md).

In most apps you write no code. You review one file, `herewide.actions.json`. Deploy it (and your OpenAPI file, if the plan names one) with your build: without it the actions are off, your website starts, and one line in its log says why. That holds for files written by this version; after upgrading, run `npx herewide actions init` once.

## What `init` finds

It reads your files, and runs or imports nothing:

- your framework: Next.js (App Router or Pages Router), SvelteKit, Nuxt, Astro, Express, Fastify, Hono, Koa or a plain `node:http` server; TypeScript or JavaScript; your package manager;
- your routes, with method and path: Next.js `route.ts` exports and `pages/api`, SvelteKit `+server.ts`, Nuxt `server/api` and `server/routes`, Astro endpoints, and `app.get(…)`, `router.post(…)`, `router.route(…)`, Fastify `route({ … })`, including routers mounted with `app.use('/api', router)`;
- an OpenAPI 3 description in JSON (`openapi.json`, `swagger.json` …). When there is one, it is used instead of the routes, because it says exactly what each operation takes and answers. YAML and Swagger 2.0: convert them to OpenAPI 3 JSON first.

It does not read the routes of NestJS, React Router and Remix yet: it says so, writes nothing and names [the way that works](frameworks.md#nestjs-react-router-and-remix).

Each route is a **read** (GET, HEAD) or a **change** (anything else). A route whose path or file looks sensitive (admin, sign-in, passwords and keys, payments, refunds, deletion, users and orders, exports, webhooks, uploads) is never suggested for everybody.

Finding an operation is not permission to offer it, and a GET is not public because it is a GET. A read is suggested for everybody only when nothing shows that your app protects it:

- **OpenAPI**: its `security` is read as the specification says: the operation's own, else the global one. `security: []` means anybody; `{}` among the alternatives means sign-in is optional. Anything that requires a credential (API key, bearer or basic auth, OAuth 2, OpenID Connect, mutual TLS), or a declaration that cannot be read, is offered to nobody, and `init` says why: `requires bearer auth (bearerAuth) in your OpenAPI`.
- **Routes in code**: a handler that reads who is signed in (`req.user`, `auth()`, `getServerSession`, an `Authorization` header …), route middleware such as `requireAuth`, a router mounted behind sign-in (`app.use('/account', requireAuth, router)`), everything after `app.use(authenticate)`, and Next.js `middleware.ts` (or `proxy.ts`) that checks sign-in for the paths its matcher covers. In SvelteKit, Nuxt and Astro: `locals.user` or `locals.session`, and a server hook or middleware that turns people away.

## What `init` writes

| File | What it is |
|---|---|
| `herewide.actions.json` | The proposal. Yours to edit. |
| `herewide-actions.ts` (or `.mjs`) | Reads the proposal and serves it. Blocks marked `herewide:generated` are rewritten by `init` only while they are, word for word, as it wrote them (each ends with a short fingerprint of its own text). One in which anything was changed, added, commented out or taken away is left as it is, and `init` prints what it would have written there. Everything else is yours. |
| One line to serve it | Next.js App Router: `app/api/actions/[[...path]]/route.ts`. Pages Router: `pages/api/actions/[[...path]].ts`. Express: `app.use(herewideActions)` straight after `express()`. SvelteKit: `src/routes/api/actions/[...path]/+server.ts`. Nuxt: two files in `server/routes/api/actions/`. Astro: `src/pages/api/actions/[...path].ts` (needs a server adapter in production, and `init` says so when there is none). Koa, Fastify (`onRequest` hook), Hono (`app.use`) and `node:http` (`createServer(withActions(app))`): one line each, plus its import. Each line ends in `// herewide:actions`. |

On Koa, Fastify and Hono the line hands over what `answers(path)` says yes to: `/api/actions` and below, and the documents below `/.well-known` that tell an assistant how your customers sign in. For customers' assistants your session has to come first as well: [by hand](frameworks.md#koa-fastify-and-hono-by-hand).

Where there is no single safe place for that line (two apps in one project, a handler written inline, or an app made in a chain over several lines), `init` changes no server file and prints the two lines to add yourself. Its last line then says how many things are left to do by hand.

If your website has routes of its own at `/api/actions` or below it, `init` writes nothing, names them and ends with 1: HereWide's would answer instead of them. See [At another address](frameworks.md#at-another-address).

Before a `.js`, `.mjs` or `.cjs` file of yours is changed, by `init`, by `install --products assistants` or when either is taken out, Node is asked whether it can still read the new text (`node --check`, on a copy in a folder `.herewide` beside the file, deleted at once). If it could read the old text and cannot read the new one, nothing is written: the command says so, shows the lines and ends with 1. TypeScript files are not checked.

Tested: Express, Next.js App Router and `node:http` by running real apps; Next.js Pages Router, Fastify, Hono and Koa on example files only.

`init` also reads the port your website listens on. Where it finds none it says that the address is a guess: write yours as `apiBaseUrl` in `herewide.actions.json`.

## Review the proposal

```json
"getMenu": {
  "method": "GET", "path": "/api/menu", "from": "app/api/menu/route.ts:4",
  "access": "public", "risk": "read", "name": "get_menu",
  "description": "Today's menu with prices in pence; ?diet=vegan for vegan items only.",
  "input": { "diet": { "type": "string" } }
},
"postOrders": {
  "method": "POST", "path": "/api/orders", "from": "app/api/orders/route.ts:2",
  "access": null, "risk": "write", "name": "post_orders",
  "description": "Orders an item for collection.",
  "input": { "item": { "type": "string" }, "quantity": { "type": "integer" } },
  "sensitive": ["personal data"]
}
```

- `access`: `"public"` (anybody), `"verified-agent"` (an agent that proves who it is; a good start for changes), `"signed-in"` (your own customers; add `user` to `createActions`), or `null` (nobody). Only safe reads whose own code plainly answers JSON start as `"public"`; where `init` could not see that (a handler in another file, for example), a `note` says so.
- `risk`: a change is `"write"`, or `"purchase"`. A purchase also needs `terms` (your own price) in `inCode` in the actions file, because JSON cannot hold a function.
- `description`: what agents read to decide when to use it. An operation of your OpenAPI description that has neither `summary` nor `description` is offered to nobody until one of them says what it does. `init` takes the comment above your handler; otherwise write one.
- `input`: the fields besides the path's own `{names}`: query fields for a read, JSON body fields for a change. `init` fills in what your handler's code reads; check the types.
- `sensitive`: why it is not suggested for everybody. Empty it (`[]`) once you have checked the route.
- `security`: what your OpenAPI description says about sign-in for it. `check` reads the description itself, so editing this changes nothing.
- `exposeProtected`: what your API protects is offered only to `"signed-in"` people, and `apiHeaders` should then send that person's own credential (`(context) => …` with `context.user`), never one key for everybody. To offer it to anybody else, set `"exposeProtected": true`: your decision that they may see what your API protects. The same applies when your description declares no security at all but `apiHeaders` sends one fixed key for every caller: `init` then proposes such reads to nobody, and `check` refuses them offered beyond signed-in people without `exposeProtected`. At run time `fromOpenAPI` enforces the same: it refuses to start with such an operation offered beyond signed-in people without `exposeProtected`, and where sign-in is optional a caller who is not a person is sent as an anonymous request, without your credential.
- `review`: added by a later `init` for what it found since. Such an operation is offered to nobody until you decide; remove `review` once you have.

A route `init` could not find (built at run time, a catch-all) can be added by hand: give it `method`, `path`, `name`, `description`, `access` and `risk`.

## How a call reaches your route

The actions call your own routes over HTTP on the same server, at the port that server was given (`PORT`, which Next.js and most hosts set) or `apiBaseUrl` in the proposal; `API_BASE_URL` overrides both. So your middleware, validation and authentication run exactly as for a visitor. An agent's own headers and credentials are never passed on: a route sees an anonymous request, and an agent can get nothing an anonymous visitor could not. Only the declared fields are sent, the path cannot be left, and each try of one change carries the same `Idempotency-Key`.

If a route trusts requests from the server itself (`127.0.0.1`), do not offer it.

## Check, then try

`check` reads the files only. It refuses to go on while something must be put right (a sensitive route offered to everybody, an operation your OpenAPI protects offered beyond signed-in people without `exposeProtected`, a change without a risk, a purchase without terms, `signed-in` without a sign-in check), and lists what is still to configure: `SITE_HOSTS` and `API_BASE_URL` in production, and `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` once you connect to HereWide. `--verbose` lists every operation. The `Result:` line says whether the running app was seen, and the last line, `Next: …`, what to run now.

`try` asks your running app what agents see over REST, OpenAPI, MCP and WebMCP, calls one read the way an agent does (never a change), and ends with what is connected and what still needs configuring, including whether the HereWide script is on your home page (`--site-url` for another page). With `--verbose` and a project key it adds every `herewide doctor` check.

Both take `--json`, for a script or a coding assistant: [JSON output](cli-reference.md#json-output). `npx herewide status` puts it together at any time: installed, configured, reachable, seen working.

## Update and remove

Run `npx herewide actions init` again after you add routes or upgrade `herewide`. New routes and operations are added to the proposal offered to nobody, with a `review` note saying what `init` would suggest (a re-run never offers anything by itself); routes that are gone are marked `"missing"`; only the `herewide:generated` blocks are rewritten, and only those that are still, word for word, as `init` wrote them. A block is also left where writing it anew would bring in a name your file has already, or take away one your server may import. Your server file changes only when HereWide's own block gives what the new line needs. For whatever is left, `init` says which block it is and why, and prints what it would have written. Lines of HereWide's that somebody took out of your server file are not put back: `init` says so and prints them. Nothing you wrote is changed. If the `herewide` package in your website is older than the installer, or its version cannot be read, neither `init` nor `npx herewide install --products assistants` writes anything.

```bash
npx herewide actions remove     # or: npx herewide remove (takes out everything HereWide installed)
```

Every file `init` changed goes back byte for byte and every file it added is deleted, as recorded in `.herewide/install.json`. A file you have changed since is kept, and you are told. In a file of yours that you changed, only HereWide's own lines come out. One that a formatter split over several lines comes out whole. If something of yours stands in it, nothing is changed: `remove` names the file and the lines and ends with 1. Take the whole statement out by hand, then run it again.

More: [Actions](actions.md) (rules, approvals, purchases, UCP), [Command reference](cli-reference.md).
