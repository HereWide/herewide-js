/**
 * `herewide actions init` and `herewide actions try`: from a fresh project to an operation AI agents can use, and proof that it works, without reading
 * the documentation first.
 *
 *   npx herewide actions init [--from openapi.json] [--dir .] [--dry-run] [--force]
 *     Writes the actions file (and, in a Next.js App Router project, its route). With --from, the operations of your API's OpenAPI description (JSON) are
 *     named in it: a read anybody may already call is offered to everybody; what your API protects, what looks sensitive and every change, to nobody until
 *     you decide. Nothing is sent anywhere.
 *   npx herewide actions try <address of your actions, e.g. http://localhost:3000/api/actions>
 *     Asks your running server what each way in (REST, OpenAPI, MCP, WebMCP, UCP) offers, calls one read action the way an AI agent would, and says what
 *     was recorded. Reads only: it never calls an action that changes something.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { securityOf, type OperationSecurity } from './actions/openapi-security';

type Out = (line: string) => void;
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

export interface InitOptions { dir: string; from?: string; dryRun?: boolean; force?: boolean }
interface Op { id: string; method: string; path: string; summary: string; security?: OperationSecurity }

/** Words in a path that say a read is about a person or the business itself: never suggested for everybody. */
const SENSITIVE: Array<[RegExp, string]> = [
  [/^(admins?|staff|internal|debug|ops|operators?|backoffice|superuser|sudo)$/, 'admin'],
  [/^(auth|authenticate|authorize|login|logout|sign|signin|signup|sessions?|tokens?|oauth|sso|callback|verify|verification|otp|2fa|mfa|register)$/, 'sign-in'],
  [/^(passwords?|passwd|reset|secrets?|credentials?|keys?|apikeys?)$/, 'password or key'],
  [/^(pay|payments?|checkout|charges?|billing|invoices?|stripe|cards?|payouts?|wallets?|subscriptions?)$/, 'payment'],
  [/^(refunds?|chargebacks?|cancel|cancellations?)$/, 'refund'],
  [/^(delete|remove|destroy|purge|wipe)$/, 'delete'],
  [/^(users?|accounts?|profiles?|customers?|members?|me|people|persons?|addresses|orders?|bookings?|reservations?|messages?|inbox)$/, 'personal data'],
  [/^(exports?|downloads?|backups?|dump|reports?)$/, 'export'],
  [/^(webhooks?|hooks?|cron|jobs?|queues?|tasks?|workers?)$/, 'webhook'],
  [/^(uploads?|imports?|files?)$/, 'upload'],
];
const sensitiveWords = (method: string, path: string): string[] => {
  const words = path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const found = new Set<string>();
  for (const w of words) for (const [re, label] of SENSITIVE) if (re.test(w)) found.add(label);
  if (method === 'DELETE') found.add('delete');
  return [...found];
};
const protectedBy = (op: Op): string => (op.security?.state === 'required' ? op.security.text : '');
const offeredToAll = (op: Op): boolean => op.method === 'GET' && !protectedBy(op) && !sensitiveWords(op.method, op.path).length;

/** The operations of an OpenAPI description (JSON), in order. Those without an operationId are counted, not offered: they cannot be named. */
export function operationsOf(spec: unknown): { ops: Op[]; unnamed: number } {
  if (!isObj(spec) || !isObj(spec.paths) || typeof (spec.openapi ?? spec.swagger) !== 'string') throw new Error('This is not an OpenAPI description (no "openapi" and "paths").');
  if (!String(spec.openapi ?? '').startsWith('3.')) throw new Error('Only OpenAPI 3.0 and 3.1 descriptions can be imported.');
  const ops: Op[] = []; let unnamed = 0;
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!isObj(item)) continue;
    for (const m of METHODS) {
      const op = item[m];
      if (!isObj(op)) continue;
      if (typeof op.operationId !== 'string' || !/^[A-Za-z][\w.-]{0,99}$/.test(op.operationId)) { unnamed++; continue; }
      ops.push({ id: op.operationId, method: m.toUpperCase(), path, summary: String(op.summary ?? op.description ?? '').split('\n')[0]!.slice(0, 100), security: securityOf(spec, op) });
    }
  }
  return { ops, unnamed };
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().replace(/^(\d)/, 'op_$1').slice(0, 60) || 'operation';

/** The actions file's text. `ts`: TypeScript; `specPath`: the description, relative to the file. */
export function actionsSource(o: { ts: boolean; next: boolean; spec?: { relPath: string; ops: Op[] } }): string {
  const L: string[] = [];
  L.push(`// HereWide Actions: what AI agents may do on this site, and who may do it. Written by \`npx herewide actions init\`; it is yours to change.`);
  L.push(`// Every action here is offered over REST, MCP and WebMCP (browser agents) from one route, with the same rules. Docs: https://github.com/HereWide/herewide-js/blob/main/docs/actions.md`);
  L.push(`import { createActions${o.spec ? ', fromOpenAPI' : ''} } from 'herewide/actions';`);
  if (o.spec) L.push(o.ts ? `import { readFileSync } from 'node:fs';` : `import { readFileSync } from 'node:fs';`);
  L.push('');
  L.push(`export const actions = createActions({`);
  L.push(`  // Nothing is sent anywhere. To see every call in HereWide and change the rules there without a release: remove this line and set`);
  L.push(`  // HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY on your server. (Said on purpose: a missing key never switches the rules off.)`);
  L.push(`  standalone: true,`);
  L.push(`  // One line per call while you develop: which way in, which agent, which action, the outcome, how long.`);
  L.push(`  onEvent: (e${o.ts ? ": import('herewide/actions').ActionEvent" : ''}) => { if (process.env.NODE_ENV !== 'production') console.log(\`[actions] \${e.via} · \${e.agent ?? 'unnamed agent'} (\${e.identity}) · \${e.action} · \${e.status}\${e.reason ? \` (\${e.reason})\` : ''} · \${Math.round(e.ms)} ms\`); },`);
  L.push(`});`);
  L.push('');
  if (o.spec) {
    L.push(`// Your existing API, from its OpenAPI description. Only the operations named below are offered, and only to whom their access says.`);
    L.push(`//   access: 'public'          anybody, including any AI agent`);
    L.push(`//   access: 'verified-agent'  an agent that proves who it is with a signed request`);
    L.push(`//   access: 'signed-in'       one of your own signed-in customers (give createActions a user() check)`);
    L.push(`//   no access                 nobody from outside: only your own code (actions.call)`);
    L.push(`// A change (anything but GET) also needs a risk: 'write', or 'purchase' with terms (your price, never the agent's).`);
    L.push(`const api = fromOpenAPI(JSON.parse(readFileSync(new URL('${o.spec.relPath.replace(/\\/g, '/')}', import.meta.url), 'utf8')), {`);
    L.push(`  baseUrl: process.env.API_BASE_URL ?? 'http://localhost:3000',   // where your API answers; the description's own servers are never used`);
    L.push(`  // headers: (context) => …,   // your API's credential (an agent's is never passed on). For what your API protects, the signed-in person's own: context.user`);
    L.push(`  operations: {`);
    for (const op of o.spec.ops) {
      const read = op.method === 'GET';
      const note = `// ${op.method} ${op.path}${op.summary ? `: ${op.summary}` : ''}`.slice(0, 140);
      const key = /^[A-Za-z_$][\w$]*$/.test(op.id) ? op.id : JSON.stringify(op.id);
      // Found is not offered: a read is offered to everybody only when the description lets anybody call it and nothing in its path looks sensitive.
      if (offeredToAll(op)) L.push(`    ${key}: { access: 'public', name: '${snake(op.id)}' },   ${note}`);
      else if (read) L.push(`    ${key}: { name: '${snake(op.id)}' /* , access: 'signed-in' */ },   ${note.slice(0, 80)} (${protectedBy(op) ? `${protectedBy(op)} in your OpenAPI` : `looks sensitive: ${sensitiveWords(op.method, op.path).join(', ')}`}: your decision)`);
      else L.push(`    ${key}: { name: '${snake(op.id)}' /* , access: 'verified-agent', risk: 'write' */ },   ${note}`);
    }
    L.push(`  },`);
    L.push(`});`);
    L.push(`for (const d of api.definitions) actions.define(d);`);
  } else {
    L.push(`// One action to start with. Replace its run() with a call to your own code: your database, your booking system, your shop.`);
    L.push(`actions.define({`);
    L.push(`  name: 'opening_hours',`);
    L.push(`  title: 'Opening hours',`);
    L.push(`  description: 'When the business is open, day by day.',   // how an agent knows when to use it`);
    L.push(`  risk: 'read',`);
    L.push(`  access: 'public',`);
    L.push(`  input: { day: { type: 'string', enum: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] } },`);
    L.push(`  run: async (${o.ts ? '{ day }: { day: string }' : '{ day }'}) => ({ result: { day, open: day === 'sunday' ? null : '09:00', close: day === 'sunday' ? null : '17:30' } }),`);
    L.push(`});`);
    L.push('');
    L.push(`// A booking, once you are ready (see docs/actions.md, "Define an action"): risk 'purchase', terms with your own price, and run() returning your reference.`);
  }
  L.push('');
  L.push(`// The names your site answers to, e.g. SITE_HOSTS=shop.example,www.shop.example. A browser request for any other name is then refused (DNS rebinding).`);
  L.push(`// Not set: in development (NODE_ENV=development) only this computer's names are answered to browsers; elsewhere every name is.`);
  L.push(`export const hosts = process.env.SITE_HOSTS?.split(',').map((h) => h.trim()).filter(Boolean);`);
  L.push('');
  if (o.next) L.push(`// The route is app/api/actions/[[...path]]/route: export const { GET, POST } = actions.http('/api/actions', { hosts });`);
  else {
    L.push(`// For a Node.js server (http, Express, Fastify's raw handler): \`listener\` answers everything below /api/actions.`);
    L.push(`//   Express: app.use(listener)          node:http: createServer((q, a) => q.url.startsWith('/api/actions') ? listener(q, a) : yourApp(q, a))`);
    L.push(`const { handler } = actions.http('/api/actions', { hosts });`);
    L.push(o.ts
      ? `export async function listener(q: import('node:http').IncomingMessage & { originalUrl?: string }, a: import('node:http').ServerResponse, next?: () => void): Promise<void> {`
      : `export async function listener(q, a, next) {`);
    L.push(`  const url = q.originalUrl ?? q.url ?? '/';`);
    L.push(`  if (!url.startsWith('/api/actions')) { if (next) return next(); a.statusCode = 404; a.end(); return; }`);
    L.push(`  const chunks${o.ts ? ': Buffer[]' : ''} = [];`);
    L.push(`  for await (const c of q) chunks.push(c${o.ts ? ' as Buffer' : ''});`);
    L.push(`  const r = await handler(new Request(\`http://\${q.headers.host ?? 'localhost'}\${url}\`, { method: q.method, headers: q.headers${o.ts ? ' as Record<string, string>' : ''}, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));`);
    L.push(`  a.writeHead(r.status, Object.fromEntries(r.headers));`);
    L.push(`  a.end(Buffer.from(await r.arrayBuffer()));`);
    L.push(`}`);
  }
  return `${L.join('\n')}\n`;
}

/** `herewide actions init`. */
export async function actionsInit(o: InitOptions, out: Out): Promise<number> {
  const dir = resolve(o.dir);
  let pkg: Json = {};
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Json; } catch { /* no package.json */ }
  const deps = { ...(isObj(pkg.dependencies) ? pkg.dependencies : {}), ...(isObj(pkg.devDependencies) ? pkg.devDependencies : {}) };
  const appDir = ['src/app', 'app'].find((d) => existsSync(join(dir, d)));
  const next = 'next' in deps && appDir !== undefined;
  const ts = existsSync(join(dir, 'tsconfig.json'));
  if (!existsSync(join(dir, 'package.json'))) { out(`No package.json in ${dir}. Run this in your project's folder (or npm init -y first).`); return 2; }

  let spec: { relPath: string; ops: Op[] } | undefined;
  const base = next && appDir === 'src/app' ? join(dir, 'src') : dir;
  const file = join(base, `herewide-actions.${ts ? 'ts' : 'mjs'}`);
  if (o.from) {
    const from = resolve(dir, o.from);
    if (/^https?:/i.test(o.from)) { out('--from takes a file in this project (JSON). Save the description first, so what is offered stays in your code.'); return 2; }
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(from, 'utf8')); } catch (e) { out(`Could not read ${o.from} as JSON${/\.ya?ml$/i.test(o.from) ? ' (YAML: convert it to JSON first)' : ''}: ${(e as Error).message}`); return 2; }
    let found;
    try { found = operationsOf(parsed); } catch (e) { out((e as Error).message); return 2; }
    if (!found.ops.length) { out(`No operation in ${o.from} has an operationId, so none can be named. Add operationIds and run this again.`); return 2; }
    let rel = relative(dirname(file), from).replace(/\\/g, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    spec = { relPath: rel, ops: found.ops };
    out(`${o.from}: ${found.ops.length} operation(s)${found.unnamed ? ` (${found.unnamed} without an operationId left out)` : ''}. Reads anybody may already call are offered to everybody; everything else to nobody until you decide.`);
    const decide = found.ops.filter((op) => op.method === 'GET' && !offeredToAll(op));
    if (decide.length) out(`Need your decision: ${decide.slice(0, 8).map((op) => `${op.method} ${op.path} (${protectedBy(op) || `looks sensitive: ${sensitiveWords(op.method, op.path).join(', ')}`})`).join('; ')}${decide.length > 8 ? ' …' : ''}.`);
  }
  const files: Array<{ path: string; text: string }> = [{ path: file, text: actionsSource({ ts, next, spec }) }];
  if (next) {
    const route = join(dir, appDir!, 'api/actions/[[...path]]', `route.${ts ? 'ts' : 'js'}`);
    let imp = relative(dirname(route), file).replace(/\\/g, '/').replace(/\.(ts|mjs)$/, ts ? '' : '.mjs');
    if (!imp.startsWith('.')) imp = `./${imp}`;
    files.push({ path: route, text: `import { actions, hosts } from '${imp}';\n\nexport const { GET, POST } = actions.http('/api/actions', { hosts });\n` });
  }
  const taken = files.filter((f) => existsSync(f.path));
  if (taken.length && !o.force) { out(`Already there: ${taken.map((f) => relative(dir, f.path)).join(', ')}. Nothing was written (--force replaces them).`); return 1; }
  if (!('herewide' in deps)) out(`Note: herewide is not in package.json yet. Run: npm install herewide`);
  for (const f of files) {
    out(`${o.dryRun ? 'would write' : 'wrote'} ${relative(dir, f.path)}`);
    if (!o.dryRun) { mkdirSync(dirname(f.path), { recursive: true }); writeFileSync(f.path, f.text); }
  }
  out('');
  out('Next:');
  if (next) out('  1. Start your site as usual (npm run dev).');
  if (spec && next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  else out(`  1. Serve it: add \`listener\` from ${relative(dir, file)} to your server (the file says how), then start it.`);
  if (spec && !next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  out('  2. npx herewide actions try http://localhost:3000/api/actions   (your address): what AI agents see, and one call the way they make it.');
  out('  3. To see every call in HereWide and set rules without a release: the file says how (two keys on your server).');
  return o.dryRun ? 0 : 0;
}

/** `herewide actions try <address>`. */
export async function actionsTry(address: string | undefined, out: Out, fetcher: typeof fetch = fetch): Promise<number> {
  if (!address || !/^https?:\/\//.test(address)) { out('Usage: herewide actions try <address of your actions, e.g. http://localhost:3000/api/actions>'); return 2; }
  const base = address.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown } | null> => {
    try { const r = await fetcher(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) }); const t = await r.text(); let body: unknown = t; try { body = JSON.parse(t); } catch { /* text */ } return { status: r.status, body }; } catch { return null; }
  };
  const list = await ask('');
  if (!list) { out(`Nothing answers at ${base}. Is your server running, and is this the address of your actions?`); return 1; }
  if (list.status !== 200 || !isObj(list.body) || !Array.isArray(list.body.actions)) { out(`${base} answered ${list.status}, not a list of actions. Is this the address you gave actions.http()?`); return 1; }
  const acts = list.body.actions as Array<{ name: string; title?: string; risk: string; input?: Json }>;
  out(`What an AI agent that is not signed in sees at ${base}:`);
  if (!acts.length) out('  nothing yet. Give an action an access (access: \'public\') to offer it.');
  for (const a of acts) out(`  ${a.name.padEnd(28)} ${a.risk.padEnd(8)} ${a.title ?? ''}`);
  out('');
  const lines: Array<[string, boolean, string]> = [];
  const oa = await ask('/openapi.json');
  lines.push(['REST + OpenAPI', oa?.status === 200 && isObj(oa.body) && isObj(oa.body.paths), oa ? `${base}/openapi.json (${isObj(oa.body) && isObj(oa.body.paths) ? Object.keys(oa.body.paths).length : 0} paths)` : 'no answer']);
  const H = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'herewide-actions-try' };
  const init = await ask('/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'herewide-actions-try', version: '1' } } }) });
  const tools = await ask('/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
  const toolList = isObj(tools?.body) && isObj((tools!.body as Json).result) ? ((tools!.body as Json).result as Json).tools : undefined;
  lines.push(['MCP', init?.status === 200 && Array.isArray(toolList), Array.isArray(toolList) ? `${base}/mcp (${toolList.length} tools; add it to Claude, ChatGPT or Cursor as a remote MCP server)` : `no tools list (${tools?.status ?? 'no answer'})`]);
  const web = await ask('/webmcp.js');
  lines.push(['WebMCP (browser agents)', web?.status === 200, `<script type="module" src="${new URL(base).pathname}/webmcp.js"></script> on your pages`]);
  let ucp: { status: number; body: unknown } | null = null;
  try { const r = await fetcher(`${origin}/.well-known/ucp`, { signal: AbortSignal.timeout(10_000) }); ucp = { status: r.status, body: await r.json().catch(() => null) }; } catch { ucp = null; }
  const ucpOk = ucp?.status === 200 && isObj(ucp.body) && isObj((ucp.body as Json).ucp);
  lines.push(['UCP checkout', ucpOk, ucpOk ? `${origin}/.well-known/ucp` : 'not offered (only where a price action and an order action make a checkout: actions.ucp())']);
  for (const [what, ok, detail] of lines) out(`${ok ? 'ok  ' : 'info'}  ${what.padEnd(24)} ${detail}`);
  out('');
  // One read, the way an agent makes it: an action whose input needs nothing, or only values with an enum or an example.
  const sample = (input: Json | undefined): Json | null => {
    const props = isObj(input?.properties) ? input!.properties as Record<string, Json> : {};
    const req = Array.isArray(input?.required) ? input!.required as string[] : [];
    const v: Json = {};
    for (const k of req) {
      const p = props[k];
      if (!isObj(p)) return null;
      if (Array.isArray(p.enum) && p.enum.length) v[k] = p.enum[0];
      else if (p.example !== undefined) v[k] = p.example;
      else if (Array.isArray(p.examples) && p.examples.length) v[k] = p.examples[0];
      else if (p.default !== undefined) v[k] = p.default;
      else return null;
    }
    for (const [k, p] of Object.entries(props)) if (!(k in v) && isObj(p) && Array.isArray(p.enum) && p.enum.length) v[k] = p.enum[0];
    return v;
  };
  const read = acts.map((a) => ({ a, input: a.risk === 'read' ? sample(a.input) : null })).find((x) => x.input !== null);
  if (!read) {
    out(acts.some((a) => a.risk === 'read') ? 'No read action could be called without knowing what to ask (give its inputs an enum or an example).' : 'No read action to call. try never calls an action that changes something.');
    return lines.every((l) => l[0] === 'UCP checkout' || l[1]) ? 0 : 1;
  }
  const started = Date.now();
  const called = await ask('/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: read.a.name, arguments: read.input } }) });
  const ms = Date.now() - started;
  const result = isObj(called?.body) ? (called!.body as Json).result : undefined;
  const ok = isObj(result) && result.isError !== true;
  out(`Called ${read.a.name}(${JSON.stringify(read.input)}) over MCP, as an agent named "herewide-actions-try": ${ok ? `answered in ${ms} ms` : 'it did not succeed'}.`);
  if (isObj(result) && Array.isArray(result.content)) { const t = (result.content as Json[]).find((c) => c.type === 'text')?.text; if (typeof t === 'string') out(`  ${t.length > 300 ? `${t.slice(0, 300)}…` : t}`); }
  out('');
  out('What was recorded:');
  out(`  Your server printed one line for that call: which agent, which action, by which way in, the outcome and how long it took.`);
  out('  With HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY set, the same call appears in HereWide under AI customers: agent, action, outcome, and any sale.');
  return ok && lines.every((l) => l[0] === 'UCP checkout' || l[1]) ? 0 : 1;
}
