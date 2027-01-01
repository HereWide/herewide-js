/**
 * What an independent look at the installer found (25 December 2026, look 20), each fault as it was produced there. The rule behind them: where the installer is not
 * certain it does not claim. "ready" needs its own simple lines, plainly seen; a removal rather stops once too often than once too seldom, and never takes the site down.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { actionsCheck, actionsInit, type CheckReport } from '../../src/actions-cli';
import { actionsConnect } from '../../src/actions-connect';
import { assistantsInstall } from '../../src/assistants-cli';
import { run } from '../../src/main';
import { readManifest, undoOrder, writeManifest, type Change } from '../../src/manifest';

vi.setConfig({ testTimeout: 60_000 });
const dirs: string[] = [], servers: Server[] = [];
afterAll(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const site = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-look20-')); dirs.push(d); for (const [f, t] of Object.entries(files)) put(d, f, t); return d; };
const put = (d: string, f: string, t: string) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); };
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const edit = (d: string, f: string, how: (t: string) => string) => { const was = read(d, f), now = how(was); expect(now, f).not.toBe(was); writeFileSync(join(d, f), now); };
const tree = (d: string, at = ''): Record<string, string> => Object.fromEntries(readdirSync(join(d, at), { withFileTypes: true }).filter((e) => e.name !== '.git').flatMap((e): [string, string][] => { const p = at ? `${at}/${e.name}` : e.name; return e.isDirectory() ? Object.entries(tree(d, p)) : [[p, read(d, p)]]; }));
const said = async (f: (out: (l: string) => void) => Promise<number>) => { const l: string[] = []; const code = await f((x) => { l.push(x); }); return { code, text: l.join('\n'), last: l.at(-1) ?? '' }; };
const init = (dir: string) => said((out) => actionsInit({ dir }, out));
const customers = (dir: string, offer = 'all') => said((out) => assistantsInstall({ dir, offer }, out));
const remove = (dir: string) => said((out) => run(['remove', '--offline', '--dir', dir], out));
const silent = (async () => { throw new Error('nothing answers'); }) as unknown as typeof fetch;
const check = async (dir: string, url?: string) => { let report: CheckReport | null = null; const r = await said((out) => actionsCheck({ dir, ...(url ? { url } : { fetcher: silent }), report: (x) => { report = x; } }, out, {})); return { ...r, report: report as unknown as CheckReport }; };
const at = (d: string, f: string, what: string) => `${f}:${read(d, f).split('\n').findIndex((l) => l.includes(what)) + 1}`;
const pkg = (deps: string[], more: object = {}) => JSON.stringify({ name: 'site', type: 'module', dependencies: Object.fromEntries([...deps.map((x) => [x, '^5.0.0']), ['herewide', '^0.3.0-preview.1']]), ...more });
const stopsAt = async (d: string, ...places: string[]) => { const was = tree(d), r = await remove(d); expect(r.code, r.text).toBe(1); expect(tree(d)).toEqual(was); for (const p of places) expect(r.text).toContain(p); expect(r.text).not.toMatch(/Next: nothing|uninstall herewide/); return r; };

const SESSION = "app.use(session({ name: 'sid', secret: 's', resave: false, saveUninitialized: false }));\n";
const SHOP = `import express from 'express';
import session from 'express-session';
const app = express();
app.use(express.json());
${SESSION}const findUser = (id) => (id ? { id } : null);
app.get('/login', (req, res) => res.send('<form>' + req.query.next));
app.post('/login', (req, res) => { const user = findUser(7); req.session.userId = user.id; res.redirect('/account'); });
app.get('/account', async (req, res) => { const u = findUser(req.session.userId); if (!u) return res.redirect('/login'); res.send('Yours'); });
app.post('/api/bookings', (req, res) => { if (!req.session.userId) return res.status(401).end(); const { thing, day } = req.body; res.status(201).json({ thing, day }); });
app.use((req, res) => { res.status(404).send('Not here'); });
app.listen(4100);
`;
const shop = (more: Record<string, string> = {}) => site({ 'package.json': pkg(['express', 'express-session']), '.gitignore': '.env\n', 'server.js': SHOP, ...more });
/** Installed, with the one line only the developer can write. */
const wired = async () => { const d = shop(), r = await customers(d); expect(r.code, r.text).toBe(0); edit(d, 'herewide-customers.mjs', (t) => t.replace(/^(const customerById = async \(id\) => )null;$/m, '$1({ id });')); return d; };
const HOURS = "import express from 'express';\nconst app = express();\napp.get('/api/hours', (q, a) => a.json({ open: 9 }));\napp.listen(3000);\n";
const hours = (more: Record<string, string> = {}) => site({ 'package.json': pkg(['express']), 'server.js': HOURS, ...more });
const KOA = "import Koa from 'koa';\nimport { Router } from '@koa/router';\nconst app = new Koa();\nconst router = new Router();\nrouter.get('/api/hours', (ctx) => { ctx.body = { open: 9 }; });\napp.use(router.routes());\napp.listen(3000);\n";
const FIRST = 'app.use(assistantsFirst(herewide)); // herewide:customers\n', SERVES = 'app.use(herewideActions); // herewide:actions\n';

describe('S1 a settings file is not taken away under the command that names it', () => {
  it('a start script, a workflow or a loader that names it keeps it, empty; without one it goes, and it is said', async () => {
    for (const [f, t] of [['package.json', pkg(['express', 'express-session'], { scripts: { start: 'node --env-file=.env server.js' } })], ['deploy.sh', 'docker run --env-file .env shop\n'], ['load.js', 'process.loadEnvFile();\n']] as const) {
      const d = shop(); expect((await customers(d)).code).toBe(0); put(d, f, t); const r = await remove(d); expect(r.code, r.text).toBe(0); expect(read(d, '.env')).toBe(''); expect(r.text).toMatch(/kept \.env, which is empty now/);
    }
    const d = shop(); await customers(d); const r = await remove(d); expect(existsSync(join(d, '.env'))).toBe(false); expect(r.text).toMatch(/--env-file=\.env, leave that out/);
  });
  it('one that was there before stays, also where it was empty', async () => { const d = shop({ '.env': '' }); await customers(d); const r = await remove(d); expect(r.code, r.text).toBe(0); expect(read(d, '.env')).toBe(''); });
});

describe('S2, S17 every mention that is not plainly a comment stops a removal', () => {
  it.each([
    ['a condition', "app.locals.mine = process.env.NO_AGENTS !== '1' ? herewide : null;"],
    ['a condition, last', "app.locals.mine = process.env.NO_AGENTS ? null : herewide;"],
    ['between apostrophes in backticks', "app.get('/hw', (q, a) => { a.send(`<p>Don't worry: ` + herewide.list().length + ` and you can't miss them</p>`); });"],
    ['backticks inside backticks', "app.get('/hw', (q, a) => a.send(`it's ${q.ip ? `<b>${herewide.list().length}</b>` : ''} isn't it`));"],
  ])('%s', async (_, line) => { const d = shop(); await customers(d); edit(d, 'server.js', (t) => t.replace('app.listen', `${line}\napp.listen`)); await stopsAt(d, at(d, 'server.js', line)); });
  it.each([
    ['server.js', "const m = await import(new URL('./herewide-actions.mjs', import.meta.url).href);\nconsole.log(m);\n"],
    ['server.js', "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nconsole.log(load('./herewide-actions.mjs'));\n"],
    ['server.js', 'const from = (n) => import(`./${n}.mjs`);\nfrom("herewide-actions");\n'],
    ['src/routes/coverage/index.js', "export { actions } from '../../../herewide-actions.mjs';\n"],
    ['build/tasks.js', "import '../herewide-actions.mjs';\n"],
    ['deploy.sh', '# a note\ncp herewide.actions.json out/\n'], ['.github/workflows/deploy.yml', 'steps:\n  - run: cp herewide.actions.json out/\n'], ['ecosystem.json', '{ "include": ["dist/herewide-actions.js"] }\n'],
  ])('%s: %s', async (f, t) => { const d = hours(); await init(d); if (existsSync(join(d, f))) edit(d, f, (was) => was + t); else put(d, f, t); await stopsAt(d, at(d, f, t.split('\n').find((l) => /herewide[-.]actions/.test(l))!)); });
  it('what a build wrote, a comment, words for people and the plan you edited stop nothing', async () => {
    const d = hours({ '.gitignore': 'dist/\n', 'README.md': 'See herewide-actions.mjs\n' }); await init(d); put(d, 'dist/server.js', "import './herewide-actions.mjs';\n"); put(d, 'notes.js', '// herewide-actions.mjs is gone soon\n/* herewide.actions.json too */\nexport const a = 1;\n'); put(d, 'run.sh', '# herewide.actions.json\n');
    edit(d, 'herewide.actions.json', (t) => t.replace('"access": "public"', '"access": null')); const r = await remove(d); expect(r.code, r.text).toBe(0); expect(read(d, 'server.js')).toBe(HOURS);
    // S20 and it is not said that nothing is left.
    expect(r.last).toMatch(/^Next: look at herewide\.actions\.json/); expect(r.last).not.toMatch(/nothing/);
  });
});

describe('S3, S4, S5, S15 "ready" is said of nothing but HereWide\'s own lines, plainly seen', () => {
  it('as the installer leaves it: ready, and that no assistant was seen working', async () => { const d = await wired(), r = await check(d); expect(r.code, r.text).toBe(0); expect(r.text).toMatch(/Result: ready, as far as your files say\.[^\n]*No customer's assistant was seen working/); expect(r.text).not.toMatch(/Not checked: /); });
  const moved = (t: string, line: string, before: string) => t.replace(line, '').replace(before, () => `${line}${before}`);
  const NOT = "app.use((req, res) => { res.status(404)", WALL = "app.use((req, res, next) => { if (!req.session.userId) { res.redirect('/login'); return; } next(); });\n";
  it.each<[string, (t: string) => string]>([
    ['assistantsFirst in a condition', (t) => t.replace(FIRST, "if (process.env.AGENTS === 'on') app.use(assistantsFirst(herewide));\n")],
    ['in a condition over two lines', (t) => t.replace(FIRST, "if (process.env.AGENTS === 'on')\n  app.use(assistantsFirst(herewide));\n")],
    ['after && ', (t) => t.replace(FIRST, 'process.env.AGENTS && app.use(assistantsFirst(herewide));\n')],
    ['at an address', (t) => t.replace(FIRST, "app.use('/shop', assistantsFirst(herewide));\n")],
    ['on another app', (t) => t.replace(FIRST, 'const admin = express();\nadmin.use(assistantsFirst(herewide));\n')],
    ['in a function', (t) => t.replace(FIRST, 'const later = () => { app.use(assistantsFirst(herewide)); };\n')],
    ['the actions below the 404 handler', (t) => moved(t, SERVES, 'app.listen')],
    ['the actions below a sign-in wall', (t) => moved(t, SERVES, NOT).replace("app.get('/login'", `${WALL}app.get('/login'`)],
    ['a check of your own in front of the pages', (t) => t.replace("app.get('/login'", `${WALL}app.get('/login'`)],
    ['files that end every other request', (t) => t.replace('app.use(express.json());', "app.use(express.static('public', { fallthrough: false }));")],
    ['pages that another file adds', (t) => t.replace(/^app\.(?:get|post)\('\/(?:account|api).*\n/gm, '').replace('app.listen', "import { more } from './more.js';\nmore.add(app);\napp.listen")],
    ['the actions in a comment', (t) => t.replace(SERVES, `// ${SERVES}`)],
    ['a second session for some pages, above', (t) => t.replace(FIRST, `app.use('/legacy', session({ name: 'old', secret: 'x' }));\n${FIRST}`)],
    ['a second session, below', (t) => t.replace(NOT, `app.use('/late', session({ name: 'old', secret: 'x' }));\n${NOT}`)],
    ['the session given to a function of yours', (t) => t.replace('app.use(session({', 'keep(app, session({')],
    ['a session above the actions line that is below everything', (t) => moved(t.replace(SESSION, ''), SESSION, 'app.listen')],
  ])('%s: not checked, no advice to move a line, and what to do', async (_, how) => {
    const d = await wired(); edit(d, 'server.js', how); const r = await check(d);
    expect(r.text).not.toContain('Result: ready'); expect(r.text).toMatch(/Not checked: /); expect(r.text).not.toMatch(/✗|Move it/); expect(r.code).toBe(0); expect(r.text).toMatch(/actions try http:\S+ --customer/); expect(r.report.notChecked.length).toBeGreaterThan(1);
  });
  it('S4 what stands beside the right lines at an address of its own raises no alarm', async () => {
    const d = await wired(); edit(d, 'server.js', (t) => t.replace(FIRST, `app.use('/other', herewideActions);\n${FIRST}`)); const r = await check(d); expect(r.code, r.text).toBe(0); expect(r.text).not.toMatch(/✗|Move it/);
  });
  it('what is certain is still a problem: one session, one line, the wrong way round', async () => {
    const d = await wired(); edit(d, 'server.js', (t) => t.replace(FIRST, '').replace(SESSION, SESSION + FIRST)); const r = await check(d); expect(r.code).toBe(1); expect(r.text).toMatch(/assistantsFirst\) stands below your session/);
    const e = await wired(); edit(e, 'server.js', (t) => t.replace(FIRST, `/* ${FIRST.trim().replace(' // herewide:customers', '')} */\n`)); const s = await check(e); expect(s.code).toBe(1); expect(s.text).toMatch(/nothing in your server lets an assistant act/);
  });
  it('S5 lines that were to be added by hand', async () => {
    const d = hours({ 'jobs.js': "import express from 'express';\nexport const jobs = express();\njobs.get('/api/jobs', (q, a) => a.json([]));\n" });
    expect((await init(d)).text).toContain('Serve it'); const r = await check(d); expect(r.text).not.toContain('Result: ready'); expect(r.text).toMatch(/Not checked: whether .* serves the actions/);
  });
  it('S15 Hono: a page that asks a session of its own, and actions that nothing serves', async () => {
    const d = site({ 'package.json': pkg(['hono']), '.env': 'HEREWIDE_GRANT_KEY=x\n', 'herewide-customers.mjs': "import { assistants, fileStore } from 'herewide/actions';\nexport const access = assistants({ loginCookies: ['session'], customers: () => ({ user, byId, store: fileStore() }) });\n", 'herewide-actions.mjs': "import { createActions, fromOpenAPI } from 'herewide/actions';\nexport const actions = createActions({\n  ...access.options,\n  standalone: true,\n});\nconst api = fromOpenAPI(spec, {});\n",
      'app.js': "import { Hono } from 'hono';\nimport { actions } from './herewide-actions.mjs';\nconst app = new Hono();\nconst currentCustomer = async (c) => sessions.get(c.req.header('cookie'));\napp.get('/orders', async (c) => { const customer = await currentCustomer(c); if (!customer) return c.redirect('/login'); return c.text(customer.orders); });\nexport default app;\n",
      'herewide.actions.json': JSON.stringify({ source: { routes: true }, apiBaseUrl: 'http://localhost:4100', generated: { file: 'herewide-actions.mjs', serve: 'hono' }, operations: {}, website: { signIn: '/login?next={return}', areas: { mine: { offered: true, title: 'Orders', description: 'Shows them.', risk: 'read', pages: ['/orders'] } } } }) });
    const r = await check(d); expect(r.text).not.toContain('Result: ready'); expect(r.text).toMatch(/Not checked: [^\n]*serves the actions/); expect(r.text).toMatch(/Not checked: [^\n]*\/orders/);
  });
  const answers = async (how: (path: string) => [number, string, Record<string, string>?]) => { const s = createServer((q, a) => { const [status, body, headers] = how(q.url!); a.writeHead(status, { 'content-type': body.startsWith('{') ? 'application/json' : 'text/html', ...headers }).end(body); }); servers.push(s); await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); }); return `http://localhost:${(s.address() as AddressInfo).port}`; };
  it('S3 with --url the running server decides', async () => {
    const d = await wired(), LIST = '{"actions":[]}', POPPY = '{"protocol_version":"1"}';
    for (const [how, says] of [
      [() => [404, '<h1>Not here</h1>'], /answered 404/], [() => [302, '', { location: '/login' }], /./],
      [(p) => (p === '/api/actions' ? [200, LIST] : [404, '<h1>no</h1>']), /poppy\.json/],
      [(p) => (p === '/api/actions' ? [200, LIST] : p === '/.well-known/poppy.json' ? [200, POPPY] : [404, '<h1>no</h1>']), /oauth-protected-resource[^\n]*404/],
    ] as Array<[(path: string) => [number, string, Record<string, string>?], RegExp]>) { const r = await check(d, await answers(how)); expect(r.code, r.text).toBe(1); expect(r.text).toContain('Result: not ready'); expect(r.text).toMatch(says); }
    const none = await check(d, 'http://localhost:9'); expect(none.code).toBe(0); expect(none.text).not.toContain('Result: ready'); expect(none.text).toMatch(/Result: [^\n]*Not checked: the running app, as nothing answers/);
  });
});

describe('S6 a website with another small server below it', () => {
  it.each(['admin', 'mock', 'example'])('%s/ is left alone, and named in one line', async (b) => {
    const d = hours({ [`${b}/package.json`]: pkg(['express']), [`${b}/server.js`]: HOURS.replace('/api/hours', '/api/users').replace('3000', '3001') }), was = tree(d), r = await init(d); expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(new RegExp(`^${b}/ has a server of its own[^\\n]*npx herewide actions init --dir \\S*${b}`, 'm')); expect(read(d, 'server.js')).toContain('herewideActions'); expect(read(d, 'herewide.actions.json')).not.toContain('/api/users'); expect(read(d, `${b}/server.js`)).toBe(was[`${b}/server.js`]);
    expect((await check(d)).text).toContain('Result: ready'); expect((await remove(d)).code).toBe(0); expect(tree(d)).toEqual(was);
  });
});

describe('S7, S8 after an upgrade', () => {
  const OLD = "const planUrl = new URL('./herewide.actions.json', import.meta.url);\nconst plan = JSON.parse(readFileSync(planUrl, 'utf8'));\nconst offered = Object.entries(plan.operations).filter(([, o]) => o.access);\nif (offered.length) {\n  console.log('mine');\n  for (const d of fromOpenAPI({}, {}).definitions) actions.define(d);\n}\n";
  it.each([['edited', (t: string) => t], ['its end marker gone', (t: string) => t.replace(/\/\/ herewide:generated:end offer.*\n/, '')]])('S7 the block that reads the plan, %s: init and check say that it can still stop the server, with the lines', async (name, how) => {
    const d = hours(); await init(d); edit(d, 'herewide-actions.mjs', (t) => how(t.replace(/(:start offer[^\n]*\n)[\s\S]*?(\/\/ herewide:generated:end offer)[^\n]*/, (_, a: string, b: string) => `${a}${OLD}${b}`)));
    const r = await init(d), c = await check(d); for (const x of [r, c]) { expect(x.text).toMatch(/herewide-actions\.mjs can still stop your website/); expect(x.text).toContain('function herewideOffer() {'); }
    expect(r.text).not.toContain('removed by you'); if (name !== 'edited') expect(r.text).toMatch(/has lost one of the two marker lines/); expect(c.text).not.toContain('Result: ready'); expect(r.last).toMatch(/^Not finished/);
  });
  const later = async (how: (t: string) => string) => { const d = hours(); await init(d); edit(d, 'server.js', (t) => t.replace('3000', '3711')); if (how('x') !== 'x') edit(d, 'herewide.actions.json', how); return d; };
  it('S8 a guessed port is put right and said; in a plan that somebody edited it is only said', async () => {
    const d = await later((t) => t), r = await init(d); expect(JSON.parse(read(d, 'herewide.actions.json')).apiBaseUrl).toBe('http://localhost:3711'); expect(r.text).toMatch(/3711[^\n]*the 3000 there was HereWide's own/); expect((await init(d)).text).toContain('Everything is up to date');
    const e = await later((t) => `${t.trimEnd()}\n\n`); expect((await check(e)).text).toMatch(/Not checked: which address[^\n]*3000[^\n]*3711/); const s = await init(e); expect(JSON.parse(read(e, 'herewide.actions.json')).apiBaseUrl).toBe('http://localhost:3000'); expect(s.text).toMatch(/server\.js says port 3711/);
  });
});

it('S9 a page is not offered as an action, and one that is offered is not ready', async () => {
  const d = hours({ 'server.js': HOURS.replace('app.listen', "app.get('/', (q, a) => a.render('home', { json: 0 && 1 }));\napp.get('/tools', (q, a) => { a.render('tools', { all: [] }); });\napp.get('/hello', (q, a) => a.send('Hello'));\napp.listen") }), r = await init(d);
  const ops = Object.values(JSON.parse(read(d, 'herewide.actions.json')).operations) as Array<{ path: string; access: string | null; note?: string }>;
  expect(ops.filter((o) => o.access).map((o) => o.path)).not.toContain('/tools'); expect(ops.find((o) => o.path === '/hello')!.access).toBeNull(); expect(ops.find((o) => o.path === '/api/hours')!.access).toBe('public'); expect(r.text).toMatch(/\/tools .*answers a page/);
  edit(d, 'herewide.actions.json', (t) => { const p = JSON.parse(t); for (const o of Object.values(p.operations) as Array<{ path: string; access: string | null; note?: string }>) if (o.path === '/tools') { o.access = 'public'; delete o.note; } return JSON.stringify(p); });
  const c = await check(d); expect(c.text).not.toContain('Result: ready'); expect(c.text).toMatch(/GET \/tools looks as if it answers a page/);
});

it('S10 your files are put right before HereWide\'s are deleted, those that others read last', () => {
  const c = (path: string, action: Change['action']): Change => ({ product: 'x', path, action, after: '' });
  expect(undoOrder([c('herewide.actions.json', 'created'), c('src/herewide-actions.ts', 'created'), c('src/herewide-customers.ts', 'created'), c('app/api/route.ts', 'created'), c('src/app.ts', 'edited')]).map((x) => x.path)).toEqual(['src/app.ts', 'app/api/route.ts', 'src/herewide-customers.ts', 'src/herewide-actions.ts', 'herewide.actions.json']);
});

it('S10 what a stopped removal left beside a file does not stop the next one', async () => {
  const d = hours(), was = tree(d); await init(d); put(d, 'herewide-actions.mjs.herewide.tmp', read(d, 'herewide-actions.mjs')); const r = await remove(d); expect(r.code, r.text).toBe(0); rmSync(join(d, 'herewide-actions.mjs.herewide.tmp')); expect(tree(d)).toEqual(was);
});

it('S11 after connect nothing is said to be changed by you, and nothing stays', async () => {
  const d = shop(), was = tree(d); await init(d); await customers(d);
  const r = await said((out) => actionsConnect({ dir: d, origin: 'https://herewide.com', env: { HEREWIDE_API_KEY: `afk_abcd1234_${'k'.repeat(43)}`, HEREWIDE_PROJECT_KEY: `pk_${'a'.repeat(24)}` }, fetchImpl: (async (u: string | URL | Request) => new Response('{}', { status: String(u).includes('rules') ? 200 : 422 })) as typeof fetch }, out)); expect(r.code, r.text).toBe(0);
  const s = await remove(d); expect(s.code, s.text).toBe(0); expect(s.text).not.toMatch(/you changed it|\.herewide\/removed/); expect(tree(d)).toEqual(was); expect(s.last).toMatch(/^Next: nothing;/);
});

it('S12 the generated files read a plan with a byte order mark, and their one line in the log names the file and what to do', async () => {
  const d = await wired(), actions = read(d, 'herewide-actions.mjs'), theirs = read(d, 'herewide-customers.mjs'); for (const t of [actions, theirs]) expect(t).toContain(".replace(/^\\uFEFF/, '')");
  expect(actions).toMatch(/herewide\.actions\.json cannot be used as it is: .*npx herewide actions check says what is wrong/); expect(actions).toContain(".replace(/\\s+/g, ' ')"); expect(theirs).toContain('return p?.operations ? p : null;');
});
it('S12 a plan with a byte order mark is read; one that is no plan is said to be none', async () => {
  const d = hours(); await init(d); edit(d, 'herewide.actions.json', (t) => `\uFEFF${t}`); expect((await check(d)).text).toContain('get_hours'); expect((await init(d)).code).toBe(0);
  for (const t of ['null', '[]', '"x"']) { put(d, 'herewide.actions.json', t); const r = await check(d); expect(r.code, r.text).toBe(1); expect(r.text).toMatch(/herewide\.actions\.json/); expect(r.text).not.toMatch(/undefined|Cannot read/); }
});

describe('S14 what Prettier does to HereWide\'s lines', () => {
  /** Prettier 3 with its default settings, word for word. */
  const TIDY: Array<[string, string, Record<string, string>, (t: string) => string]> = [
    ['Koa', KOA, { koa: '^3', '@koa/router': '^14' }, (t) => t.replace(/^import \{ (.*), (.*) \} from '(.*)';/m, 'import {\n  $1,\n  $2,\n} from "$3";').replace(/^app\.use\(\(ctx, next\) => .*?; /m, 'app.use((ctx, next) =>\n  herewideAnswers(ctx.path)\n    ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res))\n    : next(),\n); ')],
    ['Hono', "import { Hono } from 'hono';\nconst app = new Hono();\napp.get('/', (c) => c.text('home'));\nexport default app;\n", { hono: '^4' }, (t) => t.replace(/^import \{ (.*), (.*) \} from '(.*)';/m, 'import {\n  $1,\n  $2,\n} from "$3";').replace(/^app\.use\(\(c, next\) => .*?; /m, 'app.use((c, next) =>\n  herewideAnswers(c.req.path) ? herewideActions(c.req.raw) : next(),\n); ')],
    ['Fastify', "import Fastify from 'fastify';\nconst app = Fastify();\napp.get('/', async () => 'home');\napp.listen({ port: 3000 });\n", { fastify: '^5' }, (t) => t.replace(/^import \{ (.*), (.*) \} from '(.*)';/m, 'import {\n  $1,\n  $2,\n} from "$3";').replace(/^app\.addHook.*?; \}\); /m, 'app.addHook("onRequest", (request, reply, done) => {\n  if (!herewideAnswers(request.raw.url ?? "")) return done();\n  reply.hijack();\n  void herewideActions(request.raw, reply.raw);\n}); ')],
  ];
  it.each(TIDY)('%s: known again, still served, and taken out exactly', async (_, server, deps, tidy) => {
    const d = site({ 'package.json': JSON.stringify({ type: 'module', dependencies: { ...deps, herewide: '^0.3.0-preview.1' } }), 'server.js': server }); await init(d); edit(d, 'server.js', tidy); expect(read(d, 'server.js')).toMatch(/\n\}?\)?;? ?\)?;? ?\/\/ herewide:actions|\n\} from/);
    const c = await check(d); expect(c.text).not.toMatch(/serves the actions/); const r = await remove(d); expect(r.code, r.text).toBe(0); expect(read(d, 'server.js')).toBe(server);
  });
  it('with a word of yours in it, it is refused, and the advice survives the next format', async () => {
    const [, server, , tidy] = TIDY[0]!, d = site({ 'package.json': pkg(['koa', '@koa/router']), 'server.js': server }); await init(d); edit(d, 'server.js', (t) => tidy(t).replace(': next(),', ': next(), // ours'));
    const r = await stopsAt(d, 'server.js'); expect(r.text).toMatch(/Take each whole statement out by hand/); expect(r.text).not.toMatch(/on one line/);
  });
});

it('S16 a record that a stopped removal left empty', async () => {
  const d = hours(), was = tree(d); await init(d); const m = readManifest(d)!; await remove(d); writeManifest(d, { ...m, products: [], changes: [], folders: [] });
  const r = await remove(d); expect(r.code, r.text).toBe(0); expect(r.text).not.toMatch(/undefined|Cannot read/); expect(tree(d)).toEqual(was); expect(r.last).toMatch(/^Next: nothing;/);
});

it('S2 a folder of sources that Git leaves out because its name is a build\'s is searched all the same', async () => {
  const d = hours({ '.gitignore': 'coverage\n' }); spawnSync('git', ['init', '-q'], { cwd: d }); await init(d); put(d, 'src/coverage/index.js', "import '../../herewide-actions.mjs';\n"); put(d, 'coverage/old.js', "import '../herewide-actions.mjs';\n");
  const r = await stopsAt(d, 'src/coverage/index.js:1'); expect(r.text).not.toContain('In coverage/');
});
