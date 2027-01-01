/**
 * AI actions for the websites most people have, not only Next.js and Express (22 December 2026): SvelteKit, Nuxt and Astro were told "0 routes" and given a
 * step that could not work; Python, PHP, Ruby and .NET got "No package.json". Each form here was also run on a real installation of the framework.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsCheck, actionsInit, actionsRemove } from '../../src/actions-cli';
import { actionsServe, nameOperations, otherLanguage } from '../../src/actions-serve';
import { discover } from '../../src/discover-actions';

type Json = Record<string, any>;
const dirs: string[] = []; const servers: Server[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections(); }); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const at = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-any-')); dirs.push(d); for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const pkg = (deps: Json) => JSON.stringify({ name: 'site', type: 'module', dependencies: deps });
const said = () => { const l: string[] = []; return { out: (s: string) => void l.push(s), text: () => l.join('\n') }; };
const routes = (d: string) => Object.fromEntries(discover(d).routes.map((r) => [`${r.method} ${r.path}`, r.sensitive]));
const proposal = (d: string) => JSON.parse(readFileSync(join(d, 'herewide.actions.json'), 'utf8')) as Json;

describe('SvelteKit, Nuxt and Astro', () => {
  const SVELTE = {
    'package.json': pkg({ '@sveltejs/kit': '^2' }),
    'src/routes/api/classes/+server.ts': '/** Classes this week. */\nexport const GET = async () => json([]);\nexport const POST = async () => json({});\n',
    'src/routes/(shop)/api/classes/[id=integer]/+server.ts': 'export function GET({ params }) { return json(params); }\n',
    'src/routes/api/plan/+server.ts': 'export const GET = async ({ locals }) => { if (!locals.user) error(401); return json(locals.user); };\n',
    'src/routes/api/[[lang]]/x/+server.ts': 'export const GET = async () => json([]);\n',
  };
  it('SvelteKit: finds each method, holds back what reads the signed-in person, and writes a route that serves', async () => {
    const d = at(SVELTE);
    expect(routes(d)).toEqual({ 'GET /api/classes': [], 'POST /api/classes': [], 'GET /api/classes/{id}': [], 'GET /api/plan': ['reads who is signed in'] });
    expect(await actionsInit({ dir: d }, said().out)).toBe(0);
    expect(Object.fromEntries(Object.values<Json>(proposal(d).operations).map((o) => [`${o.method} ${o.path}`, o.access]))).toEqual({ 'GET /api/classes': 'public', 'POST /api/classes': null, 'GET /api/classes/{id}': 'public', 'GET /api/plan': null });
    expect(readFileSync(join(d, 'src/routes/api/actions/[...path]/+server.js'), 'utf8')).toMatch(/from '\.\.\/\.\.\/\.\.\/\.\.\/herewide-actions\.mjs'[\s\S]*export const GET[\s\S]*export const POST/);
  });
  it('a hook in front of every route that turns people away may be the sign-in: then nothing is suggested for everybody', () => {
    const d = at({ ...SVELTE, 'src/hooks.server.ts': "export const handle = ({ event, resolve }) => (allowed(event) ? resolve(event) : new Response('no', { status: 401 }));\n" });
    expect(Object.values(routes(d)).every((s) => s.length > 0)).toBe(true);
    expect(Object.values(routes(at({ ...SVELTE, 'src/hooks.server.ts': 'export const handle = ({ event, resolve }) => resolve(event); // timing only\n' }))).some((s) => s.length === 0)).toBe(true);
  });
  it('Nuxt: the method is in the file\'s name, and both the folder and its own address are served', async () => {
    const d = at({ 'package.json': pkg({ nuxt: '^4' }), 'nuxt.config.ts': 'export default defineNuxtConfig({ app: { head: { title: "Harbour Prints" } } });\n', 'server/api/products.get.ts': '/** Every print. */\nexport default defineEventHandler(() => []);\n', 'server/api/products/[id].get.ts': 'export default defineEventHandler(() => ({}));\n', 'server/api/orders.post.ts': 'export default defineEventHandler(() => ({}));\n', 'server/api/any.ts': 'export default defineEventHandler(() => ({}));\n' });
    expect(Object.keys(routes(d)).sort()).toEqual(['ANY /api/any', 'GET /api/products', 'GET /api/products/{id}', 'POST /api/orders']);
    expect(await actionsInit({ dir: d }, said().out)).toBe(0);
    expect(existsSync(join(d, 'server/routes/api/actions/index.js')) && existsSync(join(d, 'server/routes/api/actions/[...path].js'))).toBe(true);
    expect(Object.values<Json>(proposal(d).operations).find((o) => o.path === '/api/any')).toMatchObject({ access: null });
    expect(readFileSync(join(d, 'server/herewide-actions.mjs'), 'utf8')).toMatch(/business: \{ name: 'Harbour Prints' \}/);
  });
  it('Astro: says when the project has no server adapter to answer with', async () => {
    const files = { 'src/pages/index.astro': '<html><head><title>Clay Studio</title></head></html>', 'src/pages/api/workshops.ts': 'export const GET = async () => new Response("[]");\n' };
    const without = said(); const d = at({ ...files, 'package.json': pkg({ astro: '^5' }) });
    expect(await actionsInit({ dir: d }, without.out)).toBe(0);
    expect(without.text()).toMatch(/only with a server adapter/);
    expect(readFileSync(join(d, 'src/pages/api/actions/[...path].js'), 'utf8')).toMatch(/prerender = false/);
    const having = said(); await actionsInit({ dir: at({ ...files, 'package.json': pkg({ astro: '^5', '@astrojs/node': '^9' }) }) }, having.out);
    expect(having.text()).not.toMatch(/server adapter/);
  });
});

describe('an app in any other language', () => {
  it('is recognised, and told the way that works for it', async () => {
    const say = async (files: Record<string, string>) => { const l = said(); expect(await actionsInit({ dir: at(files) }, l.out)).toBe(0); return l.text(); };
    expect(await say({ 'requirements.txt': 'fastapi\n' })).toMatch(/FastAPI[\s\S]*localhost:8000\/openapi\.json/);
    expect(await say({ 'manage.py': '' })).toMatch(/Django[\s\S]*drf-spectacular/);
    expect(await say({ artisan: '', 'composer.json': '{}', 'package.json': '{"devDependencies":{"vite":"7"}}' })).toMatch(/Laravel[\s\S]*Scramble/);
    expect(await say({ 'config/routes.rb': '' })).toMatch(/Rails/);
    expect(await say({ 'Shop.csproj': '' })).toMatch(/\.NET[\s\S]*openapi\/v1\.json/);
    expect(await say({ 'index.html': '<title>Plumber</title>' })).toMatch(/website of pages with no server code/);
    const empty = said(); expect(await actionsInit({ dir: at({}) }, empty.out)).toBe(2); expect(empty.text()).toMatch(/No website or app found/);
    expect(otherLanguage(at({ 'package.json': '{}' }), ['package.json'])).toBeNull();
  });
  it('gives every operation a name an agent can use, once', () => {
    const spec = { paths: { '/bikes': { get: { operationId: 'bikes_bikes_get' } }, '/bikes/{id}': { get: {}, put: { operationId: 'x' } }, '/other': { get: { operationId: 'x' } } } };
    nameOperations(spec);
    expect([spec.paths['/bikes'].get, spec.paths['/bikes/{id}'].get, spec.paths['/bikes/{id}'].put, spec.paths['/other'].get].map((o: Json) => o.operationId)).toEqual(['bikes', 'get_bikes_id', 'x', 'x_2']);
  });

  const SPEC = {
    openapi: '3.1.0', info: { title: 'Moor Bike Hire', version: '1', description: 'Bicycles by the day.' }, components: { securitySchemes: { b: { type: 'http', scheme: 'bearer' } } },
    paths: { '/bikes': { get: { operationId: 'bikes_bikes_get', summary: 'Every bicycle.', responses: { 200: { description: 'ok' } } } }, '/history': { get: { summary: 'Hires of the customer signed in.', security: [{ b: [] }], responses: { 200: { description: 'ok' } } } }, '/hires': { post: { operationId: 'hire', summary: 'Hires one.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { bike: { type: 'string' } } } } } }, responses: { 201: { description: 'ok' } } } } },
  };
  /** The app itself: another program on another port, asked over HTTP. */
  async function app() {
    const asked: string[] = []; let hires = 0;
    const s = createServer((q, a) => { asked.push(`${q.method} ${q.url} ${q.headers.authorization ?? 'no key'}`); a.writeHead(q.url === '/hires' ? 201 : 200, { 'content-type': 'application/json' }); a.end(JSON.stringify(q.url === '/openapi.json' ? SPEC : q.url === '/hires' ? { ref: `H-${++hires}` } : [{ bike: 'tourer' }])); });
    servers.push(s); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked, hires: () => hires };
  }
  const serve = async (dir: string, env: Json = {}) => { const l = said(); let port = 0; const code = await actionsServe({ dir, port: 0, env, once: (s) => { servers.push(s); port = (s.address() as AddressInfo).port; } }, l.out); return { code, text: l.text, call: async (name: string, args: Json = {}) => ((await (await fetch(`http://127.0.0.1:${port}/api/actions/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()) as Json) }; };

  it('from its running address to an answer for an agent, with no code; what it protects does not exist for agents', async () => {
    const a = await app(); const d = at({ 'requirements.txt': 'fastapi\n' }); const l = said();
    expect(await actionsInit({ dir: d, from: `${a.url}/openapi.json` }, l.out)).toBe(0);
    expect(proposal(d)).toMatchObject({ business: { name: 'Moor Bike Hire', about: 'Bicycles by the day.' }, apiBaseUrl: a.url, operations: { bikes: { access: 'public' }, get_history: { access: null }, hire: { access: null } } });
    const s = await serve(d);
    expect(s.code).toBe(0); expect(s.text()).toMatch(/1 action of Moor Bike Hire[\s\S]*On its own: nothing is sent anywhere/);
    expect((await s.call('bikes')).result.structuredContent).toEqual({ status: 'done', result: [{ bike: 'tourer' }] });
    expect((await s.call('get_history')).error.message).toMatch(/Unknown tool/);
    // Asked again later: the owner's decisions stay, and nothing new is offered by itself.
    const p = proposal(d); p.operations.hire.access = 'public'; p.business.name = 'Ada\'s Bikes'; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    expect(await actionsInit({ dir: d, from: `${a.url}/openapi.json` }, said().out)).toBe(0);
    expect(proposal(d)).toMatchObject({ business: { name: 'Ada\'s Bikes' }, operations: { hire: { access: 'public' }, get_history: { access: null } } });
  });
  it('a change is carried out once however often it is sent, also after a restart; the app\'s own key goes only where the owner said', async () => {
    const a = await app(); const d = at({ 'go.mod': '' }); await actionsInit({ dir: d, from: `${a.url}/openapi.json` }, said().out);
    const p = proposal(d); p.operations.hire.access = 'public'; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    const refused = await serve(d, { API_AUTHORIZATION: 'Bearer app-key' });
    expect(refused.code).toBe(1); expect(refused.text()).toMatch(/exposeProtected/);
    const args = { bike: 'tourer', request_id: 'request-0000000000001' };
    const one = (await (await serve(d)).call('hire', args)).result.structuredContent;
    const two = (await (await serve(d)).call('hire', args)).result.structuredContent;
    expect(one).toMatchObject({ status: 'done', result: { ref: 'H-1' } }); expect(two).toMatchObject({ result: { ref: 'H-1' }, already_done: true }); expect(a.hires()).toBe(1);
    expect(a.asked.every((x) => x.endsWith('no key'))).toBe(true);
  });
  it('check finds nothing to put right in the files and says what it could not check, a sensitive read offered to everybody is refused, and remove leaves nothing', async () => {
    const a = await app(); const d = at({ 'go.mod': 'module x\n' }); await actionsInit({ dir: d, from: `${a.url}/openapi.json` }, said().out);
    const c = said(); expect(await actionsCheck({ dir: d, url: 'http://127.0.0.1:9' }, c.out, {})).toBe(0);
    // Nothing answers at the address given: since 25 December 2026 that is said, and "ready" is not (it was said of files alone, with nothing seen running).
    expect(c.text()).toMatch(/Result: nothing to put right was found in the files\. Not checked: the running app[\s\S]*actions serve/); expect(c.text()).not.toMatch(/Result: ready/); expect(c.text()).not.toMatch(/HEREWIDE_PROJECT_KEY/);
    const p = proposal(d); p.operations.bikes.sensitive = ['personal data']; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    const refused = await serve(d); expect(refused.code).toBe(1); expect(refused.text()).toMatch(/bikes: looks sensitive/);
    await actionsInit({ dir: d, from: `${a.url}/openapi.json`, force: true }, said().out);
    expect((await serve(d)).code).toBe(0); expect(existsSync(join(d, '.herewide/actions.db'))).toBe(true);
    const s = servers.pop()!; await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections(); });
    expect(await actionsRemove({ dir: d }, said().out)).toBe(0); expect(readdirSync(d)).toEqual(['go.mod']);
  });
  it('reads a description saved by Windows PowerShell (UTF-16) or with a mark in front', async () => {
    for (const bytes of [Buffer.from('\uFEFF' + JSON.stringify(SPEC), 'utf16le'), Buffer.from('\uFEFF' + JSON.stringify(SPEC), 'utf8')]) {
      const d = at({ 'requirements.txt': 'fastapi\n' }); writeFileSync(join(d, 'openapi.json'), bytes);
      expect(await actionsInit({ dir: d, from: 'openapi.json' }, said().out)).toBe(0); expect(Object.keys(proposal(d).operations)).toEqual(['bikes', 'get_history', 'hire']);
    }
  });
  it('says what it cannot do instead of half doing it', async () => {
    const a = await app(); const d = at({ 'go.mod': '' }); await actionsInit({ dir: d, from: `${a.url}/openapi.json` }, said().out);
    const p = proposal(d); p.operations.bikes.access = null; p.operations.hire = { ...p.operations.hire, access: 'public', risk: 'purchase' }; p.operations.get_history.access = 'signed-in'; writeFileSync(join(d, 'herewide.actions.json'), JSON.stringify(p));
    const s = await serve(d);
    expect(s.code).toBe(1); expect(s.text()).toMatch(/hire\. A purchase needs a price/); expect(s.text()).toMatch(/get_history\. "signed-in" needs/); expect(s.text()).toMatch(/Nothing is offered yet/);
    const l = said(); expect(await actionsInit({ dir: d, from: 'http://127.0.0.1:9/openapi.json' }, l.out)).toBe(2); expect(l.text()).toMatch(/Nothing answers at/);
  });
});
