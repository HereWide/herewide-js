/**
 * `herewide actions init` and `herewide actions try` (packages/cli/src/actions-cli.ts): from a fresh project to an operation AI agents can use. The generated file
 * is imported and served for real here, an existing API answers behind it, and `try` is pointed at it as a developer would.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsInit, actionsSource, actionsTry, askRunning, operationsOf } from '../../src/actions-cli';
import * as library from '../../src/actions/index';

const SPEC = {
  openapi: '3.1.0', info: { title: 'Corner bakery', version: '1' },
  paths: {
    '/loaves/{loaf}': { get: { operationId: 'getLoaf', summary: 'Price and stock of a loaf', parameters: [{ name: 'loaf', in: 'path', required: true, schema: { type: 'string', enum: ['sourdough', 'rye'] } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', required: ['loaf', 'price_minor'], properties: { loaf: { type: 'string' }, price_minor: { type: 'integer' }, left: { type: 'integer' } } } } } } } } },
    '/orders': { post: { operationId: 'placeOrder', summary: 'Order loaves', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { loaf: { type: 'string' } } } } } }, responses: { 201: { description: 'ok' } } } },
    '/health': { get: { summary: 'no operationId', responses: { 200: { description: 'ok' } } } },
  },
};
const dirs: string[] = [];
const fresh = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-actions-')); dirs.push(d); for (const [f, t] of Object.entries(files)) writeFileSync(join(d, f), t); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const lines = () => { const l: string[] = []; return { l, out: (s: string) => l.push(s) }; };

describe('herewide actions init', () => {
  it('reads the operations of an OpenAPI description, and refuses what is not one', () => {
    const { ops, unnamed } = operationsOf(SPEC);
    expect(ops.map((o) => `${o.method} ${o.id}`)).toEqual(['GET getLoaf', 'POST placeOrder']);
    expect(unnamed).toBe(1);
    expect(() => operationsOf({ swagger: '2.0', paths: {} })).toThrow(/3\.0 and 3\.1/);
    expect(() => operationsOf({ hello: 1 })).toThrow(/not an OpenAPI/);
  });

  it('writes the actions file for a plain Node project: reads offered to everybody, changes to nobody, nothing switched off by a missing key', async () => {
    const d = fresh({ 'package.json': '{"name":"bakery","type":"module","dependencies":{"herewide":"^0.2.2"}}', 'openapi.json': JSON.stringify(SPEC) });
    const o = lines();
    expect(await actionsInit({ dir: d, from: 'openapi.json' }, o.out)).toBe(0);
    const text = readFileSync(join(d, 'herewide-actions.mjs'), 'utf8');
    expect(text).toContain("getLoaf: { access: 'public', name: 'get_loaf' }");
    expect(text).toMatch(/placeOrder: \{ name: 'place_order' \/\* , access/); // named, no access: nobody outside
    expect(text).toContain('standalone: true');
    expect(text).not.toMatch(/standalone:\s*!/);
    expect(o.l.join('\n')).toMatch(/2 operation\(s\) \(1 without an operationId left out\)/);
    expect(o.l.join('\n')).toMatch(/actions try http:\/\/localhost:3000\/api\/actions/);
    // Never overwrites without --force; --dry-run writes nothing.
    expect(await actionsInit({ dir: d, from: 'openapi.json' }, lines().out)).toBe(1);
    const d2 = fresh({ 'package.json': '{}', 'openapi.json': JSON.stringify(SPEC) });
    expect(await actionsInit({ dir: d2, from: 'openapi.json', dryRun: true }, lines().out)).toBe(0);
    expect(existsSync(join(d2, 'herewide-actions.mjs'))).toBe(false);
  });

  it('in a Next.js App Router project writes the file and its route', async () => {
    const d = fresh({ 'package.json': '{"dependencies":{"next":"16.0.0","herewide":"0.2.2"}}', 'tsconfig.json': '{}' });
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(d, 'app'));
    expect(await actionsInit({ dir: d }, lines().out)).toBe(0);
    expect(readFileSync(join(d, 'app/api/actions/[[...path]]/route.ts'), 'utf8')).toBe("import { actions, hosts } from '../../../../herewide-actions';\n\nexport const { GET, POST } = actions.http('/api/actions', { hosts });\n");
    expect(readFileSync(join(d, 'herewide-actions.ts'), 'utf8')).toContain("name: 'opening_hours'");
  });

  it('refuses a description from an address, YAML, and a folder without package.json, naming what to do', async () => {
    const d = fresh({ 'package.json': '{}', 'api.yaml': 'openapi: 3.1.0' });
    const o = lines();
    expect(await actionsInit({ dir: d, from: 'https://api.example/openapi.json' }, o.out)).toBe(2);
    expect(await actionsInit({ dir: d, from: 'api.yaml' }, o.out)).toBe(2);
    expect(o.l.join('\n')).toMatch(/convert it to JSON/);
    expect(await actionsInit({ dir: fresh({}) }, o.out)).toBe(2);
  });
});

describe('herewide actions try, against the generated file served for real', () => {
  it('lists what agents see on every way in, calls one read over MCP, never a change, and the server prints one line for it', async () => {
    const d = fresh({ 'openapi.json': JSON.stringify(SPEC) });
    // The generated file, given this repository's Actions in place of the installed package.
    (globalThis as Record<string, unknown>).__herewideActions = library;
    const src = actionsSource({ ts: false, next: false, spec: { relPath: './openapi.json', ops: operationsOf(SPEC).ops } })
      .replace(/^import \{ createActions as herewideCreate, fromOpenAPI \} from 'herewide\/actions';$/m, 'const { createActions: herewideCreate, fromOpenAPI } = globalThis.__herewideActions;')
      .replace("process.env.API_BASE_URL ?? 'http://localhost:3000'", "'http://127.0.0.1:1'");
    writeFileSync(join(d, 'herewide-actions.mjs'), src);
    const printed: string[] = [];
    const log = console.log; console.log = (...a: unknown[]) => { printed.push(a.join(' ')); };
    try {
      const mod = await import(pathToFileURL(join(d, 'herewide-actions.mjs')).href) as { actions: { http: (p: string) => { handler: (r: Request) => Promise<Response> } } };
      // The bakery's existing API, behind the actions: fromOpenAPI sends there (the handler stands in for the network).
      const api: string[] = [];
      const { handler } = mod.actions.http('/api/actions');
      const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        if (u.pathname === '/.well-known/ucp') return new Response('{}', { status: 404 });
        return handler(new Request(u, init));
      }) as typeof fetch;
      // fromOpenAPI's own fetch goes to the bakery: answer it here.
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => { const u = new URL(String(url instanceof Request ? url.url : url)); api.push(`${init?.method ?? 'GET'} ${u.pathname}`); return Response.json({ loaf: 'sourdough', price_minor: 450, left: 3 }); }) as typeof fetch;
      const o = lines();
      let code: number;
      try { code = await actionsTry('http://localhost:3000/api/actions', o.out, fetcher); } finally { globalThis.fetch = realFetch; }
      const text = o.l.join('\n');
      expect(text).toMatch(/get_loaf\s+read/);
      expect(text).not.toMatch(/place_order/); // no access: not offered
      expect(text).toMatch(/ok\s+REST \+ OpenAPI/);
      expect(text).toMatch(/ok\s+MCP\s+.*1 tools/);
      expect(text).toMatch(/ok\s+WebMCP/);
      expect(text).toMatch(/info\s+UCP checkout\s+not offered/);
      expect(text).toMatch(/Called get_loaf\(\{"loaf":"sourdough"\}\) over MCP/);
      expect(text).toContain('450');
      expect(api).toEqual(['GET /loaves/sourdough']); // one read, nothing else
      expect(code).toBe(0);
      expect(printed.filter((p) => p.startsWith("[actions]")), printed.join(" | ")).toEqual([expect.stringMatching(/^\[actions\] mcp · .+ · get_loaf · done · \d+ ms$/)]);
    } finally { console.log = log; }
  });

  it('says plainly when nothing answers, or the address is not the actions', async () => {
    const o = lines();
    expect(await actionsTry(undefined, o.out)).toBe(2);
    // An MCP address that asks for the customer's permission first answers 401 with where to ask: right, not a fault.
    const asking = lines(); const mcp = (async (u: string) => (String(u).endsWith('/mcp') ? new Response('{}', { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/actions"' } })
      : String(u).endsWith('/api/actions') ? Response.json({ actions: [{ name: 'opening_hours', title: 'Opening hours', risk: 'read', input: {} }] }) : String(u).endsWith('/openapi.json') ? Response.json({ paths: {} }) : new Response('', { status: String(u).endsWith('/webmcp.js') ? 200 : 404 }))) as unknown as typeof fetch;
    expect(await actionsTry('http://localhost:3000/api/actions', asking.out, mcp)).toBe(0);
    expect(asking.l.join('\n')).toMatch(/ok {4}MCP .*asks your customer to sign in and allow it first/); expect(asking.l.join('\n')).not.toContain('do not answer as they should');
    // A site that sends everybody without an account to its sign-in page (Supabase's own starter does): said as it is, with the line that puts it right.
    const sent = lines(); const login = (async () => { const r = new Response('<html>Login</html>', { headers: { 'content-type': 'text/html' } }); Object.defineProperties(r, { redirected: { value: true }, url: { value: 'http://localhost:3000/auth/login' } }); return r; }) as typeof fetch;
    expect(await actionsTry('http://localhost:3000/api/actions', sent.out, login)).toBe(1);
    expect(sent.l.join('\n')).toContain('sent it on to /auth/login'); expect(sent.l.join('\n')).toContain("if (!signedIn && !request.nextUrl.pathname.startsWith('/api/actions/')) return NextResponse.redirect"); expect(sent.l.join('\n')).not.toContain("NextResponse.next()");
    expect((await askRunning('http://localhost:3000/api/actions', login)).note).toContain('/auth/login');
    expect(await actionsTry('http://localhost:3000/api/actions', o.out, (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch)).toBe(1);
    expect(o.l.join('\n')).toMatch(/Nothing answers/);
    expect(await actionsTry('http://localhost:3000/', o.out, (async () => new Response('<html>', { status: 200 })) as typeof fetch)).toBe(1);
  });
});

describe('discovery: a route that reads who is signed in is never suggested for everybody', () => {
  it('recognises the usual ways a handler reads the signed-in person, and nothing else', async () => {
    const { readsSignIn } = await import('../../src/discover-actions');
    for (const t of ['const s = await auth()', 'req.headers.authorization', 'const c = cookies().get("sid")', 'if (!req.user) return', 'await getServerSession(opts)', 'jwt.verify(token, key)'])
      expect(readsSignIn(t), t).toEqual(['reads who is signed in']);
    for (const t of ['return Response.json(menu)', 'const author = "Ada"', 'res.json(prices)']) expect(readsSignIn(t), t).toEqual([]);
  });
});
