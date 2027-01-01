/**
 * The installer and its checks tell the truth (25 December 2026, the second round after the check of the reported faults): never "ready", "ok" or "done" where a
 * customer's assistant cannot work, never a wrong cause, never without the next step, and "not checked" where something cannot be read from the files.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createActions, grantKey } from '../../src/actions/index';
import { actionsCheck, actionsInit, actionsTry, type CheckReport } from '../../src/actions-cli';
import { actionsConnect } from '../../src/actions-connect';
import { findAreas, findLogin, siteCode } from '../../src/assistant-login';
import { assistantsInstall } from '../../src/assistants-cli';
import { run } from '../../src/main';
import { describeSite, installSite, nextStep } from '../../src/site-install';

vi.setConfig({ testTimeout: 30_000 }); // whole installs, on a computer that may be busy
const dirs: string[] = [], servers: Server[] = [];
afterAll(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const site = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-truth-')); dirs.push(d); for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const edit = (d: string, f: string, how: (t: string) => string) => { const was = read(d, f), now = how(was); expect(now, f).not.toBe(was); writeFileSync(join(d, f), now); };
const tree = (d: string, at = ''): Record<string, string> => Object.fromEntries(readdirSync(join(d, at), { withFileTypes: true }).flatMap((e): [string, string][] => { const p = at ? `${at}/${e.name}` : e.name; return e.isDirectory() ? Object.entries(tree(d, p)) : [[p, read(d, p)]]; }));
const said = async (f: (out: (l: string) => void) => Promise<number>) => { const l: string[] = []; const code = await f((x) => { l.push(x); }); return { code, l, text: l.join('\n'), last: l.at(-1) ?? '' }; };
const cli = (...argv: string[]) => said((out) => run(argv, out));
const install = (dir: string, offer = 'all', dryRun = false) => said((out) => assistantsInstall({ dir, offer, dryRun }, out));
const silent = (async () => { throw new Error('nothing answers'); }) as unknown as typeof fetch;
const check = async (dir: string, env: Record<string, string> = {}) => { let report: CheckReport | null = null; const r = await said((out) => actionsCheck({ dir, fetcher: silent, report: (x) => { report = x; } }, out, env)); return { ...r, report: report as unknown as CheckReport }; };
const lineOf = (d: string, f: string, what: string) => `${f}:${read(d, f).split('\n').findIndex((l) => l.includes(what)) + 1}`;
const pkg = (deps: string[], more: object = {}) => JSON.stringify({ name: 'site', type: 'module', dependencies: Object.fromEntries([...deps.map((x) => [x, '^5.0.0']), ['herewide', '^0.3.0-preview.1']]), ...more });

const ROUTES = `app.get('/login', (req, res) => res.send('<form>' + req.query.next));
app.post('/login', (req, res) => { const user = findUser(7); req.session.userId = user.id; res.redirect('/account'); });
app.get('/account', async (req, res) => { const u = findUser(req.session.userId); if (!u) return res.redirect('/login'); res.send('Yours'); });
app.post('/api/bookings', (req, res) => { if (!req.session.userId) return res.status(401).end(); const { thing, day } = req.body; res.status(201).json({ thing, day }); });
app.listen(4100);
`;
const TOP = "import express from 'express';\n", USERS = 'const findUser = (id) => (id ? { id } : null);\n', SESSION = "session({ name: 'sid', secret: 's', resave: false, saveUninitialized: false })";
/** The session made in the server file, and in another one. */
const plain = (more: Record<string, string> = {}) => site({ 'package.json': pkg(['express', 'express-session']), '.gitignore': '.env\n', 'server.js': `${TOP}import session from 'express-session';\nconst app = express();\napp.use(express.json());\napp.use(${SESSION});\n${USERS}${ROUTES}`, ...more });
const elsewhere = () => site({ 'package.json': pkg(['express', 'express-session']), '.gitignore': '.env\n', 'session.js': `import session from 'express-session';\nexport const sessions = ${SESSION};\n`, 'server.js': `${TOP}import { sessions } from './session.js';\nconst app = express();\napp.use(express.json());\napp.use(sessions);\n${USERS}${ROUTES}` });
/** What only the developer can write, written. */
const decided = (d: string) => edit(d, 'herewide-customers.mjs', (t) => t.replace(/^(const customerById = async \(id\) => )null;$/m, '$1({ id });'));
const open = async (d: string) => { const r = await install(d); expect(r.code, r.text).toBe(0); if (/^const customerById = .*=> null;$/m.test(read(d, 'herewide-customers.mjs'))) decided(d); return r; };

const PLAN = (d: string, serve: string, areas: object) => writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify({ about: '', how: {}, source: { routes: true }, apiBaseUrl: 'http://localhost:4100', generated: { file: 'herewide-actions.mjs', serve }, operations: {}, website: { signIn: '/login?next={return}', areas } }));
const AREA = { orders: { offered: true, title: 'Place an order', description: 'Places an order.', risk: 'write', pages: ['POST /api/orders'], json: true, fields: ['product'] } };
const FILES = { 'package.json': pkg(['hono']), '.env': 'HEREWIDE_GRANT_KEY=x\n', 'herewide-customers.mjs': "import { assistants, fileStore } from 'herewide/actions';\nexport const access = assistants({ loginCookies: ['session'], customers: () => ({ user, byId, store: fileStore() }) });\n", 'herewide-actions.mjs': "import { createActions, fromOpenAPI } from 'herewide/actions';\nexport const actions = createActions({\n  ...access.options,\n  standalone: true,\n});\nconst api = fromOpenAPI(spec, {});\n" };

describe('B1 "ready" only where the wiring was seen (21, 29, N3)', () => {
  it('Express that the installer wired by itself is ready', async () => {
    const d = plain(); await open(d); const r = await check(d); expect(r.code, r.text).toBe(0); expect(r.text).toContain('Result: ready'); expect(r.text).not.toMatch(/Not checked: /);
  });
  it('Express without assistantsFirst: a problem that names the file, the line and what to add', async () => {
    const d = elsewhere(); await open(d); const r = await check(d);
    expect(r.code, r.text).toBe(1); expect(r.text).not.toContain('Result: ready'); expect(r.text).toMatch(/app\.use\(assistantsFirst\(herewide\)\)/); expect(r.text).toContain(lineOf(d, 'server.js', 'app.use(sessions)'));
    // A line switched off is not there.
    edit(d, 'server.js', (t) => t.replace('app.use(sessions);', '// app.use(assistantsFirst(herewide));\napp.use(sessions);')); expect((await check(d)).code).toBe(1);
  });
  it('N3 the lines to add say to move HereWide\'s own line, and are not asked for again once done', async () => {
    const d = elsewhere(), r = await open(d); expect(read(d, 'server.js')).toMatch(/app\.use\(herewideActions\); \/\/ herewide:actions/);
    expect(r.text).toMatch(/Move the line that ends in \/\/ herewide:actions/); expect(r.text).not.toMatch(/^\s*app\.use\(herewideActions\);\s+\/\/ after your session/m);
    const wired = (t: string) => t.replace("import { sessions }", "import { assistantsFirst } from './herewide-customers.mjs';\nimport { actions as herewide } from './herewide-actions.mjs';\nimport { sessions }").replace('app.use(sessions);', 'app.use(assistantsFirst(herewide));\napp.use(sessions);');
    edit(d, 'server.js', wired); const half = await check(d); expect(half.code, half.text).toBe(1); expect(half.text).toContain(lineOf(d, 'server.js', 'app.use(herewideActions);')); expect(half.text).toMatch(/above your session/);
    const again = await install(d); expect(again.text).toMatch(/Move the line that ends in/); expect(again.text).not.toMatch(/app\.use\(assistantsFirst\(herewide\)\);\s+\/\/ before/);
    edit(d, 'server.js', (t) => t.replace('app.use(herewideActions); // herewide:actions\n', '').replace('app.use(sessions);\n', 'app.use(sessions);\napp.use(herewideActions); // herewide:actions\n'));
    const done = await check(d); expect(done.code, done.text).toBe(0); expect(done.text).toContain('Result: ready'); expect((await install(d)).text).not.toMatch(/For you to add/);
    // The wrong way round is seen as well.
    edit(d, 'server.js', (t) => t.replace('app.use(assistantsFirst(herewide));\napp.use(sessions);', 'app.use(sessions);\napp.use(assistantsFirst(herewide));')); expect((await check(d)).text).toMatch(/assistantsFirst[^\n]*below your session/);
  });
  it('Express whose session cannot be placed: not checked, and not ready', async () => {
    const d = elsewhere(); await open(d);
    edit(d, 'server.js', (t) => t.replace("import { sessions } from './session.js';", "import { setUp } from './session.js';\nimport { assistantsFirst } from './herewide-customers.mjs';\nimport { actions as herewide } from './herewide-actions.mjs';").replace('app.use(sessions);', 'app.use(assistantsFirst(herewide));\nsetUp(app);'));
    writeFileSync(join(d, 'session.js'), `import session from 'express-session';\nexport const setUp = (app) => { app.use(${SESSION}); };\n`);
    const r = await check(d); expect(r.code, r.text).toBe(0); expect(r.text).toMatch(/Not checked: /); expect(r.text).not.toContain('Result: ready'); expect(r.report.notChecked.join()).toMatch(/session/);
  });
  const hono = (front: string, handler: string) => { const d = site({ ...FILES, 'app.js': `import { Hono } from 'hono';\nimport { actions } from './herewide-actions.mjs';\nconst app = new Hono();\n${front}app.post('/api/orders', ${handler});\nexport default app;\n` }); PLAN(d, 'hono', AREA); return d; };
  // Changed on purpose (25 December 2026, look 20): "asked outside protect()" was a problem and "wired" was ready. Both were read from somebody's own code, which proves neither.
  it('Hono: nothing asks HereWide is certain; whatever was written by hand is not checked', async () => {
    const ASK = "app.use(async (c, next) => { c.set('user', await actions.website.user(c.req.raw, () => mine(c))); await next(); });\n", OWN = "(c) => (c.get('user') ? c.json({ ok: true }) : c.json({}, 401))";
    const none = await check(hono('', OWN)); expect(none.code, none.text).toBe(1); expect(none.text).toMatch(/orders[^\n]*website\.protect/); expect(none.text).not.toContain('Result: ready');
    const outside = await check(hono(ASK, OWN)); expect(outside.code, outside.text).toBe(0); expect(outside.text).toMatch(/Not checked: [^\n]*POST \/api\/orders[^\n]*website\.protect/); expect(outside.text).not.toContain('Result: ready');
    const half = await check(hono(ASK, '(c) => actions.website.protect(async (r) => (c.get("user") ? Response.json({}) : new Response(null, { status: 401 })))(c.req.raw)')); expect(half.code, half.text).toBe(0); expect(half.text).toMatch(/Not checked: /);
    const wired = await check(hono(ASK, '(c) => actions.website.protect(async (r) => { const u = await actions.website.user(r, () => mine(c)); return u ? Response.json({}) : new Response(null, { status: 401 }); })(c.req.raw)')); expect(wired.code, wired.text).toBe(0); expect(wired.text).toMatch(/Not checked: /); expect(wired.text).not.toContain('Result: ready');
    const d = hono("const place = make(actions.website.protect);\n", 'place'), unread = await check(d); expect(unread.code, unread.text).toBe(0); expect(unread.text).toMatch(/Not checked: [^\n]*POST \/api\/orders/); expect(unread.text).not.toContain('Result: ready');
  });
  it('Koa with connect() by hand: in front of what it stands cannot be read, so not checked', async () => {
    const d = site({ ...FILES, 'package.json': pkg(['koa', '@koa/router']), 'app.js': "import Koa from 'koa';\nimport { Router } from '@koa/router';\nimport { actions } from './herewide-actions.mjs';\nconst app = new Koa(), router = new Router();\nconst first = actions.website.connect({ loginCookies: ['sid'], become });\napp.use((ctx, next) => new Promise((ok, no) => first(ctx.req, ctx.res, (e) => (e ? no(e) : ok(next())))));\nrouter.post('/api/orders', (ctx) => { ctx.body = {}; });\napp.use(router.routes());\n" }); PLAN(d, 'koa', AREA);
    const r = await check(d); expect(r.code, r.text).toBe(0); expect(r.text).toMatch(/Not checked: /); expect(r.text).not.toContain('Result: ready');
  });
  it('what still keeps assistants off is never "ready"', async () => {
    const d = plain(); await open(d); rmSync(join(d, '.env')); const r = await check(d); expect(r.text).toContain('HEREWIDE_GRANT_KEY'); expect(r.text).not.toContain('Result: ready');
  });
});

/** A running website: HereWide's real answers below /api/actions, and whatever stands in front of the documents at its root. told: the address it tells assistants. */
const live = async (o: { on: boolean; front?: (path: string) => { status: number; body: string } | null; told?: string }) => {
  const s = createServer(); servers.push(s); await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const origin = `http://localhost:${(s.address() as AddressInfo).port}`;
  const a = createActions<{ id: string }>({ standalone: true, onError: () => {}, onEvent: () => {}, ...(o.on ? { user: () => null, grants: { audience: `${o.told ?? origin}/api/actions`, signingKey: grantKey().privateKey, user: (id: string) => ({ id }) }, website: { bookings: { title: 'Your bookings', description: 'Opens them.', risk: 'read' as const, pages: ['/bookings'] } } } : {}) });
  a.define({ name: 'get_hours', description: 'When we are open.', risk: 'read', access: 'public', input: {}, run: async () => ({ result: 9 }) });
  const { listener } = a.http('/api/actions', o.on ? { authorizationServer: { signIn: '/login?next={return}' }, personalAgents: {} } : {});
  s.on('request', (q, r) => { const x = o.front?.(q.url!) ?? null; if (x) { r.writeHead(x.status, { 'content-type': x.body.startsWith('{') ? 'application/json' : 'text/html' }).end(x.body); return; } void listener(q, r, () => { r.writeHead(q.url === '/' ? 200 : 404, { 'content-type': 'text/html' }).end('<h1>Not here</h1>'); }); });
  return `${origin}/api/actions`;
};
const ask = (dir: string, url: string) => said((out) => actionsCheck({ dir, url }, out, {}));
const tried = (dir: string, url: string) => said((out) => actionsTry(url, out, fetch, { dir, env: {}, customer: false }));

describe('B2 "switched off" only where HereWide says so (20, 30)', () => {
  const blocked = (body: string) => (p: string) => (p.startsWith('/.well-known/') ? { status: 404, body } : null);
  it.each([['an HTML page', '<h1>404</h1>'], ['JSON of the website', '{"error":"Not found"}']])('a proxy or a server that answers /.well-known itself with %s', async (_, body) => {
    const d = plain(); await open(d); const url = await live({ on: true, front: blocked(body) });
    for (const r of [await ask(d, url), await tried(d, url)]) { expect(r.code, r.text).toBe(1); expect(r.text).toMatch(/\/\.well-known\/[^\n]*(?:not|never)[^\n]*HereWide/); expect(r.text).toMatch(/proxy/); expect(r.text).not.toMatch(/switched off|HEREWIDE_GRANT_KEY is not set/); }
  });
  it('the line for the framework, where the server has none of HereWide\'s', async () => {
    const d = plain(); await open(d); edit(d, 'server.js', (t) => t.replace(/^.*\/\/ herewide:actions\n/gm, '')); const url = await live({ on: true, front: blocked('') });
    for (const r of [await ask(d, url), await tried(d, url)]) expect(r.text).toContain('app.use(listener)');
    // A line of an earlier version for Koa hands over /api/actions alone.
    const koa = site({ ...FILES, 'package.json': pkg(['koa']), 'app.js': "import Koa from 'koa';\nimport { listener as herewideActions } from './herewide-actions.mjs'; // herewide:actions\nconst app = new Koa();\napp.use((ctx, next) => (ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/') ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); // herewide:actions\n" }); PLAN(koa, 'koa', AREA);
    expect((await ask(koa, url)).text).toContain('app.use((ctx, next) => (answers(ctx.path)');
  });
  it('off in HereWide: the hint about the log stays, although the website answers that address with a page of its own', async () => {
    const d = plain(); await open(d); const url = await live({ on: false });
    for (const r of [await ask(d, url), await tried(d, url)]) { expect(r.code, r.text).toBe(1); expect(r.text).toMatch(/switched off in the running app\. Its log says why/); expect(r.text).not.toMatch(/proxy/); }
  });
  it('on is on', async () => { const d = plain(); await open(d); const url = await live({ on: true }), r = await tried(d, url); expect(r.code, r.text).toBe(0); expect((await ask(d, url)).text).toContain('Your customers\' assistants: on'); });
});

describe('B3 what a request has to look like (12)', () => {
  const API = (more = '') => ({ 'package.json': pkg(['express', 'express-session']), '.gitignore': '.env\n', 'src/hires.js': "export function createHire(userId, input) {\n  const { tool: toolId, start, end } = (input ?? {});\n  return { userId, toolId, start, end };\n}\nexport const extendHire = (userId, ref, input) => { const { end } = input; return { ref, end }; };\nexport const rate = (userId, given) => { check(given); return given.stars + given?.words; };\nconst check = (x) => { if (!x.stars) throw new Error('no'); };\n",
    'src/routes.js': `import { Router } from 'express';\nimport { createHire, extendHire, rate } from './hires.js';\nexport const hires = Router();\nhires.use((req, res, next) => (req.session.userId ? next() : res.status(401).end()));\nhires.post('/', (req, res) => { res.json(createHire(req.session.userId, req.body)); });\nhires.post('/:ref/extend', (req, res) => { res.json(extendHire(req.session.userId, req.params.ref, req.body)); });\nhires.post('/:ref/rate', (req, res) => { res.json(rate(req.session.userId, req.body)); });\nhires.post('/:ref/send', (req, res) => { res.json(req.app.locals.any[req.params.ref](req.body)); });\n${more}` });
  const app = (front: string, form = "app.post('/account/note', (req, res) => { if (!req.session.userId) return res.redirect('/login'); const { note } = req.body; res.send(note); });\n") => `import express from 'express';\nimport session from 'express-session';\nimport { hires } from './routes.js';\nconst app = express();\napp.use(express.static('public'));\napp.use(express.urlencoded({ extended: false }));\napp.use(express.json());\napp.use(${SESSION});\n${front}app.use('/api/hires', hires);\napp.get('/login', (req, res) => res.send('<form>'));\napp.post('/login', (req, res) => { req.session.userId = 1; res.redirect('/account'); });\n${form}app.listen(4100);\n`;
  const ONLY_JSON = "app.use('/api', (req, res, next) => {\n  if (req.method === 'POST' && !req.is('application/json')) { res.status(415).json({ error: 'Send JSON' }); return; }\n  next();\n});\n";
  const area = (d: string, page: string) => Object.values(findAreas(siteCode(d)).areas).find((a) => a.pages.includes(page))!;
  it('JSON where the app refuses anything else at that address, and fields from the function that is given the body whole', () => {
    const d = site({ ...API(), 'src/app.js': app(ONLY_JSON) });
    expect(area(d, 'POST /api/hires')).toMatchObject({ json: true, fields: ['tool', 'start', 'end'] }); expect(area(d, 'POST /api/hires/*/extend')).toMatchObject({ json: true, fields: ['end'] }); expect(area(d, 'POST /api/hires/*/rate').fields?.sort()).toEqual(['stars', 'words']);
    // A form of the same app stays a form.
    expect(area(d, 'POST /account/note').json).toBeUndefined(); expect(area(d, 'POST /account/note').fields).toEqual(['note']);
  });
  it('JSON where a page\'s own script posts it there, by fetch or by a helper of its own; not where a form does', () => {
    const helper = "async function send(url, body) {\n  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });\n}\nsend('/api/hires', { tool: 1 });\nsend(`/api/hires/${ref}/extend`, {});\nfetch('/api/hires/1/rate');\n";
    const d = site({ ...API(), 'src/app.js': app(''), 'public/account.js': helper });
    expect(area(d, 'POST /api/hires').json).toBe(true); expect(area(d, 'POST /api/hires/*/extend').json).toBe(true); expect(area(d, 'POST /api/hires/*/rate').json).toBeUndefined(); expect(area(d, 'POST /account/note').json).toBeUndefined();
    const form = site({ ...API(), 'src/app.js': app(''), 'public/account.js': helper, 'views/account.ejs': '<form method="post" action="/api/hires"><input name="tool"></form>' }); expect(area(form, 'POST /api/hires').json).toBeUndefined();
  });
  it('fields that cannot be read are said, once at the install and by check, with what to write', async () => {
    const d = site({ ...API(), 'src/app.js': app(ONLY_JSON) }), r = await install(d); expect(r.code, r.text).toBe(0);
    const line = r.l.filter((l) => /POST \/api\/hires\/\{ref\}\/send/.test(l) && /could not be read/.test(l)); expect(line, r.text).toHaveLength(1); expect(line[0]).toContain('"json": true'); expect(line[0]).toContain('"fields"');
    const p = JSON.parse(read(d, 'herewide.actions.json')), send = Object.values(p.website.areas).find((a) => (a as { pages: string[] }).pages.includes('POST /api/hires/*/send')) as Record<string, unknown>; send.offered = true; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    const c = await check(d); expect(c.text).toMatch(/\/api\/hires\/\*\/send[^\n]*"fields"/); expect(c.text).not.toContain('Result: ready');
    send.fields = ['to']; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p)); expect((await check(d)).text).not.toMatch(/could not be read/);
    // A plan of an earlier version, without "json" where the app refuses a form.
    delete send.json; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p)); const old = await check(d); expect(old.code).toBe(1); expect(old.text).toMatch(/415[^\n]*"json": true/);
  });
});

describe('B4 the address (57, 31)', () => {
  it('init takes the port the code says, wherever it says it, and says when it is a guess', async () => {
    const files = (listen: string) => ({ 'package.json': pkg(['express']), 'app.js': "import express from 'express';\nexport const app = express();\napp.get('/api/hours', (q, a) => a.json({ open: 9 }));\n", 'server.js': `import { app } from './app.js';\n${listen}\n` });
    const d = site(files('const port = Number(process.env.PORT || 4100);\napp.listen(port);')), r = await said((out) => actionsInit({ dir: d }, out));
    expect(JSON.parse(read(d, 'herewide.actions.json')).apiBaseUrl).toBe('http://localhost:4100'); expect(r.text).toContain('try http://localhost:4100/api/actions'); expect(r.text).not.toContain('is a guess');
    const g = site(files('app.listen(settings.port);')), s = await said((out) => actionsInit({ dir: g }, out)); expect(s.text).toMatch(/http:\/\/localhost:3000 is a guess[^\n]*"apiBaseUrl"/);
  });
  it('a website that tells assistants another address than the one tried is not ok', async () => {
    const d = plain(); await open(d); const url = await live({ on: true, told: 'http://localhost:3000' });
    for (const r of [await tried(d, url), await ask(d, url)]) { expect(r.code, r.text).toBe(1); expect(r.text).toContain('http://localhost:3000'); expect(r.text).toMatch(/SITE_HOSTS/); expect(r.text).not.toMatch(/ok {4}Customers' assistants|assistants: on/); }
  });
});

describe('B5 "Done" only where something was done (141)', () => {
  it('a new file in a place the record cannot hold: said in the dry run and the real one, and 1', async () => {
    const files = { 'package.json': '{"name":"x","dependencies":{"nuxt":"^3.0.0"}}', 'nuxt.config.ts': "export default defineNuxtConfig({ srcDir: 'target/' })\n", 'target/app.vue': '<template><p>Hello</p></template>\n' };
    for (const dryRun of [true, false]) {
      const d = site(files), was = tree(d), r = await said((out) => installSite({ dir: d, origin: 'https://herewide.com', projectKey: `pk_${'a'.repeat(24)}`, products: ['measurement'], dryRun, out, verify: false }));
      expect(r.code, r.text).toBe(1); expect(tree(d)).toEqual(was); expect(r.text).toContain('target/plugins/herewide.client.ts'); expect(r.text).toMatch(/by hand/); expect(r.text).toContain('defineNuxtPlugin');
      expect(r.text).not.toMatch(/already installed|^Done\.|would write|Run again without --dry-run/m);
      // Made by hand as printed, it is not asked for again.
      const l = r.l, from = l.findIndex((x) => /by hand: make/.test(x)) + 1, text = l.slice(from, l.indexOf('', from)).map((x) => x.slice(6)).join('\n'); mkdirSync(join(d, 'target/plugins')); writeFileSync(join(d, 'target/plugins/herewide.client.ts'), `${text}\n`);
      const again = await said((out) => installSite({ dir: d, origin: 'https://herewide.com', projectKey: `pk_${'a'.repeat(24)}`, products: ['measurement'], dryRun, out, verify: false })); expect(again.code, again.text).toBe(0); expect(again.text).toMatch(/already installed/); expect(again.text).not.toMatch(/Not installed/);
    }
  });
});

describe('B6 a sign-in page that was found is never "no customer sign-in" (4)', () => {
  it('client-sessions: decided by the developer, and what could not be read is said', async () => {
    const d = site({ 'package.json': pkg(['express', 'client-sessions']), '.gitignore': '.env\n', 'server.js': `${TOP}import sessions from 'client-sessions';\nconst app = express();\napp.use(sessions({ requestKey: 'session', secret: 'a' }));\n${USERS}${ROUTES}` });
    expect(findLogin(siteCode(d))).toMatchObject({ state: 'decide', signIn: { path: '/login' } }); const r = await install(d, 'none', true); expect(r.code, r.text).toBe(0); expect(r.text).not.toMatch(/no customer sign-in|no sign-in for customers/); expect(r.text).toMatch(/could not read/);
  });
});

describe('B7 connect finds the actions file wherever it is (42)', () => {
  const FILE = "import { createActions } from 'herewide/actions';\nexport const actions = createActions({\n  standalone: true,\n});\n";
  const connect = (dir: string) => said((out) => actionsConnect({ dir, origin: 'https://herewide.com', env: { HEREWIDE_API_KEY: `afk_abcd1234_${'k'.repeat(43)}`, HEREWIDE_PROJECT_KEY: `pk_${'a'.repeat(24)}` }, fetchImpl: (async (u: string | URL | Request) => new Response('{}', { status: String(u).includes('rules') ? 200 : 422 })) as typeof fetch }, out));
  it('in a folder of its own', async () => {
    const d = site({ 'package.json': '{"name":"x"}', '.gitignore': '.env\n', 'server/herewide-actions.ts': FILE }), r = await connect(d); expect(r.code, r.text).toBe(0); expect(read(d, 'server/herewide-actions.ts')).not.toContain('standalone');
    // 48 one next step, on the last line.
    expect(r.last).toMatch(/^Next: npx herewide actions check/); expect(r.l.filter((l) => /^Next:/.test(l))).toHaveLength(1); expect(r.text).not.toMatch(/^\s*[12]\. /m);
  });
  it('nowhere: where it looked, and how to point at it', async () => {
    const r = await connect(site({ 'package.json': '{"name":"x"}' })); expect(r.code).toBe(1); expect(r.text).toMatch(/node_modules/); expect(r.text).toMatch(/--dir </); expect(r.text).toContain('npx herewide actions init');
  });
});

describe('B8 the step after install --list (N5, 89, 187, 175)', () => {
  const next = (d: string) => nextStep(d, 'https://herewide.com');
  it('never recommends what will be refused, nor installing what is installed, and always with npx', async () => {
    const hono = site({ 'package.json': pkg(['hono']), 'app.js': "import { Hono } from 'hono';\nimport { getSignedCookie } from 'hono/cookie';\nconst app = new Hono();\napp.get('/login', (c) => c.html('<form>'));\napp.get('/account', async (c) => ((await getSignedCookie(c, 's', 'sid')) ? c.html('Yours') : c.redirect('/login')));\nexport default app;\n" });
    expect(next(hono)).toContain('npx herewide actions init --dry-run'); expect((await cli('install', '--list', '--dir', hono)).last).not.toContain('assistants');
    const page = { 'index.html': '<html><head></head><body>Home</body></html>\n' }; expect(next(site(page))).toMatch(/^Next: npx herewide install --site-url/);
    const d = site({ ...page, 'package.json': pkg(['express']), 'server.js': `${TOP}const app = express();\napp.get('/api/hours', (q, a) => a.json({}));\napp.listen(3000);\n` }); await said((out) => actionsInit({ dir: d }, out));
    expect(next(d)).toMatch(/^Next: npx herewide status/); const l = await cli('install', '--list', '--dir', d); expect(l.last).toMatch(/^Next: npx herewide status/); expect(l.text).toContain('Installed here: actions');
  });
  it('knows NestJS', async () => {
    const d = site({ 'package.json': pkg(['@nestjs/core', '@nestjs/common']), 'src/main.ts': "import { NestFactory } from '@nestjs/core';\n" }), r = await cli('install', '--dry-run', '--dir', d);
    expect(r.text).toContain('NestJS'); expect(r.text).not.toContain('No website found in this folder'); expect(r.text).toContain('npx herewide actions init --dry-run'); expect(describeSite(d).join()).toContain('NestJS');
  });
});

describe('B9 SITE_HOSTS that is no name', () => {
  it('is a problem by its name, never an address', async () => {
    const d = plain(); await open(d);
    for (const SITE_HOSTS of ['http://shop.example', 'shop.example/path', 'shop .example']) { const r = await check(d, { SITE_HOSTS, CHATGPT_CLIENT_ID: 'x' }); expect(r.code, r.text).toBe(1); expect(r.text).toMatch(/✗ SITE_HOSTS/); expect(r.text).not.toMatch(/https:\/\/SITE_HOSTS|is not a name\/|https:\/\/http/); }
    expect((await check(d, { SITE_HOSTS: 'shop.example', CHATGPT_CLIENT_ID: 'x' })).text).toContain('https://shop.example/api/actions/sign-in/chatgpt/callback');
  });
});

describe('the smaller ones', () => {
  it('43, 47 try reads the project key as doctor and status do, from herewide.env too, and never shows it', async () => {
    const key = `pk_${'b'.repeat(24)}`, d = site({ 'herewide.env': `HEREWIDE_PROJECT_KEY=${key}\n`, 'index.html': '<html><head></head></html>' }), url = await live({ on: false }), asked: string[] = [];
    const f = (async (u: string | URL | Request, i?: RequestInit) => { if (String(u).startsWith('https://here.example')) { asked.push(String(u)); return new Response('{}', { status: 404 }); } return fetch(u, i); }) as typeof fetch;
    const r = await said((out) => actionsTry(url, out, f, { dir: d, env: {}, origin: 'https://here.example', verbose: true })); expect(asked.some((u) => u.includes(key)), r.text).toBe(true); expect(r.text).toMatch(/HEREWIDE_PROJECT_KEY from herewide\.env/); expect(r.text).not.toContain(key);
  });
  it('49, 54, 55 each page left out is named with the reason, and a technical address is no area', async () => {
    const d = plain(); edit(d, 'server.js', (t) => t.replace('app.listen', "const mystery = (req, res, next) => { if (req.session.userId) req.user = {}; next(); };\napp.use(mystery);\napp.get('/healthz', (req, res) => res.json({}));\napp.get('/owner', (req, res) => { if (req.user.role !== 'owner') return res.status(403).send('no'); res.send('all'); });\napp.listen"));
    const r = await install(d, 'none'); expect(r.text).toMatch(/^ +\/owner +\S/m); expect(r.text).toMatch(/^ +\/healthz +a technical address/m); expect(Object.values(JSON.parse(read(d, 'herewide.actions.json')).website.areas).flatMap((a) => (a as { pages: string[] }).pages)).not.toContain('/healthz');
  });
  it('71 the step for going live names the document', async () => { expect((await open(plain())).text).toMatch(/When it goes live[^\n]*node_modules\/herewide\/docs\/troubleshooting\.md, "Going live"/); });
  it('106 actions init --dry-run --verbose prints the patch, text of yours hidden', async () => {
    const d = site({ 'package.json': pkg(['express']), 'server.js': `${TOP}const app = express();\napp.get('/api/hours', (q, a) => a.json({}));\napp.listen(3000);\n` });
    const r = await cli('actions', 'init', '--dry-run', '--verbose', '--dir', d); expect(r.text).toContain('+++ b/server.js'); expect(r.text).toContain('+++ b/herewide.actions.json'); expect((await cli('actions', 'init', '--dry-run', '--dir', d)).text).not.toContain('+++ b/');
  });
  it('150 a dry run does not ask npm, and says so', async () => {
    const d = site({ 'package.json': JSON.stringify({ name: 'x', type: 'module', dependencies: { '@modelcontextprotocol/sdk': '^1.0.0' } }), 'server.js': "import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';\nconst server = new McpServer({ name: 'x', version: '1' });\n" }), asked: string[] = [];
    const registry = createServer((q, a) => { asked.push(q.url!); a.writeHead(404).end('{}'); }); servers.push(registry); await new Promise<void>((ok) => { registry.listen(0, '127.0.0.1', ok); });
    const was = process.env.HEREWIDE_NPM_REGISTRY; process.env.HEREWIDE_NPM_REGISTRY = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
    try { for (const argv of [['install', '--products', 'mcp'], ['add', 'mcp']]) { const r = await cli(...argv, '--project-key', `pk_${'a'.repeat(24)}`, '--dry-run', '--dir', d); expect(asked, r.text).toEqual([]); expect(r.text).toMatch(/npm was not asked/); } }
    finally { if (was === undefined) delete process.env.HEREWIDE_NPM_REGISTRY; else process.env.HEREWIDE_NPM_REGISTRY = was; }
  });
  it('187 the usage of actions lists every option of its steps', async () => { const r = await cli('actions', 'chek'); for (const o of ['--json', '--customer', '--no-customer', '--no-browser']) expect(r.text).toContain(o); });
});
