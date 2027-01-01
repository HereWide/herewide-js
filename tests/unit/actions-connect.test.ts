/**
 * `npx herewide actions connect`: one command from "runs on its own" to "seen and ruled in HereWide". HereWide is simulated here; the demonstration
 * (labs/assistant-demo) runs the same command against a real one.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { actionsConnect, connected, type ConnectInput } from '../../src/actions-connect';
import { actionsCheck, actionsRemove } from '../../src/actions-cli';
import { actionsKey, assistantsInstall } from '../../src/assistants-cli';
import { couldBeCommitted, setting } from '../../src/forget-permissions';

const made: string[] = []; afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const PK = `pk_${'a'.repeat(24)}`, KEY = `afk_abcd1234_${'k'.repeat(43)}`;
const SHOP: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0' } }), '.gitignore': '.env\n.herewide\n', '.env': 'SESSION_SECRET=x',
  'server.js': "import express from 'express';\nimport session from 'express-session';\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.use(session({ secret: process.env.SESSION_SECRET }));\nconst mustBeIn = (req, res, next) => (req.session.userId ? next() : res.redirect('/login'));\napp.get('/account/bookings', mustBeIn, (req, res) => res.send('yours'));\napp.post('/account/bookings', mustBeIn, (req, res) => res.redirect(303, '/account/bookings'));\napp.listen(3000);\n",
};
async function shop(): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), 'hw-connect-')); made.push(d); for (const [f, t] of Object.entries(SHOP)) writeFileSync(join(d, f), t); spawnSync('git', ['init', '-q'], { cwd: d, windowsHide: true });
  expect(await assistantsInstall({ dir: d }, () => undefined)).toBe(0); return d;
}
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
/** HereWide's two answers, and what was asked of it. */
function herewide(rules = 200, results = 422) { const asked: Array<{ url: string; auth: string | null; body: string }> = []; const f = (async (u: string | URL | Request, i?: RequestInit) => { asked.push({ url: String(u), auth: new Headers(i?.headers).get('authorization'), body: String(i?.body ?? '') }); return new Response('{}', { status: String(u).includes('/rules') ? rules : results }); }) as typeof fetch; return { f, asked }; }
async function connect(d: string, o: Partial<ConnectInput> = {}) { const l: string[] = []; const code = await actionsConnect({ dir: d, origin: 'https://herewide.com', env: {}, fetchImpl: herewide().f, signIn: async () => ({ projectKey: PK, projectName: 'Shop', domains: [], pageUrl: 'https://herewide.com/org/o1/projects/p1/overview' }), ...o }, (x) => { l.push(x); }); return { code, text: l.join('\n') }; }

describe('herewide actions connect', () => {
  it('signs in, opens the page for the key with its boxes ticked, checks the key, writes the settings and connects the file; the key is never shown', async () => {
    const d = await shop(), h = herewide(), opened: string[] = [], file = 'herewide-actions.mjs'; expect(read(d, file)).toMatch(/^ {2}standalone: true,/m); const server = read(d, 'server.js');
    const r = await connect(d, { fetchImpl: h.f, open: (u) => { opened.push(u); return true; }, secret: async () => ` ${KEY}\n` }); expect(r.code, r.text).toBe(0);
    expect(opened).toEqual(['https://herewide.com/org/o1/developers?project=p1&scope=activity.write,analytics.write#h-keys']);
    expect(read(d, file)).not.toContain('standalone'); expect(read(d, file)).toContain('// Connected to HereWide'); expect(spawnSync(process.execPath, ['--check', join(d, file)]).status).toBe(0);
    expect(read(d, '.env')).toMatch(new RegExp(`^SESSION_SECRET=x\\n# HereWide: signs .*\\nHEREWIDE_GRANT_KEY=.*\\n# HereWide: connects .*\\nHEREWIDE_PROJECT_KEY=${PK}\\nHEREWIDE_API_KEY=${KEY}\\n$`)); expect(read(d, 'server.js')).toBe(server);
    expect(r.text).not.toContain(KEY); expect(r.text).toContain('Connected.');
    expect(h.asked.map((a) => [a.url.replace('https://herewide.com', ''), a.auth])).toEqual([[`/v1/agent-actions/rules?project_key=${PK}`, `Bearer ${KEY}`], ['/v1/analytics/outcomes', `Bearer ${KEY}`]]);
    // The check sees them where they were written.
    const c: string[] = []; await actionsCheck({ dir: d }, (x) => { c.push(x); }, {}); expect(c.join('\n')).not.toContain('HEREWIDE_API_KEY');
    // Again: nothing to do, and nothing asked for.
    const env = read(d, '.env'), again = await connect(d, { signIn: async () => { throw new Error('not needed'); } }); expect(again.code, again.text).toBe(0); expect(again.text).toContain('was connected already'); expect(read(d, '.env')).toBe(env);
  });
  it('a removal takes it all out: the project is as it was before HereWide', async () => {
    const d = await shop(); expect((await connect(d, { secret: async () => KEY })).code).toBe(0); const l: string[] = [];
    expect(await actionsRemove({ dir: d }, (x) => { l.push(x); })).toBe(0);
    for (const [f, t] of Object.entries(SHOP)) expect(read(d, f), f).toBe(t);
    for (const f of ['herewide-actions.mjs', 'herewide.actions.json', 'herewide-customers.mjs', '.herewide/install.json']) expect(existsSync(join(d, f)), f).toBe(false);
    expect(l.join('\n')).toContain('revoke the key in HereWide');
    // Code of the project's own still reports to HereWide: its settings stay, and it is said.
    const own = await shop(); expect((await connect(own, { secret: async () => KEY })).code).toBe(0); writeFileSync(join(own, 'report.mjs'), "import { reportOutcome } from 'herewide/actions';\nexport const sold = (id) => reportOutcome({ type: 'order_placed', idempotencyKey: id });\n"); l.length = 0;
    await actionsRemove({ dir: own }, (x) => { l.push(x); }); expect(read(own, '.env'), l.join('\n')).toContain(KEY); expect(l.join('\n')).toContain('your own code uses it');
  });
  it('a key that is wrong, of another website or too weak changes nothing, and says which', async () => {
    const d = await shop(), before = [read(d, '.env'), read(d, 'herewide-actions.mjs')];
    for (const [h, key, why] of [[herewide(401), KEY, 'does not know this key'], [herewide(404), KEY, 'another website'], [herewide(403), KEY, 'activity.write and analytics.write'], [herewide(200, 403), KEY, 'activity.write and analytics.write'], [herewide(503), KEY, 'answered 503'], [herewide(), 'pk_public', 'not a server key']] as const) {
      const r = await connect(d, { fetchImpl: h.f, secret: async () => key }); expect(r.code).toBe(1); expect(r.text).toContain(why); expect(r.text).toContain('Nothing was changed.'); expect([read(d, '.env'), read(d, 'herewide-actions.mjs')]).toEqual(before);
    }
    const lost = await connect(d, { fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch, secret: async () => KEY }); expect(lost.text).toContain('could not be reached');
  });
  it('without a person at a terminal it says where the key goes, and takes it from there the next time', async () => {
    const d = await shop(), r = await connect(d); expect(r.code).toBe(1); expect(r.text).toContain('Never paste it into a chat.'); expect(r.text).toContain('/org/o1/developers?project=p1'); expect(read(d, 'herewide-actions.mjs')).toMatch(/standalone: true/);
    writeFileSync(join(d, '.env'), `SESSION_SECRET=x\nHEREWIDE_API_KEY="${KEY}"\n`); const n = await connect(d); expect(n.code, n.text).toBe(0); expect(read(d, '.env')).toContain(`HEREWIDE_API_KEY="${KEY}"\n# HereWide`); expect(read(d, '.env').match(/HEREWIDE_API_KEY/g)).toHaveLength(1);
  });
  it('refuses where the key could leak or go to the wrong place: a file Git would commit, an address without https, another website\'s setting', async () => {
    const d = await shop(); writeFileSync(join(d, '.gitignore'), ''); expect((await connect(d, { secret: async () => KEY })).text).toContain('not in .gitignore'); writeFileSync(join(d, '.gitignore'), SHOP['.gitignore']!);
    const h = herewide(); expect((await connect(d, { origin: 'http://herewide.example', secret: async () => KEY, fetchImpl: h.f })).text).toContain('not an https address'); expect(h.asked).toHaveLength(0);
    expect((await connect(d, { env: { HEREWIDE_PROJECT_KEY: `pk_${'b'.repeat(24)}` }, secret: async () => KEY })).text).toContain("another website's");
    expect((await connect(d, { dryRun: true })).text).toContain('Nothing is written in a dry run'); expect(read(d, '.env')).not.toContain('HEREWIDE_API_KEY');
    const none = mkdtempSync(join(tmpdir(), 'hw-connect-')); made.push(none); expect((await connect(none)).text).toContain('npx herewide install');
  });
  it('takes out only the line that is meant', () => {
    expect(connected('createActions({\n  // mine\n  standalone: true, // for now\n  store,\n})\n')).toBe('createActions({\n  // mine\n  store,\n})\n'); expect(connected('createActions({\r\n  standalone: true,\r\n})\r\n')).toBe('createActions({\r\n})\r\n');
    expect(connected('createActions({ store })')).toBeNull(); expect(connected('a({\n  standalone: true,\n});\nb({\n  standalone: true,\n});\n')).toBe('unclear');
  });
  it('takes out only the property where it stands among others, as the documentation writes it, and never says "connected" for what it could not see', () => {
    const on = (inside: string, before = '') => connected(`${before}export const actions = createActions(${inside});\n`), is = (inside: string) => `export const actions = createActions(${inside});\n`;
    for (const [from, to] of [['{ standalone: true }', '{ }'], ['{\n  store,\n  standalone: true\n}', '{\n  store,\n}'], ["{\n  standalone: true, rules: { a: 1 }, grants: { enabled: false },\n}", "{\n  rules: { a: 1 }, grants: { enabled: false },\n}"], ["{ store, 'standalone': true, x }", '{ store, x }'], ['{\n  standalone: true,\n  ...access.options,\n}', '{\n  ...access.options,\n}']] as const) expect(on(from), from).toBe(is(to));
    // Plainly not there: in a remark, in a text, in another object, or said to be off.
    for (const inside of ['', '{}', '{ store }', '{\n  // standalone: true would keep it apart\n  store,\n}', '{ standalone: false }', "{ business: { name: 'standalone: true', standalone: true } }", '{ ...access.options, store }']) expect(on(inside), inside).toBeNull(); expect(on('{ store }', 'const other = { standalone: true };\n')).toBeNull();
    for (const inside of ['{ standalone }', '{ standalone: process.env.ALONE === "1" }', '{ standalone: !live }', 'options', '{ ...options }', '{ store, ...(live ? {} : { standalone: true }) }', 'live ? {} : { standalone: true }', "{ ['standalone']: true }", '{ standalone: true, x, standalone: true }']) expect(on(inside), inside).toBe('unclear');
    for (const code of ['const o = {};\no.standalone = true;\nmake(o);\n', 'export const a = createActions({});\nexport const b = createActions({ standalone: true });\n', '']) expect(connected(code), code).toBe('unclear');
    // Patterns that look like the start of a remark hide nothing.
    for (const before of ['const a = /[/*]/;\n', 'const a = /^https?:\\/\\//;\n', "const a = x.replace(/'/g, '');\n", 'const half = (n) => n / 2; // or n / 3\n', "let i = 4; const x = i++ / 2; // don't\n", "const p = <p>it</p>; // don't\n", "const q = <Foo a={x} />; // don't\n", 'const r = () => /["/]/;\n']) expect(on('{ standalone: true, store }', before), before).toBe(`${before}${is('{ store }')}`);
  });
  it('a file it cannot change is said, not called connected', async () => {
    const d = await shop(), at = join(d, 'herewide-actions.mjs'), was = read(d, 'herewide-actions.mjs').replace(/standalone: true,/, 'standalone: process.env.ALONE === "1",'); writeFileSync(at, was);
    const r = await connect(d, { secret: async () => KEY }); expect(r.code).toBe(1); expect(r.text).toContain('Take it out yourself'); expect(r.text).not.toContain('Connected.'); expect(read(d, 'herewide-actions.mjs')).toBe(was); expect(read(d, '.env')).not.toContain('HEREWIDE_API_KEY');
  });
  it('what is checked is what is saved: another website\'s setting, or another address, stops it before the key is sent anywhere', async () => {
    const d = await shop(), other = `pk_${'b'.repeat(24)}`; writeFileSync(join(d, '.env'), `SESSION_SECRET=x\nHEREWIDE_PROJECT_KEY=${other}\nHEREWIDE_API_KEY=${KEY}\n`); const h = herewide(), env = read(d, '.env');
    const a = await connect(d, { projectKey: PK, fetchImpl: h.f }); expect(a.code).toBe(1); expect(a.text).toContain("another website's HEREWIDE_PROJECT_KEY"); expect(h.asked).toHaveLength(0); expect(read(d, '.env')).toBe(env);
    writeFileSync(join(d, '.env'), `HEREWIDE_ORIGIN=https://elsewhere.example\nHEREWIDE_PROJECT_KEY=${PK}\nHEREWIDE_API_KEY=${KEY}\n`); const b = await connect(d, { fetchImpl: h.f }); expect(b.code).toBe(1); expect(b.text).toContain('HEREWIDE_ORIGIN is https://elsewhere.example here'); expect(h.asked).toHaveLength(0);
    // Your own API's address, or a weaker file that a stronger one overrules, is none of this.
    const api = await shop(), acts = read(api, 'herewide-actions.mjs'); writeFileSync(join(api, 'herewide-actions.mjs'), acts.replace(/^ {2}standalone: true,/m, (l) => `${l}\n  actions: [fromOpenAPI(spec, { baseUrl: 'https://api.shop.example', projectKey: 'pk_theirs' })],`)); const fine = await connect(api, { secret: async () => KEY }); expect(fine.code, fine.text).toBe(0);
    const two = await shop(); writeFileSync(join(two, 'package.json'), JSON.stringify({ name: 'n', dependencies: { next: '16.0.0' } })); writeFileSync(join(two, '.gitignore'), '.env*\n'); writeFileSync(join(two, '.env'), 'HEREWIDE_ORIGIN=https://staging.example\n'); writeFileSync(join(two, '.env.local'), 'HEREWIDE_ORIGIN=https://herewide.com\n'); const strong = await connect(two, { secret: async () => KEY }); expect(strong.code, strong.text).toBe(0);
    // The older name goes first in a running server; so does what the code says itself; and a Next.js server reads .env as well as .env.local.
    writeFileSync(join(d, '.env'), `HEREWIDE_API_URL=https://old.example\nHEREWIDE_PROJECT_KEY=${PK}\nHEREWIDE_API_KEY=${KEY}\n`); expect((await connect(d, { fetchImpl: h.f })).text).toContain('HEREWIDE_API_URL is https://old.example here'); expect((await connect(d, { env: { HEREWIDE_API_URL: 'https://shell.example' }, fetchImpl: h.f })).code).toBe(1);
    const next = await shop(); writeFileSync(join(next, 'package.json'), JSON.stringify({ name: 'n', dependencies: { next: '16.0.0' } })); writeFileSync(join(next, '.gitignore'), '.env*\n'); writeFileSync(join(next, '.env'), 'HEREWIDE_ORIGIN=https://elsewhere.example\n'); expect((await connect(next, { secret: async () => KEY, fetchImpl: h.f })).text).toContain('HEREWIDE_ORIGIN is https://elsewhere.example here'); expect(existsSync(join(next, '.env.local'))).toBe(false);
    writeFileSync(join(d, '.env'), `HEREWIDE_PROJECT_KEY=${PK}\nHEREWIDE_API_KEY=${KEY}\n`); const mine = read(d, 'herewide-actions.mjs'); for (const [own, why] of [["baseUrl: 'https://old.example',", 'baseUrl in herewide-actions.mjs is https://old.example'], [`projectKey: '${other}',`, "another website's HEREWIDE_PROJECT_KEY"]] as const) { writeFileSync(join(d, 'herewide-actions.mjs'), mine.replace(/^ {2}standalone: true,/m, (l) => `${l}\n  ${own}`)); const r = await connect(d, { fetchImpl: h.f }); expect(r.text).toContain(why); expect(r.code).toBe(1); } writeFileSync(join(d, 'herewide-actions.mjs'), mine); expect(h.asked).toHaveLength(0);
    writeFileSync(join(d, '.env'), `HEREWIDE_ORIGIN=https://herewide.com/\nHEREWIDE_PROJECT_KEY=${PK}\nHEREWIDE_API_KEY=${KEY}\n`); expect((await connect(d, { fetchImpl: h.f })).code).toBe(0);
  }, 30_000);
  it('writes no key where Git cannot say whether it would be committed; a folder without a repository is fine', async () => {
    const d = await shop(); writeFileSync(join(d, '.git/config'), '[core\nbroken'); const r = await connect(d, { secret: async () => KEY }); expect(r.code).toBe(1); expect(r.text).toMatch(/Git could not say whether \.env would be committed/); expect(read(d, '.env')).not.toContain('HEREWIDE_API_KEY');
    const k: string[] = []; writeFileSync(join(d, '.env'), 'SESSION_SECRET=x\n'); expect(actionsKey({ dir: d }, (x) => { k.push(x); })).toBe(1); expect(k.join()).toContain('Nothing was written.'); expect(read(d, '.env')).toBe('SESSION_SECRET=x\n');
    const path = process.env.PATH, Path = process.env.Path; try { process.env.PATH = d; if (Path !== undefined) process.env.Path = d; expect(couldBeCommitted(d, '.env')).toContain('git is not installed here'); } finally { process.env.PATH = path; if (Path !== undefined) process.env.Path = Path; }
    const plain = mkdtempSync(join(tmpdir(), 'hw-connect-')); made.push(plain); expect(couldBeCommitted(plain, '.env')).toBeNull();
  });
  it('reads an empty setting as empty, and leaves every byte of yours as it was', async () => {
    expect(setting('HEREWIDE_API_KEY=\nDATABASE_URL=postgres://x\n', 'HEREWIDE_API_KEY')).toBeNull(); expect(setting('A=""\nB=1', 'A')).toBeNull(); expect(setting('A= # fill in\n', 'A')).toBeNull(); expect(setting('A=1\nexport A = "two" # new\n', 'A')).toBe('two'); expect(setting('XA=1\n#A=2\n', 'A')).toBeNull();
    const d = await shop(), had = Buffer.concat([Buffer.from('DB_PASSWORD=caf'), Buffer.from([0xe9]), Buffer.from('\nHEREWIDE_API_KEY=\nHEREWIDE_GRANT_KEY=\nLAST=1')]); writeFileSync(join(d, '.env'), had);
    expect(actionsKey({ dir: d }, () => undefined)).toBe(0); const r = await connect(d, { secret: async () => KEY }); expect(r.code, r.text).toBe(0); const now = readFileSync(join(d, '.env')); expect(now.subarray(0, had.length).equals(had)).toBe(true); expect(setting(now.toString('latin1'), 'HEREWIDE_API_KEY')).toBe(KEY); expect(setting(now.toString('latin1'), 'HEREWIDE_GRANT_KEY')).not.toBeNull();
    await actionsRemove({ dir: d }, () => undefined); expect(readFileSync(join(d, '.env')).equals(had)).toBe(true);
  });
  it('a removal joins no two lines of yours: what you wrote below since stays on a line of its own', async () => {
    const d = await shop(); expect(SHOP['.env']!.endsWith('\n')).toBe(false); expect((await connect(d, { secret: async () => KEY })).code).toBe(0); writeFileSync(join(d, '.env'), `${read(d, '.env')}MAIL_HOST=smtp.example\n`); await actionsRemove({ dir: d }, () => undefined); expect(read(d, '.env')).toBe('SESSION_SECRET=x\nMAIL_HOST=smtp.example\n');
  });
  it('a removal leaves no key behind after one was replaced', async () => {
    const d = await shop(), second = KEY.replace(/k{43}/, 'z'.repeat(43)); expect((await connect(d, { secret: async () => KEY })).code).toBe(0); writeFileSync(join(d, '.env'), read(d, '.env').replace(`HEREWIDE_API_KEY=${KEY}\n`, '')); expect((await connect(d, { secret: async () => second })).code).toBe(0); expect(read(d, '.env')).toContain(second);
    const l: string[] = []; await actionsRemove({ dir: d }, (x) => { l.push(x); }); expect(read(d, '.env')).toBe(SHOP['.env']); expect(l.filter((x) => x.includes('the connection to your HereWide account'))).toHaveLength(1);
  });
});
