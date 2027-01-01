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
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { bytesOf, canTake, readFileSync, textOf, writeFileSync } from './your-bytes';
import { dirname, join, relative, resolve } from 'node:path';
import { securityOf, type OperationSecurity } from './actions/openapi-security';
import { blankComments, discover, readJson, readSmall, walk, findCodeActions, isFileKind, isSignInReason, sensitiveWords, type CodeAction } from './discover-actions';
import { MARK, PROPOSAL_FILE, apiHeadersIn, checkProposal, generatedSource, lookUp, manualMount, mergeProposal, offerToPut, startsAnyway, stopsWithout, mountEdit, nextAppRoute, nextPagesRoute, oldMount, operationLacks, orOff, routeFile, safeCreate, proposalFrom, servedNames, stripMount, UNDESCRIBED, updateRegions, type Finding, type Proposal, type ProposedOp, type ServeKind } from './discover-plan';
import type { AssistantsPlan } from './actions/assistants';
import { localAddress, portsSeen, siteCode } from './assistant-login';
import { patchLines } from './patch';
import { projectKeyHere, websiteChecks } from './website-checks';
import { isUnchecked, servingFinding } from './wiring';
import { accessCheck, actionsEdit, CUSTOMERS_MARK, importPath, isSet, stripCustomers } from './assistant-access';
import { changedLines, neededByYou, notFinished, packageUses, settingsLeft, settingsLines, showLines, usedLine, writtenByHand } from './by-hand';
import { nodeNeeded, olderVersion, packageMissing, uninstallLine } from './package-step';
import { besideLine, severalLines, severalProjects } from './several-projects';
import { joined, splitLines } from './own-lines';
import { nameOperations, otherLanguage, removeKept, servedCode, SERVE_PORT, UNNAMED } from './actions-serve';
import { businessFrom, businessLines, type GuessedBusiness } from './business-name';
import { endingFor } from './import-ending';
import { detectTarget } from './install';
import { MANIFEST_FILE, clearPending, deleteManifest, diff, isAsLeft, lf, readManifest, recoveredLines, recoverPending, removeEmptyFolders, safeRecordedPath, sha256, snapshot, undo, undoOrder, without, wouldBreak, writeManifest, writePending, type Change, type InstallManifest, type Undo } from './manifest';
import { forgetPermissions } from './forget-permissions';
import { defaultOrigin, VERSION } from './origin';
import { tryAsCustomer, type CustomerTry } from './assistant-try';
import { detectSite } from './architecture';
import { dirArg, nextJson, nextLine, oneLine, shellArg, type Next, type Report } from './verify';

type Out = (line: string) => void;
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

export { olderVersion };
export interface InitOptions { dir: string; from?: string; dryRun?: boolean; /** With dryRun: every line it would write, as a patch. */ verbose?: boolean; force?: boolean; /** For a website whose customers may bring an assistant: nothing is offered by itself, and no first action is made up. */ forAssistants?: boolean; /** Told what it writes (or would write). */ collect?: (writes: Array<{ rel: string; text: string; what: string }>) => void }
interface Op { id: string; method: string; path: string; summary: string; /** It has no summary and no description. */ undescribed?: boolean; /** What the description says about sign-in for it (its own security, else the global one). */ security?: OperationSecurity }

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
      ops.push({ id: op.operationId, method: m.toUpperCase(), path, summary: String(op.summary ?? op.description ?? '').split('\n')[0]!.slice(0, 100), ...([op.summary, op.description].some((x) => typeof x === 'string' && x.trim()) ? {} : { undescribed: true }), security: securityOf(spec, op) });
    }
  }
  return { ops, unnamed };
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().replace(/^(\d)/, 'op_$1').slice(0, 60) || 'operation';

/** The actions file's text. `ts`: TypeScript; `specPath`: the description, relative to the file. */
export function actionsSource(o: { ts: boolean; next: boolean; /** CommonJS TypeScript: no import.meta. */ cjs?: boolean; business?: GuessedBusiness | null; spec?: { relPath: string; ops: Op[] } }): string {
  const L: string[] = [];
  L.push(`// HereWide Actions: what AI agents may do on this site, and who may do it. Written by \`npx herewide actions init\`; it is yours to change.`);
  L.push(`// Every action here is offered over REST, MCP and WebMCP (browser agents) from one route, with the same rules. Docs: https://github.com/HereWide/herewide-js/blob/main/docs/actions.md`);
  L.push(`import { createActions as herewideCreate${o.spec ? ', fromOpenAPI' : ''} } from 'herewide/actions';`);
  if (o.spec) L.push(`import { readFileSync } from 'node:fs';`);
  L.push('', ...safeCreate(o.ts), '');
  L.push(`export const actions = createActions({`);
  L.push(...businessLines(o.business ?? null));
  L.push(`  // Nothing is sent anywhere. To see every call in HereWide and change the rules there without a release: npx herewide actions connect`);
  L.push(`  // It sets HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY and takes this line out. Without this line and without both of them the actions are off, and your log says so.`);
  L.push(`  standalone: true,`);
  L.push(`  // One line per call while you develop: which way in, which agent, which action, the outcome, how long.`);
  L.push(`  onEvent: (e${o.ts ? ": import('herewide/actions').ActionEvent" : ''}) => { if (process.env.NODE_ENV !== 'production' || e.risk !== 'read') console.log(\`[actions] \${e.via} · \${e.agent ?? 'unnamed agent'} (\${e.identity}) · \${e.action} · \${e.uncertain ? 'sent' : e.status}\${e.reason ? \` (\${e.reason})\` : ''} · \${Math.round(e.ms)} ms\`); },`);
  L.push(`});`);
  L.push('');
  if (o.spec) {
    L.push(`// Your existing API, from its OpenAPI description. Only the operations named below are offered, and only to whom their access says.`);
    L.push(`//   access: 'public'          anybody, including any AI agent`);
    L.push(`//   access: 'verified-agent'  an agent that proves who it is with a signed request`);
    L.push(`//   access: 'signed-in'       one of your own signed-in customers (give createActions a user() check)`);
    L.push(`//   no access                 nobody from outside: only your own code (actions.call)`);
    L.push(`// A change (anything but GET) also needs a risk: 'write', or 'purchase' with terms (your price, never the agent's).`);
    // Its path in the project: a build may put this file one folder deeper.
    const name = posix(o.spec.relPath).replace(/^(?:\.\.?\/)+/, '');
    L.push(`const specUrl = ${lookUp(o.ts, !!o.cjs, encodeURI(name))};   // beside this file or in a folder above it`);
    L.push('function herewideOffer() {', `if (!specUrl) throw new Error('${name.replace(/'/g, "\\'")} is not in the folder of the actions file or any folder above it, and has to be deployed with your build');`);
    L.push(`const api = fromOpenAPI(JSON.parse(readFileSync(specUrl, 'utf8')), {`);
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
      if (read && !protectedBy && !sensitive.length && !op.undescribed) L.push(`    ${key}: { access: 'public', name: '${snake(op.id)}' },   ${note}`);
      else if (read) L.push(`    ${key}: { name: '${snake(op.id)}' /* , access: 'signed-in' */ },   ${note.slice(0, 80)} (${protectedBy ? `${protectedBy} in your OpenAPI` : sensitive.length ? `looks sensitive: ${sensitive.join(', ')}` : 'no summary in your OpenAPI: add description: \'…\' with the access'}: your decision)`);
      else L.push(`    ${key}: { name: '${snake(op.id)}' /* , access: 'verified-agent', risk: 'write' */ },   ${note}`);
    }
    L.push(`  },`);
    L.push(`});`);
    L.push(`for (const d of api.definitions) actions.define(d);`, '}', orOff(o.ts, 'herewideOffer();', name));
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

/** What a run says that stopped before it wrote, because a file would not have loaded any more (wouldBreak). lines: shown, or said to stand above already. */
function sayBroken(b: { path: string; was: string; now: string }, out: Out, lines: 'put in' | 'taken out' | 'above'): void {
  out(`Nothing was written: ${b.path} would no longer have been valid JavaScript after this change, which is a fault of HereWide's installer. It is as it was.`);
  if (lines === 'above') { out('The lines it meant to put there are the ones named above, to add by hand.'); return; }
  const rows = (s: string) => s.split(/\r?\n/), [from, to] = lines === 'put in' ? [b.was, b.now] : [b.now, b.was], had = new Set(rows(from));
  out(lines === 'put in' ? '  The lines it meant to put there, to add by hand:' : '  The lines it meant to take out, to take out by hand:');
  for (const l of rows(to).filter((x) => x.trim() && !had.has(x)).slice(0, 40)) out(`       ${l.trim()}`);
}

/** Writes the files and records the step in .herewide/install.json (product "actions"), as `herewide install` records its own. */
export function writeRecorded(root: string, writes: Array<{ rel: string; text: string }>, out: Out, product: string = PRODUCT, forAssistants = false): boolean {
  let manifest: InstallManifest | null;
  try { manifest = readManifest(root); } catch (e) { out((e as Error).message); return false; }
  for (const w of writes) if (safeRecordedPath(root, w.rel) === null) { out(`${w.rel} is a link, or leads outside this folder: nothing was written.`); return false; }
  // A file saved in an encoding that cannot hold what would be put into it (your-bytes.ts): nothing is written anywhere, and it is named.
  for (const w of writes) if (!canTake(join(root, w.rel), w.text)) { out(`${w.rel} is not saved as UTF-8, and what HereWide would put into it cannot be written in its own encoding, so nothing was written. Save that file as UTF-8 and run this again.`); return false; }
  // Every file, before the first is written: then nothing has to be put back.
  const broken = wouldBreak(root, writes.map((w) => ({ path: w.rel, content: w.text })));
  if (broken) {
    sayBroken(broken, out, product === PRODUCT ? 'put in' : 'above');
    if (product !== PRODUCT && manifest?.changes.some((c) => c.product === PRODUCT)) out('HereWide Actions, set up before this step, are still here and work without it. To take them out: npx herewide actions remove');
    return false;
  }
  const m: InstallManifest = manifest ?? { generatedBy: 'herewide install', version: 1, architecture: null, origin: defaultOrigin(), projectKey: null, products: [], changes: [], folders: [] };
  const before = snapshot(root);
  // The exact earlier bytes first, so a stop at any moment is put right on the next run.
  writePending(root, writes.map((w) => ({ path: w.rel, content: w.text })));
  for (const w of writes) { mkdirSync(dirname(join(root, w.rel)), { recursive: true }); writeFileSync(join(root, w.rel), w.text); }
  const d = diff(product, before, snapshot(root));
  // What giving your customers to the actions put into a file since is that product's own, and comes out with it: the actions' record is of the file without it.
  const bare = (b: Buffer) => (product === PRODUCT ? bytesOf(stripCustomers(textOf(b)), b) : b);
  for (const c of d.changes) {
    const earlier = m.changes.find((x) => x.path === c.path && x.product === product);
    if (!earlier) { m.changes.push(c); continue; }
    const was = before.files.get(c.path);
    const untouched = was !== undefined && (isAsLeft(was, earlier) || isAsLeft(bare(was), earlier));
    // A file HereWide made and the developer has changed since is never deleted by remove: its record keeps what HereWide last left, so it reads as changed.
    if (earlier.action === 'created' && !untouched) continue;
    if (earlier.action === 'edited' && !untouched) earlier.before = null;
    const left = bare(readFileSync(join(root, c.path)));
    earlier.after = sha256(left);
    earlier.afterLf = sha256(lf(left));
  }
  for (const f of d.folders) if (!m.folders.some((x) => x.path === f.path)) m.folders.push(f);
  if (product === PRODUCT) { if (forAssistants) m.actionsFor = 'assistants'; else delete m.actionsFor; }
  m.versions = { ...(m.versions ?? {}), [product]: VERSION };
  writeManifest(root, m);
  clearPending(root);
  return true;
}

/* ------------------------------------------------------------------------------------------------ init */

/**
 * Why nothing may be written here yet: what is written uses what this version of the package has, and an older one in the website would stop it. The package is
 * looked for as Node looks: from the folder's real path upwards. null: it is new enough, or not there. instead: the command of that older version, if it has one.
 */
export function packageTooOld(dir: string, instead?: string): string | null {
  for (let at = realpathSync(dir); ; at = dirname(at)) {
    const f = join(at, 'node_modules/herewide/package.json');
    if (!existsSync(f)) { if (dirname(at) === at) return null; continue; }
    let v: unknown;
    try { v = (JSON.parse(readFileSync(f, 'utf8')) as Json).version; } catch { return `${posix(f)} cannot be read, so the version of herewide in this website is not known. Run npm install herewide@${VERSION} first. Nothing was written.`; }
    return typeof v === 'string' && olderVersion(v, VERSION) ? `This is the installer of herewide ${VERSION}; this website has herewide ${v}. Run npm install herewide@${VERSION} first${instead ? `, or use the installer that came with it: npx herewide@${v} ${instead}` : ''}. Nothing was written.` : null;
  }
}

/** Whether the plan here is still exactly what HereWide wrote, apart from what `install --products assistants` put into it. */
function planAsLeft(dir: string): boolean {
  try { const now = readFileSync(join(dir, PROPOSAL_FILE)); return !!readManifest(dir)?.changes.some((c) => c.path === PROPOSAL_FILE && c.product === PRODUCT && (isAsLeft(now, c) || isAsLeft(Buffer.from(stripCustomers(now.toString('utf8'))), c))); } catch { return false; }
}
/** `herewide actions init`. */
export async function actionsInit(o: InitOptions, out: Out): Promise<number> {
  const dir = resolve(o.dir);
  const other = existsSync(dir) ? otherLanguage(dir, readdirSync(dir)) : null;
  const several = other || existsSync(join(dir, PROPOSAL_FILE)) ? null : severalProjects(dir, !!o.from);
  if (several) { for (const l of severalLines(o.dir, several, 'actions init').lines) out(l); return 1; }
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
  const old = packageTooOld(dir, 'actions init');
  if (old) { out(old); return 1; }
  if (!o.dryRun) {
    const back = recoverPending(dir);
    if (back) for (const l of recoveredLines(back)) out(l);
  }
  let pkg: Json = {};
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Json; } catch { /* unreadable */ }
  const deps = { ...(isObj(pkg.dependencies) ? pkg.dependencies : {}), ...(isObj(pkg.devDependencies) ? pkg.devDependencies : {}) };
  const beside = besideLine(o.dir, 'actions init'); if (beside) out(beside);
  const d = discover(dir);
  if (d.taken.length) {
    out(`Your website has routes of its own at /api/actions, where HereWide's would answer instead of them: ${d.taken.slice(0, 6).map((x) => `${x.file}:${x.line} (${x.path})`).join(', ')}${d.taken.length > 6 ? ` and ${d.taken.length - 6} more` : ''}. Nothing was written.`);
    out('This command has no option for another address. The actions can be served at another one by a line of your own: node_modules/herewide/docs/frameworks.md, "At another address". Or move your own routes, then run this again.');
    return 1;
  }
  if (o.from) return starterInit(o, out, dir, deps);
  const spec = d.openapi.find((f) => !f.error && f.operations > 0);
  const unread = !spec && !o.forAssistants ? routesNotRead(deps) : null;
  if (unread && !d.routes.length) out(`Found: ${unread.name}, ${d.typescript ? 'TypeScript' : 'JavaScript'}${d.packageManager ? `, ${d.packageManager}` : ''}.`);
  else out(`Found: ${d.server?.name ?? 'no server framework'}, ${d.typescript ? 'TypeScript' : 'JavaScript'}${d.packageManager ? `, ${d.packageManager}` : ''}. ${d.routes.length} route${d.routes.length === 1 ? '' : 's'} in your code; ${spec ? `OpenAPI description ${spec.file} (${spec.operations} operations)` : 'no OpenAPI description'}.`);
  for (const f of d.openapi) if (f.error) out(`  ${f.file}: ${f.error}.`);
  if (!spec && !d.routes.length && !o.forAssistants) {
    // A website of pages and no server code (a plumber's or a café's own site): there is nothing for an agent to call, and a starter action would have
    // nowhere to run. Say so, and point at what does help, rather than writing files. A new Node project without pages still gets a first action.
    if (unread) {
      out(`HereWide does not read ${unread.name} routes yet, so it cannot say what they do. Nothing was written.`);
      for (const l of unread.how) out(`  ${l}`);
      return 0;
    }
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

  if (unread) out(`  Your ${unread.name} routes are not among them: HereWide does not read those yet.`);

  // What to write, and where.
  const proposalPath = join(dir, PROPOSAL_FILE);
  let existing: Proposal | null = null;
  if (existsSync(proposalPath)) {
    try { existing = readJson(proposalPath) as Proposal; } catch { out(`${PROPOSAL_FILE} is not valid JSON: put it right (or delete it), then run this again. Nothing was written.`); return 1; }
    const broken = isObj(existing) && isObj(existing.operations) ? Object.entries(existing.operations).find(([, x]) => operationLacks(x)) : null;
    if (broken) { out(`${PROPOSAL_FILE}: ${broken[0]} ${operationLacks(broken[1])!}: put it right (or delete that operation), then run this again. Nothing was written.`); return 1; }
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
  const mountText = d.mount ? readFileSync(join(dir, d.mount.file), 'utf8') : '';
  const portMatch = /\.listen\(\s*(\d{2,5})\b/.exec(mountText) ?? /\bPORT\s*(?:\?\?|\|\|)\s*['"]?(\d{2,5})\b/.exec(mountText) ?? (isObj(pkg.scripts) ? /next\s+(?:dev|start)\b[^&|]*?(?:-p|--port)\s+(\d{2,5})/.exec(String((pkg.scripts as Json).dev ?? '')) : null);
  const written = portMatch ? { port: Number(portMatch[1]), from: d.mount?.file ?? 'package.json' } : localAddress(siteCode(dir));
  // Its framework's own, where nothing says another one.
  const address = written.from ? written : own === 'sveltekit' ? { port: 5173, from: d.server!.name } : own === 'astro' ? { port: 4321, from: d.server!.name } : next ? { port: 3000, from: d.server!.name } : written;
  const plan = /^http:\/\/localhost:(\d+)$/.exec(typeof existing?.apiBaseUrl === 'string' ? existing.apiBaseUrl : '')?.[1], port = !address.from && plan ? Number(plan) : address.port, guessed = !address.from && (!plan || plan === '3000');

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
  let routeLeft = false; // a route file of yours, or one you changed
  let takenOut = false; // HereWide's lines are not in the server file, where an earlier run was
  let inPlace = ''; // why HereWide's lines in the server file were left as they are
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
    else if (stripCustomers(now.replace(/\r\n/g, '\n')) !== text) { routeLeft = true; out(`  ${routeRel} is there already and differs from what HereWide writes: left as it is.`); }
    for (const a of r.also ?? []) if (!existsSync(join(dir, a.rel)) || o.force) writes.push({ rel: a.rel, text: a.text, what: 'new: the same, for the address itself' });
    if (own === 'astro' && !Object.keys(deps).some((k) => /^@astrojs\/(node|vercel|netlify|cloudflare)$|astro-(sst|bun|deno|aws)/.test(k))) manual.push('Astro answers requests only with a server adapter, and this project has none: npx astro add node (or vercel, netlify, cloudflare).');
  } else if (kind === 'next-app' || kind === 'next-pages') {
    const appOrPages = kind === 'next-app' ? d.nextAppDir! : existsSync(join(dir, 'src/pages')) ? 'src/pages' : 'pages';
    routeRel = kind === 'next-app' ? `${appOrPages}/api/actions/[[...path]]/route.${ts ? 'ts' : 'js'}` : `${appOrPages}/api/actions/[[...path]].${ts ? 'ts' : 'js'}`;
    const imp = rel(dirname(join(dir, routeRel)), fileAbs).replace(/\.ts$/, '');
    const text = kind === 'next-app' ? nextAppRoute(imp) : nextPagesRoute(imp);
    const now = existsSync(join(dir, routeRel)) ? readFileSync(join(dir, routeRel), 'utf8') : null;
    if (now === null || o.force) writes.push({ rel: routeRel, text, what: now === null ? 'new: the route that serves the actions (REST, MCP, WebMCP)' : 'replaced (--force)' });
    else if (stripCustomers(now.replace(/\r\n/g, '\n')) !== text) { routeLeft = true; out(`  ${routeRel} is there already and differs from what HereWide writes: left as it is.`); }
  } else if (d.mount && ['express', 'koa', 'fastify', 'hono', 'node'].includes(d.mount.kind)) {
    mountRel = d.mount.file; // its lines are written below, once it is known what the actions file gives them
  } else manual.push(...manualMount(kind ?? 'node', `./${posix(fileRel)}`));

  const generated: Proposal['generated'] = { file: fileRel, serve, ...(mountRel ? { mount: mountRel } : {}), ...(routeRel ? { route: routeRel } : {}) };
  // What the actions file already sends as apiHeaders: one fixed credential for every caller keeps reads that nothing protects from being offered by themselves.
  const fresh = proposalFrom(d, { generated, apiBaseUrl: existing?.apiBaseUrl ?? `http://localhost:${port}`, ...(useSpec ? { openapi: { file: spec!.file, ops } } : {}), sensitive: sensitiveWords, apiHeaders: apiHeadersIn(existsSync(fileAbs) ? readFileSync(fileAbs, 'utf8') : null) });
  if (o.forAssistants) for (const x of Object.values(fresh.operations)) if (x.access) { x.review = `Offered to nobody until you give it an access (init would suggest "${x.access}").`; x.access = null; }
  let proposal = fresh;
  let added: string[] = Object.keys(fresh.operations);
  let gone: string[] = [];
  if (existing) ({ proposal, added, gone } = mergeProposal(existing, fresh));
  // 3000 is what HereWide writes where it finds no port. Where the plan is as HereWide left it, and the project shows one port and nothing else that listens, it is put right; otherwise it is only said.
  const off = existing && plan === '3000' && address.from && address.port !== 3000 && !existing.source?.openapi;
  const seen = off ? portsSeen(siteCode(dir)) : null, sole = !!seen && seen.calls <= 1 && [...seen.ports.keys()].every((x) => x === address.port) && !isSet(dir, 'PORT'), moved = sole && planAsLeft(dir);
  if (moved) proposal.apiBaseUrl = `http://localhost:${address.port}`;
  const proposalText = `${JSON.stringify(proposal, null, 2)}\n`;
  if (!existing) writes.unshift({ rel: PROPOSAL_FILE, text: proposalText, what: `new: the proposal you review (${Object.keys(proposal.operations).length} operations, ${Object.values(proposal.operations).filter((x) => x.access).length} offered)` });
  else if (moved || added.length || gone.length || JSON.stringify(existing.generated) !== JSON.stringify(proposal.generated)) writes.unshift({ rel: PROPOSAL_FILE, text: proposalText, what: `updated: ${added.length} new operation(s) added (offered to nobody until you review them: see "review")${gone.length ? `, ${gone.length} no longer found (marked "missing")` : ''}${moved ? `; "apiBaseUrl" is http://localhost:${address.port} now, from ${address.from}: the 3000 there was HereWide's own, not yours` : ''}; nothing you wrote was changed` });

  const plain = generatedSource({ ts, next, cjs, business: businessFrom(dir, pkg), planRel: rel(dirname(fileAbs), proposalPath), ...(next && useSpec ? { specRel: rel(dirname(fileAbs), join(dir, spec!.file)) } : {}), serve });
  // A re-run keeps what `install --products assistants` put into the generated lines.
  const has = existsSync(fileAbs) && !o.force && readFileSync(fileAbs, 'utf8').includes(CUSTOMERS_MARK);
  const source = has ? actionsEdit(plain, importPath(dir, fileRel, posix(join(dirname(fileRel), `herewide-customers.${ts ? 'ts' : 'mjs'}`)))) ?? plain : plain;
  let gives = servedNames(source), left = 0, away = 0;
  if (!existsSync(fileAbs)) writes.splice(1, 0, { rel: fileRel, text: source, what: `new: the actions (${source.split('\n').length - 1} lines, read from ${PROPOSAL_FILE})` });
  else {
    const now = readFileSync(fileAbs, 'utf8');
    if (/herewide:generated:start/.test(now) && !o.force) {
      const u = updateRegions(now, source);
      if (u.updated.length) writes.splice(1, 0, { rel: fileRel, text: u.text, what: `updated: the generated block${u.updated.length === 1 ? '' : 's'} ${u.updated.join(', ')} (everything outside ${u.updated.length === 1 ? 'it' : 'them'} is as it was)` });
      // The server may ask only for what HereWide's own block gives, in this run.
      if ([...u.missing, ...u.left.map((b) => b.name)].includes('serve')) gives = [];
      if (u.missing.length) out(`  ${fileRel}: the block${u.missing.length === 1 ? '' : 's'} ${u.missing.join(', ')} ${u.missing.length === 1 ? 'was' : 'were'} removed by you: not put back.`);
      for (const b of u.left) {
        out(`  ${fileRel}: the block ${b.name} ${b.why === 'changed' ? 'was changed by hand, so it was left as it is' : b.why === 'marker' ? 'has lost one of the two marker lines around it, so HereWide cannot say where it ends, and it was left as it is' : b.why === 'lines' ? 'is not word for word one that HereWide wrote, so it was left as it is' : `was left as it is, because your website may use names that would come or go with it (${b.names.join(', ')})`}.`);
        out('    This version would have written there (keep lines of your own outside the block):');
        for (const l of b.would) out(`       ${l}`);
      }
      left = u.left.length; away = u.missing.length;
      if (!startsAnyway(u.text)) out(`  ${stopsWithout(fileRel)} Put the lines above in place of the old ones, with what you added.`);
    } else if (o.force) writes.splice(1, 0, { rel: fileRel, text: source, what: 'replaced (--force)' });
    else { out(`Already there: ${fileRel}, not written by this command (no herewide:generated blocks). Nothing was written (--force replaces it).`); return 1; }
  }

  // The server's lines name what the actions file exports, and a name that is not there stops the website: they are written only where HereWide's own block gives it.
  if (mountRel && d.mount) {
    const byPath = d.mount.kind === 'koa' || d.mount.kind === 'fastify' || d.mount.kind === 'hono';
    const there = mountText.includes(MARK), older = there && oldMount(mountText);
    // Written by hand from the lines this command prints counts as well: they bring `answers` in from the actions file.
    const knows = /\bherewideAnswers\b/.test(mountText) || /\{[^{}]*\banswers\b[^{}]*\}\s*(?:from|=\s*require\()\s*['"][^'"]*herewide-actions/.test(mountText);
    if (!there || older || (byPath && !knows)) {
      const needs = [...(there ? [] : [d.mount.kind === 'hono' ? 'handler' : d.mount.kind === 'node' ? 'withActions' : 'listener']), ...(byPath ? ['answers'] : [])];
      const lacks = needs.filter((n) => !gives.includes(n));
      // An earlier run was here, and none of its lines is: somebody took them out, or serves the actions in a way of their own. Neither is undone.
      takenOut = !there && existing?.generated?.mount === mountRel;
      const e = lacks.length || takenOut ? null : mountEdit(mountText, d.mount, importOf(mountRel));
      if (e) writes.push({ rel: e.file, text: e.text, what: older ? `${e.added.length} line${e.added.length === 1 ? '' : 's'} written anew, so that an assistant also finds how your customers sign in (/.well-known/…), each ending in ${MARK}:` : `${e.added.length} line${e.added.length === 1 ? '' : 's'} added, each ending in ${MARK}:`, lines: e.added.map((a) => `${String(a.line).padStart(5)} + ${a.text.trim()}`) });
      else {
        if (there) inPlace = lacks.length ? `were left as they are, because the block serve in ${fileRel} was` : 'are not as it wrote them, so they were left as they are';
        if (lacks.length) manual.push(`// first, see that ${fileRel} exports ${lacks.join(' and ')}, from its actions.http('/api/actions', { hosts })`);
        manual.push(...manualMount(d.mount.kind, importOf(mountRel)));
      }
    }
  }

  o.collect?.(writes);
  const patch = o.dryRun && o.verbose ? patchLines(writes.map((w) => ({ rel: w.rel, was: existsSync(join(dir, w.rel)) ? readFileSync(join(dir, w.rel), 'utf8') : null, now: w.text }))) : [];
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
    const why = [x.review ? (x.review.startsWith('New since') ? 'new since your last review' : x.review === UNDESCRIBED ? 'your OpenAPI does not say what it does' : 'apiHeaders sends your own credential to every caller') : '', x.security ? `${x.security} in your OpenAPI` : '', x.sensitive?.length ? `looks sensitive: ${x.sensitive.join(', ')}` : ''].filter(Boolean);
    return why.length ? why.join('; ') : x.method === 'ANY' ? 'say its method first' : x.risk === 'read' ? (x.note ?? 'a read') : 'a change';
  };
  for (const [id, x] of hidden.slice(0, 40)) out(row(id, x, whyHidden(x)));
  if (hidden.length > 40) out(`    … and ${hidden.length - 40} more`);
  const decide = hidden.filter(([, x]) => !x.missing && x.risk === 'read' && (x.security?.startsWith('requires') || x.sensitive?.some(isSignInReason)));
  if (decide.length) out(`Need your decision (${decide.length}): ${decide.slice(0, 6).map(([, x]) => `${x.method} ${x.path}`).join(', ')}${decide.length > 6 ? ' …' : ''}. Your API protects ${decide.length === 1 ? 'it' : 'them'} (above), so a GET is not offered to everybody: give "signed-in" with apiHeaders sending that person's own credential, or set "exposeProtected": true with another access once you have decided.`);
  for (const s of d.skipped.slice(0, 10)) out(`  Not offered: ${s.file}:${s.line}: ${s.why}.`);
  out('');
  if (!o.dryRun && writes.length && !writeRecorded(dir, writes.map((w) => ({ rel: w.rel, text: w.text })), out, PRODUCT, !!o.forAssistants)) return 1;
  if (!writes.length) out(left || away || routeLeft || manual.length ? 'Nothing was written.' : 'Everything is up to date: nothing to write.');
  else out(o.dryRun ? 'Would write (nothing is written in a dry run):' : 'Wrote:');
  for (const w of writes) { out(`  ${w.rel.padEnd(36)} ${w.what}`); for (const l of w.lines ?? []) out(`    ${l}`); }
  if (writes.length) for (const l of patch) out(l);
  const node = mountRel && (cjs || d.mount?.module === 'cjs') ? nodeNeeded(dir, mountRel) : null, pack = packageMissing(dir);
  if (node) out(`Note: ${node}`);
  if (!o.dryRun && writes.length) out(`Recorded in ${MANIFEST_FILE}: npx herewide actions remove takes out exactly this.`);
  out('');
  if (seen && !sole) { out(`${PROPOSAL_FILE} says your website answers at http://localhost:3000, and that was left as it is. HereWide saw ${[...new Map([[address.port, address.from], ...seen.ports])].map(([x, f]) => `port ${x} in ${f}`).join(', ')}${seen.calls > 1 ? `, ${seen.calls} places that listen` : ''}${isSet(dir, 'PORT') ? ', PORT in your settings' : ''}, and cannot say from that which one your website answers at. If it is not 3000, put "apiBaseUrl" right there.`); out(''); }
  if (sole && !moved) { out(`${PROPOSAL_FILE} says your website answers at http://localhost:3000, and ${address.from} says port ${address.port}. If you did not write 3000 there yourself, write "apiBaseUrl": "http://localhost:${address.port}": your actions call your website there.`); out(''); }
  if (guessed) { out(`Your website's address on this computer: http://localhost:${port} is a guess, as HereWide found no port in your code, package.json or README. If it is another one, write it as "apiBaseUrl" in ${PROPOSAL_FILE}: your actions call your website there. And use it in place of http://localhost:${port} below.`); out(''); }
  if (pack) { out(`First: ${pack.why}.`); out(`  ${pack.run}`); out(''); }
  out('Next:');
  let n = 1;
  if (manual.length) { out(`  ${n++}. ${own ? 'First' : takenOut ? `Serve it, if it is not served: none of HereWide's lines is in ${mountRel}, where an earlier run was, so they were not written again. If somebody took them out on purpose, leave it so. Otherwise add these` : inPlace ? `Serve it: the lines of HereWide in ${mountRel} ${inPlace}. Put these in their place, with what you added` : 'Serve it: add these lines to your server (no single safe place was found for them)'}:`); for (const l of manual) out(`       ${l}`); }
  out(`  ${n++}. Review ${PROPOSAL_FILE}: give each operation agents may use an access ("verified-agent" is a good start for changes), or leave null.`);
  out(`  ${n++}. npx herewide actions check   (what is offered, what is missing, before anything is served)`);
  out(`  ${n++}. Start your server, then: npx herewide actions try http://localhost:${port}/api/actions`);
  const byHand = left + (manual.length && !takenOut ? 1 : 0) + (pack ? 1 : 0);
  if (byHand) out(notFinished(byHand));
  if (takenOut) out(`Not served by HereWide's lines: whether ${mountRel} should have them again is for the owner of the website to say (above).`);
  return 0;
}

/** A framework whose routes HereWide does not read, and the way that works today. Saying "no server framework" of such a project would be wrong. */
function routesNotRead(deps: Json): { name: string; how: string[] } | null {
  const has = (test: RegExp) => Object.keys(deps).some((d) => test.test(d));
  const from = 'npx herewide actions init --from openapi.json --dry-run';
  if (has(/^@nestjs\/core$/)) return { name: 'NestJS', how: [
    'NestJS can describe its own API, and HereWide reads that description:',
    '1. Add @nestjs/swagger, if it is not there, and save its document once: writeFileSync(\'openapi.json\', JSON.stringify(SwaggerModule.createDocument(app, config)))',
    `2. ${from}`] };
  const name = has(/^@react-router\/dev$/) ? 'React Router' : has(/^@remix-run\//) ? 'Remix' : null;
  return name ? { name, how: [
    `With an OpenAPI description of your API, saved as JSON in this project: ${from}`,
    'Without one, define the actions in code: node_modules/herewide/docs/actions.md, "Define an action".'] } : null;
}

/** The name of such a framework, in a folder that has no website pages (for `install --list`). */
export function frameworkNotRead(dir: string): string | null {
  const { site, stop } = detectSite(dir);
  if (site || stop) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(resolve(dir), 'package.json'), 'utf8')) as Json;
    return routesNotRead({ ...(isObj(pkg.dependencies) ? pkg.dependencies : {}), ...(isObj(pkg.devDependencies) ? pkg.devDependencies : {}) })?.name ?? null;
  } catch { return null; }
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
  if (existsSync(path) && !o.force) try { existing = readJson(path) as Proposal; } catch { out(`${PROPOSAL_FILE} is not valid JSON: put it right (or delete it), then run this again. Nothing was written.`); return 1; }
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
  out('');
  if (!o.dryRun && !writeRecorded(dir, writes, out)) return 1;
  out(o.dryRun ? 'Would write (nothing is written in a dry run):' : 'Wrote:');
  out(`  ${PROPOSAL_FILE.padEnd(24)} what AI agents may use: yours to review`); out(`  ${specFile.padEnd(24)} your API's description, as it is today`);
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
  const files: Array<{ path: string; text: string }> = [{ path: file, text: actionsSource({ ts, next, cjs: ts && !next && !discover(dir).esm, spec, business: businessFrom(dir, pkgOf(dir)) }) }];
  if (next) {
    const route = join(dir, appDir!, 'api/actions/[[...path]]', `route.${ts ? 'ts' : 'js'}`);
    files.push({ path: route, text: nextAppRoute(rel(dirname(route), file).replace(/\.(ts|mjs)$/, ts ? '' : '.mjs')) });
  }
  const taken = files.filter((f) => existsSync(f.path));
  if (taken.length && !o.force) { out(`Already there: ${taken.map((f) => posix(relative(dir, f.path))).join(', ')}. Nothing was written (--force replaces them).`); return 1; }
  const pack = packageMissing(dir), at = localAddress(siteCode(dir)), here = `http://localhost:${at.port}`;
  if (!o.dryRun && !writeRecorded(dir, files.map((f) => ({ rel: posix(relative(dir, f.path)), text: f.text })), out)) return 1;
  for (const f of files) out(`${o.dryRun ? 'would write' : 'wrote'} ${posix(relative(dir, f.path))}`);
  if (o.dryRun && o.verbose) for (const l of patchLines(files.map((f) => ({ rel: posix(relative(dir, f.path)), was: existsSync(f.path) ? readFileSync(f.path, 'utf8') : null, now: f.text })))) out(l);
  out('');
  if (pack) { out(`First: ${pack.why}.`); out(`  ${pack.run}`); out(''); }
  out('Next:');
  if (next) out('  1. Start your site as usual (npm run dev).');
  if (spec && next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  else if (!next) out(`  1. Serve it: add \`listener\` from ${posix(relative(dir, file))} to your server (the file says how), then start it.`);
  if (spec && !next) out('     Your API is called at API_BASE_URL (http://localhost:3000 when it is not set): set it to where your API answers.');
  out(`  2. npx herewide actions try ${here}/api/actions   (${at.from ? `the port is from ${at.from}` : 'a guess: put your own address there'}): what AI agents see, and one call the way they make it.`);
  out('  3. To see every call in HereWide and set rules without a release: the file says how (two keys on your server).');
  if (pack) out(notFinished(1));
  return 0;
}

/* ------------------------------------------------------------------------------------------------ check */

/** Your own source files that write HereWide Actions in code (createActions or define, beside the package's name): read as text, never run. */
export function codeFiles(dir: string): string[] {
  const root = resolve(dir), files: string[] = []; walk(root, root, 0, files);
  const makes = /\bcreateActions\s*(?:<[^(]*>)?\s*\(/, defines = /\b[A-Za-z_$][\w$]*\s*\.\s*define\s*(?:<[^>(]*>)?\s*\(\s*\{/, from = /['"](?:herewide|@herewide\/[\w-]+)(?:\/actions)?['"]/;
  const found: Array<{ f: string; first: boolean }> = [];
  // Tests make actions of their own; they are not what the website offers.
  for (const f of files) {
    if (!/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(f) || /\.d\.[cm]?ts$|(?:^|\/)\.|(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.\w+$/.test(f)) continue;
    const t = readSmall(join(root, f)); if (!t || !/herewide/i.test(t) || !(makes.test(t) || defines.test(t))) continue; // most files end here, before the slower look
    const own = blankComments(t), first = from.test(t) && makes.test(own);
    if (first || defines.test(own)) found.push({ f, first });
  }
  return found.sort((a, b) => Number(b.first) - Number(a.first)).map((x) => x.f);
}
/** Files in a sentence: the first few. */
export const namedFiles = (files: string[]): string => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
/** The address as it is asked: /api/actions where only the app's own was given. null: not an address. */
const actionsAt = (given: string): string | null => { try { const u = new URL(/^https?:\/\//.test(given) ? given : `http://${given}`); return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/api/actions'}`; } catch { return null; } };

/** `herewide actions check`: everything that would be offered, checked from the files alone. Nothing is started or sent. */
export interface RunningActions { reachable: boolean; /** Something answered there, whatever it was. */ answered?: true; address: string; names: string[]; mcp: string[] | null; openapi: number | null; note?: string; /** What /mcp answered to a POST, where that is not HereWide's answer: neither its tools nor its request to sign in. */ refused?: string }

/** Whether this is how HereWide asks an assistant for its customer's sign-in. */
const signInAsked = (r: Response): boolean => r.status === 401 && /resource_metadata=/i.test(r.headers.get('www-authenticate') ?? '');
/** Said where something else answers the address that every assistant calls. */
const refusedLine = (r: RunningActions): string => `Not ready: ${new URL(r.address).pathname}/mcp, which every assistant calls with POST, is not answered by HereWide (${r.refused}). A check of your own, or a proxy, in front of it answers in its place: let that address through there.`;

/** What a running server offers, asked the way `try` asks (GET list, openapi.json, MCP tools/list). Reads only; the developer's code is never run from here. */
export async function askRunning(address: string, fetcher: typeof fetch): Promise<RunningActions> {
  const base = address.replace(/\/+$/, '');
  const res: RunningActions = { reachable: false, address: base, names: [], mcp: null, openapi: null };
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown; went?: string; asks: boolean } | null> => {
    try { const r = await fetcher(`${base}${path}`, { ...init, signal: AbortSignal.timeout(3000) }), asks = signInAsked(r); const t = await r.text(); let body: unknown = t; try { body = JSON.parse(t); } catch { /* text */ } return { status: r.status, body, asks, ...(r.redirected ? { went: new URL(r.url).pathname } : {}) }; } catch (e) { if (/redirect/.test(String((e as Error).cause))) res.answered = true; return null; }
  };
  const list = await ask('');
  if (!list) { res.note = res.answered ? 'it sends every request on, without an end' : 'nothing answers there (the server is not running, or this is not its address)'; return res; }
  res.answered = true;
  if (list.status !== 200 || !isObj(list.body) || !Array.isArray(list.body.actions)) { res.note = list.went ? `your site's own check sent it on to ${list.went}: npx herewide actions try ${base} says what to add` : list.status === 421 ? `it answered 421: the server refuses that name, which is not in SITE_HOSTS where it runs` : `it answered ${list.status}, not a list of actions`; return res; }
  res.reachable = true;
  res.names = (list.body.actions as Array<{ name?: unknown }>).map((a) => String(a.name));
  const oa = await ask('/openapi.json');
  if (oa?.status === 200 && isObj(oa.body) && isObj(oa.body.paths)) res.openapi = Object.keys(oa.body.paths).length;
  const H = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'herewide-actions-check' };
  const tools = await ask('/mcp', { method: 'POST', headers: H, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
  const tl = isObj(tools?.body) && isObj((tools!.body as Json).result) ? ((tools!.body as Json).result as Json).tools : undefined;
  if (Array.isArray(tl)) res.mcp = tl.map((t) => String(isObj(t) ? t.name : t));
  else if (!tools?.asks) res.refused = !tools ? 'no answer' : tools.went ? `sent on to ${tools.went}` : String(tools.status);
  return res;
}

/** Whether assistants can find out, at a running website, how to ask a customer: its own document says so. went: the site's own check sent the question to a sign-in page. */
export type LiveAssistants = { is: 'on' } | { is: 'off' } | { is: 'went'; to: string } | { is: 'silent' }
  /** Something else answers that address: the website itself, or a proxy in front of it. */ | { is: 'missing'; status: number; path: string }
  /** Assistants are told that the actions are at another address than the one asked. */ | { is: 'elsewhere'; told: string };
/** base: the address of the actions. There HereWide itself says whether customers can allow an assistant, whoever answers at the root of the website. */
export async function assistantsAt(base: string, fetcher: typeof fetch): Promise<LiveAssistants> {
  const origin = new URL(base).origin;
  const at = async (url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown; text: string; to: string | null }> => { const r = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) }), t = await r.text(); let body: unknown = null; try { body = JSON.parse(t); } catch { /* not HereWide's */ } return { status: r.status, body, text: t, to: r.headers.get('location') }; };
  /** HereWide's own words for an address it does not have. */
  const none = (x: { status: number; body: unknown }): boolean => x.status === 404 && isObj(x.body) && x.body.status === 'invalid';
  try {
    const r = await at(`${origin}/.well-known/poppy.json`);
    if (r.status >= 300 && r.status < 400) { const to = r.to ?? ''; return { is: 'went', to: URL.canParse(to, origin) ? new URL(to, origin).pathname : to }; }
    if (r.status === 200 && isObj(r.body) && 'protocol_version' in r.body) {
      // The other addresses an assistant and its customer need: each answered by HereWide, or the way in ends there. One that HereWide itself says it does not have is its own affair.
      const p = new URL(base).pathname.replace(/\/+$/, '');
      for (const path of [`/.well-known/oauth-protected-resource${p}/mcp`, `/.well-known/oauth-authorization-server${p}`]) { const d = await at(`${origin}${path}`); if (!none(d) && !(d.status === 200 && isObj(d.body))) return { is: 'missing', status: d.status, path }; }
      // Nobody is signed in here: HereWide sends such a visitor on to the sign-in with 303. An empty request for a token it refuses in OAuth's own words, and nothing is made.
      const page = await at(`${base}/oauth/permissions`); if (page.status !== 303 && !(page.status === 200 && page.text.includes('AI assistants that act for you')) && !none(page)) return { is: 'missing', status: page.status, path: `${p}/oauth/permissions` };
      const token = await at(`${base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' }); if (!(isObj(token.body) && typeof token.body.error === 'string' && typeof token.body.error_description === 'string')) return { is: 'missing', status: token.status, path: `${p}/oauth/token` };
      const told = await toldElsewhere(base, fetcher); return told ? { is: 'elsewhere', told } : { is: 'on' }; }
    if (none(r)) return { is: 'off' };
    // Switched off, HereWide hands that address on to the website: only its own address says which of the two it is.
    const own = await at(`${base}/oauth/permissions`).catch(() => null);
    return own && none(own) ? { is: 'off' } : { is: 'missing', status: r.status, path: '/.well-known/poppy.json' };
  } catch { return { is: 'silent' }; }
}
/** The address the website tells assistants for its actions, where it is on another origin than the one asked. null: the same, or it does not say. */
async function toldElsewhere(base: string, fetcher: typeof fetch): Promise<string | null> {
  const u = new URL(base);
  try {
    const r = await fetcher(`${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/+$/, '')}/mcp`, { signal: AbortSignal.timeout(10_000) }), body: unknown = await r.json();
    const told = r.ok && isObj(body) && typeof body.resource === 'string' && URL.canParse(body.resource) ? new URL(body.resource).origin : null;
    return told && told !== u.origin ? told : null;
  } catch { return null; }
}
/** Why customers' assistants are not on in the running website: in one line, and what to add by hand where that is known. */
function notOn(live: Exclude<LiveAssistants, { is: 'on' }>, base: string, dir?: string): { line: string; add: string[] } {
  if (live.is === 'went') return { line: `they never get in: your site's own check sends them to ${live.to}`, add: [] };
  if (live.is === 'off') return { line: SWITCHED_OFF, add: [] };
  if (live.is === 'silent') return { line: 'not checked: no answer', add: [] };
  if (live.is === 'elsewhere') return { line: `they are sent to another address: your website tells them that it is ${live.told}, and this is ${new URL(base).origin}. It takes that from SITE_HOSTS where your server runs, else from PORT and "apiBaseUrl" in ${PROPOSAL_FILE}. Put that right and start it again, or use ${live.told} here if that is its address`, add: [] };
  if (!live.path.startsWith('/.well-known/') && live.status !== 404) return { line: `not let in: ${live.path}, which an assistant or its customer needs, is answered with ${live.status} by a check of your own or a proxy in front of HereWide. Let that address through there`, add: [] };
  const how = dir ? forwards(resolve(dir)) : null;
  return { line: `not reached: ${live.path}, which an assistant or its customer needs, is answered with ${live.status} by your website or a proxy in front of it, and never gets to HereWide. ${how ? `Your server does not pass that address on. Add there` : 'Let your server, and any proxy in front of it, pass /.well-known/ on as it passes /api/actions'}`, add: how ?? [] };
}
/** The lines that hand HereWide's addresses over, where this project's server has none that does. null: it has them, so something in front of it, or a route before them, is in the way. */
function forwards(dir: string): string[] | null {
  const d = discover(dir), kind = d.server?.kind;
  if (kind === 'next-app') return ['app/.well-known/[...path]/route'].some((f) => ['', 'src/'].some((b) => ['ts', 'js'].some((e) => existsSync(join(dir, `${b}${f}.${e}`))))) ? null : [`${d.nextAppDir}/.well-known/[...path]/route.${d.typescript ? 'ts' : 'js'}:   export { GET } from '../../api/actions/[[...path]]/route';`];
  if (isFileKind(kind) || !kind) return null;
  const text = d.mount ? readSmall(join(dir, d.mount.file)) ?? '' : '', byPath = kind === 'koa' || kind === 'fastify' || kind === 'hono';
  if (text.includes(MARK) && !(byPath && oldMount(text))) return null;
  let p: unknown = null; try { p = readJson(join(dir, PROPOSAL_FILE)); } catch { /* written in code */ }
  const file = isObj(p) && isObj(p.generated) && typeof p.generated.file === 'string' ? p.generated.file : codeFiles(dir)[0] ?? 'herewide-actions.mjs';
  return manualMount(kind, d.mount ? importPath(dir, d.mount.file, file) : `./${file}`);
}
const SWITCHED_OFF = 'switched off in the running app. Its log says why when it starts: most often HEREWIDE_GRANT_KEY is not set there (node --env-file=.env …), or, in production, SITE_HOSTS';
/** What lets assistants past a check of your own, in words for the project it is said in. */
const FRONT = ['npx herewide install --products assistants puts this into your proxy.ts, where it can. By hand:', "  import { NextResponse } from 'next/server';", "  import { actions as herewide } from './herewide-actions';", '  export const proxy = herewide.website.front(NextResponse, yours);   // yours: the function it exports today'];

export interface CheckOptions { dir: string; verbose?: boolean; /** The address of the running actions (or of the app: /api/actions is then added). Default: the proposal's apiBaseUrl. */ url?: string; fetcher?: typeof fetch; /** Told the same as data, for --json and `herewide status`. */ report?: (r: CheckReport) => void }
/** What `actions check` found, as data. */
export interface CheckReport extends Report {
  dryRun: false; writes: [];
  offered: Array<{ name: string; access: string | null; risk: string | null }>;
  /** Areas of the website open to a customer's own assistant. */
  areas: string[]; areasWaiting: number;
  needsDecision: Array<{ name: string; method: string; path: string; why: string }>;
  mustFix: Array<{ operation: string | null; message: string }>;
  todo: Array<{ operation: string | null; message: string }>;
  connected: string[]; setUpNotSeen: string[]; notChecked: string[];
  /** The files that hold the actions, where they are written in code and there is no herewide.actions.json. */
  writtenIn?: string[];
  running: { address: string; reachable: boolean; offers: string[]; customersAssistants: 'on' | 'off' | null } | null;
  next: string[]; nextWhy: string; nextNeedsPerson: boolean;
}
/** The found reads that only the owner can judge: your API protects them, or they read who is signed in. */
const toDecide = (ops: ProposedOp[]) => ops.filter((x) => !x.access && !x.missing && x.risk === 'read' && (x.security?.startsWith('requires') || x.sensitive?.some(isSignInReason)))
  .map((x) => ({ name: x.name, method: x.method, path: x.path, why: x.security?.startsWith('requires') ? `${x.security} in your OpenAPI` : `looks sensitive: ${(x.sensitive ?? []).join(', ')}` }));
/** The command that a finding itself names, if it names one. */
const namedIn = (message: string): string | null => /npx herewide (?:actions init|actions key|install --products assistants)\b/.exec(message)?.[0] ?? null;

/**
 * The address of running actions as it may stand in a command we print. The plan is a file in the repository, so whoever changes it could otherwise
 * hand a shell command to an assistant that runs our next step: what is not plainly a web address stays out.
 */
function printable(address: string | undefined): string {
  try {
    const u = new URL(address ?? ''), path = u.pathname.replace(/\/+$/, '');
    if (/^https?:$/.test(u.protocol) && /^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(u.host) && /^(?:\/[\w.~-]+)*$/.test(path)) return `${u.origin}${path || '/api/actions'}`;
  } catch { /* not an address */ }
  return '<address of your actions>';
}

export async function actionsCheck(o: CheckOptions, print: Out, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const out: Out = (l) => print(oneLine(l));
  const dir = resolve(o.dir);
  const path = join(dir, PROPOSAL_FILE);
  /** An answer without the plan: the same fields, and the same last line. */
  const early = (code: number, next: Next, found: { offered?: CodeAction[]; error?: string; notChecked?: string[] } = {}): number => {
    o.report?.({
      ...(found.error ? { error: found.error } : {}), dryRun: false, writes: [],
      offered: (found.offered ?? []).map((a) => ({ name: a.name, access: a.access ?? null, risk: a.risk ?? null })),
      areas: [], areasWaiting: 0, needsDecision: [], mustFix: [], todo: [], connected: [], setUpNotSeen: [], notChecked: found.notChecked ?? [], running: null, ...nextJson(next),
    });
    out(nextLine(next));
    return code;
  };
  if (!existsSync(path)) {
    const single = ['herewide-actions.ts', 'herewide-actions.mjs', 'src/herewide-actions.ts', 'src/herewide-actions.mjs'].find((f) => existsSync(join(dir, f)));
    const loose = findCodeActions(dir), home = codeFiles(dir);
    if (home.length) return checkCode(o, dir, home, loose.filter((a) => home.includes(a.file)), out);
    const live: Next = { command: `npx herewide actions try ${o.url ? printable(/^https?:\/\//.test(o.url) ? o.url : `http://${o.url}`) : '<address of your actions>'}`, why: 'with your server running: what AI agents see there' };
    if (loose.length) {
      out(`No ${PROPOSAL_FILE} here, but ${loose.length} action${loose.length === 1 ? ' is' : 's are'} defined in your code (read as text; nothing was run):`);
      for (const a of loose) out(`  ${codeLine(a)}`);
      out('npx herewide actions init --dry-run shows what else your app could offer.');
      return early(0, live, { offered: loose, notChecked: ['The running app: not asked.'] });
    }
    if (single) { const said = `No ${PROPOSAL_FILE} here: your actions are all in ${single}, which this check does not read.`; out(said); return early(0, live, { notChecked: [said, 'The running app: not asked.'] }); }
    const none = 'No HereWide Actions here yet.';
    out(none);
    return early(1, { command: `npx herewide actions init --dry-run${dirArg(o.dir)}`, why: 'shows what your app could offer to AI agents, and writes nothing' }, { error: none });
  }
  let p: Proposal;
  try { p = readJson(path) as Proposal; if (!isObj(p)) throw new Error('it holds no { … }'); } catch (e) { const bad = `${PROPOSAL_FILE} is not valid JSON: ${(e as Error).message}`; out(bad); return early(1, { command: `npx herewide actions check${dirArg(o.dir)}`, why: 'once that file is put right' }, { error: bad }); }
  const gen = isObj(p.generated) ? p.generated : null;
  // `actions serve` is the actions file: there is no code of the project's own to read.
  const served = gen?.serve === 'serve';
  const code = served ? servedCode(env) : gen && typeof gen.file === 'string' && existsSync(join(dir, gen.file)) ? readFileSync(join(dir, gen.file), 'utf8') : null;
  let spec: unknown = null;
  if (typeof p.source?.openapi === 'string') { try { spec = JSON.parse(readFileSync(join(dir, p.source.openapi), 'utf8')); } catch { spec = null; } }
  const drift: string[] = [];
  const { findings, offered, hidden } = checkProposal(p, code, spec, { ...Object.fromEntries(['HEREWIDE_PROJECT_KEY', 'HEREWIDE_API_KEY'].filter((n) => isSet(dir, n)).map((n) => [n, 'set in your project'])), ...env });
  // An operation that is no { … } was named above; nothing below reads it.
  if (isObj(p.operations)) p.operations = Object.fromEntries(Object.entries(p.operations).filter(([, x]) => isObj(x)));
  const web = accessCheck(dir, p as Proposal & AssistantsPlan, env);
  findings.push(...web.findings);
  if (gen && code === null) findings.unshift({ level: 'problem', message: `${gen.file} (the actions) is missing: run npx herewide actions init again.` });
  if (gen?.route && !existsSync(join(dir, gen.route))) findings.unshift({ level: 'problem', message: `${gen.route} (the route that serves the actions) is missing: run npx herewide actions init again.` });
  const site = gen && !served ? siteCode(dir) : null, away = gen?.mount && !(readSmall(join(dir, gen.mount)) ?? '').includes(MARK);
  if (away) findings.unshift({ level: 'todo', holds: true, message: `${gen.mount} does not serve the actions yet: none of HereWide's lines is in it. If somebody took them out on purpose, leave it so. Otherwise add them by hand: npx herewide actions init --dry-run prints them, and init does not put them back by itself.` });
  // What the application offers beyond the proposal: actions defined in code (read as text, never run), and what the running server answers.
  const proposed = new Set(Object.values(p.operations ?? {}).map((x) => x.name));
  const inCode = findCodeActions(dir).filter((a, i, all) => all.findIndex((b) => b.name === a.name) === i && !(gen && typeof gen.file === 'string' && a.file === gen.file && proposed.has(a.name)));
  const extra = inCode.filter((a) => !proposed.has(a.name));
  // On this computer the app listens where PORT says, when it is set for this command too.
  const given = o.url ?? (served ? `http://localhost:${SERVE_PORT}` : typeof p.apiBaseUrl === 'string' ? (/^\d{2,5}$/.test(env.PORT ?? '') && /^http:\/\/localhost(:\d+)?$/.test(p.apiBaseUrl) ? `http://localhost:${env.PORT}` : p.apiBaseUrl) : undefined);
  let running: RunningActions | null = null;
  if (given) {
    try { const u = new URL(/^https?:\/\//.test(given) ? given : `http://${given}`); const path = u.pathname.replace(/\/+$/, ''); running = await askRunning(`${u.origin}${path || '/api/actions'}`, o.fetcher ?? fetch); } catch { running = null; }
  }
  const live = running?.reachable && web.offered.length ? await assistantsAt(running.address, o.fetcher ?? fetch) : null, refused = running?.refused;
  // From the files alone, unless the running server was seen to answer as it should: where it does not, this names what may be in the way.
  const handsOver = site && !away && (!running?.reachable || refused || (live && live.is !== 'on')) ? servingFinding(site, p.generated) : null; if (handsOver) findings.push(handsOver);
  const stops = site && code !== null && /herewide:generated:start/.test(code) && !startsAnyway(code), next = isFileKind(gen?.serve), ts = !!gen && /\.ts$/.test(gen.file);
  const put = stops ? offerToPut(code, { ts, next, cjs: ts && !next && !site.found.esm, serve: gen!.serve as ServeKind }) : [];
  if (stops) findings.push({ level: 'todo', holds: true, message: `${stopsWithout(gen!.file)} ${put.length ? 'You changed that block, so no command writes it anew. Put these lines there, with what you added:' : 'npx herewide actions init brings it up to date.'}` });
  if (site && typeof p.source?.openapi !== 'string') {
    for (const [id, x] of offered) if (site.found.routes.some((r) => r.page && r.method === x.method && r.path === x.path)) findings.push({ level: 'todo', holds: true, op: id, message: `${x.method} ${x.path} looks as if it answers a page or plain text, and an action needs JSON, so a call would fail. Offer a route that gives the same as JSON, and give this one access null.` });
    const at = /^http:\/\/localhost:(\d+)$/.exec(typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : '')?.[1], says = localAddress(site);
    if (offered.length && at && says.from && Number(at) !== says.port && !env.API_BASE_URL && !env.PORT) findings.push({ level: 'todo', holds: true, message: `Not checked: which address your actions call your website at. ${PROPOSAL_FILE} says http://localhost:${at}, and ${says.from} says port ${says.port}. Unless your server is given PORT, the first counts: put "apiBaseUrl" right.` });
  }
  // Asked for a running server by its address, that server decides, whatever the files say. Where no server runs, it is not checked.
  const silent = !!o.url && !running?.reachable && (!running || !!running.answered), nobody = !!o.url && !!running && !running.answered, shut = !!refused || (live !== null && live.is !== 'on');
  const byLevel = (l: Finding['level']) => findings.filter((f) => f.level === l);
  const who = (a: string | null) => (a === 'public' ? 'everybody' : a === 'verified-agent' ? 'verified agents' : a === 'signed-in' ? 'your signed-in customers' : 'nobody');
  out(`HereWide Actions in ${posix(relative(process.cwd(), dir)) || '.'}`);
  // Pages for customers' assistants are what is offered here: single actions nobody chose are not something left to do.
  const spare = !offered.length && web.offered.length ? Object.values(p.operations ?? {}).filter((x) => !x.access && /^Offered to nobody until you give it an access \(init/.test(x.review ?? '')).length : 0;
  if (spare) for (let i = findings.length - 1; i >= 0; i--) if (/^Offered to nobody until you give it an access \(init/.test(findings[i]!.message)) findings.splice(i, 1);
  if (!offered.length && web.offered.length) out(`  For assistants that come without a customer: nothing yet${hidden.length ? `. ${hidden.length} single action${hidden.length === 1 ? ' was' : 's were'} found in case you want that: give one an access in ${PROPOSAL_FILE}` : ''}`);
  else out(`  Offered to AI agents: ${offered.length}${offered.length ? `: ${offered.map(([, x]) => `${x.name} (${who(x.access)})`).join(', ')}` : ''}`);
  if (offered.length ? hidden.length : !web.offered.length) out(`  Found, offered to nobody: ${hidden.length}${hidden.length ? ` (give one an access in ${PROPOSAL_FILE} to offer it)` : ''}`);
  if ((p as { website?: unknown }).website) out(`  Your website, for a customer's own assistant: ${web.offered.length ? web.offered.join(', ') : 'nothing'} offered${web.waiting ? `, ${web.waiting} found and offered to nobody` : ''}`);
  for (const l of web.signIn) out(`  ${l}`);
  if (inCode.length) {
    out(`  Defined in your code: ${inCode.length}${extra.length ? ` (${extra.length} not in ${PROPOSAL_FILE})` : ''}`);
    for (const a of inCode) out(`    ${codeLine(a)}${proposed.has(a.name) ? '  (also in the proposal)' : ''}`);
  }
  if (running) {
    if (!running.reachable) out(`  Running app: not checked: ${running.note} (${running.address}). Start it, or give its address with --url.`);
    else {
      const names = new Set(running.names);
      out(`  Running app at ${running.address} offers ${running.names.length}: ${running.names.join(', ') || 'nothing'}${running.mcp ? ` (MCP ${running.mcp.length} tools${running.openapi !== null ? `, OpenAPI ${running.openapi} paths` : ''})` : ''}`);
      if (refused) out(`    ${refusedLine(running)}`);
      const why = live && live.is !== 'on' ? notOn(live, running.address, dir) : null;
      if (live && (why || !refused)) out(`    Your customers' assistants: ${why ? `${why.line}${live.is === 'went' ? `. npx herewide actions try ${printable(running.address)} says what to add` : why.add.length ? ':' : ''}` : 'on'}`);
      for (const l of why?.add ?? []) out(`      ${l}`);
      const notServed = offered.map(([, x]) => x.name).filter((n) => !names.has(n));
      const unlisted = running.names.filter((n) => !proposed.has(n));
      if (unlisted.length) out(`    Offered by the running app but not in ${PROPOSAL_FILE}: ${unlisted.join(', ')} (defined in code; their access is set there)`);
      if (notServed.length) { out(`    In the proposal but not served by the running app: ${notServed.join(', ')} (restart the server: actions are registered at start-up)`); drift.push(...notServed); }
      if (running.mcp && running.mcp.length !== running.names.length) out(`    Note: MCP lists ${running.mcp.length} tools, the list ${running.names.length}.`);
    }
  }
  const problems = byLevel('problem');
  const todos = byLevel('todo');
  if (problems.length) { out(''); out(problems.every((f) => web.findings.includes(f)) ? `Must be put right (${problems.length}) before an assistant can act for your customers:` : `Must be put right (${problems.length}): nothing is served until it is.`); for (const f of problems) out(`  ✗ ${f.op ? `${f.op}: ` : ''}${f.message}`); }
  const address = printable(running?.address ?? `${typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl.replace(/\/+$/, '') : 'http://localhost:3000'}/api/actions`);
  if (todos.length) { out(''); out('Still to configure:'); for (const f of todos) { out(`  • ${f.op ? `${f.op}: ` : ''}${f.message}`); if (put.length && f.message.startsWith(stopsWithout(gen!.file))) for (const l of put) print(`       ${l}`); } }
  if (todos.some(isUnchecked)) out(`  What was not checked shows in your running website: ${running?.reachable ? '' : 'start it, then '}npx herewide actions ${web.offered.length ? `try ${address} --customer` : `check --url ${address}`}${dirArg(o.dir)}`);
  if (o.verbose) {
    const notes = byLevel('note');
    if (notes.length) { out(''); out('Notes:'); for (const f of notes) out(`  - ${f.op ? `${f.op}: ` : ''}${f.message}`); }
    out(''); out('Every operation:');
    for (const [id, x] of [...offered, ...hidden]) out(`  ${id}: ${x.method} ${x.path} → ${x.name}, ${x.risk ?? 'no risk'}, ${who(x.access)}${x.input && Object.keys(x.input).length ? `, input ${Object.keys(x.input).join(', ')}` : ''}  (${x.from})`);
  } else { out(''); out('(--verbose: every operation, and notes for developers)'); }
  out('');
  const ready = offered.length || web.offered.length || inCode.length || (running?.names.length ?? 0);
  // Never "ready" while something keeps it from working, or could not be seen.
  const holds = findings.filter((f) => f.level === 'todo' && f.holds), unseen = holds.filter(isUnchecked).length, waits = holds.length - unseen, things = (n: number) => `${n} thing${n === 1 ? '' : 's'}`;
  const result = shut || silent ? 'not ready' : waits ? `not ready: ${things(waits)} still to configure${unseen ? `, and ${unseen} could not be checked` : ''} (above)` : unseen ? `nothing to put right was found, but ${things(unseen)} could not be checked (above)` : nobody ? 'nothing to put right was found in the files' : `ready${ready ? '' : ' (nothing offered yet)'}${web.offered.length ? ', as far as your files say' : ''}`;
  out(problems.length ? `Result: ${problems.length} to put right first.` : `Result: ${result}${!offered.length && !web.offered.length && ready ? ` (offered by your code, not by ${PROPOSAL_FILE})` : ''}${drift.length ? `; ${drift.length} of the proposal not served yet` : ''}. ${running?.reachable ? refused ? 'In the running app no assistant can call the actions (above).' : shut ? 'In the running app your customers\' assistants are not on (above).' : `The running app answers${live ? ', and assistants can ask your customers' : ''}.` : silent ? 'The actions do not answer at the address you gave (above).' : nobody ? 'Not checked: the running app, as nothing answers at the address you gave.' : 'Not seen running.'}${web.offered.length && !shut && !silent ? ' No customer\'s assistant was seen working: only actions try --customer shows that.' : ''}`);
  const at = dirArg(o.dir), again = `npx herewide actions check${at}`;
  const step = (): Next => {
    if (problems.length) { const first = problems[0]!, c = namedIn(first.message); return c ? { command: `${c}${at}`, why: 'puts the first thing above right, or prints the lines to add' } : { command: again, why: `once ${first.op ? `${first.op} is` : 'the first thing above is'} put right` }; }
    if (!ready) return web.waiting ? { command: 'npx herewide install --products assistants --offer <areas>' + at, why: `the owner chooses which areas, in ${PROPOSAL_FILE}`, person: true } : { command: again, why: `once the owner has given something an access in ${PROPOSAL_FILE}`, person: true };
    // Without these, assistants stay off or nothing is connected; the rest (such as SITE_HOSTS) waits until it goes live.
    const off = web.findings.find((f) => f.level === 'todo' && namedIn(f.message));
    if (off) return { command: `${namedIn(off.message)!}${at}`, why: 'until then your customers\' assistants, or the actions, are not on' };
    if (todos.some((f) => /does not serve the actions yet/.test(f.message))) return { command: `npx herewide actions init --dry-run${at}`, why: `it prints the lines that serve the actions from ${gen!.mount}; whether to add them is the owner's decision, if they were taken out`, person: true };
    if (refused || (shut && !silent)) return { command: `${again} --url ${address}`, why: 'once what is said above of the running app is put right' };
    if (silent) return { command: `npx herewide actions try ${address}${at}`, why: 'once your website runs with these files and answers there' };
    if (drift.length) return { command: again, why: 'after restarting your server: it does not offer everything in the plan yet' };
    if (served && !running?.reachable) return { command: `npx herewide actions serve${at}`, why: `with your app running; then npx herewide actions try ${address}` };
    return { command: `npx herewide actions try ${address}${at}`, why: running?.reachable ? 'what assistants see there, and one call the way they make it' : 'start your server first' };
  };
  const then = step();
  const flat = (l: Finding[]) => l.map((f) => ({ operation: f.op ?? null, message: f.message }));
  o.report?.({
    dryRun: false, writes: [],
    offered: [...offered.map(([, x]) => ({ name: x.name, access: x.access ?? null, risk: x.risk ?? null })), ...extra.map((a) => ({ name: a.name, access: a.access ?? null, risk: a.risk ?? null }))],
    areas: web.offered, areasWaiting: web.waiting, needsDecision: spare ? [] : toDecide(hidden.map(([, x]) => x)), mustFix: flat(problems), todo: flat(todos),
    connected: running?.reachable ? [`The running app at ${running.address} offers ${running.names.length} action${running.names.length === 1 ? '' : 's'}.`] : [],
    setUpNotSeen: web.offered.length ? [`Your customers' assistants (${web.offered.join(', ')}): a customer has to allow one before it can be seen working.`] : [],
    notChecked: [...(running?.reachable ? [] : [`The running app: ${running?.note ?? 'no address to ask'}.`]), ...todos.filter(isUnchecked).map((f) => f.message.replace(/^Not checked: ./, (x) => x.at(-1)!.toUpperCase()))],
    running: running ? { address: running.address, reachable: running.reachable, offers: running.names, customersAssistants: live?.is === 'on' && !refused ? 'on' : live ? 'off' : null } : null,
    ...nextJson(then),
  });
  out(nextLine(then));
  return problems.length || shut || silent ? 1 : 0;
}

/** Whether an assistant that connects over MCP is told where the customer signs in and allows it: how a server that lets customers' assistants in answers. */
async function asksFirst(base: string, fetcher: typeof fetch): Promise<boolean> {
  try {
    const r = await fetcher(`${base}/mcp`, { method: 'POST', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
    return signInAsked(r);
  } catch { return false; }
}
/** The same for actions written in code, which may serve the OAuth documents alone: an assistant that connects over MCP needs no more. */
async function codeAt(base: string, fetcher: typeof fetch): Promise<LiveAssistants> {
  const u = new URL(base); let on = await asksFirst(base, fetcher);
  if (!on) try { const r = await fetcher(`${u.origin}/.well-known/oauth-authorization-server${u.pathname.replace(/\/+$/, '')}`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }), b: unknown = await r.json(); on = r.status === 200 && isObj(b) && typeof b.issuer === 'string'; } catch { /* not there */ }
  if (!on) return assistantsAt(base, fetcher);
  const told = await toldElsewhere(base, fetcher); return told ? { is: 'elsewhere', told } : { is: 'on' };
}
/** `actions check` where the actions are written in code: what that code plainly says, and, with an address, what the running server answers. */
async function checkCode(o: CheckOptions, dir: string, home: string[], found: CodeAction[], out: Out): Promise<number> {
  const where = namedFiles(home), fetcher = o.fetcher ?? fetch, n = found.length;
  out(`HereWide Actions in ${posix(relative(process.cwd(), dir)) || '.'}`);
  out(`  Written in code, in ${where}. There is no ${PROPOSAL_FILE}, and none is needed.`);
  out(n ? `  ${n} action${n === 1 ? ' is' : 's are'} defined in your code (read as text; nothing was run):` : '  Which actions it defines cannot be read from its text; the running server can say.');
  for (const a of found) out(`    ${codeLine(a)}`);
  const asked = o.url ? actionsAt(o.url) : null, running = asked ? await askRunning(asked, fetcher) : null;
  // Somebody's own actions are not shown to an assistant that is not signed in: missing there is not a fault.
  const signedIn = found.filter((a) => a.access === 'signed-in').map((a) => a.name), open = found.filter((a) => a.access === 'public').map((a) => a.name);
  const customers = home.some((f) => /\bgrants\s*:/.test(blankComments(readSmall(join(dir, f)) ?? '')));
  const live = running?.reachable && customers ? await codeAt(running.address, fetcher) : null, shut = !!running?.refused || (live !== null && live.is !== 'on');
  const missing = running?.reachable ? open.filter((x) => !running.names.includes(x)) : [];
  if (o.url && !asked) out('  Running app: not checked: --url is not a web address.');
  else if (!running) out('  Running app: not checked: give its address with --url.');
  else if (!running.reachable) out(`  Running app: not checked: ${running.note} (${running.address}).`);
  else {
    out(`  Running app at ${running.address} answers. An assistant that is not signed in sees ${running.names.length}: ${running.names.join(', ') || 'nothing'}${running.mcp ? ` (MCP ${running.mcp.length} tools${running.openapi !== null ? `, OpenAPI ${running.openapi} paths` : ''})` : ''}`);
    if (signedIn.length) out(`    Only for your signed-in customers, so not shown to it: ${signedIn.join(', ')}`);
    if (missing.length) out(`    Offered to everybody in your code but not by the running app: ${missing.join(', ')} (restart the server, or it runs other code)`);
    const why = live && live.is !== 'on' ? notOn(live, running.address, dir) : null;
    if (running.refused) out(`    ${refusedLine(running)}`);
    if (live && (why || !running.refused)) out(`    Your customers' assistants: ${why ? `${why.line}${why.add.length ? ':' : ''}` : 'on; each customer signs in and allows one first'}`);
    for (const l of why?.add ?? []) out(`      ${l}`);
  }
  const address = asked ? printable(asked) : '<address of your actions>', at = dirArg(o.dir);
  const again = `npx herewide actions check --url ${address}${at}`;
  const next: Next = missing.length ? { command: again, why: `after restarting your server with what ${where} says now` }
    : shut ? { command: again, why: `once ${running?.refused ? 'an assistant gets in' : 'your customers\' assistants are on'}: the line above says what is in the way; your actions are in ${where}` }
    : { command: `npx herewide actions try ${address}${asked ? at : ''}`, why: running?.reachable ? `what assistants see there, and one call the way they make it; who may use what is in ${where}` : `start your server first; the address is the one ${where} gives to actions.http()` };
  out(`Result: ${running?.reachable ? missing.length || shut ? 'the running app does not do all of it yet (above).' : 'the running app answers.' : 'not seen running.'}`);
  o.report?.({
    dryRun: false, writes: [], writtenIn: home, offered: found.map((a) => ({ name: a.name, access: a.access ?? null, risk: a.risk ?? null })),
    areas: [], areasWaiting: 0, needsDecision: [], mustFix: [], todo: [],
    connected: running?.reachable ? [`The running app at ${running.address} answers; an assistant that is not signed in sees ${running.names.length}.`] : [],
    setUpNotSeen: signedIn.length ? [`For signed-in customers (${signedIn.join(', ')}): a customer has to allow an assistant before it can be seen working.`] : [],
    notChecked: running?.reachable ? [] : [`The running app: ${running?.note ?? 'no address to ask (--url)'}.`],
    running: running ? { address: running.address, reachable: running.reachable, offers: running.names, customersAssistants: live ? (live.is === 'on' && !running.refused ? 'on' : 'off') : null } : null,
    ...nextJson(next),
  });
  out(nextLine(next));
  return missing.length || shut ? 1 : 0;
}

const codeLine = (a: CodeAction) => `${a.name.padEnd(26)} ${(a.risk ?? 'risk set in code').padEnd(16)} ${(a.access ?? 'access set in code').padEnd(20)} ${a.file}:${a.line}`;

/* ------------------------------------------------------------------------------------------------ remove */

/** `herewide actions remove`: takes out exactly what `actions init` recorded. Files you changed since are kept, and said so. */
export async function actionsRemove(o: { dir: string; dryRun?: boolean }, out: Out): Promise<number> {
  // What was built on the actions goes first, so that each file is back as it was.
  const both = recordedProduct(resolve(o.dir), 'assistants');
  if (both && split(resolve(o.dir), out, 'HereWide Actions', ['assistants', PRODUCT])) return 1;
  if (both && stopped(resolve(o.dir), out, 'HereWide Actions', { customers: true, actions: true })) return 1;
  if (both) { const code = removeRecorded(o, out, 'assistants', 'AI assistants for your customers', stripCustomers); if (code !== 0) return code; out(''); }
  const code = removeRecorded(o, out, PRODUCT, 'HereWide Actions', stripMount, both && !!o.dryRun);
  if (code === 0 && !o.dryRun) for (const l of forgetPermissions(resolve(o.dir))) out(`  ${l}`);
  if (code !== 0) return code;
  const root = resolve(o.dir), others = !!readManifest(root)?.products.length;
  if (o.dryRun) { for (const l of recordedProduct(root, PRODUCT) ? [] : writtenByHand(root, !others)) out(l); return 0; }
  for (const l of alsoYours(root)) out(l);
  const hand = writtenByHand(root, !others);
  if (!hand.length) { out(`Uninstall the package too: ${uninstallLine(root)}`); return 0; }
  for (const l of hand) out(l);
  return 1;
}
/** The actions came only for your customers' assistants, and none is offered to anybody nor written by you. */
export function onlyForAssistants(root: string): boolean {
  try {
    if (readManifest(root)?.actionsFor !== 'assistants') return false;
    const p = readJson(join(root, PROPOSAL_FILE)) as Proposal;
    return !Object.values(p.operations ?? {}).some((x) => x.access) && !findCodeActions(root).length;
  } catch { return false; }
}
/** What HereWide did not write and so does not take out, once the actions are gone: named, with what to do. */
function alsoYours(root: string): string[] {
  const files: string[] = [], L: string[] = []; walk(root, root, 0, files);
  const links = files.filter((f) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro|ejs|hbs|pug|html?)$/.test(f)).flatMap((f) => (readSmall(join(root, f)) ?? '').split(/\r?\n/).flatMap((l, i) => (/(?:\b(?:href|src|action|formaction)\s*=\s*\{?\s*|\bhref\s*:\s*|\bfetch\s*\(\s*)['"`]?\/api\/actions\b/.test(l) ? [`${f}:${i + 1}`] : [])));
  if (links.length) L.push(`Your own link to it leads nowhere now: ${links.slice(0, 8).join(', ')}${links.length > 8 ? ', …' : ''}. Take the link out, and leave other code on the line.`);
  // Settings you wrote yourself: HereWide's own went with the rest. Code of yours that still runs may need them.
  if (!packageUses(root).length) L.push(...settingsLines(root));
  if (existsSync(join(root, ASIDE))) L.push(`${ASIDE}/ holds what you wrote into HereWide's files: delete it when you no longer need it.`);
  return L;
}
export function recordedProduct(dir: string, product: string): boolean {
  try { return (readManifest(dir)?.changes ?? []).some((c) => c.product === product); } catch { return false; }
}
/** Takes out what one product recorded, newest first. after: in a dry run, customers' assistants would be out by then, and what is the developer's own was looked at with both. */
export function removeRecorded(o: { dir: string; dryRun?: boolean }, out: Out, PRODUCT: string, title: string, strip: (source: string) => string, after = false): number {
  const root = resolve(o.dir);
  if (!o.dryRun) { const back = recoverPending(root); if (back) for (const l of recoveredLines(back)) out(l); }
  let m: InstallManifest | null;
  try { m = readManifest(root); } catch (e) { out((e as Error).message); return 1; }
  const mine = (m?.changes ?? []).filter((c) => c.product === PRODUCT);
  const ours = PRODUCT === 'assistants' || PRODUCT === 'actions';
  if (!m || !mine.length) {
    // The record stays on the computer it was installed on unless you commit it: a colleague's copy has the lines, and not the record.
    const there = ours ? leftHere(root, PRODUCT === 'assistants' ? CUSTOMERS_MARK : MARK) : [];
    if (!there.length) { out(`Nothing to remove: no files of ${title} are recorded here (${MANIFEST_FILE}).`); return 0; }
    out(`${title}: nothing was changed. It is in this website, but there is no record here of what your files were before (${MANIFEST_FILE}): it stays where it was installed unless it is committed.`);
    out('Run this where it was installed, or copy that file here first. By hand:');
    for (const l of there) out(`  ${l}`);
    return 1;
  }
  if (!after && split(root, out, title, [PRODUCT])) return 1;
  if (ours && !after && stopped(root, out, title, { customers: PRODUCT === 'assistants', actions: PRODUCT === 'actions' })) return 1;
  // A file that goes back to the bytes it had needs no check: they are yours. One you changed since has lines taken out of it.
  const broken = wouldBreak(root, mine.flatMap((c) => { const t = changedSince(root, c); return t === null || strip(t) === t ? [] : [{ path: c.path, content: strip(t) }]; }));
  if (broken) { sayBroken(broken, out, 'taken out'); out(`${title}: nothing was changed.`); return 1; }
  const results = undoOrder(mine).map((c) => undo(root, c, strip, !!o.dryRun, undefined, after ? (now) => { const a = m.changes.find((x) => x.product === 'assistants' && x.path === c.path), t = a ? without(now, a, stripCustomers) : null; return t === null ? now : Buffer.from(t); } : undefined));
  const aside = ours ? results.filter((r) => r.outcome === 'kept' && /(^|\/)herewide-(?:customers|actions)\.\w+$/.test(r.path) && needsWhatWent(root, r.path, results)) : [];
  if (!o.dryRun) for (const r of aside) { mkdirSync(join(root, ASIDE), { recursive: true }); renameSync(join(root, r.path), join(root, asideName(r.path))); }
  const folders = removeEmptyFolders(root, m.folders.filter((f) => f.product === PRODUCT).map((f) => f.path), !!o.dryRun);
  const say: Record<string, string> = { deleted: o.dryRun ? 'would delete' : 'deleted', restored: o.dryRun ? 'would restore' : 'restored', 'markers-removed': o.dryRun ? 'would take the HereWide lines out of' : 'took the HereWide lines out of', kept: 'kept', already: 'nothing to do in' };
  out(`${title}: remove${o.dryRun ? ' (dry run)' : ''}`);
  for (const r of results) if (aside.includes(r)) out(`  ${o.dryRun ? 'would move' : 'moved'} ${r.path} to ${asideName(r.path)} (you changed it, and it cannot work without what is gone: delete it when you no longer need it)`); else out(`  ${say[r.outcome]} ${r.path}${r.outcome === 'restored' ? ' (exactly as it was before)' : r.outcome === 'kept' ? ' (you changed it after HereWide wrote it: delete it yourself if you no longer need it)' : r.outcome === 'markers-removed' ? ' (your own changes are kept)' : ''}`);
  for (const f of folders) out(`  ${o.dryRun ? 'would remove' : 'removed'} the empty folder ${f}/`);
  if (o.dryRun) { out('Dry run: nothing was changed.'); return 0; }
  const inUse = removeKept(root);
  if (inUse) { out(`${inUse} is in use: stop npx herewide actions serve, then run this again.`); return 1; }
  const rest: InstallManifest = { ...m, changes: m.changes.filter((c) => c.product !== PRODUCT), folders: m.folders.filter((f) => f.product !== PRODUCT) };
  writeManifest(root, rest);
  if (!rest.products.length && !rest.changes.length) deleteManifest(root);
  // Never "every file is as it was" while something of HereWide is still here.
  const stays = rest.changes.length > 0 || packageUses(root).length > 0 || settingsLeft(root, false).length > 0;
  out(stays && !results.some((r) => r.outcome === 'kept' && !aside.includes(r)) ? `Removed: what HereWide wrote for this is out${results.some((r) => r.outcome === 'markers-removed') ? ' of the files you changed (above), which keep your own changes' : ''}${aside.length ? `, and what you wrote into HereWide's is in ${ASIDE}/` : ''}.` : results.some((r) => r.outcome === 'kept' && !aside.includes(r)) ? 'Removed, except the files you changed (above).' : aside.length ? `Removed: ${results.some((r) => r.outcome === 'markers-removed') ? 'HereWide\'s lines are out of the files you changed, every other file' : 'every file'} of yours is back exactly as it was, and what you wrote into HereWide's is in ${ASIDE}/.` : results.some((r) => r.outcome === 'markers-removed') ? 'Removed: HereWide\'s lines are out of the files you changed (above), which keep your own changes, and every other file is back exactly as it was.' : 'Removed: every file is back exactly as it was, and every file HereWide added is gone.');
  return 0;
}

/** Without a record: which files have lines of it (each ends in its mark), and which are HereWide's own. */
function leftHere(root: string, mark: string): string[] {
  const files: string[] = []; walk(root, root, 0, files);
  return files.filter((f) => /\.[cm]?[jt]sx?$/.test(f)).flatMap((f) => {
    const text = readSmall(join(root, f)); if (!text) return [];
    if (mark === CUSTOMERS_MARK && /^\/\/ [^\n]*Written by `npx herewide install`/.test(text)) return [`${f}: delete it`];
    const n = text.split(/\r?\n/).filter((l) => l.trimEnd().endsWith(mark)).length;
    return n ? [`${f}: take out ${n === 1 ? 'the line that ends' : `the ${n} lines that end`} in ${mark}`] : [];
  });
}

/** Where a file that HereWide made and you changed goes, when it could not work any more: as text, so that no build reads it. */
const ASIDE = '.herewide/removed';
const asideName = (p: string) => `${ASIDE}/${p.split('/').join('__')}.txt`;
/** Whether a file that is kept imports one that is gone: left where it is, it would stop your website from building. */
function needsWhatWent(root: string, file: string, results: Undo[]): boolean {
  const text = readFileSync(join(root, file), 'utf8');
  const gone = results.filter((r) => r.outcome === 'deleted' || (r.outcome === 'already' && !existsSync(join(root, r.path)))).map((r) => r.path.split('/').pop()!.replace(/\.[cm]?[jt]sx?$/, ''));
  return /herewide-customers\.\w+$/.test(file) || gone.some((g) => new RegExp(`['"/]${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.\\w+)?['"]`).test(text));
}
/** A recorded file's text where somebody changed it since: only there are single lines taken out. null: it is gone, or as HereWide left it. */
function changedSince(root: string, c: Change): string | null {
  const abs = safeRecordedPath(root, c.path); if (abs === null || !existsSync(abs)) return null;
  const now = readFileSync(abs);
  return isAsLeft(now, c) ? null : textOf(now);
}
/** Never half of a statement: where a line of HereWide's was split, usually by a formatter, taking out its marked piece would leave the rest. Says where, and that nothing was changed. */
function split(root: string, out: Out, title: string, products: string[]): boolean {
  let recorded: Change[] = [];
  try { recorded = (readManifest(root)?.changes ?? []).filter((c) => products.includes(c.product)); } catch { return false; /* said by the caller */ }
  const found = new Map<string, number[]>();
  for (const c of recorded) { const t = changedSince(root, c); if (t === null) continue; const n = [CUSTOMERS_MARK, MARK].flatMap((mark) => splitLines(joined(t, undefined, true), mark)).sort((a, b) => a - b); if (n.length) found.set(c.path, n); }
  if (!found.size) return false;
  out(`${title}: nothing was changed. Statements of HereWide's were written over several lines since, in a way that is not known for certain to be only a formatter's, and to take out only the piece that ends in its mark would stop your website:`);
  for (const [f, n] of found) out(`  ${f}: the statement${n.length === 1 ? '' : 's'} that end${n.length === 1 ? 's' : ''} on line ${n.join(', ')}`);
  out('Take each whole statement out by hand, from its first line to the one that ends in the mark, then run this again.');
  return true;
}
/** Never half of it: with a file or a name gone and a line of yours that uses it left, the website would stop. Says which lines, and that nothing was changed. */
function stopped(root: string, out: Out, title: string, what: { customers: boolean; actions: boolean }): boolean {
  let going: Change[] = [], all: Change[] = [];
  try { all = readManifest(root)?.changes ?? []; going = all.filter((c) => (what.actions && c.product === PRODUCT) || (what.customers && c.product === 'assistants')); } catch { return false; /* said by the caller */ }
  const changed = changedLines(root, going, all);
  if (changed.length) {
    out(`${title}: nothing was changed. ${changed.length === 1 ? 'A line' : 'Lines'} of HereWide's ${changed.length === 1 ? 'was' : 'were'} changed since it wrote ${changed.length === 1 ? 'it' : 'them'}, and may hold something of yours. Take ${changed.length === 1 ? 'it' : 'each'} out by hand (what is yours in it stays, without the mark at its end), then run this again:`);
    for (const l of showLines(changed)) out(l);
    out(notFinished(changed.length)); return true;
  }
  const used = neededByYou(root, what, going, all);
  if (!used.length) return false;
  out(`${title}: nothing was changed. You connected it by hand in ${used.length === 1 ? 'one file' : `${used.length} files`}, or only mention it there: these lines name files of HereWide's, or what they give, which would go. Where a line uses that, your website would not work without it: take the use out. If it only mentions it, take the mention out. Then run this again:`);
  for (const u of used) { out(`  In ${u.file}:`); for (const l of showLines(u.uses)) out(l); for (const l of usedLine(u.file, u.by)) out(l); }
  const lines = used.flatMap((u) => u.uses.map((l) => l.text)).join('\n'), back: string[] = [];
  if (/website\s*\.\s*user\s*\(/.test(lines)) back.push('website.user(request, yours) becomes what yours does: await yours()');
  if (/website\s*\.\s*protect\s*\(/.test(lines)) back.push('website.protect(handler) becomes your handler itself');
  if (/website\s*\.\s*act\s*\(/.test(lines)) back.push('website.act(area, headers, fields, yours) becomes await yours()');
  if (/website\s*\.\s*front\s*\(/.test(lines)) back.push('website.front(NextResponse, yours) becomes yours');
  if (back.length) out(`  What stood there before: ${back.join('; ')}.`);
  out(notFinished(used.reduce((n, u) => n + u.uses.length, 0)));
  return true;
}

/** Whether the manifest records anything of `actions init` (for `herewide remove`). */
export function hasRecordedActions(dir: string): boolean {
  try { return (readManifest(resolve(dir))?.changes ?? []).some((c) => c.product === PRODUCT); } catch { return false; }
}


export interface TryOptions {
  /** The project folder: what is configured there is said too (proposal, standalone, keys). */
  dir?: string;
  /** The website areas your plan offers to a customer's assistant. Found in dir by itself. */
  areas?: string[];
  /** A page of the site, for the analytics check. Default: the home page at the actions' own origin. */
  siteUrl?: string;
  /** Developer detail: every check, as herewide doctor says it. */
  verbose?: boolean;
  projectKey?: string;
  /** HereWide's address, for the analytics checks of herewide doctor. */
  origin?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * One customer's assistant, end to end (assistant-try.ts): true does it and waits for a person to allow it in their browser; false leaves it out. Left out, it
   * is done when somebody is at the terminal (`somebody`), and otherwise said to be still open: an assistant or a script is never asked to allow anything.
   */
  customer?: boolean;
  somebody?: boolean;
  /** Shows the person the address to open. Default: prints it, and opens a browser where it can. */
  show?: (url: string) => void;
  waitMs?: number;
  /** Told the same as data, for --json. */
  report?: (r: Report) => void;
}

/** The areas of the website that the plan in this folder offers to a customer's assistant. */
function areasOffered(dir: string | undefined): string[] {
  if (!dir) return [];
  try { return accessCheck(resolve(dir), readJson(join(resolve(dir), PROPOSAL_FILE)) as Proposal & AssistantsPlan, process.env).offered; } catch { return []; }
}

/** The actions of this folder that are written in code, where no plan is: the files that hold them, and those only a signed-in customer gets. */
function writtenInCode(dir: string | undefined): { where: string; files: string[]; readonly signedIn: string[] } | null {
  if (!dir || existsSync(join(resolve(dir), PROPOSAL_FILE))) return null;
  const files = codeFiles(dir); if (!files.length) return null;
  let signedIn: string[] | null = null;
  return { where: namedFiles(files), files, get signedIn() { return (signedIn ??= findCodeActions(dir).filter((a) => files.includes(a.file) && a.access === 'signed-in').map((a) => a.name)); } };
}
/** `herewide actions try <address>`. */
export async function actionsTry(address: string | undefined, out: Out, fetcher: typeof fetch = fetch, opts: TryOptions = {}): Promise<number> {
  const areas = areasOffered(opts.dir), inCode = writtenInCode(opts.dir);
  const said: string[] = [];
  const code = await tryActions(address, (l) => { said.push(l); out(l); }, fetcher, areas, inCode, opts.dir);
  if (code === 2 || !address) { if (inCode) { out(nextLine({ command: `npx herewide actions try <address of your actions>`, why: `your server's address and the path that ${inCode.where} gives to actions.http()` })); return code; } out(nextLine({ command: `npx herewide actions check${dirArg(opts.dir)}`, why: 'it names the address of your actions' })); return code; }
  // What a customer allows is seen working only when a customer has allowed something: a person at a browser, never this command.
  let seen: CustomerTry | null = null;
  // (It opens an area of the plan; actions written in code have none.)
  if (code === 0 && !inCode && (opts.customer ?? opts.somebody ?? false)) {
    seen = await tryAsCustomer({ base: address, fetcher, ...(opts.waitMs === undefined ? {} : { waitMs: opts.waitMs }), show: (url, area) => {
      out(''); out(`Now as a customer of yours: a test assistant in this terminal asks your website to let it look at “${area}” for one customer, and nothing else.`);
      out('Open this address in your browser, sign in to your own website as a test customer, and press Allow (three minutes; Ctrl+C leaves it out):'); out(`  ${url}`);
      opts.show?.(url);
    } });
  }
  // What went wrong, for --json: the sentences, never what your server answered.
  const error = code === 0 ? null : said.filter((l) => l && !l.startsWith('  ') && !l.startsWith('ok  ')).join('\n');
  await connectedSummary(address, code, out, fetcher, { ...opts, areas, ...(opts.report ? { report: (r) => opts.report!(error ? { error, ...r } : r) } : {}) }, seen);
  return code;
}

/** What is connected and what still needs configuring, in the owner's words; the doctor's own checks with --verbose. Never changes the exit code of try. */
async function connectedSummary(address: string, code: number, out: Out, fetcher: typeof fetch, o: TryOptions, seen: CustomerTry | null = null): Promise<void> {
  const env = o.env ?? process.env, inCode = writtenInCode(o.dir), noPlan = !inCode && !!o.dir && !existsSync(join(resolve(o.dir), PROPOSAL_FILE));
  const done: string[] = [];
  /** Set up and answering, and not yet seen to work for a customer. */
  const unseen: string[] = [];
  const todo: string[] = [];
  const notChecked: string[] = [];
  const base = address.replace(/\/+$/, '');
  let offered: string[] = [];
  let reached = false;
  let decisions: ReturnType<typeof toDecide> = [];
  try { const r = await fetcher(base, { signal: AbortSignal.timeout(10_000) }); reached = true; const b = await r.json() as Json; if (Array.isArray(b.actions)) offered = (b.actions as Array<{ name: string }>).map((a) => a.name); } catch { /* said above */ }
  const customers = code === 0 && (await assistantsAt(base, fetcher)).is === 'on';
  const asked = code === 0 && !!inCode && (customers || await asksFirst(base, fetcher));
  if (code === 0) {
    if (offered.length) done.push(`AI agents can use ${offered.length} action${offered.length === 1 ? '' : 's'} on this site (${offered.slice(0, 6).join(', ')}${offered.length > 6 ? ', …' : ''}) over MCP, REST and WebMCP.`);
    else if (!customers) done.push(inCode?.signedIn.length ? `The actions answer. An assistant that is not signed in is offered nothing; for your signed-in customers, ${inCode.where} has ${inCode.signedIn.join(', ')}.` : 'The actions answer, but nothing is offered yet.');
    if (asked) unseen.push(`Your customers' assistants${inCode!.signedIn.length ? ` (${inCode!.signedIn.join(', ')}, in ${inCode!.where})` : ''}. Your server asks the customer to sign in and allow an assistant first, and only a person can do that: add ${base}/mcp to an assistant (above), sign in to your own website as a test customer and press Allow.`);
    else if (customers) {
      const areas = o.areas?.length ? `: ${o.areas.slice(0, 6).join(', ')}${o.areas.length > 6 ? ', …' : ''}` : '';
      const again = `npx herewide actions try ${base} --customer`;
      if (seen?.state === 'confirmed') done.push(`Your customers' assistants, seen working from end to end: you allowed a test assistant as a customer of your own website, it opened “${seen.title}” and got your page “${seen.page}” in ${(seen.ms / 1000).toFixed(1)} s. ${seen.givenBack ? 'It gave the permission back, and changed nothing.' : `It changed nothing. Your website did not take the permission back when it was given back: stop it at ${new URL(base).origin}${new URL(base).pathname}/oauth/permissions (it ends by itself within a day).`}${offered.length ? '' : ' Nothing is offered to agents without a customer.'}`);
      else unseen.push(`Your customers' assistants${areas}. ${seen === null ? `A customer has to allow one before it can be seen working, and only a person can do that: ${again} (you sign in to your own website as a test customer and press Allow; about a minute).` : seen.state === 'not_offered' ? `Not tried: ${seen.why}.` : `Not seen working: ${seen.why}. Once more: ${again}`}${offered.length ? '' : ' Nothing is offered to agents without a customer.'}`);
    }
  }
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
  const id = (named || new URL(base).hostname).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'my-site';
  if (code === 0) {
    out('');
    out('See it with your own assistant now, then ask it something only your business can answer:');
    out(`  Claude Code   claude mcp add --transport http ${id} ${base}/mcp`);
    out(`  Codex         codex mcp add ${id} --url ${base}/mcp`);
    out(`                then add required = true under [mcp_servers.${id}] in ~/.codex/config.toml: otherwise Codex may answer before it is connected.`);
    out('  Claude and ChatGPT on the web or phone reach it once your site is on a public https address.');
  }
  // Analytics: the website line, on the page itself.
  const page = o.siteUrl ?? `${new URL(base).origin}/`;
  const here = o.dir && o.origin ? projectKeyHere(o.dir, o.projectKey, o.origin, env) : { ...(o.projectKey ? { key: o.projectKey } : {}), found: false, say: [] };
  let key = here.key;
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
    const checks = await websiteChecks({ dir: o.dir, projectKey: key, origin: o.origin, siteUrl: page, fetcher, files: (() => { try { return readManifest(o.dir!)?.changes.map((c) => c.path); } catch { return undefined; } })() }, here);
    const bad = checks.filter((c) => c.level === 'fail');
    if (bad.length) todo.push(`Analytics checks: ${bad.length} to put right (--verbose shows them; or npx herewide doctor --site-url ${page}).`);
    if (o.verbose) { out(''); out('herewide doctor:'); for (const c of checks) out(`  ${c.level.padEnd(5)} ${c.message}`); }
  }
  notChecked.push('SITE_HOSTS on your server (the names it answers to; DNS rebinding protection). A server\'s environment cannot be seen from outside: before going live make sure it is set to your site\'s names.');
  // Configuration in the project folder.
  if (o.dir) {
    const dir = resolve(o.dir);
    let p: Proposal | null = null;
    try { p = readJson(join(dir, PROPOSAL_FILE)) as Proposal; } catch { p = null; }
    // The usual reason a first call fails: the site runs on another port than the one the proposal names.
    const asked = typeof p?.apiBaseUrl === 'string' ? p.apiBaseUrl : null;
    const here = /^https?:\/\/[^/]+/.exec(base)?.[0] ?? null;
    if (code !== 0 && reached && p && 'routes' in (p.source ?? {}) && asked && here && asked !== here && !env.API_BASE_URL && asked !== `http://localhost:${localAddress(siteCode(dir)).port}`) todo.push(`Your site answers at ${here}, but the actions may be asking it at ${asked}, unless your server is given PORT: start it with API_BASE_URL=${here}, or put that in "apiBaseUrl" in ${PROPOSAL_FILE}.`);
    const file = p?.generated?.file ?? inCode?.files[0] ?? ['herewide-actions.ts', 'herewide-actions.mjs', 'src/herewide-actions.ts', 'src/herewide-actions.mjs'].find((f) => existsSync(join(dir, f)));
    const text = file && existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '';
    if (p && isObj(p.operations)) {
      // What changes something is never suggested: opening it is for the owner to think of, not for a command to remind them of.
      const closed = Object.values(p.operations).filter((x) => isObj(x) && !x.access && !x.missing), hidden = closed.filter((x) => x.risk === 'read').length, others = closed.length - hidden;
      decisions = toDecide(closed);
      if (hidden) todo.push(`${hidden} more read${hidden === 1 ? ' was' : 's were'} found in your code and ${hidden === 1 ? 'is' : 'are'} offered to nobody: give one an access in ${PROPOSAL_FILE} if everybody may see what it answers.${others ? ` ${others} that change${others === 1 ? 's' : ''} something ${others === 1 ? 'is' : 'are'} offered to nobody too, and stay${others === 1 ? 's' : ''} so unless you decide otherwise.` : ''}`);
    }
    if (/^\s*standalone:\s*true/m.test(text)) todo.push('HereWide account: the actions run on their own, so calls are only printed by your server. To see every agent, action and sale in HereWide: npx herewide actions connect');
    else if (p?.generated?.serve === 'serve') notChecked.push('Whether calls reach your HereWide account: npx herewide actions serve says so when it starts (HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY).');
    else if (/createActions\(/.test(text)) done.push('HereWide account: calls are reported to HereWide (keys set on the server).');
  }
  out('');
  out('Connected:');
  for (const l of done) out(`  ✓ ${l}`);
  if (!done.length) out('  nothing yet');
  if (unseen.length) { out('Set up and answering, not yet seen working:'); for (const l of unseen) out(`  ○ ${l}`); }
  if (todo.length) { out('Still to configure:'); for (const l of todo) out(`  • ${l}`); }
  if (notChecked.length) { out('Not checked from here (try sees what the server answers, not its settings):'); for (const l of notChecked) out(`  - ${l}`); }
  const again = `npx herewide actions try ${shellArg(base)}${dirArg(o.dir)}`, look = `npx herewide actions check${dirArg(o.dir)}`;
  const next: Next = code !== 0 ? (reached ? (o.areas?.length && !customers ? { command: look, why: 'it says what keeps your customers\' assistants off' } : { command: again, why: 'once what is said above is put right' }) : { command: again, why: 'once your server is running and this is the address of your actions' })
    : asked ? { command: `claude mcp add --transport http ${id} ${shellArg(`${base}/mcp`)}`, why: 'or add that address to another assistant; then signs in to your own website as a test customer and presses Allow', person: true }
    : unseen.length ? (seen?.state === 'not_offered' ? { command: look, why: 'it says which areas are open to your customers\' assistants' } : { command: `${again} --customer`, why: 'signs in to your own website as a test customer and presses Allow; about a minute', person: true })
    : !offered.length && !customers ? inCode ? { command: `${look} --url ${shellArg(base)}`, why: `nothing is offered to an assistant that is not signed in: the owner chooses, in ${inCode.where}` } : { command: look, why: `nothing is offered yet: the owner chooses, in ${noPlan ? 'the file where your actions are written (it is not in this folder)' : PROPOSAL_FILE}` }
    : { command: null, why: `it works${todo.length ? '. What you could still add is above' : ''}.` };
  o.report?.({ dryRun: false, writes: [], address: base, offered, areas: o.areas ?? [], needsDecision: decisions, connected: done, setUpNotSeen: unseen, todo, notChecked, ...nextJson(next) });
  out('');
  out(nextLine(next));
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

async function tryActions(address: string | undefined, out: Out, fetcher: typeof fetch, /** The website areas your plan offers to a customer's assistant. */ areas: string[] = [], inCode: { where: string; readonly signedIn: string[] } | null = null, dir?: string): Promise<number> {
  if (!address || !/^https?:\/\//.test(address)) { out('Usage: herewide actions try <address of your actions, e.g. http://localhost:3000/api/actions>'); return 2; }
  const base = address.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  const ask = async (path: string, init?: RequestInit): Promise<{ status: number; body: unknown; went?: string; asks?: boolean } | null> => {
    try { const r = await fetcher(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) }); const asks = signInAsked(r); const t = await r.text(); let body: unknown = t; try { body = JSON.parse(t); } catch { /* text */ } return { status: r.status, body, ...(asks ? { asks } : {}), ...(r.redirected ? { went: new URL(r.url).pathname } : {}) }; } catch { return null; }
  };
  const list = await ask('');
  if (!list) { out(`Nothing answers at ${base}. Is your server running, and is this the address of your actions?`); return 1; }
  if (list.went && !(isObj(list.body) && Array.isArray(list.body.actions))) {
    const at = new URL(base).pathname;
    out(`${base} was answered by your site's own check, which sent it on to ${list.went}. AI agents have no account there, so they would never reach your actions.`);
    if (areas.length) { for (const l of FRONT) out(l); return 1; }
    out(`Leave this address out where that check (often in proxy.ts or middleware.ts) sends people to the sign-in page, and only there: if (!signedIn && !request.nextUrl.pathname.startsWith('${at}/')) return NextResponse.redirect(…);`);
    out('Everything else it does should go on for this address too, above all a header it sets or takes off to say who is signed in. Your actions decide for themselves who may do what.');
    return 1;
  }
  if (list.status === 421) { out(`${base} answered 421: the server refuses that name, ${new URL(base).host}. It answers only to the names in SITE_HOSTS where it runs. Use one of those here, or add this one there and start it again.`); return 1; }
  if (list.status !== 200 || !isObj(list.body) || !Array.isArray(list.body.actions)) { out(`${base} answered ${list.status}, not a list of actions. Is this the address you gave actions.http()?`); return 1; }
  const acts = list.body.actions as Array<{ name: string; title?: string; risk: string; input?: Json }>;
  out(`What an AI agent that is not signed in sees at ${base}:`);
  // (try asks over HTTP only: it cannot see the server's settings, such as SITE_HOSTS, or its files.)
  const live = await assistantsAt(base, fetcher), why = live.is === 'on' ? null : notOn(live, base, dir);
  if (!acts.length) out(areas.length || live.is === 'on' ? '  nothing: it needs a customer\'s permission first.' : inCode?.signedIn.length ? `  nothing: what ${inCode.where} offers is for your signed-in customers (${inCode.signedIn.join(', ')}).` : `  nothing yet. Give an action that only reads an access (access: 'public')${inCode ? ` in ${inCode.where}` : ''} to offer it.`);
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
  if (areas.length || live.is === 'on' || live.is === 'elsewhere') lines.push(['Customers\' assistants', live.is === 'on', !why ? `${origin}/.well-known/poppy.json (a customer can allow one${areas.length ? `: ${areas.slice(0, 6).join(', ')}${areas.length > 6 ? ', …' : ''}` : ''})` : `${why.line}${why.add.length ? ':' : ''}`]);
  for (const [what, ok, detail] of lines) out(`${ok ? 'ok  ' : what === 'UCP checkout' ? 'info' : 'FAIL'}  ${what.padEnd(24)} ${detail}`);
  if (areas.length) for (const l of live.is === 'went' ? FRONT : why?.add ?? []) out(`      ${l}`);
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
  out('  Connected to HereWide (npx herewide actions connect), everything an agent changes appears there: agent, action, outcome, and any sale. Looking something up, as here, is not sent.');
  return ok && lines.every((l) => l[0] === 'UCP checkout' || l[1]) ? 0 : 1;
}
