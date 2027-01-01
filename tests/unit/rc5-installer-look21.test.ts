/**
 * What a second independent look at the installer found (25 December 2026, look 21), each fault as it was produced there. The rule behind them: a line that is not word for
 * word HereWide's own, in a file of its record, is the developer's; and what was not plainly seen is not claimed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { actionsCheck, actionsInit, actionsTry } from '../../src/actions-cli';
import { assistantsInstall } from '../../src/assistants-cli';
import { checkProposal, generatedSource, orOff, safeCreate, type Proposal } from '../../src/discover-plan';
import { run } from '../../src/main';
import { readManifest, writeManifest, writePending } from '../../src/manifest';

vi.setConfig({ testTimeout: 60_000 });
const dirs: string[] = [], servers: Server[] = [];
afterAll(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const put = (d: string, f: string, t: string) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); };
const site = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-look21-')); dirs.push(d); for (const [f, t] of Object.entries(files)) put(d, f, t); return d; };
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const edit = (d: string, f: string, how: (t: string) => string) => { const was = read(d, f), now = how(was); expect(now, f).not.toBe(was); writeFileSync(join(d, f), now); };
const said = async (f: (out: (l: string) => void) => Promise<number>) => { const l: string[] = []; const code = await f((x) => { l.push(x); }); return { code, text: l.join('\n') }; };
const init = (dir: string) => said((out) => actionsInit({ dir }, out));
const remove = (dir: string, ...more: string[]) => said((out) => run(['remove', '--offline', '--dir', dir, ...more], out));
const silent = (async () => { throw new Error('nothing answers'); }) as unknown as typeof fetch;
const check = (dir: string, url?: string) => said((out) => actionsCheck({ dir, ...(url ? { url } : { fetcher: silent }) }, out, {}));
const pkg = (...deps: string[]) => JSON.stringify({ name: 'site', type: 'module', dependencies: Object.fromEntries([...deps, 'herewide'].map((x) => [x, '*'])) });
const SHOP = `import express from 'express';
import session from 'express-session';
const app = express();
app.use(session({ name: 'sid', secret: 's', resave: false, saveUninitialized: false }));
const findUser = (id) => (id ? { id } : null);
app.get('/login', (req, res) => res.send('<form>' + req.query.next));
app.post('/login', (req, res) => { const user = findUser(7); req.session.userId = user.id; res.redirect('/account'); });
app.get('/account', async (req, res) => { const u = findUser(req.session.userId); if (!u) return res.redirect('/login'); res.send('Yours'); });
app.listen(4100);
`;
const shop = async () => { const d = site({ 'package.json': pkg('express', 'express-session'), '.gitignore': '.env\n', 'server.js': SHOP }), r = await said((out) => assistantsInstall({ dir: d, offer: 'all' }, out)); expect(r.code, r.text).toBe(0); return d; };
/** With the one line that only the developer can write. */
const wired = async () => { const d = await shop(); edit(d, 'herewide-customers.mjs', (t) => t.replace(/^(const customerById = async \(id\) => )null;$/m, '$1({ id });')); return d; };
const HOURS = "import express from 'express';\nconst app = express();\napp.get('/api/hours', (q, a) => a.json({ open: 9 }));\napp.listen(3000);\n";
const KOA = "import Koa from 'koa';\nimport { Router } from '@koa/router';\nconst app = new Koa();\nconst router = new Router();\nrouter.get('/api/hours', (ctx) => { ctx.body = { open: 9 }; });\napp.use(router.routes());\napp.listen(3000);\n";
const hours = async (more: Record<string, string> = {}, server = HOURS) => { const d = site({ 'package.json': pkg(server === KOA ? 'koa' : 'express'), 'server.js': server, ...more }); expect((await init(d)).code).toBe(0); return d; };
const planOf = (d: string) => JSON.parse(read(d, 'herewide.actions.json')) as Proposal;
const OPS = (p: Proposal) => Object.values(p.operations);

describe('T1 marked lines in a file that HereWide did not write them into are the developer\'s own use', () => {
  it('moved to a file of their own: the removal stops and names them, and changes nothing', async () => {
    const d = await shop(), marked = read(d, 'server.js').split('\n').filter((l) => /\/\/ herewide:(?:actions|customers)$/.test(l)), imports = marked.filter((l) => l.startsWith('import')), uses = marked.filter((l) => !l.startsWith('import'));
    put(d, 'assistants.js', `${imports.join('\n')}\nexport const connect = (app) => {\n${uses.join('\n')}\n};\n`);
    edit(d, 'server.js', (t) => `import { connect } from './assistants.js';\n${t.split('\n').filter((l) => !marked.includes(l)).join('\n').replace('const app = express();', 'const app = express();\nconnect(app);')}`);
    const was = read(d, 'assistants.js'), r = await remove(d); expect(r.code, r.text).toBe(1); expect(r.text).toContain('In assistants.js:'); for (let i = 1; i <= imports.length; i++) expect(r.text).toContain(`assistants.js:${i} `);
    expect(read(d, 'assistants.js')).toBe(was); expect(existsSync(join(d, 'herewide-actions.mjs'))).toBe(true);
  });
  it('copied into a second server', async () => { const d = await hours({}, KOA); put(d, 'app2.js', read(d, 'server.js')); const r = await remove(d); expect(r.code).toBe(1); expect(r.text).toContain('In app2.js:'); });
});

it('T2 a dry run of a removal says what the removal does, with customers too', async () => {
  const d = await shop(), dry = await remove(d, '--dry-run'); expect(dry.code, dry.text).toBe(0); expect(dry.text).not.toMatch(/by hand|you changed|your own changes/);
  const done = await remove(d); expect(done.code, done.text).toBe(0); expect(read(d, 'server.js')).toBe(SHOP);
  const what = (t: string) => t.split('\n').flatMap((l) => /^ {2}(?:would )?(delete|restore|take|kept|move)[a-z]* (?:the HereWide lines out of )?(\S+)/.exec(l)?.slice(1, 3).join(' ') ?? []);
  expect(what(dry.text)).toEqual(what(done.text)); expect(what(dry.text).length).toBeGreaterThan(5);
});

describe('T3 check asks of a plan what the generated file asks', () => {
  type P = Record<string, unknown> & { operations: Record<string, Record<string, unknown> | null> };
  const first = (p: P) => Object.values(p.operations)[0]!;
  it.each<[string, (p: P) => void, RegExp]>([
    ['no path', (p) => { delete first(p).path; }, /getHours: has no "path"/], ['no method, offered to nobody', (p) => { first(p).access = null; delete first(p).method; }, /getHours: has no "method"/],
    ['an operation that is null', (p) => { p.operations.x = null; }, /x: is not an operation/], ['no source', (p) => { delete p.source; }, /has no "source"/],
    ['no apiBaseUrl', (p) => { delete p.apiBaseUrl; }, /has no "apiBaseUrl"/], ['an address that is none', (p) => { p.apiBaseUrl = 'localhost 4863'; }, /"apiBaseUrl" is "localhost 4863", which cannot be used/],
    ['an address the library refuses', (p) => { p.apiBaseUrl = 'http://shop.example'; }, /must be https/],
  ])('%s', async (_, how, says) => { const d = await hours(); edit(d, 'herewide.actions.json', (t) => { const p = JSON.parse(t) as P; how(p); return JSON.stringify(p); }); const r = await check(d); expect(r.code, r.text).toBe(1); expect(r.text).toMatch(says); expect(r.text).toContain('to put right first'); });
  it('and the two never differ', () => {
    // eslint-disable-next-line no-new-func -- runs lines the installer itself writes, to see what they do
    const test = /const whole = (.*);$/m.exec(generatedSource({ ts: false, next: false, cjs: false, planRel: './herewide.actions.json', serve: 'express' }))![1]!, whole = new Function('plan', `return !!(${test});`) as (p: unknown) => boolean;
    const good = { source: { routes: true }, apiBaseUrl: 'http://localhost:3000', operations: { a: { method: 'GET', path: '/a', access: null } } };
    for (const p of [good, { ...good, source: undefined }, { ...good, apiBaseUrl: 3000 }, { ...good, operations: { a: null } }, { ...good, operations: { a: 'x' } }, { ...good, operations: { a: { method: 'GET' } } }, { ...good, operations: { a: { path: '/a', method: 1 } } }, { ...good, operations: {} }, { ...good, operations: undefined }])
      expect(checkProposal(p, null, null, { SITE_HOSTS: 'x' }).findings.some((f) => f.level === 'problem'), JSON.stringify(p)).toBe(!whole(p));
  });
});

describe('T4 with --url the running server decides, for every address an assistant needs', () => {
  type Answer = [number, string, Record<string, string>?];
  const NO: Answer = [403, '{"error":"Not from our page"}'];
  const answers = async (instead: (path: string, method: string) => Answer | null) => {
    const s = createServer((q, a) => {
      const at = `http://${q.headers.host}`, path = q.url!, own: Record<string, Answer> = {
        '/api/actions': [200, '{"actions":[]}'], '/api/actions/openapi.json': [200, '{"paths":{}}'], '/api/actions/webmcp.js': [200, ''], '/.well-known/poppy.json': [200, '{"protocol_version":"1"}'],
        '/.well-known/oauth-protected-resource/api/actions/mcp': [200, JSON.stringify({ resource: `${at}/api/actions/mcp` })], '/.well-known/oauth-authorization-server/api/actions': [200, '{"issuer":"x"}'],
        '/api/actions/mcp': [401, '{}', { 'www-authenticate': 'Bearer resource_metadata="x"' }], '/api/actions/oauth/permissions': [303, '', { location: '/login' }], '/api/actions/oauth/token': [400, '{"error":"invalid_request","error_description":"client_id is missing."}'],
      };
      const [status, body, headers] = instead(path, q.method!) ?? own[path] ?? [404, 'no']; a.writeHead(status, headers).end(body);
    });
    servers.push(s); await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); }); return `http://localhost:${(s.address() as AddressInfo).port}`;
  };
  const tryIt = (d: string, url: string) => said((out) => actionsTry(`${url}/api/actions`, out, fetch, { dir: d, customer: false }));
  it('as HereWide answers: on', async () => { const d = await wired(), url = await answers(() => null), r = await check(d, url); expect(r.code, r.text).toBe(0); expect(r.text).toContain('assistants can ask your customers'); expect(r.text).not.toContain('start it, then'); expect((await tryIt(d, url)).code).toBe(0); });
  it.each<[string, (path: string, method: string) => Answer | null]>([
    ['/api/actions/mcp', (_, m) => (m === 'POST' ? NO : null)], ['/api/actions/oauth/token', (p) => (p.endsWith('/token') ? NO : null)], ['/api/actions/oauth/permissions', (p) => (p.endsWith('/permissions') ? [403, 'no'] : null)],
    ['/.well-known/oauth-authorization-server/api/actions', (p) => (p.includes('authorization-server') ? [403, 'no'] : null)],
  ])('%s refused by the site: exit 1, named with what it answered, and what may be in the way', async (path, how) => {
    const d = await wired(); edit(d, 'server.js', (t) => t.replace('const app = express();', 'const app = express();\napp.use(guard);')); const url = await answers(how), r = await check(d, url);
    expect(r.code, r.text).toBe(1); expect(r.text).toContain('Result: not ready'); expect(r.text).toMatch(new RegExp(`${path.replace(/[.]/g, '\\.')}[^\\n]*403`)); expect(r.text).not.toContain('can ask your customers'); expect(r.text).toMatch(/Not checked: whether a request gets as far as server\.js:\d+[^\n]*\(server\.js:\d+\)/);
    expect((await tryIt(d, url)).code).toBe(1);
  });
  it('for actions without customers too', async () => { const d = await hours(), r = await check(d, await answers((_, m) => (m === 'POST' ? NO : null))); expect(r.code, r.text).toBe(1); expect(r.text).toMatch(/\/api\/actions\/mcp[^\n]*403/); });
});

describe('T5 a statement the developer changed is theirs', () => {
  it.each<[string, (t: string) => string, string]>([
    ['another file', (t) => t.replace("'./herewide-actions.mjs'", "'./lib/agents.mjs'"), './lib/agents.mjs'], ['a query on the path', (t) => t.replace('actions.mjs', 'actions.mjs?v=2'), '?v=2'],
    ['a file of the same name elsewhere', (t) => t.replace("'./herewide-actions.mjs'", "'./lib/herewide-actions.mjs'"), './lib/herewide-actions.mjs'],
    ['a handler of their own', (t) => t.replace('herewideActions(ctx.req, ctx.res)', 'limited(ctx.req, ctx.res)'), 'limited(ctx.req'], ['an app of their own', (t) => t.replace('app.use((ctx', 'agents.use((ctx'), 'agents.use('],
  ])('%s: named, and nothing is changed', async (_, how, theirs) => { const d = await hours({}, KOA); edit(d, 'server.js', how); const was = read(d, 'server.js'), r = await remove(d); expect(r.code, r.text).toBe(1); expect(r.text).toContain(theirs); expect(r.text).toContain('changed since'); expect(read(d, 'server.js')).toBe(was); });
  it('what HereWide wrote is still its own beside a change elsewhere', async () => { const d = await hours({}, KOA); edit(d, 'server.js', (t) => `${t}// mine\n`); const r = await remove(d); expect(r.code, r.text).toBe(0); expect(read(d, 'server.js')).toBe(`${KOA}// mine\n`); });
  it('nor with customers', async () => { const d = await shop(); edit(d, 'server.js', (t) => t.replace("'./herewide-customers.mjs'", "'./own.mjs'")); const r = await remove(d); expect(r.code).toBe(1); expect(r.text).toContain("'./own.mjs'"); });
});

it('T6 only what plainly answers JSON is offered by itself; a page is called one only where it is seen', async () => {
  const R: Record<string, [string, 'json' | 'page' | 'unseen']> = {
    a: ["res.send('<h1>hi</h1>')", 'page'], b: ['res.send({ ok: 1 })', 'json'], e: ["page(res, 'x')", 'unseen'], f: ["res.end('<h1>x</h1>')", 'page'], h: ["res.type('html').send(layout('x'))", 'page'], i: ["const html = layout('x'); res.send(html)", 'unseen'],
    j: ["res.send(layout('x'))", 'unseen'], k: ["const jsonLd = {}; res.render('x', { jsonLd })", 'page'], m: ['res.send(`<script>${JSON.stringify({ a: 1 })}</script>`)', 'page'], n: ["res.type('application/json').send('{\"a\":1}')", 'json'], o: ["res.setHeader('content-type', 'application/json'); res.end('{\"a\":1}')", 'json'],
    r: ["res.redirect('/')", 'unseen'], u: ['res.jsonp({ a: 1 })', 'json'], v: ['const view = { render: () => 1 }; view.render(); res.send({ v: 1 })', 'json'], w: ["const x = { html(a) { return a } }; res.send({ body: x.html('a') })", 'json'], x: ["const r = await fetch('x'); await r.json(); res.send('<p>x</p>')", 'page'],
    y: ["require('fs').createReadStream('x').pipe(res)", 'unseen'], z: ["if (!q) return res.status(404).send('No such thing'); res.json({ a: 1 })", 'json'], l: ["if (!q) return res.status(404).json({ no: 1 }); res.send(layout('x'))", 'unseen'], q: ['page(res, list.map((x) => ({ x })))', 'unseen'],
  };
  const d = await hours({}, HOURS.replace('app.listen', `${Object.entries(R).map(([p, [c]]) => `app.get('/v/${p}', async (req, res) => { ${c}; });\n`).join('')}app.get('/v/named', list);\napp.route('/v/both').get((req, res) => res.json({ a: 1 })).post((req, res) => res.json({}));\napp.listen`)), ops = OPS(planOf(d));
  for (const [p, [code, is]] of Object.entries(R)) { const o = ops.find((x) => x.path === `/v/${p}`)!; expect([o.access, /did not see/.test(o.note ?? '') ? 'unseen' : /answers a page/.test(o.note ?? '') ? 'page' : 'json'], code).toEqual([is === 'json' ? 'public' : null, is]); }
  expect(ops.find((x) => x.path === '/v/named')!.access).toBeNull(); expect(ops.find((x) => x.path === '/v/both' && x.method === 'GET')!.access).toBe('public');
});

it('T7 an upgrade stopped after its record was written is finished, not undone', async () => {
  const d = await hours(); edit(d, 'server.js', (t) => t.replace('3000', '3711'));
  // As a run leaves it that is stopped just before it deletes its pending file.
  const plan = read(d, 'herewide.actions.json'), record = readManifest(d)!; writePending(d, [{ path: 'herewide.actions.json', content: 'x' }]); const pending = read(d, '.herewide/pending.json');
  await init(d); const right = read(d, 'herewide.actions.json'); expect(right).toContain('3711'); put(d, '.herewide/pending.json', pending);
  const r = await init(d); expect(r.text).not.toContain('stopped half-way'); expect(read(d, 'herewide.actions.json')).toBe(right); expect(existsSync(join(d, '.herewide/pending.json'))).toBe(false);
  // One stopped before that is still put back.
  writeManifest(d, record); put(d, '.herewide/pending.json', pending); expect((await remove(d)).text).toContain('stopped half-way'); expect(plan).toContain('3000'); expect(existsSync(join(d, 'herewide.actions.json'))).toBe(false);
});

describe('T9 a port is put right only where the project shows one', () => {
  it.each<[string, Record<string, string>, (d: string) => void]>([
    ['a second thing that listens', { 'server.js': HOURS.replace('app.listen(3000)', 'app.listen(process.env.PORT ?? 3000)') }, (d) => edit(d, 'server.js', (t) => `${t}export const metrics = () => express().listen(9464);\n`)],
    ['PORT in its own settings', { '.env': 'PORT=3000\n' }, (d) => edit(d, 'server.js', (t) => t.replace('3000', '4863'))],
  ])('%s: the plan stays, and what was seen is said', async (_, files, how) => { const d = await hours(files); how(d); const r = await init(d); expect(planOf(d).apiBaseUrl).toBe('http://localhost:3000'); expect(r.text).toMatch(/HereWide saw port \d+ in server\.js[^\n]*cannot say/); expect(r.text).not.toMatch(/did not write 3000/); });
});

it('T10, T19 the log names the setting that is wrong', () => {
  const lines: string[] = [], log = (l: string) => { lines.push(l); };
  // eslint-disable-next-line no-new-func -- runs lines the installer itself writes, to see what they do
  const make = (env: Record<string, string>, body: string) => new Function('herewideCreate', 'process', 'console', 'actions', `${safeCreate(false).join('\n')}\n${body}`)((o: { projectKey?: string; baseUrl?: string }) => { if (o.baseUrl) return {}; if ('projectKey' in o) void o.projectKey; else new URL(env.HEREWIDE_ORIGIN!); return {}; }, { env }, { error: log }, {});
  make({ HEREWIDE_ORIGIN: 'nonsense' }, 'createActions({});'); expect(lines.pop()).toMatch(/HEREWIDE_ORIGIN is set, and what it holds is not a web address/);
  const off = orOff(false, "new URL(process.env.API_BASE_URL ?? 'also wrong');", 'herewide.actions.json');
  make({ API_BASE_URL: 'x y' }, off); expect(lines[0]).toMatch(/API_BASE_URL, which is set where your server runs, cannot be used as it is/); expect(lines.pop()).not.toContain('herewide.actions.json cannot');
  make({}, off); expect(lines.pop()).toMatch(/herewide\.actions\.json cannot be used as it is: Invalid URL/);
  make({}, orOff(false, "throw new Error('Ends so.');", 'herewide.actions.json')); expect(lines.pop()).not.toContain('..');
});

it('T11 a mention is not said to be a use', async () => {
  const d = await hours({ CODEOWNERS: '/herewide-actions.mjs @team\n' }), r = await remove(d); expect(r.code).toBe(1); expect(r.text).toContain('CODEOWNERS:1'); expect(r.text).toMatch(/If it only mentions it, take the mention out/); expect(r.text).not.toMatch(/would not work without what these lines use/);
  rmSync(join(d, 'CODEOWNERS')); expect((await remove(d)).code).toBe(0);
});

describe('T12 a website at the root with another server below it', () => {
  const below = { 'admin/package.json': pkg('express'), 'admin/server.js': HOURS.replace('/api/hours', '/api/users') };
  it('on node:http it is set up itself', async () => { const d = site({ 'package.json': pkg(), 'server.js': "import http from 'node:http';\nconst things = (q, a) => { a.end('{}'); };\nhttp.createServer(things).listen(3000);\n", ...below }), r = await init(d); expect(r.code, r.text).toBe(0); expect(r.text).toMatch(/^admin\/ has a server of its own, whose routes are not looked at here/m); expect(read(d, 'admin/server.js')).toBe(below['admin/server.js']); });
  it('one whose app HereWide does not recognise is refused, and that is said', async () => { const d = site({ 'package.json': pkg('express'), 'server.js': "const e = require('express');\nconst web = e();\nweb.listen(3000);\n", ...below }), r = await init(d); expect(r.code).toBe(1); expect(r.text).toMatch(/server in this folder itself: HereWide did not recognise one here/); });
});
