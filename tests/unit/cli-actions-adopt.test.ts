/**
 * Adding Actions to an EXISTING application (packages/cli/src/discover-actions.ts, discover-plan.ts, actions-cli.ts): discovery reads files only, the
 * proposal offers nothing but safe reads until the developer gives an access, the generated code serves the app's own routes over loopback, a re-run
 * changes only generated blocks, check refuses what must not be offered, and remove takes out exactly what init wrote.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsCheck, actionsInit, actionsRemove, actionsTry } from '../../src/actions-cli';
import { discover, fieldsIn, sensitiveWords } from '../../src/discover-actions';
import { checkProposal, generatedSource, mergeProposal, mountEdit, operationIdOf, proposalFrom, stripMount, updateRegions, type Proposal } from '../../src/discover-plan';
import { run } from '../../src/main';
import * as library from '../../src/actions/index';

const dirs: string[] = [];
const fresh = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), 'hw-adopt-'));
  dirs.push(d);
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); }
  return d;
};
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const lines = () => { const l: string[] = []; return { l, out: (s: string) => l.push(s), text: () => l.join('\n') }; };

const EXPRESS_SERVER = `import express from 'express';
import products from './routes/products.mjs';

const app = express();
app.use(express.json());

/** Opening hours of the shop, day by day. */
app.get('/api/hours', (req, res) => res.json({ monday: '09:00-17:30', day: req.query.day ?? null }));
app.post('/api/orders', (req, res) => { const { loaf, quantity } = req.body; res.status(201).json({ order: 'O-1', loaf, quantity }); });
app.get('/api/users/:id', (req, res) => res.json({ id: req.params.id, email: 'a@example.test' }));
app.delete('/api/products/:id', (req, res) => res.status(204).end());
app.get('/files/*', (req, res) => res.end());
app.use('/api/products', products);

app.listen(3711, () => console.log('Shop on 3711'));
`;
const EXPRESS_ROUTER = `import { Router } from 'express';
const router = Router();
// Every product, with its price.
router.get('/', (req, res) => res.json([{ id: 'p1', name: 'Sourdough', price_minor: 450, q: req.query.q ?? null }]));
router.route('/:id')
  .get((req, res) => res.json({ id: req.params.id, name: 'Sourdough', price_minor: 450 }))
  .put((req, res) => res.json({ ok: true }));
export default router;
`;
const expressApp = () => fresh({
  'package.json': JSON.stringify({ name: 'shop', type: 'module', dependencies: { express: '^5.2.1', herewide: '^0.2.2' } }),
  'server.mjs': EXPRESS_SERVER,
  'routes/products.mjs': EXPRESS_ROUTER,
});

describe('discovery reads files only and finds what the app offers', () => {
  it('Express: routes with their full paths, routers followed, reads and changes, sensitive ones, one mount point', () => {
    const d = discover(expressApp());
    expect(d.server?.kind).toBe('express');
    expect(d.typescript).toBe(false);
    expect(d.esm).toBe(true);
    const got = d.routes.map((r) => `${r.method} ${r.path} ${r.kind}${r.sensitive.length ? ` [${r.sensitive.join(',')}]` : ''}`);
    expect(got).toEqual(expect.arrayContaining([
      'GET /api/hours read', 'POST /api/orders change [personal data]', 'GET /api/users/{id} read [personal data]', 'DELETE /api/products/{id} change [delete]',
      'GET /api/products read', 'GET /api/products/{id} read', 'PUT /api/products/{id} change',
    ]));
    expect(got.some((g) => g.includes('/files'))).toBe(false);
    expect(d.skipped.some((s) => /wildcard/.test(s.why))).toBe(true);
    const hours = d.routes.find((r) => r.path === '/api/hours')!;
    expect(hours.comment).toBe('Opening hours of the shop, day by day.');
    expect(hours.query).toEqual(['day']);
    expect(d.routes.find((r) => r.path === '/api/orders')!.body).toEqual(['loaf', 'quantity']);
    expect(d.routes.find((r) => r.path === '/api/products' && r.method === 'GET')!.comment).toBe('Every product, with its price.');
    expect(d.mount).toMatchObject({ kind: 'express', file: 'server.mjs', line: 4, ident: 'app', module: 'esm' });
  });

  it('Next.js App Router: route files and their exported methods; groups dropped, [id] kept, catch-alls and the actions route left out', () => {
    const dir = fresh({
      'package.json': JSON.stringify({ dependencies: { next: '16.4.6' } }),
      'tsconfig.json': '{}',
      'app/(shop)/api/products/route.ts': "// Every product, with its price.\nexport async function GET(request: Request) { const q = new URL(request.url).searchParams.get('q'); return Response.json([]); }\nexport async function POST(request: Request) { const { name, price_minor } = await request.json(); return Response.json({ name, price_minor }, { status: 201 }); }\n",
      'app/api/products/[id]/route.ts': 'export const GET = async () => Response.json({});\n',
      'app/api/admin/stats/route.ts': 'export function GET() { return Response.json({}); }\n',
      'app/api/docs/[...slug]/route.ts': 'export function GET() { return Response.json({}); }\n',
      'app/api/actions/[[...path]]/route.ts': "export const { GET, POST } = actions.http('/api/actions');\n",
    });
    const d = discover(dir);
    expect(d.server?.kind).toBe('next-app');
    expect(d.routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /api/admin/stats', 'GET /api/products', 'GET /api/products/{id}', 'POST /api/products']);
    expect(d.routes.find((r) => r.path === '/api/admin/stats')!.sensitive).toEqual(['admin']);
    const get = d.routes.find((r) => r.method === 'GET' && r.path === '/api/products')!;
    expect(get).toMatchObject({ comment: 'Every product, with its price.', query: ['q'] });
    expect(d.routes.find((r) => r.method === 'POST')!.body).toEqual(['name', 'price_minor']);
    expect(d.skipped.map((s) => s.why).join()).toMatch(/catch-all/);
  });

  it('Next.js Pages Router, Fastify, Hono and Koa routes; OpenAPI JSON found, YAML named for conversion', () => {
    const pages = discover(fresh({ 'package.json': JSON.stringify({ dependencies: { next: '16.4.6' } }), 'pages/api/stock/[sku].js': "export default function handler(req, res) { if (req.method === 'GET') return res.json({}); }\n", 'pages/api/hello.js': 'export default (req, res) => res.json({});\n' }));
    expect(pages.server?.kind).toBe('next-pages');
    expect(pages.routes.map((r) => `${r.method} ${r.path} ${r.kind}`).sort()).toEqual(['ANY /api/hello unknown', 'GET /api/stock/{sku} read']);
    const fastify = discover(fresh({ 'package.json': JSON.stringify({ dependencies: { fastify: '5' } }), 'index.js': "const Fastify = require('fastify');\nconst app = Fastify({ logger: true });\napp.get('/rooms/:room', async () => ({}));\napp.route({ method: ['POST'], url: '/bookings', handler: async () => ({}) });\napp.register(require('./admin'), { prefix: '/admin' });\napp.listen({ port: 3001 });\n", 'admin.js': "module.exports = async function (fastify) { fastify.get('/stats', async () => ({})); };\n" }));
    expect(fastify.routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /admin/stats', 'GET /rooms/{room}', 'POST /bookings']);
    expect(fastify.mount).toMatchObject({ kind: 'fastify', ident: 'app', module: 'cjs' });
    const hono = discover(fresh({ 'package.json': JSON.stringify({ type: 'module', dependencies: { hono: '4' } }), 'src/index.ts': "import { Hono } from 'hono';\nconst app = new Hono().basePath('/v1');\napp.get('/menu', (c) => c.json([]));\nexport default app;\n", 'tsconfig.json': '{}' }));
    expect(hono.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1/menu']);
    expect(hono.mount).toMatchObject({ kind: 'hono', file: 'src/index.ts' });
    const koa = discover(fresh({ 'package.json': JSON.stringify({ dependencies: { koa: '3', '@koa/router': '13' } }), 'app.js': "const Koa = require('koa');\nconst Router = require('@koa/router');\nconst app = new Koa();\nconst router = new Router();\nrouter.get('/tables', (ctx) => { ctx.body = []; });\napp.use(router.routes());\napp.listen(3002);\n" }));
    expect(koa.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /tables']);
    expect(koa.mount).toMatchObject({ kind: 'koa', ident: 'app' });
    const docs = discover(fresh({ 'package.json': '{}', 'openapi.json': JSON.stringify({ openapi: '3.1.0', paths: { '/a': { get: { operationId: 'a' } } } }), 'spec/swagger.yaml': 'openapi: 3.0.0\npaths:\n  /b:\n    get:\n      operationId: b\n' }));
    expect(docs.openapi).toEqual([{ file: 'openapi.json', format: 'json', operations: 1 }, { file: 'spec/swagger.yaml', format: 'yaml', operations: 1, error: expect.stringMatching(/convert it to JSON/) }]);
  });

  it('sensitive by whole words of the path and file; fields from the handler\'s own code', () => {
    expect(sensitiveWords('GET', '/api/products', 'app/api/products/route.ts')).toEqual([]);
    expect(sensitiveWords('GET', '/home', 'src/home.ts')).toEqual([]);
    expect(sensitiveWords('POST', '/api/resetPassword', 'x.ts')).toEqual(['password or key']);
    expect(sensitiveWords('GET', '/api/stripe/webhook', 'x.ts').sort()).toEqual(['payment', 'webhook']);
    expect(sensitiveWords('DELETE', '/api/items/{id}', 'x.ts')).toEqual(['delete']);
    expect(fieldsIn("const q = url.searchParams.get('q'); const { loaf, quantity } = await request.json(); req.query.limit")).toEqual({ query: ['q', 'limit'], body: ['loaf', 'quantity'] });
    expect(fieldsIn('const body = await req.json(); save(body.name, body.email)')).toEqual({ body: ['name', 'email'] });
    expect(operationIdOf('GET', '/api/products/{id}')).toBe('getProductsById');
    expect(operationIdOf('GET', '/')).toBe('getRoot');
  });
});

describe('the proposal: nothing but safe reads is offered until the developer says so', () => {
  it('offers safe reads to everybody and everything else to nobody; a re-run adds what is new and never changes what the developer wrote', () => {
    const d = discover(expressApp());
    const p = proposalFrom(d, { generated: { file: 'herewide-actions.mjs', serve: 'express' }, apiBaseUrl: 'http://localhost:3711', sensitive: sensitiveWords });
    const by = (path: string, m = 'GET') => Object.values(p.operations).find((o) => o.path === path && o.method === m)!;
    expect(by('/api/hours')).toMatchObject({ access: 'public', risk: 'read', name: 'get_hours', description: 'Opening hours of the shop, day by day.', input: { day: { type: 'string' } } });
    expect(by('/api/orders', 'POST')).toMatchObject({ access: null, risk: 'write', input: { loaf: { type: 'string' }, quantity: { type: 'integer' } }, sensitive: ['personal data'] });
    expect(by('/api/users/{id}')).toMatchObject({ access: null, sensitive: ['personal data'] });
    expect(by('/api/products/{id}', 'DELETE')).toMatchObject({ access: null, sensitive: ['delete'] });
    // The developer gives the order an access and a better description; the app gains a route and loses one.
    const edited: Proposal = structuredClone(p);
    const orderId = Object.keys(edited.operations).find((k) => edited.operations[k]!.path === '/api/orders')!;
    Object.assign(edited.operations[orderId]!, { access: 'verified-agent', description: 'Orders loaves for collection today.' });
    const later = structuredClone(p);
    delete later.operations[Object.keys(later.operations).find((k) => later.operations[k]!.path === '/api/users/{id}')!];
    later.operations.getApiNews = { method: 'GET', path: '/api/news', from: 'server.mjs:20', access: 'public', risk: 'read', name: 'get_news', description: 'GET /api/news', input: {} };
    const m = mergeProposal(edited, later);
    expect(m.added).toEqual(['getApiNews']);
    expect(m.gone).toHaveLength(1);
    expect(m.proposal.operations[orderId]).toMatchObject({ access: 'verified-agent', description: 'Orders loaves for collection today.' });
    expect(Object.values(m.proposal.operations).find((o) => o.path === '/api/users/{id}')!.missing).toBe(true);
  });

  it('check refuses what must not be offered, and says what is still to configure', () => {
    const base: Proposal = { about: '', how: {}, source: { routes: true }, apiBaseUrl: 'http://localhost:3000', generated: { file: 'a.mjs', serve: 'express' }, operations: {
      getUsers: { method: 'GET', path: '/api/users', from: 'x', access: 'public', risk: 'read', name: 'get_users', description: 'GET /api/users', sensitive: ['personal data'] },
      postOrders: { method: 'POST', path: '/api/orders', from: 'x', access: 'verified-agent', risk: null, name: 'post_orders', description: 'Orders loaves.' },
      postPay: { method: 'POST', path: '/api/pay', from: 'x', access: 'signed-in', risk: 'purchase', name: 'post_pay', description: 'Pays.' },
      putThing: { method: 'PUT', path: '/api/thing', from: 'x', access: 'verified-agent', risk: 'read', name: 'put_thing', description: 'Changes the thing.' },
      anyHello: { method: 'ANY', path: '/api/hello', from: 'x', access: 'public', risk: null, name: 'any_hello', description: 'Hello.' },
      getMenu: { method: 'GET', path: '/api/menu', from: 'x', access: 'public', risk: 'read', name: 'get_menu', description: 'GET /api/menu', input: { day: { type: 'object' } } },
      postHidden: { method: 'POST', path: '/api/admin', from: 'x', access: null, risk: 'write', name: 'post_admin', description: 'x' },
    } };
    const code = generatedSource({ ts: false, next: false, cjs: false, planRel: './herewide.actions.json', serve: 'express' });
    const r = checkProposal(base, code, null, {});
    const problems = r.findings.filter((f) => f.level === 'problem').map((f) => `${f.op}: ${f.message}`).join('\n');
    expect(problems).toMatch(/getUsers: looks sensitive \(personal data\)/);
    expect(problems).toMatch(/postOrders: a change needs a risk/);
    expect(problems).toMatch(/postPay: a purchase needs terms/);
    expect(problems).toMatch(/postPay: signed-in needs your own sign-in check/);
    expect(problems).toMatch(/putThing: PUT changes something, so it cannot be offered as a read/);
    expect(problems).toMatch(/anyHello: one handler takes every method/);
    expect(problems).toMatch(/getMenu: input field "day" of a read is a query field/);
    expect(problems).not.toMatch(/postHidden/); // offered to nobody: not checked as offered
    expect(r.findings.filter((f) => f.level === 'todo').map((f) => f.message).join('\n')).toMatch(/description is only "GET \/api\/menu"[\s\S]*SITE_HOSTS/);
    // The example in the generated comment is not code: it never counts as terms.
    expect(code).toMatch(/\/\/\s+postOrders: \{ terms:/);
    // In production a missing SITE_HOSTS is a problem, not a to-do.
    expect(checkProposal({ ...base, operations: {} }, code, null, { NODE_ENV: 'production' }).findings.some((f) => f.level === 'problem' && /SITE_HOSTS/.test(f.message))).toBe(true);
  });
});

describe('one line serves it, and comes out exactly', () => {
  const mounts = [
    { kind: 'express', source: "import express from 'express';\n\nconst app = express();\napp.use(express.json());\napp.listen(3000);\n", line: 3, want: /^app\.use\(herewideActions\); \/\/ herewide:actions$/m },
    { kind: 'koa', source: "const Koa = require('koa');\nconst app = new Koa();\napp.listen(3000);\n", line: 2, want: /^app\.use\(\(ctx, next\) =>/m },
    { kind: 'fastify', source: "import Fastify from 'fastify';\nconst app = Fastify({ logger: true });\nawait app.listen({ port: 3000 });\n", line: 2, want: /^app\.addHook\('onRequest'/m },
    { kind: 'hono', source: "import { Hono } from 'hono';\nconst app = new Hono();\nexport default app;\n", line: 2, want: /^app\.on\(\['GET', 'POST'\], \['\/api\/actions', '\/api\/actions\/\*'\], \(c\) => herewideActions\(c\.req\.raw\)\);/m },
    { kind: 'node', source: "import { createServer } from 'node:http';\nasync function app(q, a) { a.end('hi'); }\ncreateServer(app).listen(3000);\n", line: 3, want: /^createServer\(withActions\(app\)\)\.listen\(3000\); \/\/ herewide:actions$/m },
  ] as const;
  for (const m of mounts) it(`${m.kind}: an import and one line, each marked; stripping gives the file back byte for byte`, () => {
    const cjs = m.source.includes('require(');
    const e = mountEdit(m.source, { kind: m.kind, file: 'server.js', line: m.line, ident: 'app', module: cjs ? 'cjs' : 'esm' }, './herewide-actions.mjs')!;
    expect(e.text).toMatch(m.want);
    expect(e.text).toMatch(cjs ? /require\('\.\/herewide-actions\.mjs'\); \/\/ herewide:actions/ : /from '\.\/herewide-actions\.mjs'; \/\/ herewide:actions/);
    expect(e.added).toHaveLength(2);
    for (const a of e.added) expect(e.text.split('\n')[a.line - 1]!.trim()).toBe(a.text.trim());
    expect(stripMount(e.text)).toBe(m.source);
    expect(stripMount(e.text.replace(/\n/g, '\r\n'))).toBe(m.source.replace(/\n/g, '\r\n'));
    // Already there: not added twice.
    expect(mountEdit(e.text, { kind: m.kind, file: 'server.js', line: m.line, ident: 'app', module: 'esm' }, './x.mjs')).toBeNull();
  });
});

describe('herewide actions init on an existing Express app, served for real', () => {
  it('dry run says exactly what would change and writes nothing', async () => {
    const dir = expressApp();
    const o = lines();
    expect(await actionsInit({ dir, dryRun: true }, o.out)).toBe(0);
    expect(o.text()).toMatch(/Found: Express, JavaScript, npm\. 7 routes in your code; no OpenAPI description\./);
    expect(o.text()).toMatch(/Would write \(nothing is written in a dry run\):/);
    expect(o.text()).toMatch(/server\.mjs\s+2 lines added, each ending in \/\/ herewide:actions:\n\s+3 \+ import \{ listener as herewideActions \} from '\.\/herewide-actions\.mjs'; \/\/ herewide:actions\n\s+6 \+ app\.use\(herewideActions\); \/\/ herewide:actions/);
    expect(o.text()).toMatch(/GET\s+\/api\/users\/\{id\}\s+get_users_by_id\s+looks sensitive: personal data/);
    expect(existsSync(join(dir, 'herewide.actions.json'))).toBe(false);
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
    expect(existsSync(join(dir, '.herewide'))).toBe(false);
  });

  it('writes the proposal, the actions and one line; agents reach only the safe reads, over loopback through the app\'s own routes; re-run and remove are exact', async () => {
    const dir = expressApp();
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    expect(o.text()).toMatch(/Recorded in \.herewide\/install\.json/);
    const manifest = JSON.parse(readFileSync(join(dir, '.herewide/install.json'), 'utf8'));
    expect(manifest.changes.map((c: { path: string; action: string; product: string }) => `${c.product} ${c.action} ${c.path}`).sort()).toEqual(['actions created herewide-actions.mjs', 'actions created herewide.actions.json', 'actions edited server.mjs']);
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8').split('\n').filter((l) => l.includes('herewide'))).toEqual(["import { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions", 'app.use(herewideActions); // herewide:actions']);

    // Served for real: the app's own routes behind node:http, and the generated file with this repository's library in place of the package.
    // (The same with a real Express app: cli-actions-adopt-express.test.ts.)
    (globalThis as Record<string, unknown>).__herewideActions = library;
    const gen = readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8').replace("import { createActions, fromOpenAPI } from 'herewide/actions';", 'const { createActions, fromOpenAPI } = globalThis.__herewideActions;');
    writeFileSync(join(dir, 'served.mjs'), gen);
    const seen: string[] = [];
    const json = (a: import('node:http').ServerResponse, status: number, body: unknown) => { a.writeHead(status, { 'content-type': 'application/json' }); a.end(JSON.stringify(body)); };
    const appRoutes = (q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse) => {
      const path = (q.url ?? '/').split('?')[0]!;
      if (path.startsWith('/api/')) seen.push(`${q.method} ${q.url}`); // try also opens the home page and /.well-known/ucp
      if (q.method === 'GET' && path === '/api/products') return json(a, 200, [{ id: 'p1', name: 'Sourdough', price_minor: 450 }]);
      if (q.method === 'GET' && path === '/api/hours') return json(a, 200, { monday: '09:00-17:30' });
      if (q.method === 'GET' && path.startsWith('/api/users/')) return json(a, 200, { email: 'secret@example.test' });
      if (q.method === 'POST' && path === '/api/orders') return json(a, 201, { order: 'O-1' });
      a.writeHead(404); a.end();
    };
    let listener: ((q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse, next: () => void) => Promise<void>) | null = null;
    const server = createServer((q, a) => { if (listener) void listener(q, a, () => appRoutes(q, a)); else appRoutes(q, a); });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    process.env.API_BASE_URL = `http://127.0.0.1:${port}`;
    const log = console.log; console.log = () => {};
    try {
      listener = (await import(pathToFileURL(join(dir, 'served.mjs')).href) as { listener: typeof listener }).listener;
      const t = lines();
      const code = await actionsTry(`http://127.0.0.1:${port}/api/actions`, t.out, fetch, { dir, env: {} });
      expect(t.text()).toMatch(/get_hours\s+read\s+Opening hours of the shop/);
      expect(t.text()).not.toMatch(/get_users_by_id|post_orders|delete_products/);
      expect(t.text()).toMatch(/Called get_products\(\{\}\) over MCP, as an agent named "herewide-actions-try": answered/);
      expect(t.text()).toMatch(/Connected:\n\s+✓ AI agents can use 3 actions on this site \(get_products, get_products_by_id, get_hours\)/);
      expect(t.text()).toMatch(/Still to configure:[\s\S]*Analytics: the HereWide script was not found on http:\/\/127\.0\.0\.1:\d+\/ or in this project's files[^\n]*Add it with: npx herewide install[\s\S]*4 more operations were found in your code[\s\S]*standalone: true/);
      expect(code).toBe(0);
      expect(seen).toEqual(['GET /api/products']); // one read, through the app's own route, nothing else
      // An agent cannot reach what is offered to nobody, by any way in.
      const r = await fetch(`http://127.0.0.1:${port}/api/actions/get_users_by_id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '1' }) });
      expect(r.status).toBe(404);
      expect(seen).toEqual(['GET /api/products']);
    } finally { console.log = log; delete process.env.API_BASE_URL; }

    // A re-run with nothing new changes nothing; after an upgrade only the generated blocks change, never the developer's own lines.
    const again = lines();
    expect(await actionsInit({ dir }, again.out)).toBe(0);
    expect(again.text()).toMatch(/Everything is up to date: nothing to write\./);
    const file = join(dir, 'herewide-actions.mjs');
    const mine = readFileSync(file, 'utf8').replace('// Your own actions in code, if you want any, go here', '// Your own actions in code, if you want any, go here\nconst mineToo = 1;').replace(/(\/\/ herewide:generated:start offer[^\n]*\n)/, '$1// an older generated line\n');
    writeFileSync(file, mine);
    const proposal = JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal;
    const orderId = Object.keys(proposal.operations).find((k) => proposal.operations[k]!.path === '/api/orders')!;
    proposal.operations[orderId]!.access = 'verified-agent';
    writeFileSync(join(dir, 'herewide.actions.json'), `${JSON.stringify(proposal, null, 2)}\n`);
    const up = lines();
    expect(await actionsInit({ dir }, up.out)).toBe(0);
    expect(up.text()).toMatch(/herewide-actions\.mjs\s+updated: the generated block offer \(your own lines are kept\)/);
    expect(readFileSync(file, 'utf8')).toContain('const mineToo = 1;');
    expect(readFileSync(file, 'utf8')).not.toContain('an older generated line');
    expect((JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal).operations[orderId]!.access).toBe('verified-agent');

    // check: the order is now offered to verified agents and is a change with a risk: fine. SITE_HOSTS is still to do.
    const c = lines();
    expect(await actionsCheck({ dir }, c.out, {})).toBe(0);
    expect(c.text()).toMatch(/Offered to AI agents: 4: get_products \(everybody\), .*get_hours \(everybody\), post_orders \(verified agents\)/);
    expect(c.text()).toMatch(/Still to configure:[\s\S]*SITE_HOSTS/);

    // remove: the server file exactly as it was, the generated file the developer changed and the proposal they edited kept, and said so.
    const r = lines();
    expect(await actionsRemove({ dir }, r.out)).toBe(0);
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
    expect(r.text()).toMatch(/restored server\.mjs \(exactly as it was before\)/);
    expect(r.text()).toMatch(/kept herewide-actions\.mjs \(you changed it after HereWide wrote it/);
    expect(r.text()).toMatch(/kept herewide\.actions\.json/);
    expect(existsSync(join(dir, '.herewide/install.json'))).toBe(false);
  });

  it('remove changes nothing while a line you wrote yourself still needs the actions file: the website would not build', async () => {
    const dir = expressApp(); expect(await actionsInit({ dir }, lines().out)).toBe(0);
    mkdirSync(join(dir, 'admin'), { recursive: true });
    writeFileSync(join(dir, 'admin/agents.mjs'), "// import { actions } from '../herewide-actions.mjs' in a comment is nothing\nimport { actions } from '../herewide-actions.mjs';\nexport const list = () => actions.list();\n");
    const before = ['server.mjs', 'herewide-actions.mjs', 'herewide.actions.json', '.herewide/install.json'].map((f) => readFileSync(join(dir, f), 'utf8'));
    for (const go of [(o: ReturnType<typeof lines>) => actionsRemove({ dir }, o.out), (o: ReturnType<typeof lines>) => run(['remove', '--dir', dir], o.out), (o: ReturnType<typeof lines>) => actionsRemove({ dir, dryRun: true }, o.out)]) {
      const o = lines(); expect(await go(o), o.text()).toBe(1); expect(o.text()).toContain('nothing was changed. You connected it by hand in one file'); expect(o.text()).toContain("In admin/agents.mjs:"); expect(o.text().match(/import \{ actions \}/g)).toHaveLength(1); expect(o.text()).not.toContain('Removed');
      expect(['server.mjs', 'herewide-actions.mjs', 'herewide.actions.json', '.herewide/install.json'].map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(before);
    }
    rmSync(join(dir, 'admin'), { recursive: true }); const o = lines(); expect(await actionsRemove({ dir }, o.out)).toBe(0); expect(o.text()).toContain('every file is back exactly as it was'); expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
  });

  it('herewide remove takes out what actions init wrote, when nothing was changed by hand, and nothing else', async () => {
    const dir = expressApp();
    writeFileSync(join(dir, 'unrelated.txt'), 'mine');
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    const o = lines();
    expect(await run(['remove', '--dir', dir], o.out)).toBe(0);
    expect(o.text()).toMatch(/deleted herewide-actions\.mjs/);
    expect(o.text()).toMatch(/deleted herewide\.actions\.json/);
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
    expect(existsSync(join(dir, 'herewide-actions.mjs'))).toBe(false);
    expect(readFileSync(join(dir, 'unrelated.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(dir, '.herewide'))).toBe(false);
  });

  it('a file of the developer\'s with the same name is never overwritten', async () => {
    const dir = expressApp();
    writeFileSync(join(dir, 'herewide-actions.mjs'), '// my own\n');
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(1);
    expect(o.text()).toMatch(/Already there: herewide-actions\.mjs, not written by this command/);
    expect(readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8')).toBe('// my own\n');
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
  });
});

describe('Next.js App Router and OpenAPI projects', () => {
  it('Next.js: the proposal, the actions file importing it, and the route file; no server file is touched', async () => {
    const dir = fresh({
      'package.json': JSON.stringify({ dependencies: { next: '16.4.6', react: '19', herewide: '0.2.2' } }),
      'tsconfig.json': '{}',
      'src/app/layout.tsx': 'export default function L({ children }) { return <html><body>{children}</body></html>; }\n',
      'src/app/api/menu/route.ts': "/** Today's menu. */\nexport async function GET() { return Response.json([]); }\n",
    });
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    expect(readFileSync(join(dir, 'src/app/api/actions/[[...path]]/route.ts'), 'utf8')).toBe("import { actions, hosts } from '../../../../herewide-actions';\n\nexport const { GET, POST } = actions.http('/api/actions', { hosts });\n");
    const gen = readFileSync(join(dir, 'src/herewide-actions.ts'), 'utf8');
    expect(gen).toContain("import planFile from '../herewide.actions.json';");
    expect(gen).not.toContain('readFileSync');
    expect(gen).not.toContain('herewide:generated:start serve');
    const p = JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal;
    expect(p.operations.getMenu).toMatchObject({ access: 'public', description: "Today's menu.", from: 'src/app/api/menu/route.ts:2' });
    expect(p.generated).toEqual({ file: 'src/herewide-actions.ts', serve: 'next-app', route: 'src/app/api/actions/[[...path]]/route.ts' });
    expect(readFileSync(join(dir, 'src/app/layout.tsx'), 'utf8')).toContain('export default function L');
  });

  it('an OpenAPI description found in the project is the source, and the generated code calls its operations', async () => {
    const SPEC = { openapi: '3.1.0', info: { title: 'Bakery', version: '1' }, paths: {
      '/loaves/{loaf}': { get: { operationId: 'getLoaf', summary: 'Price and stock of a loaf', parameters: [{ name: 'loaf', in: 'path', required: true, schema: { type: 'string', enum: ['rye'] } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { price_minor: { type: 'integer' } } } } } } } } },
      '/orders': { post: { operationId: 'placeOrder', summary: 'Order', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { loaf: { type: 'string' } } } } } }, responses: { 201: { description: 'ok' } } } },
    } };
    const server = "import { createServer } from 'node:http';\nasync function app(q, a) { a.writeHead(200, { 'content-type': 'application/json' }); a.end(JSON.stringify({ price_minor: 380, internal: 'x' })); }\ncreateServer(app).listen(3693);\n";
    const dir = fresh({ 'package.json': JSON.stringify({ type: 'module' }), 'openapi.json': JSON.stringify(SPEC), 'server.mjs': server });
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    expect(o.text()).toMatch(/Found: Node\.js \(node:http\), JavaScript\. 0 routes in your code; OpenAPI description openapi\.json \(2 operations\)/);
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toContain('createServer(withActions(app)).listen(3693); // herewide:actions');
    const p = JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal;
    expect(p.source).toEqual({ openapi: './openapi.json' });
    expect(p.apiBaseUrl).toBe('http://localhost:3693');
    expect(p.operations.getLoaf!.access).toBe('public');
    expect(p.operations.placeOrder).toMatchObject({ access: null, risk: 'write' });
    // The generated file, loaded: one read action from the description, its answer checked and trimmed by it.
    (globalThis as Record<string, unknown>).__herewideActions = library;
    writeFileSync(join(dir, 'served.mjs'), readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8').replace("import { createActions, fromOpenAPI } from 'herewide/actions';", 'const { createActions, fromOpenAPI } = globalThis.__herewideActions;'));
    const realFetch = globalThis.fetch;
    const called: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => { called.push(String(url)); return Response.json({ price_minor: 380, internal: 'x' }); }) as typeof fetch;
    const log = console.log; console.log = () => {};
    try {
      const mod = await import(pathToFileURL(join(dir, 'served.mjs')).href) as { actions: typeof library extends never ? never : { list(): Array<{ name: string; access: string }>; call(n: string, i: unknown, c: object): Promise<{ status: string; result: unknown }> } };
      expect(mod.actions.list().map((a) => `${a.name} ${a.access}`)).toEqual(['get_loaf public']);
      const r = await mod.actions.call('get_loaf', { loaf: 'rye' }, { via: 'rest', agent: 't', user: null });
      expect(r).toMatchObject({ status: 'done', result: { price_minor: 380 } });
      expect(called).toEqual(['http://localhost:3693/loaves/rye']);
    } finally { globalThis.fetch = realFetch; console.log = log; }
  });
});

describe('the Node listener of the library (app.use(listener))', () => {
  it('answers below its path, says 404 for the rest without next, and refuses a body over the limit (Express, with a body parser first: cli-actions-adopt-express.test.ts)', async () => {
    const actions = library.createActions({ standalone: true, onError: () => {} });
    actions.define({ name: 'echo', description: 'Echo.', risk: 'read', access: 'public', input: { word: { type: 'string' } }, run: async ({ word }: { word?: string }) => ({ result: { word } }) });
    const { listener } = actions.http('/api/actions');
    const plain = createServer((q, a) => void listener(q, a));
    servers.push(plain);
    await new Promise<void>((res) => plain.listen(0, '127.0.0.1', res));
    const p = `http://127.0.0.1:${(plain.address() as AddressInfo).port}`;
    expect((await fetch(`${p}/elsewhere`)).status).toBe(404);
    const big = await fetch(`${p}/api/actions/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word: 'x'.repeat(300 * 1024) }) }).catch(() => null);
    if (big) expect(big.status).toBe(413);
    const ok = await fetch(`${p}/api/actions/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word: 'yo' }) });
    expect(await ok.json()).toMatchObject({ result: { word: 'yo' } });
  });
});

describe('generated regions', () => {
  it('replaces only the marked blocks, keeps line endings, and does not put back a block the developer removed', () => {
    const fresh = generatedSource({ ts: true, next: false, cjs: false, planRel: '../herewide.actions.json', serve: 'express' });
    const mine = fresh.replace('// herewide:generated:start serve', '// mine\n// herewide:generated:start serve').replace(/\/\/ herewide:generated:start imports[\s\S]*?\/\/ herewide:generated:end imports\n/, "import { createActions, fromOpenAPI, type OpenApiOperation } from 'herewide/actions';\nimport { readFileSync } from 'node:fs';\n").replace(/\n/g, '\r\n');
    const u = updateRegions(mine.replace("const planUrl", "const   planUrl"), fresh);
    expect(u.updated).toEqual(['offer']);
    expect(u.missing).toEqual(['imports']);
    expect(u.text).toContain('// mine\r\n');
    expect(u.text).not.toMatch(/[^\r]\n/);
    expect(updateRegions(fresh, fresh).updated).toEqual([]);
  });
});
