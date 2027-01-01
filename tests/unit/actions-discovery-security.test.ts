/**
 * Finding an operation is not permission to offer it (packages/cli/src/actions/openapi-security.ts, openapi.ts, discover-actions.ts, discover-plan.ts,
 * actions-cli.ts). An independent review found a read proposed for everybody because it was a GET with a harmless name, although the OpenAPI description
 * required a bearer token for it. These scenarios are independent of that one case: OpenAPI security read as the specification says (global, operation
 * override, `security: []`, optional `{}`), each kind of security scheme, Swagger 2.0, a description without security, code-discovered routes behind
 * sign-in, the import refusing to lend the business's own credential to a caller its API would not let in, and a re-run never offering anything new.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsCheck, actionsInit, operationsOf } from '../../src/actions-cli';
import * as library from '../../src/actions/index';
import { createActions, fromOpenAPI } from '../../src/actions/index';
import { securityOf } from '../../src/actions/openapi-security';
import { discover } from '../../src/discover-actions';
import { proposalFrom } from '../../src/discover-plan';
import { checkProposal, generatedSource, mergeProposal, type Proposal } from '../../src/discover-plan';

const dirs: string[] = [];
const fresh = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), 'hw-discovery-security-'));
  dirs.push(d);
  for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); }
  return d;
};
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const lines = () => { const l: string[] = []; return { l, out: (s: string) => l.push(s), text: () => l.join('\n') }; };
const proposalIn = (dir: string) => JSON.parse(readFileSync(join(dir, 'herewide.actions.json'), 'utf8')) as Proposal;

const OK = { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } } };
const ID = [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }];
/** A shop whose API needs a bearer token unless an operation says otherwise. */
const SHOP = {
  openapi: '3.0.3', info: { title: 'Shop', version: '1' },
  components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  security: [{ bearerAuth: [] }],
  paths: {
    '/catalogue': { get: { operationId: 'listCatalogue', summary: 'The whole catalogue', security: [], responses: OK } },
    '/account/orders': { get: { operationId: 'listMyOrders', summary: 'Your orders', responses: OK } },
    // The reviewer's shape: a GET with a harmless name, private only because the global security applies to it.
    '/stock/{id}': { get: { operationId: 'getStock', summary: 'Stock of an item', parameters: ID, responses: OK } },
    '/products/{id}': { get: { operationId: 'getProduct', summary: 'One product', security: [{}, { bearerAuth: [] }], parameters: ID, responses: OK } },
    '/basket': { post: { operationId: 'addToBasket', summary: 'Add to the basket', security: [], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { sku: { type: 'string' } } } } } }, responses: OK } },
  },
};
const PKG = JSON.stringify({ name: 'shop', type: 'module', dependencies: { herewide: '^0.2.2' } });

describe('what an OpenAPI description says about sign-in', () => {
  const op = (spec: unknown, path: string, m = 'get') => (spec as { paths: Record<string, Record<string, unknown>> }).paths[path]![m];
  it('operation overrides global; [] is public; {} among the alternatives is optional; inherited global applies', () => {
    expect(securityOf(SHOP, op(SHOP, '/catalogue'))).toMatchObject({ state: 'public', from: 'operation' });
    expect(securityOf(SHOP, op(SHOP, '/account/orders'))).toMatchObject({ state: 'required', from: 'global', text: 'requires bearer auth (bearerAuth)', headers: ['authorization'] });
    expect(securityOf(SHOP, op(SHOP, '/stock/{id}')).state).toBe('required');
    expect(securityOf(SHOP, op(SHOP, '/products/{id}'))).toMatchObject({ state: 'optional', from: 'operation' });
    expect(securityOf(SHOP, op(SHOP, '/products/{id}')).text).toMatch(/bearer auth \(bearerAuth\).*sign-in optional/);
    expect(securityOf({ ...SHOP, security: undefined }, { security: [{}] }).state).toBe('public');
  });

  it('names every kind of scheme, AND within a requirement and OR between them', () => {
    const spec = { openapi: '3.1.0', components: { securitySchemes: {
      key: { type: 'apiKey', in: 'header', name: 'X-API-Key' }, q: { type: 'apiKey', in: 'query', name: 'api_key' }, jar: { type: 'apiKey', in: 'cookie', name: 'sid' },
      basic: { type: 'http', scheme: 'basic' }, oauth: { type: 'oauth2', flows: {} }, oidc: { type: 'openIdConnect', openIdConnectUrl: 'https://id.example/.well-known/openid-configuration' }, mtls: { type: 'mutualTLS' },
    } }, paths: {} };
    expect(securityOf(spec, { security: [{ key: [] }] })).toMatchObject({ state: 'required', text: 'requires an API key in the X-API-Key header (key)', headers: ['x-api-key'] });
    expect(securityOf(spec, { security: [{ q: [] }] }).text).toBe('requires an API key in the api_key query parameter (q)');
    expect(securityOf(spec, { security: [{ jar: [] }] }).headers).toEqual(['cookie']);
    expect(securityOf(spec, { security: [{ basic: [] }] }).text).toBe('requires basic auth (basic)');
    expect(securityOf(spec, { security: [{ oauth: ['orders:read'] }] }).text).toBe('requires OAuth 2 (oauth, scopes orders:read)');
    expect(securityOf(spec, { security: [{ oidc: [] }] }).text).toBe('requires OpenID Connect (oidc)');
    expect(securityOf(spec, { security: [{ mtls: [] }] }).text).toBe('requires a client certificate (mutual TLS, mtls)');
    expect(securityOf(spec, { security: [{ key: [], basic: [] }, { oauth: [] }] }).text).toBe('requires an API key in the X-API-Key header (key) and basic auth (basic) or OAuth 2 (oauth)');
  });

  it('anything it cannot read is taken as protected, never as public', () => {
    expect(securityOf({ components: { securitySchemes: {} } }, { security: [{ ghost: [] }] })).toMatchObject({ state: 'required', text: 'requires ghost (not described in securitySchemes)' });
    expect(securityOf({}, { security: 'bearer' }).state).toBe('required');
    expect(securityOf({}, { security: [null] }).state).toBe('required');
    expect(securityOf({ paths: {} }, {})).toMatchObject({ state: 'none', text: '' });
  });

  it('Swagger 2.0: securityDefinitions and its basic type are read too (the installer itself still asks for OpenAPI 3)', () => {
    const swagger = { swagger: '2.0', securityDefinitions: { basic: { type: 'basic' }, key: { type: 'apiKey', in: 'header', name: 'api_key' } }, security: [{ basic: [] }], paths: { '/pets': { get: { operationId: 'listPets', responses: { 200: { description: 'ok' } } } } } };
    expect(securityOf(swagger, swagger.paths['/pets'].get)).toMatchObject({ state: 'required', text: 'requires basic auth (basic)' });
    expect(securityOf(swagger, { security: [{ key: [] }] }).text).toBe('requires an API key in the api_key header (key)');
    expect(securityOf(swagger, { security: [] }).state).toBe('public');
    expect(() => operationsOf(swagger)).toThrow(/3\.0 and 3\.1/);
  });
});

describe('actions init from an OpenAPI description: only what anybody may call is suggested for everybody', () => {
  it('global bearer with overrides: the public catalogue and the optional product are offered, the inherited private reads are not', async () => {
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(SHOP) });
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    const p = proposalIn(dir).operations;
    expect(p.listCatalogue).toMatchObject({ access: 'public', risk: 'read' });
    expect(p.listCatalogue!.security).toBeUndefined();
    expect(p.getProduct).toMatchObject({ access: 'public', security: expect.stringMatching(/sign-in optional/) });
    expect(p.getStock).toMatchObject({ access: null, risk: 'read', security: 'requires bearer auth (bearerAuth)' });
    expect(p.getStock!.sensitive).toBeUndefined(); // nothing in its name: the description alone keeps it back
    expect(p.listMyOrders).toMatchObject({ access: null, security: 'requires bearer auth (bearerAuth)', sensitive: ['personal data'] });
    expect(p.addToBasket).toMatchObject({ access: null, risk: 'write' });
    // Plain words: which operations need the developer's decision, and why.
    expect(o.text()).toMatch(/get_stock\s+requires bearer auth \(bearerAuth\) in your OpenAPI/);
    expect(o.text()).toMatch(/Need your decision \(2\): GET \/account\/orders, GET \/stock\/\{id\}/);
  });

  it('an apiKey-secured description: nothing is suggested for everybody, and the key is named', async () => {
    const spec = { openapi: '3.1.0', info: { title: 'Prices', version: '1' }, components: { securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } } }, security: [{ ApiKey: [] }],
      paths: { '/prices': { get: { operationId: 'getPrices', summary: 'Today\'s prices', responses: OK } }, '/opening-hours': { get: { operationId: 'getHours', summary: 'Hours', responses: OK } } } };
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(spec) });
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    const p = proposalIn(dir).operations;
    for (const id of ['getPrices', 'getHours']) expect(p[id]).toMatchObject({ access: null, security: 'requires an API key in the X-API-Key header (ApiKey)' });
  });

  it('a description without any security: safe reads are still offered (the installer stays convenient), sensitive names are not', async () => {
    const spec = { openapi: '3.1.0', info: { title: 'Cafe', version: '1' }, paths: {
      '/menu': { get: { operationId: 'getMenu', summary: 'Menu', responses: OK } },
      '/customers/{id}': { get: { operationId: 'getCustomer', summary: 'A customer', parameters: ID, responses: OK } },
    } };
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(spec) });
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    const p = proposalIn(dir).operations;
    expect(p.getMenu).toMatchObject({ access: 'public' });
    expect(p.getCustomer).toMatchObject({ access: null, sensitive: ['personal data'] });
  });

  it('a Swagger 2.0 file is not used to propose anything', async () => {
    const dir = fresh({ 'package.json': PKG, 'swagger.json': JSON.stringify({ swagger: '2.0', info: { title: 'x', version: '1' }, paths: { '/a': { get: { operationId: 'getA', responses: { 200: { description: 'ok' } } } } } }) });
    expect(discover(dir).openapi[0]).toMatchObject({ error: 'Swagger 2.0: convert it to OpenAPI 3 first' });
  });

  it('--from writes no public access for what the description protects or what looks sensitive', async () => {
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(SHOP) });
    const o = lines();
    expect(await actionsInit({ dir, from: 'openapi.json' }, o.out)).toBe(0);
    const text = readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8');
    expect(text).toContain("listCatalogue: { access: 'public', name: 'list_catalogue' }");
    expect(text).toContain("getProduct: { access: 'public', name: 'get_product' }");
    expect(text).toMatch(/getStock: \{ name: 'get_stock' \/\* , access: 'signed-in' \*\/ \},.*requires bearer auth \(bearerAuth\) in your OpenAPI: your decision/);
    expect(text).toMatch(/listMyOrders: \{ name: 'list_my_orders' \/\* , access: 'signed-in' \*\/ \}/);
    expect(text).not.toMatch(/(getStock|listMyOrders): \{ access/);
    expect(o.text()).toMatch(/Need your decision \(your OpenAPI protects them\): GET \/account\/orders \(requires bearer auth/);
  });
});

describe('check: what the API protects is not offered beyond its own people without an explicit decision', () => {
  const proposal = (ops: Proposal['operations']): Proposal => ({ about: '', how: {}, source: { openapi: './openapi.json' }, apiBaseUrl: 'http://localhost:3000', generated: { file: 'a.mjs', serve: 'express' }, operations: ops });
  const CODE = 'createActions({ standalone: true, user: (r) => null }); const api = fromOpenAPI(spec, {});\nconst apiHeaders = undefined;';
  const stock = { method: 'GET', path: '/stock/{id}', from: 'openapi.json', risk: 'read' as const, name: 'get_stock', security: 'requires bearer auth (bearerAuth)' };
  const problems = (p: Proposal) => checkProposal(p, CODE, SHOP, { SITE_HOSTS: 'shop.example' }).findings.filter((f) => f.level === 'problem').map((f) => f.message);

  it('public or verified-agent: refused, saying why; signed-in: allowed, with a reminder to send that person\'s own credential', () => {
    expect(problems(proposal({ getStock: { ...stock, access: 'public' } }))).toEqual([expect.stringMatching(/your OpenAPI says it requires bearer auth \(bearerAuth\), so it is not offered to everybody: give it "signed-in".*"exposeProtected": true/)]);
    expect(problems(proposal({ getStock: { ...stock, access: 'verified-agent' } }))).toEqual([expect.stringMatching(/not offered to verified-agent/)]);
    const signedIn = checkProposal(proposal({ getStock: { ...stock, access: 'signed-in' } }), CODE, SHOP, { SITE_HOSTS: 'shop.example' }).findings;
    expect(signedIn.filter((f) => f.level === 'problem')).toEqual([]);
    expect(signedIn.some((f) => f.level === 'todo' && /this person's own credential/.test(f.message))).toBe(true);
  });

  it('exposeProtected: true is the developer\'s decision, and is said back as a note', () => {
    const r = checkProposal(proposal({ getStock: { ...stock, access: 'public', exposeProtected: true } }), CODE, SHOP, { SITE_HOSTS: 'shop.example' });
    expect(r.findings.filter((f) => f.level === 'problem')).toEqual([]);
    expect(r.findings.some((f) => f.level === 'note' && /although your API protects it/.test(f.message))).toBe(true);
  });

  it('reads the description itself: deleting "security" from the proposal changes nothing', () => {
    const { security: _gone, ...bare } = stock;
    expect(problems(proposal({ getStock: { ...bare, access: 'public' } }))).toHaveLength(1);
    expect(problems(proposal({ listCatalogue: { method: 'GET', path: '/catalogue', from: 'x', access: 'public', risk: 'read', name: 'list_catalogue' } }))).toEqual([]);
  });

  it('a route that reads who is signed in, with the app\'s own credential in apiHeaders, is not offered to verified agents without a decision', () => {
    const route = { method: 'GET', path: '/api/wishlist', from: 'server.mjs:9', access: 'verified-agent' as const, risk: 'read' as const, name: 'get_wishlist', description: 'Saved items.', sensitive: ['reads who is signed in'] };
    const p: Proposal = { ...proposal({ getWishlist: route }), source: { routes: true } };
    const withKey = 'createActions({}); fromOpenAPI(spec, {});\nconst apiHeaders = () => ({ authorization: `Bearer ${process.env.API_TOKEN}` });';
    expect(checkProposal(p, withKey, null, { SITE_HOSTS: 'x' }).findings.filter((f) => f.level === 'problem').map((f) => f.message)).toEqual([expect.stringMatching(/reads who is signed in, and apiHeaders sends your own credential/)]);
    // Without a credential of the app's own, the route sees an anonymous request, as before.
    expect(checkProposal(p, 'fromOpenAPI(spec, {});\nconst apiHeaders: ((context: import(\'herewide/actions\').RunContext | null) => Record<string, string>) | undefined = undefined;', null, { SITE_HOSTS: 'x' }).findings.filter((f) => f.level === 'problem')).toEqual([]);
  });
});

describe('fromOpenAPI: the business\'s own credential is never lent to a caller its API would not let in', () => {
  const setup = (operations: Parameters<typeof fromOpenAPI>[1]['operations'], headers?: Parameters<typeof fromOpenAPI>[1]['headers']) => {
    const seen: Array<{ path: string; auth: string | null }> = [];
    const handler = async (r: Request) => { seen.push({ path: new URL(r.url).pathname, auth: r.headers.get('authorization') }); return Response.json({ ok: true }); };
    const api = fromOpenAPI(SHOP, { baseUrl: 'https://api.shop.example', handler, operations, ...(headers ? { headers } : {}) });
    const actions = createActions({ standalone: true });
    for (const d of api.definitions) actions.define(d);
    const anonymous = (name: string, input: Record<string, unknown> = {}) => actions.call(name, input, { via: 'mcp', agent: 'some-agent', user: null });
    const person = (name: string, input: Record<string, unknown> = {}) => actions.call(name, input, { via: 'mcp', agent: 'some-agent', user: { id: 'u1' } });
    return { api, seen, anonymous, person };
  };
  const APP_KEY = { authorization: 'Bearer app-key' };

  it('an operation that requires a credential cannot be offered to everybody, to verified agents or by a function without a decision', () => {
    expect(() => setup({ getStock: { access: 'public' } }, APP_KEY)).toThrow(/getStock: your OpenAPI description says it requires bearer auth \(bearerAuth\), so it is not offered to public.*exposeProtected: true/);
    expect(() => setup({ listMyOrders: { access: 'public' } })).toThrow(/requires bearer auth/); // also without a credential: found is not offered
    expect(() => setup({ getStock: { access: 'verified-agent' } }, () => APP_KEY)).toThrow(/not offered to verified-agent/);
    expect(() => setup({ getStock: { access: ['signed-in', 'verified-agent'] } }, () => APP_KEY)).toThrow(/not offered to signed-in or verified-agent/);
    expect(() => setup({ getStock: { access: () => true } }, () => APP_KEY)).toThrow(/not offered to your access function/);
  });

  it('signed-in with one fixed credential for everybody is refused; with the person\'s own credential it works, and only for that person', async () => {
    expect(() => setup({ listMyOrders: { access: 'signed-in' } }, APP_KEY)).toThrow(/one fixed credential for everybody/);
    const s = setup({ listMyOrders: { access: 'signed-in' } }, (ctx) => (ctx?.user ? { authorization: `Bearer for-${(ctx.user as { id: string }).id}` } : APP_KEY));
    expect(await s.person('list_my_orders')).toMatchObject({ status: 'done' });
    expect(s.seen.at(-1)).toEqual({ path: '/account/orders', auth: 'Bearer for-u1' });
    expect(await s.anonymous('list_my_orders')).toMatchObject({ status: 'refused', reason: 'sign_in' });
    expect(s.seen).toHaveLength(1);
  });

  it('exposeProtected: true is honoured as the developer\'s decision', async () => {
    const s = setup({ getStock: { access: 'public', exposeProtected: true } }, APP_KEY);
    expect(await s.anonymous('get_stock', { id: 'sku-1' })).toMatchObject({ status: 'done' });
    expect(s.seen.at(-1)).toEqual({ path: '/stock/sku-1', auth: 'Bearer app-key' });
  });

  it('sign-in optional: an anonymous caller is sent as an anonymous request; a person and the business\'s own code keep the credential', async () => {
    const s = setup({ getProduct: { access: 'public' }, getStock: {} }, () => APP_KEY);
    expect(await s.anonymous('get_product', { id: 'p1' })).toMatchObject({ status: 'done' });
    expect(s.seen.at(-1)).toEqual({ path: '/products/p1', auth: null });
    expect(await s.person('get_product', { id: 'p1' })).toMatchObject({ status: 'done' });
    expect(s.seen.at(-1)!.auth).toBe('Bearer app-key');
    // request(): the business's own code (terms, for example), never an agent.
    await s.api.request('getProduct', { id: 'p1' });
    await s.api.request('getStock', { id: 'sku-1' });
    expect(s.seen.slice(-2).map((x) => x.auth)).toEqual(['Bearer app-key', 'Bearer app-key']);
  });

  it('security: [] says anybody, so the import works as before (credential sent)', async () => {
    const s = setup({ listCatalogue: { access: 'public' } }, APP_KEY);
    expect(await s.anonymous('list_catalogue')).toMatchObject({ status: 'done' });
    expect(s.seen.at(-1)!.auth).toBe('Bearer app-key');
  });
});

describe('routes found in code: what cannot be shown to be public is not proposed as public', () => {
  it('Express: middleware whose name HereWide does not know is still a gate; harmless middleware and plain routers are not (found by the eight-business install run)', () => {
    const dir = fresh({
      'package.json': JSON.stringify({ name: 'market', type: 'module', dependencies: { express: '^5.2.1', cors: '^2.8.5' } }),
      'gate.mjs': 'export const requireSignIn = (req, res, next) => (req.headers.cookie ? next() : res.status(401).end());\n',
      'routes/seller.mjs': "import { Router } from 'express';\nconst router = Router();\n// The seller's own dashboard.\nrouter.get('/dashboard', (req, res) => res.json({ sales: 3 }));\nexport default router;\n",
      'routes/listings.mjs': "import { Router } from 'express';\nconst router = Router();\n// Every listing.\nrouter.get('/', (req, res) => res.json([]));\nexport default router;\n",
      'server.mjs': [
        "import express from 'express';",
        "import cors from 'cors';",
        "import seller from './routes/seller.mjs';",
        "import listings from './routes/listings.mjs';",
        "import { requireSignIn } from './gate.mjs';",
        'const app = express();',
        'app.use(express.json());',
        'app.use(cors());',
        "app.use('/api/listings', listings);",
        'const help = express.Router();',
        '// Help articles.',
        "help.get('/articles', (req, res) => res.json([]));",
        "app.use('/api/help', help);",
        'const staff = express.Router();',
        '// Staff rota.',
        "staff.get('/rota', (req, res) => res.json([]));",
        "app.use('/api/staff', requireSignIn, staff);",
        "app.use('/api/seller', requireSignIn, seller);",
        '// The seller area overview.',
        "app.get('/api/area', requireSignIn, (req, res) => res.json({}));",
        "app.get('/api/opening-hours', cors(), (req, res) => res.json({ open: '09:00' }));",
        'app.listen(3000);',
        '',
      ].join('\n'),
    });
    const routes = Object.fromEntries(discover(dir).routes.map((r) => [r.path, r]));
    expect(routes['/api/listings']!.sensitive).toEqual([]); // imported router, after harmless middleware
    expect(routes['/api/help/articles']!.sensitive).toEqual([]); // a router made in the same file
    expect(routes['/api/opening-hours']!.sensitive).toEqual([]); // cors() in front: harmless
    expect(routes['/api/seller/dashboard']!.sensitive.some((x) => x.startsWith('behind sign-in middleware'))).toBe(true);
    expect(routes['/api/staff/rota']!.sensitive.some((x) => x.startsWith('behind sign-in middleware'))).toBe(true); // same-file router, gate in its mount, routes written above it
    expect(routes['/api/area']!.sensitive.some((x) => x.startsWith('behind sign-in middleware') && x.includes('requireSignIn'))).toBe(true);
  });

  it('Express: loading a visitor\'s session is no gate, a check of your own is, and what cannot be followed stays private; HereWide\'s own lines change none of it', () => {
    const shop = (own: string[]) => fresh({
      'package.json': JSON.stringify({ name: 'deli', type: 'module', dependencies: { express: '^5.2.1', 'express-session': '^1.18.0', passport: '^0.7.0' } }),
      'server.mjs': [
        "import express from 'express';", "import session from 'express-session';", "import passport from 'passport';", "import { orders } from '@deli/orders';", ...own.slice(0, 1),
        'const app = express();', "app.use(session({ secret: process.env.S, cookie: { maxAge: day(1) } }));", 'app.use(passport.initialize());', 'app.use(passport.session());', ...own.slice(1),
        "app.get('/api/menu', (req, res) => res.json([]));", "app.get('/api/mine', (req, res) => res.json(of(req.user)));", "app.get('/api/orders', orders);",
        "app.use('/api/till', session({ secret: 'x' }), till);", 'app.use(vip);', "app.get('/api/club', (req, res) => res.json([]));", '',
      ].join('\n'),
    });
    const found = (dir: string) => Object.fromEntries(discover(dir).routes.map((r) => [r.path, r.sensitive.map((x) => x.replace(/:\d+\)/, ')'))]));
    const plain = found(shop([]));
    expect(plain).toEqual({ '/api/menu': [], '/api/mine': ['reads who is signed in'], '/api/orders': ['personal data', 'behind sign-in middleware (server.mjs)'], '/api/club': ['behind sign-in middleware (server.mjs)'] });
    expect(found(shop(["import { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions", 'app.use(herewideActions); // herewide:actions']))).toEqual(plain);
  });

  it('Express: a function that never learns who is asking is no sign-in check, and anything that might is still one', () => {
    const found = (front: string, more = '') => { const r = discover(fresh({ 'package.json': JSON.stringify({ name: 'deli', type: 'module', dependencies: { express: '^5.2.1' } }), 'server.mjs': `import express from 'express';\nimport { gate } from './gate.mjs';\n${more}\nconst app = express();\napp.use(${front});\napp.get('/api/menu', (req, res) => res.json([]));\n` })).routes[0]!; return r.sensitive.length === 0; };
    const open = [
      "(req, res, next) => { res.set({ 'content-security-policy': \"default-src 'none'\", 'x-frame-options': 'DENY' }); next(); }",
      "function (request, response, done) { response.setHeader('access-control-allow-headers', 'authorization, cookie'); /* no user here */ return done(); }",
      "(req, res, next) => { const from = req.get('origin'); if (req.method === 'POST' && from && new URL(from).host !== req.headers.host) return res.status(403).send('Not from this shop.'); next(); }",
      "(req, res, next) => { if (!req.secure) return res.redirect(308, `https://${req.headers['host']}${req.url}`); next(); }",
      "(req, res, next) => { res.locals.nonce = randomBytes(16).toString('hex'); next(); }",
    ];
    for (const f of open) expect(found(f), f).toBe(true);
    expect(found('headers', "const headers = (req, res, next) => { res.vary('origin'); next(); };")).toBe(true); expect(found("'/api', headers", "function headers(req, res, next) { res.vary('origin'); next(); }")).toBe(true);
    const gates = [
      '(req, res, next) => { if (!req.user) return res.status(401).end(); next(); }', "(req, res, next) => { if (!req.get('authorization')) return res.status(401).end(); next(); }", "(req, res, next) => { if (!req.headers.cookie) return res.redirect('/x'); next(); }",
      '(req, res, next) => { if (!known(req)) return res.status(403).end(); next(); }', '(req, res, next) => { if (!known()) return res.status(403).end(); next(); }', '(req, res, next) => { if (req.ip !== HOME) return res.status(403).end(); next(); }',
      '(req, res, next) => { if (!res.locals.who) return res.status(403).end(); next(); }', '(req, res, next) => { check(res); next(); }', '(req, res, next) => { gate(req, res, next); }', 'async (req, res, next) => { await gate(req); next(); }', "(req, res, next) => { const { user } = req; next(); }",
      "(req, res, next) => { if (req.url.includes('token=')) return next(); res.status(403).end(); }", '(req, res, next) => { res.status(403).end(); }', '(err, req, res, next) => { next(); }', 'gate', 'missing', `(req, res, next) => { res.set('a', '${'x'.repeat(2500)}'); if (!req.user) return res.status(401).end(); next(); }`,
    ];
    for (const f of gates) expect(found(f), f.slice(0, 90)).toBe(false);
    // Shown by a review to have been taken for harmless.
    const sly = [
      "(req, res, next) => { res.set('accept', '*/*'); if (!req.signedCookies.s) return res.status(403).end(); /* staff go on */ next(); }", '(req, res, next) => { if (!who.getStore()) return res.status(403).end(); next(); }', '(req, res, next) => { if (!visitor.known) return res.status(403).end(); next(); }',
      '(req, res, next) => { if (!guard.ok()) return res.status(403).end(); next(); }', '(req, res, next) => { if (!req.url.endsWith(process.env.SHARE)) return res.status(404).end(); next(); }', "(req, res, next) => { if (req.headers.host !== 'intranet.example') return res.status(404).end(); next(); }",
      "(req, res, next) => { if (req.method === 'POST') return res.status(401).end(); next(); }", '(req, res, next) => { if (!/x/.test(req.url)) return res.status(403).end(); next(); }', '(req, res, next) => { res.set(\'a\', `${who.id}`); next(); }', "(req, res, next) => { const x = req.url['constructor']('return process')(); next(); }",
    ];
    for (const f of sly) expect(found(f), f.slice(0, 110)).toBe(false);
    expect(found('gate2', "let gate2 = (req, res, next) => { next(); };\ngate2 = strict;"), 'given another value later').toBe(false);
    const CSP = "const CSP = \"default-src 'self'\";\nconst HOSTS = ['https://a.example', 'https://b.example'];\n"; expect(found("(req, res, next) => { const from = req.get('origin'); if (from && !HOSTS.includes(from)) return res.status(403).end(); res.set('content-security-policy', CSP); next(); }", CSP), 'values written out in the file').toBe(true);
    // Worked out once, when the server starts: the same for everybody, as long as nothing the visitor sent is held against it.
    const LIVE = "const live = process.env.NODE_ENV === 'production' && ready();\n"; expect(found("(req, res, next) => { res.set({ 'x-frame-options': 'DENY', ...(live ? { 'strict-transport-security': 'max-age=1' } : {}) }); next(); }", LIVE), 'a constant').toBe(true);
    for (const [f, more] of [['(req, res, next) => { if (!live()) return res.status(403).end(); next(); }', LIVE], ['(req, res, next) => { if (!live.on) return res.status(403).end(); next(); }', LIVE], ['(req, res, next) => { if (!req.url.endsWith(live)) return res.status(403).end(); next(); }', LIVE], ['(req, res, next) => { if (!live) return res.status(403).end(); next(); }', LIVE.replace('const', 'let')], ['(req, res, next) => { if (!live) return res.status(403).end(); next(); }', '']] as const) expect(found(f, more), f).toBe(false);
    expect(found('twice', "let twice = (req, res, next) => { next(); };\nconst other = () => { const twice = (req, res, next) => { gate(req, res, next); }; };"), 'two of that name').toBe(false);
    expect(found('long', `const long = (req, res, next) => { ${"res.vary('a'); ".repeat(200)} if (!req.user) return res.status(401).end(); next(); };`), 'longer than is read').toBe(false);
  });

  it('Express: route middleware, a handler that reads req.user, a router mounted behind sign-in, and everything after app.use(authenticate)', async () => {
    const dir = fresh({
      'package.json': JSON.stringify({ name: 'deli', type: 'module', dependencies: { express: '^5.2.1' } }),
      'auth.mjs': 'export const requireAuth = (req, res, next) => (req.headers.authorization ? next() : res.status(401).end());\nexport const authenticate = requireAuth;\n',
      'routes/loyalty.mjs': "import { Router } from 'express';\nconst router = Router();\n// Points collected.\nrouter.get('/points', (req, res) => res.json({ points: 3 }));\nexport default router;\n",
      'server.mjs': [
        "import express from 'express';",
        "import loyalty from './routes/loyalty.mjs';",
        "import { requireAuth, authenticate } from './auth.mjs';",
        'const app = express();',
        '/** Today\'s menu. */',
        "app.get('/api/menu', (req, res) => res.json([]));",
        "app.get('/api/stock', requireAuth, (req, res) => res.json({}));",
        "app.get('/api/wishlist', (req, res) => { if (!req.user) return res.status(401).end(); res.json([]); });",
        "app.use('/api/loyalty', requireAuth, loyalty);",
        "app.get('/api/opening', (req, res) => res.json({ open: '09:00' }));",
        'app.use(authenticate);',
        "app.get('/api/basket', (req, res) => res.json([]));",
        'app.listen(3000);',
        '',
      ].join('\n'),
    });
    const routes = Object.fromEntries(discover(dir).routes.map((r) => [r.path, r]));
    expect(routes['/api/menu']!.sensitive).toEqual([]);
    expect(routes['/api/opening']!.sensitive).toEqual([]); // before the middleware: not behind it
    expect(routes['/api/stock']!.sensitive).toEqual(['reads who is signed in']);
    expect(routes['/api/wishlist']!.sensitive).toEqual(['reads who is signed in']);
    expect(routes['/api/loyalty/points']!.sensitive).toEqual(['behind sign-in middleware (server.mjs:9)']);
    expect(routes['/api/basket']!.sensitive).toEqual(['behind sign-in middleware (server.mjs:11)']);
    expect(await actionsInit({ dir, dryRun: true }, lines().out)).toBe(0);
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    const offered = Object.values(proposalIn(dir).operations).filter((x) => x.access).map((x) => x.path).sort();
    expect(offered).toEqual(['/api/menu', '/api/opening']);
    expect(o.text()).toMatch(/Need your decision \(4\)/);
  });

  it('Next.js: middleware.ts with a matcher, Clerk\'s public routes, and a handler that calls auth()', async () => {
    const route = (body = 'return Response.json([]);') => `export async function GET() { ${body} }\n`;
    const files = {
      'package.json': JSON.stringify({ name: 'next-shop', dependencies: { next: '16.0.0' } }),
      'middleware.ts': "import { auth } from './auth';\nexport default auth((req) => { if (!req.auth) return Response.redirect(new URL('/login', req.url)); });\nexport const config = { matcher: ['/api/dashboard/:path*', '/dashboard/:path*'] };\n",
      'app/api/menu/route.ts': route(),
      'app/api/dashboard/stats/route.ts': route(),
      'app/api/favourites/route.ts': "import { auth } from '@/auth';\n" + route('const session = await auth(); return Response.json(session ? [] : null);'),
    };
    const dir = fresh(files);
    const by = (d: string) => Object.fromEntries(discover(d).routes.map((r) => [r.path, r.sensitive]));
    expect(by(dir)).toEqual({ '/api/menu': [], '/api/dashboard/stats': ['behind sign-in middleware (middleware.ts)'], '/api/favourites': ['reads who is signed in'] });
    // Clerk: everything is behind clerkMiddleware except the routes it lists as public.
    const clerk = fresh({ ...files, 'middleware.ts': "import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';\nconst isPublicRoute = createRouteMatcher(['/api/menu(.*)']);\nexport default clerkMiddleware(async (auth, req) => { if (!isPublicRoute(req)) await auth.protect(); });\nexport const config = { matcher: ['/((?!_next|.*\\\\..*).*)', '/(api|trpc)(.*)'] };\n" });
    expect(by(clerk)['/api/menu']).toEqual([]);
    expect(by(clerk)['/api/dashboard/stats']).toEqual(['behind sign-in middleware (middleware.ts)']);
  });
});

describe('sign-in checks a route leaves to the site\'s own code', () => {
  const app = (extra: Record<string, string>) => fresh({
    'package.json': JSON.stringify({ name: 'lots', dependencies: { next: '16.4.2', '@supabase/ssr': '0.7.0', '@supabase/supabase-js': '2.0.0' } }),
    'tsconfig.json': '{\n  // the usual alias\n  "compilerOptions": { "paths": { "@/*": ["./src/*"], } },\n}\n',
    'src/lib/actor.ts': "import { tokenOf } from './bearer';\n/** Who is calling. */\nexport async function resolveActor(request: Request) {\n  return tokenOf(request.headers.get('x-app') ?? request.headers.get('authorization'));\n}\nexport const isActor = (x: unknown) => !!x;\n",
    'src/lib/bearer.ts': "export function tokenOf(h: string | null) {\n  return h?.slice(7) ?? null;\n}\n",
    'src/lib/route.ts': "import { NextResponse } from 'next/server';\nconst STATUS: Record<string, number> = { unauthenticated: 401, ok: 200 };\nexport async function mobileRoute(run: () => Promise<unknown>) {\n  return NextResponse.json(await run(), { status: STATUS.ok });\n}\n",
    'src/lib/lots.ts': "/** Never reads cookies() or who is authorized. */\nexport async function liveLots() {\n  const r = await fetch(process.env.DB_URL + '/lots', { headers: { Authorization: `Bearer ${process.env.DB_KEY}` } });\n  return r.json();\n}\n",
    'src/app/api/lots/route.ts': "import { liveLots } from '@/lib/lots';\nimport { mobileRoute } from '@/lib/route';\nexport async function GET() {\n  return mobileRoute(() => liveLots());\n}\n",
    'src/app/api/enquiries/route.ts': "import { resolveActor } from '@/lib/actor';\nimport { mobileRoute } from '@/lib/route';\nexport async function GET(request: Request) {\n  return mobileRoute(async () => ({ for: await resolveActor(request) }));\n}\n",
    'src/app/api/watchlist/route.ts': "import { whoAmI } from '@/lib/somewhere-else';\nexport async function GET(request: Request) {\n  return Response.json(await whoAmI(request));\n}\n",
    ...extra,
  });
  const by = (d: string) => Object.fromEntries(discover(d).routes.map((r) => [r.path, r.sensitive]));
  const refresh = "import { createServerClient } from '@supabase/ssr';\nimport { NextResponse, type NextRequest } from 'next/server';\nexport async function updateSession(request: NextRequest) {\n  const response = NextResponse.next({ request });\n  const supabase = createServerClient('u', 'k', { cookies: { getAll: () => request.cookies.getAll(), setAll: () => undefined } });\n  await supabase.auth.getUser();\n  return response;\n}\n";
  const proxy = "import { updateSession } from '@/lib/session';\nexport async function proxy(request: import('next/server').NextRequest) {\n  return updateSession(request);\n}\n";

  it('a helper of any name that reads the caller\'s credential makes the route signed-in, with no middleware at all; an outgoing call\'s own key does not', () => {
    expect(by(app({}))).toMatchObject({ '/api/lots': [], '/api/enquiries': ['reads who is signed in'] });
  });

  it('middleware that only keeps a session alive is not a gate: public reads stay public, the rest is held back for its own reason, and what cannot be followed is held back too', () => {
    expect(by(app({ 'src/lib/session.ts': refresh, 'src/proxy.ts': proxy }))).toEqual({
      '/api/lots': [], '/api/enquiries': ['reads who is signed in'], '/api/watchlist': ['behind sign-in middleware (src/proxy.ts)'],
    });
  });

  it('the same middleware with a redirect to the login page, an unknown helper, or a package that decides, is a gate for every route', () => {
    const gated = { '/api/lots': ['behind sign-in middleware (src/proxy.ts)'] };
    const redirects = refresh.replace('  await supabase.auth.getUser();', "  const { data } = await supabase.auth.getUser();\n  if (!data.user) return NextResponse.redirect(new URL('/login', request.url));");
    expect(by(app({ 'src/lib/session.ts': redirects, 'src/proxy.ts': proxy }))).toMatchObject(gated);
    expect(by(app({ 'src/proxy.ts': proxy }))).toMatchObject(gated); // '@/lib/session' does not exist
    expect(by(app({ 'src/lib/session.ts': refresh.replace("'@supabase/ssr'", "'@acme/guard'"), 'src/proxy.ts': proxy }))).toMatchObject(gated);
  });

  it('a language chosen by cookie is not a sign-in', () => {
    const language = "import { NextResponse, type NextRequest } from 'next/server';\nexport function proxy(request: NextRequest) {\n  const l = request.cookies.get('NEXT_LOCALE')?.value ?? 'en';\n  return NextResponse.redirect(new URL('/' + l, request.url));\n}\n";
    expect(by(app({ 'src/proxy.ts': language }))['/api/lots']).toEqual([]);
  });

  it('Express: a handler in another file that asks who is calling', () => {
    const dir = fresh({
      'package.json': JSON.stringify({ name: 'shop', type: 'module', dependencies: { express: '5.0.0' } }),
      'server.js': "import express from 'express';\nimport { mine } from './mine.js';\nimport { list } from './list.js';\nconst app = express();\napp.get('/api/list', (req, res) => list(req, res));\napp.get('/api/mine', (req, res) => mine(req, res));\napp.listen(3000);\n",
      'mine.js': "export function mine(req, res) {\n  const key = req.headers['x-api-key'];\n  res.json({ key: !!key });\n}\n",
      'list.js': "export const list = (req, res) => res.json([]);\n",
    });
    expect(by(dir)).toEqual({ '/api/list': [], '/api/mine': ['reads who is signed in'] });
  });
});

describe('a comment written for colleagues is not published to agents', () => {
  const said = (comment: string) => {
    const d = fresh({ 'package.json': JSON.stringify({ name: 'x', dependencies: { next: '16.4.2' } }), 'app/api/mobile/v1/lots/[id]/route.ts': `${comment}\nexport async function GET() {\n  return Response.json([]);\n}\n` });
    return discover(d).routes[0]!.comment;
  };
  it('the first sentence only: no reasons, no internals, no names of functions or files, no route address', () => {
    expect(said('/**\n * GET /api/mobile/v1/lots/{id} — one public lot.\n *\n * WHY THE CHECK IS REPEATED\n * -----\n * `getLot` applies NO status filter, so a withdrawn lot would be readable.\n */')).toBe('One public lot.');
    expect(said('/** The stock of one shop. Remember: the admin client bypasses row-level security here. */')).toBe('The stock of one shop.');
    expect(said("/** A seller's page: the facts `/business/[id]` renders, from `getPage`. */")).toBe("A seller's page");
    expect(said('/** Opening hours for a branch (see hours.ts), by day. */')).toBe('Opening hours for a branch, by day.');
    expect(said('// TODO')).toBeUndefined();
  });
  it('names leave out what only the app\'s own clients need, unless two routes would share one', () => {
    const route = 'export async function GET() {\n  return Response.json([]);\n}\n';
    const ids = (files: string[]) => Object.keys(proposalFrom(discover(fresh({ 'package.json': JSON.stringify({ name: 'x', dependencies: { next: '16.4.2' } }), ...Object.fromEntries(files.map((f) => [f, route])) })), { generated: '' as never, apiBaseUrl: '', sensitive: () => [] }).operations).sort();
    expect(ids(['app/api/mobile/v1/lots/route.ts'])).toEqual(['getLots']);
    expect(ids(['app/api/mobile/v1/lots/route.ts', 'app/api/lots/route.ts'])).toEqual(['getLots', 'getMobileV1Lots']);
  });
});

describe('the generated file for routes, served for real: the app\'s own credential is never lent to an agent that is not a person', () => {
  it('asks the port this server was given, not the one written when it was installed (a site run on another port)', async () => {
    const plan = { about: '', how: {}, source: { routes: true }, apiBaseUrl: 'http://localhost:1', generated: { file: 'herewide-actions.mjs', serve: 'express' }, operations: { getMenu: { method: 'GET', path: '/api/menu', from: 'server.mjs:1', access: 'public', risk: 'read', name: 'menu', description: 'The menu.', input: {} } } };
    const dir = fresh({ 'herewide.actions.json': JSON.stringify(plan) });
    (globalThis as Record<string, unknown>).__herewideActions = library;
    writeFileSync(join(dir, 'served.mjs'), generatedSource({ ts: false, next: false, cjs: false, planRel: './herewide.actions.json', serve: 'express' })
      .replace("import { createActions as herewideCreate, fromOpenAPI } from 'herewide/actions';", 'const { createActions: herewideCreate, fromOpenAPI } = globalThis.__herewideActions;'));
    expect(readFileSync(join(dir, 'served.mjs'), 'utf8')).not.toContain("from 'herewide/actions'");
    const server = createServer((_q, a) => { a.writeHead(200, { 'content-type': 'application/json' }); a.end('{"soup":1}'); });
    await new Promise<void>((r) => server.listen(0, 'localhost', r));
    const was = process.env.PORT; process.env.PORT = String((server.address() as AddressInfo).port);
    const log = console.log; console.log = () => {};
    try {
      const { actions } = await import(pathToFileURL(join(dir, 'served.mjs')).href) as { actions: { call(n: string, i: unknown, c: object): Promise<{ status: string }> } };
      expect(await actions.call('menu', {}, { via: 'mcp', agent: 'a', identity: 'declared', user: null })).toMatchObject({ status: 'done', result: { soup: 1 } });
    } finally {
      console.log = log; if (was === undefined) delete process.env.PORT; else process.env.PORT = was;
      server.close(); delete (globalThis as Record<string, unknown>).__herewideActions;
    }
  });

  it('sends apiHeaders for a signed-in person, and leaves them out for an agent that is not a person, on a plain route and one behind sign-in', async () => {
    const op = (path: string, access: string, sensitive?: string[]) => ({ method: 'GET', path, from: 'server.mjs:1', access, risk: 'read', name: path.slice(5), description: `Reads ${path}.`, input: {}, ...(sensitive ? { sensitive } : {}) });
    const plan = { about: '', how: {}, source: { routes: true }, apiBaseUrl: 'http://127.0.0.1:1', generated: { file: 'herewide-actions.mjs', serve: 'express' }, operations: {
      getMenu: op('/api/menu', 'public'),
      getWishlist: op('/api/wishlist', 'verified-agent', ['reads who is signed in']),
      getPoints: op('/api/points', 'signed-in', ['behind sign-in middleware (server.mjs:9)']),
    } };
    const dir = fresh({ 'herewide.actions.json': JSON.stringify(plan) });
    (globalThis as Record<string, unknown>).__herewideActions = library;
    const src = generatedSource({ ts: false, next: false, cjs: false, planRel: './herewide.actions.json', serve: 'express' })
      .replace("import { createActions as herewideCreate, fromOpenAPI } from 'herewide/actions';", 'const { createActions: herewideCreate, fromOpenAPI } = globalThis.__herewideActions;')
      .replace('const apiHeaders = undefined;', "const apiHeaders = () => ({ authorization: 'Bearer app-key' });");
    expect(src).toContain("security: [{}, { yourSignIn: [] }]");
    // The line above that stands in for the package must be the one the installer writes: when the two differ, the file reaches for the real package,
    // which this test found only where the repository links it (the public copy does not: 25 December 2026).
    expect(src).not.toContain("from 'herewide/actions'");
    writeFileSync(join(dir, 'served.mjs'), src);
    const seen: Record<string, string | null> = {};
    const server = createServer((q, a) => { seen[(q.url ?? '').split('?')[0]!] = q.headers.authorization ?? null; a.writeHead(200, { 'content-type': 'application/json' }); a.end('{}'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    process.env.API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const log = console.log; console.log = () => {};
    try {
      const { actions } = await import(pathToFileURL(join(dir, 'served.mjs')).href) as { actions: { call(n: string, i: unknown, c: object): Promise<{ status: string }> } };
      const agent = { via: 'mcp', agent: 'agent.example', identity: 'verified', user: null };
      expect(await actions.call('menu', {}, agent)).toMatchObject({ status: 'done' });
      expect(await actions.call('wishlist', {}, agent)).toMatchObject({ status: 'done' });
      expect(await actions.call('points', {}, { ...agent, user: { id: 'u1' } })).toMatchObject({ status: 'done' });
      expect(seen).toEqual({ '/api/menu': null, '/api/wishlist': null, '/api/points': 'Bearer app-key' });
    } finally {
      console.log = log; delete process.env.API_BASE_URL;
      await new Promise((r) => server.close(r));
    }
  });
});

describe('a description that declares no security, while the app sends its own key (a gateway often enforces what the description leaves out)', () => {
  const PRICES = { openapi: '3.1.0', info: { title: 'Prices', version: '1' }, paths: { '/prices': { get: { operationId: 'getPrices', summary: 'Today\'s prices', responses: OK } } } };
  const KEY = { 'X-API-Key': 'app-key' };
  const serve = (access: unknown, headers?: Parameters<typeof fromOpenAPI>[1]['headers'], extra: Record<string, unknown> = {}) => {
    const seen: Array<string | null> = [];
    const api = fromOpenAPI(PRICES, { baseUrl: 'https://api.shop.example', handler: async (r) => { seen.push(r.headers.get('x-api-key')); return Response.json({ ok: true }); }, operations: { getPrices: { access: access as 'public', ...extra } }, ...(headers ? { headers } : {}) });
    const actions = createActions({ standalone: true });
    for (const d of api.definitions) actions.define(d);
    return { seen, anonymous: () => actions.call('get_prices', {}, { via: 'mcp', agent: 'some-agent', user: null }), person: () => actions.call('get_prices', {}, { via: 'mcp', agent: 'some-agent', user: { id: 'u1' } }) };
  };

  it('one fixed key offered beyond signed-in people stops the import, naming the decision', () => {
    expect(() => serve('public', KEY)).toThrow(/getPrices: your OpenAPI description declares no security, and headers sends your own credential for everybody\. Say exposeProtected: true if callers with access public may use your credential/);
    expect(() => serve('verified-agent', KEY)).toThrow(/declares no security/);
    expect(() => serve('public', { 'accept-language': 'en' })).not.toThrow(); // not a credential
  });

  it('exposeProtected: true lets everybody use the key: the developer\'s decision', async () => {
    const s = serve('public', KEY, { exposeProtected: true });
    expect(await s.anonymous()).toMatchObject({ status: 'done' });
    expect(s.seen).toEqual(['app-key']);
  });

  it('headers as a function: an anonymous agent is sent without the key, a signed-in person with it; one fixed key for every signed-in person is refused', async () => {
    const f = serve('public', () => KEY);
    expect(await f.anonymous()).toMatchObject({ status: 'done' });
    expect(await f.person()).toMatchObject({ status: 'done' });
    expect(f.seen).toEqual([null, 'app-key']);
    // Was 'signed-in with the fixed key works': that let every signed-in customer read what the business's own key can (security review, 22 Dec 2026).
    expect(() => serve('signed-in', KEY)).toThrow(/one fixed credential of yours for every signed-in person/);
    const decided = serve('signed-in', KEY, { exposeProtected: true });
    expect(await decided.person()).toMatchObject({ status: 'done' });
    expect(decided.seen).toEqual(['app-key']);
  });

  it('without a key of the app\'s own, the public read is still proposed and served (convenience kept)', async () => {
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(PRICES) });
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    expect(proposalIn(dir).operations.getPrices).toMatchObject({ access: 'public' });
    expect(proposalIn(dir).operations.getPrices!.review).toBeUndefined();
    const s = serve('public');
    expect(await s.anonymous()).toMatchObject({ status: 'done' });
    expect(s.seen).toEqual([null]);
  });

  it('init proposes nobody, with the reason, when apiHeaders is one fixed key; check refuses it offered to everybody', async () => {
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(PRICES) });
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    const file = join(dir, 'herewide-actions.mjs');
    writeFileSync(file, readFileSync(file, 'utf8').replace('const apiHeaders = undefined;', "const apiHeaders = { 'X-API-Key': process.env.SHOP_KEY };"));
    rmSync(join(dir, 'herewide.actions.json'));
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    expect(proposalIn(dir).operations.getPrices).toMatchObject({ access: null, review: expect.stringMatching(/declares no security, and apiHeaders sends your own credential to every caller/) });
    expect(o.text()).toMatch(/get_prices\s+apiHeaders sends your own credential to every caller/);
    const p = proposalIn(dir);
    p.operations.getPrices!.access = 'public';
    delete p.operations.getPrices!.review;
    writeFileSync(join(dir, 'herewide.actions.json'), JSON.stringify(p));
    const offline = (async () => { throw new Error('offline'); }) as typeof fetch;
    const c = lines();
    expect(await actionsCheck({ dir, url: 'http://127.0.0.1:1/api/actions', fetcher: offline }, c.out, { SITE_HOSTS: 'shop.example' })).toBe(1);
    expect(c.text()).toMatch(/getPrices: your OpenAPI description declares no security, and apiHeaders sends your own credential for everybody: set "exposeProtected": true/);
    p.operations.getPrices!.exposeProtected = true;
    writeFileSync(join(dir, 'herewide.actions.json'), JSON.stringify(p));
    expect(await actionsCheck({ dir, url: 'http://127.0.0.1:1/api/actions', fetcher: offline }, lines().out, { SITE_HOSTS: 'shop.example' })).toBe(0);
  });
});

describe('upgrades: a re-run never offers anything new by itself', () => {
  it('a new private operation and a new public one both arrive offered to nobody, with a visible note; a later protection is caught by check', async () => {
    const before = { ...SHOP, paths: { '/catalogue': SHOP.paths['/catalogue'], '/products/{id}': SHOP.paths['/products/{id}'] } };
    const dir = fresh({ 'package.json': PKG, 'openapi.json': JSON.stringify(before) });
    expect(await actionsInit({ dir }, lines().out)).toBe(0);
    expect(proposalIn(dir).operations.listCatalogue!.access).toBe('public');
    // The API grows: a private read (inherits bearer) and a read that says anybody may call it.
    const after = { ...SHOP, paths: { ...before.paths, '/account/invoices': { get: { operationId: 'listInvoices', summary: 'Your invoices', responses: OK } }, '/opening-hours': { get: { operationId: 'getOpeningHours', summary: 'Hours', security: [], responses: OK } } } };
    writeFileSync(join(dir, 'openapi.json'), JSON.stringify(after));
    const o = lines();
    expect(await actionsInit({ dir }, o.out)).toBe(0);
    const p = proposalIn(dir).operations;
    expect(p.listInvoices).toMatchObject({ access: null, security: 'requires bearer auth (bearerAuth)', review: expect.stringMatching(/New since your last review: offered to nobody .*requires bearer auth/) });
    expect(p.getOpeningHours).toMatchObject({ access: null, review: expect.stringMatching(/init would suggest "public"/) });
    expect(p.listCatalogue!.access).toBe('public'); // what was there is left as it was
    expect(o.text()).toMatch(/get_opening_hours\s+new since your last review/);
    expect(o.text()).toMatch(/list_invoices\s+new since your last review; requires bearer auth \(bearerAuth\) in your OpenAPI/);
    const c = lines();
    expect(await actionsCheck({ dir, url: 'http://127.0.0.1:1/api/actions', fetcher: (async () => { throw new Error('offline'); }) as typeof fetch }, c.out, { SITE_HOSTS: 'shop.example' })).toBe(0);
    expect(c.text()).toMatch(/Still to configure:[\s\S]*listInvoices: New since your last review/);
    // Later the catalogue stops being public in the description: the access the developer gave it earlier is now refused until they decide again.
    const closed = structuredClone(after) as typeof after;
    delete (closed.paths['/catalogue'].get as { security?: unknown }).security;
    writeFileSync(join(dir, 'openapi.json'), JSON.stringify(closed));
    const c2 = lines();
    expect(await actionsCheck({ dir, url: 'http://127.0.0.1:1/api/actions', fetcher: (async () => { throw new Error('offline'); }) as typeof fetch }, c2.out, { SITE_HOSTS: 'shop.example' })).toBe(1);
    expect(c2.text()).toMatch(/listCatalogue: your OpenAPI says it requires bearer auth \(bearerAuth\), so it is not offered to everybody/);
  });

  it('mergeProposal: whatever the fresh proposal suggests, a new operation is offered to nobody', () => {
    const base: Proposal = { about: '', how: {}, source: { routes: true }, apiBaseUrl: 'http://localhost:3000', generated: { file: 'a.mjs', serve: 'express' }, operations: {} };
    const fresh2: Proposal = { ...base, operations: { getNews: { method: 'GET', path: '/api/news', from: 'server.mjs:3', access: 'public', risk: 'read', name: 'get_news', description: 'News.' } } };
    const m = mergeProposal(base, fresh2);
    expect(m.added).toEqual(['getNews']);
    expect(m.proposal.operations.getNews).toMatchObject({ access: null, review: 'New since your last review: offered to nobody until you give it an access (init would suggest "public").' });
  });
});

describe('an answer the description lists without describing it (`200: { description: "OK" }`, common in real descriptions)', () => {
  // Found by an independent coding-assistant trial on 22 December 2026: it had to edit the owner's OpenAPI file before the public reads worked.
  const spec = {
    openapi: '3.1.0', info: { title: 'Cabins', version: '1' },
    components: { securitySchemes: { guest: { type: 'http', scheme: 'bearer' } } },
    security: [{ guest: [] }],
    paths: {
      '/cabins': { get: { operationId: 'listCabins', summary: 'Our cabins and prices', security: [], responses: { 200: { description: 'Cabins' } } } },
      '/bookings': { get: { operationId: 'myBookings', summary: 'The signed-in guest bookings', responses: { 200: { description: 'Bookings' } } } },
      '/empty': { get: { operationId: 'nothing', summary: 'Nothing to see', security: [], responses: { 200: { description: 'Nothing' } } } },
    },
  };
  const serve = () => {
    const handler = async (r: Request) => {
      const path = new URL(r.url).pathname;
      if (path === '/empty') return new Response(null, { status: 200 });
      return Response.json(path === '/cabins' ? [{ id: 'puffin', price_minor: 9500 }] : [{ ref: 'HC-1', guest_email: 'private@example.test' }]);
    };
    const api = fromOpenAPI(spec, { baseUrl: 'https://api.cabins.example', handler, operations: { listCabins: { access: 'public' }, myBookings: { access: 'signed-in' }, nothing: { access: 'public' } }, headers: (c): Record<string, string> => (c?.user ? { authorization: 'Bearer guest-token' } : {}) });
    const actions = createActions({ standalone: true });
    for (const d of api.definitions) actions.define(d);
    return actions;
  };

  it('is passed on as it is where the description says anybody may call the operation', async () => {
    const r = await serve().call('list_cabins', {}, { via: 'mcp', agent: 'a', user: null });
    expect(r).toMatchObject({ status: 'done', result: [{ id: 'puffin', price_minor: 9500 }] });
  });

  it('is never passed on where the operation is protected, and the message says how to describe it', async () => {
    const r = await serve().call('my_bookings', {}, { via: 'mcp', agent: 'a', user: { id: 'u1' } });
    expect(JSON.stringify(r)).not.toContain('private@example.test');
    expect(r).not.toMatchObject({ status: 'done' });
  });

  it('an empty answer is still no answer', async () => {
    expect(await serve().call('nothing', {}, { via: 'mcp', agent: 'a', user: null })).toMatchObject({ status: 'done', result: null });
  });
});

describe('a success the description lists without a body', () => {
  it('a 204 with no content is a success, not "not listed" (?? treated the stored null as missing)', async () => {
    const spec = { openapi: '3.1.0', info: { title: 'C', version: '1' }, paths: { '/bookings/{ref}': { delete: { operationId: 'cancelBooking', summary: 'Cancel a booking', security: [], parameters: [{ name: 'ref', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'Cancelled' } } } } } };
    const api = fromOpenAPI(spec, { baseUrl: 'https://x.example', handler: async () => new Response(null, { status: 204 }), operations: { cancelBooking: { access: 'public' } } });
    const actions = createActions({ standalone: true });
    for (const d of api.definitions) actions.define(d);
    expect(await actions.call('cancel_booking', { ref: 'HC-1' }, { via: 'mcp', agent: 'a', user: { id: 'u1' }, idempotencyKey: 'r-204' })).toMatchObject({ status: 'done', result: null });
  });
});

describe('a website of pages with no server code', () => {
  it('init says there is nothing for agents to call, points to install, and writes nothing; a new Node project without pages still gets a first action', async () => {
    const site = fresh({ 'package.json': JSON.stringify({ name: 'plumber-site', private: true }), 'index.html': '<!doctype html><title>Plumber</title><h1>Call us</h1>\n' });
    const l = lines();
    expect(await actionsInit({ dir: site }, l.out)).toBe(0);
    expect(l.text()).toMatch(/website of pages with no server code/);
    expect(l.text()).toMatch(/npx herewide install/);
    expect(readdirSync(site).sort()).toEqual(['index.html', 'package.json']);
    const app = fresh({ 'package.json': JSON.stringify({ name: 'new-app', private: true, type: 'module' }) });
    expect(await actionsInit({ dir: app, dryRun: true }, lines().out)).toBe(0);
  });
});

describe('route descriptions', () => {
  it('each documented Express route keeps its own /** */ description, not only the first in the file', () => {
    const dir = fresh({
      'package.json': JSON.stringify({ name: 'cafe', type: 'module', dependencies: { express: '^5.2.1' } }),
      'server.mjs': "import express from 'express';\nconst app = express();\n/** Today's menu. */\napp.get('/api/menu', (req, res) => res.json([]));\n/** Opening hours, day by day. */\napp.get('/api/hours', (req, res) => res.json({}));\n/**\n * The tables free tonight.\n */\napp.get('/api/tables', (req, res) => res.json([]));\napp.listen(3000);\n",
    });
    const routes = Object.fromEntries(discover(dir).routes.map((r) => [r.path, r.comment]));
    expect(routes).toEqual({ '/api/menu': "Today's menu.", '/api/hours': 'Opening hours, day by day.', '/api/tables': 'The tables free tonight.' });
  });
});
