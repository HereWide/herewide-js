import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { fileStore, sqlStore } from '../../src/actions/index';
import { actionsRemove } from '../../src/actions-cli';
import { findKeeper, keeperLines } from '../../src/assistant-store';
import { accessCheck } from '../../src/assistant-access';
import { findAreas, siteCode } from '../../src/assistant-login';
import { actionsKey, asFound, assistantsInstall, assistantsRemove, chosen } from '../../src/assistants-cli';

/** What the installer settles by itself, so that one command and a few names are enough. */
const made: string[] = [];
const project = (files: Record<string, string>): string => { const d = mkdtempSync(join(tmpdir(), 'hw-easy-')); made.push(d); for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
afterAll(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* a database that is still open */ } });
afterEach(() => { vi.unstubAllEnvs(); });
const said = () => { const l: string[] = []; return { out: (x: string) => { l.push(x); }, text: () => l.join('\n') }; };
const tree = (d: string, at = ''): Record<string, string> => Object.fromEntries(readdirSync(join(d, at), { withFileTypes: true }).flatMap((e) => { const p = at ? `${at}/${e.name}` : e.name; return e.isDirectory() ? Object.entries(tree(d, p)) : [[p, readFileSync(join(d, p), 'latin1')]]; }));
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const plan = (d: string) => JSON.parse(read(d, 'herewide.actions.json')) as { website: { areas: Record<string, { offered: boolean; risk: string; sensitive?: string[] }> } };
const GARAGE = (more: Record<string, string> = {}): Record<string, string> => ({
  'package.json': JSON.stringify({ name: 'garage', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0', passport: '^0.7.0' } }),
  'app.js': "const express = require('express');\nconst session = require('express-session');\nconst passport = require('passport');\nconst db = require('./db');\n\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.use(session({ secret: 'x', resave: false, saveUninitialized: false }));\npassport.serializeUser((user, done) => done(null, user.id));\npassport.deserializeUser((id, done) => done(null, db.findUser(id) || false));\napp.use(passport.initialize());\napp.use(passport.session());\napp.get('/', (req, res) => res.render('home'));\napp.get('/sign-in', (req, res) => res.render('sign-in', { next: req.query.next }));\napp.post('/sign-in', (req, res) => res.redirect('/'));\napp.use('/my', require('./account'));\napp.listen(3000);\n",
  'db.js': 'const users = [{ id: 7 }];\nmodule.exports = { findUser: (id) => users.find((u) => u.id === id), book: () => 1 };\n',
  'account.js': "const router = require('express').Router();\nconst db = require('./db');\nrouter.use((req, res, next) => { if (req.isAuthenticated()) return next(); res.redirect('/sign-in'); });\nrouter.get('/appointments', (req, res) => res.render('list'));\nrouter.get('/payment-details', (req, res) => res.render('cards'));\nrouter.post('/appointments', (req, res) => { const { day, time } = req.body; db.book(day, time); res.redirect('/my/appointments'); });\nrouter.post('/checkout', (req, res) => { res.redirect('/my/orders'); });\nmodule.exports = router;\n", ...more });
const install = async (dir: string, o: { offer?: string; ask?: (q: string) => Promise<string>; dryRun?: boolean } = {}) => { const s = said(); return { code: await assistantsInstall({ dir, ...o }, s.out), text: s.text() }; };

describe('where permissions are kept, without being asked', () => {
  const at = (file: string, text: string, more: Record<string, string> = {}) => findKeeper(siteCode(project({ 'package.json': '{}', [file]: text, ...more })));
  it('is the one connection your own code exports, however it is written', () => {
    for (const [file, text, want] of [
      ['lib/db.ts', "import { Pool } from 'pg';\nexport const pool = new Pool({ connectionString: process.env.DATABASE_URL });\n", { kind: 'pg', name: 'pool', as: 'named', cjs: false }],
      ['lib/db.ts', "import { Pool } from 'pg';\nconst g = globalThis as unknown as { pool?: Pool };\nexport const pool = g.pool ?? new Pool();\n", { kind: 'pg', name: 'pool', as: 'named', cjs: false }],
      ['db.js', "const { Pool } = require('pg');\nconst pool = new Pool();\nmodule.exports = { pool, findUser: (id) => pool.query('select 1', [id]) };\n", { kind: 'pg', name: 'pool', as: 'member', cjs: true }],
      ['db.js', "const pg = require('pg');\nconst pool = new pg.Pool();\nmodule.exports = pool;\n", { kind: 'pg', name: 'pool', as: 'default', cjs: true }],
      ['src/sql.ts', "import postgres from 'postgres';\nconst sql = postgres(process.env.DATABASE_URL!);\nexport default sql;\n", { kind: 'postgres', name: 'sql', as: 'default', cjs: false }],
      ['db.mjs', "import Database from 'better-sqlite3';\nconst db = new Database('shop.db');\nexport { db };\n", { kind: 'sqlite', name: 'db', as: 'named', cjs: false }],
      ['db.mjs', "import { DatabaseSync } from 'node:sqlite';\nexport const db = new DatabaseSync('shop.db');\n", { kind: 'sqlite', name: 'db', as: 'named', cjs: false }],
      ['redis.ts', "import Redis from 'ioredis';\nexport const redis = new Redis(process.env.REDIS_URL!);\n", { kind: 'ioredis', name: 'redis', as: 'named', cjs: false }],
      ['redis.ts', "import { createClient } from 'redis';\nexport const client = await createClient({ url: 'x' }).connect();\n", { kind: 'redis', name: 'client', as: 'named', cjs: false }],
    ] as const) expect(at(file, text), text).toMatchObject({ file, ...want });
  });
  it('is never a guess: two of them, one nobody can import, one in memory, one for something else, one a function makes, another library of the same name', () => {
    const pool = "import { Pool } from 'pg';\nexport const pool = new Pool();\n";
    expect(at('a.ts', pool, { 'b.ts': pool })).toBeNull();
    for (const text of ["import { Pool } from 'pg';\nconst pool = new Pool();\n", "import Database from 'better-sqlite3';\nexport const db = new Database(':memory:');\n", "import { Pool } from 'pg';\nexport const replicaPool = new Pool();\n", "import { Pool } from 'pg';\nexport const reportsDb = new Pool();\n",
      "import { Pool } from 'pg';\nexport function connect() {\n  const pool = new Pool();\n  return pool;\n}\n", "import { Redis } from '@upstash/redis';\nexport const redis = new Redis({ url: 'x', token: 'y' });\n", "import { createClient } from '@supabase/supabase-js';\nexport const client = createClient('x', 'y');\n"]) expect(at('db.ts', text), text).toBeNull();
    // For something else by what it connects to, or by its file; one in a comment is none.
    for (const text of ['process.env.WAREHOUSE_URL', 'process.env.READ_REPLICA_URL', 'config.readReplicaUrl', "'postgres://db/analytics'"]) { expect(at('db.ts', `import { Pool } from 'pg';\nexport const db = new Pool({ connectionString: ${text} });\n`), text).toBeNull(); expect(at('db.ts', `import { Pool } from 'pg';\nexport const db = new Pool({\n  max: 5,\n  connectionString: ${text},\n});\n`), text).toBeNull(); }
    expect(at('redis.ts', "import Redis from 'ioredis';\nexport const redis = new Redis(process.env.CACHE_URL!);\n")).toBeNull(); for (const f of ['lib/warehouse.ts', 'reports/db.ts', 'lib/cache.ts']) expect(at(f, pool), f).toBeNull();
    // Also through a name of its own.
    expect(at('db.ts', "import { Pool } from 'pg';\nconst connectionString = process.env.WAREHOUSE_URL;\nexport const db = new Pool({ connectionString });\n")).toBeNull(); expect(at('db.ts', "import { Pool } from 'pg';\nconst connectionString = process.env.DATABASE_URL;\nexport const db = new Pool({ connectionString });\n")).toMatchObject({ name: 'db' });
    expect(at('db.ts', "import { Pool } from 'pg';\n/*\nexport const pool = new Pool();\n*/\n")).toBeNull();
    // And what only sounds like it is still yours.
    for (const text of ["{ connectionString: process.env.DATABASE_URL, max: process.env.NODE_ENV === 'test' ? 1 : 10 }", "{ connectionString: process.env.PUBLIC_DB_URL, idleTimeoutMillis: 1000, options: '-c search_path=public' }"]) expect(at('db.ts', `import { Pool } from 'pg';\nexport const pool = new Pool(${text});\n`), text).toMatchObject({ name: 'pool' });
    for (const f of ['tests/db.ts', join('scripts', 'db.ts').replace(/\\/g, '/'), 'migrations/db.ts', 'app/orders/route.ts']) expect(at(f, pool), f).toBeNull();
  });
  it('is written into the customers file with its import, and said in one sentence; without a database it is a file of its own', async () => {
    const d = project(GARAGE({ 'package.json': JSON.stringify({ name: 'garage', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0', passport: '^0.7.0', pg: '^8' } }), 'db.js': "const { Pool } = require('pg');\nconst pool = new Pool();\nmodule.exports = { pool, findUser: (id) => pool.query('select id from people where id = $1', [id]).then((r) => r.rows[0]), book: () => 1 };\n" }));
    const r = await install(d); expect(r.code, r.text).toBe(0); const code = read(d, 'herewide-customers.mjs');
    expect(code).toContain("import yourStoreFile from './db.js';"); expect(code).toContain('    store: sqlStore((text, values) => yourStoreFile.pool.query(text, values)),'); expect(code).toMatch(/^import \{ assistants, sqlStore, /m);
    expect(r.text).toContain('What your customers allow is kept in your own database (db.js), in one table of its own, herewide_actions, made when it is first needed.'); expect(r.text).not.toContain('for you:');
    expect(spawnSync(process.execPath, ['--check', join(d, 'herewide-customers.mjs')]).status).toBe(0);
    const plain = project(GARAGE()), p = await install(plain); expect(read(plain, 'herewide-customers.mjs')).toContain('    store: fileStore(),'); expect(p.text).toContain('in a small private file on your server'); expect(p.text).not.toContain('for you:');
    // A host that keeps no files is a question, before it goes live.
    const v = await install(project(GARAGE({ 'vercel.json': '{}' }))); expect(v.text).toContain('Which database should keep what your customers allow?');
    expect(keeperLines(null, null).store).toBe('fileStore()');
  });
});

/** The command's own source, here and in the public repository. */
const STORE = ['packages/cli/src', 'src'].map((x) => join(import.meta.dirname, '../..', x, 'actions/store.ts')).find((x) => existsSync(x))!;
describe('the file that keeps permissions', () => {
  const key = () => `k${Math.random()}`;
  it('makes itself when first needed, survives a restart, is one for every copy of your code, and is never in Git', async () => {
    const folder = join(project({}), 'data'), a = fileStore({ folder }); expect(existsSync(folder)).toBe(false);
    const k = key(); expect(await a.claim(k, 'one', 60)).toBeNull(); expect(await a.claim(k, 'two', 60)).toBe('one');
    const b = fileStore({ folder }); expect(await b.claim(k, 'three', 60)).toBe('one'); expect(await b.swap(k, 'one', 'four', 60)).toBe(true); expect(await a.swap(k, 'one', 'five', 60)).toBe(false); expect(await a.claim(k, 'x', 60)).toBe('four');
    expect(readFileSync(join(folder, '.gitignore'), 'utf8')).toBe('*\n'); if (process.platform !== 'win32') expect(statSync(join(folder, 'permissions.db')).mode & 0o077).toBe(0);
    // Another process, as after a release.
    const file = join(folder, '..', 'store.mjs'); buildSync({ entryPoints: [STORE], outfile: file, bundle: true, platform: 'node', format: 'esm' });
    const at = JSON.stringify(folder), r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { fileStore } = await import(${JSON.stringify(pathToFileURL(file).href)}); console.log(await fileStore({ folder: ${at} }).claim(${JSON.stringify(k)}, 'y', 60));`], { encoding: 'utf8', cwd: process.cwd() });
    expect(r.stdout.trim(), r.stderr).toBe('four');
  }, 30_000);
  it('one of a hundred at once wins', async () => { const folder = join(project({}), 'data'), s = [fileStore({ folder }), fileStore({ folder })], k = key(); const r = await Promise.all(Array.from({ length: 100 }, (_, i) => s[i % 2]!.claim(k, String(i), 60))); expect(r.filter((x) => x === null)).toHaveLength(1); });
  it('says once, and goes on in this process, where a host keeps no files or a file cannot be made', async () => {
    for (const [env, name] of [['VERCEL', 'Vercel'], ['AWS_LAMBDA_FUNCTION_NAME', 'AWS Lambda'], ['NETLIFY', 'Netlify']] as const) {
      vi.stubEnv(env, '1'); const lines: string[] = [], folder = join(project({}), 'data'), s = fileStore({ folder, say: (l) => lines.push(l) }), k = key();
      expect(await s.claim(k, 'a', 60)).toBeNull(); expect(await s.claim(k, 'b', 60)).toBe('a'); expect(lines).toHaveLength(1); expect(lines[0]).toContain(`${name} keeps no files`); expect(existsSync(folder)).toBe(false); vi.unstubAllEnvs();
    }
    const d = project({ data: 'a file is in its place' }), lines: string[] = [], s = fileStore({ folder: join(d, 'data'), say: (l) => lines.push(l) }); expect(await s.claim(key(), 'a', 60)).toBeNull(); expect(lines.join()).toContain('a file could not be made'); expect(read(d, 'data')).toBe('a file is in its place');
  });
  const child = (folder: string, body: string) => { const file = join(folder, '..', 'store.mjs'); if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); buildSync({ entryPoints: [STORE], outfile: file, bundle: true, platform: 'node', format: 'esm' }); } return spawn(process.execPath, ['--input-type=module', '-e', `const { fileStore } = await import(${JSON.stringify(pathToFileURL(file).href)}); const s = fileStore({ folder: ${JSON.stringify(folder)} }); ${body}`], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }); };
  const text = (p: ReturnType<typeof child>) => new Promise<{ out: string; err: string }>((r) => { let out = '', err = ''; p.stdout.on('data', (d: Buffer) => { out += String(d); }); p.stderr.on('data', (d: Buffer) => { err += String(d); }); p.on('close', () => r({ out: out.trim(), err })); });
  it('is one file for processes that start in the same moment: none of them goes on alone', async () => {
    for (let round = 0; round < 2; round++) {
      const folder = join(project({}), 'data'), at = Date.now() + 1500, all = Array.from({ length: 4 }, (_, i) => text(child(folder, `await new Promise((r) => setTimeout(r, ${at} - Date.now())); console.log(await s.claim('first', 'p${i}', 60) ?? 'mine');`)));
      const r = await Promise.all(all); expect(r.map((x) => x.err).join('')).not.toContain('in this process only'); expect(r.filter((x) => x.out === 'mine'), JSON.stringify(r)).toHaveLength(1); expect(new Set(r.map((x) => x.out).filter((x) => x !== 'mine')).size).toBe(1);
    }
  }, 40_000);
  it('that is damaged, or held by somebody, lets nobody in and forgets nothing: every call fails until it can be opened', async () => {
    const folder = join(project({}), 'data'), file = join(folder, 'permissions.db'), first = fileStore({ folder }); await first.claim('grants-off', 'off', 60);
    const copy = join(project({ 'data/permissions.db': 'this is not a database, but it was one until the disk filled up'.repeat(40) }), 'data'), lines: string[] = [], s = fileStore({ folder: copy, say: (l) => lines.push(l) });
    await expect(s.claim('grants-off', 'on', 60)).rejects.toThrow(/cannot be opened/); await expect(s.swap('a', 'b', 'c', 60)).rejects.toThrow(/cannot be opened/); expect(lines).toHaveLength(1); expect(lines[0]).toContain('No assistant is let in until it can'); expect(readFileSync(join(copy, 'permissions.db'), 'utf8')).toContain('this is not a database');
    // Brought back: the next request finds it, without a restart.
    rmSync(join(copy, 'permissions.db')); const { DatabaseSync } = process.getBuiltinModule('node:sqlite'); const from = new DatabaseSync(file); from.exec(`vacuum into '${join(copy, 'permissions.db').replace(/\\/g, '/')}'`); from.close(); expect(await s.claim('grants-off', 'on', 60)).toBe('off');
    // A folder is in its place: it is there, so it is not "no file".
    const odd = project({ 'data/permissions.db/x': '' }), t = fileStore({ folder: join(odd, 'data'), say: () => undefined }); await expect(t.claim('k', 'v', 60)).rejects.toThrow(/cannot be opened/);
  });
  it('never holds up your server while another program has the file: other requests go on, and this one is done when the file is free', async () => {
    const folder = join(project({}), 'data'), s = fileStore({ folder }); await s.claim('a', '1', 60); const { DatabaseSync } = process.getBuiltinModule('node:sqlite'), other = new DatabaseSync(join(folder, 'permissions.db'));
    for (const store of [s, fileStore({ folder })]) { other.exec('begin exclusive'); let longest = 0, last = performance.now(); const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5); const k = key(), asked = store.claim(k, 'mine', 60); await new Promise((r) => setTimeout(r, 700)); other.exec('commit'); expect(await asked).toBeNull(); clearInterval(beat); expect(longest).toBeLessThan(400); expect(await store.claim(k, 'x', 60)).toBe('mine'); }
    other.close();
  }, 20_000);
  it('in a folder that is yours only its own file is kept out of Git', async () => { const d = project({ 'disk/orders.csv': 'mine' }), folder = join(d, 'disk'); await fileStore({ folder }).claim(key(), 'a', 60); expect(read(folder, '.gitignore')).toBe('permissions.db*\n'); const kept = project({ 'disk/.gitignore': 'x\n' }); await fileStore({ folder: join(kept, 'disk') }).claim(key(), 'a', 60); expect(read(kept, 'disk/.gitignore')).toBe('x\npermissions.db*\n'); await fileStore({ folder: join(kept, 'disk') }).claim(key(), 'a', 60); expect(read(kept, 'disk/.gitignore')).toBe('x\npermissions.db*\n'); });
  it('is where HEREWIDE_DATA_DIR says', async () => { const d = join(project({}), 'disk'); vi.stubEnv('HEREWIDE_DATA_DIR', d); await fileStore().claim(key(), 'a', 60); expect(existsSync(join(d, 'permissions.db'))).toBe(true); });
});

describe('the table in your own database', () => {
  const missing = () => Object.assign(new Error('relation "herewide_actions" does not exist'), { code: '42P01' });
  it('is made once, by the first request that finds it missing, however many come at once', async () => {
    const ran: string[] = []; let there = false;
    const s = sqlStore(async (text) => { ran.push(text); if (/^create table/.test(text)) { await new Promise((r) => setTimeout(r, 5)); there = true; return []; } if (/^(create|alter)/.test(text)) return []; if (!there) throw missing(); return [{ value: 'v' }]; });
    await Promise.all(Array.from({ length: 8 }, (_, i) => s.claim(`k${i}`, 'v', 60)));
    expect(ran.filter((t) => /^create table/.test(t))).toHaveLength(1); expect(ran.filter((t) => /enable row level security/.test(t))).toHaveLength(1); expect(ran.every((t) => !/;\s*\S/.test(t))).toBe(true);
  });
  it('that may not be made is said, with the command; any other fault stays what it was', async () => {
    const no = sqlStore(async (text) => { if (/^create table/.test(text)) throw Object.assign(new Error('permission denied for schema public'), { code: '42501' }); throw missing(); });
    await expect(no.claim('k', 'v', 60)).rejects.toThrow(/could not be made \(42501\).*npx herewide actions schema/); await expect(no.claim('k', 'v', 60)).rejects.toThrow(/42501/);
    let n = 0; const down = sqlStore(async () => { n++; throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }); }); await expect(down.claim('k', 'v', 60)).rejects.toThrow('connection refused'); expect(n).toBe(1);
  });
});

describe('what assistants may do, chosen by name', () => {
  const areas = { look_around: { title: 'Look', risk: 'read' }, my_cards: { title: 'Cards', risk: 'read', sensitive: ['payment details'] }, make_booking: { title: 'Book', risk: 'write' }, checkout: { title: 'Buy', risk: 'purchase' } };
  it('all and looking never open what needs a look first, or costs money; a wrong word opens nothing', () => {
    expect(chosen('all', areas)).toEqual({ open: ['look_around', 'make_booking'], held: [] }); expect(chosen('looking', areas)).toEqual({ open: ['look_around'], held: [] }); expect(chosen('none', areas)).toEqual({ open: [], held: [] }); expect(chosen('', areas)).toEqual({ open: [], held: [] });
    expect(chosen('1, 3', areas)).toMatchObject({ open: ['look_around', 'make_booking'] });
    const c = chosen('make_booking checkout my_cards', areas); expect(c).toMatchObject({ open: ['make_booking'] }); expect((c as { held: string[][] }).held.map((x) => x[0])).toEqual(['checkout', 'my_cards']);
    for (const wrong of ['make-booking', '9', '0', 'yes', 'everything', 'look_around,delete']) expect(chosen(wrong, areas), wrong).toContain('is none of them');
  });
  it('--offer opens exactly those, in the same run or later; without it, and without a person there, nothing is open', async () => {
    const d = project(GARAGE()), none = await install(d); expect(Object.values(plan(d).website.areas).some((a) => a.offered)).toBe(false); expect(none.text).toContain('Nothing is open to assistants yet.'); expect(none.text).toContain('npx herewide install --products assistants --offer ');
    const later = await install(d, { offer: 'my_appointments,make_appointment' }); expect(later.code, later.text).toBe(0); const open = () => Object.entries(plan(d).website.areas).filter(([, a]) => a.offered).map(([n]) => n).sort(); expect(open()).toEqual(['make_appointment', 'my_appointments']); expect(later.text).not.toContain('Nothing is open');
    const was = tree(d), wrong = await install(d, { offer: 'my_apointments' }); expect(wrong.code).toBe(2); expect(wrong.text).toContain('Nothing was written.'); expect(tree(d)).toEqual(was);
    const once = project(GARAGE()), all = await install(once, { offer: 'all' }); expect(all.code).toBe(0); const a = plan(once).website.areas; expect(a.make_appointment!.offered).toBe(true); for (const [n, x] of Object.entries(a)) if (x.risk === 'purchase' || x.sensitive?.length) expect(x.offered, n).toBe(false); expect(Object.values(a).filter((x) => x.risk === 'purchase' || x.sensitive?.length).length).toBeGreaterThan(1);
    const dry = project(GARAGE()), before = tree(dry); await install(dry, { offer: 'all', dryRun: true }); expect(tree(dry)).toEqual(before);
  });
  /** One Express website with these addresses behind its sign-in. */
  const site = (routes: string[], more: { body?: string; deps?: Record<string, string>; files?: Record<string, string> } = {}) => project({ 'package.json': JSON.stringify({ name: 's', dependencies: { express: '^4', 'express-session': '^1', ...more.deps } }), ...more.files,
    'app.js': `const express = require('express');\nconst session = require('express-session');\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.use(session({ secret: 'x' }));\nconst mustBeIn = (req, res, next) => (req.session.userId ? next() : res.redirect('/login'));\n${routes.map((r) => { const [m, p] = r.split(' ') as [string, string]; return `app.${m.toLowerCase()}('${p}', mustBeIn, (req, res) => { ${more.body ?? ''} res.redirect(303, '/done'); });\n`; }).join('')}app.listen(3000);\n` });
  const opened = (d: string) => Object.values(plan(d).website.areas as Record<string, { offered: boolean; pages?: string[] }>).filter((a) => a.offered).flatMap((a) => a.pages ?? []).sort();
  it('all never opens what may cost money, is personal, or says nothing of what it does: those need their own name, or a look first', async () => {
    const money = ['POST /account/top-up', 'POST /donate', 'POST /auctions/:id/bid', 'POST /subscription/upgrade', 'POST /membership/renew', 'PATCH /plan', 'POST /transfer', 'POST /orders/:id/reorder'], personal = ['GET /medical-records', 'GET /salary', 'GET /tax', 'GET /wallet', 'POST /email', 'POST /account/phone', 'GET /payslips', 'DELETE /account'], silent = ['POST /frobnicate', 'POST /account/zap', 'POST /launch'];
    const harmless = ['GET /account/orders', 'POST /messages', 'POST /bookings/:id/cancel', 'PATCH /preferences', 'GET /taxis'], d = site([...money, ...personal, ...silent, ...harmless]), r = await install(d, { offer: 'all' }); expect(r.code, r.text).toBe(0);
    expect(opened(d)).toEqual(['GET /account/orders', 'GET /taxis', 'PATCH /preferences', 'POST /bookings/*/cancel', 'POST /messages'].map((x) => x.replace(/^GET /, '')).sort());
    expect(r.text).toMatch(/Not opened: \w*zap\w*\. HereWide cannot tell what it does\./); expect(r.text).toMatch(/Not opened: \w*upgrade\w*\. It may take the customer's money.*--offer \w*upgrade/);
    // Its own name is the owner's answer; money and what is personal stay shut even then.
    const name = (page: string) => Object.entries(plan(d).website.areas as Record<string, { pages?: string[] }>).find(([, a]) => a.pages?.includes(page))![0]; const n = await install(d, { offer: [name('POST /account/zap'), name('POST /donate'), name('POST /email')].join(',') }); expect(n.code, n.text).toBe(0); expect(opened(d)).toContain('POST /account/zap'); expect(opened(d)).not.toContain('POST /donate'); expect(opened(d)).not.toContain('POST /email');
  });
  it('a page that may do something as soon as it is opened is not one that only looks', async () => {
    const acts = ['GET /orders/:id/cancel', 'GET /orders/:id/reorder', 'GET /account/upgrade', 'GET /buy/:id', 'GET /donate/:amount', 'GET /lots/:id/bid', 'GET /account/top-up', 'GET /orders/place'], d = site([...acts, 'GET /account/membership', 'GET /orders', 'GET /bids', 'GET /my/credits']); for (const offer of ['looking', 'all']) { const r = await install(d, { offer }); expect(opened(d), r.text).toEqual(['/account/membership', '/bids', '/my/credits', '/orders']); expect(r.text).toContain('to open its page may already do something'.replace(/^t/, 'T')); }
    const pays = site(['GET /account/box'], { body: 'await stripe.paymentIntents.create({ amount: 1 });' }); await install(pays, { offer: 'looking' }); expect(opened(pays)).toEqual([]); const now = JSON.parse(read(pays, 'herewide.actions.json')) as Parameters<typeof accessCheck>[1]; for (const a of Object.values(now.website!.areas!)) a.offered = true; expect(accessCheck(pays, now, {}).findings.map((x) => x.message).join('\n')).toMatch(/looks as if it takes money, and the plan says "read"/);
  });
  it('a yes to a price, or an order, is opened by its own name only, whoever takes the money', async () => {
    const d = site(['POST /credits/add', 'POST /quotes/:id/accept', 'POST /estimates/:id/approve', 'POST /orders', 'POST /basket/submit', 'POST /bookings/:id/confirm', 'POST /plan/change', 'POST /membership/pause', 'POST /orders/:id/cancel', 'POST /appointments']), r = await install(d, { offer: 'all' }); expect(opened(d), r.text).toEqual(['POST /appointments', 'POST /orders/*/cancel', ...(opened(d).includes('POST /membership/pause') ? ['POST /membership/pause'] : [])].sort());
  });
  it('ordinary words are not mistaken for other people or for a bank card', () => {
    const f = findAreas(siteCode(site(['GET /account/membership', 'GET /account/loyalty-card', 'GET /account/username', 'GET /cards', 'GET /account/bank-card', 'GET /members', 'GET /team/users', 'GET /discards']))).areas, sensitive = (page: string) => Object.values(f).find((a) => a.pages.includes(page))?.sensitive;
    for (const page of ['/account/membership', '/account/loyalty-card', '/account/username', '/discards']) expect(sensitive(page), page).toBeUndefined(); for (const page of ['/cards', '/account/bank-card', '/members', '/team/users']) expect(sensitive(page), page).toBeDefined();
  });
  it('code that only knows a payment provider is a question with a way out, and no standing complaint', async () => {
    const d = site(['POST /book']); await install(d, { offer: 'none' }); const [area] = Object.keys(plan(d).website.areas) as [string]; writeFileSync(join(d, 'app.js'), read(d, 'app.js').replace("app.post('/book', mustBeIn, (req, res) => {", "app.post('/book', mustBeIn, async (req, res) => { await stripe.customers.retrieve(req.session.payer);")); const r = await install(d, { offer: area }); expect(opened(d)).toEqual([]); expect(r.text).toContain('If you know that it takes none, write "risk": "write" and "offered": true for it in herewide.actions.json yourself');
    const p = JSON.parse(read(d, 'herewide.actions.json')) as Parameters<typeof accessCheck>[1]; p.website!.areas![area]!.offered = true; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p, null, 2)); await install(d, { offer: 'all' }); expect(opened(d)).toEqual(['POST /book']); expect(accessCheck(d, p, {}).findings.map((x) => x.message).join('\n')).not.toMatch(/takes money/);
  });
  it('a booking on a website that can take money is opened by its own name only', async () => {
    const d = site(['POST /book'], { deps: { stripe: '^17' } }), r = await install(d, { offer: 'all' }); expect(opened(d), r.text).toEqual([]); expect(r.text).toContain("may take the customer's money"); await install(d, { offer: Object.keys(plan(d).website.areas)[0]! }); expect(opened(d)).toEqual(['POST /book']);
  });
  it('an area that takes money by now is not opened as one that does not; one that is open already is named by the check', async () => {
    const d = site(['POST /book']); await install(d, { offer: 'none' }); const [area] = Object.keys(plan(d).website.areas) as [string]; expect(plan(d).website.areas[area]!.risk).toBe('write'); const before = read(d, 'app.js');
    writeFileSync(join(d, 'app.js'), before.replace("app.post('/book', mustBeIn, (req, res) => {", "app.post('/book', mustBeIn, async (req, res) => { await stripe.paymentIntents.create({ amount: 9900 });")); expect(read(d, 'app.js')).not.toBe(before);
    for (const offer of ['all', area]) { const r = await install(d, { offer }); expect(opened(d), offer).toEqual([]); if (offer === area) expect(r.text).toContain('It costs money'); }
    const now = JSON.parse(read(d, 'herewide.actions.json')) as Parameters<typeof accessCheck>[1]; now.website!.areas![area]!.offered = true; expect(accessCheck(d, now, {}).findings.map((x) => x.message).join('\n')).toMatch(/looks as if it takes money, and the plan says "write"/);
    writeFileSync(join(d, 'app.js'), before.replace(/app\.post\('\/book'/, "app.post('/book'")); expect(accessCheck(d, now, {}).findings.map((x) => x.message).join('\n')).not.toMatch(/takes money/);
  });
  it('a form for your details that takes a new e-mail address needs a look first; one that takes whatever is sent, and an area nobody finds in the code any more, need their name', () => {
    const whole = findAreas(siteCode(site(['PUT /account/details'], { body: 'save(req.body);' }))), named = Object.fromEntries(Object.entries(whole.areas).map(([n, a]) => [n, { risk: a.risk, pages: a.pages }])); expect(chosen('all', asFound(named, whole))).toMatchObject({ open: [] }); expect(chosen('1', asFound(named, whole))).toMatchObject({ held: [] });
    const d = site(['POST /my/details'], { body: 'save(req.body.name, req.body.email);' }), f = findAreas(siteCode(d)); expect(Object.values(f.areas)[0]!.sensitive).toEqual(['how they are reached and sign in']); const plainly = findAreas(siteCode(site(['POST /my/details'], { body: 'save(req.body.name, req.body.colour);' }))); expect(Object.values(plainly.areas)[0]!.sensitive).toBeUndefined();
    expect(chosen('all', asFound({ gone: { risk: 'write', pages: ['POST /old'] } }, f))).toMatchObject({ open: [] }); expect(chosen('gone', asFound({ gone: { risk: 'write', pages: ['POST /old'] } }, f))).toEqual({ open: ['gone'], held: [] });
    // An empty "sensitive" is the owner's answer after a look.
    const pages = ['POST /my/details']; expect(chosen('all', asFound({ mine: { risk: 'write', pages, sensitive: [] } }, f))).toMatchObject({ open: ['mine'] }); expect(chosen('mine', asFound({ mine: { risk: 'write', pages } }, f))).toMatchObject({ open: [] });
  });
  it('a person at the terminal is asked once, in the words a customer reads; Enter opens nothing', async () => {
    const asked: string[] = [], d = project(GARAGE()), r = await install(d, { ask: async (q) => { asked.push(q); return ''; } }); expect(asked).toHaveLength(1); expect(r.text).toMatch(/\d {2}Make an appointment +changes something/); expect(r.text).toMatch(/not yet: it needs a look first/); expect(Object.values(plan(d).website.areas).some((a) => a.offered)).toBe(false);
    const n = [...r.text.matchAll(/^ +(\d+) {2}(\S.*?) {2,}/gm)].find((m) => m[2] === 'Make an appointment')![1]!, e = project(GARAGE()); await install(e, { ask: async () => n }); expect(Object.entries(plan(e).website.areas).filter(([, a]) => a.offered).map(([x]) => x)).toEqual(['make_appointment']);
    const again: string[] = []; await install(e, { ask: async (q) => { again.push(q); return ''; } }); expect(again).toEqual([]);
  });
});

describe('the key, made by the installer', () => {
  it('is there after one command, and gone after one command, with every file as it was', async () => {
    for (const env of [undefined, 'PORT=3000\n', 'PORT=3000', 'A=1\r\nB=2\r\n']) {
      const d = project({ ...GARAGE(), ...(env === undefined ? {} : { '.env': env }) }), was = tree(d), r = await install(d, { offer: 'all' }); expect(r.code, r.text).toBe(0);
      const key = /^HEREWIDE_GRANT_KEY=(\S{40,})$/m.exec(read(d, '.env'))![1]!; expect(r.text).not.toContain(key); expect(r.text).not.toMatch(/\d\. npx herewide actions key/);
      // What a stopped website leaves there.
      mkdirSync(join(d, '.herewide/data')); for (const f of ['permissions.db', 'permissions.db-wal', '.gitignore']) writeFileSync(join(d, '.herewide/data', f), '*');
      const s = said();
      expect(await actionsRemove({ dir: d }, s.out), s.text()).toBe(0); expect(s.text()).toContain('took HEREWIDE_GRANT_KEY out of .env'); expect(s.text()).not.toContain('is still in');
      expect(tree(d)).toEqual(was); expect(existsSync(join(d, '.herewide'))).toBe(false);
    }
  }, 30_000);
  it('what permissions are kept in stays where code of yours still keeps something there', async () => {
    const d = project({ ...GARAGE(), 'mine.mjs': "import { fileStore } from 'herewide/actions';\nexport const store = fileStore();\n" }); await fileStore({ folder: join(d, '.herewide/data') }).claim('k', 'v', 60); const s = said(); await actionsRemove({ dir: d }, s.out); expect(existsSync(join(d, '.herewide/data/permissions.db'))).toBe(true); expect(s.text()).toContain('kept .herewide/data');
  });
  it('that is yours stays: one you wrote, or one your own code reads', async () => {
    const d = project({ ...GARAGE(), '.env': 'HEREWIDE_GRANT_KEY=mine\n' }); await install(d); const s = said(); expect(await actionsRemove({ dir: d }, s.out)).toBe(0); expect(read(d, '.env')).toBe('HEREWIDE_GRANT_KEY=mine\n'); expect(s.text()).toContain('HEREWIDE_GRANT_KEY is still in .env');
    const e = project({ ...GARAGE(), 'mine.js': 'module.exports = process.env.HEREWIDE_GRANT_KEY;\n' }); await install(e); const t = said(); expect(await assistantsRemove({ dir: e }, t.out)).toBe(0); expect(read(e, '.env')).toMatch(/HEREWIDE_GRANT_KEY=\S{40,}/);
  });
  it('is not written where it could be committed: that is said as the first thing to do', async () => {
    const d = project(GARAGE()); spawnSync('git', ['init', '-q'], { cwd: d }); const r = await install(d); expect(r.code).toBe(0); expect(existsSync(join(d, '.env'))).toBe(false); expect(r.text).toContain('1. .env is not in .gitignore'); const s = said(); expect(actionsKey({ dir: d }, s.out)).toBe(1);
  });
});

describe('the check after one command', () => {
  it('leaves nothing to configure that nobody asked for, and still names it for those who want it', async () => {
    const d = project(GARAGE()); await install(d, { offer: 'all' }); const s = said(); const { actionsCheck } = await import('../../src/actions-cli');
    expect(await actionsCheck({ dir: d, fetcher: (() => Promise.reject(new Error('not running'))) as never }, s.out, { HEREWIDE_GRANT_KEY: 'x', SITE_HOSTS: 'localhost:3000' }), s.text()).toBe(0);
    expect(s.text()).not.toContain('Offered to nobody until you give it'); expect(s.text()).toMatch(/For assistants that come without a customer: nothing yet\. \d+ single actions? (?:was|were) found in case you want that/); expect(s.text()).toContain('Result: ready');
  });
});

describe('accounts that can be closed', () => {
  it('are asked about only where your code has them and the look-up does not check', async () => {
    const q = "Should a closed or blocked customer's assistant stop?";
    expect((await install(project(GARAGE()))).text).not.toContain(q);
    for (const [name, more] of Object.entries<Record<string, string>>({
      'a field of a person': { 'admin.js': "exports.block = (user) => { user.blocked = true; };\n" }, 'a Prisma schema': { 'prisma/schema.prisma': 'model User {\n  id Int @id\n  email String\n  disabledAt DateTime?\n}\n' }, 'a table': { 'db/schema.sql': 'create table customers (\n  id int primary key,\n  active boolean not null default true\n);\n' }, 'a query': { 'login.js': "exports.q = 'select id from users where email = $1 and is_active = true';\n" } })) { const r = await install(project(GARAGE(more))); expect(r.text, name).toContain(q); expect(r.text, name).toContain(Object.keys(more)[0]!); }
    const asks = GARAGE({ 'db.js': 'const users = [{ id: 7, blocked: false }];\nmodule.exports = { findUser: (id) => users.find((u) => u.id === id && !u.blocked), book: () => 1 };\n', 'admin.js': 'exports.block = (user) => { user.blocked = true; };\n' }); expect((await install(project(asks))).text).not.toContain(q);
    expect((await install(project(GARAGE({ 'open.js': "exports.hours = 'We are closed on Sunday';\nexports.shut = (day) => day.closed;\n" })))).text).not.toContain(q);
  });
});
