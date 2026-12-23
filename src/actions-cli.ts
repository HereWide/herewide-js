/**
 * `herewide actions init | check | try | remove`: from an existing application to operations AI agents can use, and proof that it works, without
 * reading the documentation first. Deterministic: no AI is involved, and nothing is sent anywhere.
 *
 *   npx herewide actions init [--dir .] [--dry-run] [--force]
 *     Finds what the application already offers (discover-actions.ts: its routes, or its OpenAPI description) and writes a proposal to review,
 *     herewide.actions.json: reads that look public (a safe name, and nothing in the OpenAPI description protects them) offered to everybody,
 *     everything else to nobody until the developer gives it an access. A re-run adds what is new offered to nobody, with a "review" note. Then the actions file
 *     (generated blocks marked, re-written on a re-run, the rest left alone) and the one line that serves it (discover-plan.ts). Everything written is
 *     recorded in .herewide/install.json, so `herewide actions remove` (or `herewide remove`) takes out exactly that.
 *   npx herewide actions init --from openapi.json
 *     The single-file form: every operation named in the actions file itself. Without routes or a description: a first action to start from.
 *   npx herewide actions check [--verbose]
 *     Every offered operation checked from the files alone: access, risk, input, terms for a purchase, sensitive routes, hosts and keys.
 *   npx herewide actions remove [--dry-run]
 *   npx herewide actions try <address of your actions, e.g. http://localhost:3000/api/actions>
 *     Asks your running server what each way in (REST, OpenAPI, MCP, WebMCP, UCP) offers, calls one read action the way an AI agent would, and says what
 *     was recorded. Reads only: it never calls an action that changes something.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { securityOf, type OperationSecurity } from './actions/openapi-security';
import { discover, findCodeActions, findPort, isFileKind, isSignInReason, readSmall, sensitiveWords, walk, type CodeAction } from './discover-actions';
import { MARK, PROPOSAL_FILE, apiHeadersIn, checkProposal, generatedSource, manualMount, mergeProposal, mountEdit, nextAppRoute, nextPagesRoute, routeFile, proposalFrom, stripMount, updateRegions, type Finding, type Proposal, type ProposedOp, type ServeKind } from './discover-plan';
import { nameOperations, otherLanguage, removeKept, servedCode, SERVE_PORT, UNNAMED } from './actions-serve';
import { businessFrom, businessLines, type GuessedBusiness } from './business-name';
import { endingFor } from './import-ending';
import { detectTarget, doctor } from './install';
import { MANIFEST_FILE, clearPending, deleteManifest, diff, isAsLeft, readManifest, recoveredLines, recoverPending, removeEmptyFolders, safeRecordedPath, snapshot, undo, writeManifest, writePending, type InstallManifest } from './manifest';
import { defaultOrigin } from './origin';

type Out = (line: string) => void;
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

export interface InitOptions { dir: string; from?: string; dryRun?: boolean; force?: boolean }
interface Op { id: string; method: string; path: string; summary: string; /** What the description says about sign-in for it (its own security, else the global one). */ security?: OperationSecurity }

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
export function actionsSource(o: { ts: boolean; next: boolean; business?: GuessedBusiness | null; spec?: { relPath: string; ops: Op[] } }): string {
  const L: string[] = [];
  L.push(`// HereWide Actions: what AI agents may do on this site, and who may do it. Written by \`npx herewide actions init\`; it is yours to change.`);
  L.push(`// Every action here is offered over REST, MCP and WebMCP (browser agents) from one route, with the same rules. Docs: https://github.com/HereWide/herewide-js/blob/main/docs/actions.md`);
  L.push(`import { createActions${o.spec ? ', fromOpenAPI' : ''} } from 'herewide/actions';`);
  if (o.spec) L.push(o.ts ? `import { readFileSync } from 'node:fs';` : `import { readFileSync } from 'node:fs';`);
  L.push('');
  L.push(`export const actions = createActions({`);
  L.push(...businessLines(o.business ?? null));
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
      const protectedBy = op.security?.state === 'required' ? op.security.text : '';
      const sensitive = sensitiveWords(op.method, op.path, '');
      if (read && !protectedBy && !sensitive.length) L.push(`    ${key}: { access: 'public', name: '${snake(op.id)}' },   ${note}`);
      else if (read) L.push(`    ${key}: { name: '${snake(op.id)}' /* , access: 'signed-in' */ },   ${note.slice(0, 80)} (${protectedBy ? `${protectedBy} in your OpenAPI` : `looks sensitive: ${sensitive.join(', ')}`}: your decision)`);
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
    L.push(`// For a Node.js server (http, Express, Koa's ctx.req/ctx.res, Fastify's raw request): \`listener\` answers everything below /api/actions.`);
    L.push(`//   Express: app.use(listener)          node:http: createServer((q, a) => listener(q, a, () => yourApp(q, a)))`);
    L.push(`export const { listener } = actions.http('/api/actions', { hosts });`);
  }
  return `${L.join('\n')}\n`;
}

/* ------------------------------------------------------------------------------------------------ recorded, so remove takes out exactly this */

const PRODUCT = 'actions';
const posix = (p: string) => p.split('\\').join('/');
const rel = (from: string, to: string) => { const r = posix(relative(from, to)); return r.startsWith('.') ? r : `./${r}`; };

/** Writes the files and records the step in .herewide/install.json (product "actions"), as `herewide install` records its own. */
function writeRecorded(root: string, writes: Array<{ rel: string; text: string }>, out: Out): boolean {
  let manifest: InstallManifest | null;
  try { manifest = readManifest(root); } catch (e) { out((e as Error).message); return false; }
  for (const w of writes) if (safeRecordedPath(root, w.rel) === null) { out(`${w.rel} is a link, or leads outside this folder: nothing was written.`); return false; }
  const m: InstallManifest = manifest ?? { generatedBy: 'herewide install', version: 1, architecture: null, origin: defaultOrigin(), projectKey: null, products: [], changes: [], folders: [] };
  const before = snapshot(root);
  // The exact earlier bytes first, so a stop at any moment is put right on the next run.
  writePending(root, writes.map((w) => ({ path: w.rel, content: w.text })));
  for (const w of writes) { mkdirSync(dirname(join(root, w.rel)), { recursive: true }); writeFileSync(join(root, w.rel), w.text); }
  const d = diff(PRODUCT, before, snapshot(root));
  for (const c of d.changes) {
    const earlier = m.changes.find((x) => x.path === c.path && x.product === PRODUCT);
    if (!earlier) { m.changes.push(c); continue; }
    const was = before.files.get(c.path);
    const untouched = was !== undefined && isAsLeft(was, earlier);
    // A file HereWide made and the developer has changed since is never deleted by remove: its record keeps what HereWide last left, so it reads as changed.
    if (earlier.action === 'created' && !untouched) continue;
    if (earlier.action === 'edited' && !untouched) earlier.before = null;
    earlier.after = c.after;
    earlier.afterLf = c.afterLf;
  }
  for (const f of d.folders) if (!m.folders.some((x) => x.path === f.path)) m.folders.push(f);
  writeManifest(root, m);
  clearPending(root);
  return true;
}

/* ------------------------------------------------------------------------------------------------ init */

/** `herewide actions init`. */
export async function actionsInit(o: InitOptions, out: Out): Promise<number> {
  const dir = resolve(o.dir);
  const other = existsSync(dir) ? otherLanguage(dir, readdirSync(dir)) : null;
  const nodeServer = existsSync(join(dir, 'package.json')) && (!other || !!discover(dir).server);
  if (!nodeServer) {
    if (o.from) return serveInit(o, out, dir, other?.name ?? null);
    const pages = ['index.html', 'public/index.html'].some((f) => existsSync(join(dir, f)));
    if (other) {
      const spec = discover(dir).openapi.find((f) => !f.error && f.operations > 0);
      out(`Found: ${other.name}. HereWide offers its actions through its OpenAPI description, with no code to write.`);
      out(spec ? `Its description is here already:\n    npx herewide actions init --from ${spec.file}` : other.describe);
      out('You then review what AI agents may use, and npx herewide actions serve offers it. Nothing was written.');
      return 0;
    }
    if (!pages) { out(`No website or app found in ${dir}. Run this in your project's folder, or point it at your API's OpenAPI description: npx herewide actions init --from <file or address>`); return 2; }
  }
  if (!o.dryRun) {
    const back = recoverPending(dir);
    if (back) for (const l of recoveredLines(back)) out(l);
  }
  let pkg: Json = {};
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Json; } catch { /* unreadable */ }
  const deps = { ...(isObj(pkg.dependencies) ? pkg.dependencies : {}), ...(isObj(pkg.devDependencies) ? pkg.devDependencies : {}) };
  if (o.from) return starterInit(o, out, dir, deps);
  const d = discover(dir);
  const spec = d.openapi.find((f) => !f.error && f.operations > 0);
  out(`Found: ${d.server?.name ?? 'no server framework'}, ${d.typescript ? 'TypeScript' : 'JavaScript'}${d.packageManager ? `, ${d.packageManager}` : ''}. ${d.routes.length} route${d.routes.length === 1 ? '' : 's'} in your code; ${spec ? `OpenAPI description ${spec.file} (${spec.operations} operations)` : 'no OpenAPI description'}.`);
  for (const f of d.openapi) if (f.error) out(`  ${f.file}: ${f.error}.`);
  if (!spec && !d.routes.length) {
    // A website of pages and no server code (a plumber's or a café's own site): there is nothing for an agent to call, and a starter action would have
    // nowhere to run. Say so, and point at what does help, rather than writing files. A new Node project without pages still gets a first action.
    const pagesOnly = !d.server && ['index.html', 'public/index.html', 'src/index.html'].some((f) => existsSync(join(dir, f)));
    if (pagesOnly) {
      out('This is a website of pages with no server code, so there is nothing here for AI agents to call. Nothing was written.');
      out('  To see what people and AI assistants do on it, and what each change does: npx herewide install');
      out('  To let agents book, order or send an enquiry, that needs a server or an API: run this again in that project, or describe the API in OpenAPI and use --from.');
      return 0;
    }
    out('Nothing to offer yet, so here is a first action to start from.');
    return starterInit(o, out, dir, deps);
  }

  // What to write, and where.
  const proposalPath = join(dir, PROPOSAL_FILE);
  let existing: Proposal | null = null;
  if (existsSync(proposalPath)) {
    try { existing = JSON.parse(readFileSync(proposalPath, 'utf8')) as Proposal; } catch { out(`${PROPOSAL_FILE} is not valid JSON: put it right (or delete it), then run this again. Nothing was written.`); return 1; }
    if (!isObj(existing) || !isObj(existing.operations)) { out(`${PROPOSAL_FILE} has no "operations": put it right (or delete it), then run this again. Nothing was written.`); return 1; }
  }
  const kind = d.server?.kind;
  const next = isFileKind(kind); // its framework bundles it and serves a route file
  const own = next && kind !== 'next-app' && kind !== 'next-pages' ? kind : null;
  const ts = d.typescript;
  const baseDir = own ? (own === 'nuxt' ? 'server' : 'src') : next ? (d.nextAppDir === 'src/app' || existsSync(join(dir, 'src/pages')) ? 'src' : '') : d.mount ? posix(dirname(d.mount.file)).replace(/^\.$/, '') : ts && existsSync(join(dir, 'src')) ? 'src' : '';
  const fileRel = typeof existing?.generated?.file === 'string' ? existing.generated.file : posix(join(baseDir, `herewide-actions.${ts ? 'ts' : 'mjs'}`));
  const serve: ServeKind = kind ?? 'manual';
  const cjs = ts && !next && !d.esm;
  let port = 3000;
  const mountText = d.mount ? readFileSync(join(dir, d.mount.file), 'utf8') : '';
  const portMatch = /\.listen\(\s*(\d{2,5})\b/.exec(mountText) ?? /\bPORT\s*(?:\?\?|\|\|)\s*['"]?(\d{2,5})\b/.exec(mountText) ?? (isObj(pkg.scripts) ? /next\s+(?:dev|start)\b[^&|]*?(?:-p|--port)\s+(\d{2,5})/.exec(String((pkg.scripts as Json).dev ?? '')) : null);
  if (portMatch) port = Number(portMatch[1]);
  else port = findPort(dir) ?? (own === 'sveltekit' ? 5173 : own === 'astro' ? 4321 : 3000);

  let ops: Array<{ id: string; method: string; path: string; summary: string }> = [];
  if (spec && !(existing && !existing.source?.openapi)) {
    try { const f = operationsOf(JSON.parse(readFileSync(join(dir, spec.file), 'utf8'))); ops = f.ops; if (f.unnamed) out(`  ${f.unnamed} operation(s) in ${spec.file} have no operationId, so they cannot be named: left out.`); } catch (e) { out(`${spec.file}: ${(e as Error).message}`); return 2; }
  }
  const useSpec = spec && ops.length && !(existing && !existing.source?.openapi);
  // Where it is served.
  const writes: Array<{ rel: string; text: string; what: string; lines?: string[] }> = [];
  let routeRel: string | undefined;
  let mountRel: string | undefined;
  const manual: string[] = [];
  const fileAbs = join(dir, fileRel);
  const importOf = (fromRel: string) => {
    let s = rel(dirname(join(dir, fromRel)), fileAbs);
    if (ts) s = s.replace(/\.ts$/, endingFor(dir, fromRel));
    return s;
  };
  if (own) {
    const r = routeFile(own, ts);
    routeRel = r.rel;
    const text = r.text(rel(dirname(join(dir, routeRel)), fileAbs).replace(/\.ts$/, ''));
    const now = existsSync(join(dir, routeRel)) ? readFileSync(join(dir, routeRel), 'utf8') : null;
    if (now === null || o.force) writes.push({ rel: routeRel, text, what: now === null ? 'new: the route that serves the actions (REST, MCP, WebMCP)' : 'replaced (--force)' });
    else if (now.replace(/\r\n/g, '\n') !== text) out(`  ${routeRel} is there already and differs from what HereWide writes: left as it is.`);
    for (const a of r.also ?? []) if (!existsSync(join(dir, a.rel)) || o.force) writes.push({ rel: a.rel, text: a.text, what: 'new: the same, for the address itself' });
    if (own === 'astro' && !Object.keys(deps).some((k) => /^@astrojs\/(node|vercel|netlify|cloudflare)$|astro-(sst|bun|deno|aws)/.test(k))) manual.push('Astro answers requests only with a server adapter, and this project has none: npx astro add node (or vercel, netlify, cloudflare).');
  } else if (kind === 'next-app' || kind === 'next-pages') {
    const appOrPages = kind === 'next-app' ? d.nextAppDir! : existsSync(join(dir, 'src/pages')) ? 'src/pages' : 'pages';
    routeRel = kind === 'next-app' ? `${appOrPages}/api/actions/[[...path]]/route.${ts ? 'ts' : 'js'}` : `${appOrPages}/api/actions/[[...path]].${ts ? 'ts' : 'js'}`;
    const imp = rel(dirname(join(dir, routeRel)), fileAbs).replace(/\.ts$/, '');
    const text = kind === 'next-app' ? nextAppRoute(imp) : nextPagesRoute(imp);
    const now = existsSync(join(dir, routeRel)) ? readFileSync(join(dir, routeRel), 'utf8') : null;
    if (now === null || o.force) writes.push({ rel: routeRel, text, what: now === null ? 'new: the route that serves the actions (REST, MCP, WebMCP)' : 'replaced (--force)' });
    else if (now.replace(/\r\n/g, '\n') !== text) out(`  ${routeRel} is there already and differs from what HereWide writes: left as it is.`);
  } else if (d.mount && ['express', 'koa', 'fastify', 'hono', 'node'].includes(d.mount.kind)) {
    mountRel = d.mount.file;
    if (!mountText.includes(MARK)) {
      const e = mountEdit(mountText, d.mount, importOf(d.mount.file));
      if (e) writes.push({ rel: e.file, text: e.text, what: `${e.added.length} line${e.added.length === 1 ? '' : 's'} added, each ending in ${MARK}:`, lines: e.added.map((a) => `${String(a.line).padStart(5)} + ${a.text.trim()}`) });
      else manual.push(...manualMount(d.mount.kind, importOf(d.mount.file)));
    }
  } else manual.push(...manualMount(kind ?? 'node', `./${posix(fileRel)}`));

  const generated: Proposal['generated'] = { file: fileRel, serve, ...(mountRel ? { mount: mountRel } : {}), ...(routeRel ? { route: routeRel } : {}) };
  // What the actions file already sends as apiHeaders: one fixed credential for every caller keeps reads that nothing protects from being offered by themselves.
  const fresh = proposalFrom(d, { generated, apiBaseUrl: existing?.apiBaseUrl ?? `http://localhost:${port}`, ...(useSpec ? { openapi: { file: spec!.file, ops } } : {}), sensitive: sensitiveWords, apiHeaders: apiHeadersIn(existsSync(fileAbs) ? readFileSync(fileAbs, 'utf8') : null) });
  let proposal = fresh;
  let added: string[] = Object.keys(fresh.operations);
  let gone: string[] = [];
  if (existing) ({ proposal, added, gone } = mergeProposal(existing, fresh));
  const proposalText = `${JSON.stringify(proposal, null, 2)}\n`;
  if (!existing) writes.unshift({ rel: PROPOSAL_FILE, text: proposalText, what: `new: the proposal you review (${Object.keys(proposal.operations).length} operations, ${Object.values(proposal.operations).filter((x) => x.access).length} offered)` });
  else if (added.length || gone.length || JSON.stringify(existing.generated) !== JSON.stringify(proposal.generated)) writes.unshift({ rel: PROPOSAL_FILE, text: proposalText, what: `updated: ${added.length} new operation(s) added (offered to nobody until you review them: see "review")${gone.length ? `, ${gone.length} no longer found (marked "missing")` : ''}; nothing you wrote was changed` });

  const source = generatedSource({ ts, next, cjs, business: businessFrom(dir, pkg), planRel: rel(dirname(fileAbs), proposalPath), ...(next && useSpec ? { specRel: rel(dirname(fileAbs), join(dir, spec!.file)) } : {}), serve });
  if (!existsSync(fileAbs)) writes.splice(1, 0, { rel: fileRel, text: source, what: `new: the actions (${source.split('\n').length - 1} lines, read from ${PROPOSAL_FILE})` });
  else {
    const now = readFileSync(fileAbs, 'utf8');
    if (/herewide:generated:start/.test(now) && !o.force) {
      const u = updateRegions(now, source);
      if (u.updated.length) writes.splice(1, 0, { rel: fileRel, text: u.text, what: `updated: the generated block${u.updated.length === 1 ? '' : 's'} ${u.updated.join(', ')} (your own lines are kept)` });
      if (u.missing.length) out(`  ${fileRel}: the block${u.missing.length === 1 ? '' : 's'} ${u.missing.join(', ')} ${u.missing.length === 1 ? 'was' : 'were'} removed by you: not put back.`);
    } else if (o.force) writes.splice(1, 0, { rel: fileRel, text: source, what: 'replaced (--force)' });
    else { out(`Already there: ${fileRel}, not written by this command (no herewide:generated blocks). Nothing was written (--force replaces it).`); return 1; }
  }

  // The proposal, in plain words.
  const list = Object.entries(proposal.operations);
  const row = (id: string, x: ProposedOp, why: string) => `    ${x.method.padEnd(6)} ${x.path.padEnd(30)} ${x.name.padEnd(26)} ${why}`;
  const shown = list.filter(([, x]) => x.access);
  const hidden = list.filter(([, x]) => !x.access);
  out('');
  out(shown.length ? `Offered${existing ? '' : ' straight away'} (reads that look safe${existing ? ', and what you gave an access' : ''}):` : 'Offered: nothing yet.');
  for (const [id, x] of shown) out(row(id, x, `${x.access}${x.from ? `  ${x.from}` : ''}`));
  if (hidden.length) out('Found, offered to nobody until you give it an access in herewide.actions.json:');
  const whyHidden = (x: ProposedOp): string => {
    if (x.missing) return 'no longer in your code';
    const why = [x.review ? (x.review.startsWith('New since') ? 'new since your last review' : 'apiHeaders sends your own credential to every caller') : '', x.security ? `${x.security} in your OpenAPI` : '', x.sensitive?.length ? `looks sensitive: ${x.sensitive.join(', ')}` : ''].filter(Boolean);
    return why.length ? why.join('; ') : x.method === 'ANY' ? 'say its method first' : x.risk === 'read' ? (x.note ?? 'a read') : 'a change';
  };
  for (const [id, x] of hidden.slice(0, 40)) out(row(id, x, whyHidden(x)));
  if (hidden.length > 40) out(`    … and ${hidden.length - 40} more`);
  const decide = hidden.filter(([, x]) => !x.missing && x.risk === 'read' && (x.security?.startsWith('requires') || x.sensitive?.some(isSignInReason)));
  if (decide.length) out(`Need your decision (${decide.length}): ${decide.slice(0, 6).map(([, x]) => `${x.method} ${x.path}`).join(', ')}${decide.length > 6 ? ' …' : ''}. Your API protects ${decide.length === 1 ? 'it' : 'them'} (above), so a GET is not offered to everybody: give "signed-in" with apiHeaders sending that person's own credential, or set "exposeProtected": true with another access once you have decided.`);
  for (const s of d.skipped.slice(0, 10)) out(`  Not offered: ${s.file}:${s.line}: ${s.why}.`);
  out('');
  if (!writes.length) out('Everything is up to date: nothing to write.');
  else out(o.dryRun ? 'Would write (nothing is written in a dry run):' : 'Wrote:');
  for (const w of writes) { out(`  ${w.rel.padEnd(36)} ${w.what}`); for (const l of w.lines ?? []) out(`    ${l}`); }
  if (!('herewide' in deps)) out(`Note: herewide is not in package.json yet. Run: ${d.packageManager === 'pnpm' ? 'pnpm add' : d.packageManager === 'yarn' ? 'yarn add' : d.packageManager === 'bun' ? 'bun add' : 'npm install'} herewide`);
  if (!o.dryRun && writes.length) {
    if (!writeRecorded(dir, writes.map((w) => ({ rel: w.rel, text: w.text })), out)) return 1;
    out(`Recorded in ${MANIFEST_FILE}: npx herewide actions remove takes out exactly this.`);
  }
  out('');
  out('Next:');
  let n = 1;
  if (manual.length) { out(`  ${n++}. ${own ? 'First' : 'Serve it: add these lines to your server (no single safe place was found for them)'}:`); for (const l of manual) out(`       ${l}`); }
  out(`  ${n++}. Review ${PROPOSAL_FILE}: give each operation agents may use an access ("verified-agent" is a good start for changes), or leave null.`);
  out(`  ${n++}. npx herewide actions check   (what is offered, what is missing, before anything is served)`);
  out(`  ${n++}. Start your server, then: npx herewide actions try http://localhost:${port}/api/actions`);
  return 0;
}

/** A description saved with `>` in Windows PowerShell is UTF-16, and other tools put a mark in front: both are read as what they are. */
function readDescription(file: string): string {
  const b = readFileSync(file);
  return b[0] === 0xff && b[1] === 0xfe ? b.toString('utf16le').slice(1) : b.toString('utf8').replace(/^\uFEFF/, '');
}
/** An app in any language, from its OpenAPI description (a file, or the address its running app gives it at): the proposal, to be served by `actions serve`. */
async function serveInit(o: InitOptions, out: Out, dir: string, language: string | null): Promise<number> {
  const from = o.from!;
  const address = /^https?:\/\//i.test(from) ? from : null;
  let text: string;
  if (address) {
    try {
      const r = await fetch(address, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) { out(`${address} answered ${r.status}. Is that the address of its OpenAPI description?`); return 2; }
      text = await r.text();
    } catch { out(`Nothing answers at ${address}. Start your app first, then run this again.`); return 2; }
  } else try { text = readDescription(resolve(dir, from)); } catch (e) { out(`Could not read ${from}: ${(e as Error).message}`); return 2; }
  let spec: Json;
  try { spec = JSON.parse(text) as Json; } catch { out(`${from} is not JSON${/\.ya?ml$/i.test(from) ? ' (YAML: save it as JSON first)' : ''}.`); return 2; }
  nameOperations(spec);
  let found: ReturnType<typeof operationsOf>;
  try { found = operationsOf(spec); } catch (e) { out((e as Error).message); return 2; }
  if (!found.ops.length) { out(`${from} describes no operation.`); return 2; }
  const path = join(dir, PROPOSAL_FILE);
  let existing: Proposal | null = null;
  if (existsSync(path) && !o.force) try { existing = JSON.parse(readFileSync(path, 'utf8')) as Proposal; } catch { out(`${PROPOSAL_FILE} is not valid JSON: put it right (or delete it), then run this again. Nothing was written.`); return 1; }
  const specFile = 'herewide.openapi.json';
  const info = isObj(spec.info) ? spec.info : {};
  const page = businessFrom(dir);
  const name = page?.name ?? (typeof info.title === 'string' && !/^(fastapi|swagger|openapi|api|.* \| v\d+)$/i.test(info.title.trim()) ? info.title.trim() : '');
  const about = page?.about ?? (typeof info.description === 'string' ? info.description.replace(/\s+/g, ' ').trim().slice(0, 240) : '');
  const fresh = proposalFrom({} as never, { generated: { file: PROPOSAL_FILE, serve: 'serve' }, apiBaseUrl: existing?.apiBaseUrl ?? (address ? new URL(address).origin : 'http://localhost:8000'), openapi: { file: specFile, ops: found.ops }, sensitive: sensitiveWords, apiHeaders: apiHeadersIn(null) });
  const merged = existing ? mergeProposal(existing, fresh) : { proposal: fresh, added: Object.keys(fresh.operations), gone: [] as string[] };
  const proposal: Proposal = { ...merged.proposal, business: existing?.business ?? { name: name || UNNAMED, ...(about ? { about } : {}) } };
  const list = Object.values(proposal.operations);
  const offered = list.filter((x) => x.access); const rest = list.filter((x) => !x.access);
  const row = (x: ProposedOp, why: string) => `    ${x.method.padEnd(6)} ${x.path.padEnd(30)} ${x.name.padEnd(26)} ${why}`;
  out(`${language ? `${language}. ` : ''}${found.ops.length} operation${found.ops.length === 1 ? '' : 's'} in ${from}.`);
  if (offered.length) { out('Offered (reads anybody may already call):'); for (const x of offered) out(row(x, String(x.access))); }
  if (rest.length) { out(`Found, offered to nobody until you give it an access in ${PROPOSAL_FILE}:`); for (const x of rest.slice(0, 40)) out(row(x, x.security ? `${x.security} in your OpenAPI` : x.sensitive?.length ? `looks sensitive: ${x.sensitive.join(', ')}` : x.risk === 'read' ? 'a read' : 'a change')); if (rest.length > 40) out(`    … and ${rest.length - 40} more`); }
  const writes = [{ rel: PROPOSAL_FILE, text: `${JSON.stringify(proposal, null, 2)}\n` }, { rel: specFile, text: `${JSON.stringify(spec, null, 2)}\n` }];
  out(''); out(o.dryRun ? 'Would write (nothing is written in a dry run):' : 'Wrote:');
  out(`  ${PROPOSAL_FILE.padEnd(24)} what AI agents may use: yours to review`); out(`  ${specFile.padEnd(24)} your API's description, as it is today`);
  if (!o.dryRun && !writeRecorded(dir, writes, out)) return 1;
  out(''); out('Next:');
  out(`  1. Review ${PROPOSAL_FILE}: "business" is what assistants are told (${proposal.business!.name}); give each operation agents may use an access, or leave null.`);
  out('  2. npx herewide actions serve   (with your app running)');
  return 0;
}

/** The single-file start (no routes found) and --from: the actions file with everything in it, and for Next.js its route. */
const pkgOf = (dir: string): Json => { try { const p: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')); return isObj(p) ? p : {}; } catch { return {}; } };
async function starterInit(o: InitOptions, out: Out, dir: string, deps: Json): Promise<number> {
  const appDir = ['src/app', 'app'].find((d) => existsSync(join(dir, d)));
  const next = 'next' in deps && appDir !== undefined;
  const ts = existsSync(join(dir, 'tsconfig.json'));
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
    spec = { relPath: rel(dirname(file), from), ops: found.ops };
    const decide = found.ops.filter((x) => x.security?.state === 'required');
    out(`${o.from}: ${found.ops.length} operation(s)${found.unnamed ? ` (${found.unnamed} without an operationId left out)` : ''}. Reads that look public are offered to everybody; changes, and what your API protects or looks sensitive, to nobody until you give them an access.`);
    if (decide.length) out(`Need your decision (your OpenAPI protects them): ${decide.slice(0, 8).map((x) => `${x.method} ${x.path} (${x.security!.text})`).join('; ')}${decide.length > 8 ? ' …' : ''}.`);
  }
  const files: Array<{ path: string; text: string }> = [{ path: file, text: actionsSource({ ts, next, spec, business: businessFrom(dir, pkgOf(dir)) }) }];
  if (next) {
    const route = join(dir, appDir!, 'api/actions/[[...path]]', `route.${ts ? 'ts' : 'js'}`);
    files.push({ path: route, text: nextAppRoute(rel(dirname(route), file).replace(/\.(ts|mjs)$/, ts ? '' : '.mjs')) });
  }
  const taken = files.filter((f) => existsSync(f.path));
  if (taken.length && !o.force) { out(`Already there: ${taken.map((f) => posix(relative(dir, f.path))).join(', ')}. Nothing was written (--force replaces them).`); return 1; }
  if (!('herewide' in deps)) out(`Note: herewide is not in package.json yet. Run: npm install herewide`);
  for (const f of files) out(`${o.dryRun ? 'would write' : 'wrote'} ${posix(relative(dir, f.path))}`);
  if (!o.dryRun && !writeRecorded(dir, files.map((f) => ({ rel: posix(relative(dir, f.path)), text: f.text })), out)) return 1;
  out('');
  out('Next:');
  if (next) out('  1. Start your site as usual (npm run dev).');
  if (spec && next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  else if (!next) out(`  1. Serve it: add \`listener\` from ${posix(relative(dir, file))} to your server (the file says how), then start it.`);
  if (spec && !next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  out('  2. npx herewide actions try http://localhost:3000/api/actions   (your address): what AI agents see, and one call the way they make it.');
  out('  3. To see every call in HereWide and set rules without a release: the file says how (two keys on your server).');
  return 0;
}

/* ------------------------------------------------------------------------------------------------ check */

/** `herewide actions check`: everything that would be offered, checked from the files alone. Nothing is started or sent. */
export interface RunningActions { reachable: boolean; address: string; names: string[]; mcp: string[] | null; openapi: number | null; note?: string }

/** What a running server offers, asked the way `try` asks (GET list, openapi.json, MCP tools/list). Reads only; the developer's code is never run from here. */
export async function askRunning(address: string, fetcher: typeof fetch): Promise<RunningActions> {
  const base = address.replace(/\/+$/, '');
  const res: RunningActions = { reachable: false, address: base, names: [], mcp: null, openapi: null };
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown; went?: string } | null> => {
    try { const r = await fetcher(`${base}${path}`, { ...init, signal: AbortSignal.timeout(3000) }); const t = await r.text(); let body: unknown = t; try { body = JSON.parse(t); } catch { /* text */ } return { status: r.status, body, ...(r.redirected ? { went: new URL(r.url).pathname } : {}) }; } catch { return null; }
  };
  const list = await ask('');
  if (!list) { res.note = 'nothing answers there (the server is not running, or this is not its address)'; return res; }
  if (list.status !== 200 || !isObj(list.body) || !Array.isArray(list.body.actions)) { res.note = list.went ? `your site's own check sent it on to ${list.went}: npx herewide actions try ${base} says what to add` : `it answered ${list.status}, not a list of actions`; return res; }
  res.reachable = true;
  res.names = (list.body.actions as Array<{ name?: unknown }>).map((a) => String(a.name));
  const oa = await ask('/openapi.json');
  if (oa?.status === 200 && isObj(oa.body) && isObj(oa.body.paths)) res.openapi = Object.keys(oa.body.paths).length;
  const H = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'herewide-actions-check' };
  const tools = await ask('/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
  const tl = isObj(tools?.body) && isObj((tools!.body as Json).result) ? ((tools!.body as Json).result as Json).tools : undefined;
  if (Array.isArray(tl)) res.mcp = tl.map((t) => String(isObj(t) ? t.name : t));
  return res;
}

export interface CheckOptions { dir: string; verbose?: boolean; /** The address of the running actions (or of the app: /api/actions is then added). Default: the proposal's apiBaseUrl. */ url?: string; fetcher?: typeof fetch }

export async function actionsCheck(o: CheckOptions, out: Out, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const dir = resolve(o.dir);
  const path = join(dir, PROPOSAL_FILE);
  if (!existsSync(path)) {
    const single = ['herewide-actions.ts', 'herewide-actions.mjs', 'src/herewide-actions.ts', 'src/herewide-actions.mjs'].find((f) => existsSync(join(dir, f)));
    const loose = findCodeActions(dir);
    if (loose.length) {
      out(`No ${PROPOSAL_FILE} here, but ${loose.length} action${loose.length === 1 ? ' is' : 's are'} defined in your code (read as text; nothing was run):`);
      for (const a of loose) out(`  ${codeLine(a)}`);
      out(`See them working with: npx herewide actions try <address of your actions>. npx herewide actions init proposes what else your app could offer.`);
      return 0;
    }
    if (single) { out(`No ${PROPOSAL_FILE} here: your actions are all in ${single}, which this check does not read. See them working with: npx herewide actions try <address of your actions>`); return 0; }
    out(`No HereWide Actions here yet. Start with: npx herewide actions init`);
    return 1;
  }
  let p: Proposal;
  try { p = JSON.parse(readFileSync(path, 'utf8')) as Proposal; } catch (e) { out(`${PROPOSAL_FILE} is not valid JSON: ${(e as Error).message}`); return 1; }
  const gen = isObj(p.generated) ? p.generated : null;
  // `actions serve` is the actions file: there is no code of the project's own to read.
  const served = gen?.serve === 'serve';
  const code = served ? servedCode(env) : gen && typeof gen.file === 'string' && existsSync(join(dir, gen.file)) ? readFileSync(join(dir, gen.file), 'utf8') : null;
  let spec: unknown = null;
  if (typeof p.source?.openapi === 'string') { try { spec = JSON.parse(readFileSync(join(dir, p.source.openapi), 'utf8')); } catch { spec = null; } }
  const drift: string[] = [];
  const { findings, offered, hidden } = checkProposal(p, code, spec, env);
  if (gen && code === null) findings.unshift({ level: 'problem', message: `${gen.file} (the actions) is missing: run npx herewide actions init again.` });
  if (gen?.route && !existsSync(join(dir, gen.route))) findings.unshift({ level: 'problem', message: `${gen.route} (the route that serves the actions) is missing: run npx herewide actions init again.` });
  if (gen?.mount && !(existsSync(join(dir, gen.mount)) && readFileSync(join(dir, gen.mount), 'utf8').includes(MARK))) findings.unshift({ level: 'todo', message: `${gen.mount} does not serve the actions yet: run npx herewide actions init again, or add the lines it prints.` });
  // What the application offers beyond the proposal: actions defined in code (read as text, never run), and what the running server answers.
  const proposed = new Set(Object.values(p.operations ?? {}).map((x) => x.name));
  const inCode = findCodeActions(dir).filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i && !(gen && typeof gen.file === 'string' && a.file === gen.file && proposed.has(a.name)));
  const extra = inCode.filter((a) => !proposed.has(a.name));
  const given = o.url ?? (served ? `http://localhost:${SERVE_PORT}` : typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : undefined);
  let running: RunningActions | null = null;
  if (given) {
    try { const u = new URL(/^https?:\/\//.test(given) ? given : `http://${given}`); const path = u.pathname.replace(/\/+$/, ''); running = await askRunning(`${u.origin}${path || '/api/actions'}`, o.fetcher ?? fetch); } catch { running = null; }
  }
  const byLevel = (l: Finding['level']) => findings.filter((f) => f.level === l);
  const who = (a: string | null) => (a === 'public' ? 'everybody' : a === 'verified-agent' ? 'verified agents' : a === 'signed-in' ? 'your signed-in customers' : 'nobody');
  out(`HereWide Actions in ${posix(relative(process.cwd(), dir)) || '.'}`);
  out(`  Offered to AI agents: ${offered.length}${offered.length ? `: ${offered.map(([, x]) => `${x.name} (${who(x.access)})`).join(', ')}` : ''}`);
  out(`  Found, offered to nobody: ${hidden.length}${hidden.length ? ` (give one an access in ${PROPOSAL_FILE} to offer it)` : ''}`);
  if (inCode.length) {
    out(`  Defined in your code: ${inCode.length}${extra.length ? ` (${extra.length} not in ${PROPOSAL_FILE})` : ''}`);
    for (const a of inCode) out(`    ${codeLine(a)}${proposed.has(a.name) ? '  (also in the proposal)' : ''}`);
  }
  if (running) {
    if (!running.reachable) out(`  Running app: not checked: ${running.note} (${running.address}). Start it, or give its address with --url.`);
    else {
      const names = new Set(running.names);
      out(`  Running app at ${running.address} offers ${running.names.length}: ${running.names.join(', ') || 'nothing'}${running.mcp ? ` (MCP ${running.mcp.length} tools${running.openapi !== null ? `, OpenAPI ${running.openapi} paths` : ''})` : ''}`);
      const notServed = offered.map(([, x]) => x.name).filter((n) => !names.has(n));
      const unlisted = running.names.filter((n) => !proposed.has(n));
      if (unlisted.length) out(`    Offered by the running app but not in ${PROPOSAL_FILE}: ${unlisted.join(', ')} (defined in code; their access is set there)`);
      if (notServed.length) { out(`    In the proposal but not served by the running app: ${notServed.join(', ')} (restart the server: actions are registered at start-up)`); drift.push(...notServed); }
      if (running.mcp && running.mcp.length !== running.names.length) out(`    Note: MCP lists ${running.mcp.length} tools, the list ${running.names.length}.`);
    }
  }
  const problems = byLevel('problem');
  const todos = byLevel('todo');
  if (problems.length) { out(''); out(`Must be put right (${problems.length}): nothing is served until it is.`); for (const f of problems) out(`  ✗ ${f.op ? `${f.op}: ` : ''}${f.message}`); }
  if (todos.length) { out(''); out('Still to configure:'); for (const f of todos) out(`  • ${f.op ? `${f.op}: ` : ''}${f.message}`); }
  if (o.verbose) {
    const notes = byLevel('note');
    if (notes.length) { out(''); out('Notes:'); for (const f of notes) out(`  - ${f.op ? `${f.op}: ` : ''}${f.message}`); }
    out(''); out('Every operation:');
    for (const [id, x] of [...offered, ...hidden]) out(`  ${id}: ${x.method} ${x.path} → ${x.name}, ${x.risk ?? 'no risk'}, ${who(x.access)}${x.input && Object.keys(x.input).length ? `, input ${Object.keys(x.input).join(', ')}` : ''}  (${x.from})`);
  } else { out(''); out('(--verbose: every operation, and notes for developers)'); }
  out('');
  const ready = offered.length || inCode.length || (running?.names.length ?? 0);
  out(problems.length ? `Result: ${problems.length} to put right first.` : `Result: ready${ready ? '' : ' (nothing offered yet)'}${!offered.length && ready ? ` (offered by your code, not by ${PROPOSAL_FILE})` : ''}${drift.length ? `; ${drift.length} of the proposal not served yet` : ''}. ${running?.reachable ? 'The running app answers.' : `${served ? 'With your app running, start: npx herewide actions serve, then' : 'Start your server, then'}: npx herewide actions try ${running?.address ?? `${typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : 'http://localhost:3000'}/api/actions`}`}`);
  return problems.length ? 1 : 0;
}

const codeLine = (a: CodeAction) => `${a.name.padEnd(26)} ${(a.risk ?? 'risk set in code').padEnd(16)} ${(a.access ?? 'access set in code').padEnd(20)} ${a.file}:${a.line}`;

/* ------------------------------------------------------------------------------------------------ remove */

/** `herewide actions remove`: takes out exactly what `actions init` recorded. Files you changed since are kept, and said so. */
/**
 * Lines a developer added by hand (HereWide's own are marked) that use the actions file a removal would take away: with one left, the website would not build.
 * Only where that file goes: one that you changed is kept.
 */
function usedByHand(root: string, mine: InstallManifest['changes']): { file: string; lines: string[] }[] {
  const asLeft = (path: string) => { const c = mine.find((x) => x.path === path && x.action === 'created'); try { return !!c && isAsLeft(readFileSync(join(root, path)), c); } catch { return false; } };
  if (!mine.some((c) => /(^|\/)herewide-actions\.\w+$/.test(c.path) && asLeft(c.path))) return [];
  const files: string[] = []; walk(root, root, 0, files);
  return files.filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !/(^|\/)herewide-actions\.\w+$/.test(f) && !asLeft(f)).flatMap((file) => {
    const text = readSmall(join(root, file)); if (!text?.includes('herewide-actions')) return [];
    const lines = stripMount(text).split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /(?:from|import|require\s*\()\s*\(?\s*['"][^'"]*herewide-actions(?:\.\w+)?['"]/.test(l));
    return lines.length ? [{ file, lines: lines.map((l) => l.trim()) }] : [];
  });
}

export async function actionsRemove(o: { dir: string; dryRun?: boolean }, out: Out): Promise<number> {
  const root = resolve(o.dir);
  if (!o.dryRun) { const back = recoverPending(root); if (back) for (const l of recoveredLines(back)) out(l); }
  let m: InstallManifest | null;
  try { m = readManifest(root); } catch (e) { out((e as Error).message); return 1; }
  const mine = (m?.changes ?? []).filter((c) => c.product === PRODUCT);
  if (!m || !mine.length) { out(`Nothing to remove: no HereWide Actions files are recorded here (${MANIFEST_FILE}).`); return 0; }
  const used = usedByHand(root, mine);
  if (used.length) {
    out(`HereWide Actions: nothing was changed. You connected it by hand in ${used.length === 1 ? 'one file' : `${used.length} files`}, and your website would not build without what these lines bring in. Take them out, with what uses them, then run this again:`);
    for (const u of used) { out(`  In ${u.file}:`); for (const l of u.lines) out(`      ${l.length > 200 ? `${l.slice(0, 199)}…` : l}`); }
    return 1;
  }
  const results = [...mine].reverse().map((c) => undo(root, c, stripMount, !!o.dryRun));
  const folders = removeEmptyFolders(root, m.folders.filter((f) => f.product === PRODUCT).map((f) => f.path), !!o.dryRun);
  const say: Record<string, string> = { deleted: o.dryRun ? 'would delete' : 'deleted', restored: o.dryRun ? 'would restore' : 'restored', 'markers-removed': o.dryRun ? 'would take the HereWide lines out of' : 'took the HereWide lines out of', kept: 'kept', already: 'nothing to do in' };
  out(`HereWide Actions: remove${o.dryRun ? ' (dry run)' : ''}`);
  for (const r of results) out(`  ${say[r.outcome]} ${r.path}${r.outcome === 'restored' ? ' (exactly as it was before)' : r.outcome === 'kept' ? ' (you changed it after HereWide wrote it: delete it yourself if you no longer need it)' : r.outcome === 'markers-removed' ? ' (your own changes are kept)' : ''}`);
  for (const f of folders) out(`  ${o.dryRun ? 'would remove' : 'removed'} the empty folder ${f}/`);
  if (o.dryRun) { out('Dry run: nothing was changed.'); return 0; }
  const inUse = removeKept(root);
  if (inUse) { out(`${inUse} is in use: stop npx herewide actions serve, then run this again.`); return 1; }
  const rest: InstallManifest = { ...m, changes: m.changes.filter((c) => c.product !== PRODUCT), folders: m.folders.filter((f) => f.product !== PRODUCT) };
  if (!rest.products.length && !rest.changes.length) deleteManifest(root);
  else writeManifest(root, rest);
  out(results.some((r) => r.outcome === 'kept') ? 'Removed, except the files you changed (above).' : 'Removed: every file is back exactly as it was, and every file HereWide added is gone.');
  out('Uninstall the package too if nothing else uses it: npm uninstall herewide');
  return 0;
}

/** Whether the manifest records anything of `actions init` (for `herewide remove`). */
export function hasRecordedActions(dir: string): boolean {
  try { return (readManifest(resolve(dir))?.changes ?? []).some((c) => c.product === PRODUCT); } catch { return false; }
}


export interface TryOptions {
  /** The project folder: what is configured there is said too (proposal, standalone, keys). */
  dir?: string;
  /** A page of the site, for the analytics check. Default: the home page at the actions' own origin. */
  siteUrl?: string;
  /** Developer detail: every check, as herewide doctor says it. */
  verbose?: boolean;
  projectKey?: string;
  /** HereWide's address, for the analytics checks of herewide doctor. */
  origin?: string;
  env?: NodeJS.ProcessEnv;
}

/** `herewide actions try <address>`. */
export async function actionsTry(address: string | undefined, out: Out, fetcher: typeof fetch = fetch, opts: TryOptions = {}): Promise<number> {
  const code = await tryActions(address, out, fetcher);
  if (code === 2 || !address) return code;
  await connectedSummary(address, code, out, fetcher, opts);
  return code;
}

/** What is connected and what still needs configuring, in the owner's words; the doctor's own checks with --verbose. Never changes the exit code of try. */
async function connectedSummary(address: string, code: number, out: Out, fetcher: typeof fetch, o: TryOptions): Promise<void> {
  const env = o.env ?? process.env;
  const done: string[] = [];
  const todo: string[] = [];
  const notChecked: string[] = [];
  const base = address.replace(/\/+$/, '');
  let offered: string[] = [];
  try { const r = await fetcher(base, { signal: AbortSignal.timeout(10_000) }); const b = await r.json() as Json; if (Array.isArray(b.actions)) offered = (b.actions as Array<{ name: string }>).map((a) => a.name); } catch { /* said above */ }
  if (code === 0) done.push(offered.length ? `AI agents can use ${offered.length} action${offered.length === 1 ? '' : 's'} on this site (${offered.slice(0, 6).join(', ')}${offered.length > 6 ? ', …' : ''}) over MCP, REST and WebMCP.` : 'The actions answer, but nothing is offered yet.');
  else todo.push('The actions do not answer as they should yet (above).');
  // Whether an assistant that connects is told whose tools these are: with only a host name, a real one searched the web instead of using them.
  let named = '';
  try {
    const r = await fetcher(`${base}/mcp`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'herewide-actions-try', version: '1' } } }) });
    const info = ((await r.json() as Json).result as Json | undefined)?.serverInfo;
    if (isObj(info)) {
      if (typeof info.title === 'string') { named = info.title; done.push(`Assistants that connect are told these are the tools of ${info.title}${typeof info.description === 'string' ? ` (${info.description})` : ''}.`); }
      else todo.push(`Your business's name: assistants that connect are only told "${String(info.name)}", so they may not know to use these tools for you. In your actions file: createActions({ business: { name: '…', about: '…' } }).`);
    }
  } catch { /* said above */ }
  if (code === 0) {
    const id = (named || new URL(base).hostname).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'my-site';
    out('');
    out('See it with your own assistant now, then ask it something only your business can answer:');
    out(`  Claude Code   claude mcp add --transport http ${id} ${base}/mcp`);
    out(`  Codex         codex mcp add ${id} --url ${base}/mcp`);
    out('  Claude and ChatGPT on the web or phone reach it once your site is on a public https address.');
  }
  // Analytics: the website line, on the page itself.
  const page = o.siteUrl ?? `${new URL(base).origin}/`;
  let key = o.projectKey ?? env.HEREWIDE_PROJECT_KEY;
  if (!key && o.dir) { try { key = readManifest(resolve(o.dir))?.projectKey ?? undefined; } catch { /* unsafe record: said by remove */ } }
  try {
    const r = await fetcher(page, { signal: AbortSignal.timeout(10_000) });
    const html = await r.text();
    const tag = /<script[^>]*(?:herewide\.js|data-project="pk_)[^>]*>/.exec(html);
    const mark = /herewide:start/.test(html);
    const mine = o.dir ? installedScript(resolve(o.dir)) : null;
    const gated = (tag && /data-consent="external"/.test(tag[0])) || mine?.external;
    if (tag) done.push(`Analytics: the HereWide script is on ${page}${gated ? ' and stays silent until the visitor allows analytics' : ', so visits and sales are measured beside what agents do'}.`);
    else if (mark) done.push(`Analytics: HereWide's installer lines are on ${page}.`);
    else if (mine && (mine.external || mine.byCode)) done.push(`Analytics: installed (${mine.file}); it loads only after the visitor allows analytics, so it is not in the page's HTML until then. Open the site, allow analytics and look at the Install page in HereWide.`);
    else if (mine) todo.push(`Analytics: installed in ${mine.file}, but not in the HTML of ${page}: restart or redeploy the site, or check that the page uses that file.`);
    else todo.push(`Analytics: the HereWide script was not found on ${page} or in this project's files (a script a site adds itself after consent would not show in a page's HTML). Add it with: npx herewide install`);
  } catch { todo.push(`Analytics: ${page} could not be opened from here, so it was not checked.`); }
  if (key && o.dir && o.origin) {
    const checks = await doctor({ dir: o.dir, projectKey: key, origin: o.origin, siteUrl: page, fetcher, files: (() => { try { return readManifest(o.dir!)?.changes.map((c) => c.path); } catch { return undefined; } })() });
    const bad = checks.filter((c) => c.level === 'fail');
    if (bad.length) todo.push(`Analytics checks: ${bad.length} to put right (--verbose shows them; or herewide doctor --site-url ${page}).`);
    if (o.verbose) { out(''); out('herewide doctor:'); for (const c of checks) out(`  ${c.level.padEnd(5)} ${c.message}`); }
  }
  notChecked.push('SITE_HOSTS on your server (the names it answers to; DNS rebinding protection). A server\'s environment cannot be seen from outside: before going live make sure it is set to your site\'s names.');
  // Configuration in the project folder.
  if (o.dir) {
    const dir = resolve(o.dir);
    let p: Proposal | null = null;
    try { p = JSON.parse(readFileSync(join(dir, PROPOSAL_FILE), 'utf8')) as Proposal; } catch { p = null; }
    // The usual reason a first call fails: the site runs on another port than the one the proposal names.
    const asked = typeof p?.apiBaseUrl === 'string' ? p.apiBaseUrl : null;
    const here = /^https?:\/\/[^/]+/.exec(base)?.[0] ?? null;
    if (code !== 0 && p && 'routes' in (p.source ?? {}) && asked && here && asked !== here && !env.API_BASE_URL) todo.push(`Your site answers at ${here}, but the actions may be asking it at ${asked}: start it with API_BASE_URL=${here}, or put that in "apiBaseUrl" in ${PROPOSAL_FILE}.`);
    const file = p?.generated?.file ?? ['herewide-actions.ts', 'herewide-actions.mjs', 'src/herewide-actions.ts', 'src/herewide-actions.mjs'].find((f) => existsSync(join(dir, f)));
    const text = file && existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '';
    if (p && isObj(p.operations)) {
      const hidden = Object.values(p.operations).filter((x) => !x.access && !x.missing).length;
      if (hidden) todo.push(`${hidden} more operation${hidden === 1 ? ' was' : 's were'} found in your code and ${hidden === 1 ? 'is' : 'are'} offered to nobody: give one an access in ${PROPOSAL_FILE} to offer it.`);
    }
    if (/^\s*standalone:\s*true/m.test(text)) todo.push('HereWide account: the actions run on their own, so calls are only printed by your server. To see every agent, action and sale in HereWide, set HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY and remove standalone: true.');
    else if (p?.generated?.serve === 'serve') notChecked.push('Whether calls reach your HereWide account: npx herewide actions serve says so when it starts (HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY).');
    else if (/createActions\(/.test(text)) done.push('HereWide account: calls are reported to HereWide (keys set on the server).');
  }
  out('');
  out('Connected:');
  for (const l of done) out(`  ✓ ${l}`);
  if (!done.length) out('  nothing yet');
  if (todo.length) { out('Still to configure:'); for (const l of todo) out(`  • ${l}`); }
  if (notChecked.length) { out('Not checked from here (try sees what the server answers, not its settings):'); for (const l of notChecked) out(`  - ${l}`); }
}

/** Where the installer's script is in the project (herewide install writes a herewide:start block, a data-project line, or a component that adds it), and whether it waits for consent. */
function installedScript(dir: string): { file: string; external: boolean; byCode: boolean } | null {
  const files: string[] = [];
  try { for (const c of readManifest(dir)?.changes ?? []) if (c.product !== 'actions') files.push(c.path); } catch { /* unsafe record */ }
  try { const t = detectTarget(dir); if (t) files.push(t.path); } catch { /* none */ }
  for (const f of [...new Set(files)]) {
    let src = '';
    try { src = readFileSync(join(dir, f), 'utf8'); } catch { continue; }
    if (!/herewide:start|data-project="pk_|dataset\.project = 'pk_|esc_attr\( 'pk_/.test(src)) continue;
    return { file: f, external: /data-consent="external"|dataset\.consent = 'external'|data-consent=\{?['"]external/.test(src), byCode: /dataset\.project = '/.test(src) };
  }
  return null;
}

async function tryActions(address: string | undefined, out: Out, fetcher: typeof fetch): Promise<number> {
  if (!address || !/^https?:\/\//.test(address)) { out('Usage: herewide actions try <address of your actions, e.g. http://localhost:3000/api/actions>'); return 2; }
  const base = address.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown; went?: string; asks?: boolean } | null> => {
    try { const r = await fetcher(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) }); const asks = r.status === 401 && /resource_metadata=/i.test(r.headers.get('www-authenticate') ?? ''); const t = await r.text(); let body: unknown = t; try { body = JSON.parse(t); } catch { /* text */ } return { status: r.status, body, ...(asks ? { asks } : {}), ...(r.redirected ? { went: new URL(r.url).pathname } : {}) }; } catch { return null; }
  };
  const list = await ask('');
  if (!list) { out(`Nothing answers at ${base}. Is your server running, and is this the address of your actions?`); return 1; }
  if (list.went && !(isObj(list.body) && Array.isArray(list.body.actions))) {
    const at = new URL(base).pathname;
    out(`${base} was answered by your site's own check, which sent it on to ${list.went}. AI agents have no account there, so they would never reach your actions.`);
    out(`Leave this address out where that check (often in proxy.ts or middleware.ts) sends people to the sign-in page, and only there: if (!signedIn && !request.nextUrl.pathname.startsWith('${at}/')) return NextResponse.redirect(…);`);
    out('Everything else it does should go on for this address too, above all a header it sets or takes off to say who is signed in. Your actions decide for themselves who may do what.');
    return 1;
  }
  if (list.status !== 200 || !isObj(list.body) || !Array.isArray(list.body.actions)) { out(`${base} answered ${list.status}, not a list of actions. Is this the address you gave actions.http()?`); return 1; }
  const acts = list.body.actions as Array<{ name: string; title?: string; risk: string; input?: Json }>;
  out(`What an AI agent that is not signed in sees at ${base}:`);
  // (try asks over HTTP only: it cannot see the server's settings, such as SITE_HOSTS, or its files.)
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
  // Asked for the customer's permission before anything is shown: that is how an MCP server with a sign-in of its own answers, not a fault.
  const asks = !!(init?.asks && tools?.asks);
  lines.push(['MCP', asks || (init?.status === 200 && Array.isArray(toolList)), asks ? `${base}/mcp (asks your customer to sign in and allow it first; add it to Claude, ChatGPT or Cursor as a remote MCP server)` : Array.isArray(toolList) ? `${base}/mcp (${toolList.length} tools; add it to Claude, ChatGPT or Cursor as a remote MCP server)` : `no tools list (${tools?.status ?? 'no answer'})`]);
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
    const needs = acts.filter((a) => a.risk === 'read').map((a) => {
      const props = isObj(a.input?.properties) ? a.input!.properties as Record<string, Json> : {};
      const req = Array.isArray(a.input?.required) ? a.input!.required as string[] : [];
      const field = req.find((k) => { const q = props[k]; return !isObj(q) || !(Array.isArray(q.enum) && q.enum.length || q.example !== undefined || (Array.isArray(q.examples) && q.examples.length) || q.default !== undefined); });
      return { name: a.name, field };
    });
    if (needs.length) out(`No read action was called: ${needs.slice(0, 4).map((n) => `${n.name} needs a value for "${n.field ?? 'its input'}"`).join('; ')}. try does not invent values: give that field an enum or \`examples\` in its input schema (for example examples: ['sourdough']) and try will call it.`);
    else out('No read action to call. try never calls an action that changes something.');
    return lines.every((l) => l[0] === 'UCP checkout' || l[1]) ? 0 : 1;
  }
  if (asks) { out(`${read.a.name} was not called: over MCP a customer allows the assistant first, and try is nobody's assistant.`); return lines.every((l) => l[0] === 'UCP checkout' || l[1]) ? 0 : 1; }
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
