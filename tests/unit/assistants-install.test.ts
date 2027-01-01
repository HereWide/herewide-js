/**
 * `npx herewide install --products assistants` (packages/cli/src/assistant-access.ts, assistant-login.ts, assistants-cli.ts): what it writes into a website that
 * has a sign-in of its own, that it is all taken out again, and that nothing is open to anybody until the owner says so. The behaviour of an installed website,
 * with people and an assistant on it, is in actions-personal-agents.test.ts and actions-sign-in.test.ts.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionsCheck, actionsInit, actionsRemove } from '../../src/actions-cli';
import { plannedAreas, assistants, chatgpt, createActions, grantKey, siteAddress, type AssistantsPlan, type SignInOptions } from '../../src/actions/index';
import { frontEdit, importPath, stripCustomers, supabaseEdit } from '../../src/assistant-access';
import { actionsKey, assistantsInstall, assistantsLine, assistantsRemove } from '../../src/assistants-cli';
import { findLogin, siteCode } from '../../src/assistant-login';
import { run } from '../../src/main';
import { readManifest, sha256, writeManifest } from '../../src/manifest';

const ROOT = resolve(import.meta.dirname, '../..');
/** The command's own source, here and in the public repository. */
const SRC = ['packages/cli/src', 'src'].map((x) => join(ROOT, x)).find((x) => existsSync(join(x, 'actions/index.ts')))!;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const empty = () => { const d = mkdtempSync(join(tmpdir(), 'hw-assistants-')); dirs.push(d); return d; };
const project = (files: Record<string, string>, d = empty()) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
/** Every file, byte for byte. */
const tree = (d: string, at = ''): Record<string, string> => Object.fromEntries(readdirSync(join(d, at), { withFileTypes: true }).flatMap((e): [string, string][] => { const p = at ? `${at}/${e.name}` : e.name; return e.isDirectory() ? [[`${p}/`, ''], ...Object.entries(tree(d, p))] : [[p, readFileSync(join(d, p)).toString('base64')]]; }));
const said = () => { const l: string[] = []; return { out: (s: string) => { l.push(s); }, text: () => l.join('\n') }; };
const install = async (dir: string, dryRun = false) => { const s = said(); return { code: await assistantsInstall({ dir, dryRun }, s.out), text: s.text() }; };
const plan = (d: string) => JSON.parse(read(d, 'herewide.actions.json')) as AssistantsPlan & { generated: { file: string } };
const business = (name: string, crlf: boolean) => {
  const d = empty(); cpSync(join(ROOT, 'tests/fixtures/businesses', name), d, { recursive: true });
  const walk = (at: string) => { for (const e of readdirSync(at, { withFileTypes: true })) { const p = join(at, e.name); if (e.isDirectory()) walk(p); else { const t = readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); writeFileSync(p, crlf ? t.replace(/\n/g, '\r\n') : t); } } };
  walk(d); return d;
};
/** The lines of a file in which each of these stands, which have to be in this order. */
const inOrder = (text: string, ...parts: string[]) => { const at = parts.map((p) => text.indexOf(p)); expect(at.every((x) => x >= 0), JSON.stringify(parts.filter((_, i) => at[i]! < 0))).toBe(true); expect([...at].sort((a, b) => a - b)).toEqual(at); };

/** What TypeScript says about the files HereWide wrote, in a project as strict as they come. */
const mistakes = (d: string, files: string[], o: ts.CompilerOptions) => {
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2023, types: ['node'], typeRoots: [join(ROOT, 'node_modules/@types')], paths: { 'herewide/actions': [join(SRC, 'actions/index.ts')], express: [join(ROOT, 'node_modules/@types/express')] }, ...o };
  const mine = new Set(files.map((f) => ts.sys.resolvePath(join(d, f)).split('\\').join('/').toLowerCase()));
  // This repository's own source is read as its build reads it; the project's files by the project's rules.
  const host = ts.createCompilerHost(options);
  host.resolveModuleNameLiterals = (names, from, _r, o2, file) => names.map((n) => ts.resolveModuleName(n.text, from, resolve(from).startsWith(SRC) ? { ...o2, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler } : o2, host, undefined, undefined, ts.getModeForUsageLocation(file, n, o2)));
  return ts.getPreEmitDiagnostics(ts.createProgram(files.map((f) => join(d, f)), options, host)).filter((x) => x.file && mine.has(x.file.fileName.toLowerCase())).map((x) => `${x.file!.fileName.split('/').pop()}: ${ts.flattenDiagnosticMessageText(x.messageText, ' ')}`);
};
const NODE: ts.CompilerOptions = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };

const STUDIO = {
  'package.json': JSON.stringify({ name: 'north-studio', type: 'module', dependencies: { express: '^5.1.0', 'express-session': '^1.18.2' } }),
  'tsconfig.json': '{\n  // Node runs what this makes.\n  "compilerOptions": { "strict": true, "module": "nodenext" }\n}\n',
  'src/server.ts': `import express from 'express';
import session from 'express-session';

const app = express();
app.use(session({ name: 'studio.sid', secret: process.env.SESSION_SECRET!, resave: false, saveUninitialized: false }));
app.use(express.urlencoded({ extended: true }));
app.get('/login', (req, res) => { res.send(String(req.query.next)); });
app.post('/login', (req, res) => { req.session.memberId = 7; res.redirect(303, '/classes'); });
const member: express.RequestHandler = (req, res, next) => { if (req.session.memberId) next(); else res.redirect('/login'); };
app.get('/classes', member, (req, res) => { res.send('Your classes'); });
app.listen(3000);
`,
};
/** Next.js with Supabase Auth, set up as Supabase's guide for server-side sign-in describes it. */
const NEXT = {
  'package.json': JSON.stringify({ name: 'harbour-lettings', dependencies: { next: '16.0.3', react: '19.2.0', '@supabase/ssr': '^0.8.0', '@supabase/supabase-js': '^2.86.0' } }),
  'tsconfig.json': '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler", "jsx": "preserve" } }\n',
  'app/layout.tsx': 'export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n',
  'app/page.tsx': 'export default function Home() { return <h1>Harbour Lettings</h1>; }\n',
  'app/login/page.tsx': 'export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) { const { next } = await searchParams; return <form action={`/auth?next=${next ?? \'/\'}`} />; }\n',
  'app/viewings/page.tsx': "import { redirect } from 'next/navigation';\nimport { createClient } from '../../lib/supabase/server';\n\nexport default async function Viewings() {\n  const supabase = await createClient();\n  const { data } = await supabase.auth.getUser();\n  if (!data.user) redirect('/login');\n  return <h1>Your viewings</h1>;\n}\n",
  'lib/supabase/server.ts': `import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    cookies: {
      getAll() { return cookieStore.getAll(); },
      setAll(list) { try { list.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch { /* a page cannot set cookies */ } },
    },
  });
}
`,
};

describe.each([['LF', false], ['CRLF', true]] as const)('into a website with a sign-in of its own (%s line ends)', (_name, crlf) => {
  it.each([
    ['bikes', 'server.js', ['app.use(assistantsFirst(herewide));', 'app.use(session({', 'app.use(herewideActions);', 'app.use(express.urlencoded(']],
    ['club', 'app.js', ['app.use(assistantsFirst(herewide));', 'app.use(session({', 'app.use(passport.session());', 'app.use(herewideActions);', "app.get('/',"]],
  ] as const)('%s: assistants are checked before the session, the actions answer after it, and all of it comes out again', async (name, main, order) => {
    const d = business(name, crlf), was = tree(d);
    const dry = await install(d, true);
    expect([dry.code, tree(d)]).toEqual([0, was]);
    expect(dry.text).toContain('Would write (nothing is written in a dry run)');

    const done = await install(d);
    expect(done.code, done.text).toBe(0);
    expect(done.text).not.toContain('For you to add');
    const after = read(d, main);
    inOrder(after, ...order);
    expect(after.includes('\r\n')).toBe(crlf); expect(/[^\r]\n/.test(after)).toBe(!crlf);
    // Without its own lines it is the file it was.
    expect(after.split(/\r?\n/).filter((l) => !/\/\/ herewide:(?:actions|customers)$/.test(l)).join('\n')).toBe(Buffer.from(was[main]!, 'base64').toString('utf8').replace(/\r\n/g, '\n'));

    // Again: nothing to write, and nothing changed.
    const now = tree(d), again = await install(d);
    expect([again.code, tree(d)]).toEqual([0, now]);
    expect(again.text).toContain('Everything is up to date');

    const s = said();
    // With an action of theirs offered to somebody, the actions are not only there for the assistants: they stay until they are removed themselves.
    const mine = plan(d) as unknown as { operations: Record<string, { access: string | null }> }; Object.values(mine.operations)[0]!.access = 'verified-agent'; const file = read(d, 'herewide.actions.json'); writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(mine, null, 2)); const both = said();
    expect(await assistantsRemove({ dir: d, dryRun: true }, both.out)).toBe(0); expect(both.text()).toContain('Your HereWide Actions stay as they are. To take them out too: npx herewide actions remove'); writeFileSync(join(d, 'herewide.actions.json'), file);
    expect(await assistantsRemove({ dir: d }, s.out)).toBe(0);
    expect(read(d, main)).not.toContain('herewide:customers'); // the actions stay until they are removed too
    expect(s.text()).toContain('npm uninstall herewide');
    expect(tree(d), s.text()).toEqual(was);
  });
});

describe('what it offers', () => {
  it('nothing: every area it found waits for the owner, and what looks sensitive is said', async () => {
    const d = business('bikes', false); await install(d);
    const areas = plan(d).website!.areas!;
    expect(Object.keys(areas).length).toBeGreaterThan(4);
    expect(Object.values(areas).every((a) => a.offered === false)).toBe(true);
    expect(Object.values(areas).flatMap((a) => a.pages)).not.toContain('/admin/customers'); // for staff
    expect(areas.account_security!.sensitive).toBeTruthy();
    // What a form is sent with is written down, for assistants that have no browser here; a one-time token or a password never is.
    const forms = Object.values(areas).filter((a) => a.risk !== 'read' && Array.isArray(a.fields)); expect(forms.length).toBeGreaterThan(0); expect(forms.flatMap((a) => a.fields as string[]).join()).not.toMatch(/csrf|passw/i);
    const offered = plannedAreas({ website: { areas: { a: { offered: true, title: 'A', description: 'A.', risk: 'write', pages: ['POST /a'], fields: ['day'], json: true }, b: { offered: true, title: 'B', description: 'B.', risk: 'read', pages: ['/b'], tool: false }, c: { offered: true, title: 'C', description: 'C.', risk: 'write', pages: ['POST /c'], fields: { day: 'The day', n: 7 } as never } } } }); expect(offered.problems).toEqual([]);
    expect(Object.fromEntries(Object.entries(offered.areas).map(([k, v]) => [k, v.tool]))).toEqual({ a: { fields: { day: '' }, json: true }, b: false, c: { fields: { day: 'The day' } } });
    // Written as in code, inside "tool" (a coding assistant that wrote a plan from the types did, 25 December 2026): read as well; what stands beside it comes first.
    const inside = plannedAreas({ website: { areas: { d: { offered: true, title: 'D', description: 'D.', risk: 'write', pages: ['POST /d'], tool: { fields: { title: 'What is for sale', price: 'In pounds' }, json: true } }, e: { offered: true, title: 'E', description: 'E.', risk: 'write', pages: ['POST /e'], fields: ['day'], tool: { fields: { other: 'x' } } }, f: { offered: true, title: 'F', description: 'F.', risk: 'write', pages: ['POST /f'], tool: true } } } }); expect(inside.problems).toEqual([]);
    expect(Object.fromEntries(Object.entries(inside.areas).map(([k, v]) => [k, v.tool]))).toEqual({ d: { fields: { title: 'What is for sale', price: 'In pounds' }, json: true }, e: { fields: { day: '' } }, f: {} });
    const s = said(); await actionsCheck({ dir: d, fetcher: (() => Promise.reject(new Error('not running'))) as never }, s.out, {});
    expect(s.text()).toMatch(/for a customer's own assistant: nothing offered, \d+ found and offered to nobody/);
  });

  it('B10 empty "fields" beside "tool" do not hide those inside it', () => {
    const area = (a: object) => plannedAreas({ website: { areas: { a: { offered: true, title: 'A', description: 'A.', risk: 'write', pages: ['POST /a'], ...a } } } } as AssistantsPlan).areas.a!.tool;
    for (const fields of [{}, [], { day: 7 }, null, undefined]) expect(area({ fields, tool: { fields: { price: 'In pounds' } } }), JSON.stringify(fields)).toEqual({ fields: { price: 'In pounds' } });
    expect(area({ fields: { day: 'The day' }, tool: { fields: { price: 'In pounds' } } })).toEqual({ fields: { day: 'The day' } });
  });
  it('B4 giving your customers to the actions is no change by hand: init run after it has nothing to write, and a block in which you add a name to its import is left', async () => {
    const d = project(STUDIO); expect((await install(d)).code).toBe(0);
    const file = plan(d).generated.file, was = read(d, file), again = async () => { const s = said(); expect(await actionsInit({ dir: d }, s.out)).toBe(0); return s.text(); };
    expect(was).toMatch(/access\.http \}\); \/\/ herewide:customers/);
    expect(await again()).toMatch(/Everything is up to date/); expect(read(d, file)).toBe(was);
    const more = was.replace('import { access }', 'import { access, connected }'); expect(more).not.toBe(was); writeFileSync(join(d, file), more);
    expect(await again()).toMatch(/the block imports was changed by hand, so it was left as it is\.[\s\S]*Nothing was written\./); expect(read(d, file)).toBe(more);
    // Their import below the block, after one of yours: not brought in a second time.
    const line = /^import \{ access \}.*$/m.exec(was)![0], below = was.replace(`${line}\n`, '').replace(/(\/\/ herewide:generated:end imports[^\n]*\n)/, (m) => `${m}import './mine.js';\n${line}\n`); writeFileSync(join(d, file), below);
    expect(await again()).toMatch(/Everything is up to date/); expect(read(d, file)).toBe(below);
  });
  it('C5 with an older herewide package in the website nothing is written, and it is said what to run first', async () => {
    const d = project({ ...STUDIO, 'node_modules/herewide/package.json': '{"name":"herewide","version":"0.2.3"}' });
    for (const actionsThere of [false, true]) {
      if (actionsThere) { rmSync(join(d, 'node_modules'), { recursive: true }); const s = said(); expect(await actionsInit({ dir: d }, s.out), s.text()).toBe(0); project({ 'node_modules/herewide/package.json': '{"name":"herewide","version":"0.2.3"}' }, d); }
      const was = tree(d);
      for (const dryRun of [true, false]) { const r = await install(d, dryRun); expect(r.code).toBe(1); expect(r.text).toMatch(/^This is the installer of herewide \S+; this website has herewide 0\.2\.3\. Run npm install herewide@\S+ first\. Nothing was written\.$/); expect(tree(d)).toEqual(was); }
    }
  });
  it('C8 after an upgrade, remove deletes the actions file that nobody changed, and keeps one that somebody did', async () => {
    for (const mine of ['', 'export const ours = 1;\n']) {
      const d = project(STUDIO), was = tree(d), s = said(); expect(await actionsInit({ dir: d }, s.out)).toBe(0); expect((await install(d)).code).toBe(0);
      // As a version without the fingerprint left it, with both records of it.
      const file = plan(d).generated.file, at = join(d, file), now = readFileSync(at), old = now.toString('utf8').replace(/ \(as written: \w+\)/g, ''), m = readManifest(d)!;
      for (const c of m.changes.filter((x) => x.path === file)) { const left = c.product === 'actions' ? stripCustomers(old) : old; c.after = sha256(left); c.afterLf = sha256(left); if (c.before) c.before = Buffer.from(stripCustomers(old)).toString('base64'); }
      writeManifest(d, m); writeFileSync(at, old + mine);
      const up = said(); expect(await actionsInit({ dir: d }, up.out)).toBe(0); expect(up.text()).toMatch(/updated: the generated blocks imports, offer, serve/);
      const r = said(); expect(await actionsRemove({ dir: d }, r.out)).toBe(0);
      if (mine) expect(read(d, `.herewide/removed/${file.split('/').join('__')}.txt`)).toContain('ours = 1');
      else { expect(r.text()).toContain(`deleted ${file}`); expect(tree(d), r.text()).toEqual(was); }
    }
  });
  it('keeps what the owner wrote in the plan when it is run again', async () => {
    const d = business('bikes', false); await install(d);
    const p = plan(d); p.website!.areas!.account_hires = { ...p.website!.areas!.account_hires!, offered: true, title: 'See my hires' };
    writeFileSync(join(d, 'herewide.actions.json'), `${JSON.stringify(p, null, 2)}\n`);
    await install(d);
    expect(plan(d).website!.areas!.account_hires).toMatchObject({ offered: true, title: 'See my hires' });
    expect(Object.values(plan(d).website!.areas!).filter((a) => a.offered).length).toBe(1);
  });

  it('never comes out by half: a line added by hand that needs the file stops the removal, and is named', async () => {
    const d = project(NEXT), was = tree(d); expect((await install(d)).code).toBe(0);
    mkdirSync(join(d, 'app/own'), { recursive: true });
    writeFileSync(join(d, 'app/own/route.ts'), "// from herewide-customers, by hand\nimport { access as customers } from '../../herewide-customers';\nimport { actions } from '../../herewide-actions';\n\nexport const { GET, POST } = actions.http('/own', { ...customers.http });\nexport const accessible = true;\n");
    const before = tree(d), s = said();
    for (const remove of [assistantsRemove, actionsRemove]) expect([await remove({ dir: d }, s.out), tree(d)], s.text()).toEqual([1, before]);
    expect(s.text()).toContain('nothing was changed. You connected it by hand in one file'); expect(s.text()).toContain('In app/own/route.ts:');
    expect(s.text()).toContain("import { access as customers } from '../../herewide-customers';"); expect(s.text()).toContain("actions.http('/own', { ...customers.http });");
    expect(s.text()).not.toContain('accessible'); expect(s.text()).not.toContain('Every permission');
    rmSync(join(d, 'app/own'), { recursive: true });
    const t = said(); expect(await assistantsRemove({ dir: d }, t.out)).toBe(0); expect(await actionsRemove({ dir: d }, t.out)).toBe(0); expect(tree(d), t.text()).toEqual(was);
  });

  it('says so, and writes nothing, where assistants cannot be connected safely', async () => {
    for (const files of [
      { 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@clerk/nextjs': '^6' } }), 'app/page.tsx': 'export default () => null;' },
      { 'package.json': JSON.stringify({ dependencies: { next: '14.2.0', '@supabase/ssr': '^0.8.0' } }), 'app/page.tsx': 'export default () => null;' },
      { 'package.json': JSON.stringify({ dependencies: { react: '^19', firebase: '^12' } }), 'src/App.tsx': 'export default () => null;' },
      { 'index.html': '<h1>Hello</h1>' },
    ] as Array<Record<string, string>>) {
      const d = project(files), was = tree(d), r = await install(d);
      expect([r.code, tree(d)]).toEqual([1, was]);
      expect(r.text).toContain('Nothing was written.');
      expect(assistantsLine(d)).toBeNull();
    }
  });

  it('asks the developer where the code does not say who is signed in, and connects nobody until then', { timeout: 60_000 }, async () => {
    const d = project({ ...STUDIO, 'src/server.ts': STUDIO['src/server.ts'].replace('req.session.memberId = 7;', "req.session.memberId = 7; req.session.customer = { id: 7, role: 'member' };") });
    expect(findLogin(siteCode(d))).toMatchObject({ kind: 'express-session', state: 'decide' });
    const r = await install(d);
    expect(r.text).toMatch(/(?:One question|\d questions) for you:\n {2}• express-session: your session keeps .*say which of them says who is signed in/);
    const code = read(d, 'src/herewide-customers.ts');
    expect(code).toMatch(/YOUR DECISION: who is signed in on this request[^\n]*\nconst whoIsSignedIn = [^\n]*=> null;/);
    expect(code).toMatch(/YOUR DECISION: your customer with this id[\s\S]*?\nconst customerById = async \(id: string \| number\): Promise<Customer \| null> => null;/);
    expect(mistakes(d, ['src/herewide-actions.ts', 'src/herewide-customers.ts'], NODE)).toEqual([]); // unfinished, but it runs
  });
});

describe('Next.js with Supabase Auth', () => {
  it.each([
    ['database types', "import { createServerClient } from '@supabase/ssr';\nimport { cookies } from 'next/headers';\nexport async function db() {\n  const jar = await cookies();\n  return createServerClient<Database>(url, key, { cookies: { getAll: () => jar.getAll() } });\n}\n", 'return customerClient(createServerClient, herewide.website, await herewideHeaders())<Database>(url, key, { cookies: { getAll: () => jar.getAll() } });'],
    ['nested types, Windows line ends', "import { createServerClient } from '@supabase/ssr';\r\nimport { cookies } from 'next/headers';\r\nexport async function db() {\r\n  const jar = await cookies();\r\n  const c = createServerClient<Pick<Database, 'public'>>(\r\n    url,\r\n    key,\r\n    {\r\n      cookies: {\r\n        getAll() { return jar.getAll(); },\r\n      },\r\n    },\r\n  );\r\n  return c;\r\n}\r\n", "const c = customerClient(createServerClient, herewide.website, await herewideHeaders())<Pick<Database, 'public'>>("],
  ] as const)('one line of your code changes, and comes out again (%s)', (_name, source, line) => {
    const out = supabaseEdit(source, { customers: './customers', actions: './actions' })!;
    expect(out).toContain(line); expect(out.split('\n').filter((l, i, all) => all.indexOf(l) === i && !source.split('\n').includes(l) && !l.startsWith('import '))).toHaveLength(1);
    expect(stripCustomers(out)).toBe(source);
  });
  it('run a second time it changes nothing: its own lines in front of the site are not taken for your sign-in', async () => {
    const PROXY = "import type { NextRequest } from 'next/server';\nimport { updateSession } from './lib/session';\n\nexport async function proxy(request: NextRequest) {\n  return updateSession(request);\n}\n";
    const SESSION = "import { createServerClient } from '@supabase/ssr';\nimport { NextResponse, type NextRequest } from 'next/server';\nexport async function updateSession(request: NextRequest) {\n  const response = NextResponse.next({ request });\n  const supabase = createServerClient('u', 'k', { cookies: { getAll: () => request.cookies.getAll(), setAll: () => undefined } });\n  await supabase.auth.getUser();\n  return response;\n}\n";
    for (const more of [{}, { 'proxy.ts': PROXY, 'lib/session.ts': SESSION }] as Array<Record<string, string>>) {
      const d = project({ ...NEXT, ...more }); expect((await install(d)).code).toBe(0); const now = tree(d);
      expect(Object.keys(plan(d).website!.areas!)).toEqual(['look_around', 'viewings']); expect(plan(d).website!.areas!.look_around!.pages).toContain('/'); // the home page is everybody's
      const again = await install(d); expect(again.code, again.text).toBe(0);
      expect(tree(d), again.text).toEqual(now); expect(again.text).toContain('Everything is up to date');
      expect(again.text).not.toContain('No file was found that makes a Supabase client'); expect(again.text).toContain('None of it is open to assistants');
      const p = plan(d); p.website!.areas!.viewings!.offered = true; writeFileSync(join(d, 'herewide.actions.json'), `${JSON.stringify(p, null, 2)}\n`);
      const last = await install(d); expect(last.text).toContain('You offer 1 of them to assistants, each only for a customer who allows it'); expect(last.text).toMatch(/viewings .*\/viewings {3}offered/);
    }
  });
  it.each([
    ['two clients in one file', "await cookies(); createServerClient(a, b, { cookies: { getAll } });\ncreateServerClient(a, b, { cookies: { getAll } });\n"],
    ['the older get, set and remove', "await cookies(); createServerClient(a, b, { cookies: { get, set, remove } });\n"],
    ['a client that has not waited for the cookies', "createServerClient(a, b, { cookies: { getAll } });\n"],
  ])('leaves %s to you', (_name, source) => { expect(supabaseEdit(source, { customers: './c', actions: './a' })).toBeNull(); });

  it('gives the one client your pages use the assistant\'s customer too, stops an assistant in front, and comes out again', async () => {
    const d = project(NEXT), was = tree(d), r = await install(d);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain('For you to add, because HereWide found no single safe place (2)');
    expect(read(d, 'lib/supabase/server.ts')).toContain('return customerClient(createServerClient, herewide.website, await herewideHeaders())(process.env.NEXT_PUBLIC_SUPABASE_URL!');
    expect(read(d, 'proxy.ts')).toContain('export const proxy = actions.website.front(NextResponse);');
    expect(read(d, 'app/.well-known/[...path]/route.ts')).toContain('export { GET }');
    expect(plan(d).website).toMatchObject({ signIn: '/login?next={return}', areas: { viewings: { offered: false, pages: ['/viewings'] } } });
    // Supabase itself takes ChatGPT and Claude as providers: no second way beside it.
    expect(read(d, 'lib/herewide-customers.ts'.replace('lib/', dirname(plan(d).generated.file) === '.' ? '' : `${dirname(plan(d).generated.file)}/`))).not.toContain('signInWith');
    expect(r.text).toContain('Supabase Auth itself takes ChatGPT and Claude');
    const s = said(); await assistantsRemove({ dir: d }, s.out); await actionsRemove({ dir: d }, s.out);
    expect(tree(d), s.text()).toEqual(was);
  });
});

describe('a site that has a check of its own in front', () => {
  const FROM = './herewide-actions';
  /** As your file is, the line that serves it afterwards, and what stands behind it. */
  const FRONTS: ReadonlyArray<readonly [string, string, string, string]> = [
    ['Supabase\'s starter', "import { updateSession } from \"@/lib/supabase/proxy\";\nimport { type NextRequest } from \"next/server\";\n\nexport async function proxy(request: NextRequest) {\n  return await updateSession(request);\n}\n\nexport const config = { matcher: ['/x'] };\n", 'export const proxy = herewide.website.front(HereWideNext, herewideYours);', 'async function herewideYours(request: NextRequest) {'],
    ['Auth.js, handed on in one line', 'export { auth as proxy } from "@/auth"\n', 'export const proxy = herewide.website.front(HereWideNext, herewideYours);', 'import { auth as herewideYours } from "@/auth";'],
    ['Auth.js, as the default', "import NextAuth from 'next-auth';\nimport { authConfig } from './auth.config';\n\nexport default NextAuth(authConfig).auth;\n", 'export default herewide.website.front(HereWideNext, herewideYours);', 'const herewideYours = NextAuth(authConfig).auth;'],
    ['a function around yours', "import { auth } from './auth';\n\nexport default auth((req) => {\n  if (!req.auth) return Response.redirect(new URL('/login', req.url));\n});\n", 'export default herewide.website.front(HereWideNext, herewideYours);', 'const herewideYours = auth((req) => {'],
    ['a default function with a name', "export default async function proxy(req) {\n  return check(req);\n}\n", 'export default herewide.website.front(HereWideNext, herewideYours);', 'async function herewideYours(req) {'],
    ['a constant with a type', "export const proxy: NextProxy = async (req) => {\n  return check(req);\n};\n", 'export const proxy = herewide.website.front(HereWideNext, herewideYours);', 'const herewideYours: NextProxy = async (req) => {'],
    ['a name exported below', "function gate(req) { return check(req); }\nexport { gate as proxy };\n", 'export const proxy = herewide.website.front(HereWideNext, herewideYours);', 'const herewideYours = gate;'],
    ['Windows line ends, no last line end', "export function proxy(req) {\r\n  return check(req);\r\n}", 'export const proxy = herewide.website.front(HereWideNext, herewideYours);', 'function herewideYours(req) {'],
  ];
  it.each(FRONTS)('keeps it, whole, behind HereWide\'s, and gives it back byte for byte: %s', (_name, source, serves, behind) => {
    const now = frontEdit(source, FROM)!; expect(now).toContain(serves); expect(now).toContain(behind);
    // Every line of yours is there still, but the one that exported it, which is kept as a remark.
    for (const l of source.split(/\r?\n/)) expect(now).toContain(l.trimEnd());
    expect(now.match(/^export (?:default|const proxy|async function proxy|function proxy|\{)/gm)).toHaveLength(1);
    expect(now.includes('\r\n')).toBe(source.includes('\r\n')); expect(stripCustomers(now)).toBe(source); expect(frontEdit(now, FROM)).toBe(now);
  });
  it.each([
    ['two of them', "export function proxy(r) { return a(r); }\nexport default function other(r) { return b(r); }\n"],
    ['one that calls itself by its name', "export async function proxy(req) {\n  return req.x ? null : proxy(next(req));\n}\n"],
    ['none', "export const config = { matcher: [] };\n"],
  ])('leaves %s to you, and prints the line', (_name, source) => { expect(frontEdit(source, FROM)).toBeNull(); });

  it('is not put around itself, nor around a line you wrote; a remark about it is no line', () => {
    const yours = "import { NextResponse } from 'next/server';\nimport { actions } from './herewide-actions';\nexport const proxy = actions.website.front(NextResponse, mine);\n";
    expect(frontEdit(yours, FROM)).toBe(yours);
    expect(frontEdit("// herewide.website.front( comes here one day\nexport function proxy(req) { return check(req); }\n", FROM)).toContain('front(HereWideNext, herewideYours)');
  });

  it('is what the build of a strict project accepts', { timeout: 90_000 }, async () => {
    const own = "import { NextResponse, type NextRequest } from 'next/server';\n\nexport default async function proxy(req: NextRequest) {\n  if (!req.cookies.get('sid')) return NextResponse.redirect(new URL('/login', req.url));\n  return NextResponse.next();\n}\n";
    const d = project({ ...NEXT, 'proxy.ts': own }), was = tree(d), r = await install(d); expect(r.code, r.text).toBe(0);
    expect(read(d, 'proxy.ts')).toContain('export default herewide.website.front(HereWideNext, herewideYours);');
    // Next.js's own types where it is installed; where it is not (the public repository), the few this file uses.
    let next = join(ROOT, 'node_modules/next/server.d.ts');
    if (!existsSync(next)) { next = join(d, 'next-server.d.ts'); writeFileSync(next, "export declare class NextRequest extends Request { get cookies(): { get(name: string): { name: string; value: string } | undefined } }\nexport declare class NextResponse extends Response { static next(init?: { request?: { headers?: Headers } }): NextResponse; static redirect(url: string | URL, init?: number): NextResponse }\n"); }
    const o = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true, jsx: ts.JsxEmit.Preserve, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], paths: { 'herewide/actions': [join(SRC, 'actions/index.ts')], 'next/server': [next] } };
    expect(mistakes(d, ['proxy.ts'], o)).toEqual([]);
    rmSync(join(d, 'next-server.d.ts'), { force: true });
    const s = said(); await assistantsRemove({ dir: d }, s.out); await actionsRemove({ dir: d }, s.out); expect(tree(d), s.text()).toEqual(was);
  });
});

describe('Auth.js\'s own sign-in page', () => {
  const site = (more: Record<string, string> = {}) => project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.3', 'next-auth': '5.0.0-beta.30' } }), 'app/page.tsx': 'export default () => null;\n', 'auth.ts': "import NextAuth from 'next-auth';\nexport const { handlers, auth } = NextAuth({ providers: [] });\n", 'app/api/auth/[...nextauth]/route.ts': "import { handlers } from '../../../../auth';\nexport const { GET, POST } = handlers;\n", ...more });
  it('is found, with where it goes back to; one that the project names comes first, and one that is a page of the site before both', () => {
    const signIn = (d: string) => findLogin(siteCode(d)).signIn;
    expect(signIn(site())).toMatchObject({ path: '/api/auth/signin', back: 'callbackUrl' });
    expect(signIn(site({ 'auth.ts': "import NextAuth from 'next-auth';\nexport const { handlers, auth } = NextAuth({ providers: [], pages: { error: '/oops', signIn: '/members/enter' } });\n" }))).toMatchObject({ path: '/members/enter', back: null });
    expect(signIn(site({ 'app/login/page.tsx': 'export default () => null;\n' }))).toMatchObject({ path: '/login', back: null });
    expect(signIn(project({ 'package.json': JSON.stringify({ dependencies: { next: '16.0.3', 'next-auth': '5.0.0-beta.30' } }), 'app/page.tsx': 'export default () => null;\n' }))).toBeNull();
  });
});

describe('a sign-in page that cannot send people back', () => {
  it('switches assistants on all the same: an open decision never stops the website, or its build', () => {
    const said: string[] = [];
    const access = assistants({ plan: { website: { signIn: '/auth/login', areas: { orders: { offered: true, title: 'See your orders', description: 'Your orders.', risk: 'read', pages: ['/orders'] } } } } as AssistantsPlan, site: 'https://shop.example', log: (m) => said.push(m),
      settings: { HEREWIDE_GRANT_KEY: grantKey().privateKey }, customers: () => ({ user: () => null, byId: () => null }) });
    expect(said).toEqual([]); expect(access.on).toBe(true);
    expect(() => createActions({ standalone: true, ...access.options } as never).http('/api/actions', access.http as never)).not.toThrow();
  });
});

describe('the code it writes', () => {
  it('is right for TypeScript in a strict project that Node runs itself', async () => {
    const d = project(STUDIO); expect((await install(d)).code).toBe(0);
    expect(read(d, 'src/herewide-actions.ts')).toContain("from './herewide-customers.js'; // herewide:customers");
    expect(read(d, 'src/server.ts')).toContain("from './herewide-customers.js'; // herewide:customers");
    expect(read(d, 'src/server.ts')).toContain("from './herewide-actions.js'; // herewide:actions");
    expect(mistakes(d, ['src/herewide-actions.ts', 'src/herewide-customers.ts'], NODE)).toEqual([]);
  }, 60_000);

  it('imports with the ending the project uses', () => {
    const d = project({ 'tsconfig.json': '{ "compilerOptions": { "module": "nodenext" } }', 'plain/a.ts': "import { b } from './b';\n", 'js/a.ts': "import { b } from './b.js';\n", 'ts/a.ts': "import { b } from './b.ts';\n", 'none/a.ts': "import x from 'x';\n", 'new/readme.md': '' });
    const from = (f: string) => importPath(d, f, `${dirname(f)}/made.ts`);
    expect(['plain/a.ts', 'js/a.ts', 'ts/a.ts', 'none/a.ts', 'plain/new.ts', 'js/new.ts', 'new/new.ts'].map(from)).toEqual(['./made', './made.js', './made.ts', './made.js', './made', './made.js', './made.js']);
    writeFileSync(join(d, 'tsconfig.json'), '{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler" } }');
    expect(['none/a.ts', 'new/new.ts'].map(from)).toEqual(['./made', './made']);
  });

  it('is right in a strict Next.js project whatever sign-in it has, before a word of it is decided', { timeout: 90_000 }, async () => {
    const page = "import { redirect } from 'next/navigation';\nimport { auth } from '../../auth';\nexport default async function Orders() { const s = await auth(); if (!s) redirect('/login'); return <h1>Your orders</h1>; }\n";
    const own = "import { jwtVerify, SignJWT } from 'jose';\nimport { cookies } from 'next/headers';\nexport async function auth() { const t = (await cookies()).get('shop_token')?.value; return t ? (await jwtVerify(t, new Uint8Array(32))).payload : null; }\nexport async function signIn(id: string) { (await cookies()).set('shop_token', await new SignJWT({ sub: id }).sign(new Uint8Array(32)), { httpOnly: true }); }\n";
    for (const [name, more, cookies] of [
      ['Auth.js', { 'package.json': JSON.stringify({ dependencies: { next: '16.0.3', react: '19.2.0', 'next-auth': '5.0.0-beta.30' } }), 'auth.ts': "import NextAuth from 'next-auth';\nexport const { handlers, auth, signIn, signOut } = NextAuth({ providers: [] });\n" }, 'authjs.session-token'],
      ['a cookie of its own', { 'package.json': JSON.stringify({ dependencies: { next: '16.0.3', react: '19.2.0', jose: '^6' } }), 'auth.ts': own }, 'shop_token'],
    ] as Array<[string, Record<string, string>, string]>) {
      const base: Record<string, string> = { ...NEXT, ...more, 'app/orders/page.tsx': page }; delete base['lib/supabase/server.ts']; delete base['app/viewings/page.tsx'];
      const d = project(base), r = await install(d); expect(r.code, name + r.text).toBe(0);
      const file = plan(d).generated.file.replace('herewide-actions', 'herewide-customers'), code = read(d, file);
      expect(code, name).toMatch(/const loginCookies: string\[\] = \[/); expect(code, name).toContain(cookies); expect(code, name).toContain('customerById');
      expect(mistakes(d, [file, plan(d).generated.file], { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true, jsx: ts.JsxEmit.Preserve }), name).toEqual([]);
      // Said once, where it matters: what stops at a restart, and that nobody is let in before the account is looked up.
      expect(r.text, name).toContain('What your customers allow is kept in a small private file on your server, .herewide/data.'); expect(read(d, 'herewide-customers.ts'), name).toContain('    store: fileStore(),');
    }
  });
});

describe('signing in with ChatGPT or Claude', () => {
  const check = async (d: string, env: Record<string, string>) => { const s = said(); const code = await actionsCheck({ dir: d, fetcher: (() => Promise.reject(new Error('not running'))) as never }, s.out, env); return { code, text: s.text() }; };
  it('is off until a client ID is set, waits for nobody else, and then says what to register and what is still to be decided', async () => {
    const d = business('bikes', false); await install(d);
    const p = plan(d); p.website!.areas!.account_hires!.offered = true; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    const off = await check(d, { HEREWIDE_GRANT_KEY: 'x' });
    expect(off.text).toContain('Sign in with ChatGPT: off (CHATGPT_CLIENT_ID is not set). OpenAI approves each business first. Nothing else waits for it.');
    expect(off.text).toContain('Sign in with Claude: off (CLAUDE_CLIENT_ID is not set). Nothing else waits for it.');
    expect(off.text).not.toContain('SIGN-IN DECISION');
    const on = await check(d, { HEREWIDE_GRANT_KEY: 'x', CHATGPT_CLIENT_ID: 'app_x', SITE_HOSTS: 'lochbikes.example,www.lochbikes.example' });
    expect(on.text).toContain('Sign in with ChatGPT: on. Register there: https://lochbikes.example/api/actions/sign-in/chatgpt/callback');
    expect(on.text).toMatch(/signing in with ChatGPT needs your customer with this address/);
    expect(on.text).toContain('Sign in with Claude: off');
  });

  it('that is not set up well is off by itself: assistants go on working', () => {
    const notes: string[] = [];
    const on = (signInWith: unknown, settings: Record<string, string | undefined> = { HEREWIDE_GRANT_KEY: grantKey().privateKey }) => assistants({
      plan: { website: { signIn: '/login?next={return}', areas: { hires: { offered: true, title: 'See hires', description: 'Your hires.', risk: 'read', pages: ['/account/hires'] } } } },
      site: 'https://shop.example', settings, customers: () => ({ user: () => null, byId: () => null }), signInWith: signInWith as SignInOptions, log: (l: string) => { notes.push(l); },
    } as never);
    const providers = [chatgpt({ clientId: 'app_x', clientSecret: 's' })];
    const bad = on({ providers, accounts: {} });
    expect(bad.on).toBe(true); expect(bad.http.signInWith).toBeUndefined();
    expect(bad.problems.join()).toMatch(/^signing in with another account is off: /); expect(notes.join()).toMatch(/Signing in with another account is off/);
    const accounts = { byEmail: () => null, email: () => null, start: () => undefined, mark: () => null, end: () => undefined };
    expect(on({ providers, accounts }).http.signInWith).toBeTruthy();
    const none = on({ providers, accounts }, { HEREWIDE_GRANT_KEY: undefined });
    expect([none.on, none.http.signInWith]).toEqual([false, undefined]); // without a key there is nothing to sign in through
  });
});

describe('AI agents with an account of their own', () => {
  const check = async (d: string, env: Record<string, string> = {}) => { const s = said(); const code = await actionsCheck({ dir: d, fetcher: (() => Promise.reject(new Error('not running'))) as never }, s.out, { HEREWIDE_GRANT_KEY: 'x', ...env }); return { code, text: s.text() }; };
  const say = (d: string, agents: NonNullable<AssistantsPlan['agents']>) => { const p = plan(d); p.website!.areas!.account_hires!.offered = true; p.agents = agents; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p)); };

  it('are off after the install, and the check says what is missing once you turn them on', async () => {
    const d = business('bikes', false); await install(d);
    expect(plan(d).agents).toEqual({ offered: false, may: [], accept: [] });
    expect((await check(d)).text).toContain('AI agents with an account of their own: off. "agents" in herewide.actions.json turns it on.');
    say(d, { offered: true, may: [] }); expect((await check(d)).text).toContain('"agents": may names what an agent\'s own account may use');
    say(d, { offered: true, may: ['account_hires', 'nothing_here'], accept: ['agents.example.com'] });
    const on = (await check(d, { SITE_HOSTS: 'lochbikes.example' })).text;
    expect(on).toContain('agentAccount makes no account yet, so every agent that asks for one is refused.'); expect(on).toContain('isAgent does not say yet which of your accounts are agents\', so none is let in');
    expect(on).toContain('"agents": nothing_here is not among what you offer');
    expect(on).toContain('AI agents with an account of their own: on, for account_hires, nothing_here. At once: agents.example.com. Everybody else: you are asked in HereWide, or they are refused without it.');
    expect(on).toContain('Agents with AgentID: off (AGENTID_CLIENT_ID is not set). Agents with a key of their own do not need it.');
    // Written by the owner: neither asked for again nor changed by another install.
    const f = readdirSync(d, { recursive: true }).map(String).find((x) => /herewide-customers\.\w+$/.test(x))!;
    writeFileSync(join(d, f), read(d, f).replace(/^const agentAccount = .*$/m, "const agentAccount = async (agent) => ({ id: `agent-${agent.host}` });").replace(/^const isAgent = .*$/m, "const isAgent = (account) => String(account.id).startsWith('agent-');"));
    expect((await check(d, { AGENTID_CLIENT_ID: 'c', SITE_HOSTS: 'lochbikes.example' })).text).toMatch(/register https:\/\/lochbikes\.example\/api\/actions\/sign-in\/agentid\/callback there/);
    expect((await check(d)).text).not.toMatch(/makes no account yet|isAgent/);
    const now = tree(d); await install(d); expect(tree(d)).toEqual(now);
  });

  it('come out of the plan again with everything else, also after you turned them on', async () => {
    const d = business('bikes', false), was = tree(d); await install(d); say(d, { offered: true, may: ['account_hires'], accept: ['agents.example.com'] });
    const s = said(); expect(await assistantsRemove({ dir: d }, s.out)).toBe(0); expect(await actionsRemove({ dir: d }, s.out)).toBe(0); expect(tree(d), s.text()).toEqual(was);
  });

  it('a mistake about them opens nothing and stops nothing else', () => {
    const on = (agents: unknown, agentAccount?: unknown, isAgent: unknown = () => true, most?: object) => { const notes: string[] = []; const a = assistants({
      plan: { agents, website: { signIn: '/login?next={return}', areas: { hires: { offered: true, title: 'See hires', description: 'Your hires.', risk: 'read', pages: ['/account/hires'] } } } } as never,
      site: 'https://shop.example', settings: { HEREWIDE_GRANT_KEY: grantKey().privateKey }, customers: () => ({ user: () => null, byId: () => null }), log: (l) => { notes.push(l); }, ...(most ? { most } : {}), ...(agentAccount ? { agentAccount: agentAccount as never } : {}), ...(isAgent ? { isAgent: isAgent as never } : {}) });
      const agentAccounts = (a.http.authorizationServer as { agentAccounts?: { may: string[]; open: (x: object) => Promise<unknown> } }).agentAccounts; return { on: a.on, agents: a.agents, agentAccounts, notes: notes.join() }; };
    const make = () => ({ id: 7 });
    for (const x of [undefined, {}, { offered: false, may: ['hires'] }]) expect(on(x, make)).toEqual({ on: true, agents: false, agentAccounts: undefined, notes: '' });
    for (const [x, why] of [['yes', '"offered" is true or false'], [{ offered: 'true', may: ['hires'] }, '"offered" is true or false'], [{ offered: true }, 'may names'], [{ offered: true, may: ['hires'], accept: 'a.example' }, '"accept" is a list'], [{ offered: true, may: ['hires'], accept: ['https://a.example/'] }, 'is not a host name'], [{ offered: true, may: ['hires'], limits: { maxAmountMinor: 5 } }, 'needs its currency'], [{ offered: true, may: ['hires'], limits: { currency: 'GBP', maxAmountMinor: -1 } }, 'whole number'], [{ offered: true, may: ['hires'], terms: 'http://x' }, 'https address']] as const) {
      const r = on(x, make); expect([r.on, r.agents, r.agentAccounts]).toEqual([true, false, undefined]); expect(r.notes, String(why)).toContain(why); }
    expect(on({ offered: true, may: ['hires'] }).notes).toContain('your code does not say how one is made'); expect(on({ offered: true, may: ['hires'] }, make, null)).toMatchObject({ on: true, agents: false, notes: expect.stringContaining('which accounts are agents\' (isAgent)') });
    expect(on({ offered: true, may: ['hires'], limits: { currency: 'EUR', maxAmountMinor: 5 } }, make, () => true, { currency: 'GBP' })).toMatchObject({ on: true, agents: false, notes: expect.stringContaining('allows GBP only') });
    const ok = on({ offered: true, may: ['hires'], accept: ['a.example'], limits: null, terms: null }, make); expect([ok.agents, ok.notes, ok.agentAccounts!.may]).toEqual([true, '', ['hires']]);
    return expect(ok.agentAccounts!.open({})).resolves.toBe(7);
  });
});

describe('what your code has already is used, and nothing is left to write', () => {
  /** A data access layer as Next.js itself shows it: one function of yours says who is signed in, and every page asks it. */
  const DAL = {
    'package.json': JSON.stringify({ name: 'pottery', dependencies: { next: '16.0.3', react: '19.2.0', jose: '^6' } }), 'tsconfig.json': '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler" } }',
    'lib/session.ts': "import { jwtVerify } from 'jose';\nimport { cookies } from 'next/headers';\nexport async function decrypt(t: string | undefined) { return t ? (await jwtVerify<{ userId: string }>(t, new Uint8Array(32))).payload : null; }\nexport async function start() { (await cookies()).set('session', 'x', { httpOnly: true }); }\n",
    'lib/data.ts': "export interface User { id: string; name: string }\nconst users: User[] = [{ id: 'u1', name: 'Ada' }];\nexport function findUser(id: string): User | undefined { return users.find((u) => u.id === id); }\nexport const bookingsOf = (id: string) => [id];\nexport const book = (id: string, what: string) => (what ? { ref: id } : null);\n",
    'lib/dal.ts': "import { cache } from 'react';\nimport { cookies } from 'next/headers';\nimport { redirect } from 'next/navigation';\nimport { decrypt } from './session';\nimport { findUser } from './data';\n\n/** The signed-in customer, or null. */\nexport const currentUser = cache(async () => {\n  const session = await decrypt((await cookies()).get('session')?.value);\n  return session ? findUser(session.userId) : null;\n});\n\nexport const requireUser = cache(async () => {\n  const user = await currentUser();\n  if (!user) redirect('/login');\n  return user;\n});\n",
    'app/login/page.tsx': 'export default function Login() { return <h1>Sign in</h1>; }\n', 'app/page.tsx': 'export default function Home() { return <h1>Classes</h1>; }\n', 'app/classes/[slug]/page.tsx': 'export default function Class() { return <h1>A class</h1>; }\n', 'app/privacy/page.tsx': 'export default function P() { return <h1>Privacy</h1>; }\n',
    'app/account/page.tsx': "import { requireUser } from '../../lib/dal';\nimport { bookingsOf } from '../../lib/data';\nexport default async function Account() { const user = await requireUser(); return <h1>{user.name} {bookingsOf(user.id)}</h1>; }\n",
    'app/api/bookings/route.ts': "import { NextResponse, type NextRequest } from 'next/server';\nimport { currentUser } from '../../../lib/dal';\nimport { book } from '../../../lib/data';\n\nexport async function POST(request: NextRequest) {\n  const user = await currentUser();\n  if (!user) return NextResponse.redirect(new URL('/login', request.url), 303);\n  const form = await request.formData();\n  const done = book(user.id, String(form.get('class')));\n  return NextResponse.redirect(new URL(done ? `/account?booked=${done.ref}` : '/account?problem=full', request.url), 303);\n}\n",
    'app/api/bookings/[ref]/cancel/route.ts': "import { currentUser } from '../../../../../lib/dal';\nexport const POST = async (_: Request, { params }: { params: Promise<{ ref: string }> }) => {\n  const user = await currentUser();\n  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });\n  return Response.json({ cancelled: (await params).ref });\n};\n",
  };
  it.each([false, true])('Next.js: your own function is asked, your handlers are checked first, it all has the right types, and comes out byte for byte (CRLF %s)', { timeout: 90_000 }, async (crlf) => {
    const d = project(Object.fromEntries(Object.entries(DAL).map(([f, t]) => [f, crlf ? t.replace(/\n/g, '\r\n') : t]))), was = tree(d), r = await install(d); expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/YOUR DECISION|By hand|whatItAsksToday/); expect(r.text).not.toContain('for you:'); expect(read(d, 'herewide-customers.ts')).toContain('looked up as your own currentUser() in lib/dal.ts does. If you close or block accounts, let it give null for those');
    expect(plan(d).website!.areas).toMatchObject({
      look_around: { offered: false, risk: 'read', pages: ['/', '/classes/*'] }, account: { offered: false, title: 'See your account' },
      make_booking: { offered: false, title: 'Make a booking', risk: 'write', pages: ['POST /api/bookings'], fields: ['class'], notDone: ['problem'], description: 'Make a booking on this website, as you would yourself.' }, cancel_booking: { title: 'Cancel a booking', risk: 'write' } });
    const dal = read(d, 'lib/dal.ts'); inOrder(dal, '/** The signed-in customer, or null. */', '// export const currentUser = cache(async () => { // herewide:customers', 'export const herewideOwnUser = cache(async () => { // herewide:customers', 'export const requireUser', 'export const currentUser = cache(async () => herewide.website.user(await herewideHeaders(), herewideOwnUser)); // herewide:customers');
    expect(read(d, 'herewide-customers.ts')).toContain('((await findUser(id as never)) ?? null) as Customer | null;'); expect(read(d, 'app/api/bookings/[ref]/cancel/route.ts')).toContain('export const POST = herewide.website.protect(herewidePOST); // herewide:customers');
    // The types of Next.js itself: checked wherever it is installed, which the package's own public repository does without.
    if (existsSync(join(ROOT, 'node_modules/next/server.d.ts'))) expect(mistakes(d, ['herewide-actions.ts', 'herewide-customers.ts', 'lib/dal.ts', 'app/account/page.tsx', 'app/api/bookings/route.ts', 'app/api/bookings/[ref]/cancel/route.ts'], { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true, esModuleInterop: true, jsx: ts.JsxEmit.Preserve, paths: { 'herewide/actions': [join(SRC, 'actions/index.ts')], ...Object.fromEntries(['headers', 'navigation', 'server'].map((x) => [`next/${x}`, [join(ROOT, `node_modules/next/${x}.d.ts`)]])), react: [join(ROOT, 'node_modules/@types/react')], jose: [join(ROOT, 'node_modules/jose')] } })).toEqual([]);
    const now = tree(d), again = await install(d); expect(again.text).toContain('Everything is up to date'); expect(tree(d)).toEqual(now);
    const p = plan(d); for (const a of Object.values(p.website!.areas!)) a.offered = true; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p, null, 2)); const c = said(); await actionsCheck({ dir: d }, c.out); expect(c.text()).not.toMatch(/asks only your own sign-in|is not checked yet/);
    const out = said(); expect(await assistantsRemove({ dir: d }, out.out), out.text()).toBe(0); const left = tree(d); for (const [f, t] of Object.entries(was)) if (!f.endsWith('/')) expect(left[f], f).toBe(t);
  });
  it('leaves a function of yours alone that is not plainly the one: it sends people away, takes something, there are two, or no page asks it', async () => {
    const other = (from: string | RegExp, to: string, more: Record<string, string> = {}) => project({ ...DAL, ...more, 'lib/dal.ts': DAL['lib/dal.ts'].replace(from, to) });
    for (const d of [other('return session ? findUser(session.userId) : null;', "if (!session) redirect('/login');\n  return findUser(session.userId);"), other('currentUser = cache(async () =>', 'currentUser = cache(async (more?: boolean) =>'), other(/$/, "export async function getCustomer() { return findUser((await cookies()).get('x')!.value) ?? null; }\nexport const also = async () => currentUser() ?? getCustomer();\n", { 'app/account/page.tsx': DAL['app/account/page.tsx'].replace('requireUser }', 'requireUser, also }').replace('const user =', 'await also(); const user =') })]) {
      const was = read(d, 'lib/dal.ts'), r = await install(d); expect(r.code).toBe(0); expect(read(d, 'lib/dal.ts')).toBe(was); expect(r.text).toContain('Write the parts marked YOUR DECISION');
    }
  });
  it('Express with Passport, routes mounted the usual ways: every page is found, a customer is looked up as your sign-in does, and pages for everybody stay theirs', async () => {
    const d = project({
      'package.json': JSON.stringify({ name: 'garage', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0', passport: '^0.7.0' } }),
      'app.js': "const express = require('express');\nconst session = require('express-session');\nconst passport = require('passport');\nconst db = require('./db');\n\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.use(session({ secret: 'x', resave: false, saveUninitialized: false }));\npassport.serializeUser((user, done) => done(null, user.id));\npassport.deserializeUser((id, done) => done(null, db.findUser(id) || false));\napp.use(passport.initialize());\napp.use(passport.session());\n\napp.use((req, res, next) => { res.locals.user = req.user || null; next(); });\napp.use(require('./routes/public'));\napp.use('/', require('./routes/sign-in'));\napp.use('/my', require('./routes/account'));\napp.listen(3000);\n",
      'db.js': 'const users = [{ id: 7 }];\nmodule.exports = { findUser: (id) => users.find((u) => u.id === id), book: () => 1 };\n',
      'routes/public.js': "const router = require('express').Router();\nrouter.get('/', (req, res) => res.render('home'));\nrouter.get('/times', (req, res) => { res.json({ free: [String(req.query.day)] }); });\nmodule.exports = router;\n",
      'routes/sign-in.js': "const { Router } = require('express');\nconst router = Router();\nrouter.get('/sign-in', (req, res) => res.render('sign-in', { next: req.query.next }));\nrouter.post('/sign-in', (req, res) => res.redirect('/'));\nmodule.exports = router;\n",
      'routes/account.js': "const router = require('express').Router();\nconst db = require('../db');\nrouter.use((req, res, next) => { if (req.isAuthenticated()) return next(); res.redirect('/sign-in'); });\nrouter.get('/appointments', (req, res) => res.render('list'));\nrouter.post('/appointments', (req, res) => { const { day, time } = req.body; db.book(day, time); res.redirect('/my/appointments'); });\nrouter.post('/appointments/:ref/cancel', (req, res) => res.redirect('/my/appointments'));\nrouter.post('/details', (req, res) => res.redirect('/my/details'));\nmodule.exports = router;\n",
    });
    const was = tree(d), r = await install(d); expect(r.code, r.text).toBe(0); expect(r.text).not.toMatch(/YOUR DECISION|By hand|no sign-in page was found/); expect(plan(d).website!.signIn).toBe('/sign-in?next={return}');
    expect(Object.fromEntries(Object.entries(plan(d).website!.areas!).map(([n, a]) => [n, [a.title, a.risk, ...a.pages!]]))).toEqual({
      my_appointments: ['See your appointments', 'read', '/my/appointments'], look_around: ['Look around the website', 'read', '/', '/times'],
      make_appointment: ['Make an appointment', 'write', 'POST /my/appointments'], cancel_appointment: ['Cancel an appointment', 'write', 'POST /my/appointments/*/cancel'], change_details: ['Change your details', 'write', 'POST /my/details'] });
    const code = read(d, 'herewide-customers.mjs'); expect(code).toContain("import yours from './db.js';"); expect(code).toContain('const customerById = async (id) => (await yours.findUser(id)) || null;');
    const out = said(); expect(await assistantsRemove({ dir: d }, out.out), out.text()).toBe(0); const left = tree(d); for (const [f, t] of Object.entries(was)) if (!f.endsWith('/')) expect(left[f], f).toBe(t);
  });
  it('says how to keep permissions in what the project has already, what a booking counts as, and the time zone its customers live in', async () => {
    const at = async (deps: Record<string, string>) => { const d = project({ ...DAL, 'package.json': JSON.stringify({ name: 'pottery', dependencies: { next: '16.0.3', react: '19.2.0', jose: '^6', ...deps } }) }); const r = await install(d); return { d, text: r.text, code: read(d, 'herewide-customers.ts') }; };
    const none = await at({}); expect(none.code).toContain('    store: fileStore(),'); expect(none.code).toContain('// store: sqlStore(…) or redisStore(…)'); expect(none.text).not.toContain('for you:');
    for (const [dep, line] of [['pg', 'store: sqlStore((text, values) => pool.query(text, values)),'], ['postgres', 'store: sqlStore((text, values) => sql.unsafe(text, values)),'], ['better-sqlite3', 'store: sqliteStore(db),'], ['ioredis', 'store: redisStore(([command, ...values]) => redis.call(command, ...values)),'], ['redis', 'store: redisStore((command) => client.sendCommand(command)),']] as const) { const x = await at({ [dep]: '1' }); expect(x.code, dep).toContain(`// In your own ${/redis/.test(dep) ? 'Redis' : 'database'}: ${line}`); expect(x.code, dep).toContain('    store: fileStore(),'); }
    const areas = plan(none.d).website!; expect(areas.areas!.make_booking).toMatchObject({ outcome: 'booking_confirmed', notDone: expect.any(Array) }); expect(areas.areas!.cancel_booking).not.toHaveProperty('outcome'); expect(areas.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // Counted only where it can be known, and only as something HereWide knows.
    const one = (a: object) => plannedAreas({ website: { areas: { make_booking: { offered: true, title: 'Book', description: 'Books.', risk: 'write', pages: ['POST /book'], ...a } } } });
    expect(one({ outcome: 'booking_confirmed', notDone: ['problem'] })).toMatchObject({ problems: [], areas: { make_booking: { outcome: 'booking_confirmed' } } });
    expect(one({ outcome: 'booked', notDone: [] }).problems[0]).toContain('its outcome is one of'); expect(one({ outcome: 'booking_confirmed' }).problems[0]).toContain('say how your website answers when it was not');
  });
  it('a booking costs nothing here unless its code takes money; to cancel is never a purchase', async () => {
    const with_ = (code: string) => project({ ...DAL, 'app/api/bookings/route.ts': DAL['app/api/bookings/route.ts'].replace('  const done =', `  ${code}\n  const done =`) });
    const asks = 'Does this take the customer\'s money at once: POST /api/bookings?';
    // Nothing on this website can take a payment: there is nothing to ask.
    const free = await install(with_('')); expect(free.text).not.toContain(asks);
    // A provider elsewhere on the site, its package alone, or a request to another server: the owner is asked.
    const files = (more: Record<string, string>) => project({ ...DAL, ...more }), pay = JSON.stringify({ name: 'pottery', dependencies: { next: '16.0.3', react: '19.2.0', jose: '^6', stripe: '^20' } });
    for (const d of [files({ 'package.json': pay }), files({ 'lib/pay.ts': "export const pay = () => createPayment();\nconst createPayment = () => fetch('https://api.paypal.com/v2');\n" }), with_("await fetch(process.env.BOOKINGS_URL!, { method: 'POST' });")]) { const r = await install(d); expect(plan(d).website!.areas!.make_booking!.risk).toBe('write'); expect(r.text).toContain(asks); }
    for (const code of ['await stripe.paymentIntents.create({ amount: 1 });', "await fetch('https://api.paypal.com/v2/checkout');", 'await takePayment(form);']) { const d = with_(code), r = await install(d); expect(plan(d).website!.areas!.make_booking!.risk, code).toBe('purchase'); expect(plan(d).website!.areas!.cancel_booking!.risk).toBe('write'); expect(r.text).not.toContain(asks); }
  });
});
describe('herewide doctor where nobody has a HereWide account', () => {
  it('says what assistants may do here instead of asking for a key; without either it still asks', async () => {
    const d = project(NEXT);
    const bare = said(); expect(await run(['doctor', '--dir', d, '--origin', 'https://hw.example'], bare.out)).toBe(1); expect(bare.text()).toContain('No project key: pass --project-key');
    expect((await install(d)).code).toBe(0); const s = said(); await run(['doctor', '--dir', d, '--origin', 'https://hw.example'], s.out); expect(s.text()).not.toContain('No project key'); expect(s.text()).toContain('Visits are not measured here'); expect(s.text()).toContain('HereWide Actions in');
  });
});
describe('run again after you wrote your part', () => {
  it('asks only for what is still open: not for decisions you made, lines a helper of yours has, your sign-in form or a key you have', async () => {
    const d = project({
      'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '16.0.0', jose: '6.0.0' } }), 'tsconfig.json': '{}',
      'lib/session.ts': "import { jwtVerify } from 'jose';\nimport { cookies } from 'next/headers';\nexport async function decrypt(t: string | undefined) { return (await jwtVerify(t!, new Uint8Array())).payload; }\nexport async function createSession() { (await cookies()).set('session', 'x', { httpOnly: true }); }\n",
      'lib/dal.ts': "import { cookies } from 'next/headers';\nimport { redirect } from 'next/navigation';\nimport { decrypt } from './session';\nexport async function verifySession() {\n  const session = await decrypt((await cookies()).get('session')?.value);\n  if (!session?.userId) redirect('/signin');\n  return { userId: session.userId as string };\n}\n",
      'app/signin/page.tsx': "import { signin } from './actions';\nexport default function SignIn() { return <form action={signin}><input name=\"password\" type=\"password\" /></form>; }\n",
      'app/signin/actions.ts': "'use server';\nimport { cookies } from 'next/headers';\nimport { createSession, decrypt } from '../../lib/session';\nexport async function signin() { if (await decrypt((await cookies()).get('session')?.value)) return; await createSession(); }\n",
      'app/orders/actions.ts': "'use server';\nimport { verifySession } from '../../lib/dal';\nexport async function cancel() { const { userId } = await verifySession(); return userId; }\n",
      'app/orders/page.tsx': "import { verifySession } from '../../lib/dal';\nexport default async function Orders() { const { userId } = await verifySession(); return <h1>Orders for {userId}</h1>; }\n",
      'app/api/address/route.ts': "import { verifySession } from '../../../lib/dal';\nexport async function POST(req: Request) { const { userId } = await verifySession(); return Response.json({ userId, ...(await req.json()) }); }\n",
    });
    const first = await install(d); expect(first.code, first.text).toBe(0);
    expect(read(d, 'app/api/address/route.ts')).toContain('export const POST = herewide.website.protect(herewidePOST); // herewide:customers');
    for (const said of ['Write the parts marked YOUR DECISION', "'orders')", 'whatItAsksToday()', 'Forms in app/orders/actions.ts work for people as before, and refuse assistants.', 'The key that signs permissions is in .env.local (not shown here).', 'What your customers allow is kept in a small private file']) expect(first.text).toContain(said);
    expect(read(d, '.env.local')).toMatch(/^# HereWide: .*\.\nHEREWIDE_GRANT_KEY=\S{40,}\n$/);
    const edit = (rel: string, from: RegExp | string, to: string) => { const was = readFileSync(join(d, rel), 'utf8'), now = was.replace(from, () => to); expect(now, String(from)).not.toBe(was); writeFileSync(join(d, rel), now); };
    edit('herewide-customers.ts', /^(const whoIsSignedIn = .*)=> null;/m, "const whoIsSignedIn = async (): Promise<Customer | null> => ({ id: 'u1' });"); const half = await install(d); expect(half.text).toContain('Write the parts marked YOUR DECISION');
    edit('herewide-customers.ts', /^(const customerById = .*)=> null;/m, 'const customerById = async (id: string | number): Promise<Customer | null> => ({ id });');
    edit('lib/dal.ts', 'const session = await decrypt((await cookies()).get(\'session\')?.value);', "const session = await herewide.website.user(await headers(), async () => null);");
    writeFileSync(join(d, '.env.local'), 'HEREWIDE_GRANT_KEY=x\n');
    const now = tree(d), again = await install(d); expect(again.code, again.text).toBe(0); expect(tree(d)).toEqual(now);
    for (const old of ['YOUR DECISION', "'orders')", 'whatItAsksToday()', 'app/signin/actions.ts', 'npx herewide actions key\n  2', '1. npx herewide actions key', 'The key that signs', 'What your customers allow is kept', 'herewide.website.protect(']) expect(again.text).not.toContain(old);
    for (const left of ['app/orders/actions.ts', '1. Nothing is open to assistants yet.', '--offer ', '2. Start your website, then: npx herewide actions try http://localhost:', 'lets you see one work for a customer of yours from end to end']) expect(again.text).toContain(left);
  });
});

describe('taken out where there is no record of it, as in a colleague\'s copy', () => {
  it('names every line and file of it, changes nothing, and does not say that anything ended', async () => {
    const d = project(NEXT), was = tree(d); expect((await install(d)).code).toBe(0); rmSync(join(d, '.herewide'), { recursive: true });
    const now = tree(d), r = said(); expect(await assistantsRemove({ dir: d }, r.out)).toBe(1); expect(tree(d)).toEqual(now);
    expect(r.text()).toContain('there is no record here'); expect(r.text()).not.toContain('Every permission'); expect(r.text()).not.toContain('Nothing to remove');
    // Done by hand as it says, nothing of it is left.
    for (const l of r.text().split('\n')) { const m = /^ {2}(\S+): (delete it|take out)/.exec(l); if (!m) continue; const p = join(d, m[1]!); if (m[2] === 'delete it') rmSync(p); else writeFileSync(p, stripCustomers(readFileSync(p, 'utf8'))); }
    const left = tree(d); for (const [p, t] of Object.entries(left)) expect(t, p).not.toContain('herewide:customers');
    for (const p of Object.keys(was)) if (p !== 'herewide.actions.json') expect(left[p], p).toBe(was[p]);
    const none = said(); expect(await assistantsRemove({ dir: project(NEXT) }, none.out)).toBe(0); expect(none.text()).toBe('Nothing to remove: no files of AI assistants for your customers are recorded here (.herewide/install.json).');
  });
});

describe('a framework that loads your actions more than once', () => {
  it('Next.js has a copy for its proxy and one for its routes: what a customer allowed through one, the other knows, without a store of your own; another key or address knows nothing', async () => {
    const key = grantKey().privateKey, plan = { website: { signIn: '/login?next={return}', areas: { orders: { offered: true, title: 'See your orders', description: 'Your orders.', risk: 'read', pages: ['/orders'] } } } } as AssistantsPlan;
    const copy = async (HEREWIDE_GRANT_KEY = key, site = 'https://shop.example') => {
      vi.resetModules(); const m = await import('../../src/actions/index');
      const access = m.assistants({ plan, site, settings: { HEREWIDE_GRANT_KEY }, customers: () => ({ user: () => null, byId: (id: string) => ({ id }) }), log: () => undefined });
      return { m, a: m.createActions({ standalone: true, ...access.options } as never) };
    };
    const routes = await copy(), front = await copy(); expect(front.m.createActions).not.toBe(routes.m.createActions);
    const { id } = await routes.a.grants.issue({ user: { id: 'ada' } as never, agent: 'iris.example', actions: ['orders'], expiresIn: 3600 } as never);
    expect((await front.a.grants.list()).map((g) => g.id)).toEqual([id]);
    expect(await front.a.grants.revoke(id)).toBe(true); expect((await routes.a.grants.list())[0]).toMatchObject({ id, revoked: true });
    for (const other of [await copy(grantKey().privateKey), await copy(key, 'https://other.example')]) expect(await other.a.grants.list()).toEqual([]);
  });
});

describe('your website\'s address', () => {
  const at = (env: Record<string, string>, apiBaseUrl = 'http://localhost:3000') => siteAddress({ apiBaseUrl }, env);
  it('is https and your first name; this computer\'s own names are http, at the port your server was given', () => {
    expect(at({ SITE_HOSTS: 'shop.example,www.shop.example', PORT: '8080', NODE_ENV: 'production' })).toBe('https://shop.example');
    expect(at({ SITE_HOSTS: 'localhost', PORT: '8090', NODE_ENV: 'production' })).toBe('http://localhost:8090'); // a production build tried before it goes anywhere
    expect(at({ SITE_HOSTS: 'shop.localhost:8100', PORT: '1', NODE_ENV: 'production' })).toBe('http://shop.localhost:8100');
    expect(at({ SITE_HOSTS: 'localhost', NODE_ENV: 'production' })).toBe('http://localhost:3000');
    expect(at({ NODE_ENV: 'production' })).toBe(''); // off, never guessed
    expect(at({ PORT: '8200' })).toBe('http://localhost:8200');
    for (const near of ['localhost.shop.example', 'notlocalhost', '127.0.0.1.shop.example']) expect(at({ SITE_HOSTS: near })).toBe(`https://${near}`);
  });
});

describe('the signing key', () => {
  it('works as a hosting page keeps it: its lines joined with \\n', () => {
    const { privateKey } = grantKey(); const on = (key: string) => assistants({ plan: { website: { signIn: '/login?next={return}', areas: {} } }, site: 'https://shop.example', settings: { HEREWIDE_GRANT_KEY: key }, customers: () => ({ user: () => null, byId: () => null }), log: () => undefined }).on;
    expect(on(privateKey)).toBe(true); expect(on(privateKey.trim().replace(/\n/g, '\\n'))).toBe(true); expect(on(privateKey.slice(0, 60))).toBe(false);
  });
  it('goes where secrets are, is not shown, and an existing one is left alone', () => {
    const d = project({ 'package.json': '{}', '.env': 'PORT=3000' }), s = said();
    expect(actionsKey({ dir: d }, s.out)).toBe(0);
    const env = read(d, '.env');
    expect(env).toMatch(/^PORT=3000\n# HereWide: signs what your customers allow[^\n]*again\nHEREWIDE_GRANT_KEY=[A-Za-z0-9+/=]{40,}\n$/);
    expect(s.text()).not.toContain(env.split('GRANT_KEY=')[1]!.trim());
    expect(actionsKey({ dir: d }, s.out)).toBe(0);
    expect(read(d, '.env')).toBe(env);
  });
});

/* Found by an independent review on 23 December 2026: a project of each kind, with one thing changed. */
const CLUB = (more: Record<string, string>): Record<string, string> => ({
  'package.json': JSON.stringify({ name: 'club', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0' } }),
  'app.js': "const express = require('express');\nconst session = require('express-session');\nconst users = require('./users');\nconst app = express();\napp.use(express.urlencoded({ extended: false }));\napp.use(session({ name: 'club.sid', secret: 'x', resave: false, saveUninitialized: false }));\napp.get('/login', (req, res) => res.render('login'));\napp.post('/login', async (req, res) => { const user = await users.check(req.body.email, req.body.password); if (!user) return res.redirect('/login'); req.session.userId = user.id; res.redirect('/account'); });\napp.use(require('./account'));\napp.get('/account', async (req, res) => { if (!req.session.userId) return res.redirect('/login'); const user = await users.byId(req.session.userId); res.render('account', { user }); });\napp.listen(3000);\n",
  'users.js': "const all = [{ id: 'u1', name: 'Ada', active: true }];\nmodule.exports = { byId: (id) => all.find((u) => u.id === id), check: () => all[0], deactivate: (id) => { const u = all.find((x) => x.id === id); u.active = false; return u; }, anonymise: (id) => { const u = all.find((x) => x.id === id); u.name = 'gone'; return u; } };\n",
  'account.js': "const router = require('express').Router();\nconst users = require('./users');\nrouter.get('/account/bookings', (req, res) => { if (!req.session.userId) return res.redirect('/login'); res.render('bookings'); });\nmodule.exports = router;\n", ...more });
const DAL = (more: Record<string, string>): Record<string, string> => ({
  'package.json': JSON.stringify({ name: 'studio', dependencies: { next: '16.0.3', react: '19.2.0', jose: '^6' } }), 'tsconfig.json': '{ "compilerOptions": { "strict": true } }',
  'lib/session.ts': "import { jwtVerify } from 'jose';\nimport { cookies } from 'next/headers';\nexport async function decrypt(t: string | undefined) { return t ? (await jwtVerify<{ userId: string; accountId: string }>(t, new Uint8Array(32))).payload : null; }\nexport async function start() { (await cookies()).set('session', 'x', { httpOnly: true }); }\n",
  'lib/data.ts': "export function findUser(id: string) { return { id, role: 'customer' }; }\nexport function getAccount(id: string) { return { id, plan: 'x' }; }\nexport const touchUser = (id: string) => id;\nexport const book = (id: string, what: string) => (what ? { ref: id } : null);\n",
  'lib/dal.ts': "import { cookies } from 'next/headers';\nimport { redirect } from 'next/navigation';\nimport { decrypt } from './session';\nimport { findUser } from './data';\n\nexport const currentUser = async () => {\n  const session = await decrypt((await cookies()).get('session')?.value);\n  return session ? findUser(session.userId) : null;\n};\n\nexport async function requireUser() {\n  const user = await currentUser();\n  if (!user) redirect('/login');\n  return user;\n}\nexport async function requireAdmin() {\n  const user = await currentUser();\n  if (!user || user.role !== 'admin') redirect('/login');\n  return user;\n}\n",
  'app/login/page.tsx': 'export default function Login() { return <h1>Sign in</h1>; }\n', 'app/page.tsx': 'export default function Home() { return <h1>Classes</h1>; }\n',
  'app/account/page.tsx': "import { requireUser } from '../../lib/dal';\nexport default async function Account() { const user = await requireUser(); return <h1>{user.id}</h1>; }\n", ...more });
const looksUp = (d: string) => /const customerById = (.*);/.exec(read(d, existsSync(join(d, 'herewide-customers.ts')) ? 'herewide-customers.ts' : 'herewide-customers.mjs'))![1]!;
describe('whose lookup', () => {
  it('never takes a function that does something to a customer for one that looks them up', async () => {
    for (const verb of ['users.deactivate', 'users.anonymise', 'users.ban', 'users.erase', 'users.findByIdAndDelete', 'users.touch', 'users.close']) {
      const leave = `const router = require('express').Router();\nconst users = require('./users');\nrouter.post('/account/leave', async (req, res) => { if (!req.session.userId) return res.redirect('/login'); await ${verb}(req.session.userId); res.redirect('/'); });\nmodule.exports = router;\n`, d = project(CLUB({ 'account.js': leave })); await install(d);
      expect(looksUp(d), verb).toBe('async (id) => (await yours.byId(id)) || null');
      // Without another one it is the developer's to say.
      const files = CLUB({ 'account.js': leave }), e = project({ ...files, 'app.js': files['app.js']!.replace('users.byId(req.session.userId)', 'me(req)') }); expect((await install(e)).text, verb).toContain('customerById'); expect(looksUp(e), verb).toBe('async (id) => null');
    }
  });
  it('Passport: the lookup after something else, and none where you turn blocked customers away', async () => {
    for (const [body, want] of [["async (id, done) => { await db.touch(id); const user = await db.findUser(id); done(null, user || false); }", 'async (id) => (await yours.findUser(id)) || null'], ["async (id, done) => { const user = await db.findUser(id); if (!user || user.blocked) return done(null, false); done(null, user); }", 'async (id) => null']] as const) {
      const d = project({ ...CLUB({}), 'package.json': JSON.stringify({ name: 'club', dependencies: { express: '^4.21.0', 'express-session': '^1.18.0', passport: '^0.7.0' } }), 'db.js': 'module.exports = { findUser: (id) => ({ id }), touch: () => 1 };\n', 'account.js': '',
        'app.js': `const express = require('express');\nconst session = require('express-session');\nconst passport = require('passport');\nconst db = require('./db');\nconst app = express();\napp.use(session({ secret: 'x', resave: false, saveUninitialized: false }));\npassport.serializeUser((user, done) => done(null, user.id));\npassport.deserializeUser(${body});\napp.use(passport.initialize());\napp.use(passport.session());\napp.get('/login', (req, res) => res.render('login'));\napp.get('/account', (req, res) => { if (!req.isAuthenticated()) return res.redirect('/login'); res.render('account'); });\napp.listen(3000);\n` });
      await install(d); expect(looksUp(d)).toBe(want);
    }
  });
  it('Next.js: the same for your own currentUser()', async () => {
    for (const [body, found] of [["  if (!session) return null;\n  touchUser(session.userId);\n  return findUser(session.userId);", true], ["  const user = session ? findUser(session.userId) : null;\n  return user?.role === 'blocked' ? null : user;", false]] as const) {
      const f = DAL({}), d = project({ ...f, 'lib/dal.ts': f['lib/dal.ts']!.replace('import { findUser }', 'import { findUser, touchUser }').replace('  return session ? findUser(session.userId) : null;', body) }); await install(d);
      if (found) expect(looksUp(d)).toContain('findUser(id as never)'); else expect(looksUp(d)).toMatch(/=> null$/);
    }
  });
});
describe('pages for your staff', () => {
  const staff = "import { requireAdmin } from '../../../lib/dal';\nexport default async function P() { await requireAdmin(); return <h1>x</h1>; }\n";
  it('are left out by what their code asks, whatever their address is (Next.js)', async () => {
    const d = project(DAL({ 'app/(admin)/customers/page.tsx': staff, 'app/dashboard/customers/page.tsx': staff, 'app/manage/refunds/page.tsx': "import { redirect } from 'next/navigation';\nimport { currentUser } from '../../../lib/dal';\nexport default async function P() { const user = await currentUser(); if (!user || user.role !== 'admin') redirect('/login'); return <h1>x</h1>; }\n",
      'app/back/layout.tsx': "import { requireAdmin } from '../../lib/dal';\nexport default async function L({ children }: { children: React.ReactNode }) { await requireAdmin(); return children; }\n", 'app/back/takings/page.tsx': 'export default function P() { return <h1>x</h1>; }\n',
      // A customer's own page that shows staff a link is still the customer's.
      'app/bookings/page.tsx': "import { requireUser } from '../../lib/dal';\nexport default async function P() { const user = await requireUser(); return <h1>{user.role === 'admin' ? 'All' : 'Yours'}</h1>; }\n",
      'app/api/manage/refund/route.ts': "import { requireAdmin } from '../../../../lib/dal';\nexport async function POST(request: Request) { await requireAdmin(); const f = await request.formData(); return Response.json({ refunded: f.get('order') }); }\n" }));
    const r = await install(d); expect(Object.values(plan(d).website!.areas!).flatMap((a) => a.pages)).toEqual(['/', '/account', '/bookings']); expect(r.text).toContain('Left out: 5 pages for your staff.');
  });
  it('and in Express: in front of one route, of a router, or in the handler itself', async () => {
    const d = project(CLUB({ 'account.js': "const router = require('express').Router();\nconst requireAdmin = (req, res, next) => (req.session.role === 'admin' ? next() : res.redirect('/login'));\nrouter.get('/dashboard/customers', requireAdmin, (req, res) => res.render('customers'));\nrouter.post('/manage/orders/:id/refund', requireAdmin, (req, res) => res.redirect('/manage/orders'));\nrouter.get('/account/bookings', (req, res) => { if (!req.session.userId) return res.redirect('/login'); res.render('bookings'); });\nrouter.get('/takings', (req, res) => { if (!req.session.userId || req.session.role !== 'admin') return res.redirect('/login'); res.render('takings'); });\nrouter.use('/till', requireAdmin);\nrouter.get('/till/today', (req, res) => res.render('till'));\nmodule.exports = router;\n" }));
    const r = await install(d); expect(Object.values(plan(d).website!.areas!).flatMap((a) => a.pages).sort()).toEqual(['/account', '/account/bookings']); expect(r.text).toContain('Left out: 4 pages for your staff.');
  });
});
describe('a booking is counted by itself only where every answer is understood', () => {
  it('and otherwise the names that say no are still written down', async () => {
    const h = (body: string) => `import { NextResponse } from 'next/server';\nimport { currentUser } from '../../../lib/dal';\nimport { book } from '../../../lib/data';\nexport async function POST(request: Request) {\n  const user = await currentUser();\n  if (!user) return NextResponse.redirect(new URL('/login', request.url), 303);\n  const form = await request.formData(), b = book(user.id, String(form.get('class')));\n${body}\n}\n`;
    for (const [body, notDone, outcome] of [["  return NextResponse.redirect(new URL(b ? `/account?booked=${b.ref}` : '/classes?full', request.url), 303);", ['full'], 'booking_confirmed'], ["  if (!form.get('class')) return NextResponse.redirect(new URL('/classes?error=class', request.url), 303);\n  if (!b) return NextResponse.json({ ok: false });\n  return NextResponse.redirect(new URL('/account', request.url), 303);", ['error'], undefined], ["  if (!b) return new Response('Full', { status: 409 });\n  return NextResponse.redirect(new URL('/account', request.url), 303);", [], 'booking_confirmed'], ["  return NextResponse.json({ ok: !!b });", undefined, undefined]] as const) {
      const d = project(DAL({ 'app/api/bookings/route.ts': h(body) })); await install(d); const a = Object.values(plan(d).website!.areas!).find((x) => x.pages?.some((p) => p.includes('bookings')))!; expect([a.notDone, a.outcome], body).toEqual([notDone, outcome]);
    }
  });
});

describe('SITE_HOSTS written in another way', () => {
  const PLAN = { website: { signIn: '/login?next={return}', areas: {} } } as AssistantsPlan;
  const start = (SITE_HOSTS: string) => { const said: string[] = [], a = assistants({ plan: PLAN, site: siteAddress(PLAN, { SITE_HOSTS, NODE_ENV: 'production', PORT: '8080' }), settings: { HEREWIDE_GRANT_KEY: grantKey().privateKey }, customers: () => ({ user: () => null, byId: () => null }), log: (m) => said.push(m) }); return { a, said }; };
  it('https:// and one slash in front of and after a name change nothing about which one is meant', () => {
    for (const [given, is] of [['https://shop.example.com', 'https://shop.example.com'], ['https://shop.example.com/', 'https://shop.example.com'], ['HTTPS://Shop.example.com:8443', 'https://shop.example.com:8443'], ['shop.example.com/', 'https://shop.example.com'], ['münchen.example', 'https://xn--mnchen-3ya.example'], ['http://localhost:3000', 'http://localhost:3000']] as const) {
      const { a, said } = start(given); expect([a.on, a.options.grants?.audience], given).toEqual([true, `${is}/api/actions`]); expect(said, given).toEqual([]);
    }
  });
  it('anything else is off, and the log names the setting and shows how it is written', () => {
    for (const given of ['http://shop.example.com', 'shop.example.com/shop', 'https://shop.example.com/shop', 'shop example.com', 'https://https://shop.example.com', 'ftp://shop.example.com', 'me@shop.example.com', 'shop.example.com?x', 'shop.example.com:99999', '*.example.com']) {
      const { a, said } = start(given); expect(a.on, given).toBe(false); expect(a.problems.join(), given).toMatch(/SITE_HOSTS.*such as shop\.example/); expect(said.join(), given).toMatch(/SITE_HOSTS.*Your website works as before\./);
      // The website's own code takes what an unusable setting gives as before: nothing is offered, and nothing throws.
      expect(() => createActions({ standalone: true, ...a.options } as never).http('/api/actions', { ...a.http }), given).not.toThrow();
    }
  });
  it('and the actions answer at that name, where the same setting is given as hosts', async () => {
    const h = createActions({ standalone: true }).http('/api/actions', { hosts: ['https://shop.example.com/'] }), at = async (host: string) => (await h.GET(new Request(`https://${host}/api/actions`, { headers: { host } }))).status;
    expect([await at('shop.example.com'), await at('evil.example')]).toEqual([200, 421]);
  });
});

describe('a word in the plan that nobody reads', () => {
  const area = (more: object) => ({ website: { signIn: '/login?next={return}', areas: { book: { offered: true, title: 'Book', description: 'Books a class.', risk: 'write', pages: ['POST /book'], ...more } } } }) as AssistantsPlan;
  it('is named with its area, and the area is offered all the same', () => {
    const r = plannedAreas(area({ feilds: ['day'] })); expect(Object.keys(r.areas)).toEqual(['book']); expect(r.problems).toEqual([expect.stringMatching(/^book: .*"feilds"/)]);
    expect(plannedAreas(area({ tool: { feilds: ['day'] } })).problems).toEqual([expect.stringMatching(/^book: .*"tool\.feilds"/)]);
    const said: string[] = [], a = assistants({ plan: area({ feilds: ['day'] }), site: 'https://shop.example', settings: { HEREWIDE_GRANT_KEY: grantKey().privateKey }, customers: () => ({ user: () => null, byId: () => null }), log: (m) => said.push(m) });
    expect(a.areas).toEqual(['book']); expect(said).toEqual([expect.stringMatching(/"feilds"/)]); expect(said[0], 'it is not left out').not.toContain('Left out');
  });
  it('everything the installer writes and the types accept is known, and an area that is not offered is left in peace', () => {
    expect(plannedAreas(area({ from: 'server.js:3', sensitive: [], needs: 'x', fields: ['day'], json: true, notDone: ['problem'], outcome: 'booking_confirmed', tool: { fields: { day: 'The day' }, json: true } })).problems).toEqual([]);
    expect(plannedAreas(area({ offered: false, feilds: [] })).problems).toEqual([]);
  });
});
