/**
 * HereWide Actions for a site in any language (Python, PHP, Ruby, .NET, Java, Go …), with no code: `herewide actions init --from <its OpenAPI description>`
 * writes the proposal the owner reviews (herewide.actions.json), and `herewide actions serve` offers it to AI agents over REST, MCP and WebMCP from a small
 * server of its own beside the app, which it calls like any other client.
 *
 *   npx herewide actions serve [--port 4100]
 *
 * What it cannot do, it says: a purchase needs a price worked out in code, and signed-in access needs the app's own sign-in; both need the library.
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { createActions, fromOpenAPI, memoryStore, sqliteStore, type OpenApiOperation, type Store } from './actions/index';
import { readJson } from './discover-actions';
import { MANIFEST_FILE } from './manifest';
import { checkProposal, PROPOSAL_FILE, type Proposal } from './discover-plan';

type Out = (line: string) => void;

/** The other languages websites are written in: how to recognise one, and where its OpenAPI description is. */
const LANGUAGES: Array<{ name: string; files: string[]; within?: { file: string; has: RegExp }; describe: string }> = [
  { name: 'FastAPI (Python)', files: ['requirements.txt', 'pyproject.toml'], within: { file: '', has: /\bfastapi\b/i }, describe: 'FastAPI describes itself. Start your app, then:\n    npx herewide actions init --from http://localhost:8000/openapi.json\nOr without starting it, with main:app as your own module and app:\n    python -c "import json; from main import app; print(json.dumps(app.openapi()))" > openapi.json\n    npx herewide actions init --from openapi.json' },
  { name: 'Django (Python)', files: ['manage.py'], describe: 'Django REST framework is described by drf-spectacular (python manage.py spectacular --format openapi-json --file openapi.json). Then:\n    npx herewide actions init --from openapi.json' },
  { name: 'Python', files: ['requirements.txt', 'pyproject.toml', 'Pipfile'], describe: 'Describe the routes AI agents may use in an OpenAPI 3 file (JSON), by hand or with your framework\'s own tool. Then:\n    npx herewide actions init --from openapi.json' },
  { name: 'WordPress', files: ['wp-config.php', 'wp-includes/version.php'], describe: 'For a WooCommerce shop: npx herewide add commerce (sandbox). For anything else, describe the REST routes AI agents may use in an OpenAPI 3 file (JSON), then:\n    npx herewide actions init --from openapi.json' },
  { name: 'Laravel (PHP)', files: ['artisan'], describe: 'Scramble describes a Laravel API without annotations (composer require dedoc/scramble). Start your app, then:\n    npx herewide actions init --from http://localhost:8000/docs/api.json' },
  { name: 'PHP', files: ['composer.json', 'index.php'], describe: 'Describe the routes AI agents may use in an OpenAPI 3 file (JSON), then:\n    npx herewide actions init --from openapi.json' },
  { name: 'Ruby on Rails', files: ['config/routes.rb'], describe: 'rswag describes a Rails API. Or write the routes AI agents may use in an OpenAPI 3 file (JSON). Then:\n    npx herewide actions init --from openapi.json' },
  { name: 'Java', files: ['pom.xml', 'build.gradle', 'build.gradle.kts'], describe: 'springdoc-openapi describes a Spring app. Start your app, then:\n    npx herewide actions init --from http://localhost:8080/v3/api-docs' },
  { name: 'Go', files: ['go.mod'], describe: 'Describe the routes AI agents may use in an OpenAPI 3 file (JSON), then:\n    npx herewide actions init --from openapi.json' },
];
export function otherLanguage(dir: string, names: readonly string[]): { name: string; describe: string } | null {
  if (names.some((n) => /\.(cs|fs|vb)proj$|\.sln$/.test(n))) return { name: '.NET', describe: 'ASP.NET Core describes itself (AddOpenApi and MapOpenApi). Start your app, then, with the port it prints:\n    npx herewide actions init --from http://localhost:<port>/openapi/v1.json' };
  for (const l of LANGUAGES) {
    const f = l.files.find((x) => existsSync(join(dir, x)));
    if (!f) continue;
    if (l.within && !l.files.some((x) => { try { return l.within!.has.test(readFileSync(join(dir, x), 'utf8')); } catch { return false; } })) continue;
    return { name: l.name, describe: l.describe };
  }
  return null;
}

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];
/**
 * A description ready to be saved: every operation has an id agents can be given a name from. Some tools leave it out (ASP.NET Core) or make it from the
 * function, the path and the method together (FastAPI: bikes_bikes_get), which is no name for a tool.
 */
export function nameOperations(spec: unknown): void {
  const paths = (spec as { paths?: Record<string, Record<string, { operationId?: unknown }>> } | null)?.paths;
  if (!paths || typeof paths !== 'object') return;
  const taken = new Set<string>();
  for (const [path, item] of Object.entries(paths)) for (const m of METHODS) {
    const op = item?.[m];
    if (!op || typeof op !== 'object') continue;
    const words = path.replace(/[{}]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
    let id = typeof op.operationId === 'string' ? op.operationId.replace(/[^\w]+/g, '_') : '';
    const tail = `_${path.replace(/[^A-Za-z0-9]/g, '_').replace(/^_/, '')}_${m}`;
    if (id.endsWith(tail) && id.length > tail.length) id = id.slice(0, -tail.length);
    if (!/^[A-Za-z]/.test(id)) id = [m, ...words].join('_');
    let unique = id; for (let i = 2; taken.has(unique); i++) unique = `${id}_${i}`;
    taken.add(unique);
    op.operationId = unique;
  }
}

/** What init writes when no name was found. */
export const UNNAMED = 'Your business name';

export const SERVE_PORT = 4100;
const isConnected = (env: NodeJS.ProcessEnv) => !!(env.HEREWIDE_PROJECT_KEY && env.HEREWIDE_API_KEY);
/** What `actions check` reads in place of an actions file: this server imports the description, and runs on its own until the keys are set. */
export const servedCode = (env: NodeJS.ProcessEnv): string => `fromOpenAPI(spec, …)\n${isConnected(env) ? '' : 'standalone: true'}`;
/** The requests this server remembers, taken out by `actions remove`. Returns the file still in use, if one is. */
export function removeKept(root: string): string | null {
  for (const f of ['actions.db-wal', 'actions.db-shm', 'actions.db']) {
    const at = join(root, MANIFEST_FILE, '..', f);
    try { rmSync(at, { force: true }); } catch { return `.herewide/${f}`; }
  }
  return null;
}

export interface ServeOptions { dir: string; port?: number | undefined; env?: NodeJS.ProcessEnv; /** For tests: do not wait for the process to be stopped. */ once?: (server: Server) => void }
export async function actionsServe(o: ServeOptions, out: Out): Promise<number> {
  const dir = resolve(o.dir); const env = o.env ?? process.env;
  const file = join(dir, PROPOSAL_FILE);
  if (!existsSync(file)) { out(`No ${PROPOSAL_FILE} here. Start with: npx herewide actions init --from <your API's OpenAPI description, a file or its address>`); return 1; }
  let p: Proposal; let spec: unknown;
  try { p = readJson(file) as Proposal; } catch (e) { out(`${PROPOSAL_FILE} is not valid JSON: ${(e as Error).message}`); return 1; }
  if (!p.source?.openapi) { out(`Your own server offers these actions (${p.generated?.file ?? 'the actions file'}): start your app as usual, then: npx herewide actions try <its address>/api/actions`); return 1; }
  try { spec = JSON.parse(readFileSync(join(dir, p.source.openapi), 'utf8')); } catch (e) { out(`${p.source.openapi} could not be read: ${(e as Error).message}`); return 1; }
  const operations: Record<string, OpenApiOperation> = {};
  for (const [id, x] of Object.entries(p.operations ?? {})) {
    if (!x?.access) continue;
    if (x.risk === 'purchase') { out(`  Not offered: ${id}. A purchase needs a price your server works out, which takes code (docs/actions.md, "An API you already have").`); continue; }
    if (x.access === 'signed-in') { out(`  Not offered: ${id}. "signed-in" needs your app's own sign-in, which takes code (docs/actions.md). Use "public" or "verified-agent", or leave it null.`); continue; }
    operations[id] = { access: x.access, ...(x.risk ? { risk: x.risk } : {}), ...(x.name ? { name: x.name } : {}), ...(x.description ? { description: x.description } : {}), ...(x.exposeProtected === true ? { exposeProtected: true } : {}) } as OpenApiOperation;
  }
  // The same rules as `actions check`: nothing is served while one of them is broken.
  const chosen = Object.fromEntries(Object.entries(p.operations ?? {}).filter(([id, x]) => operations[id] || !x?.access));
  const wrong = checkProposal({ ...p, operations: chosen }, servedCode(env), spec, { ...env, NODE_ENV: undefined }).findings.filter((f) => f.level === 'problem');
  if (wrong.length) { out('Nothing is served until this is put right:'); for (const f of wrong) out(`  ✗ ${f.op ? `${f.op}: ` : ''}${f.message}`); return 1; }
  if (!Object.keys(operations).length) { out(`Nothing is offered yet: give an operation an access in ${PROPOSAL_FILE}, then run this again.`); return 1; }
  // The name init leaves to be filled in is never told to an assistant.
  const business = p.business && p.business.name !== UNNAMED ? p.business : null;
  if (!business) out(`  Assistants are not told whose actions these are: put your business's name in "business" in ${PROPOSAL_FILE}.`);
  const connected = isConnected(env);
  // Each request is carried out once, also across a restart.
  let store: Store = memoryStore(); let kept: { close(): void } | null = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    mkdirSync(join(dir, MANIFEST_FILE, '..'), { recursive: true });
    const db = new DatabaseSync(join(dir, MANIFEST_FILE, '..', 'actions.db'));
    store = sqliteStore(db); kept = db;
  } catch { /* this Node has no node:sqlite, or the folder cannot be written */ }
  const hosts = env.SITE_HOSTS?.split(',').map((h) => h.trim()).filter(Boolean);
  let listener;
  try {
    const actions = createActions({
      ...(connected ? {} : { standalone: true }), store, ...(business ? { business } : {}),
      onEvent: (e) => out(`[actions] ${e.via} · ${e.agent ?? 'unnamed agent'} (${e.identity}) · ${e.action} · ${e.status}${e.reason ? ` (${e.reason})` : ''} · ${Math.round(e.ms)} ms`),
      onError: (e, about) => out(`[actions] ${about.action} · ${about.step}: ${(e as Error).message}`),
    });
    const api = fromOpenAPI(spec, { baseUrl: env.API_BASE_URL ?? p.apiBaseUrl, operations, ...(env.API_AUTHORIZATION ? { headers: { authorization: env.API_AUTHORIZATION } } : {}) });
    for (const d of api.definitions) actions.define(d);
    ({ listener } = actions.http('/api/actions', hosts?.length ? { hosts } : {}));
  } catch (e) { kept?.close(); out((e as Error).message); return 1; }
  const port = o.port ?? (Number(env.PORT) || SERVE_PORT); const host = env.HOST ?? '127.0.0.1';
  const server = createServer((q, a) => void listener(q, a));
  server.once('close', () => kept?.close());
  const failed = await new Promise<Error | null>((done) => { server.once('error', done); server.listen(port, host, () => done(null)); });
  if (failed) { kept?.close(); out((failed as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use: npx herewide actions serve --port ${port + 1}` : failed.message); return 1; }
  const listening = (server.address() as { port: number }).port;
  const at = `http://localhost:${listening}/api/actions`;
  out(`AI agents can use ${Object.keys(operations).length} action${Object.keys(operations).length === 1 ? '' : 's'}${business ? ` of ${business.name}` : ''} at ${at}`);
  out(`  Your app is asked at ${env.API_BASE_URL ?? p.apiBaseUrl} (API_BASE_URL changes it).${kept ? '' : ' Request ids are kept in memory only: this Node.js has no node:sqlite.'}`);
  out(connected ? '  Connected to HereWide: every call, approval and rule is there.' : '  On its own: nothing is sent anywhere. Set HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY to see every call in HereWide, and to approve and set rules there.');
  out(`  See what an agent sees: npx herewide actions try ${at}`);
  out(`  On your website: run this beside your app and pass /api/actions on to it, for example in nginx:  location /api/actions { proxy_pass http://127.0.0.1:${listening}; proxy_set_header Host $host; }`);
  if (!hosts?.length) out('  Then set SITE_HOSTS to your site\'s names (shop.example,www.shop.example), so a request for any other name is refused.');
  if (o.once) { o.once(server); return 0; }
  await new Promise<void>((done) => { for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { server.close(() => done()); server.closeAllConnections(); }); });
  return 0;
}
