# Actions in your framework

`actions.http('/api/actions')` returns four things, so one of them fits any server:

- `handler(request) → Response`: the web standard. Next.js, Hono, Bun, Deno and anything else that speaks `Request` and `Response` (Cloudflare Workers: [not yet](#cloudflare-workers)).
- `GET` and `POST`: the same, as Next.js route exports.
- `listener(req, res, next?)`: for Node's own servers (Express, Koa, `node:http`). It answers only what is its own and calls `next()` for everything else.
- `answers(path)`: whether a path is its own. For a framework that hands requests over by their path (Koa, Fastify, Hono): hand over what it says yes to, and nothing else.

What is its own is the route and everything below it and, **where your customers' assistants are on**, documents at the root of your website that tell an assistant how your customers sign in:

- `/.well-known/oauth-protected-resource/api/actions`: a caller that is refused over HTTP is sent here.
- `/.well-known/oauth-protected-resource/api/actions/mcp`: a refused MCP client is sent here.
- `/.well-known/oauth-authorization-server/api/actions`.
- With `personalAgents` (the installer turns it on), also `/.well-known/poppy.json` and `/.well-known/oauth-protected-resource`.

If they are not answered, no assistant finds your sign-in. `answers()` and `listener` know them. Anything else below `/.well-known` stays your own.

`herewide actions init` writes the right one for your project. By hand:

## Next.js (App Router)

```ts
// app/api/actions/[[...path]]/route.ts
import { actions } from '@/herewide-actions';
export const { GET, POST } = actions.http('/api/actions');
```

## SvelteKit

```ts
// src/routes/api/actions/[...path]/+server.ts
import { actions } from '../../../../herewide-actions';

const { handler } = actions.http('/api/actions');
export const GET = ({ request }: { request: Request }) => handler(request);
export const POST = GET;
```

Nuxt and Astro work the same way; `herewide actions init` writes their files. A site that is not JavaScript: [any language](any-language.md).

## NestJS, React Router and Remix

`herewide actions init` does not read the routes of these yet. It says so, writes nothing and names the way that works:

- **An OpenAPI description, saved as JSON in your project.** Then `npx herewide actions init --from openapi.json --dry-run`. NestJS can write its own: add `@nestjs/swagger` and save its document once:

  ```ts
  writeFileSync('openapi.json', JSON.stringify(SwaggerModule.createDocument(app, config)));
  ```

- **Actions defined in your code**, where there is no such description: [Actions](actions.md).

HereWide has not run either in a real project of these frameworks.

## Express

```js
app.use(actions.http('/api/actions').listener);   // also after express.json(): what it read is used
```

Where an action needs to know who is signed in, put it after your session: [a complete example with Passport](#passport-with-express-session-by-hand).

## Hono

```js
const { handler, answers } = actions.http('/api/actions');
app.use((c, next) => (answers(c.req.path) ? handler(c.req.raw) : next()));   // right after const app = new Hono()
```

## Koa

```js
const { listener, answers } = actions.http('/api/actions');
app.use((ctx, next) => (answers(ctx.path) ? ((ctx.respond = false), listener(ctx.req, ctx.res)) : next()));
```

Put it before your body parser and, where an action needs to know who is signed in, after your session ([by hand](#koa-fastify-and-hono-by-hand)).

## Fastify

```js
const { listener, answers } = actions.http('/api/actions');
app.addHook('onRequest', (request, reply, done) => {
  if (!answers(request.raw.url ?? '')) return done();
  reply.hijack();
  void listener(request.raw, reply.raw);
});
```

For your customers' assistants on these three, `user` has to read the framework's own session: [Koa, Fastify and Hono by hand](#koa-fastify-and-hono-by-hand).


## node:http

```js
const { listener } = actions.http('/api/actions');
createServer((req, res) => listener(req, res, () => yourApp(req, res))).listen(3000);
```

## Bun and Deno

```js
const { handler } = actions.http('/api/actions');
export default { fetch: handler };   // or, in your own fetch: answers(new URL(request.url).pathname) ? handler(request) : yours(request)
```

## At another address

`herewide actions init` serves the actions at `/api/actions` and has no option for another address. If your website has routes of its own there, it writes nothing. Write the actions file yourself then ([Actions](actions.md)), give `actions.http` the address you choose, and use it in the line for your framework above:

```js
app.use(actions.http('/api/assistant').listener);   // your own /api/actions goes on answering
```

Tell the other commands where it is: `npx herewide actions try http://localhost:3000/api/assistant`. HereWide has run this on Express. `npx herewide install --products assistants` knows `/api/actions` only.

## Cloudflare Workers

**Not working yet.** `herewide/actions` sends its requests with `redirect: 'error'`, which, as far as HereWide knows, Cloudflare's runtime does not accept: a Worker that is connected to HereWide, or keeps its requests in `supabaseStore`, answers every change with `unavailable` and carries nothing out. Use one of the servers on this page. HereWide has not run the library on Cloudflare itself.

## Koa, Fastify and Hono by hand

Since 25 December 2026 `actions.http()` also returns `answers(path)`, which says whether an address is one of its own, the documents below `/.well-known` included: the short lines above use it. The longer lines in this chapter were written and run before that. They hand the same addresses over by hand and still work; what they add is how `user` reads the signed-in customer from each framework's own session.

Two things decide where the lines go:

- **After your own session**, or nobody is ever signed in; and **before a body parser**, which would read what assistants send first.
- **Also for addresses outside `/api/actions`.** An assistant looks there to learn where your customer signs in, and gets no further when they answer 404: `/.well-known/oauth-protected-resource/api/actions`, the same with `/mcp` after it, and `/.well-known/oauth-authorization-server/api/actions`; if you add `personalAgents: {}`, also `/.well-known/poppy.json` and `/.well-known/oauth-protected-resource`. `listener` knows them and answers them itself, so give it every request. `handler` answers them when your router sends them there.

**What `user` is given.** Always a web `Request`: your visitor's headers and cookies, and nothing your framework worked out (no `ctx`, no `request.session`). To read what your framework knows:

- **With `listener`** (Express, Koa, Fastify, `node:http`): `nodeRequest(request)`, from `herewide/actions`, is Node's own request behind it. Express's `req` is that same object, so `req.session` and `req.user` are there. Koa's `ctx` and Fastify's `request` are other objects: put the customer on `ctx.req` or `request.raw` first, as below.
- **With `handler`** (Hono): `nodeRequest(request)` is `undefined`. `user` is given the same `Request` object that you gave `handler`, so a `WeakMap` can hold the customer for it, as below.

One file is the same for Koa and Fastify. `findCustomer` and `ordersOf` are your own code:

```js
// herewide-actions.js
import { createActions, fileStore, nodeRequest, siteAddress } from 'herewide/actions';
import { findCustomer, ordersOf } from './your-code.js';

// Your website's address as assistants reach it, from SITE_HOSTS, the setting HereWide uses everywhere: https and its first name; http for a name of
// this computer (localhost:3000), so a production build can be tried here; while you develop and it is not set, this computer at your port.
const site = siteAddress({ apiBaseUrl: `http://localhost:${process.env.PORT ?? 3000}` });

export const actions = createActions({
  standalone: true,   // take this out once HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set
  business: { name: 'Your business' },
  store: fileStore(),
  user: (request) => nodeRequest(request)?.customer ?? null,   // put there by the lines below
  grants: { audience: `${site}/api/actions`, signingKey: process.env.HEREWIDE_GRANT_KEY, user: (id) => findCustomer(id) },
});

actions.define({
  name: 'my_orders', title: 'See your orders', description: 'Lists the orders of the customer who is signed in.',
  risk: 'read', access: 'signed-in', input: {},
  run: async (_input, { user }) => ({ result: await ordersOf(user.id) }),
});

export const { handler, listener } = actions.http('/api/actions', {
  hosts: (process.env.SITE_HOSTS ?? new URL(site).host).split(',').map((name) => name.trim()).filter(Boolean),   // every name your website answers to
  authorizationServer: { signIn: '/login?next={return}', name: 'Your business' },
});
```

- `HEREWIDE_GRANT_KEY` comes from `npx herewide actions key --print`, and `SITE_HOSTS` is your website's names on the server where it runs (`shop.example,www.shop.example`). In production without `SITE_HOSTS`, `site` is empty. **This file has no "off" of its own**: without either of them `createActions` throws and your server does not start. The files the installer writes catch that, switch the assistants off and say why in the log; do the same here if your website must start whatever is missing: make the actions inside `try`, and in `catch` write one line and serve nothing for `/api/actions`.
- `findCustomer(id)` gives an object with an `id`, or `null` for an account you closed. Leave out staff and owner accounts: an assistant would get what they may see.
- Your sign-in page has to send the customer on to `next` afterwards, and only when it is an address on your own website. "Starts with `/`" is not that test: a browser reads `/\evil.example` and `//evil.example` as another website. Ask the address itself, on the name the customer is on, and never let it stop your sign-in:

  ```js
  // After a sign-in that succeeded. `next` is what came with it; `host` is the Host header of this request (the name the customer is on).
  function backTo(next, host) {
    try {
      const here = new URL(`http://${host}`).host;   // the name as an address writes it: in small letters, without ":80"
      const to = new URL(String(next ?? '/'), `http://${here}`);
      return to.host === here && !to.pathname.startsWith('//') ? to.pathname + to.search : '/';
    } catch { return '/'; }
  }
  redirect(backTo(next, request.headers.host));
  ```

  It answers a place on the same name the customer signed in on, or your front page. Three things it is careful about, each found by somebody following an earlier form of this: a path can itself begin with two slashes (`/.//evil.example` is on your website as an address, and its path is `//evil.example`); an address that cannot be read at all (`//`) must not end the sign-in with an error; and a customer on `www.` stays on `www.`, where their sign-in cookie is, whichever of your names comes first in `SITE_HOSTS`.
- CommonJS, as many Fastify sites are: name the file `herewide-actions.mjs` and use `require('./herewide-actions.mjs')`, or see [CommonJS](#typescript-compiled-to-commonjs).

These lines are for actions. An assistant's own browser on your pages (`website` areas) needs more: [In your own code](customers-assistants.md#in-your-own-code), and, where your server asks who is signed in before the handler, [the next section](#your-pages-behind-a-sign-in-check).

NestJS on its default Express server takes `listener` as [Express](#express) does, and a plain server as [node:http](#nodehttp) does; `user` reads `nodeRequest(request)` in both. HereWide has not run these lines on NestJS.

### Koa

```js
// app.js: after app.use(session(…)), before bodyParser()
import { listener } from './herewide-actions.js';

app.use(async (ctx, next) => {
  ctx.req.customer = ctx.session.userId ? await findCustomer(ctx.session.userId) : null;
  let mine = true, failed;
  await listener(ctx.req, ctx.res, (error) => { mine = false; failed = error; });
  if (failed) throw failed;
  if (!mine) return next();
  ctx.respond = false;   // answered already
});
```

**Run on a made-up site** (25 December 2026): a Koa 3 website with `koa-session`. A simulated assistant found the sign-in from the website's own addresses and registered, the customer allowed it, it read that customer's enquiries over MCP, and the website's own pages and its own 404 went on as before. With koa-session's `rolling: true` it works as well, but your log gets `ERR_HTTP_HEADERS_SENT` for these addresses and such a request does not prolong the session: koa-session saves after the answer has gone out.

### Fastify

```js
// app.js: after app.register() of your cookies and your session, before your routes
const { listener } = require('./herewide-actions.mjs');

app.after(() => {
  app.addHook('onRequest', async (request, reply) => {
    const id = request.session?.userId;   // @fastify/session; with a session of your own, ask it here
    request.raw.customer = id ? await findCustomer(id) : null;
    let mine = true, failed;
    await listener(request.raw, reply.raw, (error) => { mine = false; failed = error; });
    if (failed) throw failed;
    if (mine) return reply.hijack();   // answered already
  });
});
```

**Run on a made-up site** (25 December 2026): a Fastify 5 website in CommonJS. A simulated assistant found the sign-in from the website's own addresses and registered, the customer allowed it, it read that customer's appointments over MCP, and the website's own pages and its own 404 went on as before. Once with a signed cookie of its own (`app.sessions.fromRequest(request)?.userId` in place of `request.session?.userId`), and once with `@fastify/session` as printed. Keep `app.after`: a hook added before the cookie plugin has loaded runs before the cookies are read.

### Hono

In `herewide-actions.js`, `user` reads a `WeakMap` in place of `nodeRequest`:

```js
export const customers = new WeakMap();
// in createActions:   user: (request) => customers.get(request) ?? null,
```

```js
// app.js: after the middleware that reads your session
import { customers, handler } from './herewide-actions.js';

app.on(['GET', 'POST', 'OPTIONS'], [
  '/api/actions', '/api/actions/*',
  '/.well-known/oauth-protected-resource/api/actions', '/.well-known/oauth-protected-resource/api/actions/mcp',
  '/.well-known/oauth-authorization-server/api/actions',
], (c) => {
  customers.set(c.req.raw, c.get('user') ?? null);   // the customer, as your own middleware keeps it
  return handler(c.req.raw);
});
```

**Run on a made-up site** (25 December 2026): a Hono 4 website on `@hono/node-server`, with a signed cookie. A simulated assistant found the sign-in from the website's own addresses and registered, the customer allowed it, it read that customer's orders over MCP, and the website's own pages and its own 404 went on as before. Not run on Bun, Deno or another host.

### Your pages behind a sign-in check

This matters where `website` areas are offered and your sign-in check runs before the handler (middleware or a hook). For a request that changes something, `website.user()` is `null` until it is inside `protect()` or `connect()`. A check that runs first therefore answers 401 to every change an assistant sends, although its customer allowed it. Put `protect()` or `connect()` **in front of** the check. Both add the areas in `website` to `createActions`, as in [the example](#passport-with-express-session-by-hand), and need the `/.well-known` addresses above.

**Hono** (`handler`; `signedIn(c)` is your own lookup). `protect()` around everything, before your check:

```js
app.use('*', (c, next) => actions.website.protect(async () => {
  c.set('user', await actions.website.user(c.req.raw, () => signedIn(c)));
  await next();
  return c.res;
})(c.req.raw));
// after it: your sign-in check, which reads c.get('user'), and your routes
```

**Koa** (`connect()`, which works on `ctx.req` and `ctx.res`). It comes first of all:

```js
const assistants = actions.website.connect({
  loginCookies: ['koa.sess', 'koa.sess.sig'],   // your sign-in's cookies
  become: (req, customer) => { req.assistantFor = customer ?? null; },
});
app.use((ctx, next) => new Promise((done, fail) => {
  let went = false;
  assistants(ctx.req, ctx.res, (error) => {
    went = true;
    if (error) return fail(error);
    if (ctx.req.body !== undefined) ctx.request.body = ctx.req.body;   // connect() has read the form: your body parser must not read it again
    next().then(done, fail);
  }).then(() => { if (!went) { ctx.respond = false; done(); } }, fail);   // it answered by itself
}));
// after your session: where ctx.req.assistantFor is not undefined, that is who is signed in (null: nobody). Your check reads it from there, never from a saved session.
```

**Run on a made-up site** (25 December 2026), both as printed: Koa 3 and Hono 4 on `@hono/node-server`, the Koa one with a body parser written for the test. A simulated assistant, allowed by the customer, read a page and sent a form behind the site's own check; a person signed in as before, and a stranger was turned away.

**Fastify** (`connect()` in `onRequest`, then hand the body on):

```js
const { Readable } = require('node:stream');
const assistants = actions.website.connect({ loginCookies: ['sid'], become: (raw, customer) => { raw.assistantFor = customer ?? null; } });
app.addHook('onRequest', (request, reply, done) => { void assistants(request.raw, reply.raw, done); });
app.addHook('preParsing', async (request, reply, payload) => {   // connect() has read the body: give Fastify what it read
  if (!request.raw._body) return payload;
  const text = JSON.stringify(request.raw.body);
  const again = Readable.from([text]);
  again.receivedEncodedLength = Number(request.headers['content-length']);
  return again;
});
// a preHandler after your own session hook, and before your check
app.addHook('preHandler', async (request) => { if (request.raw.assistantFor !== undefined) request.user = request.raw.assistantFor; });
```

A tester ran this shape on a copy of a made-up site (25 December 2026) with a JSON body only; HereWide has not run these lines since, and a form body needs its own encoding in `preParsing`.

## TypeScript compiled to CommonJS

A project whose `tsconfig.json` says `"module": "commonjs"` (most Express sites in TypeScript), or whose files use `require()`, takes `herewide/actions` like any other package:

```ts
import { createActions } from 'herewide/actions';   // compiled to require('herewide/actions')
```

- **Node.js 22.12 or later**, on your server too. The package is an ES module, and that is the first version whose `require()` loads one without a flag. Where HereWide writes a line that loads it with `require()`, the command says so, unless `package.json` allows only such versions (`engines`). Node.js started with `--no-experimental-require-module` cannot load it that way (`ERR_REQUIRE_ESM`).
- `"module"` in `tsconfig.json`: `commonjs`, `node20` and `nodenext` compile. `node16` and `node18` stop with `TS1479`, because they describe a Node.js that could not do this: choose `node20` or `nodenext`.
- `ERR_PACKAGE_PATH_NOT_EXPORTED`, or `Cannot find module 'herewide/actions' or its corresponding type declarations`: an older version of the package is installed. See which with `npx herewide --version`, and install `herewide@next`.

Run on a made-up site (25 December 2026): the whole of [the Passport example](#passport-with-express-session-by-hand), compiled by TypeScript 5.9.3 and run on Node.js 22.12.0 and 26.8.1. On 22.12.0 Node prints an `ExperimentalWarning` about `require()` once, and `fileStore()` keeps permissions in memory only, because it needs 22.13: use that or later on your server.

## Where your server runs

| Where | Store for requests and permissions | `waitUntil` | Tested by HereWide |
|---|---|---|---|
| One server with a disk that stays | `fileStore()` or `sqliteStore` | Not needed | With Node's own server, Express, Hono and Koa, on this computer |
| Several servers | A shared one: `sqlStore`, `redisStore` or `supabaseStore` | Not needed | Not as a deployment |
| Vercel | A shared one | Vercel's own is used by itself | No |
| Netlify, AWS Lambda, Cloud Run, Azure Functions | A shared one | If your host offers one and your server is connected, give it. Without one nothing is lost: what HereWide has not taken within a second of your code finishing is kept in your store and sent with a later request, or by `actions.catchUp()` from a scheduled job | No |
| Cloudflare Workers | [Not working yet](#cloudflare-workers) | | No |
| Bun, Deno | As for one server or several | Not needed where the process stays | No |

The Express, Hono, Koa and `node:http` forms are run against real sockets in HereWide's tests, also with customers' assistants on: an assistant that knows only the website's address finds the sign-in in each. Fastify and the edge runtimes are expected to work through the same functions but are not tested yet. In Next.js the installer writes a route for the documents below `/.well-known` (`app/.well-known/[...path]/route`). In SvelteKit, Nuxt and Astro it does not yet: route the addresses [at the top of this page](#actions-in-your-framework) to `handler` yourself.

A website that was given HereWide before 0.3.0-preview.1 on Koa, Fastify or Hono has a line that hands over `/api/actions` only. `npx herewide actions init` writes that line anew; the two lines it changes end in `// herewide:actions`. It does so only where they are exactly as it wrote them and the block `serve` in your actions file is HereWide's own and gives `answers`; an export of yours with that name does not count. If you changed them or that block, or a formatter split them over several lines, it leaves them as they are and prints the lines to put in their place. `npx herewide actions remove` does not take out half of a line that was split: it changes nothing, names the file and the lines, and ends with 1. It writes nothing if the `herewide` package in your website is older than the installer or its version cannot be read, and says what to run first. In every case, give your site's names in `hosts` in production (see [Actions](actions.md)).

## Your customers' sign-in

This is about [customers' assistants](customers-assistants.md): who the installer can connect by itself, and what to do where it cannot.

| Your customers sign in with | `install --products assistants` | What works today |
|---|---|---|
| Supabase Auth (`@supabase/ssr`) with Next.js 16 App Router, Passport, `express-session` | Connects it, or asks you for a line it cannot read | Your website's own pages, and actions |
| Auth.js, Better Auth, `iron-session`, a cookie of your own | Connects it, or asks you for a line it cannot read; older Next.js with a proxy or middleware needs Next.js 16 first | Your website's own pages, and actions |
| Clerk, Auth0, WorkOS, Kinde, Firebase Authentication on the server, `@fastify/session` | Says "not yet": their own code keeps the session | Actions, with `user` taken from the provider's own check (below) |
| A sign-in kept only in the browser | Says "not yet": your server does not know who is signed in | Actions for everybody |

### Passport with express-session, by hand

Passport keeps `session.passport.user`: whatever your `serializeUser` gave, here the customer's id. Three places need to know that, and the installer leaves them to you (`YOUR DECISION`) where it cannot read your code.

| Where | For Passport |
|---|---|
| `whoIsSignedIn`: who is signed in | `nodeRequest(request)?.user`, which `passport.session()` has put there |
| `become`: your pages see the customer an assistant acts for | `request.session = standInSession(customer ? { passport: { user: customer.id } } : {})`. Passport then reads the customer as for anybody. The session is for this one request: nothing is saved and no cookie is set |
| `sessionSignIn`, only for [signing in with ChatGPT or Claude](customers-assistants.md) | `sessionSignIn((customer) => ({ passport: { user: customer.id } }))` |

A complete example. `findUserById`, `hiresFor` and `/account` are the website's own:

```ts
// src/herewide-actions.ts
import { createActions, fileStore, nodeRequest, siteAddress, standInSession } from 'herewide/actions';
import type { RequestHandler } from 'express';
import { findUserById } from './users';
import { hiresFor } from './hires';

interface Customer { id: string }
// Your website's address as assistants reach it, from SITE_HOSTS, the setting HereWide uses everywhere: https and its first name; http for a name of
// this computer (localhost:3000), so a production build can be tried here; while you develop and it is not set, this computer at your port.
const site = siteAddress({ apiBaseUrl: `http://localhost:${process.env.PORT ?? 3000}` });

// Customers only: an assistant that acted for the owner would see everybody's orders.
const customerOnly = (user?: { id: string; role: string } | null): Customer | null => (user?.role === 'customer' ? { id: user.id } : null);
const whoIsSignedIn = (request: Request): Customer | null => customerOnly(nodeRequest<{ user?: { id: string; role: string } }>(request)?.user);

export const actions = createActions<Customer>({
  standalone: true,   // take this out once HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set
  business: { name: 'Your business' },
  store: fileStore(),
  user: whoIsSignedIn,
  grants: { audience: `${site}/api/actions`, signingKey: process.env.HEREWIDE_GRANT_KEY ?? '', user: (id) => customerOnly(findUserById(id)) },
  website: { account: { title: 'See your account page', description: 'Your account page, with your hires.', risk: 'read', pages: ['/account'] } },
});

actions.define({
  name: 'my_hires', title: 'See your hires', description: 'Lists the hires of the customer who is signed in.',
  risk: 'read', access: 'signed-in', input: {},
  run: async (_input, { user }) => ({ result: hiresFor(user!.id) }),
});

/** Before your session: your pages see the customer an assistant acts for. People pass straight through. */
export const assistantsFirst = actions.website.connect({
  loginCookies: ['sid'],   // the name you gave session({ name }); 'connect.sid' if you gave none
  become: (request, customer) => { request.session = standInSession(customer ? { passport: { user: customer.id } } : {}); },
}) as unknown as RequestHandler;

/** After passport.session(): the actions, and the /.well-known addresses. */
export const { listener } = actions.http('/api/actions', {
  hosts: (process.env.SITE_HOSTS ?? new URL(site).host).split(',').map((name) => name.trim()).filter(Boolean),   // every name your website answers to
  authorizationServer: { signIn: '/login?next={return}', name: 'Your business' },
  personalAgents: {},
});
```

```ts
// src/app.ts: the order matters
import { assistantsFirst, listener } from './herewide-actions';

app.use(assistantsFirst);
app.use(session({ name: 'sid', /* … as you have it */ }));
app.use(passport.initialize());
app.use(passport.session());
app.use(listener);
// your own routes
```

**Run on a made-up site** (25 December 2026): Express 5 with Passport 0.7 and `express-session`, in TypeScript with `strict`, compiled to CommonJS. A simulated assistant was allowed by the customer, read that customer's hires, and opened the website's own `/account` page as that customer. `sessionSignIn` was not run: it needs a provider that has admitted you.

### Clerk (and the other providers above)

`user` is whatever your own server already asks to know who is signed in. It needs a `store` that every copy of your server shares: without one, what customers allowed and which requests were carried out are kept in one process's memory, so a second server (or Vercel) can carry the same request out twice, and a restart forgets every permission. Here it is your PostgreSQL, through the `pg` package:

```ts
// herewide-actions.ts
import { auth } from '@clerk/nextjs/server';
import { createActions, sqlStore } from 'herewide/actions';
import { Pool } from 'pg';

const db = new Pool({ connectionString: process.env.DATABASE_URL });

export const actions = createActions({
  standalone: true,
  store: sqlStore((text, params) => db.query(text, params)),
  user: async () => { const { userId } = await auth(); return userId ? { id: userId } : null; },
  grants: { audience: 'https://your-site.example/api/actions', signingKey: process.env.HEREWIDE_GRANT_KEY },
});
// book() is your own code.
actions.define({ name: 'book', description: 'Book a visit.', risk: 'write', access: 'signed-in', input: { day: { type: 'string' } }, run: ({ day }, { user }) => book(user, day) });
```

```ts
// app/api/actions/[[...path]]/route.ts
import { actions } from '@/herewide-actions';

export const { GET, POST } = actions.http('/api/actions', { hosts: ['your-site.example'], authorizationServer: { signIn: '/sign-in?redirect_url={return}', name: 'Your business' } });
```

`hosts` are your site's own names, for production; a request for another name is refused (on your own computer, add `localhost`). Other stores: [Stores](actions.md).

`auth()` also needs Clerk's own middleware to run for `/api/actions`. HereWide's own tests (not in the public repository) run these lines with `auth()` replaced by a stand-in and a store in one SQLite database in place of PostgreSQL: the customer allows an assistant, it books once, the customer stops it, and two copies sharing the store book one request once. It has not been tried with a real Clerk project, nor with the other providers. Details of the permission page: [Actions](actions.md).
