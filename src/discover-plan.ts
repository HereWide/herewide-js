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
import type { OperationSecurity } from './actions/openapi-security';
import { isCredentialHeader, personOnly, securityOf } from './actions/openapi-security';
import { businessLines, type GuessedBusiness } from './business-name';
import { isSignInReason, type FileKind, type DiscoveredRoute, type Discovery, type Mount, type ServerKind } from './discover-actions';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export const PROPOSAL_FILE = 'herewide.actions.json';
export const MARK = '// herewide:actions';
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

export function proposalFrom(d: Discovery, o: { generated: Proposal['generated']; apiBaseUrl: string; openapi?: { file: string; ops: Array<{ id: string; method: string; path: string; summary: string; security?: OperationSecurity }> }; sensitive: (method: string, path: string, file: string) => string[]; /** What apiHeaders sends today (apiHeadersIn), when the actions file exists. */ apiHeaders?: { fixed: boolean; credential: boolean } }): Proposal {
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
      operations[op.id] = { method: op.method, path: op.path, from: o.openapi.file, access: read && open && !keyed && !sensitive.length ? 'public' : null, risk: read ? 'read' : 'write', name: snakeName(op.id), ...(sensitive.length ? { sensitive } : {}), ...(op.security?.text ? { security: op.security.text } : {}), ...(read && open && keyed && !sensitive.length ? { review: FIXED_KEY } : {}) };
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
function opFromRoute(r: DiscoveredRoute, id: string): ProposedOp {
  const read = r.kind === 'read';
  const fields = (read ? r.query : r.body) ?? [];
  const names = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  return {
    method: r.method, path: r.path, from: `${r.file}:${r.line}`,
    access: read && !r.sensitive.length && !r.note ? 'public' : null,
    risk: r.kind === 'read' ? 'read' : r.kind === 'change' ? 'write' : null,
    name: snakeName(id),
    description: r.comment ?? `${r.method} ${r.path}`,
    input: Object.fromEntries(fields.filter((f) => !names.includes(f)).map((f) => [f, guess(f)])),
    ...(r.sensitive.length ? { sensitive: r.sensitive } : {}),
    ...(r.note ? { note: r.note } : {}),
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
  /** CommonJS TypeScript (no import.meta): the proposal is read from the folder the server starts in. */
  cjs: boolean;
  /** The proposal, relative to the generated file. */
  planRel: string;
  /** The OpenAPI description, relative to the generated file (Next.js imports it). */
  specRel?: string;
  serve: ServeKind;
}
const block = (name: string, lines: string[]) => [`// herewide:generated:start ${name}: written by \`npx herewide actions init\`, which re-writes it (your changes belong in ${PROPOSAL_FILE} or outside these lines)`, ...lines, `// herewide:generated:end ${name}`];

export function generatedSource(c: SourceContext): string {
  const t = (ts: string, js = '') => (c.ts ? ts : js);
  const L: string[] = [];
  L.push('// HereWide Actions: what AI agents may do on this site, and who may do it. Written by `npx herewide actions init`.');
  L.push(`// Which of your routes are offered, and to whom, is in ${PROPOSAL_FILE}: nothing is offered until an operation there has an access.`);
  L.push('// This file is yours outside the blocks marked herewide:generated. Before you ship: npx herewide actions check');
  L.push(...block('imports', [
    `import { createActions, fromOpenAPI${t(', type OpenApiOperation')} } from 'herewide/actions';`,
    ...(c.next ? [`import planFile from '${c.planRel}';`, ...(c.specRel ? [`import specFile from '${c.specRel}';`] : [])] : [`import { readFileSync } from 'node:fs';`]),
  ]));
  L.push('');
  L.push('export const actions = createActions({');
  L.push(...businessLines(c.business ?? null));
  L.push('  // Nothing is sent anywhere. To see every call in HereWide and change the rules there without a release: remove this line and set');
  L.push('  // HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY on your server. (Said on purpose: a missing key never switches the rules off.)');
  L.push('  standalone: true,');
  L.push('  // One line per call while you develop: which way in, which agent, which action, the outcome, how long.');
  L.push(`  onEvent: (e${t(": import('herewide/actions').ActionEvent")}) => { if (process.env.NODE_ENV !== 'production') console.log(\`[actions] \${e.via} · \${e.agent ?? 'unnamed agent'} (\${e.identity}) · \${e.action} · \${e.status}\${e.reason ? \` (\${e.reason})\` : ''} · \${Math.round(e.ms)} ms\`); },`);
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
  const offer: string[] = [];
  if (c.ts) offer.push("type Op = { method: string; path: string; access?: 'public' | 'verified-agent' | 'signed-in' | null; risk?: 'read' | 'write' | 'purchase' | null; name?: string; description?: string; input?: Record<string, Record<string, unknown>>; required?: string[]; exposeProtected?: boolean; sensitive?: string[] };");
  if (c.next) offer.push(`const plan = planFile${t(' as unknown as { apiBaseUrl: string; source: { openapi?: string }; operations: Record<string, Op> }')};`);
  else if (c.cjs) offer.push(`const plan${t(': { apiBaseUrl: string; source: { openapi?: string }; operations: Record<string, Op> }')} = JSON.parse(readFileSync(require('node:path').join(process.cwd(), '${PROPOSAL_FILE}'), 'utf8'));   // from the folder the server starts in`);
  else offer.push(`const planUrl = new URL('${c.planRel}', import.meta.url);`, `const plan${t(': { apiBaseUrl: string; source: { openapi?: string }; operations: Record<string, Op> }')} = JSON.parse(readFileSync(planUrl, 'utf8'));`);
  offer.push('const offered = Object.entries(plan.operations).filter(([, o]) => o.access);');
  offer.push('if (offered.length) {');
  const spec = c.next ? 'specFile' : c.cjs ? "JSON.parse(readFileSync(require('node:path').join(process.cwd(), plan.source.openapi), 'utf8'))" : "JSON.parse(readFileSync(new URL(plan.source.openapi, planUrl), 'utf8'))";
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
  offer.push('}');
  L.push(...block('offer', offer));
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

function serveLines(kind: ServeKind): string[] {
  switch (kind) {
    case 'next-app': case 'sveltekit': case 'nuxt': case 'astro': return []; // the route file serves it
    case 'hono': return ["// Hono: app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => handler(c.req.raw))", "export const { handler } = actions.http('/api/actions', { hosts });"];
    case 'node': return ["// node:http: createServer(withActions(yourApp)) answers below /api/actions and hands everything else to your app.", "export const { listener } = actions.http('/api/actions', { hosts });", 'export const withActions = (app) => (q, a) => listener(q, a, () => app(q, a));'];
    default: return ["// Express: app.use(listener). Koa: ctx.req and ctx.res. Fastify: request.raw and reply.raw. Anything else below /api/actions goes on to your app.", "export const { listener } = actions.http('/api/actions', { hosts });"];
  }
}
/** TypeScript for the node:http helper. */
export const typedNode = (s: string) => s.replace('export const withActions = (app) => (q, a) => listener(q, a, () => app(q, a));', "export const withActions = (app: (q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse) => unknown) => (q: import('node:http').IncomingMessage, a: import('node:http').ServerResponse) => listener(q, a, () => { void app(q, a); });");

/** The marked blocks of `fresh` put into `existing`, everything else of `existing` kept. Blocks the developer removed are not put back. */
export function updateRegions(existing: string, fresh: string): { text: string; updated: string[]; missing: string[] } {
  const re = /^[ \t]*\/\/ herewide:generated:start (\w+)[^\r\n]*\r?\n[\s\S]*?^[ \t]*\/\/ herewide:generated:end \1[^\r\n]*$/gm;
  const blocks = new Map<string, string>();
  for (const m of fresh.matchAll(re)) blocks.set(m[1]!, m[0]);
  const updated: string[] = [];
  const seen = new Set<string>();
  const nl = existing.includes('\r\n') ? '\r\n' : '\n';
  const text = existing.replace(re, (whole, name: string) => {
    seen.add(name);
    const now = blocks.get(name);
    if (now === undefined) return whole;
    const next = now.replace(/\r?\n/g, nl);
    if (next !== whole) updated.push(name);
    return next;
  });
  return { text, updated, missing: [...blocks.keys()].filter((k) => !seen.has(k)) };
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
/** The server file with the actions served from it: one import and one line, each ending in the marker. null when there is no single safe place. */
export function mountEdit(source: string, m: Mount, specifier: string): MountEdit | null {
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  if (lines.some((l) => l.includes(MARK))) return null; // already there
  const at = m.line - 1;
  const decl = lines[at];
  if (decl === undefined) return null;
  const indent = /^[ \t]*/.exec(decl)![0];
  const imported = m.kind === 'hono' ? 'handler' : m.kind === 'node' ? 'withActions' : 'listener';
  const alias = m.kind === 'node' ? 'withActions' : 'herewideActions';
  const importLine = m.module === 'cjs' ? `const { ${imported}${alias === imported ? '' : `: ${alias}`} } = require('${specifier}'); ${MARK}` : `import { ${imported}${alias === imported ? '' : ` as ${alias}`} } from '${specifier}'; ${MARK}`;
  const I = m.ident;
  let use: string | null = null;
  if (m.kind === 'express') use = `${I}.use(herewideActions); ${MARK}`;
  else if (m.kind === 'koa') use = `${I}.use((ctx, next) => (ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/') ? ((ctx.respond = false), herewideActions(ctx.req, ctx.res)) : next())); ${MARK}`;
  else if (m.kind === 'fastify') use = `${I}.addHook('onRequest', (request, reply, done) => { if (!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')) return done(); reply.hijack(); void herewideActions(request.raw, reply.raw); }); ${MARK}`;
  else if (m.kind === 'hono') use = `${I}.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => herewideActions(c.req.raw)); ${MARK}`;
  const out = [...lines];
  const added: MountEdit['added'] = [];
  if (m.kind === 'node') {
    const re = new RegExp(`\\bcreateServer\\(\\s*${I.replace(/\$/g, '\\$')}\\s*\\)`);
    if (!re.test(decl)) return null;
    out[at] = `${decl.replace(re, `createServer(withActions(${I}))`)} ${MARK}`;
    added.push({ line: at + 1, text: out[at]! });
  } else {
    // Straight after the app is made, before any body parser or route, when that statement ends on its line.
    if (!/[;)]\s*(\/\/.*)?$/.test(decl)) return null;
    out.splice(at + 1, 0, `${indent}${use}`);
    added.push({ line: at + 2, text: `${indent}${use}` });
  }
  // The import after the file's last top-level import (or require), else at the top (after a shebang or 'use strict').
  let last = -1;
  out.forEach((l, i) => { if (i < at && (/^import\s.+from\s+['"].+['"];?\s*$/.test(l) || /^import\s+['"].+['"];?\s*$/.test(l) || /^(const|let|var)\s.+=\s*require\(['"].+['"]\)[\w.]*;?\s*$/.test(l))) last = i; });
  if (last < 0) last = /^#!|^['"]use strict['"]/.test(out[0] ?? '') ? 0 : -1;
  out.splice(last + 1, 0, importLine);
  for (const a of added) if (a.line > last + 1) a.line++;
  added.unshift({ line: last + 2, text: importLine });
  return { file: m.file, text: out.join(nl), added };
}

/** The server file without the marked lines: the inverse of mountEdit. Pure. */
export function stripMount(source: string): string {
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const kept: string[] = [];
  for (const l of source.split(/\r?\n/)) {
    if (!l.trimEnd().endsWith(MARK)) { kept.push(l); continue; }
    if (/withActions\(/.test(l) && !/^\s*(import|const|let|var)\s/.test(l)) kept.push(l.replace(/withActions\(\s*([A-Za-z_$][\w$]*)\s*\)/, '$1').replace(/\s*\/\/ herewide:actions\s*$/, ''));
  }
  return kept.join(nl);
}

/** What the developer is told to add when there is no single safe place for it. */
export function manualMount(kind: ServerKind, specifier: string): string[] {
  const imp = (what: string) => `import { ${what} } from '${specifier}';`;
  switch (kind) {
    case 'express': return [imp('listener'), 'app.use(listener);   // right after const app = express(), before any body parser'];
    case 'koa': return [imp('listener'), "app.use((ctx, next) => (ctx.path.startsWith('/api/actions') ? ((ctx.respond = false), listener(ctx.req, ctx.res)) : next()));"];
    case 'fastify': return [imp('listener'), "app.addHook('onRequest', (request, reply, done) => { if (!request.raw.url?.startsWith('/api/actions')) return done(); reply.hijack(); void listener(request.raw, reply.raw); });"];
    case 'hono': return [imp('handler'), "app.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => handler(c.req.raw));"];
    default: return [imp('withActions'), 'createServer(withActions(yourApp))   // yourApp: the (request, response) function your server has today'];
  }
}

/* ------------------------------------------------------------------------------------------------ the static check */

export interface Finding { level: 'problem' | 'todo' | 'note'; op?: string; message: string }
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
    if (!standalone && !(env.HEREWIDE_PROJECT_KEY && env.HEREWIDE_API_KEY)) findings.push({ level: 'todo', message: 'HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY: set both on your server (the actions file says it runs with HereWide, so it will not start without them).' });
    if (standalone) findings.push({ level: 'note', message: 'Runs on its own (standalone): nothing is sent to HereWide. To see every call there, remove standalone: true and set HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY.' });
  }
  if (!env.SITE_HOSTS) findings.push({ level: env.NODE_ENV === 'production' ? 'problem' : 'todo', message: 'SITE_HOSTS: set it on your production server to your site\'s names (shop.example,www.shop.example), so a request for any other name is refused.' });
  if (offered.length && !env.API_BASE_URL) findings.push({ level: env.NODE_ENV === 'production' ? 'todo' : 'note', message: `API_BASE_URL: where your app answers, as the server itself reaches it (now ${typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : 'not set'}). Set it in production if the port or address differs.` });
  return { findings, offered, hidden };
}
export type { DiscoveredRoute, Discovery, Mount, ServerKind as DiscoveredKind };
