/**
 * `npx herewide install --products assistants`: a website's own customers may let their AI assistant act for them, on the sign-in the website has already.
 *
 * It writes one file of its own (herewide-customers), a few marked lines where your sign-in is read, and the areas it found into herewide.actions.json, each of
 * them offered to nobody. Every line it puts into a file of yours ends in the marker and has an exact inverse. A file that is not plainly what it expects is left
 * alone, and the lines are printed instead.
 */
import { existsSync, readdirSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { dirname, join, posix as path, relative } from 'node:path';
import { plannedAgents, plannedAreas, siteAddress, supabaseStoreSchema, type AssistantsPlan, type PlannedArea } from './actions/index';
import { accountCanEnd, findAreas, findLogin, LOOK_AROUND, notWired, ownUser, sessionLookup, sessionUse, siteCode, type FoundArea, type Login, type LoginKind, type Lookup, type SiteCode } from './assistant-login';
import { lastImport, MARK as ACTIONS_MARK, PROPOSAL_FILE, startsAnyway, type Finding, type Proposal } from './discover-plan';
import { blankComments, parenArgs } from './discover-actions';
import { setting } from './forget-permissions';
import { endingFor } from './import-ending';
import { findKeeper, keeperLines, untyped } from './assistant-store';
import { CUSTOMERS_MARK, stripCustomers } from './own-lines';
import { below, placed, wiringFindings, wiringOf } from './wiring';

export { CUSTOMERS_MARK, stripCustomers };
export interface Write { rel: string; text: string; what: string; lines?: string[] }
/** The lines HereWide put into a file. `both`: those of the actions too, where they are written in the same run. */
const marked = (text: string, both: boolean): string[] => text.split(/\r?\n/).flatMap((l, i) => (l.trimEnd().endsWith(CUSTOMERS_MARK) || (both && l.trimEnd().endsWith(ACTIONS_MARK)) ? [`${String(i + 1).padStart(5)} + ${l.trim()}`] : []));
const eol = (t: string) => (t.includes('\r\n') ? '\r\n' : '\n');
const slash = (p: string) => p.split('\\').join('/');
/** How `from` imports `to`, both relative to the project: with the ending the file's other imports have, or the project's. */
export function importPath(root: string, from: string, to: string): string {
  let s = slash(relative(dirname(join(root, from)), join(root, to)));
  if (!s.startsWith('.')) s = `./${s}`;
  if (!/\.tsx?$/.test(to)) return s;
  return s.replace(/\.tsx?$/, endingFor(root, from));
}
/** Import lines after the file's last import that stands on one line, else after a leading comment line or directive. */
function withImports(lines: string[], add: string[]): string[] {
  let last = lastImport(lines.join('\n'));
  if (last < 0) last = /^#!|^['"]use \w+['"]/.test(lines[0] ?? '') ? 0 : -1;
  return [...lines.slice(0, last + 1), ...add.map((a) => `${a} ${CUSTOMERS_MARK}`), ...lines.slice(last + 1)];
}

/* ------------------------------------------------------------------------------------------------ the edits, and their inverse */

/** The actions file or its route, given what the customers file exports. null: not written as HereWide writes it. */
export function actionsEdit(source: string, from: string): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const out: string[] = []; let made = false, served = false;
  for (const l of source.split(/\r?\n/)) {
    const http = /^(\s*(?:export\s+)?const\s+.*actions\.http\('\/api\/actions', \{ hosts) \}\);$/.exec(l);
    if (http) { out.push(`${http[1]}, ...access.http }); ${CUSTOMERS_MARK}`); served = true; continue; }
    out.push(l);
    if (/^export const actions = createActions\(\{\s*$/.test(l)) { out.push(`  ...access.options, ${CUSTOMERS_MARK}`); made = true; }
  }
  return made || served ? withImports(out, [`import { access } from '${from}';`]).join(eol(source)) : null;
}

/**
 * The one call that makes a server's Supabase client, so that an assistant is seen as the customer it acts for. Supabase's own function is wrapped, not what is
 * given to it: your two cookie functions and your database types stay exactly as TypeScript sees them now. null: not plainly the usual one.
 */
export function supabaseEdit(source: string, imports: { customers: string; actions: string }): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const calls = [...source.matchAll(/\bcreateServerClient[ \t]*(<[^>(\r\n]*>+)?[ \t]*\(/g)];
  if (calls.length !== 1) return null;
  const at = calls[0]!.index!, open = at + calls[0]![0].length - 1;
  const args = parenArgs(source, open);
  if (source[open + args.length + 1] !== ')' || !/\bcookies\s*:/.test(args) || !/\bgetAll\b/.test(args)) return null;
  // A page's helper waits for the cookies already, so it can wait for the headers. One that is given them cannot.
  if (!/\bawait\s+cookies\s*\(\s*\)/.test(source.slice(0, at))) return null;
  const lineEnd = source.slice(open).search(/\r?\n/); if (lineEnd < 0) return null;
  const text = `${source.slice(0, at)}customerClient(createServerClient, herewide.website, await herewideHeaders())${source.slice(at + 'createServerClient'.length, open + lineEnd)} ${CUSTOMERS_MARK}${source.slice(open + lineEnd)}`;
  return withImports(text.split(/\r?\n/), [`import { headers as herewideHeaders } from 'next/headers';`, `import { customerClient } from '${imports.customers}';`, `import { actions as herewide } from '${imports.actions}';`]).join(eol(source));
}

/**
 * What runs in front of a Next.js site, with website.front() around it. Whatever shape it has, the line it is exported on makes a function of yours instead, and the
 * export comes last; your own code is not touched. The line as it was stays beside it as a comment, so that it comes back exactly. null: not plainly one export.
 */
export function frontEdit(source: string, actions: string): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const lines = source.split(/\r?\n/);
  // Connected already: the file HereWide wrote, or your own line.
  if (lines.some((l) => /\bwebsite\s*\.\s*front\s*\(/.test(l) && !/^\s*(?:\/\/|\*|\/\*)/.test(l))) return source;
  const at = lines.flatMap((l, i): Array<{ i: number; as: 'proxy' | 'default'; now: string; name?: string | undefined }> => {
    const as = (n: string | undefined) => (n === 'proxy' || n === 'default' ? n : null);
    let m = /^export\s*\{\s*([\w$]+)(?:\s+as\s+(\w+))?\s*\}\s*(?:from\s*(['"][^'"]+['"]))?\s*;?\s*$/.exec(l);
    if (m) { const n = as(m[2] ?? m[1]); return n ? [{ i, as: n, now: m[3] ? `import { ${m[1]} as herewideYours } from ${m[3]};` : `const herewideYours = ${m[1]};` }] : []; }
    m = /^export\s+(default\s+)?((?:async\s+)?function)\s*([\w$]+)?\s*(\(.*)$/.exec(l);
    if (m) return m[1] || m[3] === 'proxy' ? [{ i, as: m[1] ? 'default' : 'proxy', now: `${m[2]} herewideYours${m[4]}`, name: m[3] }] : [];
    m = /^export\s+const\s+proxy\b\s*(:[^=]+?)?\s*=\s*(?!>)(.+)$/.exec(l);
    if (m) return [{ i, as: 'proxy', now: `const herewideYours${m[1] ?? ''} = ${m[2]}` }];
    m = /^export\s+default\s+(?!(?:async\s+)?function\b|class\b)(\S.*)$/.exec(l);
    return m ? [{ i, as: 'default', now: `const herewideYours = ${m[1]}` }] : [];
  });
  const e = at.length === 1 ? at[0]! : null;
  if (!e || (e.name && lines.some((l, i) => i !== e.i && new RegExp(`\\b${e.name!.replace(/\$/g, '\\$')}\\s*\\(`).test(l)))) return null;
  lines.splice(e.i, 1, `// ${lines[e.i]!.trimEnd()} ${CUSTOMERS_MARK}`, `${e.now.trimEnd()} ${CUSTOMERS_MARK}`);
  const last = `export ${e.as === 'default' ? 'default ' : 'const proxy = '}herewide.website.front(HereWideNext, herewideYours); ${CUSTOMERS_MARK}`;
  if (lines.at(-1) === '') lines.splice(-1, 0, last); else lines.push(last);
  return withImports(lines, [`import { NextResponse as HereWideNext } from 'next/server';`, `import { actions as herewide } from '${actions}';`]).join(eol(source));
}
/**
 * The one function of yours that says who is signed in, so that it knows the customer an assistant acts for as well: your own keeps its code and gets another name, and
 * under the name your pages use stands one line that asks it. The line as it was stays beside it, so that it comes back exactly. null: not as plain as that.
 */
export function userEdit(source: string, name: string, actions: string): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const lines = source.split(/\r?\n/), n = name.replace(/\$/g, '\\$');
  const at = lines.flatMap((l, i) => (new RegExp(`^export\\s+(?:const\\s+${n}\\s*=|async\\s+function\\s+${n}\\s*\\()`).test(l) ? [i] : []));
  if (at.length !== 1 || lines.some((l) => /\bherewideOwnUser\b/.test(l))) return null;
  const was = lines[at[0]!]!, cached = new RegExp(`^export\\s+const\\s+${n}\\s*=\\s*cache\\(`).test(was);
  lines.splice(at[0]!, 1, `// ${was.trimEnd()} ${CUSTOMERS_MARK}`, `${was.trimEnd().replace(new RegExp(`\\b${n}\\b`), () => 'herewideOwnUser')} ${CUSTOMERS_MARK}`);
  const last = `export const ${name} = ${cached ? 'cache(' : ''}async () => herewide.website.user(await herewideHeaders(), herewideOwnUser)${cached ? ')' : ''}; ${CUSTOMERS_MARK}`;
  if (lines.at(-1) === '') lines.splice(-1, 0, last); else lines.push(last);
  return withImports(lines, [`import { headers as herewideHeaders } from 'next/headers';`, `import { actions as herewide } from '${actions}';`]).join(eol(source));
}
/** A route handler of a Next.js site with website.protect() around it, in the same way. null: not plainly one export of each. */
export function protectEdit(source: string, methods: string[], actions: string): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const lines = source.split(/\r?\n/), ends: string[] = [];
  for (const m of methods) {
    const at = lines.flatMap((l, i): Array<{ i: number; now: string }> => {
      const f = new RegExp(`^export\\s+((?:async\\s+)?function)\\s+${m}\\s*(\\(.*)$`).exec(l); if (f) return [{ i, now: `${f[1]} herewide${m}${f[2]}` }];
      const c = new RegExp(`^export\\s+const\\s+${m}\\b\\s*(:[^=]+?)?\\s*=\\s*(?!>)(.+)$`).exec(l); return c ? [{ i, now: `const herewide${m}${c[1] ?? ''} = ${c[2]}` }] : [];
    });
    if (at.length !== 1 || lines.some((l, i) => i !== at[0]!.i && new RegExp(`(?<![\\w$.])${m}\\s*\\(|\\bherewide${m}\\b`).test(l.replace(/(['"`])[^'"`]*\1|\/\/.*$/g, '')))) return null;
    lines.splice(at[0]!.i, 1, `// ${lines[at[0]!.i]!.trimEnd()} ${CUSTOMERS_MARK}`, `${at[0]!.now.trimEnd()} ${CUSTOMERS_MARK}`);
    ends.push(`export const ${m} = herewide.website.protect(herewide${m}); ${CUSTOMERS_MARK}`);
  }
  if (lines.at(-1) === '') lines.splice(-1, 0, ...ends); else lines.push(...ends);
  return withImports(lines, [`import { actions as herewide } from '${actions}';`]).join(eol(source));
}
export const frontFile = (actions: string) => `// Written by \`npx herewide install\`: an AI assistant that a customer signed in is stopped outside the areas the customer allowed. People are not affected.
import { NextResponse } from 'next/server';
import { actions } from '${actions}';

export const proxy = actions.website.front(NextResponse);

export const config = { matcher: ['/((?!_next/|.*\\\\.(?:svg|png|jpg|jpeg|gif|webp|ico|avif|woff2?|css|js|map|txt|xml)$).*)'] };
`;

/**
 * Express: assistants are checked before your session is read, and the actions answer after it, so that the consent page knows who is signed in. An earlier
 * `app.use(herewideActions)` is moved there. null: your session is not set up plainly in the file that makes the app, or HereWide's own marked line is not there. What that line uses is then
 * not brought in either, or you serve the actions with a line of your own, or somebody took it out: one written here would stop the website or answer twice.
 */
export function expressEdit(source: string, imports: { customers: string; actions: string }, cjs: boolean): string | null {
  if (source.includes(CUSTOMERS_MARK)) return source;
  const nl = eol(source);
  // The line itself, where it stands, and no copy of it in a comment: looked for by its words alone, a comment above that held them was found
  // instead (nothing was done), and a commented-out copy was moved in place of the real line (the twenty-fifth reader).
  let mount: string | undefined, there = -1;
  for (let at = 0; at < source.length;) {
    const e = source.indexOf('\n', at), stop = e < 0 ? source.length : e, l = source.slice(at, stop).replace(/\r$/, '');
    if (l.trimEnd().endsWith(ACTIONS_MARK) && /^[ \t]*[\w$.]+\.use\(herewideActions\);/.test(l)) { mount = l; there = at; break; }
    if (e < 0) break; at = e + 1;
  }
  if (mount === undefined) return null;
  // With the line ending it has: in a file with both kinds that is not always the usual one. Looked for with the usual one, the line stayed, was
  // written a second time below the session, and the first answered the permission page before anybody was signed in (the twenty-fourth reader).
  const ending = /^\r?\n/.exec(source.slice(there + mount.length));
  if (!ending) return null;
  let text = source.slice(0, there) + source.slice(there + mount.length + ending[0].length);
  const s = sessionUse(text);
  if (!s) return null;
  const lineEnd = (i: number) => { const e = text.indexOf('\n', i); return e < 0 ? text.length : e + 1; };
  if (!/^[ \t]*;?[ \t]*(?:\/\/.*)?\r?$/.test(text.slice(s.end, lineEnd(s.end)).replace(/\n$/, ''))) return null;
  let after = lineEnd(s.end);
  // Passport reads the session: the actions come after it as well.
  for (const m of text.slice(after).matchAll(new RegExp(String.raw`^[ \t]*${s.app.replace(/\$/g, '\\$')}\.use\(\s*passport\.(?:session|initialize)\([^\n]*\)\s*\);?[ \t]*(?:\/\/[^\n]*)?\r?$`, 'gm'))) after = Math.max(after, lineEnd(lineEnd(s.end) + m.index!));
  const indent = /^[ \t]*/.exec(text.slice(s.start))![0];
  // Your session on the last line of the file, which has no ending: the actions go on a line of their own below it, and the file still ends without one.
  // (Until now they were written onto the same line: it ran, and after an edit of yours removal asked for work by hand. The twenty-fifth reader.)
  const open = after === text.length && !text.endsWith('\n');
  text = `${text.slice(0, s.start)}${indent}${s.app}.use(assistantsFirst(herewide)); ${CUSTOMERS_MARK}${nl}${text.slice(s.start, after)}${open ? nl : ''}${mount.replace(/\r$/, '')}${open ? '' : nl}${text.slice(after)}`;
  return withImports(text.split(/\r?\n/), cjs
    ? [`const { assistantsFirst } = require('${imports.customers}');`, `const { actions: herewide } = require('${imports.actions}');`]
    : [`import { assistantsFirst } from '${imports.customers}';`, `import { actions as herewide } from '${imports.actions}';`]).join(nl);
}

/* ------------------------------------------------------------------------------------------------ the file of its own */

/** What has to be written before customers can sign in with ChatGPT or Claude: asked for only once one of them is switched on. */
const SIGN_IN_DECISION = 'SIGN-IN DECISION';
export const SIGN_IN_SETTINGS = [['ChatGPT', 'CHATGPT_CLIENT_ID', 'chatgpt'], ['Claude', 'CLAUDE_CLIENT_ID', 'claude']] as const;
export interface EnvName { name: string; why: string }
/** What asks who is signed in, in the words of a sign-in that is known. */
const ASKS: Partial<Record<LoginKind, string>> = {
  'next-auth': "const s = await auth(); return s?.user?.email ? { id: s.user.email } : null;   // auth: from your Auth.js file",
  'better-auth': 'const s = await auth.api.getSession({ headers: request.headers }); return s ? { id: s.user.id } : null;   // auth: from your Better Auth file',
};
const BY_ID = (ts: boolean) => `const customerById = async (id${ts ? ': string | number' : ''})${ts ? ': Promise<Customer | null>' : ''} => null;`;
/** What is still as it was written, seen in the code itself: a comment that was left standing asks for nothing. */
const UNDONE: ReadonlyArray<readonly [RegExp, string]> = [
  [/^const whoIsSignedIn = .*=> null;/, 'whoIsSignedIn says nobody, whoever asks: write who is signed in, by the same check your pages use'],
  [/^const customerById = .*=> null;/, 'customerById finds nobody, so no permission is accepted: look the account up there'],
  [/^const loginCookies[^=]*= \[\];/, 'loginCookies is empty: write the names of your sign-in\'s cookies'],
  [/standInSession\(\{\}\);/, 'assistantsFirst does not say yet what your session holds for a customer'],
];
/** How an account for an agent is made, as it was written: only of interest once the plan offers them. */
const AGENT_UNDONE = /^const agentAccount = .*=> null;/, MARK_UNDONE = /^const isAgent = .*=> false;/;
const coded = (code: string): string[] => code.split(/\r?\n/).filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l));
/** What is still to be written in herewide-customers, a sentence each. */
const undone = (code: string): string[] => UNDONE.filter(([line]) => coded(code).some((l) => line.test(l))).map(([, message]) => message);
/** Which functions are left to write there, and what each has to say. */
const left = (code: string, lookup: boolean): string => {
  const open = undone(code).map((x) => /^\w+/.exec(x)![0]);
  const says: Record<string, string> = { whoIsSignedIn: 'the id your session holds', customerById: lookup ? 'the customer with an id' : 'the customer with an id: no look-up by id was found in your sign-in that only looks', loginCookies: "the name of your session's cookie", assistantsFirst: 'in become, what your session holds for a customer' };
  return open.map((n) => `${n} (${says[n]})`).join(', ');
};
/** Whether it says where permissions are kept. */
const keeps = (code: string): boolean => /supabaseStore\(/.test(code) || coded(code).some((l) => /\bstore\s*[:,]/.test(l));
/** Whether the signing key is with your secrets here already. Its value is never read further. */
export const isSet = (dir: string, name: string): boolean => ['.env.local', '.env'].some((f) => { try { return setting(readFileSync(join(dir, f), 'utf8'), name) !== null; } catch { return false; } });
/** The names your code already reads, by what they are: never their values. */
export function supabaseNames(s: SiteCode): { url: string; publishable: string; secret: string; jwt: string } {
  const names = new Set<string>();
  for (const f of s.files) for (const m of (s.read(f) ?? '').matchAll(/process\.env(?:\.|\[\s*['"])([A-Z][A-Z0-9_]*)/g)) names.add(m[1]!);
  const one = (re: RegExp, or: string) => [...names].filter((n) => re.test(n)).sort((a, b) => Number(b.startsWith('NEXT_PUBLIC_')) - Number(a.startsWith('NEXT_PUBLIC_')) || a.length - b.length)[0] ?? or;
  return { url: one(/SUPABASE_URL$/, 'NEXT_PUBLIC_SUPABASE_URL'), publishable: one(/SUPABASE\w*(?:PUBLISHABLE|ANON)/, 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'), secret: one(/^(?!NEXT_PUBLIC_)\w*SUPABASE\w*(?:SECRET_KEY|SERVICE_ROLE|SERVICE_KEY)/, 'SUPABASE_SECRET_KEY'), jwt: one(/^(?!NEXT_PUBLIC_)\w*SUPABASE_JWT/, 'SUPABASE_JWT_KEY') };
}
const HEAD = (login: Login) => [
  `// Your customers, as your website knows them already (${login.name}), so that one of them can let an AI assistant act for them. Written by \`npx herewide install\`.`,
  `// Which areas an assistant may use is in ${PROPOSAL_FILE} ("website"): none, until you set "offered": true there. Your customer then allows each one, within limits,`,
  '// and can withdraw it at any time. A setting or a file of HereWide that is missing or wrong leaves assistants off, says so in your log, and changes nothing for people.',
];
const IN_CODE = [
  `// What ${PROPOSAL_FILE} cannot hold, by area. A purchase needs terms: your own price, worked out here and never taken from the request. For example:`,
  "//   checkout: { terms: async (call, customer) => ({ amountMinor: await basketTotal(customer.id), currency: 'GBP' }), outcome: 'order_placed' },",
];

/** The account of an AI agent that acts for itself. `user`: the type your customers have in this file. */
const agentLines = (ts: boolean, user: string, example: string, mark: string | null = null): string[] => ['',
  `/** YOUR DECISION, only when AI agents may have an account of their own ("agents" in ${PROPOSAL_FILE}, off until you turn it on): make one in your accounts, marked as an agent's,`,
  ' *  and give it here; null: no. Never a customer\'s. Asked again for the same agent.id, give the one you made. agent: { id, host, name, contact, acceptedTerms }.',
  ` *  ${example} */`,
  `const agentAccount = async (agent${ts ? ': AgentApplicant' : ''})${ts ? `: Promise<${user} | null>` : ''} => null;`,
  `/** ${mark ? '' : 'YOUR DECISION, with the one above: w'}${mark ? 'W' : ''}hether an account is an agent's, by that mark. Asked each time, so that an agent is never let in to a customer's account, nor a person to an agent's.${mark ? '' : ' The account is what customerById gave, so let it give the mark too. For example: account.agent !== undefined'} */`,
  `const isAgent = (account${ts ? `: ${user}` : ''}) => ${mark ?? 'false'};`];

export interface Known { /** Where permissions are kept: what to import, and the store. */ keep?: ReturnType<typeof keeperLines>; /** Your own function for who is signed in, and where. */ user?: { name: string; file: string; from: string }; lookup?: Lookup & { from: string } }
/** What the customers file needs for a lookup of yours: its import, and the call. */
const lookupLines = (l: Known['lookup']): { imp: string[]; call: string } => (!l ? { imp: [], call: '' }
  : l.cjs ? { imp: [`import yours from '${l.from}';`], call: `yours${l.as === 'named' ? `.${l.name}` : ''}${l.call}` }
    : { imp: [`import ${l.as === 'named' ? `{ ${l.name} }` : l.as === 'all' ? `* as ${l.name}` : l.name} from '${l.from}';`], call: `${l.name}${l.call}` });
/** How to keep permissions in what the project has already, for a comment. Null: nothing here that is plainly a store. */
export function keeper(deps: Record<string, string>): string[] | null {
  const sql = (call: string, own: string) => [`In your own database: store: sqlStore((text, values) => ${call}),   // sqlStore from 'herewide/actions'; ${own}`, 'Once, with your other migrations, the table that sqlStoreSchema() returns. It is closed to every other role of the database.'];
  if (deps.pg) return sql('pool.query(text, values)', 'pool: your own');
  if (deps.postgres) return sql('sql.unsafe(text, values)', 'sql: your own');
  if (deps['better-sqlite3']) return ["In your own database: store: sqliteStore(db),   // sqliteStore from 'herewide/actions'; db: your own. It makes its table itself."];
  if (deps.ioredis) return ["In your own Redis: store: redisStore(([command, ...values]) => redis.call(command, ...values)),   // redisStore from 'herewide/actions'; redis: your own"];
  if (deps.redis) return ["In your own Redis: store: redisStore((command) => client.sendCommand(command)),   // redisStore from 'herewide/actions'; client: your own"];
  return null;
}

/** How the customers file reads the plan. Compiled, it lies in another folder than here (dist), so it looks beside itself and then above; without a plan assistants are off, and the website starts. */
const planImports = (cjs: boolean): string[] => ["import { readFileSync } from 'node:fs';", "import { dirname, join } from 'node:path';", ...(cjs ? [] : ["import { fileURLToPath } from 'node:url';"])];
const planRead = (ts: boolean, cjs: boolean): string[] => [
  `/** ${PROPOSAL_FILE}: in the folder of this file or one above it, from wherever your server is started. null: it is not there or cannot be read. */`,
  `const readPlan = (at${ts ? ': string' : ''})${ts ? ': AssistantsPlan | null' : ''} => { try { const p = JSON.parse(readFileSync(join(at, '${PROPOSAL_FILE}'), 'utf8').replace(/^\\uFEFF/, '')); return p?.operations ? p : null; } catch (e) { return !String(e).includes('ENOENT') || dirname(at) === at ? null : readPlan(dirname(at)); } };`,
  `const found = readPlan(${cjs ? '__dirname' : 'dirname(fileURLToPath(import.meta.url))'}), plan${ts ? ': AssistantsPlan' : ''} = found ?? {};`,
];
const NO_PLAN = '  ...(found ? {} : { log: () => {} }),   // without the plan assistants are off, and herewide-actions says so in your log';
/** A customers file of an earlier version, whose own lines stopped the server where the plan was not found: exactly those lines written anew, nothing else. The same text where they are not all there. */
export function renewPlan(source: string): string {
  const lines = source.split(/\r?\n/), one = (l: string | RegExp) => { const at = lines.flatMap((x, i) => ((typeof l === 'string' ? x === l : l.test(x)) ? [i] : [])); return at.length === 1 ? at[0]! : -1; };
  const cjs = lines.some((l) => /^const folderOf = \(at(?:: string)?\)(?:: string)? => \(existsSync\(join\(at, 'herewide\.actions\.json'\)\) \? at : dirname\(at\) === at \? process\.cwd\(\) : folderOf\(dirname\(at\)\)\);$/.test(l));
  const read = one(cjs ? /^const plan(?:: AssistantsPlan)? = JSON\.parse\(readFileSync\(join\(folderOf\(__dirname\), 'herewide\.actions\.json'\), 'utf8'\)\);$/ : /^const plan(?:: AssistantsPlan)? = JSON\.parse\(readFileSync\(new URL\('[./]*herewide\.actions\.json', import\.meta\.url\), 'utf8'\)\);$/);
  const fs = one(cjs ? "import { existsSync, readFileSync } from 'node:fs';" : "import { readFileSync } from 'node:fs';"), site = one('  site: siteAddress(plan),');
  if (read < 0 || fs < 0 || site < 0 || fs > read || (cjs && (one("import { dirname, join } from 'node:path';") !== fs + 1 || !lines[read - 1]!.startsWith('const folderOf =') || !lines[read - 2]!.startsWith('/** Where ')))) return source;
  const rest = lines.filter((_, i) => i !== fs && i !== read && !(cjs && (i === fs + 1 || i === read - 1 || i === read - 2))).join('\n');
  if (/(?<![\w$.])(?:readPlan|found|fileURLToPath)(?![\w$])/.test(rest) || (!cjs && /(?<![\w$.])(?:dirname|join)(?![\w$])/.test(rest)) || (cjs && /existsSync|folderOf/.test(rest))) return source;
  const ts = lines[read]!.startsWith('const plan:');
  lines.splice(site + 1, 0, NO_PLAN); lines.splice(cjs ? read - 2 : read, cjs ? 3 : 1, ...planRead(ts, cjs)); lines.splice(fs, cjs ? 2 : 1, ...planImports(cjs));
  return lines.join(eol(source));
}

export function customersSource(c: { login: Login; /** The project's packages. */ deps?: Record<string, string>; ts: boolean; bundled: boolean; cjs: boolean; planRel: string; names?: ReturnType<typeof supabaseNames>; known?: Known }): string {
  const t = (x: string, y = '') => (c.ts ? x : y);
  const plan = c.bundled ? { imp: [`import planFile from '${c.planRel}';`], def: `const plan = planFile${t(' as unknown as AssistantsPlan')};` }
    : { imp: planImports(c.cjs), def: planRead(c.ts, c.cjs).join('\n') };
  const L = HEAD(c.login);
  if (c.login.kind === 'supabase' && c.names) {
    const n = c.names;
    L.push(`import { assistants, siteAddress, supabaseCustomers, supabaseStore${t(', type AgentApplicant, type AssistantsPlan, type SupabaseCustomer, type Website, type WebsiteArea, type WebsiteSource')} } from 'herewide/actions';`, ...plan.imp, '', plan.def, '', ...IN_CODE,
      `const inCode${t(': Record<string, Partial<WebsiteArea<SupabaseCustomer>>>')} = {};`, ...agentLines(c.ts, 'SupabaseCustomer', 'With Supabase: auth.admin.createUser({ email: an address of yours for it, email_confirm: true, app_metadata: { agent: agent.id } }), and give { id: data.user.id }.', '!!account.app_metadata?.agent'), '',
      `const url = process.env.${n.url} ?? '', publishableKey = process.env.${n.publishable} ?? '', secretKey = process.env.${n.secret} ?? '', jwtKey = process.env.${n.jwt} ?? '';`,
      'export const access = assistants({', '  plan,', '  site: siteAddress(plan),', ...(c.bundled ? [] : [NO_PLAN]),
      `  settings: { HEREWIDE_GRANT_KEY: process.env.HEREWIDE_GRANT_KEY, ${n.url}: url, ${n.publishable}: publishableKey, ${n.secret}: secretKey, ${n.jwt}: jwtKey },`,
      '  // Your customers stay in Supabase, and your row-level security decides what an assistant sees, as for the customer.',
      '  customers: () => ({ ...supabaseCustomers({ url, publishableKey, secretKey, jwtKey }), store: supabaseStore({ url, secretKey }) }),',
      '  code: inCode,', '  agentAccount, isAgent,', "  // most: { currency: 'GBP', maxAmountMinor: 50000 },   // the most any customer can allow; a currency is needed before anything can be bought", '});', '',
      "/** Around Supabase's createServerClient: people's own cookies, or a two-minute sign-in for an assistant a customer allowed on this page. */",
      c.ts ? 'export const customerClient = <F>(create: F, website: Pick<Website<SupabaseCustomer>, \'user\' | \'agent\'>, source: WebsiteSource): F => (access.customers ? access.customers.client(create, website, source) : create);'
        : 'export const customerClient = (create, website, source) => (access.customers ? access.customers.client(create, website, source) : create);');
    return `${L.join('\n')}\n`;
  }
  const own = c.known?.user, look = lookupLines(c.known?.lookup), keep = c.known?.keep ?? keeperLines(null, null);
  const session = c.login.kind === 'express-session' || c.login.kind === 'passport';
  // What the session holds is known, whatever else is still open.
  const ready = session && c.login.holds === true;
  const read = c.login.kind === 'passport' ? 'session?.passport?.user' : `session?.${c.login.field}`;
  const say = c.login.kind === 'passport' ? '{ passport: { user: customer.id } }' : `{ ${c.login.field}: customer.id }`;
  L.push(`import { assistants, ${keep.needs}, siteAddress${session ? ', agentid, chatgpt, claude, nodeRequest, sessionSignIn, standInSession' : ''}${t(`, type Actions, type AgentApplicant, type AssistantsPlan${session ? ', type SignInAccounts' : ''}, type WebsiteArea`)} } from 'herewide/actions';`, ...plan.imp, ...(c.ts && session ? [`import type { RequestHandler } from 'express';`] : []), ...(own ? [`import { herewideOwnUser } from '${own.from}';`] : []), ...look.imp, ...keep.imports, '', plan.def, '');
  if (c.ts) L.push(...(own ? [`/** A customer, as your own ${own.name}() gives one. */`, 'type Customer = NonNullable<Awaited<ReturnType<typeof herewideOwnUser>>>;'] : [`/** A customer, with whatever your pages use of one. */`, 'interface Customer { id: string | number }']));
  if (own) L.push(`/** Who is signed in: your own ${own.name}(), in ${own.file}. */`, `const whoIsSignedIn = async ()${t(': Promise<Customer | null>')} => (await herewideOwnUser()) ?? null;`);
  else if (ready) L.push('/** Who is signed in, from the session your website keeps already. */', `const whoIsSignedIn = (request${t(': Request')})${t(': Customer | null')} => { const id = nodeRequest${t(`<{ session?: { ${c.login.kind === 'passport' ? 'passport?: { user?: string | number }' : `${c.login.field}?: string | number`} } }>`)}(request)?.${read}; return id === undefined || id === null || id === '' ? null : { id }; };`);
  else L.push(`/** YOUR DECISION: who is signed in on this request, by the same check your pages use. null: nobody, and until you write this, always nobody.${ASKS[c.login.kind] ? ' For example:' : ''} */`, ...(ASKS[c.login.kind] ? [`// ${ASKS[c.login.kind]}`] : []), `const whoIsSignedIn = async (request${t(': Request')})${t(': Promise<Customer | null>')} => null;`);
  if (look.call) L.push(`/** Your customer with this id, looked up as ${c.known!.lookup!.seen} does. If you close or block accounts, let it give null for those: their assistants then stop at once.`, ' *  Asked each time an assistant acts for somebody. */',
    `const customerById = async (id${t(': string | number')})${t(': Promise<Customer | null>')} => ${c.ts ? '(' : ''}(await ${look.call}) ${c.ts ? '?? null) as Customer | null' : '|| null'};`);
  else L.push('/** YOUR DECISION: your customer with this id, with whatever your pages use of one, or null for an account that was closed or blocked: its assistants then stop at once.', ' *  Asked each time an assistant acts for somebody. Until you write this, no permission is accepted. */', BY_ID(c.ts));
  L.push(...agentLines(c.ts, 'Customer', 'For example: const row = await yourUsers.create({ name: agent.name, agent: agent.id }); return { id: row.id };'));
  L.push('', ...IN_CODE, `const inCode${t(': Record<string, Partial<WebsiteArea<Customer>>>')} = {};`, '', `const loginCookies${t(': string[]')} = ${JSON.stringify(c.login.cookies).replace(/"/g, "'").replace(/,/g, ', ')};${c.login.cookies.length ? c.login.kind === 'jwt-cookie' ? ' // your sign-in\'s cookies, as your code sets them: leave out any that is for something else' : '' : ' // YOUR DECISION: the names of your sign-in\'s cookies'}`,
    '// A permission names its customer in text: a number stays a number when it comes back.', `const idFrom = (s${t(': string')})${t(': string | number')} => (s.startsWith('number:') ? Number(s.slice(7)) : s.slice(5));`,
    ...(session ? [
      '', '// A customer who has an account with ChatGPT or Claude can sign in to your website with it, and stays your customer. Off until its client ID is set on your server:',
      '// OpenAI approves each business first; for Claude an administrator of your Claude Console registers an app. Nothing else here waits for that.',
      'const signInProviders = [', '  chatgpt({ clientId: process.env.CHATGPT_CLIENT_ID, clientSecret: process.env.CHATGPT_CLIENT_SECRET }),', '  claude({ clientId: process.env.CLAUDE_CLIENT_ID, clientSecret: process.env.CLAUDE_CLIENT_SECRET }),',
      '  agentid({ clientId: process.env.AGENTID_CLIENT_ID }),   // not for people: an AI agent with an account of its own (agentAccount above) signs in with it',
      '];',
      `const accounts${t(': SignInAccounts<Customer>')} = {`,
      `  byEmail: async (address) => null, // ${SIGN_IN_DECISION}: your customer with this address, as { id }, or null. Compare without regard to capitals`,
      `  email: async (customer) => null, // ${SIGN_IN_DECISION}: { address, verified }. verified: true only when the customer clicked a link you sent there, or anybody could claim their account`,
      "  // create: async ({ email, name }) => ({ id: await newCustomer(email, name) }), terms: '/terms', privacy: '/privacy',   // without this nobody new is registered this way",
      `  ...sessionSignIn${t('<Customer>')}((customer) => (${ready ? say : '{}'})),${ready ? '' : ` // ${SIGN_IN_DECISION}: what your session holds for this customer`}`,
      '};',
    ] : []),
    'export const access = assistants({', '  plan,', '  site: siteAddress(plan),', ...(c.bundled ? [] : [NO_PLAN]), '  settings: { HEREWIDE_GRANT_KEY: process.env.HEREWIDE_GRANT_KEY },', '  loginCookies,', ...(session ? ['  signInWith: { providers: signInProviders, accounts },'] : []),
    '  customers: () => ({', '    user: whoIsSignedIn,', `    userId: (customer${t(': Customer')}) => (typeof customer.id === 'number' ? \`number:\${customer.id}\` : \`text:\${customer.id}\`),`, `    byId: (sub${t(': string')}) => customerById(idFrom(sub)),`,
    ...(keep.imports.length ? [`    // What your customers allow is kept ${keep.said}.`]
      : ['    // What your customers allow is kept in a small private file on this server, .herewide/data, which Git never sees. If your host starts each release from a clean', '    // copy, set HEREWIDE_DATA_DIR to a folder that stays. With several servers, or a serverless host, use a database they share:', ...(keeper(c.deps ?? {}) ?? ['store: sqlStore(…) or redisStore(…): node_modules/herewide/docs/actions.md, "Stores".']).map((l) => `    // ${l}`)]),
    `    store: ${c.ts ? keep.store : untyped(keep.store)},`, '  }),', '  code: inCode,', '  agentAccount, isAgent,', "  // most: { currency: 'GBP', maxAmountMinor: 50000 },   // the most any customer can allow; a currency is needed before anything can be bought", '});');
  if (session) L.push('', '/** Mounted before your session: an assistant\'s request is checked, and your routes then see the customer it acts for. People pass straight through. */',
    `export const assistantsFirst = (actions${t(': Pick<Actions<Customer>, \'website\'>')})${t(': RequestHandler')} => actions.website.connect({ loginCookies, become: (request, customer) => { ${ready ? `request.session = standInSession(customer ? ${say} : {});` : '/* YOUR DECISION: what your session holds for this customer */ request.session = standInSession({});'} } })${t(' as unknown as RequestHandler')};`);
  return `${L.join('\n')}\n`;
}

/* ------------------------------------------------------------------------------------------------ the plan */

export interface AccessPlan { site: SiteCode; login: Login; website: NonNullable<AssistantsPlan['website']>; found: ReturnType<typeof findAreas>; added: string[]; writes: Write[]; /** Lines for the developer, where no single safe place was found. */ manual: Array<{ where: string; lines: string[] }>; env: EnvName[]; /** Questions only the owner can answer, in ordinary words. */ decide: string[]; /** What assistants cannot do yet, and other things worth knowing. Nothing here waits for an answer. */ notes: string[]; /** Where permissions are kept. */ kept: string }

/** The files a project has for its host, and what that host does with files your server writes. none: it keeps none. release: each release starts from a clean copy, unless a disk is attached. */
const HOSTS: Array<[string, 'none' | 'release', string]> = [
  ['vercel.json', 'none', 'on Vercel'], ['.vercel', 'none', 'on Vercel'], ['netlify.toml', 'none', 'on Netlify'],
  ...['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'].map((f): [string, 'none', string] => [f, 'none', 'on Cloudflare Workers']),
  ...['serverless.yml', 'serverless.yaml', 'serverless.json', 'serverless.ts', 'serverless.js'].map((f): [string, 'none', string] => [f, 'none', 'on a serverless host']),
  ['fly.toml', 'release', 'on Fly.io'], ['render.yaml', 'release', 'on Render'], ['railway.json', 'release', 'on Railway'], ['railway.toml', 'release', 'on Railway'], ['Procfile', 'release', 'on a host such as Heroku'], ['Dockerfile', 'release', 'in a container'],
];
/** A folder that is there on the server: a relative one lies in the copy that each release replaces. A setting your host fills in counts as one. */
const LASTING = String.raw`(?:\/|[A-Za-z]:[\\/]|\$)[^\s"',]`;
/** A host's file that gives HEREWIDE_DATA_DIR a folder, in any of their forms: NAME=/data, NAME = "/data", "NAME": "/data", ENV NAME /data, or key and value on two lines. */
const givesFolder = (text: string): boolean => new RegExp(String.raw`\bHEREWIDE_DATA_DIR["']?(?:[ \t]*[:=][ \t]*|[ \t]+|[ \t]*\n[ \t]*value:[ \t]*)["']?${LASTING}`)
  .test(text.split(/\r?\n/).map((l) => l.replace(/(?:^|\s)(?:#|\/\/).*$/, '')).filter((l) => !/^\s*RUN\b/i.test(l)).join('\n'));
/** Where this project says it runs, if a file on that server may not last. null: nothing says so, or HEREWIDE_DATA_DIR names a folder for it already. */
export function hostOf(dir: string): { file: string; name: string; keeps: 'none' | 'release' } | null {
  const found = HOSTS.filter(([f]) => existsSync(join(dir, f))), one = found.find(([, k]) => k === 'none') ?? found[0];
  if (!one) return null;
  // A folder helps only where there is a disk at all. .env.local is this computer's own, and says nothing about the server.
  const read = (f: string) => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
  const set = one[1] === 'release' && (['.env', '.env.production'].some((f) => new RegExp(`^${LASTING}`).test(setting(read(f), 'HEREWIDE_DATA_DIR') ?? '')) || found.some(([f]) => givesFolder(read(f))));
  return set ? null : { file: one[0], name: one[2], keeps: one[1] };
}

/** Everything it would write, given a project where the actions are set up already. Pure but for reading. */
export function accessPlan(dir: string, p: Proposal & AssistantsPlan, s: SiteCode = siteCode(dir), /** Files as they would be, in a dry run. */ overlay: ReadonlyMap<string, string> = new Map(), /** The areas the owner opens now, by name. */ offer: ReadonlySet<string> = new Set()): AccessPlan {
  const login = findLogin(s); const found = findAreas(s);
  const writes: Write[] = []; const manual: AccessPlan['manual'] = []; const decide: string[] = [], notes: string[] = []; let later = 0;
  const text = (rel: string) => { const o = overlay.get(rel); if (o !== undefined) return o; try { return readFileSync(join(dir, rel), 'utf8'); } catch { return null; } };
  const ts = s.found.typescript; const file = p.generated.file; const next = s.found.server?.kind === 'next-app';
  const custRel = path.join(path.dirname(file), `herewide-customers.${ts ? 'ts' : 'mjs'}`);
  const put = (rel: string, now: string | null, then: string | null, what: string, or: string[]): void => {
    // What you have put there yourself already is not asked for again.
    if (then === null) { const left = or.filter((l) => { const word = /^\.\.\.access\.\w+/.exec(l)?.[0]; return !word || !now?.includes(word); }); if (left.length) manual.push({ where: rel, lines: left }); return; }
    if (then !== now) writes.push({ rel, text: then, what, ...(now === null ? {} : { lines: marked(then, overlay.has(rel)) }) });
  };

  // The areas, each offered to nobody. What the developer wrote is never changed.
  const was = p.website ?? {}; const known = new Set(Object.values(was.areas ?? {}).flatMap((a) => a.pages ?? []));
  const added = Object.entries(found.areas).filter(([, a]) => !a.pages.some((x) => known.has(x)));
  const areas: Record<string, FoundArea | object> = { ...was.areas };
  for (const [n, a] of added) { let k = n; for (let i = 2; areas[k]; i++) k = `${n}_${i}`; areas[k] = a; }
  for (const n of offer) if (areas[n]) areas[n] = { ...areas[n], offered: true };
  const signIn = was.signIn ?? (login.signIn ? `${login.signIn.path}${login.signIn.back ? `?${login.signIn.back}={return}` : ''}` : undefined);
  // Your customers read days and times in the business's own zone. This computer's is the likeliest; a server's is usually UTC.
  const timeZone = was.timeZone ?? (Object.keys(was).length ? undefined : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const website = { ...(signIn ? { signIn } : {}), ...(timeZone ? { timeZone } : {}), areas } as NonNullable<AssistantsPlan['website']>;
  if (!signIn) decide.push(`Which page do your customers sign in on? None was found. Write it into ${PROPOSAL_FILE}: "website": { "signIn": "/your-page?next={return}" }.`);
  else if (!signIn.includes('{return}')) notes.push(`${signIn} does not take people back to where they were. It works as it is: a customer signs in there in a second tab, then goes on in the first. To bring them back by themselves, let it take an address on your own site, and write "signIn": "${signIn}?next={return}" in ${PROPOSAL_FILE}.`);
  // Agents that act for themselves: a place to say so, and nobody until it is said.
  const agents = p.agents ?? { offered: false, may: [], accept: [] };
  if (JSON.stringify(was) !== JSON.stringify(website) || !p.agents) writes.push({ rel: PROPOSAL_FILE, text: `${JSON.stringify({ ...p, website, agents }, null, 2)}\n`, what: offer.size ? `${offer.size} area${offer.size === 1 ? '' : 's'} opened, each only for a customer who allows it` : `${added.length} area${added.length === 1 ? '' : 's'} of your website added, offered to nobody` });
  const base = { site: s, login, website, found, added: added.map(([n]) => n), writes, manual, decide, notes, kept: '' };
  if (login.state === 'not-yet' || notWired(s)) return { ...base, writes: [], env: [] };

  const names = login.kind === 'supabase' ? supabaseNames(s) : undefined;
  const cjs = ts && !next && !s.found.esm;
  // What your code has already: who is signed in, and a customer by id. Then nothing of it is to be written.
  const used = [...new Set(Object.values(found.areas).filter((a) => a.title !== LOOK_AROUND).map((a) => a.from.replace(/:\d+$/, '')))];
  const own = next && login.kind === 'jwt-cookie' ? ownUser(s, used) : null, owns = own ? userEdit(s.read(own.file)!, own.name, importPath(dir, own.file, file)) : null;
  const lookup = own && owns !== null ? own.lookup : next ? null : sessionLookup(s, login);
  const has: Known = { ...(own && owns !== null ? { user: { name: own.name, file: own.file, from: importPath(dir, custRel, own.file) } } : {}), ...(lookup ? { lookup: { ...lookup, from: importPath(dir, custRel, lookup.file) } } : {}) };
  if (!names) { const k = findKeeper(s); has.keep = keeperLines(k, k && importPath(dir, custRel, k.file)); }
  // Run again, it asks only for what is still open.
  const cust = text(custRel), open = cust === null || undone(cust).length > 0;
  const fresh = cust ?? customersSource({ login, deps: s.deps, ts, bundled: next, cjs, planRel: importPath(dir, custRel, PROPOSAL_FILE), known: has, ...(names ? { names } : {}) });
  if (cust === null) writes.push({ rel: custRel, text: fresh, what: 'new: your customers, for the assistants they allow' });
  else if (renewPlan(cust) !== cust) writes.push({ rel: custRel, text: renewPlan(cust), what: `updated: the lines that read ${PROPOSAL_FILE}, so that your website starts without it too` });
  // A file of an earlier version stops the server where the plan or a key is missing; this command changes only its own lines there.
  if (/herewide:generated:start/.test(text(file) ?? '') && !startsAnyway(text(file)!)) notes.push(`${file} is from an earlier version of HereWide: where ${PROPOSAL_FILE} is not found, or a key is missing, your website does not start. npx herewide actions init brings it up to date, so that only the assistants are off then.`);
  const spread = ['...access.options   in createActions({ … })', "...access.http      in actions.http('/api/actions', { hosts, … })"];
  const act = text(file);
  // Where a route of its own serves the actions, that is where the second line goes.
  put(file, act, act === null ? null : actionsEdit(act, importPath(dir, file, custRel)), 'the customers given to your actions:', next && p.generated.route ? spread.slice(0, 1) : spread);

  if (next) {
    const app = s.found.nextAppDir!; const route = p.generated.route;
    if (route) { const r = text(route); put(route, r, r === null ? null : actionsEdit(r, importPath(dir, route, custRel)), 'the sign-in for assistants served:', [spread[1]!]); }
    const known = `${app}/.well-known/[...path]/route.${ts ? 'ts' : 'js'}`;
    if (text(known) === null) {
      const taken = s.files.find((f) => f.startsWith(`${app}/.well-known/`) && /\/\[\[?\.\.\./.test(f));
      if (taken) manual.push({ where: taken, lines: ['HereWide\'s documents below /.well-known are answered by the GET of app/api/actions/[[...path]]/route: hand it the addresses you do not answer.'] });
      else writes.push({ rel: known, text: `// Written by \`npx herewide install\`: how an assistant finds out how to ask your customers (/.well-known/poppy.json and the OAuth documents).\nexport { GET } from '../../api/actions/[[...path]]/route';\n`, what: 'new: where assistants find out how to ask your customers' });
    }
    const near = { customers: '', actions: '' };
    const from = (f: string) => ({ ...near, customers: importPath(dir, f, custRel), actions: importPath(dir, f, file) });
    if (login.kind === 'supabase') {
      const makes = s.files.filter((f) => f !== custRel && /\bcreateServerClient\s*(?:<[^>(]*>)?\s*\(|\bcustomerClient\s*\(\s*createServerClient\b/.test(s.read(f) ?? '') && /@supabase\/ssr/.test(s.read(f) ?? ''));
      const pages = makes.filter((f) => /from\s+['"]next\/headers['"]/.test(s.read(f)!));
      for (const f of pages) put(f, s.read(f), supabaseEdit(s.read(f)!, from(f)), 'your sign-in is asked for the assistant\'s customer too:', ["import { headers } from 'next/headers';", `import { customerClient } from '${from(f).customers}';`, `import { actions as herewide } from '${from(f).actions}';`, 'customerClient(createServerClient, herewide.website, await headers())(url, key, { cookies: { getAll: …, setAll: … } })   // what you give it stays as it is']);
      if (!pages.length) decide.push('No file was found that makes a Supabase client for your pages (createServerClient with next/headers).');
    }
    const src = app.startsWith('src/') ? 'src/' : '';
    if (!s.front && s.nextMajor !== null && s.nextMajor < 16) decide.push(`Next.js ${s.nextMajor} has no proxy that runs on your server, so nothing was put in front of your pages. Each page and route still decides for itself, by the lines above.`);
    else if (!s.front) { const f = `${src}proxy.${ts ? 'ts' : 'js'}`; writes.push({ rel: f, text: frontFile(importPath(dir, f, file)), what: 'new: an assistant is stopped outside what its customer allowed' }); }
    else {
      const f = s.front.file, old = /(?:^|\/)middleware\./.test(f);
      put(f, s.read(f), old ? null : frontEdit(s.read(f)!, from(f).actions), 'an assistant gets past your own check only where its customer allowed it, and is stopped everywhere else:', old ? ['Rename middleware to proxy (npx @next/codemod@latest middleware-to-proxy .), then run this again.']
        : ["import { NextResponse } from 'next/server';", `import { actions as herewide } from '${from(f).actions}';`, 'export const proxy = herewide.website.front(NextResponse, yours);   // yours: the function this file exports today, no longer exported itself']);
    }
    if (has.user) put(own!.file, s.read(own!.file), owns, `your own ${own!.name}() knows the customer an assistant acts for too:`, []);
    if (login.kind !== 'supabase' && !asked(s) && !has.user) {
      const pages = Object.entries(found.areas).filter(([, a]) => a.risk === 'read').map(([n, a]) => ({ n, f: a.from.replace(/:\d+$/, '') })).filter((x) => !/website\s*\.\s*user\s*\(/.test(s.read(x.f) ?? ''));
      const [one, ...more] = pages;
      if (one) manual.push({ where: `${one.f} (area ${one.n}, if you offer it), in place of asking your sign-in alone`, lines: ["import { headers } from 'next/headers';", `import { actions as herewide } from '${from(one.f).actions}';`,
        `const customer = await herewide.website.user(await headers(), () => whatThisPageAsksToday(), '${one.n}');`, '// People: what your own check gives, as today. An assistant: what customerById gives, where the customer allowed this area; otherwise null, as for a visitor.',
        ...(more.length ? [`The same, with the area's own name, in ${more.slice(0, 6).map((x) => `${x.f} ('${x.n}')`).join(', ')}${more.length > 6 ? ` and ${more.length - 6} more` : ''}.`] : [])] });
    }
    // Each handler that changes something for a customer is checked first. Many of them are only wired once you offer what they do.
    const changes = new Map<string, { names: string[]; methods: string[] }>(), wide = Object.values(found.areas).filter((a) => a.risk !== 'read').length > 12;
    for (const [n, a] of Object.entries(found.areas)) if (a.risk !== 'read') {
      const f = a.from.replace(/:\d+$/, ''), its = changes.get(f) ?? { names: [], methods: [] }, offered = Object.values(areas).some((x) => (x as PlannedArea).offered === true && (x as PlannedArea).pages?.some((p) => a.pages.includes(p)));
      if (/website\s*\.\s*protect\s*\(/.test(s.read(f) ?? '')) continue;
      if (wide && !offered) { later++; continue; }
      its.names.push(n); for (const p of a.pages) { const m = p.split(' ')[0]!; if (!its.methods.includes(m)) its.methods.push(m); } changes.set(f, its);
    }
    for (const [f, its] of changes) {
      const now = s.read(f)!, then = protectEdit(now, its.methods, from(f).actions), inside = login.kind === 'supabase' || asked(s) || asks(s, f) || (has.user && new RegExp(`(?<![\\w$.])${has.user.name}\\s*\\(`).test(s.code.everything(f)));
      const ask = inside ? [] : ['  const customer = await herewide.website.user(request, () => whatItAsksToday());   // in it, in place of asking your sign-in alone'];
      const where = `${f} (area ${its.names.join(', ')}, if you offer it)`;
      if (then === null) manual.push({ where, lines: [`import { actions as herewide } from '${from(f).actions}';`, `export const ${its.methods[0]!} = herewide.website.protect(async (request) => { … });   // your handler`, ...ask] });
      else { put(f, now, then, 'an assistant\'s request is checked before your handler, which stays as it is:', []); if (ask.length) manual.push({ where, lines: ask.map((l) => l.trim()) }); }
    }
    if (later) notes.push(`${later} more handlers change something for a customer. Each is connected when you open its area: npx herewide install --products assistants --offer <its name>.`);
    if (found.serverActions.length) notes.push(`Forms in ${found.serverActions.slice(0, 3).join(', ')}${found.serverActions.length > 3 ? ' and more' : ''} work for people as before, and refuse assistants. To let an assistant send one, name it there: await herewide.website.act('cancel_order', await headers(), { order }, () => cancel(order)).`);
  } else if (s.found.server?.kind === 'express') {
    const m = s.found.mount; const f = m?.file ?? p.generated.mount ?? 'your server';
    const now = m ? text(m.file) : null; const c = importPath(dir, f, custRel), a = importPath(dir, f, file);
    const session = login.kind === 'express-session' || login.kind === 'passport';
    // What stands there already is not asked for again, and a line that HereWide wrote is to be moved, not written twice.
    const w = wiringOf(s, (x) => (x === f ? now : text(x))), mine = !!now?.split(/\r?\n/).some((l) => l.trimEnd().endsWith(ACTIONS_MARK) && /\.use\(herewideActions\);/.test(l)), served = below(w.serves, w.last) === true;
    const at = w.last ? ` (${placed(w.last)})` : '', why = 'above it nobody is signed in on the page where a customer allows an assistant';
    put(f, now, session && now !== null ? expressEdit(now, { customers: c, actions: a }, m!.module === 'cjs') : null, 'assistants checked before your session, the actions served after it:', session
      ? [...(w.connected ? [] : [`import { assistantsFirst } from '${c}';`, `import { actions as herewide } from '${a}';`, `app.use(assistantsFirst(herewide));   // before the line that reads your session${w.session ? ` (${placed(w.session)})` : ''}`]),
        ...(served ? [] : mine ? [`Move the line that ends in ${ACTIONS_MARK} to just below your session${at}, and below passport.session() where you have it: ${why}.`]
          : w.serves ? [`Move ${placed(w.serves)}, which serves the actions, to just below your session${at}: ${why}.`]
            : [`import { listener as herewideActions } from '${a}';`, 'app.use(herewideActions);             // after your session (and passport.session()). If your file serves the actions already, move that line there instead: only one of them'])]
      : w.connected ? [] : [`import { actions as herewide } from '${a}';`, 'app.use(herewide.website.connect({ loginCookies: [\'your_cookie\'], become: (request, customer) => { request.user = customer ?? undefined; } }));   // before your own sign-in check, which must leave request.user alone when it is set']);
  } else decide.push('Your server\'s pages ask who is signed in in their own way: node_modules/herewide/docs/customers-assistants.md, "In your own code", has the line for each of them.');

  if (login.kind === 'supabase') {
    const has = existsSync(join(dir, 'supabase/migrations')); const there = s.root && has ? /herewide_actions/ : null;
    const already = there ? readdir(join(dir, 'supabase/migrations')).some((x) => there.test(x)) : false;
    if (!already) {
      const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
      if (has) writes.push({ rel: `supabase/migrations/${stamp}_herewide_actions.sql`, text: `-- HereWide: where your customers' permissions for assistants are kept. Only your server's own key can use it.\n${supabaseStoreSchema()}`, what: 'new: one table for the permissions, closed to browsers. Apply it as you apply your other migrations' });
      else manual.push({ where: 'your Supabase project, once', lines: ['npx herewide actions schema   prints one table and two functions: run it in the SQL editor, or as a migration'] });
    }
  }
  const blind = found.noFields.filter((x) => { const its = Object.values(areas).find((a) => (a as PlannedArea).pages?.includes(x.replace(/\{\w+\}/g, '*'))) as PlannedArea | undefined; return its && !saysFields(its); });
  if (blind.length) notes.push(`${blind.slice(0, 6).join(', ')}${blind.length > 6 ? ` and ${blind.length - 6} more` : ''}: the fields could not be read from your code, so an assistant would not know what to send. Write "fields": ["name", …] on ${blind.length === 1 ? 'its area' : 'each of these areas'} in ${PROPOSAL_FILE}, and "json": true where it takes JSON and no form.`);
  const env: EnvName[] = [{ name: 'HEREWIDE_GRANT_KEY', why: 'signs the permissions. A different one than on this computer: npx herewide actions key --print, where only you can see it' }, { name: 'SITE_HOSTS', why: 'your website\'s names, such as shop.example,www.shop.example. In production assistants are off until it is set' },
    ...(names ? [{ name: names.url, why: 'you have it already' }, { name: names.publishable, why: 'you have it already' }, { name: names.secret, why: 'your server\'s own key (Supabase, API keys): asks whether a customer still has an account' }, { name: names.jwt, why: 'signs a customer\'s assistant in for two minutes: a private key you import in Supabase (JWT keys), or the older JWT secret' }] : [])];
  // Asked while nothing is chosen, and again of one that was opened. One that stays closed waits for its own name, and was said to.
  if (found.maybe.length && added.some(([n, a]) => (!offer.size || offer.has(n)) && a.pages.some((p) => found.maybe.some((m) => m.replace(/\{\w+\}/g, '*') === p)))) decide.push(`Does this take the customer's money at once: ${found.maybe.slice(0, 4).join(', ')}? HereWide saw no payment in its code, so an assistant could do it without a spending limit. If it does take money, write "risk": "purchase" for it in ${PROPOSAL_FILE}: each customer then sets a limit, and your own server gives the price.`);
  const ends = lookup && !(cust !== null && !open) ? accountCanEnd(s, lookup) : null;
  if (ends) decide.unshift(`Should a closed or blocked customer's assistant stop? Your code knows such accounts (${ends.at}: "${ends.word}"), and the look-up HereWide found (${lookup!.seen}) does not ask. If it should: let customerById in ${custRel} give null for them.`);
  else if (!lookup && !names && open && login.state === 'ready') decide.unshift(`Which account an id belongs to (customerById in ${custRel}): one line, which looks it up and gives null for a closed one. Until then no permission is accepted.`);
  const kept = names ? 'in your own Supabase project, in a table browsers cannot read' : cust !== null ? (keeps(cust) ? '' : `in your server's own memory, so a restart ends them all: give "store" in ${custRel}`) : has.keep!.said;
  // A file is right for one server. Where the project says it runs on a host without one, that is a question before it goes live.
  const inFile = !names && (cust === null ? !has.keep!.imports.length : coded(cust).some((l) => /\bstore\s*:\s*fileStore\(\s*\)/.test(l))), host = inFile ? hostOf(dir) : null;
  if (host?.keeps === 'release') decide.push(`Which database should keep what your customers allow, or which disk that stays? ${host.file} says this website runs ${host.name}, where each release usually starts from a clean copy: every permission would end with it. Either give "store" in ${custRel}, which has the line for each kind of database, or attach a disk and set HEREWIDE_DATA_DIR to a folder on it.`);
  else if (inFile && !host && next && cust === null) notes.push(`One server with a disk of its own needs nothing more for this. If your website will run on a serverless host, which keeps no files, give "store" in ${custRel} a database before it goes live.`);
  if (host?.keeps === 'none') decide.push(`Which database should keep what your customers allow? This website runs on a host that keeps no files, and no database connection was found in its code. ${custRel} has the line for each kind ("store"). Until then every permission ends after a few minutes there.`);
  if (open && login.state === 'decide' && !(has.user && lookup)) decide.unshift(has.user ? `Which account an id belongs to (customerById in ${custRel}): one line, which looks it up and gives null for a closed one. Until then no permission is accepted. Who is signed in is known: your own ${has.user.name}().` : `${login.name}: ${login.why}. Write the parts marked YOUR DECISION in ${custRel}${login.kind === 'passport' || login.kind === 'express-session' ? `: ${left(fresh, !!lookup)}` : ''}. Until then nobody can connect an assistant.`);
  return { ...base, env, kept };
}
/** Whether the plan says what a request of this area is made of. An empty list is an answer too. */
const saysFields = (a: PlannedArea): boolean => [a.fields, (a.tool as { fields?: unknown } | undefined)?.fields].some((f) => typeof f === 'object' && f !== null) || a.tool === false;
const readdir = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };

/* ------------------------------------------------------------------------------------------------ the check */

const asks = (s: SiteCode, file: string): boolean => /website\s*\.\s*user\s*\(/.test(blankComments(s.read(file) ?? ''));
/** Whether a helper of yours asks for the customer: then every page and handler that uses it does. */
const asked = (s: SiteCode): boolean => s.files.some((f) => asks(s, f) && !/\/(?:page|layout|route)\.\w+$/.test(f));

/** The website's address that SITE_HOSTS gives, as assistants() works it out. null: it is not set, or holds no name. */
const ownAddress = (p: AssistantsPlan, env: NodeJS.ProcessEnv): string | null => { const at = env.SITE_HOSTS?.split(',')[0]?.trim() ? siteAddress(p, env) : ''; return at && URL.canParse(at) ? at : null; };
/** What `herewide actions check` says about the website's part, from the files alone. */
export function accessCheck(dir: string, p: Proposal & AssistantsPlan, env: NodeJS.ProcessEnv): { findings: Finding[]; offered: string[]; waiting: number; /** Signing in with ChatGPT or Claude, a line each. */ signIn: string[] } {
  const findings: Finding[] = [], signIn: string[] = [];
  if (!p.website) return { findings, offered: [], waiting: 0, signIn };
  const read = (rel: string) => { try { return readFileSync(join(dir, rel), 'utf8'); } catch { return null; } };
  if (env.SITE_HOSTS?.trim() && ownAddress(p, env) === null) findings.push({ level: 'problem', message: 'SITE_HOSTS holds no name that can be read, so your website has no address here and assistants stay off. It holds names only, such as shop.example or shop.example:8443, without http:// or a path; several with commas between them.' });
  const custRel = ['ts', 'mjs'].map((e) => path.join(path.dirname(p.generated.file), `herewide-customers.${e}`)).find((f) => existsSync(join(dir, f)));
  const code = custRel ? read(custRel) ?? '' : '';
  const s = siteCode(dir), other = custRel ? null : notWired(s);
  if (!custRel) findings.push({ level: 'todo', holds: true, message: `The areas of your website are in the plan, but your customers are not connected: ${other ? `on ${other} that is done by hand: node_modules/herewide/docs/frameworks.md, "Koa, Fastify and Hono by hand"` : 'run npx herewide install --products assistants'}.` });
  else if (!(read(p.generated.file) ?? '').includes('...access.options')) findings.push({ level: 'todo', holds: true, message: `${p.generated.file} does not use ${custRel} yet: add ...access.options to createActions.` });
  // Terms are in code, which is read as text here: an area named with terms counts as having them.
  const inCode = Object.fromEntries(Object.keys(p.website.areas ?? {}).filter((n) => new RegExp(`\\b${n}\\s*:\\s*\\{[\\s\\S]{0,600}?\\bterms\\s*:`).test(code.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n'))).map((n) => [n, { terms: () => ({}) }]));
  const { areas, problems } = plannedAreas(p, inCode);
  for (const x of problems) findings.push({ level: 'problem', message: `website area ${x}.` });
  agentsCheck(p, code, custRel, env, areas, findings, signIn);
  const names = Object.keys(areas);
  if (!names.length) return { findings, offered: [], waiting: Object.keys(p.website.areas ?? {}).length, signIn };
  if (!p.website.signIn) findings.push({ level: 'todo', holds: true, message: '"signIn" is missing: the page where your customers sign in, such as "/login?next={return}". Without it assistants stay off.' });
  for (const message of undone(code)) findings.push({ level: 'problem', message: `${custRel}: ${message}.` });
  if (code && !keeps(code)) findings.push({ level: 'todo', message: `Permissions are kept in your server's memory: every restart or release of your website disconnects every customer's assistant, and a second server or a serverless host does not know them. Before it goes live, give "store" in ${custRel}: the comment there has the line.` });
  if (code.includes('signInWith:')) {
    const on = SIGN_IN_SETTINGS.filter(([, name]) => env[name]?.trim());
    const base = ownAddress(p, env) ?? 'https://your-website';
    if (on.length) for (const l of code.split(/\r?\n/)) if (l.includes(SIGN_IN_DECISION) && /=> null,|=> \(\{\}\)\),/.test(l)) findings.push({ level: 'todo', message: `${custRel}: signing in with ${on.map(([n]) => n).join(' and ')} needs ${l.replace(/^.*SIGN-IN DECISION:\s*/, '')}.` });
    for (const [name, , id] of on) signIn.push(`Sign in with ${name}: on. Register there: ${base}/api/actions/sign-in/${id}/callback`, `  On your sign-in page: <a href="/api/actions/sign-in/${id}?return=/"${id === 'chatgpt' ? ' data-oai-siwc-button' : ''}>Continue with ${name}</a>`);
    for (const [name, setting] of SIGN_IN_SETTINGS) if (!env[setting]?.trim()) signIn.push(`Sign in with ${name}: off (${setting} is not set)${name === 'ChatGPT' ? '. OpenAI approves each business first' : ''}. Nothing else waits for it.`);
  }
  if (!env.HEREWIDE_GRANT_KEY && !isSet(dir, 'HEREWIDE_GRANT_KEY')) findings.push({ level: 'todo', holds: true, message: 'HEREWIDE_GRANT_KEY: npx herewide actions key makes one. Without it assistants stay off.' });
  if (Object.values(areas).some((a) => a.risk === 'purchase') && !/^\s*most:\s*\{[^}]*currency/m.test(code)) findings.push({ level: 'problem', message: `Something can be bought, so ${custRel} needs most: { currency, maxAmountMinor }: without a currency no customer can set a limit.` });
  // An area that was opened before its code took money has no spending limit.
  const found = findAreas(s), charges = new Set(found.charges), blind = new Set(found.noFields.map((x) => x.replace(/\{\w+\}/g, '*'))), plans = (p.website.areas ?? {}) as Record<string, PlannedArea>;
  // What a tool is described with is in code where the area has one there.
  for (const [n, a] of Object.entries(areas)) if (a.risk !== 'read' && plans[n] && !new RegExp(`\\b${n}\\s*:\\s*\\{[\\s\\S]{0,600}?\\btool\\s*:`).test(coded(code).join('\n'))) {
    const its = plans[n]!, refused = a.pages.find((x) => found.onlyJson.includes(x)), unread = a.pages.find((x) => blind.has(x));
    if (refused && its.tool !== false && its.json !== true && (its.tool as { json?: unknown } | undefined)?.json !== true) findings.push({ level: 'problem', message: `website area ${n}: your website answers 415 at ${refused} to anything but JSON, and the plan does not say so, so every assistant that connects over MCP is refused. Write "json": true for it in ${PROPOSAL_FILE}.` });
    if (unread && !saysFields(its)) findings.push({ level: 'todo', holds: true, message: `website area ${n}: which fields ${unread} takes could not be read from your code, so an assistant does not know what to send. Write "fields": ["name", …] for it in ${PROPOSAL_FILE}${its.json === true ? '' : ', and "json": true if it takes JSON and no form'}.` });
  }
  for (const [n, a] of Object.entries(areas)) if (a.risk !== 'purchase') { const now = a.pages.find((pg) => charges.has(pg)); if (now) findings.push({ level: 'todo', message: `website area ${n}: ${now} looks as if it takes money, and the plan says "${a.risk}", so no spending limit holds there. If it does take money, write "risk": "purchase" for it in ${PROPOSAL_FILE}, and let your own server give the price: node_modules/herewide/docs/customers-assistants.md, "Buying".` }); }
  if (s.found.server?.kind === 'next-app') for (const [n, a] of Object.entries(areas)) if (a.risk !== 'read') for (const pg of a.pages) {
    const [method, at] = pg.split(' ') as [string, string]; const r = s.found.routes.find((x) => x.method === method && x.path.replace(/\{\w+\}/g, '*') === at);
    if (r && !/website\s*\.\s*protect\s*\(/.test(blankComments(s.read(r.file) ?? ''))) findings.push({ level: 'problem', message: `website area ${n}: ${r.file} is not checked yet. Write export const ${method} = herewide.website.protect(async (request) => { … }); around your handler.` });
    else if (r && !/supabaseCustomers\(/.test(code) && !asked(s) && !asks(s, r.file)) findings.push({ level: 'problem', message: `website area ${n}: ${r.file} asks only your own sign-in, which knows no assistant, so each one is refused there. In your handler: await herewide.website.user(request, () => whatItAsksToday()).` });
  }
  if (s.found.server?.kind === 'next-app' && !/supabaseCustomers\(/.test(code)) {
    // A helper of yours may ask for all of them: then no page is named here.
    if (!asked(s)) for (const [n, a] of Object.entries(areas)) if (a.risk === 'read') { const f = found.areas[n]?.from.replace(/:\d+$/, ''); if (f && !asks(s, f)) findings.push({ level: 'problem', message: `website area ${n}: ${f} asks only your own sign-in, so an assistant is shown to your sign-in page there. Ask through herewide.website.user(await headers(), …, '${n}').` }); }
  }
  if (custRel && s.found.server?.kind !== 'next-app') findings.push(...wiringFindings(s, areas as Record<string, { risk: string; pages: string[] }>, /\bstandInSession\(/.test(code)));
  return { findings, offered: names, waiting: Object.keys(p.website.areas ?? {}).length - names.length, signIn };
}

/** Agents with an account of their own: what the plan and the code say, in a line or two. */
function agentsCheck(p: Proposal & AssistantsPlan, code: string, custRel: string | undefined, env: NodeJS.ProcessEnv, areas: Record<string, { risk: string }>, findings: Finding[], say: string[]): void {
  const { agents, problem } = plannedAgents(p);
  if (problem) { findings.push({ level: 'problem', message: `"agents": ${problem}. Until then AI agents have no accounts of their own.` }); return; }
  if (!agents) { say.push(`AI agents with an account of their own: off. "agents" in ${PROPOSAL_FILE} turns it on.`); return; }
  if (custRel && (coded(code).some((l) => AGENT_UNDONE.test(l)) || !/^\s*agentAccount\s*[:,(]/m.test(coded(code).join('\n')))) findings.push({ level: 'problem', message: `${custRel}: agentAccount makes no account yet, so every agent that asks for one is refused.` });
  if (custRel && (coded(code).some((l) => MARK_UNDONE.test(l)) || !/\bisAgent\b/.test(coded(code).join('\n')))) findings.push({ level: 'problem', message: `${custRel}: isAgent does not say yet which of your accounts are agents', so none is let in: write the mark that agentAccount gives them.` });
  const ops = Object.fromEntries(Object.entries(p.operations ?? {}).filter(([, o]) => o.access).map(([id, o]) => [(o as { name?: string }).name ?? id.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase(), String(o.risk)]));
  const risk = (n: string) => areas[n]?.risk ?? ops[n];
  for (const n of agents.may) {
    if (risk(n) === undefined) findings.push({ level: 'todo', message: `"agents": ${n} is not among what you offer in ${PROPOSAL_FILE}. If your own code defines it, it works; otherwise it is left out.` });
    else if (risk(n) === 'purchase' && !agents.limits?.maxAmountMinor && !agents.limits?.maxTotalMinor) findings.push({ level: 'problem', message: `"agents": ${n} costs money, so it needs "limits": { "currency": "GBP", "maxAmountMinor": 5000 }. Until then it is left out.` });
  }
  const base = ownAddress(p, env) ?? 'https://your-website';
  say.push(`AI agents with an account of their own: on, for ${agents.may.join(', ')}. At once: ${agents.accept?.length ? agents.accept.join(', ') : 'nobody'}. Everybody else: you are asked in HereWide, or they are refused without it.`);
  if (/\bagentid\(/.test(code)) say.push(env.AGENTID_CLIENT_ID?.trim() ? `  Agents with AgentID can sign in: register ${base}/api/actions/sign-in/agentid/callback there, and put auth.agentid.com into "accept" or answer each one yourself.` : '  Agents with AgentID: off (AGENTID_CLIENT_ID is not set). Agents with a key of their own do not need it.');
}
