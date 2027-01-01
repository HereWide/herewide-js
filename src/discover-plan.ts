/**
 * From what `discover` found to code: the proposal a developer reviews (herewide.actions.json), the generated actions file with its marked blocks, the one
 * line that serves the actions in each server framework, and the static check of all of it. Pure functions of their arguments: nothing here reads the
 * network, and only actions-cli.ts writes files.
 *
 * Why existing routes are called over HTTP on this same server (loopback), not by importing their functions: a route handler depends on its framework's request
 * context (Next.js cookies() and params, Express middleware, authentication, validation), which an import would skip. A loopback request goes through all of
 * it, exactly as a visitor's request does, and carries no credential of the agent's: an agent can reach only what an anonymous request to that route
 * already returns. fromOpenAPI makes the request (only declared fields, the path cannot be left, a time limit, the same Idempotency-Key on every try).
 */
import { createHash } from 'node:crypto';
import type { OperationSecurity } from './actions/openapi-security';
import { fromOpenAPI } from './actions/openapi';
import { isCredentialHeader, personOnly, securityOf } from './actions/openapi-security';
import { businessLines, type GuessedBusiness } from './business-name';
import { blankComments, isSignInReason, type FileKind, type DiscoveredRoute, type Discovery, type Mount, type ServerKind } from './discover-actions';
import { ACTIONS_MARK, CUSTOMERS_MARK, handed, joined, OLD_HAND_OVER, splitLines, stripCustomers, WITH_ACTIONS, relined } from './own-lines';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export const PROPOSAL_FILE = 'herewide.actions.json';
export const MARK = ACTIONS_MARK;
export const ACCESS = ['public', 'verified-agent', 'signed-in'] as const;
export const RISKS = ['read', 'write', 'purchase'] as const;

export interface ProposedOp {
  method: string;
  path: string;
  /** Where it was found: file:line, or the OpenAPI file. */
  from: string;
  /** Who may call it. null: nobody (not offered). */
  access: (typeof ACCESS)[number] | null;
  risk: (typeof RISKS)[number] | null;
  name: string;
  description?: string;
  /** Routes only: the fields it takes besides the path's own {names}, as JSON Schema; query fields for a read, JSON body fields for a change. */
  input?: Record<string, Json>;
  required?: string[];
  /** Why it is never suggested for everybody. Empty it once you have checked it. */
  sensitive?: string[];
  /** What your OpenAPI description says about sign-in for it, such as "requires bearer auth (bearerAuth)". Written by init; check reads the description itself. */
  security?: string;
  /**
   * Your decision: callers with this access may see what your API protects (for an operation your API requires a credential for). Without it, such an
   * operation is offered only to "signed-in" people, with your apiHeaders sending that person's own credential.
   */
  exposeProtected?: boolean;
  /** Set by init on a re-run for what it found since: offered to nobody until you give it an access. Remove it once you have decided. */
  review?: string;
  note?: string;
  /** No longer found in the code (kept, so nothing you wrote is lost). */
  missing?: boolean;
}
export interface Proposal {
  about: string;
  how: Record<string, string>;
  source: { openapi?: string; routes?: true };
  /** For `herewide actions serve`: whose actions these are. */
  business?: { name: string; about?: string; url?: string };
  /** Where your app answers, as this server reaches it. API_BASE_URL overrides it. */
  apiBaseUrl: string;
  /** What `herewide actions init` generated, so check and remove find it. */
  generated: { file: string; serve: ServeKind; mount?: string; route?: string };
  operations: Record<string, ProposedOp>;
}
export type ServeKind = FileKind | 'express' | 'koa' | 'fastify' | 'hono' | 'node' | 'manual' | 'serve';

const ABOUT = 'What AI agents may do through your existing routes. Found by `npx herewide actions init` from your code; nothing is offered until an operation has an access. Yours to edit: init only adds what it finds new, and never changes what you wrote.';
const HOW = {
  access: "public (anybody, including any AI agent), verified-agent (an agent that proves who it is), signed-in (your own customers: needs user() in createActions), or null (nobody)",
  risk: "read (changes nothing), write (changes something: the owner's rules and approvals apply), or purchase (also needs terms in code, see herewide-actions)",
  input: 'Routes: the fields it takes besides the path\'s own {names}, as JSON Schema ({ "q": { "type": "string" } }): query fields for a read, JSON body fields for a change',
  description: 'What it does, in a sentence: agents read it to decide when to use it',
  sensitive: 'Why it is never suggested for everybody. Empty it ([]) once you have checked the route',
  security: 'What your OpenAPI description says about sign-in for it. An operation your API protects is never suggested for anybody: give it "signed-in" (your apiHeaders sending that person\'s own credential), or decide otherwise with exposeProtected',
  exposeProtected: 'true: your decision that callers with its access may see what your API protects (your own credential is then used for them). Leave it out otherwise',
  review: 'Found by a later init: offered to nobody until you give it an access. Remove it once you have decided',
  check: 'npx herewide actions check',
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const snakeName = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().replace(/^(\d)/, 'op_$1').slice(0, 60) || 'operation';
/** getProductsById for GET /api/products/{id}. `short` leaves out what only the app's own clients need: getListings for GET /api/mobile/v1/listings. */
export function operationIdOf(method: string, path: string, short = false): string {
  const all = path.split('/').filter((p) => p && p !== 'api');
  const plain = all.filter((p) => !/^(?:v\d+|mobile|app|rest|public)$/i.test(p));
  const parts = short && plain.some((p) => !p.startsWith('{')) ? plain : all;
  const words = parts.map((p) => (/^\{(\w+)\}$/.test(p) ? `by ${p.slice(1, -1)}` : p)).join(' ').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return `${method === 'ANY' ? 'any' : method.toLowerCase()}${words.length ? words.map(cap).join('') : 'Root'}`;
}
const guess = (field: string): Json => (/^(quantity|qty|count|limit|page|per_?page|page_?size|size|offset|amount_?minor|price_?minor|minutes|nights|guests|people)$/i.test(field) ? { type: 'integer' } : { type: 'string' });

/** The proposal from what was found. `openapi`: the description's operations, when one is the source. */
/**
 * What apiHeaders in the actions file sends, read as text (comments left out first): set at all, one fixed object for every caller, and whether it names a
 * credential header (Authorization, a key, a token, a cookie …).
 */
export function apiHeadersIn(code: string | null): { set: boolean; fixed: boolean; credential: boolean } {
  const none = { set: false, fixed: false, credential: false };
  if (code === null) return none;
  const text = code.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const at = /^\s*(?:export\s+)?(?:const|let|var)\s+apiHeaders\b/m.exec(text);
  if (!at) return none;
  const rest = text.slice(at.index + at[0].length);
  const eq = /(?<![=!<>])=(?![>=])/.exec(rest);
  if (!eq) return none;
  const init = rest.slice(eq.index + 1, eq.index + 1 + 800).split(/;\s*(?:\n|$)/)[0]!.trim();
  if (!init || /^undefined\b/.test(init)) return none;
  const keys = [...init.matchAll(/['"]?([A-Za-z][\w-]*)['"]?\s*:/g)].map((m) => m[1]!);
  return { set: true, fixed: init.startsWith('{'), credential: keys.some((k) => isCredentialHeader(k)) };
}
const FIXED_KEY = 'Your description declares no security, and apiHeaders sends your own credential to every caller: offered to nobody until you decide ("exposeProtected": true if everybody may use your credential for it, or "signed-in" with apiHeaders as a function that sends that person\'s own credential).';

/** Without a sentence on what it does, the library refuses an operation when the website starts: so it is not offered by itself. */
export const UNDESCRIBED = 'Your OpenAPI description has no summary and no description for it, and agents need one to know when to use it: offered to nobody. Write "summary" there (or "description" here) before you give it an access.';
export function proposalFrom(d: Discovery, o: { generated: Proposal['generated']; apiBaseUrl: string; openapi?: { file: string; ops: Array<{ id: string; method: string; path: string; summary: string; undescribed?: boolean; security?: OperationSecurity }> }; sensitive: (method: string, path: string, file: string) => string[]; /** What apiHeaders sends today (apiHeadersIn), when the actions file exists. */ apiHeaders?: { fixed: boolean; credential: boolean } }): Proposal {
  const operations: Record<string, ProposedOp> = {};
  // One fixed credential of the app's own for every caller: a read the description (or a route) leaves open would be answered with it.
  const fixedKey = !!(o.apiHeaders?.fixed && o.apiHeaders.credential);
  if (o.openapi) {
    for (const op of o.openapi.ops) {
      const sensitive = o.sensitive(op.method, op.path, '');
      const read = op.method === 'GET' || op.method === 'HEAD';
      // Found is not offered: a read is suggested for everybody only when its name looks safe AND the description lets anybody call it.
      const open = !op.security || ['none', 'public', 'optional'].includes(op.security.state);
      const keyed = fixedKey && (!op.security || op.security.state === 'none');
      operations[op.id] = { method: op.method, path: op.path, from: o.openapi.file, access: read && open && !keyed && !sensitive.length && !op.undescribed ? 'public' : null, risk: read ? 'read' : 'write', name: snakeName(op.id), ...(sensitive.length ? { sensitive } : {}), ...(op.security?.text ? { security: op.security.text } : {}), ...(op.undescribed ? { review: UNDESCRIBED } : read && open && keyed && !sensitive.length ? { review: FIXED_KEY } : {}) };
    }
  } else for (const r of d.routes) {
    // The short name when it is this route's alone.
    const brief = operationIdOf(r.method, r.path, true);
    let id = d.routes.some((x) => x !== r && operationIdOf(x.method, x.path, true) === brief) ? operationIdOf(r.method, r.path) : brief;
    for (let i = 2; operations[id]; i++) id = `${operationIdOf(r.method, r.path)}${i}`;
    const op = opFromRoute(r, id);
    if (fixedKey && op.access === 'public') { op.access = null; op.review = FIXED_KEY.replace('Your description declares no security', 'Nothing shows this route needs sign-in'); }
    operations[id] = op;
  }
  return { about: ABOUT, how: HOW, source: o.openapi ? { openapi: `./${o.openapi.file}` } : { routes: true }, apiBaseUrl: o.apiBaseUrl, generated: o.generated, operations };
}
/** Why a route is offered to nobody whose own code does not plainly answer JSON. */
const UNSEEN = 'HereWide did not see in its code that it answers JSON, which an action needs: look, and take this note out if it does';
/** Why a page is offered to nobody. */
const PAGE = 'answers a page or plain text, and an action needs JSON: offer a route that gives the same as JSON';
function opFromRoute(r: DiscoveredRoute, id: string): ProposedOp {
  const read = r.kind === 'read';
  const fields = (read ? r.query : r.body) ?? [];
  const names = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  return {
    method: r.method, path: r.path, from: `${r.file}:${r.line}`,
    access: read && !r.sensitive.length && !r.note && !r.page && !r.unseen ? 'public' : null,
    risk: r.kind === 'read' ? 'read' : r.kind === 'change' ? 'write' : null,
    name: snakeName(id),
    description: r.comment ?? `${r.method} ${r.path}`,
    input: Object.fromEntries(fields.filter((f) => !names.includes(f)).map((f) => [f, guess(f)])),
    ...(r.sensitive.length ? { sensitive: r.sensitive } : {}),
    ...(r.note || r.page || r.unseen ? { note: r.note ?? (r.page ? PAGE : UNSEEN) } : {}),
  };
}

/**
 * A re-run: what is new is added, offered to nobody (a re-run never offers anything by itself: it says what it would suggest in "review"), what is gone is
 * marked, and nothing the developer wrote is changed. What the OpenAPI description says about sign-in is brought up to date.
 */
export function mergeProposal(existing: Proposal, fresh: Proposal): { proposal: Proposal; added: string[]; gone: string[] } {
  const out: Proposal = structuredClone(existing);
  out.generated = fresh.generated;
  const added: string[] = [];
  const gone: string[] = [];
  const key = (o: ProposedOp) => `${o.method} ${o.path}`;
  const have = new Map(Object.entries(out.operations).map(([id, o]) => [key(o), id]));
  const found = new Set(Object.values(fresh.operations).map(key));
  for (const [id, o] of Object.entries(fresh.operations)) {
    const at = have.get(key(o));
    if (at) {
      const was = out.operations[at]!;
      was.from = o.from; delete was.missing;
      if (o.security) was.security = o.security; else delete was.security;
      continue;
    }
    let k = id;
    for (let i = 2; out.operations[k]; i++) k = `${id}${i}`;
    const why = o.security ? `your OpenAPI says it ${o.security}` : o.sensitive?.length ? `looks sensitive: ${o.sensitive.join(', ')}` : '';
    out.operations[k] = { ...o, access: null, review: `New since your last review: offered to nobody until you give it an access${o.access ? ` (init would suggest "${o.access}")` : why ? ` (${why})` : ''}.` };
    added.push(k);
  }
  for (const [id, o] of Object.entries(out.operations)) if (!found.has(key(o)) && !o.missing) { o.missing = true; gone.push(id); }
  return { proposal: out, added, gone };
}

/* ------------------------------------------------------------------------------------------------ the generated file */

export interface SourceContext {
  ts: boolean;
  /** The business's own name and sentence, read from the site. */
  business?: GuessedBusiness | null;
  /** Bundled by its framework (Next.js, SvelteKit, Nuxt, Astro): JSON is imported; otherwise read from disk next to the module. */
  next: boolean;
  /** CommonJS TypeScript: no import.meta. */
  cjs: boolean;
  /** The proposal, relative to the generated file (what bundles it imports it from there; otherwise it is looked for from the file upwards). */
  planRel: string;
  /** The OpenAPI description, relative to the generated file (Next.js imports it). */
  specRel?: string;
  serve: ServeKind;
}
/** What `herewide install --products assistants` writes on the line that serves the actions; its import is known only as this version would write it. */
const ACCESS_LINE = /^export const \{ [\w, ]+ \} = actions\.http\('\/api\/actions', \{ hosts, \.\.\.access\.http \}\); \/\/ herewide:customers$/;
/** A block's lines without those that giving your customers to the actions puts in, where these are exactly as that installer writes them and where it puts them (an import after the last one). */
const bare = (lines: string[], marked: string[] = []): string[] =>
  (lines.every((l, i) => !l.trimEnd().endsWith(CUSTOMERS_MARK) || ACCESS_LINE.test(l) || (marked.includes(l) && !lines[i + 1]?.startsWith('import '))) ? stripCustomers(lines.join('\n')).split('\n') : lines);
/** A short fingerprint of a block's own lines, in its end marker: with it a later run knows HereWide's text from text that somebody changed. Line ends do not count. */
const fingerprint = (lines: string[], marked: string[] = []): string => createHash('sha256').update(bare(lines, marked).join('\n')).digest('hex').slice(0, 12);
const block = (name: string, lines: string[]) => [`// herewide:generated:start ${name}: written by \`npx herewide actions init\`, which re-writes it (your changes belong in ${PROPOSAL_FILE} or outside these lines)`, ...lines, `// herewide:generated:end ${name} (as written: ${fingerprint(lines)})`];

/**
 * In front of createActions in every actions file: what is missing or wrong in HereWide's own settings or files never stops the website. All of it is off then:
 * no route, no action, and what your pages ask of `website` answers as if HereWide were not there. The stand-in belongs to no account, so it can do nothing.
 */
export const safeCreate = (ts: boolean): string[] => [
  '/** Something missing or wrong here never stops your website: the actions are off then, for everybody, and your log says why. */',
  `const createActions${ts ? ': typeof herewideCreate' : ''} = (options) => {`,
  '  try { return herewideCreate(options); } catch (e) {',
  "    const set = e instanceof Error && e.message === 'Invalid URL' ? ['HEREWIDE_API_URL', 'HEREWIDE_ORIGIN'].find((n) => process.env[n]) : undefined;",
  "    console.error(`[herewide] Actions are off: ${set ? `${set} is set, and what it holds is not a web address: ` : ''}${(e instanceof Error ? e.message : String(e)).replace(/\\s+/g, ' ').replace(/\\.$/, '')}. Your website works as before.`);",
  "    const none = async () => new Response(null, { status: 404 }), off = async () => ({ status: 'unavailable', message: 'The actions of this website are off just now. Nothing was done.' });",
  `    const nothing = () => ({ GET: none, POST: none, PUT: none, handler: none, answers: () => false, signIns: null, agentAccounts: null, listener: (_q${ts ? ': unknown' : ''}, a${ts ? ': { writeHead(status: number): { end(): unknown } }' : ''}, next${ts ? '?: () => void' : ''}) => { if (next) next(); else a.writeHead(404).end(); } });`,
  `    return Object.assign(herewideCreate({ projectKey: \`pk_\${'0'.repeat(24)}\`, apiKey: 'off', baseUrl: 'https://off.invalid' }), { define: () => off, http: nothing, ucp: nothing })${ts ? ' as never' : ''};`,
  '  }',
  '};',
];
/** The function that looks for a file from this one upwards, wherever the server was started and however deep a build put it; and what turns everything off when `run` fails. */
export const lookUp = (ts: boolean, cjs: boolean, name: string): string => `(function look(from${ts ? ': URL' : ''})${ts ? ': URL | null' : ''} { const at = new URL('${name}', from), up = new URL('..', from); try { readFileSync(at); return at; } catch (e) { return !String(e).includes('ENOENT') ? at : up.href === new URL('.', from).href ? null : look(up); } })(${cjs ? "require('node:url').pathToFileURL(__filename)" : 'new URL(import.meta.url)'})`;
export function orOff(ts: boolean, run: string, /** The file it reads, named in front of a reason that does not name it. */ file: string): string {
  const f = file.replace(/['\\]/g, '\\$&');
  return `try { ${run} } catch (e) { const said = e instanceof Error ? e.message : String(e), why = said.startsWith('${f}') ? said : (process.env.API_BASE_URL !== undefined && /^(?:Invalid URL|baseUrl )/.test(said) ? 'API_BASE_URL, which is set where your server runs, cannot be used as it is: ' : '${f} cannot be used as it is: ') + said.replace(/\\.$/, '') + '. Put it right (npx herewide actions check says what is wrong) and start again'; Object.assign(actions, createActions.call(null, { get projectKey()${ts ? ': string' : ''} { throw new Error(why); } })); }   // all of it off, and said in your log`;
}
/** Whether the website starts without the plan and without the keys, with the actions of this file off. One of an earlier version, or one in which only a part was brought up to date, stops the server. */
export const startsAnyway = (code: string): boolean => code.includes('[herewide] Actions are off: ') && (!/\bfromOpenAPI\s*\(/.test(blankComments(code)) || /\btry\s*\{\s*herewideOffer\(\);?\s*\}/.test(blankComments(code)));

/** Said of an actions file with which the website still stops where the plan is missing. */
export const stopsWithout = (file: string): string => `${file} can still stop your website: with its block "offer" as it is, your server does not start where ${PROPOSAL_FILE} is missing or cannot be read.`;
/** What this version would write in the block "offer" of this file, where a run of init would leave the block as it is. Empty: init writes it anew itself. */
export const offerToPut = (code: string, c: Pick<SourceContext, 'ts' | 'next' | 'cjs' | 'serve'>): string[] => updateRegions(code, generatedSource({ ...c, planRel: `./${PROPOSAL_FILE}` })).left.find((b) => b.name === 'offer')?.would ?? [];
export function generatedSource(c: SourceContext): string {
  const t = (ts: string, js = '') => (c.ts ? ts : js);
  const L: string[] = [];
  L.push('// HereWide Actions: what AI agents may do on this site, and who may do it. Written by `npx herewide actions init`.');
  L.push(`// Which of your routes are offered, and to whom, is in ${PROPOSAL_FILE}: nothing is offered until an operation there has an access.`);
  L.push('// This file is yours outside the blocks marked herewide:generated. Before you ship: npx herewide actions check');
  L.push(...block('imports', [
    `import { createActions as herewideCreate, fromOpenAPI${t(', type OpenApiOperation')} } from 'herewide/actions';`,
    ...(c.next ? [`import planFile from '${c.planRel}';`, ...(c.specRel ? [`import specFile from '${c.specRel}';`] : [])] : [`import { readFileSync } from 'node:fs';`]),
    ...safeCreate(c.ts),
  ]));
  L.push('');
  L.push('export const actions = createActions({');
  L.push(...businessLines(c.business ?? null));
  L.push('  // Nothing is sent anywhere. To see every call in HereWide and change the rules there without a release: npx herewide actions connect');
  L.push('  // It sets HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY and takes this line out. Without this line and without both of them the actions are off, and your log says so.');
  L.push('  standalone: true,');
  L.push('  // One line per call while you develop: which way in, which agent, which action, the outcome, how long.');
  L.push(`  onEvent: (e${t(": import('herewide/actions').ActionEvent")}) => { if (process.env.NODE_ENV !== 'production' || e.risk !== 'read') console.log(\`[actions] \${e.via} · \${e.agent ?? 'unnamed agent'} (\${e.identity}) · \${e.action} · \${e.uncertain ? 'sent' : e.status}\${e.reason ? \` (\${e.reason})\` : ''} · \${Math.round(e.ms)} ms\`); },`);
  L.push('});');
  L.push('');
  L.push(`// What ${PROPOSAL_FILE} cannot hold, by operation: terms for a purchase (your own price, never the agent's), find, reference. For example:`);
  L.push("//   postOrders: { terms: async (input) => ({ amountMinor: 450 * Number(input.quantity), currency: 'GBP' }) },");
  L.push(`const inCode${t(': Record<string, OpenApiOperation>')} = {};`);
  L.push("// Your app's own credential for these calls, if its routes need one (an agent's is never passed on). For what your API protects, send the signed-in person's own");
  L.push("// credential, never one key for everybody: (context) => (context?.user ? { authorization: `Bearer ${tokenFor(context.user)}` } : {}). Callers who are not a person");
  L.push('// are sent without it on operations your OpenAPI says need or accept sign-in, unless that operation says "exposeProtected": true in the proposal.');
  L.push(`const apiHeaders${t(": ((context: import('herewide/actions').RunContext | null) => Record<string, string> | Promise<Record<string, string>>) | undefined")} = undefined;`);
  L.push('');
  L.push(...block('offer', offerLines(c)));
  L.push('');
  L.push('// Your own actions in code, if you want any, go here (docs/actions.md, "Define an action").');
  L.push('');
  L.push('// The names your site answers to, e.g. SITE_HOSTS=shop.example,www.shop.example. A browser request for any other name is then refused (DNS rebinding).');
  L.push('// Not set: in development (NODE_ENV=development) only this computer\'s names are answered to browsers; elsewhere every name is.');
  L.push('export const hosts = process.env.SITE_HOSTS?.split(\',\').map((h) => h.trim()).filter(Boolean);');
  const serve = serveLines(c.serve).map((l) => (c.ts ? typedNode(l) : l));
  if (serve.length) { L.push(''); L.push(...block('serve', serve)); }
  return `${L.join('\n')}\n`;
}

/** The block "offer". before: as every version up to 0.3.0-preview.1-rc4 wrote it, which stopped the server where the plan was not found. */
function offerLines(c: SourceContext, before = false): string[] {
  const t = (ts: string, js = '') => (c.ts ? ts : js), offer: string[] = [];
  const type = t(': { apiBaseUrl: string; source: { openapi?: string }; operations: Record<string, Op> }'), bundled = `const plan = planFile${t(' as unknown as { apiBaseUrl: string; source: { openapi?: string }; operations: Record<string, Op> }')};`;
  const offered = 'const offered = Object.entries(plan.operations).filter(([, o]) => o.access);';
  if (c.ts) offer.push("type Op = { method: string; path: string; access?: 'public' | 'verified-agent' | 'signed-in' | null; risk?: 'read' | 'write' | 'purchase' | null; name?: string; description?: string; input?: Record<string, Record<string, unknown>>; required?: string[]; exposeProtected?: boolean; sensitive?: string[] };");
  if (!before) {
    if (!c.next) offer.push(`const planUrl = ${lookUp(c.ts, c.cjs, PROPOSAL_FILE)};   // beside this file or in a folder above it`);
    offer.push('function herewideOffer() {');
    if (c.next) offer.push(`  ${bundled}`);
    else offer.push(`  if (!planUrl) throw new Error(\`${PROPOSAL_FILE} is not in \${${c.cjs ? '__dirname' : "decodeURI(new URL('.', import.meta.url).pathname)"}} or any folder above it, and has to be deployed with your build\`);`, `  const plan${type} = JSON.parse(readFileSync(planUrl, 'utf8').replace(/^\\uFEFF/, ''));`);
    offer.push("  const whole = plan && typeof plan.apiBaseUrl === 'string' && plan.source && plan.operations && Object.values(plan.operations).every((o) => o && " + OPERATION_NEEDS.map((k) => `typeof o.${k} === 'string'`).join(' && ') + ');', `  if (!whole) throw new Error('"apiBaseUrl", "source" or "operations" is missing there, or an operation has no "method" or no "path"');`, `  ${offered}`, '  if (!offered.length) return;');
  } else if (c.next) offer.push(bundled);
  else if (c.cjs) offer.push(`const plan${type} = JSON.parse(readFileSync(require('node:path').join(process.cwd(), '${PROPOSAL_FILE}'), 'utf8'));   // from the folder the server starts in`);
  else offer.push(`const planUrl = new URL('${c.planRel}', import.meta.url);`, `const plan${type} = JSON.parse(readFileSync(planUrl, 'utf8'));`);
  if (before) offer.push(offered, 'if (offered.length) {');
  const spec = c.next ? 'specFile' : before && c.cjs ? "JSON.parse(readFileSync(require('node:path').join(process.cwd(), plan.source.openapi), 'utf8'))" : "JSON.parse(readFileSync(new URL(plan.source.openapi, planUrl), 'utf8'))";
  const routesOnly = "{ openapi: '3.1.0', info: { title: 'Your routes', version: '1' }, components: { securitySchemes: { yourSignIn: { type: 'http', scheme: 'bearer' } } }, paths: {} }";
  offer.push(`  const spec${t(': { openapi?: string; info?: object; components?: object; paths: Record<string, Record<string, unknown>> }')} = ${c.next && !c.specRel ? routesOnly : `plan.source.openapi ? ${spec} : ${routesOnly}`};`);
  offer.push("  // Each route as OpenAPI says it: the path's own {names}, then query fields for a read or JSON body fields for a change.");
  offer.push('  if (!plan.source.openapi) for (const [id, o] of offered) {');
  offer.push("    const read = o.method === 'GET' || o.method === 'HEAD';");
  offer.push('    const names = [...o.path.matchAll(/\\{(\\w+)\\}/g)].map((m) => m[1]);');
  offer.push('    const fields = Object.entries(o.input ?? {}).filter(([k]) => !names.includes(k));');
  offer.push("    // A route that answers for whoever is signed in: a caller who is not a person is sent without apiHeaders' credential (unless exposeProtected).");
  offer.push("    const signIn = (o.sensitive ?? []).some((s) => s === 'reads who is signed in' || s.startsWith('behind sign-in middleware'));");
  offer.push('    const required = o.required ?? [];');
  offer.push('    (spec.paths[o.path] ??= {})[o.method.toLowerCase()] = {');
  offer.push('      operationId: id, summary: o.description, ...(signIn ? { security: [{}, { yourSignIn: [] }] } : {}),');
  offer.push("      parameters: [...names.map((name) => ({ name, in: 'path', required: true, schema: o.input?.[name] ?? { type: 'string' } })), ...(read ? fields.map(([name, schema]) => ({ name, in: 'query', required: required.includes(name), schema })) : [])],");
  offer.push("      ...(read || !fields.length ? {} : { requestBody: { required: fields.some(([k]) => required.includes(k)), content: { 'application/json': { schema: { type: 'object', properties: Object.fromEntries(fields), required: required.filter((k) => fields.some(([f]) => f === k)) } } } } }),");
  offer.push("      responses: { '2XX': { description: 'What your route answers', content: { 'application/json': { schema: {} } } } },");
  offer.push('    };');
  offer.push('  }');
  offer.push('  const api = fromOpenAPI(spec, {');
  offer.push('    // Where your app answers, as this server reaches it: API_BASE_URL, or the port this server was given (your routes are its own), or apiBaseUrl in the proposal.');
  offer.push("    baseUrl: process.env.API_BASE_URL ?? (!plan.source.openapi && /^\\d+$/.test(process.env.PORT ?? '') && plan.apiBaseUrl.startsWith('http://localhost:') ? `http://localhost:${process.env.PORT}` : plan.apiBaseUrl),");
  offer.push('    ...(apiHeaders ? { headers: apiHeaders } : {}),');
  offer.push(`    operations: Object.fromEntries(offered.map(([id, o]) => [id, { access: o.access${t(' as OpenApiOperation[\'access\']')}, ...(o.risk ? { risk: o.risk } : {}), ...(o.name ? { name: o.name } : {}), ...(o.description ? { description: o.description } : {}), ...(o.exposeProtected === true ? { exposeProtected: true } : {}), ...(${c.ts ? '(inCode as Record<string, OpenApiOperation>)' : 'inCode'}[id] ?? {}) }])),`);
  offer.push('  });');
  offer.push('  for (const d of api.definitions) actions.define(d);');
  offer.push('}', ...(before ? [] : [orOff(c.ts, 'herewideOffer();', PROPOSAL_FILE)]));
  return offer;
}
/** The block "imports" as those versions wrote it. */
const importsBefore = (c: SourceContext): string[] => [`import { createActions, fromOpenAPI${c.ts ? ', type OpenApiOperation' : ''} } from 'herewide/actions';`, ...(c.next ? [`import planFile from '${c.planRel}';`, ...(c.specRel ? [`import specFile from '${c.specRel}';`] : [])] : ["import { readFileSync } from 'node:fs';"])];

function serveLines(kind: ServeKind): string[] {
  switch (kind) {
    case 'next-app': case 'sveltekit': case 'nuxt': case 'astro': return []; // the route file serves it
    case 'hono': return ['// Hono: app.use((c, next) => (answers(c.req.path) ? handler(c.req.raw) : next())). answers() says yes below /api/actions and to the documents at the root of your', '// website that tell an assistant how your customers sign in; everything else goes on to your app.', "export const { handler, answers } = actions.http('/api/actions', { hosts });"];
    case 'node': return ["// node:http: createServer(withActions(yourApp)) answers below /api/actions and hands everything else to your app.", "export const { listener } = actions.http('/api/actions', { hosts });", 'export const withActions = (app) => (q, a) => listener(q, a, () => app(q, a));'];
    default: return ['// Express: app.use(listener). Koa (ctx.req and ctx.res) and Fastify (request.raw and reply.raw) hand over what answers(path) says yes to: /api/actions and below, and the', '// documents at the root of your website that tell an assistant how your customers sign in. Everything else goes on to your app.', "export const { listener, answers } = actions.http('/api/actions', { hosts });"];
  }
}
/** TypeScript for the node:http helper. */
export const typedNode = (s: string) => s.replace('export const withActions = (app) => (q, a) => listener(q, a, () => app(q, a));', "export const withActions = (app: (q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse) => unknown) => (q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse) => listener(q, a, () => { void app(q, a); });");

/**
 * The texts that versions before the fingerprint wrote and this one does not. Every other block of theirs is, word for word, what the generator above writes
 * (their own generators were run and compared, 25 December 2026). Whoever changes a block above puts its old text here, with the versions that wrote it.
 */
const EARLIER_SERVE = [ // 0.2.3 (every candidate) and 0.3.0-preview.1 up to rc3: Hono, then Express, Koa and Fastify
  ["// Hono: app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => handler(c.req.raw))", "export const { handler } = actions.http('/api/actions', { hosts });"],
  ["// Express: app.use(listener). Koa: ctx.req and ctx.res. Fastify: request.raw and reply.raw. Anything else below /api/actions goes on to your app.", "export const { listener } = actions.http('/api/actions', { hosts });"],
];
/** 0.2.3-rc1 and rc2: "offer" had this one line where there are two now, the comment and baseUrl. */
const EARLIER_BASE = '    baseUrl: process.env.API_BASE_URL ?? plan.apiBaseUrl,   // where your app answers, as this server reaches it';
const earlierOffer = (now: string[]) => now.flatMap((l) => (l.startsWith('    // Where your app answers,') ? [] : l.startsWith('    baseUrl: ') ? [EARLIER_BASE] : [l]));
/** A whole block as it is compared: white space at the end of a line aside, and the paths of the proposal and the description, which say nothing about who wrote the line. */
const wholeBlock = (name: string, lines: string[]) => [name, ...lines.map((l) => l.trimEnd().replace(/^(import specFile from ')[^']*(';)$/, '$1./$2').replace(/'(?:\.\/|(?:\.\.\/)+)herewide\.actions\.json'/, `'./${PROPOSAL_FILE}'`))].join('\n');
let written: Set<string> | null = null;
/** Every complete block that a version without the fingerprint wrote, for any kind of project (it may be of another kind by now). */
function earlierBlocks(): Set<string> {
  if (written) return written;
  written = new Set(EARLIER_SERVE.map((l) => wholeBlock('serve', l)));
  for (const ts of [true, false]) for (const [next, cjs, specRel] of [[false, false], [false, true], [true, false], [true, false, './']] as Array<[boolean, boolean, string?]>) for (const serve of ['hono', 'node', 'manual'] as const) {
    const c: SourceContext = { ts, next, cjs, planRel: `./${PROPOSAL_FILE}`, serve, ...(specRel ? { specRel } : {}) }, was = offerLines(c, true);
    for (const [name, lines] of [['imports', importsBefore(c)], ['offer', was], ['offer', earlierOffer(was)]] as const) written.add(wholeBlock(name, lines));
    for (const m of generatedSource(c).matchAll(BLOCKS)) {
      const lines = m[0].split('\n').slice(1, -1);
      written.add(wholeBlock(m[1]!, lines));
      if (m[1] === 'offer') written.add(wholeBlock('offer', earlierOffer(lines)));
    }
  }
  return written;
}
const BLOCKS = /^[ \t]*\/\/ herewide:generated:start (\w+)[^\r\n]*\r?\n[\s\S]*?^[ \t]*\/\/ herewide:generated:end \1[^\r\n]*$/gm;
/** The marker lines with nothing of anybody else's on them. */
const START = /^\s*\/\/ herewide:generated:start \w+: written by [^()]*\([^()]*\)\s*$/, END = /^\s*\/\/ herewide:generated:end \w+(?: \(as written: ([0-9a-f]{12})\))?\s*$/;

const listed = (t: string) => t.split(',').map((x) => x.trim()).filter(Boolean);
/** The name an entry of an import or of a destructuring gives here: b for `a as b` and `a: b`. */
const nameHere = (entry: string) => entry.split(/\s+as\s+|\s*:\s*/).pop()!;
/** The names a block of HereWide's own brings into the file. Only ever asked of its own text, whose few forms stand in generatedSource. */
const brings = (own: string[]): string[] => own.flatMap((l) => { const m = /^(?:import|(?:export )?const|type|function) (?:\{ ([^}]*) \}|(\w+))/.exec(l); return m ? listed(m[1] ?? m[2]!).map((x) => nameHere(x.replace('type ', ''))) : []; });
/** What the actions file exports for the server, as HereWide writes it: the names in its block "serve". */
export const servedNames = (source: string): string[] => [...source.matchAll(BLOCKS)].filter((m) => m[1] === 'serve').flatMap((m) => brings(m[0].split(/\r?\n/)));

/**
 * A block that was left exactly as it is. why: "changed" by hand since it was written; "lines", when it left no fingerprint and is not, as a whole, one that an
 * earlier version wrote; "marker": one of the two lines around it is gone, so nobody can say where it ends; "names" that would come or go with it and that your website may use. would: what this version writes there.
 */
export interface LeftBlock { name: string; why: 'changed' | 'lines' | 'names' | 'marker'; names: string[]; would: string[] }
/**
 * The marked blocks of `fresh` put into `existing`, everything else of `existing` kept. A block is written anew only when it is HereWide's own text as a whole:
 * what somebody changed is left, and what they removed is not put back.
 */
export function updateRegions(existing: string, fresh: string): { text: string; updated: string[]; missing: string[]; left: LeftBlock[] } {
  const blocks = new Map<string, string[]>();
  for (const m of fresh.matchAll(BLOCKS)) blocks.set(m[1]!, m[0].split(/\r?\n/));
  const nl = existing.includes('\r\n') ? '\r\n' : '\n', code = blankComments(existing), outside = existing.replace(BLOCKS, '');
  // The customers' import may stand below the block, after an import of the developer's own: it is not brought in twice.
  const below = outside.split(/\r?\n/).some((l) => /^\s*import\b.*\baccess\b/.test(l) && l.trimEnd().endsWith(CUSTOMERS_MARK));
  const found = new Map<string, { old: string; was: string[]; next: string; would: string[]; left?: LeftBlock }>();
  for (const m of existing.matchAll(BLOCKS)) {
    const name = m[1]!, now = blocks.get(name);
    if (!now || found.has(name)) continue;
    const lines = m[0].split(/\r?\n/), was = lines.slice(1, -1), end = END.exec(lines.at(-1)!);
    const would = now.slice(1, -1).filter((l) => !(below && l.startsWith('import ') && l.endsWith(CUSTOMERS_MARK)));
    // A block that stands inside a comment as a whole was switched off: not HereWide's to change either.
    const own = START.test(lines[0]!) && end && code.slice(m.index, m.index + m[0].length).trim()
      && (was.join('\n') === would.join('\n') || (end[1] ? end[1] === fingerprint(was, would) : earlierBlocks().has(wholeBlock(name, bare(was.map((l) => l.trimEnd()), would)))));
    found.set(name, { old: m[0], was, next: [now[0]!, ...would, now.at(-1)!].join(nl), would, ...(own ? {} : { left: { name, why: end && !end[1] ? 'lines' : 'changed', names: [], would } }) });
  }
  // A file that loads must still load. Left as well is a block that would bring in a name which somebody's code has already, take one away that is still used
  // (or that the server may import), or need one that a block left as it is does not bring in.
  const all = [...new Set([...blocks.values()].flatMap(brings))], word = (lines: string[], n: string) => new RegExp(`(?<![\\w$])${n}(?![\\w$])`).test(blankComments(lines.join('\n')));
  for (let again = true; again;) {
    again = false;
    for (const [name, b] of found) {
      if (b.left) continue;
      const others = [...found.values()].filter((x) => x !== b), had = brings(b.was), gives = brings(b.would);
      const theirs = [outside, ...others.flatMap((x) => (x.left ? x.was.filter((l) => !x.would.includes(l)) : []))], rest = [outside, ...others.flatMap((x) => (x.left ? x.was : x.would))];
      const names = [...gives.filter((n) => !had.includes(n) && word(theirs, n)), ...had.filter((n) => !gives.includes(n) && (name === 'serve' || word(rest, n))),
        ...all.filter((n) => !gives.includes(n) && word(b.would, n) && !word(b.was, n) && !word(rest, n))];
      if (names.length) { b.left = { name, why: 'names', names, would: b.would }; again = true; }
    }
  }
  const text = existing.replace(BLOCKS, (whole, name: string) => { const b = found.get(name); return b && !b.left && whole === b.old ? b.next : whole; });
  const away = [...blocks.keys()].filter((k) => !found.has(k)), half = away.filter((k) => new RegExp(`herewide:generated:(?:start|end) ${k}\\b`).test(existing));
  return { text, updated: [...found].filter(([, b]) => !b.left && b.next !== b.old).map(([n]) => n), missing: away.filter((k) => !half.includes(k)), left: [...[...found.values()].flatMap((b) => b.left ?? []), ...half.map((name): LeftBlock => ({ name, why: 'marker', names: [], would: blocks.get(name)!.slice(1, -1) }))] };
}

/* ------------------------------------------------------------------------------------------------ serving it: one line */

export const nextAppRoute = (imp: string) => `import { actions, hosts } from '${imp}';\n\nexport const { GET, POST } = actions.http('/api/actions', { hosts });\n`;
const WRITTEN = '// Written by `npx herewide actions init`: HereWide Actions at /api/actions (REST, MCP, WebMCP).\n';
/** The file that serves the actions, by framework: where it goes and what is in it. `imp`: how it imports the actions file. */
export function routeFile(kind: Exclude<FileKind, 'next-app' | 'next-pages'>, ts: boolean): { rel: string; text: (imp: string) => string; /** Nuxt's catch-all does not answer the folder's own address. */ also?: Array<{ rel: string; text: string }> } {
  const x = ts ? 'ts' : 'js';
  const arg = (type: string) => (ts ? `{ request }: { request: ${type} }` : '{ request }');
  const both = (imp: string, before = '') => `${WRITTEN}import { actions, hosts } from '${imp}';\n\n${before}const http = actions.http('/api/actions', { hosts });\nexport const GET = (${arg('Request')}) => http.GET(request);\nexport const POST = (${arg('Request')}) => http.POST(request);\n`;
  if (kind === 'sveltekit') return { rel: `src/routes/api/actions/[...path]/+server.${x}`, text: (imp) => both(imp) };
  if (kind === 'astro') return { rel: `src/pages/api/actions/[...path].${x}`, text: (imp) => both(imp, 'export const prerender = false; // answered by your server, not at build time\n') };
  return { rel: `server/routes/api/actions/[...path].${x}`, also: [{ rel: `server/routes/api/actions/index.${x}`, text: `${WRITTEN}export { default } from './[...path]';\n` }], text: (imp) => `${WRITTEN}import { actions, hosts } from '${imp}';\n\nconst { handler } = actions.http('/api/actions', { hosts });\nexport default defineEventHandler((event) => handler(toWebRequest(event)));\n` };
}
export const nextPagesRoute = (imp: string) => `// Written by \`npx herewide actions init\`: HereWide Actions below /api/actions (REST, MCP, WebMCP). The actions read their own body.\nimport { listener } from '${imp}';\n\nexport const config = { api: { bodyParser: false } };\nexport default listener;\n`;

export interface MountEdit { file: string; text: string; added: Array<{ line: number; text: string }> }
/** Whether the statement that ends on this line goes on in the next one that holds code. `code`: the file's lines with comments and texts blanked. */
const goesOn = (code: string[], at: number): boolean => {
  const next = code.slice(at + 1).find((l) => l.trim());
  return !/;\s*$/.test(code[at]!) && next !== undefined && /^\s*(?:[.([`,?:=<>&|^*/%+-]|!=|(?:in|instanceof|as|satisfies|else)\b)/.test(next);
};
/** The last line that is an import (or require) as a whole, before line `before`: read without comments and texts, where an old import may stand that never runs. -1: none. */
export function lastImport(source: string, before = Infinity): number {
  const code = blankComments(source, true).split('\n');
  let last = -1;
  code.forEach((l, i) => { if (i < before && (/^import\s.+from\s*['"].+['"];?\s*$/.test(l) || /^import\s*['"].+['"];?\s*$/.test(l) || /^(?:const|let|var)\s.+=\s*require\(['"].+['"]\)[\w.]*;?\s*$/.test(l)) && !goesOn(code, i)) last = i; });
  return last;
}

/** The server file with the actions served from it: one import and one line, each ending in the marker. null when there is no single safe place. */
export function mountEdit(source: string, m: Mount, specifier: string): MountEdit | null {
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  if (source.includes(MARK)) {
    // Already there. Lines an earlier version wrote for a framework that hands over by path knew only /api/actions: the one line that hands over is written
    // anew, with the names it uses, and the import gets the one name more. Whatever else that import brings in stays. Anything that is not plainly those two
    // lines was changed by hand since: no edit, and the developer is told the lines instead.
    if (!oldMount(source)) return null;
    const { lines: out, ends } = parted(source), own = out.map((l) => (l.trimEnd().endsWith(MARK) ? l.trimEnd().slice(0, -MARK.length).trimEnd() : null));
    const over = own.flatMap((l, i) => { if (l === null) return []; for (const o of OLD_HAND_OVER) { const r = o.was.exec(handed(l)); if (r) return [{ i, hand: r[2]!, text: `${/^\s*/.exec(l)![0]}${o.now.replace('APP', () => r[1]!).replace('HAND', () => r[2]!)} ${MARK}` }]; } return []; });
    if (over.length !== 1) return null;
    const { i: at, hand, text } = over[0]!, bare = (p: string) => p.replace(/\.[cm]?[jt]s$/, '');
    const imports = own.flatMap((l, i) => {
      const r = l === null ? null : /^(\s*import\s*)\{([^{}]*)\}(\s*from\s*['"]([^'"]+)['"];?)$/.exec(l) ?? /^(\s*(?:const|let|var)\s*)\{([^{}]*)\}(\s*=\s*require\(['"]([^'"]+)['"]\);?)$/.exec(l);
      if (!r || bare(r[4]!) !== bare(specifier)) return [];
      const names = listed(r[2]!), as = /require\(/.test(r[3]!) ? ': ' : ' as ';
      // Only plain names and names given another one; the handler of the line above is among them.
      const plain = names.every((n) => (as === ': ' ? /^[\w$]+(?:\s*:\s*[\w$]+)?$/ : /^[\w$]+(?:\s+as\s+[\w$]+)?$/).test(n));
      return plain && names.some((n) => nameHere(n) === hand) ? [{ i, names, as, before: r[1]!, after: r[3]! }] : [];
    });
    if (imports.length !== 1) return null;
    const imp = imports[0]!;
    if (out.some((l, i) => i !== imp.i && /\bherewideAnswers\b/.test(l))) return null; // the name is taken
    const added: MountEdit['added'] = [{ line: at + 1, text }];
    out[at] = text;
    const answers = imp.names.find((n) => nameHere(n) === 'herewideAnswers');
    if (answers === undefined) {
      out[imp.i] = `${imp.before}{ ${[...imp.names, `answers${imp.as}herewideAnswers`].join(', ')} }${imp.after} ${MARK}`;
      added.push({ line: imp.i + 1, text: out[imp.i]! });
    } else if (!/^answers\b/.test(answers)) return null;
    return { file: m.file, text: together(out, ends), added: added.sort((a, b) => a.line - b.line) };
  }
  const { lines, ends } = parted(source);
  const at = m.line - 1;
  const decl = lines[at];
  if (decl === undefined) return null;
  const code = blankComments(source, true).split('\n');
  const indent = /^[ \t]*/.exec(decl)![0];
  const imported = m.kind === 'hono' ? 'handler' : m.kind === 'node' ? 'withActions' : 'listener';
  const alias = m.kind === 'node' ? 'withActions' : 'herewideActions';
  // Koa, Fastify and Hono hand over by path, and ask the package which paths are its own.
  const byPath = m.kind === 'koa' || m.kind === 'fastify' || m.kind === 'hono';
  const importLine = m.module === 'cjs' ? `const { ${imported}${alias === imported ? '' : `: ${alias}`}${byPath ? ', answers: herewideAnswers' : ''} } = require('${specifier}'); ${MARK}` : `import { ${imported}${alias === imported ? '' : ` as ${alias}`}${byPath ? ', answers as herewideAnswers' : ''} } from '${specifier}'; ${MARK}`;
  // A name of the developer's own that this would declare a second time: the file would no longer load.
  if (new RegExp(`\\b(?:${alias}${byPath ? '|herewideAnswers' : ''})\\b`).test(source)) return null;
  const I = m.ident;
  let use: string | null = null;
  if (m.kind === 'express') use = `${I}.use(herewideActions); ${MARK}`;
  else if (m.kind === 'koa') use = `${I}.use((ctx, next) => (herewideAnswers(ctx.path) ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); ${MARK}`;
  else if (m.kind === 'fastify') use = `${I}.addHook('onRequest', (request, reply, done) => { if (!herewideAnswers(request.raw.url ?? '')) return done(); reply.hijack(); void herewideActions(request.raw, reply.raw); }); ${MARK}`;
  else if (m.kind === 'hono') use = `${I}.use((c, next) => (herewideAnswers(c.req.path) ? herewideActions(c.req.raw) : next())); ${MARK}`;
  const out = [...lines];
  // A line put in takes the line ending of the line above it: every line of yours keeps the bytes it has, also in a file with both kinds.
  const putIn = (at: number, text: string): void => {
    if (at > 0 && ends[at - 1] === '') { ends[at - 1] = nl; out.splice(at, 0, text); ends.splice(at, 0, ''); return; } // after a last line that had no ending
    out.splice(at, 0, text); ends.splice(at, 0, at > 0 ? ends[at - 1]! : ends[0] || nl);
  };
  const added: MountEdit['added'] = [];
  if (m.kind === 'node') {
    const re = new RegExp(`\\bcreateServer\\(\\s*${I.replace(/\$/g, '\\$')}\\s*\\)`);
    if (!re.test(code[at]!)) return null;
    out[at] = `${decl.replace(re, `createServer(withActions(${I}))`)} ${MARK}`;
    added.push({ line: at + 1, text: out[at]! });
  } else {
    // Straight after the app is made, before any body parser or route, when that statement ends on its line: not `new Hono()` with `.basePath('/v1')` below it.
    if (!/[;)]\s*$/.test(code[at]!) || goesOn(code, at)) return null;
    putIn(at + 1, `${indent}${use}`);
    added.push({ line: at + 2, text: `${indent}${use}` });
  }
  // The import after the file's last top-level import (or require), else at the top (after a shebang or 'use strict').
  let last = lastImport(source, at);
  if (last < 0) last = /^#!|^['"]use strict['"]/.test(out[0] ?? '') ? 0 : -1;
  putIn(last + 1, importLine);
  for (const a of added) if (a.line > last + 1) a.line++;
  added.unshift({ line: last + 2, text: importLine });
  return { file: m.file, text: together(out, ends), added };
}
/** A text as its lines and the line ending each has (none after the last), and back. */
function parted(source: string): { lines: string[]; ends: string[] } {
  const parts = source.split(/(\r?\n)/), lines: string[] = [], ends: string[] = [];
  for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]!); ends.push(parts[i + 1] ?? ''); }
  return { lines, ends };
}
const together = (lines: readonly string[], ends: readonly string[]): string => lines.map((l, i) => l + (ends[i] ?? '')).join('');

/**
 * Marked lines as a version before 0.3.0-preview.1 wrote them for Koa, Fastify or Hono: they handed over /api/actions and below, and never the documents at the
 * root of the website that tell an assistant how customers sign in (/.well-known/…), so no assistant could find the sign-in there.
 */
export function oldMount(source: string): boolean {
  return source.split(/\r?\n/).some((l) => l.trimEnd().endsWith(MARK) && (/ctx\.path(?: === '\/api\/actions'|\.startsWith\('\/api\/actions)/.test(l) || l.includes("['/api/actions', '/api/actions/*']") || /request\.raw\.url\?\.startsWith\('\/api\/actions'\)|\^\\\/api\\\/actions\(/.test(l)));
}

/** The server file without the marked lines: the inverse of mountEdit. One with a line that was split is left as it is. Pure. */
export function stripMount(source: string): string {
  const whole = joined(source, [MARK]); if (splitLines(whole, MARK).length) return source;
  // Every other line keeps the line ending it has (relined).
  return relined(whole, (l) => (!l.trimEnd().endsWith(MARK) ? l : WITH_ACTIONS.test(l) ? l.replace(WITH_ACTIONS, '$1').replace(/\s*\/\/ herewide:actions\s*$/, '') : null));
}

/** What the developer is told to add when there is no single safe place for it. */
export function manualMount(kind: ServerKind, specifier: string): string[] {
  const imp = (what: string) => `import { ${what} } from '${specifier}';`;
  switch (kind) {
    case 'express': return [imp('listener'), 'app.use(listener);   // right after const app = express(), before any body parser'];
    case 'koa': return [imp('listener, answers'), 'app.use((ctx, next) => (answers(ctx.path) ? ((ctx.respond = false), listener(ctx.req, ctx.res)) : next()));'];
    case 'fastify': return [imp('listener, answers'), "app.addHook('onRequest', (request, reply, done) => { if (!answers(request.raw.url ?? '')) return done(); reply.hijack(); void listener(request.raw, reply.raw); });"];
    case 'hono': return [imp('handler, answers'), 'app.use((c, next) => (answers(c.req.path) ? handler(c.req.raw) : next()));   // right after const app = new Hono()'];
    default: return [imp('withActions'), 'createServer(withActions(yourApp))   // yourApp: the (request, response) function your server has today'];
  }
}

/* ------------------------------------------------------------------------------------------------ the static check */

export interface Finding { level: 'problem' | 'todo' | 'note'; op?: string; message: string; /** Something still open that keeps the actions or assistants from working now, or that could not be checked: nothing is "ready" while it stands. */ holds?: true }
/** What the generated file asks of a plan before it offers anything (offerLines): without one of these the actions are off, whatever else is right. */
const OPERATION_NEEDS = ['method', 'path'] as const;
/** What an operation lacks of that, in words. null: nothing. */
export const operationLacks = (o: unknown): string | null => { if (!isObj(o)) return 'is not an operation ({ … })'; const none = OPERATION_NEEDS.filter((k) => typeof o[k] !== 'string'); return none.length ? `has no ${none.map((k) => `"${k}"`).join(' and no ')}` : null; };
/** Why the library refuses this address of your app, in its own words: asked of the library itself, with one operation made up here. null: it takes it. */
function addressRefused(baseUrl: string): string | null {
  try { fromOpenAPI({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: { '/x': { get: { operationId: 'x', summary: 'x', responses: { '2XX': { description: 'x' } } } } } }, { baseUrl, operations: { x: { access: 'public' } } }); return null; } catch (e) { return (e as Error).message.replace(/\.$/, ''); }
}
const DEFAULT_DESCRIPTION = /^(GET|HEAD|POST|PUT|PATCH|DELETE|ANY) \//;

/** Every operation that would be offered, checked before anything is served. `code`: the generated file's text; `spec`: the OpenAPI description, when it is the source. */
export function checkProposal(p: unknown, code: string | null, spec: unknown, env: NodeJS.ProcessEnv): { findings: Finding[]; offered: Array<[string, ProposedOp]>; hidden: Array<[string, ProposedOp]> } {
  const findings: Finding[] = [];
  code = code === null ? null : code.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n'); // comments say how, they are not code
  const problem = (message: string, op?: string) => findings.push({ level: 'problem', message, ...(op ? { op } : {}) });
  if (!isObj(p) || !isObj(p.operations)) { problem(`${PROPOSAL_FILE} is not a proposal (no "operations"). Run npx herewide actions init again.`); return { findings, offered: [], hidden: [] }; }
  const ops = Object.entries(p.operations as Record<string, ProposedOp>);
  const offered = ops.filter(([, o]) => isObj(o) && o.access != null);
  const hidden = ops.filter(([, o]) => isObj(o) && o.access == null);
  const source = isObj(p.source) ? p.source : {};
  // The same as the generated file asks, of every operation, offered or not.
  for (const [id, o] of ops) { const lacks = operationLacks(o); if (lacks) problem(`${lacks}, and with that all of your actions are off.`, id); }
  if (!p.source) problem(`${PROPOSAL_FILE} has no "source" ({ "routes": true }, or { "openapi": "./your-file.json" }), and without it all of your actions are off.`);
  if (typeof p.apiBaseUrl !== 'string') problem(`${PROPOSAL_FILE} has no "apiBaseUrl" (where your app answers, such as http://localhost:3000), and without it all of your actions are off.`);
  else if (offered.length) for (const [name, at] of [['"apiBaseUrl"', env.API_BASE_URL === undefined ? p.apiBaseUrl : null], ['API_BASE_URL', env.API_BASE_URL]] as const) { const no = at == null ? null : addressRefused(at); if (no) problem(`${name} is "${at}", which cannot be used (${no}), and with that all of your actions are off.`); }
  const specOps = new Map<string, Json>();
  if (typeof source.openapi === 'string') {
    if (!isObj(spec)) problem(`${source.openapi} (named in ${PROPOSAL_FILE}) could not be read as JSON.`);
    else for (const item of Object.values(isObj(spec.paths) ? spec.paths : {})) if (isObj(item)) for (const m of ['get', 'head', 'post', 'put', 'patch', 'delete']) { const o = item[m]; if (isObj(o) && typeof o.operationId === 'string') specOps.set(o.operationId, o); }
  }
  // Your own credential in the actions file (apiHeaders set to something): a route that reads who is signed in would then answer as you, not as the caller.
  const sent = apiHeadersIn(code);
  const ownCredential = sent.set;
  const names = new Map<string, string>();
  for (const [id, o] of offered) {
    const read = o.method === 'GET' || o.method === 'HEAD';
    if (!(ACCESS as readonly string[]).includes(String(o.access))) problem(`access "${String(o.access)}" is not one of ${ACCESS.join(', ')} (or null for nobody).`, id);
    if (o.method === 'ANY') problem('one handler takes every method here: say which method this is (method: "GET" for a read) before offering it.', id);
    if (o.missing) problem('this route is no longer in your code: give it access null, or remove the entry.', id);
    if (!o.risk && !read) problem('a change needs a risk: "write", or "purchase" with terms in code.', id);
    if (o.risk != null && !(RISKS as readonly string[]).includes(o.risk)) problem(`risk "${o.risk}" is not one of ${RISKS.join(', ')}.`, id);
    if (o.risk === 'read' && !read) problem(`${o.method} changes something, so it cannot be offered as a read: say "write" (or "purchase").`, id);
    if (o.risk === 'purchase' && !(code && new RegExp(`\\b${id}\\s*:\\s*\\{[\\s\\S]{0,600}?\\bterms\\s*:`).test(code))) problem(`a purchase needs terms (your own price) in code: add ${id}: { terms: … } to inCode in the actions file.`, id);
    // What the API protects is never offered beyond its own people without the developer's decision (exposeProtected), whatever the method or name.
    const sec = typeof source.openapi === 'string' && specOps.has(id) ? securityOf(spec, specOps.get(id)) : null;
    const signInRoute = typeof source.openapi !== 'string' && Array.isArray(o.sensitive) && o.sensitive.some(isSignInReason);
    if (o.exposeProtected !== undefined && typeof o.exposeProtected !== 'boolean') problem('exposeProtected is true or false (or left out).', id);
    if (o.exposeProtected !== true && !personOnly(o.access)) {
      if (sec?.state === 'required') problem(`your OpenAPI says it ${sec.text}, so it is not offered to ${o.access === 'public' ? 'everybody' : o.access}: give it "signed-in" (with apiHeaders sending that person's own credential), or set "exposeProtected": true once you have decided that ${o.access === 'public' ? 'everybody' : `every ${o.access}`} may see what your API protects.`, id);
      // Nothing declared: fromOpenAPI refuses one fixed credential for every caller, and so does check.
      else if ((sec?.state === 'none' || (typeof source.openapi !== 'string' && !signInRoute)) && sent.fixed && sent.credential) problem(`${sec ? 'your OpenAPI description declares no security' : 'nothing shows this route needs sign-in'}, and apiHeaders sends your own credential for everybody: set "exposeProtected": true if ${o.access === 'public' ? 'everybody' : `every ${o.access}`} may use your credential for it, or give it "signed-in" with apiHeaders as a function that sends that person's own credential.`, id);
      else if (signInRoute && ownCredential && o.access !== 'public') problem(`this route reads who is signed in, and apiHeaders sends your own credential: give it "signed-in", or set "exposeProtected": true once you have decided that every ${o.access} may see what your credential sees.`, id);
    }
    if (sec?.state === 'none' && sent.credential && !sent.fixed && o.exposeProtected !== true && !personOnly(o.access)) findings.push({ level: 'todo', op: id, message: 'your OpenAPI description declares no security: callers who are not signed in are sent without apiHeaders\' credential. If your API needs it for this and everybody may use it, set "exposeProtected": true.' });
    if (sec?.state === 'optional' && o.exposeProtected !== true && !personOnly(o.access)) findings.push({ level: 'note', op: id, message: `your OpenAPI says it ${sec.text}: callers who are not signed in are sent as an anonymous request, without apiHeaders' credential.` });
    if (o.access === 'signed-in' && (sec?.state === 'required' || signInRoute)) findings.push({ level: 'todo', op: id, message: 'your API answers for whoever is signed in: make apiHeaders a function, (context) => …, that sends this person\'s own credential (context.user), never one key for everybody.' });
    if (o.exposeProtected === true && (sec?.state === 'required' || sec?.state === 'optional' || signInRoute)) findings.push({ level: 'note', op: id, message: `offered to ${o.access === 'public' ? 'everybody' : o.access} although your API protects it (exposeProtected: your decision).` });
    if (o.access === 'public' && Array.isArray(o.sensitive) && o.sensitive.length) problem(`looks sensitive (${o.sensitive.join(', ')}), so not for everybody: give it "verified-agent" or "signed-in", or empty "sensitive" once you have checked the route.`, id);
    if (o.access === 'public' && !read && o.risk !== 'purchase') findings.push({ level: 'note', op: id, message: 'a change offered to everybody: the owner\'s rules for agents still apply to every call, and HereWide can ask for approval first.' });
    if (o.access === 'signed-in' && !(code && /\buser\s*[:(]/.test(code))) problem('signed-in needs your own sign-in check: add user: (request) => … to createActions (docs/actions.md, "Signed in").', id);
    if (o.access === 'signed-in') findings.push({ level: 'note', op: id, message: 'your route is called without the person\'s sign-in (an agent\'s credentials are never passed on): signed-in decides who may call it, the route still sees an anonymous request.' });
    if (typeof o.name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(o.name)) problem('name must be lowercase letters, digits and _ (such as get_products).', id);
    else if (names.has(o.name)) problem(`name ${o.name} is also used by ${names.get(o.name)}.`, id);
    else names.set(o.name, id);
    if (typeof source.openapi === 'string') {
      if (isObj(spec) && !specOps.has(id)) problem(`${id} is not an operationId in ${source.openapi}.`, id);
      const says = (x: unknown) => typeof x === 'string' && x.trim() !== '', op = specOps.get(id);
      if (op && !says(o.description) && !says(op.summary) && !says(op.description)) problem(`needs a description: neither ${source.openapi} nor ${PROPOSAL_FILE} says what it does, and the actions do not start with it offered. Write "summary" there or "description" here.`, id);
    } else {
      if (typeof o.description !== 'string' || !o.description.trim()) problem('needs a description: what it does, in a sentence (agents read it to decide when to use it).', id);
      else if (DEFAULT_DESCRIPTION.test(o.description)) findings.push({ level: 'todo', op: id, message: `the description is only "${o.description}": say what it does, so agents use it at the right moment.` });
      if (o.input !== undefined && !isObj(o.input)) problem('input is an object of fields ({ "q": { "type": "string" } }).', id);
      for (const [k, s] of Object.entries(isObj(o.input) ? o.input : {})) {
        if (!/^[A-Za-z_][\w-]{0,63}$/.test(k)) problem(`input field "${k}" is not a plain name.`, id);
        if (!isObj(s) || (s.type === undefined && s.enum === undefined && s.const === undefined)) problem(`input field "${k}" needs a type ({ "type": "string" }).`, id);
        else if (read && !['string', 'integer', 'number', 'boolean', 'array'].includes(String(s.type)) && s.enum === undefined) problem(`input field "${k}" of a read is a query field: text, a number, true or false, or a list of them.`, id);
      }
      if (o.note) findings.push({ level: 'todo', op: id, message: o.note });
    }
  }
  for (const [id, o] of hidden) if (typeof o.review === 'string' && !o.missing) findings.push({ level: 'todo', op: id, message: `${o.review} Remove "review" once you have decided.` });
  if (code !== null) {
    if (!/fromOpenAPI\(spec/.test(code)) problem('the actions file has no herewide:generated offer block, so the proposal is not read: run npx herewide actions init again.');
    const standalone = /^\s*standalone:\s*true/m.test(code);
    if (!standalone && !(env.HEREWIDE_PROJECT_KEY && env.HEREWIDE_API_KEY)) findings.push({ level: 'todo', holds: true, message: 'HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY: set both on your server (the actions file says it runs with HereWide: without them ' + (startsAnyway(code) ? 'the actions are off, and your website works as before).' : 'your website does not start. npx herewide actions init brings that file up to date, so that it does).') });
    if (standalone) findings.push({ level: 'note', message: 'Runs on its own (standalone): nothing is sent to HereWide. To see every call there: npx herewide actions connect' });
  }
  if (!env.SITE_HOSTS) findings.push({ level: env.NODE_ENV === 'production' ? 'problem' : 'todo', message: 'SITE_HOSTS: set it on your production server to your site\'s names (shop.example,www.shop.example), so a request for any other name is refused.' });
  if (offered.length && !env.API_BASE_URL) findings.push({ level: env.NODE_ENV === 'production' ? 'todo' : 'note', message: `API_BASE_URL: where your app answers, as the server itself reaches it (now ${typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : 'not set'}). Set it in production if the port or address differs.` });
  return { findings, offered, hidden };
}
export type { DiscoveredRoute, Discovery, Mount, ServerKind as DiscoveredKind };
