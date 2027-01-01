/**
 * Adding Actions to an EXISTING application (packages/cli/src/discover-actions.ts, discover-plan.ts, actions-cli.ts): discovery reads files only, the
 * proposal offers nothing but safe reads until the developer gives an access, the generated code serves the app's own routes over loopback, a re-run
 * changes only generated blocks, check refuses what must not be offered, and remove takes out exactly what init wrote.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsCheck, actionsInit, actionsRemove, actionsTry, olderVersion } from '../../src/actions-cli';
import { discover, fieldsIn, sensitiveWords } from '../../src/discover-actions';
import { checkProposal, generatedSource, mergeProposal, mountEdit, oldMount, operationIdOf, proposalFrom, servedNames, stripMount, updateRegions, type Proposal, type ServeKind } from '../../src/discover-plan';
import { run } from '../../src/main';
import { VERSION } from '../../src/origin';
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
/** The two lines of the block "offer" that were one in 0.2.3-rc1, and that one. */
const OFFER_BASE = / {4}\/\/ Where your app answers[^\r\n]*\r?\n {4}baseUrl: [^\r\n]*/, RC1_BASE = '    baseUrl: process.env.API_BASE_URL ?? plan.apiBaseUrl,   // where your app answers, as this server reaches it';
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
    expect(fieldsIn("const q = url.searchParams.get('q'); const { loaf, quantity } = await request.json(); req.query.limit")).toEqual({ query: ['q', 'limit'], body: ['loaf', 'quantity'], json: true });
    expect(fieldsIn('const body = await req.json(); save(body.name, body.email)')).toEqual({ body: ['name', 'email'], json: true });
    expect(fieldsIn("const form = await request.formData(); hire(form.get('bike'), form.get('day'))")).toEqual({ form: ['bike', 'day'] });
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

describe('lines an earlier version wrote for a framework that hands over by path are written anew', () => {
  // Before 0.3.0-preview.1 these three handed over /api/actions and below, and never the documents at the root of the website that tell an assistant how
  // customers sign in: in a Hono shop an AI coding assistant had installed (25 December 2026), no assistant could find the sign-in.
  const older = [
    { kind: 'koa', source: "const Koa = require('koa');\nconst { listener: herewideActions } = require('./herewide-actions.mjs'); // herewide:actions\nconst app = new Koa();\napp.use((ctx, next) => (ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/') ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); // herewide:actions\napp.listen(3000);\n", line: 3, want: /herewideAnswers\(ctx\.path\)/ },
    { kind: 'fastify', source: "import Fastify from 'fastify';\nimport { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = Fastify({ logger: true });\napp.addHook('onRequest', (request, reply, done) => { if (!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')) return done(); reply.hijack(); void herewideActions(request.raw, reply.raw); }); // herewide:actions\nawait app.listen({ port: 3000 });\n", line: 3, want: /herewideAnswers\(request\.raw\.url \?\? ''\)/ },
    { kind: 'hono', source: "import { Hono } from 'hono';\nimport { handler as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = new Hono();\napp.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => herewideActions(c.req.raw)); // herewide:actions\nexport default app;\n", line: 3, want: /herewideAnswers\(c\.req\.path\)/ },
  ] as const;
  for (const m of older) it(`${m.kind}: recognised, written as this version writes it, and the file without HereWide is the same as before`, () => {
    expect(oldMount(m.source)).toBe(true);
    const cjs = m.source.includes('require(');
    const e = mountEdit(m.source, { kind: m.kind, file: 'server.js', line: m.line, ident: 'app', module: cjs ? 'cjs' : 'esm' }, './herewide-actions.mjs')!;
    expect(e).not.toBeNull(); expect(e.text).toMatch(m.want); expect(e.added).toHaveLength(2);
    expect(e.text.split('\n').filter((l) => l.endsWith('// herewide:actions'))).toHaveLength(2); // the old lines are gone, not kept beside the new
    expect(oldMount(e.text)).toBe(false);
    expect(mountEdit(e.text, { kind: m.kind, file: 'server.js', line: m.line, ident: 'app', module: cjs ? 'cjs' : 'esm' }, './herewide-actions.mjs')).toBeNull(); // run again: nothing to do
    expect(stripMount(e.text)).toBe(stripMount(m.source));
  });
  it('what else stands on those lines stays: an import of the developer\'s own beside ours, and the names they chose', () => {
    // As it stood in the Hono shop: the marked import also brought in `actions`, which the shop's own pages use.
    const shop = "import { Hono } from 'hono';\nimport { actions as herewide, handler as hw } from './herewide-actions.mjs'; // herewide:actions\nconst site = new Hono();\n  site.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => hw(c.req.raw)); // herewide:actions\nsite.get('/', (c) => c.text(String(herewide)));\n";
    const e = mountEdit(shop, { kind: 'hono', file: 'app.js', line: 3, ident: 'site', module: 'esm' }, './herewide-actions.mjs')!;
    expect(e.text.split('\n')[1]).toBe("import { actions as herewide, handler as hw, answers as herewideAnswers } from './herewide-actions.mjs'; // herewide:actions");
    expect(e.text.split('\n')[3]).toBe('  site.use((c, next) => (herewideAnswers(c.req.path) ? hw(c.req.raw) : next())); // herewide:actions');
    expect(e.added.map((a) => a.line)).toEqual([2, 4]);
    expect(e.text.split('\n')).toHaveLength(shop.split('\n').length); // nothing added, nothing taken away
    // Windows line ends stay.
    expect(mountEdit(shop.replace(/\n/g, '\r\n'), { kind: 'hono', file: 'app.js', line: 3, ident: 'site', module: 'esm' }, './herewide-actions.mjs')!.text).toBe(e.text.replace(/\n/g, '\r\n'));
    // The line a developer was told to add by hand, with CommonJS.
    const koa = "const { listener: herewideActions } = require('./herewide-actions.mjs'); // herewide:actions\nconst app = new Koa();\napp.use((ctx, next) => (ctx.path.startsWith('/api/actions') ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); // herewide:actions\n";
    const k = mountEdit(koa, { kind: 'koa', file: 'server.js', line: 2, ident: 'app', module: 'cjs' }, './herewide-actions.mjs')!;
    expect(k.text.split('\n')[0]).toBe("const { listener: herewideActions, answers: herewideAnswers } = require('./herewide-actions.mjs'); // herewide:actions");
    expect(k.text.split('\n')[2]).toBe('app.use((ctx, next) => (herewideAnswers(ctx.path) ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); // herewide:actions');
  });
  it('a marked line that was changed by hand since is not guessed at: no edit, and the developer is told the lines', () => {
    const changed = "import { handler as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = new Hono();\napp.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => log(c) || herewideActions(c.req.raw)); // herewide:actions\n";
    expect(oldMount(changed)).toBe(true);
    expect(mountEdit(changed, { kind: 'hono', file: 'app.js', line: 2, ident: 'app', module: 'esm' }, './herewide-actions.mjs')).toBeNull();
  });
  it('lines of this version, Express and node:http are left as they are', () => {
    expect(oldMount("import express from 'express';\nimport { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = express();\napp.use(herewideActions); // herewide:actions\n")).toBe(false);
    expect(oldMount("const app = new Hono();\napp.use((c, next) => (herewideAnswers(c.req.path) ? herewideActions(c.req.raw) : next())); // herewide:actions\n")).toBe(false);
    // A line of the developer's own that looks alike is theirs: only marked lines count.
    expect(oldMount("app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => mine(c.req.raw));\n")).toBe(false);
  });
});

describe('one line serves it, and comes out exactly', () => {
  const mounts = [
    { kind: 'express', source: "import express from 'express';\n\nconst app = express();\napp.use(express.json());\napp.listen(3000);\n", line: 3, want: /^app\.use\(herewideActions\); \/\/ herewide:actions$/m },
    { kind: 'koa', source: "const Koa = require('koa');\nconst app = new Koa();\napp.listen(3000);\n", line: 2, want: /^app\.use\(\(ctx, next\) => \(herewideAnswers\(ctx\.path\) \? \(\(ctx\.respond = false\), herewideActions\(ctx\.req, ctx\.res\)\) : next\(\)\)\); \/\/ herewide:actions$/m },
    { kind: 'fastify', source: "import Fastify from 'fastify';\nconst app = Fastify({ logger: true });\nawait app.listen({ port: 3000 });\n", line: 2, want: /^app\.addHook\('onRequest', \(request, reply, done\) => \{ if \(!herewideAnswers\(request\.raw\.url \?\? ''\)\) return done\(\); reply\.hijack\(\); void herewideActions\(request\.raw, reply\.raw\); \}\); \/\/ herewide:actions$/m },
    { kind: 'hono', source: "import { Hono } from 'hono';\nconst app = new Hono();\nexport default app;\n", line: 2, want: /^app\.use\(\(c, next\) => \(herewideAnswers\(c\.req\.path\) \? herewideActions\(c\.req\.raw\) : next\(\)\)\); \/\/ herewide:actions$/m },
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
    const gen = readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8').replace("import { createActions as herewideCreate, fromOpenAPI } from 'herewide/actions';", 'const { createActions: herewideCreate, fromOpenAPI } = globalThis.__herewideActions;');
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
      expect(t.text()).toMatch(/Still to configure:[\s\S]*Analytics: the HereWide script was not found on http:\/\/127\.0\.0\.1:\d+\/ or in this project's files[^\n]*Add it with: npx herewide install[\s\S]*1 more read was found in your code and is offered to nobody: [^\n]* 3 that change something are offered to nobody too, and stay so unless you decide otherwise\.[\s\S]*npx herewide actions connect/);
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
    const mine = readFileSync(file, 'utf8').replace('// Your own actions in code, if you want any, go here', '// Your own actions in code, if you want any, go here\nconst mineToo = 1;').replace(OFFER_BASE, () => RC1_BASE).replace(/(:end offer) \(as written: \w+\)/, '$1'); // as 0.2.3-rc1 left it
    writeFileSync(file, mine);
    const proposal = JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal;
    const orderId = Object.keys(proposal.operations).find((k) => proposal.operations[k]!.path === '/api/orders')!;
    proposal.operations[orderId]!.access = 'verified-agent';
    writeFileSync(join(dir, 'herewide.actions.json'), `${JSON.stringify(proposal, null, 2)}\n`);
    const up = lines();
    expect(await actionsInit({ dir }, up.out)).toBe(0);
    expect(up.text()).toMatch(/herewide-actions\.mjs\s+updated: the generated block offer \(everything outside it is as it was\)/);
    expect(readFileSync(file, 'utf8')).toContain('const mineToo = 1;');
    expect(readFileSync(file, 'utf8')).not.toContain(RC1_BASE);
    expect((JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal).operations[orderId]!.access).toBe('verified-agent');

    // check: the order is now offered to verified agents and is a change with a risk: fine. SITE_HOSTS is still to do.
    const c = lines();
    expect(await actionsCheck({ dir }, c.out, {})).toBe(0);
    expect(c.text()).toMatch(/Offered to AI agents: 4: get_products \(everybody\), .*get_hours \(everybody\), post_orders \(verified agents\)/);
    expect(c.text()).toMatch(/Still to configure:[\s\S]*SITE_HOSTS/);

    // remove: the server file exactly as it was, the generated file the developer changed and the proposal they edited kept, and said so.
    const r = lines();
    // Until 25 December 2026 this ended with 0 and advised to uninstall the package, under two files that import it: the one kept, and the copy made above.
    expect(await actionsRemove({ dir }, r.out)).toBe(1);
    expect(r.text()).toMatch(/herewide-actions\.mjs:\d+ {2}import .* from 'herewide\/actions';/); expect(r.text()).not.toContain('uninstall herewide');
    expect(readFileSync(join(dir, 'server.mjs'), 'utf8')).toBe(EXPRESS_SERVER);
    expect(r.text()).toMatch(/restored server\.mjs \(exactly as it was before\)/);
    expect(r.text()).toMatch(/kept herewide-actions\.mjs \(you changed it after HereWide wrote it/);
    expect(r.text()).toMatch(/kept herewide\.actions\.json/);
    expect(existsSync(join(dir, '.herewide/install.json'))).toBe(false);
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
    writeFileSync(join(dir, 'served.mjs'), readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8').replace("import { createActions as herewideCreate, fromOpenAPI } from 'herewide/actions';", 'const { createActions: herewideCreate, fromOpenAPI } = globalThis.__herewideActions;'));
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
    const mine = fresh.replace('// herewide:generated:start serve', '// mine\n// herewide:generated:start serve').replace(/\/\/ herewide:generated:start imports[\s\S]*?\/\/ herewide:generated:end imports[^\n]*\n/, "import { createActions, fromOpenAPI, type OpenApiOperation } from 'herewide/actions';\nimport { readFileSync } from 'node:fs';\n").replace(/\n/g, '\r\n');
    // The block as 0.2.3-rc1 wrote it: one line where there are two now, and no fingerprint.
    const u = updateRegions(mine.replace(OFFER_BASE, () => RC1_BASE).replace(/(:end offer) \(as written: \w+\)/, '$1'), fresh);
    expect(u.updated).toEqual(['offer']);
    expect(u.missing).toEqual(['imports']);
    expect(u.text).toContain('// mine\r\n');
    expect(u.text).not.toMatch(/[^\r]\n/);
    expect(updateRegions(fresh, fresh).updated).toEqual([]);
  });
  // 25 December 2026: a coding assistant that gave HereWide to a marketplace added `connected` to the import of its own customers file, on the line HereWide
  // had written inside the block. `actions init` of a later version wrote the block anew, and the website stopped at once: "connected is not defined".
  // Carrying such names over was tried and stopped other websites (findings B4 and C1 to C7 of the same day): the block is left as it is instead.
  it('a block in which somebody added to the imports is left as it is, with or without a fingerprint', () => {
    const block = (lines: string[]) => ['// before', '// herewide:generated:start imports: written by `npx herewide actions init`, which re-writes it (your changes belong elsewhere)', ...lines, '// herewide:generated:end imports', 'export const mine = 1;', ''].join('\n');
    const PKG = "import { createActions, fromOpenAPI } from 'herewide/actions';", FS = "import { readFileSync } from 'node:fs';", OURS = "import { access } from './herewide-customers.mjs'; // herewide:customers";
    const fresh = block([PKG, FS, OURS]);
    for (const theirs of [
      [PKG, FS, OURS.replace('access', 'access, connected, helper as h')], [PKG, FS, OURS, "import { rates } from './lib/rates.js';"], [PKG, OURS, FS], [PKG, FS, OURS, ''], [FS, PKG], [PKG], [PKG, FS, OURS, '// ours'], [`// ${PKG}`, FS],
      [PKG.replace('fromOpenAPI', 'fromOpenAPI, somethingOlder'), FS], [PKG, FS, "import { was } from './herewide-older.mjs'; // herewide:older"],
    ]) for (const text of [block(theirs), block(theirs).replace(/\n/g, '\r\n'), block(theirs).replace(':end imports', ':end imports (as written: 0123456789ab)')]) {
      const u = updateRegions(text, fresh);
      expect(u.text).toBe(text); expect(u.updated).toEqual([]); expect(u.left).toMatchObject([{ name: 'imports', names: [], would: [PKG, FS, OURS] }]);
    }
    // As a whole one that an earlier version wrote, for any kind of project, with or without the customers' line: written anew.
    for (const own of [[PKG, FS], [PKG, FS, OURS], [`${PKG}  `, FS], [PKG.replace(' }', ', type OpenApiOperation }'), FS]]) expect(updateRegions(block(own), fresh), own.join()).toMatchObject({ text: fresh, left: [] });
  });
});

// 25 December 2026, an independent reader (findings B1 to B9): a run of `actions init` over a website of an earlier version stopped it, or took lines of the
// owner's away. What HereWide cannot tell is its own it leaves exactly as it is, and says what to do.
describe('what init cannot tell is its own, it leaves exactly as it is', () => {
  const HONO = "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/api/hours', (c) => c.json({ open: 9 }));\nexport default app;\n";
  const KOA = "import Koa from 'koa';\nimport Router from '@koa/router';\nconst app = new Koa();\nconst router = new Router();\nrouter.get('/api/hours', (ctx) => { ctx.body = { open: 9 }; });\napp.use(router.routes());\napp.listen(3000);\n";
  const FASTIFY = "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/api/hours', async () => ({ open: 9 }));\nawait app.listen({ port: 3000 });\n";
  const deps = { hono: { hono: '4' }, koa: { koa: '3', '@koa/router': '13' }, fastify: { fastify: '5' } }, source = { hono: HONO, koa: KOA, fastify: FASTIFY };
  type Kind = keyof typeof source;
  const OLD: Record<Kind, [RegExp, string]> = {
    hono: [/^app\.use\(\(c, next\).*$/m, "app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => herewideActions(c.req.raw)); // herewide:actions"],
    koa: [/^app\.use\(\(ctx, next\).*$/m, "app.use((ctx, next) => (ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/') ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); // herewide:actions"],
    fastify: [/^app\.addHook\(.*$/m, "app.addHook('onRequest', (request, reply, done) => { if (!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')) return done(); reply.hijack(); void herewideActions(request.raw, reply.raw); }); // herewide:actions"],
  };
  /** The block "serve" as v0.3.0-preview.1-rc3 wrote it. */
  const LISTENER = "// Express: app.use(listener). Koa: ctx.req and ctx.res. Fastify: request.raw and reply.raw. Anything else below /api/actions goes on to your app.\nexport const { listener } = actions.http('/api/actions', { hosts });";
  const RC3_SERVE: Record<Kind, string> = { koa: LISTENER, fastify: LISTENER, hono: "// Hono: app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => handler(c.req.raw))\nexport const { handler } = actions.http('/api/actions', { hosts });" };
  const SERVER = 'server.js', ACTIONS = 'herewide-actions.mjs';
  const get = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
  const edit = (d: string, f: string, how: (t: string) => string) => { const was = get(d, f), now = how(was); expect(now, f).not.toBe(was); writeFileSync(join(d, f), now); };
  const init = async (d: string, o: { dryRun?: boolean } = {}) => { const s = lines(); return { code: await actionsInit({ dir: d, ...o }, s.out), text: s.text() }; };
  /** A website as 0.3.0-preview.1-rc3 left it: the old lines, and blocks without a fingerprint. */
  const website = async (kind: Kind) => {
    const d = fresh({ 'package.json': JSON.stringify({ name: 's', type: 'module', dependencies: { ...deps[kind], herewide: '^0.3.0-preview.1' } }), [SERVER]: source[kind] });
    expect((await init(d)).code).toBe(0);
    edit(d, SERVER, (t) => t.replace(OLD[kind][0], () => OLD[kind][1]).replace(', answers as herewideAnswers', ''));
    edit(d, ACTIONS, (t) => t.replace(/ \(as written: \w+\)/g, '').replace(/(:start serve[^\n]*\n)[\s\S]*?(\/\/ herewide:generated:end serve)/, (_m, a: string, b: string) => `${a}${RC3_SERVE[kind]}\n${b}`));
    return d;
  };
  const NOT_THERE = /Nothing was written\./;

  it('an earlier version\'s website is brought up to date on all three, a second run writes nothing, and remove puts the server file back', async () => {
    for (const kind of ['hono', 'koa', 'fastify'] as const) {
      const d = await website(kind), r = await init(d);
      expect(r.text, kind).toMatch(/2 lines written anew/); expect(r.text).not.toMatch(/left as/);
      expect(get(d, SERVER)).toMatch(/herewideAnswers\((?:ctx\.path|c\.req\.path|request\.raw\.url \?\? '')\)/);
      expect(get(d, ACTIONS)).toMatch(/, answers \} = actions\.http/); expect(get(d, ACTIONS).match(/\(as written: [0-9a-f]{12}\)/g)).toHaveLength(3);
      expect((await init(d)).text).toMatch(/Everything is up to date: nothing to write\./);
      expect(stripMount(get(d, SERVER))).toBe(source[kind]);
    }
  });

  it('B1 a condition the owner added to the marked Fastify line is not dropped: the line stays, and the lines are printed', async () => {
    const at = (cond: string) => `import { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = Fastify();\napp.addHook('onRequest', (request, reply, done) => { if (${cond}) return done(); reply.hijack(); void herewideActions(request.raw, reply.raw); }); // herewide:actions\n`;
    const go = (cond: string) => mountEdit(at(cond), { kind: 'fastify', file: SERVER, line: 2, ident: 'app', module: 'esm' }, './herewide-actions.mjs');
    const written = "!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')";
    for (const c of [written, "!request.raw.url?.startsWith('/api/actions')", written.replace(' ?? ', '  ??  ')]) expect(go(c)?.text, c).toContain("if (!herewideAnswers(request.raw.url ?? '')) return done();");
    for (const c of [`${written} || !allowed(request)`, `!allowed(request) || ${written}`, `${written} || request.headers['x-closed']`, "!request.raw.url?.startsWith('/api/actions/mcp')"]) expect(go(c), c).toBeNull();
    const d = await website('fastify');
    edit(d, SERVER, (t) => t.replace("?? '')) return", "?? '') || !allowed(request)) return"));
    const was = get(d, SERVER), r = await init(d);
    expect(get(d, SERVER)).toBe(was);
    expect(r.text).toMatch(/the lines of HereWide in server\.js are not as it wrote them, so they were left as they are/);
    expect(r.text).toContain("app.addHook('onRequest', (request, reply, done) => { if (!answers(request.raw.url ?? '')) return done();");
  });

  it('B2 the server never asks for a name the actions file does not export: the serve block taken over by its owner', async () => {
    for (const kind of ['hono', 'koa'] as const) {
      const d = await website(kind);
      edit(d, ACTIONS, (t) => t.replace(/\/\/ herewide:generated:(?:start|end) serve[^\n]*\n/g, ''));
      const was = get(d, SERVER), r = await init(d);
      expect(servedNames(get(d, ACTIONS))).toEqual([]);
      expect(get(d, SERVER)).toBe(was);
      expect(r.text).toMatch(/first, see that herewide-actions\.mjs exports answers, from its actions\.http/);
      expect(r.text).toMatch(/lines of HereWide in server\.js were left as they are, because the block serve in herewide-actions\.mjs was/);
      // An export of the owner's own is no reason to change the server file, whatever its name: the lines are printed, for them to write.
      edit(d, ACTIONS, (t) => t.replace(' } = actions.http', ', answers } = actions.http'));
      const again = await init(d); expect(get(d, SERVER)).toBe(was); expect(again.text).toMatch(/import \{ (?:handler|listener), answers \} from/);
    }
    // Neither does a first mount.
    const d = await website('hono');
    edit(d, SERVER, () => HONO); edit(d, ACTIONS, (t) => t.replace(/\/\/ herewide:generated:start serve[\s\S]*:end serve\n/, ''));
    expect((await init(d)).text).toMatch(/exports handler and answers, from its/); expect(get(d, SERVER)).toBe(HONO);
  });
  it('B2 what the server may ask for is what the block of HereWide gives, and nothing else in the file', () => {
    const of = (serve: ServeKind, more = '') => servedNames(`${generatedSource({ ts: serve === 'node', next: false, cjs: false, planRel: './herewide.actions.json', serve })}${more}`);
    expect(of('hono')).toEqual(['handler', 'answers']); expect(of('koa')).toEqual(['listener', 'answers']); expect(of('node')).toEqual(['listener', 'withActions']);
    expect(of('next-app', 'export const { answers } = x;\nexport function handler() {}\n')).toEqual([]);
  });

  it('B3 an installer newer than the package in the website writes nothing, and says the way out', async () => {
    const d = await website('hono'), put = (v: unknown) => { mkdirSync(join(d, 'node_modules/herewide'), { recursive: true }); writeFileSync(join(d, 'node_modules/herewide/package.json'), JSON.stringify({ name: 'herewide', version: v })); };
    const files = () => [SERVER, ACTIONS, 'herewide.actions.json', '.herewide/install.json'].map((f) => get(d, f)), was = files();
    put('0.2.2');
    for (const dryRun of [true, false]) {
      const r = await init(d, { dryRun });
      expect(r.code).toBe(1);
      expect(r.text).toBe(`This is the installer of herewide ${VERSION}; this website has herewide 0.2.2. Run npm install herewide@${VERSION} first, or use the installer that came with it: npx herewide@0.2.2 actions init. Nothing was written.`);
      expect(files()).toEqual(was);
    }
    put(VERSION); // the same version goes on
    const r = await init(d); expect(r.code).toBe(0); expect(r.text).toMatch(/2 lines written anew/);
  });
  it('B3 versions are compared as numbers, a preview before the version it leads to', () => {
    for (const [a, b] of [['0.2.2', '0.3.0'], ['0.9.0', '0.10.0'], ['0.3.0-preview.1', '0.3.0'], ['0.2.10', '0.3.0-preview.1'], ['1.9.9', '2.0.0'], ['0.3.0-preview.1', '0.3.0-preview.2']] as const) { expect(olderVersion(a, b), `${a} ${b}`).toBe(true); expect(olderVersion(b, a)).toBe(false); }
    for (const [a, b] of [['0.3.0', '0.3.0'], ['0.3.0-preview.1', '0.3.0-preview.1'], ['0.3.0+a', '0.3.0+b'], ['what', '0.3.0']] as const) expect(olderVersion(a, b), `${a} ${b}`).toBe(false);
  });

  const FS = "import { readFileSync } from 'node:fs';";
  const OWN: Array<[string, string]> = [
    ['an import split over lines', `${FS}\nimport {\n  a,\n  b,\n} from './mine.mjs';`], ['a default import', `${FS}\nimport a from './mine.mjs';`], ['a default import and a named one', `${FS}\nimport d, { a } from './mine.mjs';`],
    ['everything of a file', `${FS}\nimport * as a from './mine.mjs';`], ['a file only loaded, and code after it', `${FS}\nimport './mine.mjs'; globalThis.a = 1;`], ['a package', `${FS}\nimport { join as a } from 'node:path';`],
    ['a name more from node:fs', "import { readFileSync, existsSync as a } from 'node:fs';"], ['a constant', `${FS}\nconst a = 1;`],
  ];
  it.each(OWN)('B4 a block an earlier version wrote that now holds %s is left as it is, and what this version writes there is printed', async (_name, own) => {
    const d = await website('hono');
    edit(d, ACTIONS, (t) => t.replace(FS, () => own)); edit(d, ACTIONS, (t) => `${t}export const sum = String(a);\n`);
    const block = (t: string) => /\/\/ herewide:generated:start imports[\s\S]*?:end imports[^\n]*/.exec(t)![0], was = block(get(d, ACTIONS)), r = await init(d);
    expect(block(get(d, ACTIONS))).toBe(was); expect(get(d, ACTIONS)).toContain('export const sum');
    expect(r.text).toMatch(/the block imports is not word for word one that HereWide wrote, so it was left as it is\./);
    expect(r.text).toContain(`       import { createActions as herewideCreate, fromOpenAPI } from 'herewide/actions';\n       ${FS}\n`);
    expect(r.text).not.toContain('your own lines are kept');
    // The other block and the server are HereWide's own still, and are brought up to date.
    expect(get(d, SERVER)).toContain('herewideAnswers(c.req.path)'); expect(servedNames(get(d, ACTIONS))).toEqual(['handler', 'answers']);
    // A second run changes nothing and says so again.
    const twice = [get(d, SERVER), get(d, ACTIONS)], again = await init(d); expect([get(d, SERVER), get(d, ACTIONS)]).toEqual(twice); expect(again.text).toMatch(/block imports is not word for word/); expect(again.text).toMatch(NOT_THERE);
  });
  it('B4 a block this version wrote and somebody changed is known by its fingerprint: left, and what this version would write is printed', async () => {
    const d = await website('hono'); await init(d);
    // As written, by another version: its own text, so it is written anew.
    const file = get(d, ACTIONS), offer = (t: string) => updateRegions(t, file.replace('for (const d of api.definitions)', 'for (const def of api.definitions)').replace(/(:end offer) \(as written: \w+\)/, '$1 (as written: 0123456789ab)'));
    expect(offer(file)).toMatchObject({ updated: ['offer'], left: [] });
    const changed = file.replace("    ...(apiHeaders ? { headers: apiHeaders } : {}),", "    ...(apiHeaders ? { headers: apiHeaders } : {}),\n    timeoutMs: 2000,");
    expect(offer(changed)).toMatchObject({ text: changed, updated: [], left: [{ name: 'offer', why: 'changed' }] });
    expect(offer(changed.replace(/\n/g, '\r\n')).text).toBe(changed.replace(/\n/g, '\r\n')); expect(offer(file.replace(/\n/g, '\r\n')).left).toEqual([]); // line ends are no change
    writeFileSync(join(d, ACTIONS), changed);
    const r = await init(d);
    expect(get(d, ACTIONS)).toBe(changed);
    expect(r.text).toMatch(/herewide-actions\.mjs: the block offer was changed by hand, so it was left as it is\./); expect(r.text).toMatch(/This version would have written there[^\n]*:\n\s+const planUrl/); expect(r.text).toMatch(NOT_THERE);
    // Put back as it was, there is nothing to say.
    writeFileSync(join(d, ACTIONS), file); expect((await init(d)).text).toMatch(/Everything is up to date/);
  });
  it('B4 a name or an import added inside a block is never carried into another text: the block stays, and the website\'s file as it was', async () => {
    const d = await website('hono');
    writeFileSync(join(d, 'mine.mjs'), 'export const a = 1;\n'); edit(d, ACTIONS, (t) => t.replace(FS, `import { a } from './mine.mjs';\n${FS}`));
    const imports = (t: string) => t.slice(0, t.indexOf(':end imports')), was = imports(get(d, ACTIONS)), r = await init(d);
    expect(r.text).toMatch(/updated: the generated blocks offer, serve/); expect(r.text).toMatch(/block imports is not word for word/); expect(imports(get(d, ACTIONS))).toBe(was);
    const twice = get(d, ACTIONS); expect((await init(d)).text).toMatch(NOT_THERE); expect(get(d, ACTIONS)).toBe(twice);
  });
  it('B4 a block is not written anew where the rest of the file would then lack a name, or have it twice', () => {
    const old = generatedSource({ ts: false, next: false, cjs: false, planRel: './herewide.actions.json', serve: 'hono' }), bundled = generatedSource({ ts: false, next: true, cjs: false, planRel: './herewide.actions.json', serve: 'next-app' });
    // Their own code reads a file with HereWide's import; the project was moved to a framework that bundles since.
    const u = updateRegions(`${old}export const words = readFileSync('words.txt');\n`, bundled);
    expect(u.updated).toEqual([]); expect(u.left).toMatchObject([{ name: 'imports', why: 'names', names: ['readFileSync'] }, { name: 'offer', why: 'names', names: ['planFile'] }]);
    expect(updateRegions(old, bundled).left).toEqual([]);
    // They have an `answers` of their own.
    const before = `${old.replace(/\/\/ Hono: [\s\S]*?(?=\n\/\/ herewide:generated:end serve)/, () => RC3_SERVE.hono).replace(/ \(as written: \w+\)/g, '')}const answers = 42;\n`;
    expect(updateRegions(before, old).left).toMatchObject([{ name: 'serve', why: 'names', names: ['answers'] }]);
  });

  it('B5 a comma after the last name of the marked import does no harm, with import and with require; any other shape is left', () => {
    const line = "\nconst app = new Hono();\napp.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => herewideActions(c.req.raw)); // herewide:actions\n";
    const first = (imp: string, module: 'esm' | 'cjs' = 'esm') => mountEdit(`${imp} // herewide:actions${line}`, { kind: 'hono', file: SERVER, line: 2, ident: 'app', module }, './herewide-actions.mjs')?.text.split('\n')[0];
    expect(first("import { handler as herewideActions, } from './herewide-actions.mjs';")).toBe("import { handler as herewideActions, answers as herewideAnswers } from './herewide-actions.mjs'; // herewide:actions");
    expect(first("import {handler as herewideActions,actions,} from './herewide-actions.mjs'")).toBe("import { handler as herewideActions, actions, answers as herewideAnswers } from './herewide-actions.mjs' // herewide:actions");
    expect(first("const { handler: herewideActions, } = require('./herewide-actions.mjs');", 'cjs')).toBe("const { handler: herewideActions, answers: herewideAnswers } = require('./herewide-actions.mjs'); // herewide:actions");
    for (const other of ["import h, { handler as herewideActions } from './herewide-actions.mjs';", "import { handler as herewideActions /* ours */ } from './herewide-actions.mjs';", "import { handler as herewideActions } from './elsewhere.mjs';", "import { handler as other } from './herewide-actions.mjs';", "const { handler: herewideActions = no } = require('./herewide-actions.mjs');"]) expect(first(other), other).toBeUndefined();
  });

  it('B7 a name herewideAnswers of the owner\'s own is not declared a second time, in a first mount or a later one', async () => {
    const d = await website('hono'); edit(d, SERVER, (t) => t.replace('const app = new', 'const herewideAnswers = 1;\nconst app = new'));
    const was = get(d, SERVER), r = await init(d);
    expect(get(d, SERVER)).toBe(was); expect(r.text).toContain('app.use((c, next) => (answers(c.req.path) ? handler(c.req.raw) : next()));');
    for (const taken of ['const herewideAnswers = 1;', 'const herewideActions = 1;']) expect(mountEdit(`${HONO}${taken}\n`, { kind: 'hono', file: SERVER, line: 2, ident: 'app', module: 'esm' }, './herewide-actions.mjs'), taken).toBeNull();
  });

  it('B8 an old line a formatter split over several lines: left, and the lines to write are printed until they are there', async () => {
    const split: Record<Kind, string> = {
      hono: "app.on(\n  ['GET', 'POST'],\n  ['/api/actions', '/api/actions/*'],\n  (c) => herewideActions(c.req.raw),\n); // herewide:actions",
      koa: "app.use((ctx, next) =>\n  ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/')\n    ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res))\n    : next(),\n); // herewide:actions",
      fastify: "app.addHook('onRequest', (request, reply, done) => {\n  if (!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')) return done();\n  reply.hijack();\n  void herewideActions(request.raw, reply.raw);\n}); // herewide:actions",
    };
    for (const kind of ['hono', 'koa', 'fastify'] as const) {
      const d = await website(kind); edit(d, SERVER, (t) => t.replace(OLD[kind][1], () => split[kind]));
      const was = get(d, SERVER), r = await init(d);
      expect(get(d, SERVER), kind).toBe(was); expect(r.text, kind).toMatch(/Put these in their place/); expect(r.text).toMatch(/import \{ (?:handler|listener), answers \} from '\.\/herewide-actions\.mjs';/);
      // Written by hand as printed, on their marked lines: nothing more to say.
      edit(d, SERVER, (t) => t.replace(split[kind], () => `${/^\s+(app\.(?:use|addHook)\(.*?;)(?: {3}\/\/.*)?$/m.exec(r.text)![1]} // herewide:actions`).replace(/import \{ \w+ as herewideActions \}/, kind === 'hono' ? 'import { handler, answers }' : 'import { listener, answers }'));
      expect((await init(d)).text, kind).toMatch(/Everything is up to date/);
    }
  });

  it('B9 an import inside a comment does not come back as code: the block is left with the comment in it', async () => {
    const d = await website('hono'); edit(d, ACTIONS, (t) => t.replace(FS, `${FS}\n/* not now\nimport { gone } from './gone.mjs';\n*/\n// import { neither } from './gone.mjs';`));
    const r = await init(d);
    expect(r.text).toMatch(/block imports is not word for word/); expect(get(d, ACTIONS)).toContain("/* not now\nimport { gone } from './gone.mjs';\n*/\n// import { neither }");
  });

  // The eighteenth look (25 December 2026, findings C1 to C9): what a second run still did to a website that worked.
  const STOP = '  for (const d of api.definitions) actions.define(d);\n', other = (d: string) => get(d, ACTIONS).replace(/\/\/ herewide:generated:start offer[\s\S]*?:end offer[^\n]*/, '');
  const offerOf = (t: string) => /\/\/ herewide:generated:start offer[\s\S]*?:end offer[^\n]*/.exec(t)![0];
  it('C1 a line the owner commented out, deleted, moved or changed in a block of an earlier version stays so, and what they stopped is not offered again', async () => {
    for (const how of [(t: string) => t.replace(STOP, `  // ${STOP}`), (t: string) => t.replace(STOP, ''), (t: string) => t.replace(STOP, `${STOP}${STOP}`), (t: string) => t.replace(`${STOP}}\n`, `}\n${STOP}`), (t: string) => t.replace(STOP, STOP.replace('define(d)', 'define(d) ;'))]) {
      const d = await website('hono'); edit(d, ACTIONS, how);
      const was = offerOf(get(d, ACTIONS)), r = await init(d);
      expect(offerOf(get(d, ACTIONS))).toBe(was); expect(r.text).toMatch(/block offer is not word for word one that HereWide wrote, so it was left as it is\./); expect(r.text).toContain(`       ${STOP}`);
      expect(other(d)).toContain('answers } = actions.http'); // the rest is brought up to date
    }
    // A block switched off as a whole, in a comment, stays off, and the server does not ask for what it would have given.
    const d = await website('hono'); edit(d, ACTIONS, (t) => t.replace(/(\/\/ herewide:generated:start serve[\s\S]*:end serve)/, '/*\n$1\n*/'));
    const was = [get(d, SERVER), get(d, ACTIONS).slice(get(d, ACTIONS).indexOf('/*\n'))]; await init(d);
    expect([get(d, SERVER), get(d, ACTIONS).slice(get(d, ACTIONS).indexOf('/*\n'))]).toEqual(was);
  });
  it.each(["const [questions, answers] = [['a'], ['b']];", 'let asked = 0, answers = 0;', 'const asked = 1,\n  answers = 2;', 'const { faq: { answers } } = { faq: { answers: 1 } };', 'export default function answers() { return 1; }', "import answers from './faq.mjs';"])('C2 a name of the owner\'s own is not brought in a second time, however it is declared: %s', async (own) => {
    for (const kind of ['hono', 'koa'] as const) {
      const d = await website(kind); edit(d, ACTIONS, (t) => `${t}${own}\n`);
      const was = get(d, SERVER), r = await init(d);
      expect(get(d, ACTIONS)).toContain(RC3_SERVE[kind]); expect(get(d, SERVER)).toBe(was);
      expect(r.text).toMatch(/block serve was left as it is, because your website may use names that would come or go with it \(answers\)\./);
    }
    // In a comment it is nobody's name.
    const d = await website('hono'); edit(d, ACTIONS, (t) => `${t}/* ${own} */\n// answers\n`); expect((await init(d)).text).toMatch(/2 lines written anew/);
  });
  it('C3 an export of the owner\'s own called answers is not asked for by the server: its file stays as it is, and the lines are printed', async () => {
    for (const kind of ['hono', 'koa', 'fastify'] as const) {
      const d = await website(kind); edit(d, ACTIONS, (t) => `${t}export const answers = { opening: 'nine' };\n`);
      const was = get(d, SERVER), r = await init(d);
      expect(get(d, SERVER), kind).toBe(was); expect(r.text).not.toMatch(/written anew/); expect(r.text).toMatch(/import \{ (?:handler|listener), answers \} from '\.\/herewide-actions\.mjs';/);
    }
  });
  it('C4 a name the server may import is not taken away when package.json names another framework since', async () => {
    const node = "import { createServer } from 'node:http';\nconst site = (q, a) => { a.end('x'); };\ncreateServer(site).listen(3000);\n", spec = JSON.stringify({ openapi: '3.1.0', paths: { '/a': { get: { operationId: 'a' } } } });
    const n = fresh({ 'package.json': JSON.stringify({ type: 'module', dependencies: { herewide: '*' } }), 'openapi.json': spec, [SERVER]: node }); await init(n);
    for (const [d, more, name] of [[n, 'express', 'withActions'], [n, 'hono', 'withActions'], [await website('hono'), 'express', 'handler'], [await website('koa'), 'hono', 'listener']] as const) {
      edit(d, 'package.json', (t) => t.replace('"dependencies":{', `"dependencies":{"${more}":"*",`));
      const was = servedNames(get(d, ACTIONS)), server = get(d, SERVER), r = await init(d);
      expect(was).toContain(name); expect(servedNames(get(d, ACTIONS))).toEqual(was); expect(get(d, SERVER)).toBe(server); expect(r.text).toMatch(new RegExp(`block serve was left as it is, because .*\\(.*${name}`));
    }
  });
  it('C6 the number after a preview\'s name counts: an installer of preview.10 does not write over preview.9', () => {
    for (const [a, b] of [['0.3.0-preview.9', '0.3.0-preview.10'], ['0.3.0-preview.1', '0.3.0-preview.2'], ['0.3.0-preview', '0.3.0-preview.1'], ['v0.2.0', '0.3.0']] as const) { expect(olderVersion(a, b), `${a} ${b}`).toBe(true); expect(olderVersion(b, a)).toBe(false); }
    expect(olderVersion('0.3.0-preview.10', '0.3.0-preview.10')).toBe(false);
  });
  it('C7 a comment the owner wrote inside a block of an earlier version stays, and it is said that the block was left', async () => {
    const d = await website('hono'); edit(d, ACTIONS, (t) => t.replace('  const api = fromOpenAPI(spec, {', '  // Anna, 3 Dec: do not raise this before the contract is signed\n  const api = fromOpenAPI(spec, {'));
    const was = offerOf(get(d, ACTIONS)), r = await init(d); expect(offerOf(get(d, ACTIONS))).toBe(was); expect(r.text).toMatch(/block offer is not word for word/);
    // On a marker line as well.
    const e = await website('hono'); edit(e, ACTIONS, (t) => t.replace(':end offer', ':end offer (Anna: ask me first)')); await init(e); expect(get(e, ACTIONS)).toContain('Anna: ask me first');
  });
  it('C9 the package is looked for from the folder\'s real path, and one that cannot be read stops the run', async () => {
    const root = fresh({ 'node_modules/herewide/package.json': '{"version":"0.2.2"}', 'sites/shop/package.json': JSON.stringify({ type: 'module', dependencies: { hono: '4', herewide: '*' } }), [`sites/shop/${SERVER}`]: HONO }), link = join(fresh({}), 'opened');
    symlinkSync(join(root, 'sites/shop'), link, 'junction');
    try {
      const r = await init(link); expect([r.code, r.text]).toEqual([1, expect.stringMatching(/this website has herewide 0\.2\.2\. .*Nothing was written\.$/)]);
      writeFileSync(join(root, 'node_modules/herewide/package.json'), '{');
      const b = await init(link); expect([b.code, b.text]).toEqual([1, expect.stringMatching(/node_modules\/herewide\/package\.json cannot be read, so the version of herewide in this website is not known\. .*Nothing was written\.$/)]);
      expect(get(root, `sites/shop/${SERVER}`)).toBe(HONO); expect(existsSync(join(root, 'sites/shop', ACTIONS))).toBe(false);
    } finally { if (process.platform === 'win32') rmdirSync(link); else unlinkSync(link); } // a junction on Windows goes with rmdir; elsewhere it is a symbolic link, which rmdir refuses (ENOTDIR)
  });
});
