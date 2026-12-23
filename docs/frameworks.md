# Actions in your framework

`actions.http('/api/actions')` returns three things, so one of them fits any server:

- `handler(request) → Response`: the web standard. Next.js, Hono, Bun, Deno, Cloudflare Workers and anything else that speaks `Request` and `Response`.
- `GET` and `POST`: the same, as Next.js route exports.
- `listener(req, res, next?)`: for Node's own servers (Express, Koa, `node:http`). It answers only below its path and calls `next()` for everything else.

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

## Express

```js
app.use(actions.http('/api/actions').listener);   // also after express.json(): what it read is used
```

## Hono

```js
const { handler } = actions.http('/api/actions');
app.all('/api/actions/*', (c) => handler(c.req.raw));
```

## Koa

```js
const { listener } = actions.http('/api/actions');
app.use(async (ctx, next) => {
  if (!ctx.path.startsWith('/api/actions')) return next();
  ctx.respond = false;
  await listener(ctx.req, ctx.res);
});
```

## node:http

```js
const { listener } = actions.http('/api/actions');
createServer((req, res) => listener(req, res, () => yourApp(req, res))).listen(3000);
```

## Bun, Deno, Cloudflare Workers

```js
const { handler } = actions.http('/api/actions');
export default { fetch: handler };   // or route /api/actions/* to it in your own fetch
```

The Express, Hono, Koa and `node:http` forms are run against real sockets in HereWide's tests. Fastify (`reply.hijack()` then `listener(request.raw, reply.raw)`) and the edge runtimes are expected to work through the same two functions but are not tested yet. In every case, give your site's names in `hosts` in production (see [Actions](actions.md)).
