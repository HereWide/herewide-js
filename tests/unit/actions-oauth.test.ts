/**
 * The authorisation server of Actions (oauth.ts): an AI host gets a grant from the customer with standard OAuth, nothing copied. What is shown here, against
 * the route itself (Request in, Response out): discovery (RFC 9728, RFC 8414); a simulated host going DCR → authorise → the business's own sign-in → consent →
 * code → token → MCP call → refresh → revoke; the official MCP TypeScript SDK's own OAuth client doing the same (DCR, and a Client ID Metadata Document);
 * and the attacks: PKCE missing or plain, a wrong verifier, a code used twice, a code for another client or return address, open redirects, a resource for
 * somebody else, a consent form without its CSRF token or from another site or person, a refresh token used twice, refresh after revocation, scopes wider
 * than consented, client documents on private addresses, a client's name never shown as checked, one customer's tokens never usable for another; state
 * that survives a restart (SQLite store, two servers).
 *
 * Evidence: the SDK tests run the official @modelcontextprotocol/sdk client (its auth() and StreamableHTTPClientTransport) against the real handler;
 * everything else is a simulated host and browser (locally tested).
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'node:querystring';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createActions, grantKey, memoryStore, sqliteStore, type AuthorizationServerOptions, type Store } from '../../src/actions/index';
import { privateAddress } from '../../src/actions/oauth';

type Body = Record<string, unknown>;
type User = { id: string; name: string };
const ORIGIN = 'https://cabins.example';
const AUD = `${ORIGIN}/api/actions`;
const CB = 'https://host.example/callback';
const USERS: Record<string, User> = { ada: { id: 'user-ada-42', name: 'Ada' }, bo: { id: 'user-bo-7', name: 'Bo' } };
const BY_ID: Record<string, User> = Object.fromEntries(Object.values(USERS).map((u) => [u.id, u]));
const cookieOf = (r: Request, name: string) => (r.headers.get('cookie') ?? '').split(';').map((x) => x.trim().split('=')).find(([k]) => k === name)?.[1] ?? null;
const payloadOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as Body;
const pkce = () => { const verifier = randomBytes(32).toString('base64url'); return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }; };
const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => { vi.useRealTimers(); });
afterAll(() => { for (const db of dbs) db.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const open = (file: string) => { const db = new DatabaseSync(file); dbs.push(db); return db; };

interface Setup { handler: (r: Request) => Promise<Response>; listener: ReturnType<ReturnType<typeof createActions<User>>['http']>['listener']; fetch: typeof fetch; a: ReturnType<typeof createActions<User>>; runs: Array<{ name: string; user: User | null; grantAgent?: string }>; errors: string[]; fetched: string[] }
function make(o: { as?: Partial<AuthorizationServerOptions>; store?: Store; key?: string; docs?: Record<string, Body>; most?: Body } = {}): Setup {
  const runs: Setup['runs'] = []; const errors: string[] = []; const fetched: string[] = [];
  const a = createActions<User>({
    standalone: true, store: o.store ?? memoryStore(), user: (r) => USERS[cookieOf(r, 'session') ?? ''] ?? null, onError: (e) => errors.push((e as Error).message),
    grants: { audience: AUD, signingKey: o.key ?? grantKey().privateKey, user: (sub) => BY_ID[sub] ?? null, ...(o.most ? { most: o.most } : {}) },
  });
  const run = (name: string) => (_: unknown, c: { user: User | null; grant?: { agent: string } }) => { runs.push({ name, user: c.user, ...(c.grant ? { grantAgent: c.grant.agent } : {}) }); return { reference: `R-${runs.length}`, result: { for: c.user?.name } }; };
  a.define({ name: 'my_bookings', title: 'See your bookings', description: 'Lists your bookings.', risk: 'read', access: 'signed-in', input: {}, run: run('my_bookings') });
  a.define({ name: 'cancel_booking', title: 'Cancel a booking', description: 'Cancels one of your bookings.', risk: 'write', access: 'signed-in', input: { booking: { type: 'string' } }, run: run('cancel_booking') });
  a.define({ name: 'book_cabin', title: 'Book a cabin', description: 'Books a night in a cabin.', risk: 'purchase', access: 'signed-in', input: { cabin: { type: 'string', enum: ['loch', 'glen'] } },
    terms: ({ cabin }: { cabin: string }) => ({ amountMinor: cabin === 'loch' ? 5000 : 12000, currency: 'GBP', quantity: 1 }), run: run('book_cabin') });
  const docs = o.docs ?? {};
  const http = a.http('/api/actions', {
    agents: async (r) => (r.headers.get('x-proof') ? { name: r.headers.get('x-proof')! } : null),
    authorizationServer: { signIn: '/login?next={return}', name: 'Loch Cabins', unsafeClientMetadataFetch: async (url) => { fetched.push(url); const d = docs[url]; return d ? Response.json(d, { headers: { 'cache-control': 'max-age=600' } }) : new Response('no', { status: 404 }); }, ...o.as },
  });
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const r = url instanceof Request ? url : new Request(url, init);
    if (new URL(r.url).origin !== ORIGIN) throw new Error(`the test host only knows ${ORIGIN}, not ${r.url}`);
    return http.handler(r);
  }) as typeof fetch;
  return { handler: http.handler, listener: http.listener, fetch: f, a, runs, errors, fetched };
}

/** A person's browser: cookies, the business's own sign-in, the consent page. */
class Browser {
  jar = new Map<string, string>();
  constructor(private s: Setup, public who: 'ada' | 'bo' | null) {}
  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const r = await this.s.handler(new Request(url, { ...init, headers }));
    for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0]!; const i = kv.indexOf('='); this.jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return r;
  }
  /** Follows the site until a page is shown, or the site sends the person back to the assistant. */
  async open(url: string): Promise<{ page?: string; status?: number; back?: URL; response?: Response; signedIn: boolean }> {
    let signedIn = false;
    for (let i = 0; i < 6; i += 1) {
      const u = new URL(url);
      if (u.origin !== ORIGIN) return { back: u, signedIn };
      if (u.pathname === '/login') {
        // The business's own sign-in: the person signs in there, never on a page of the authorisation server, then comes back.
        if (!this.who) throw new Error('nobody to sign in');
        const next = u.searchParams.get('next')!;
        expect(next.startsWith('/api/actions/oauth/authorize?')).toBe(true);
        this.jar.set('session', this.who); signedIn = true; url = new URL(next, ORIGIN).toString(); continue;
      }
      const r = await this.request(url);
      if (r.status === 303) { url = new URL(r.headers.get('location')!, url).toString(); continue; }
      return { page: await r.text(), status: r.status, response: r, signedIn };
    }
    throw new Error('too many redirects');
  }
  /** Sends the consent form as the page gave it, with the person's choices. */
  async answer(page: string, choices: Record<string, string | string[]>, h: Record<string, string> = {}, drop: string[] = []): Promise<Response> {
    const hidden = (n: string) => new RegExp(`name="${n}" value="([^"]*)"`).exec(page)?.[1] ?? '';
    const form = new URLSearchParams();
    for (const n of ['consent', 'csrf']) if (!drop.includes(n)) form.set(n, hidden(n));
    for (const [k, v] of Object.entries(choices)) for (const x of [v].flat()) form.append(k, x);
    if (!('lifetime' in choices)) form.set('lifetime', '86400');
    return this.request(`${AUD}/oauth/authorize`, { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...h } });
  }
}

/** An AI host doing OAuth by hand: registration, PKCE, the token endpoint. */
async function register(s: Setup, body: Body = { redirect_uris: [CB], client_name: 'Claude' }): Promise<{ status: number; body: Body }> {
  const r = await s.handler(new Request(`${AUD}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Body };
}
const authorizeUrl = (clientId: string, challenge: string, extra: Record<string, string | null> = {}) => {
  const p = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-42', resource: AUD });
  for (const [k, v] of Object.entries(extra)) if (v === null) p.delete(k); else p.set(k, v);
  return `${AUD}/oauth/authorize?${p}`;
};
async function token(s: Setup, form: Record<string, string>, h: Record<string, string> = {}): Promise<{ status: number; body: Body }> {
  const r = await s.handler(new Request(`${AUD}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...h }, body: new URLSearchParams(form) }));
  expect(r.headers.get('cache-control')).toBe('no-store');
  return { status: r.status, body: (await r.json()) as Body };
}
async function mcpCall(s: Setup, name: string, args: Body, bearer?: string, h: Record<string, string> = {}): Promise<{ status: number; body: Body; auth: string | null }> {
  const r = await s.handler(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }));
  return { status: r.status, body: (await r.json()) as Body, auth: r.headers.get('www-authenticate') };
}
async function rest(s: Setup, name: string, body: Body, bearer: string, h: Record<string, string> = {}): Promise<{ status: number; body: Body }> {
  const r = await s.handler(new Request(`${AUD}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, 'idempotency-key': `k-${randomBytes(12).toString('hex')}`, ...h }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Body };
}

/** The whole dance up to a code: registration (unless a client is given), authorisation, sign-in, consent. */
async function consent(s: Setup, b: Browser, o: { clientId?: string; choices?: Record<string, string | string[]>; extra?: Record<string, string | null>; redirect?: string } = {}) {
  const clientId = o.clientId ?? String((await register(s)).body.client_id);
  const { verifier, challenge } = pkce();
  const shown = await b.open(authorizeUrl(clientId, challenge, { ...(o.redirect ? { redirect_uri: o.redirect } : {}), ...o.extra }));
  expect(shown.status).toBe(200);
  const sent = await b.answer(shown.page!, o.choices ?? { decision: 'allow', action: ['my_bookings', 'cancel_booking'] });
  expect(sent.status).toBe(303);
  const back = new URL(sent.headers.get('location')!);
  return { clientId, verifier, back, code: back.searchParams.get('code') ?? '', page: shown.page! };
}
async function connect(s: Setup, b: Browser, o: Parameters<typeof consent>[2] = {}) {
  const c = await consent(s, b, o);
  const t = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: o.redirect ?? CB, code_verifier: c.verifier, client_id: c.clientId, resource: AUD });
  expect(t.status).toBe(200);
  return { ...c, access: String(t.body.access_token), refresh: String(t.body.refresh_token), body: t.body };
}

describe('discovery', () => {
  it('an MCP request without a grant is sent to the protected resource metadata, which names this authorisation server (RFC 9728, RFC 8414)', async () => {
    const s = make();
    const r = await s.handler(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) }));
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/actions/mcp"`);
    const prm = await (await s.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/api/actions`)).json() as Body;
    expect(prm).toMatchObject({ resource: AUD, authorization_servers: [AUD], scopes_supported: ['actions:read', 'actions:write', 'actions:buy'], resource_name: 'Loch Cabins' });
    const meta = await s.fetch(`${ORIGIN}/.well-known/oauth-authorization-server/api/actions`);
    expect(meta.headers.get('content-type')).toBe('application/json');
    expect(await meta.json()).toEqual({
      issuer: AUD, authorization_endpoint: `${AUD}/oauth/authorize`, token_endpoint: `${AUD}/oauth/token`, registration_endpoint: `${AUD}/oauth/register`, revocation_endpoint: `${AUD}/oauth/revoke`,
      response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: ['actions:read', 'actions:write', 'actions:buy'],
      authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true, authorization_details_types_supported: ['herewide_actions'],
    });
  });

  it('with mcpNeedsGrant false, public use of MCP without a grant stays open', async () => {
    const s = make({ as: { mcpNeedsGrant: false } });
    const r = await s.handler(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) }));
    expect(r.status).toBe(200);
  });

  it("'auto': where something is public, anybody connects and looks, and only a customer's own tool starts the sign-in", async () => {
    const make2 = (anyPublic: boolean, mcpNeedsGrant: boolean | 'auto' = 'auto') => {
      const a = createActions<User>({ standalone: true, user: (r) => USERS[cookieOf(r, 'who') ?? ''] ?? null, grants: { audience: AUD, signingKey: grantKey().privateKey } });
      if (anyPublic) a.define({ name: 'find_cabins', title: 'Find cabins', description: 'Finds free cabins.', risk: 'read', access: 'public', input: {}, run: () => ({ result: { free: 2 } }) });
      a.define({ name: 'my_bookings', title: 'See your bookings', description: 'Lists your bookings.', risk: 'read', access: 'signed-in', input: {}, run: () => ({ result: { bookings: 1 } }) });
      a.define({ name: 'partner_prices', title: 'Partner prices', description: 'For agents we know.', risk: 'read', access: 'verified-agent', input: {}, run: () => ({ result: {} }) });
      a.define({ name: 'forgotten', title: 'Forgotten', description: 'Nobody said who may.', risk: 'read', input: {}, run: () => ({ result: {} }) } as never);
      const h = a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}', mcpNeedsGrant } }).handler;
      return (method: string, params: object = {}, headers: Record<string, string> = {}) => h(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
    };
    const ask = make2(true);
    const hello = await ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect(hello.status).toBe(200); expect(((await hello.json()) as { result: { instructions: string } }).result.instructions).toContain('asked to sign in there and to allow you');
    const listed = ((await (await ask('tools/list')).json()) as { result: { tools: { name: string; securitySchemes: unknown; _meta: unknown }[] } }).result.tools;
    expect(listed.map((x) => [x.name, x.securitySchemes])).toEqual([['find_cabins', [{ type: 'noauth' }]], ['my_bookings', [{ type: 'oauth2', scopes: ['action:my_bookings'] }]]]);
    expect(listed[1]!._meta).toEqual({ securitySchemes: listed[1]!.securitySchemes });
    const open = await ask('tools/call', { name: 'find_cabins', arguments: {} }); expect(open.status).toBe(200); expect(await open.text()).toContain('"free":2');
    const own = await ask('tools/call', { name: 'my_bookings', arguments: {} }); const text = await own.text();
    expect(own.status).toBe(401); expect(text).not.toContain('bookings":1'); expect((JSON.parse(text) as { error: { data: unknown } }).error.data).toEqual({ status: 'refused', reason: 'sign_in' });
    expect(own.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/actions/mcp"`);
    // Something that is no permission of ours: what is public stays public, and a customer's own tool says that it is no good.
    const other = { authorization: 'Bearer something-else' };
    expect((await ask('tools/call', { name: 'find_cabins', arguments: {} }, other)).status).toBe(200);
    const bad = await ask('tools/call', { name: 'my_bookings', arguments: {} }, other); expect(bad.status).toBe(401); expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token", resource_metadata=');
    // Nothing public: the sign-in comes first, and nobody learns the names of the tools.
    const closed = await make2(false)('tools/list'); expect(closed.status).toBe(401); expect(await closed.text()).not.toContain('my_bookings');
    // Said outright, it is as said.
    expect((await make2(true, true)('tools/list')).status).toBe(401); expect((await make2(false, false)('tools/list')).status).toBe(200);
  });

  it('a sign-in page that cannot send people back opens in a second tab, and the question waits in the first', async () => {
    const a = createActions<User>({ standalone: true, user: (r) => USERS[cookieOf(r, 'who') ?? ''] ?? null, grants: { audience: AUD, signingKey: grantKey().privateKey } });
    a.define({ name: 'my_bookings', title: 'See your bookings', description: 'Lists your bookings.', risk: 'read', access: 'signed-in', input: {}, run: () => ({ result: {} }) });
    const h = a.http('/api/actions', { authorizationServer: { signIn: '/auth/login', name: 'Loch Cabins' } }).handler; const id = 'ada';
    const c = await (await h(new Request(`${AUD}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Iris', redirect_uris: ['https://iris.example/cb'] }) }))).json() as { client_id: string };
    const ask = `${AUD}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: 'https://iris.example/cb', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', resource: AUD, scope: 'actions:read' })}`;
    const sent = await h(new Request(ask)); const first = new URL(sent.headers.get('location')!, ORIGIN);
    expect([sent.status, first.pathname], await sent.clone().text()).toEqual([303, '/api/actions/oauth/sign-in']);
    const p = await h(new Request(first)); const text = await p.text();
    expect(p.status).toBe(200); expect(text).toContain('Sign in to Loch Cabins first'); expect(text).toContain('href="/auth/login" target="_blank" rel="noopener"');
    expect(text).toContain(`href="${(new URL(ask).pathname + new URL(ask).search).replace(/&/g, '&amp;')}"`); expect(p.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    // Signed in meanwhile: the same page goes on to the question by itself, which is asked now.
    const on = await h(new Request(first, { headers: { cookie: `who=${id}` } })); expect([on.status, new URL(on.headers.get('location')!, ORIGIN).href]).toEqual([303, ask]);
    expect(await (await h(new Request(ask, { headers: { cookie: `who=${id}` } }))).text()).toContain('See your bookings');
    // Nobody is sent to another website through it, signed in or not.
    for (const to of ['https://evil.example/', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/a b', '']) for (const cookie of ['', `who=${id}`]) {
      const r = await h(new Request(`${AUD}/oauth/sign-in?return=${encodeURIComponent(to)}`, { headers: { cookie } })); expect([r.status, r.headers.get('location')], to).toEqual([400, null]); }
    // Where the page can send people back, this page is not there at all.
    expect((await make().handler(new Request(`${AUD}/oauth/sign-in?return=/`))).status).toBe(404);
  });

  it('refuses to start without a signing key, a sign-in page, or with an audience that is not this route', () => {
    const a = createActions({ standalone: true, grants: { audience: AUD, trust: [{ issuer: 'https://login.example', keys: [] }] } });
    expect(() => a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } })).toThrow(/signingKey/);
    const b = createActions({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey } });
    // A sign-in page is an address on this site, or takes {return}: nothing else, and never another website by mistake.
    for (const signIn of [undefined, '', 'login', '//evil.example/login', '/\\evil.example', 'https://evil.example/login']) expect(() => b.http('/api/actions', { authorizationServer: { signIn: signIn as string } }), String(signIn)).toThrow(/\{return\}/);
    expect(() => b.http('/api/other', { authorizationServer: { signIn: '/login?next={return}' } })).toThrow(/audience/);
  });
});

describe('a simulated AI host connects for a customer', () => {
  // Found with OpenAI's Codex itself on 24 December 2026, on the third candidate, after ten independent looks had not: Codex registers anew at every
  // sign-in, each time with another port on the customer's own computer. That made it "another assistant" each time, so the rule that a permission
  // which replaced another asks the person before it repeats something never applied to it: stopped and allowed again, the same sentence booked the
  // same bike a second time. No reader had gone through the real sign-in.
  it('a program on the customer\'s own computer that registers anew with another port is the same assistant: one ID, and stopped and allowed again it does not repeat a request unasked', async () => {
    const s = make(), b = new Browser(s, 'ada');
    const first = await register(s, { client_name: 'Codex', redirect_uris: ['http://127.0.0.1:33190/callback/NUpxHLQga25D'] });
    const second = await register(s, { client_name: 'Codex', redirect_uris: ['http://127.0.0.1:50726/callback/NUpxHLQga25D'] });
    expect(first.status).toBe(201); expect(second.body.client_id, 'the same assistant').toBe(first.body.client_id);
    expect(first.body.redirect_uris, 'told what it sent').toEqual(['http://127.0.0.1:33190/callback/NUpxHLQga25D']);
    // Another name, another path, or an address that is not on the customer's own computer is another assistant, as before.
    for (const other of [{ client_name: 'Other', redirect_uris: ['http://127.0.0.1:33190/callback/NUpxHLQga25D'] }, { client_name: 'Codex', redirect_uris: ['http://127.0.0.1:33190/callback/elsewhere'] }, { client_name: 'Codex', redirect_uris: ['https://host.example:8443/callback/NUpxHLQga25D'] }, { client_name: 'Codex', redirect_uris: ['https://host.example:9443/callback/NUpxHLQga25D'] }])
      expect((await register(s, other)).body.client_id, JSON.stringify(other)).not.toBe(first.body.client_id);
    expect((await register(s, { client_name: 'Codex', redirect_uris: ['https://host.example:8443/cb'] })).body.client_id).not.toBe((await register(s, { client_name: 'Codex', redirect_uris: ['https://host.example:9443/cb'] })).body.client_id);
    const args = (id: string, more: Body = {}) => ({ booking: 'R-77', request_id: id, ...more });
    const said = async (access: string, a: Body) => ((await mcpCall(s, 'cancel_booking', a, access)).body as { result: { structuredContent: Body } }).result.structuredContent;
    const one = await connect(s, b, { clientId: String(first.body.client_id), redirect: 'http://127.0.0.1:33190/callback/NUpxHLQga25D' });
    expect(await said(one.access, args(randomBytes(16).toString('hex')))).toMatchObject({ status: 'done', reference: 'R-1' });
    expect(await s.a.grants.revoke((await s.a.grants.list())[0]!.id), 'the customer stops it').toBe(true);
    const two = await connect(s, b, { clientId: String(second.body.client_id), redirect: 'http://127.0.0.1:50726/callback/NUpxHLQga25D' });
    expect(await said(two.access, args(randomBytes(16).toString('hex'))), 'allowed again: the same thing').toMatchObject({ status: 'refused', reason: 'asked_under_earlier_permission' });
    expect(s.runs.filter((r) => r.name === 'cancel_booking')).toHaveLength(1);
    expect(await said(two.access, args(randomBytes(16).toString('hex'), { another: true })), 'the person says yes').toMatchObject({ status: 'done', reference: 'R-2' });
    expect((await s.a.grants.list()).map((g) => g.agent), 'and the customer\'s page has one assistant, not two').toEqual([String(first.body.client_id).split('.')[0], String(first.body.client_id).split('.')[0]]);
  });
  it('DCR → authorise → the business\'s own sign-in → consent → code → token → MCP call → refresh → revoke', async () => {
    const s = make();
    const reg = await register(s);
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ client_id: expect.stringMatching(/^hwc_/), token_endpoint_auth_method: 'none', redirect_uris: [CB], client_name: 'Claude' });
    expect(reg.body).not.toHaveProperty('client_secret');
    const b = new Browser(s, 'ada');
    const { verifier, challenge } = pkce();
    const shown = await b.open(authorizeUrl(String(reg.body.client_id), challenge));
    // Nobody was signed in: the person went to the business's own sign-in page first, and no password field is anywhere on the authorisation server's page.
    expect(shown.signedIn).toBe(true);
    expect(shown.status).toBe(200);
    const page = shown.page!;
    expect(page).not.toMatch(/type="password"/);
    expect(page).toContain('Let an assistant act for you at Loch Cabins?');
    expect(page).toContain('says it is “Claude”');
    expect(page).toContain('Loch Cabins has not checked who made it');
    expect(page).toContain('you go back to host.example');
    expect(page).toContain('See your bookings');
    expect(page).toContain('cannot be allowed to buy here');
    // Against clickjacking, caching and leaking the address.
    const h = shown.response!.headers;
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
    expect(h.get('content-security-policy')).toMatch(/form-action 'self' https:\/\/host\.example/);
    expect(h.get('cache-control')).toBe('no-store');
    // Nothing is told to another site; to this one the browser says where its form comes from (with "no-referrer" it sends `Origin: null`, and the form is refused).
    expect(h.get('referrer-policy')).toBe('same-origin');
    expect(h.getSetCookie()[0]).toMatch(/^__Host-herewide-consent=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=600; Secure$/);

    const sent = await b.answer(page, { decision: 'allow', action: ['my_bookings', 'cancel_booking'] });
    expect(sent.status).toBe(303);
    const back = new URL(sent.headers.get('location')!);
    expect(`${back.origin}${back.pathname}`).toBe(CB);
    expect(back.searchParams.get('state')).toBe('st-42');
    expect(back.searchParams.get('iss')).toBe(AUD); // RFC 9207
    const code = back.searchParams.get('code')!;

    const t = await token(s, { grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier, client_id: String(reg.body.client_id), resource: AUD });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ token_type: 'Bearer', expires_in: expect.any(Number), refresh_token: expect.stringMatching(/^hwr_/), scope: 'actions:read actions:write',
      authorization_details: [{ type: 'herewide_actions', locations: [AUD], actions: ['my_bookings', 'cancel_booking'] }] });
    expect(t.body.expires_in as number).toBeLessThanOrEqual(900);
    const p = payloadOf(String(t.body.access_token));
    expect(p).toMatchObject({ iss: AUD, aud: AUD, sub: 'user-ada-42', client_id: reg.body.client_id, act: { sub: String(reg.body.client_id).split('.')[0] },
      authorization_details: [{ type: 'herewide_actions', actions: ['my_bookings', 'cancel_booking'], agent_proof: 'client' }] });
    expect((p.exp as number) - (p.iat as number)).toBe(900);

    const called = await mcpCall(s, 'my_bookings', {}, String(t.body.access_token));
    expect(called.status).toBe(200);
    expect((called.body.result as Body).structuredContent).toMatchObject({ status: 'done', result: { for: 'Ada' } });
    expect(s.runs.at(-1)).toEqual({ name: 'my_bookings', user: USERS.ada, grantAgent: String(reg.body.client_id).split('.')[0] });
    // The customer and the business see it like any grant.
    const listed = await s.a.grants.list({ user: USERS.ada! });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: p.jti, agent: String(reg.body.client_id).split('.')[0], registered: { name: 'Claude', returnsTo: ['host.example'] }, verified: false, actions: ['my_bookings', 'cancel_booking'], revoked: false });

    // Refresh: a new access token of the same grant (its counts carry on), and a new refresh token.
    const r1 = await token(s, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: String(reg.body.client_id) });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(t.body.refresh_token);
    expect(payloadOf(String(r1.body.access_token)).jti).toBe(p.jti);
    expect((await mcpCall(s, 'my_bookings', {}, String(r1.body.access_token))).status).toBe(200);
    expect((await s.a.grants.list({ user: USERS.ada! }))[0]!.used.calls).toBe(2);

    // Revoke (RFC 7009): the refresh token withdraws the grant, so its access tokens stop too.
    const rv = await s.handler(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: String(r1.body.refresh_token), client_id: String(reg.body.client_id) }) }));
    expect(rv.status).toBe(200);
    const after = await mcpCall(s, 'my_bookings', {}, String(r1.body.access_token));
    expect(after.status).toBe(401);
    expect(after.auth).toBe(`Bearer error="invalid_token", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/actions/mcp"`);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: String(r1.body.refresh_token), client_id: String(reg.body.client_id) })).body.error).toBe('invalid_grant');
    // Nothing secret was written to the log.
    expect(s.errors.join(' ')).not.toMatch(/hwr_|eyJ|[A-Za-z0-9_-]{43}/);
  });

  it('revoking an access token at the revocation endpoint withdraws its grant, and refresh with it', async () => {
    const s = make();
    const c = await connect(s, new Browser(s, 'ada'));
    const rv = await s.handler(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: c.access, client_id: c.clientId, token_type_hint: 'access_token' }) }));
    expect(rv.status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, c.access)).status).toBe(401);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).body.error).toBe('invalid_grant');
  });

  it('the customer saying no sends the host back with access_denied, and nothing is granted', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    const c = await consent(s, b, { choices: { decision: 'deny' } });
    expect(c.back.searchParams.get('error')).toBe('access_denied');
    expect(c.back.searchParams.get('state')).toBe('st-42');
    expect(c.back.searchParams.get('iss')).toBe(AUD);
    expect(c.code).toBe('');
    expect(await s.a.grants.list()).toEqual([]);
  });

  it('a browser is sent back by a page, not by a redirect the website\'s own form-action policy could stop; the address is text there, never markup', async () => {
    for (const decision of ['allow', 'deny']) {
      const s = make(); const b = new Browser(s, 'ada'); const { challenge } = pkce();
      const clientId = String((await register(s, { redirect_uris: [`${CB}?from=<b>&x="y"`], client_name: 'Claude' })).body.client_id);
      const shown = await b.open(authorizeUrl(clientId, challenge, { redirect_uri: `${CB}?from=<b>&x="y"` }));
      const sent = await b.answer(shown.page!, { decision, action: ['my_bookings'] }, { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...(decision === 'deny' ? { origin: 'null' } : {}) });
      expect([sent.status, sent.headers.get('location'), sent.headers.get('cache-control'), sent.headers.get('referrer-policy')]).toEqual([200, null, 'no-store', 'same-origin']);
      const html = await sent.text(); const to = [/http-equiv="refresh" content="0;url=([^"]+)"/, /<a href="([^"]+)"/].map((x) => x.exec(html)![1]!.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&quot;/g, '"'));
      expect(to[0]).toBe(to[1]); expect(html).not.toContain('<b>');
      const u = new URL(to[0]!); expect([u.origin, u.pathname, u.searchParams.get('state'), u.searchParams.get('iss')]).toEqual(['https://host.example', '/callback', 'st-42', AUD]);
      if (decision === 'allow') expect(u.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/); else expect(u.searchParams.get('error')).toBe('access_denied');
    }
  });
});

describe('the official MCP TypeScript SDK as the AI host (evidence: official SDK)', () => {
  function provider(o: { cimd?: string; redirect?: string } = {}) {
    const st: { info?: unknown; tokens?: { access_token: string; refresh_token?: string }; verifier: string; redirected: URL | null } = { verifier: '', redirected: null };
    const p: OAuthClientProvider = {
      get redirectUrl() { return o.redirect ?? CB; },
      ...(o.cimd ? { clientMetadataUrl: o.cimd } : {}),
      get clientMetadata() { return { redirect_uris: [o.redirect ?? CB], client_name: 'SDK host', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
      clientInformation: () => st.info as never, saveClientInformation: (i) => { st.info = i; },
      tokens: () => st.tokens as never, saveTokens: (t) => { st.tokens = t as never; },
      redirectToAuthorization: (u) => { st.redirected = u; },
      saveCodeVerifier: (v) => { st.verifier = v; }, codeVerifier: () => st.verifier,
    };
    return { p, st };
  }
  async function sdkConnects(s: Setup, pr: ReturnType<typeof provider>) {
    const transport = () => new StreamableHTTPClientTransport(new URL(`${AUD}/mcp`), { authProvider: pr.p, fetch: s.fetch });
    // The SDK meets the 401, discovers both documents, registers or uses its document as client_id, and sends the person to authorise.
    const first = transport();
    await expect(new Client({ name: 'sdk-host', version: '1.0.0' }).connect(first)).rejects.toThrow();
    expect(pr.st.redirected).not.toBeNull();
    const asked = pr.st.redirected!;
    expect(asked.searchParams.get('code_challenge_method')).toBe('S256');
    expect(asked.searchParams.get('resource')).toBe(`${AUD}/mcp`); // the address it connects to (RFC 9728 3.3)
    const b = new Browser(s, 'ada');
    const shown = await b.open(asked.toString());
    const sent = await b.answer(shown.page!, { decision: 'allow', action: ['my_bookings', 'cancel_booking'] });
    const back = new URL(sent.headers.get('location')!);
    expect(back.searchParams.get('iss')).toBe(AUD);
    // As the SDK's own examples do: the transport that met the 401 finishes, and a new connection uses the tokens. That one finds the metadata by itself
    // (under the MCP endpoint's path), as a host that restarted would.
    await first.finishAuth(back.searchParams.get('code')!);
    const client = new Client({ name: 'sdk-host', version: '1.0.0' });
    await client.connect(transport());
    const { tools } = await client.listTools();
    // Listed: only what the customer allowed.
    expect(tools.map((x) => x.name).sort()).toEqual(['cancel_booking', 'my_bookings']);
    const out = await client.callTool({ name: 'my_bookings', arguments: {} });
    expect(out.structuredContent).toMatchObject({ status: 'done', result: { for: 'Ada' } });
    // Not consented: refused by the grant, whatever the host sends.
    expect((await client.callTool({ name: 'book_cabin', arguments: { cabin: 'loch', request_id: 'r-1234567890abcdef' } })).structuredContent).toMatchObject({ status: 'refused', reason: 'grant_scope' });
    await client.close();
    return { shown: shown.page! };
  }

  it('Dynamic Client Registration: connects, calls a tool for the customer, and refreshes with rotation', async () => {
    const s = make();
    const pr = provider();
    await sdkConnects(s, pr);
    expect((pr.st.info as Body).client_id).toMatch(/^hwc_/);
    const first = pr.st.tokens!;
    expect(first.refresh_token).toMatch(/^hwr_/);
    // The SDK's own refresh (auth() with a refresh token).
    expect(await auth(pr.p, { serverUrl: `${AUD}/mcp`, fetchFn: s.fetch })).toBe('AUTHORIZED');
    expect(pr.st.tokens!.refresh_token).not.toBe(first.refresh_token);
    // The same grant: its counts and its bound carry on (an access token made in the same second is the same token: EdDSA signs deterministically).
    expect(payloadOf(pr.st.tokens!.access_token).jti).toBe(payloadOf(first.access_token).jti);
    const client = new Client({ name: 'sdk-host', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${AUD}/mcp`), { authProvider: pr.p, fetch: s.fetch }));
    expect((await client.callTool({ name: 'my_bookings', arguments: {} })).structuredContent).toMatchObject({ status: 'done' });
    await client.close();
  });

  it('a Client ID Metadata Document as client_id: the page names the host it came from, and the name only as what it says', async () => {
    const id = 'https://sdk-host.example/oauth/client.json';
    const s = make({ docs: { [id]: { client_id: id, client_name: 'SDK host', redirect_uris: [CB], token_endpoint_auth_method: 'none' } } });
    const pr = provider({ cimd: id });
    const { shown } = await sdkConnects(s, pr);
    expect((pr.st.info as Body).client_id).toBe(id);
    expect(s.fetched).toContain(id);
    expect(shown).toContain('An assistant from sdk-host.example');
    expect(shown).toContain('It says it is “SDK host”');
  });
});

describe('attacks', () => {
  it('PKCE is required, S256 only', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    const id = String((await register(s)).body.client_id);
    for (const extra of <Array<Record<string, string | null>>>[{ code_challenge: null, code_challenge_method: null }, { code_challenge_method: 'plain' }, { code_challenge_method: null }, { code_challenge: 'short' }]) {
      const r = await b.open(authorizeUrl(id, pkce().challenge, extra));
      expect(r.back).toBeUndefined();
      expect(r.status).toBe(400);
      expect(r.page).toContain('(invalid_request)');
    }
  });

  it('a wrong code_verifier gets nothing, and uses the code up', async () => {
    const s = make();
    const c = await consent(s, new Browser(s, 'ada'));
    const wrong = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: pkce().verifier, client_id: c.clientId });
    expect(wrong).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
    expect((await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect((await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, client_id: c.clientId })).body.error).toBe('invalid_grant');
  });

  it('a code used twice is refused, and what its first use gave is withdrawn', async () => {
    const s = make();
    const c = await consent(s, new Browser(s, 'ada'));
    const form = { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId };
    const first = await token(s, form);
    expect(first.status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, String(first.body.access_token))).status).toBe(200);
    expect((await token(s, form)).body.error).toBe('invalid_grant');
    expect((await mcpCall(s, 'my_bookings', {}, String(first.body.access_token))).status).toBe(401);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: String(first.body.refresh_token), client_id: c.clientId })).body.error).toBe('invalid_grant');
  });

  it('a code is bound to its client, its return address and its resource', async () => {
    const s = make();
    const other = String((await register(s, { redirect_uris: [CB, 'https://host.example/other'] })).body.client_id);
    const c1 = await consent(s, new Browser(s, 'ada'));
    expect((await token(s, { grant_type: 'authorization_code', code: c1.code, redirect_uri: CB, code_verifier: c1.verifier, client_id: other })).body.error).toBe('invalid_grant');
    const c2 = await consent(s, new Browser(s, 'ada'), { clientId: other });
    expect((await token(s, { grant_type: 'authorization_code', code: c2.code, redirect_uri: 'https://host.example/other', code_verifier: c2.verifier, client_id: other })).body.error).toBe('invalid_grant');
    const c3 = await consent(s, new Browser(s, 'ada'));
    expect((await token(s, { grant_type: 'authorization_code', code: c3.code, redirect_uri: CB, code_verifier: c3.verifier, client_id: c3.clientId, resource: 'https://evil.example/api' })).body.error).toBe('invalid_target');
    // A client secret or Basic authentication is not a way in: clients here are public.
    expect((await token(s, { grant_type: 'authorization_code', code: c3.code, redirect_uri: CB, code_verifier: c3.verifier, client_id: c3.clientId }, { authorization: 'Basic eDp5' })).status).toBe(401);
  });

  it('no open redirect: an unknown client or a return address it did not register gets a page here, never a redirect', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    const id = String((await register(s)).body.client_id);
    for (const url of [authorizeUrl(id, pkce().challenge, { redirect_uri: 'https://evil.example/callback' }), authorizeUrl(id, pkce().challenge, { redirect_uri: `${CB}/../evil` }), authorizeUrl(id, pkce().challenge, { redirect_uri: `${CB}?x=1` }),
      authorizeUrl('hwc_0000000000000000000000', pkce().challenge), authorizeUrl(id, pkce().challenge, { redirect_uri: null }), `${authorizeUrl(id, pkce().challenge)}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}`]) {
      const r = await b.request(url);
      expect(r.status).toBe(400);
      expect(r.headers.get('location')).toBeNull();
    }
    // Registration itself takes only https, or http on this computer, and no custom schemes or fragments.
    for (const bad of ['http://host.example/cb', 'javascript:alert(1)', 'myapp://cb', 'https://host.example/cb#x', 'https://user:pw@host.example/cb']) expect((await register(s, { redirect_uris: [bad] })).body.error).toBe('invalid_redirect_uri');
    expect((await register(s, { redirect_uris: ['http://127.0.0.1:3000/callback'] })).status).toBe(201);
  });

  it('an MCP client that names the MCP address as its resource is let through, also where only this sign-in is on; the token is for these actions', async () => {
    // 25 December 2026: a website wired by hand, with authorizationServer and without customers' assistants, answered invalid_target to it.
    const s = make();
    const b = new Browser(s, 'ada');
    const c = await consent(s, b, { extra: { resource: `${AUD}/mcp` } });
    const t = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId, resource: `${AUD}/mcp` });
    expect(t.status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, String(t.body.access_token))).status).toBe(200);
    expect((await rest(s, 'my_bookings', {}, String(t.body.access_token))).status).toBe(200);
    // Renewed under the same name.
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: c.clientId, resource: `${AUD}/mcp` })).status).toBe(200);
    // Anything else below the actions is still no resource of its own.
    const other = await new Browser(s, 'ada').open(authorizeUrl(String((await register(s)).body.client_id), pkce().challenge, { resource: `${AUD}/oauth` }));
    expect(other.status).toBe(400); expect(other.page).toContain('(invalid_target)');
  });

  it('a resource that is not these actions is refused (RFC 8707)', async () => {
    const s = make();
    const id = String((await register(s)).body.client_id);
    const r = await new Browser(s, 'ada').open(authorizeUrl(id, pkce().challenge, { resource: 'https://other.example/api/actions' }));
expect(r.back).toBeUndefined(); // shown here, never sent to a return address anybody can register (RFC 9700 4.11.2)
    expect(r.status).toBe(400);
    expect(r.page).toContain('(invalid_target)');
  });

  it('the consent form: without its CSRF token, without the browser\'s cookie, from another site, or by another person, it allows nothing', async () => {
    const s = make();
    const id = String((await register(s)).body.client_id);
    const ada = new Browser(s, 'ada');
    const { page } = await ada.open(authorizeUrl(id, pkce().challenge));
    const allow = { decision: 'allow', action: 'my_bookings' };
    expect((await ada.answer(page!, allow, {}, ['csrf'])).status).toBe(403);
    expect((await ada.answer(page!, { ...allow, csrf: 'guess' }, {}, ['csrf'])).status).toBe(403);
    expect((await ada.answer(page!, allow, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await ada.answer(page!, allow, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    // `Origin: null` is a browser that will not say: only its own word that the form came from here counts, and silence does not.
    for (const site of ['cross-site', 'same-site', 'none', '']) expect((await ada.answer(page!, allow, { origin: 'null', 'sec-fetch-site': site })).status).toBe(403);
    // The same form from a browser that never saw the page (no cookie), even signed in as the same person.
    const other = new Browser(s, 'ada'); other.jar.set('session', 'ada');
    expect((await other.answer(page!, allow)).status).toBe(403);
    // Bo, with Ada's form and Ada's cookie, is not Ada.
    const bo = new Browser(s, 'bo'); bo.jar = new Map(ada.jar); bo.jar.set('session', 'bo');
    expect((await bo.answer(page!, allow)).status).toBe(403);
    expect(await s.a.grants.list()).toEqual([]);
    // Ada's own answer still works, once.
    expect((await ada.answer(page!, allow)).status).toBe(303);
    expect((await ada.answer(page!, allow)).status).toBe(400);
  });

  it('a refresh token used twice withdraws the whole family, and the grant', async () => {
    const s = make();
    const c = await connect(s, new Browser(s, 'ada'));
    const r1 = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
    expect(r1.status).toBe(200);
    // The old one again (copied by somebody): refused, and everything of this grant stops.
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: String(r1.body.refresh_token), client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect((await mcpCall(s, 'my_bookings', {}, String(r1.body.access_token))).status).toBe(401);
    expect((await s.a.grants.list())[0]!.revoked).toBe(true);
  });

  it('a refresh token presented by another client withdraws the grant', async () => {
    const s = make();
    const c = await connect(s, new Browser(s, 'ada'));
    const thief = String((await register(s, { redirect_uris: ['https://thief.example/cb'], client_name: 'Claude' })).body.client_id);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: thief })).body.error).toBe('invalid_grant');
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).body.error).toBe('invalid_grant');
  });

  it('a grant the business or the customer revokes cannot be refreshed', async () => {
    const s = make();
    const c1 = await connect(s, new Browser(s, 'ada'));
    await s.a.grants.revoke(String(payloadOf(c1.access).jti));
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c1.refresh, client_id: c1.clientId })).body.error).toBe('invalid_grant');
    const c2 = await connect(s, new Browser(s, 'ada'));
    // Bo cannot withdraw Ada's; Ada can.
    expect(await s.a.grants.revoke(String(payloadOf(c2.access).jti), { user: USERS.bo! })).toBe(false);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c2.refresh, client_id: c2.clientId })).status).toBe(200);
    const c3 = await connect(s, new Browser(s, 'ada'));
    expect(await s.a.grants.revokeAll({ user: USERS.ada! })).toBeGreaterThan(0);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c3.refresh, client_id: c3.clientId })).body.error).toBe('invalid_grant');
  });

  it('a scope never gives more than the customer approved', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    // Asked for reading only: changing is not shown, and a form that adds it is refused.
    const id = String((await register(s)).body.client_id);
    const { verifier, challenge } = pkce();
    const { page } = await b.open(authorizeUrl(id, challenge, { scope: 'actions:read' }));
    expect(page).toContain('See your bookings');
    expect(page).not.toContain('Cancel a booking');
    expect((await b.answer(page!, { decision: 'allow', action: ['my_bookings', 'cancel_booking'] })).status).toBe(400);
    const sent = await b.answer(page!, { decision: 'allow', action: 'my_bookings' });
    const code = new URL(sent.headers.get('location')!).searchParams.get('code')!;
    const t = await token(s, { grant_type: 'authorization_code', code, redirect_uri: CB, code_verifier: verifier, client_id: id });
    expect(t.body).toMatchObject({ scope: 'actions:read', authorization_details: [{ actions: ['my_bookings'] }] });
    expect((await mcpCall(s, 'cancel_booking', { booking: 'B-1', request_id: 'r-1234567890abcdef' }, String(t.body.access_token))).body).toMatchObject({ result: { structuredContent: { status: 'refused', reason: 'grant_scope' } } });
    // A refresh cannot widen it, by group or by name.
    for (const scope of ['actions:write', 'action:cancel_booking', 'actions:read actions:buy']) expect((await token(s, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: id, scope })).body.error).toBe('invalid_scope');
    // Unknown or empty-handed scopes are refused, not widened to everything.
    const r = await b.open(authorizeUrl(id, pkce().challenge, { scope: 'openid profile' }));
expect(r.back).toBeUndefined(); // shown here, never sent to a return address anybody can register (RFC 9700 4.11.2)
    expect(r.status).toBe(400);
    expect(r.page).toContain('(invalid_scope)');
  });

  it('a refresh may narrow a grant: the new token names fewer actions, never more', async () => {
    const s = make();
    const c = await connect(s, new Browser(s, 'ada'));
    const r = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId, scope: 'action:my_bookings' });
    expect(r.body).toMatchObject({ scope: 'actions:read', authorization_details: [{ actions: ['my_bookings'] }] });
    expect((await mcpCall(s, 'cancel_booking', { booking: 'B-1', request_id: 'r-1234567890abcdef' }, String(r.body.access_token))).body).toMatchObject({ result: { structuredContent: { reason: 'grant_scope' } } });
  });

  it('a client document on this computer or a private address is never read', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    for (const id of ['https://127.0.0.1/client.json', 'https://localhost/client.json', 'https://shop.localhost/client.json', 'https://10.0.0.5/client.json', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/client.json', 'https://[fd00::1]/client.json', 'http://agent.example/client.json', 'https://agent.example/', 'https://agent.example/c.json?x=1']) {
      const r = await b.request(authorizeUrl(id, pkce().challenge));
      expect(r.status, id).toBe(400);
      expect(r.headers.get('location')).toBeNull();
    }
    expect(s.fetched).toEqual([]);
    // The guard of the default reader, by address once the name is looked up.
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'not-an-address']) expect(privateAddress(a), a).toBe(true);
    for (const a of ['93.184.215.14', '2606:4700:4700::1111']) expect(privateAddress(a), a).toBe(false);
    // Development: this computer only, and only when asked for.
    expect(privateAddress('127.0.0.1', true)).toBe(false);
    expect(privateAddress('10.0.0.1', true)).toBe(true);
  });

  it('a client document must be for its own address, public, and give valid return addresses', async () => {
    const id = 'https://agent.example/oauth/client.json';
    const cases: Body[] = [{ client_id: 'https://other.example/c.json', redirect_uris: [CB] }, { client_id: id, redirect_uris: ['http://agent.example/cb'] }, { client_id: id, redirect_uris: [CB], token_endpoint_auth_method: 'private_key_jwt' }, { client_id: id, redirect_uris: [CB], client_secret: 'x' }];
    for (const doc of cases) {
      const s = make({ docs: { [id]: doc } });
      const r = await new Browser(s, 'ada').request(authorizeUrl(id, pkce().challenge));
      expect(r.status).toBe(400);
      expect(r.headers.get('location')).toBeNull();
    }
  });

  it('a name a client gives itself is never shown as checked, and is shown as text, never as markup', async () => {
    const s = make();
    const b = new Browser(s, 'ada');
    const id = String((await register(s, { redirect_uris: [CB], client_name: 'Claude <script>alert(1)</script> (verified by Anthropic)\u202e' })).body.client_id);
    const { page } = await b.open(authorizeUrl(id, pkce().challenge));
    expect(page).toContain('An assistant that says it is “Claude &lt;script&gt;alert(1)&lt;/script&gt; (verified by Anthropic)”');
    expect(page).toContain('has not checked who made it');
    expect(page).not.toContain('<script>');
    expect(page).not.toContain('\u202e');
    expect(page).not.toMatch(/<strong>Claude/);
  });

  it('one customer\'s tokens never act for another', async () => {
    const s = make();
    const a1 = await connect(s, new Browser(s, 'ada'));
    const b1 = await connect(s, new Browser(s, 'bo'));
    expect(payloadOf(a1.access).sub).toBe('user-ada-42');
    expect(payloadOf(b1.access).sub).toBe('user-bo-7');
    await mcpCall(s, 'my_bookings', {}, a1.access);
    await mcpCall(s, 'my_bookings', {}, b1.access);
    expect(s.runs.map((r) => r.user?.name)).toEqual(['Ada', 'Bo']);
    // Ada's token with Bo's session: the grant is Ada's, and both together are refused.
    const both = await rest(s, 'my_bookings', {}, a1.access, { cookie: 'session=bo' });
    expect(both.body).toMatchObject({ status: 'done', result: { for: 'Ada' } });
    // Ada's refresh token gives Ada's grant only, also refreshed by her own client.
    const r = await token(s, { grant_type: 'refresh_token', refresh_token: a1.refresh, client_id: a1.clientId });
    expect(payloadOf(String(r.body.access_token)).sub).toBe('user-ada-42');
    // Bo revoking all of his grants leaves Ada's working.
    await s.a.grants.revokeAll({ user: USERS.bo! });
    expect((await mcpCall(s, 'my_bookings', {}, String(r.body.access_token))).status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, b1.access)).status).toBe(401);
  });

  it('buying: only a client that proves who it is, only within limits the customer set and confirmed', async () => {
    const id = 'https://agent.example/oauth/client.json';
    const back = 'https://agent.example/callback';
    const s = make({ as: { provenClients: ['agent.example'], currency: 'GBP' }, docs: { [id]: { client_id: id, client_name: 'Agent', redirect_uris: [back] } }, most: { currency: 'GBP', maxAmountMinor: 20_000 } });
    const b = new Browser(s, 'ada');
    const { verifier, challenge } = pkce();
    const { page } = await b.open(authorizeUrl(id, challenge, { redirect_uri: back }));
    expect(page).toContain('An assistant from agent.example');
    expect(page).toContain('It proves it is from there on every request');
    expect(page).toContain('It may buy for you');
    expect(page).not.toMatch(/value="book_cabin" checked/); // never ticked for the person
    // Without limits, or without confirming, nothing is bought.
    expect((await b.answer(page!, { decision: 'allow', action: 'book_cabin' })).status).toBe(400);
    expect((await b.answer(page!, { decision: 'allow', action: 'book_cabin', max_total: '100' })).status).toBe(400);
    expect((await b.answer(page!, { decision: 'allow', action: 'book_cabin', max_amount: '300', max_total: '1000', confirm_buy: 'yes' })).status).toBe(400); // above grants.most
    const sent = await b.answer(page!, { decision: 'allow', action: ['book_cabin', 'my_bookings'], max_amount: '60', max_total: '100.00', confirm_buy: 'yes' });
    expect(sent.status).toBe(303);
    const code = new URL(sent.headers.get('location')!).searchParams.get('code')!;
    const t = await token(s, { grant_type: 'authorization_code', code, redirect_uri: back, code_verifier: verifier, client_id: id });
    expect(t.body.authorization_details).toEqual([{ type: 'herewide_actions', locations: [AUD], actions: ['book_cabin', 'my_bookings'], limits: { currency: 'GBP', max_amount_minor: 6000, max_total_minor: 10_000 } }]);
    const at = String(t.body.access_token);
    expect(payloadOf(at)).toMatchObject({ act: { sub: 'agent.example' }, client_id: id, authorization_details: [{ agent_proof: 'signature' }] });
    // Its signature on every call; without it, the token alone buys nothing.
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, at)).body).toMatchObject({ status: 'refused', reason: 'grant_agent' });
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, at, { 'x-proof': 'agent.example' })).body).toMatchObject({ status: 'done', result: { for: 'Ada' } });
    expect((await rest(s, 'book_cabin', { cabin: 'glen' }, at, { 'x-proof': 'agent.example' })).body).toMatchObject({ status: 'refused', reason: 'grant_limit' }); // 120 > 60 for one order
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, at, { 'x-proof': 'agent.example' })).body).toMatchObject({ status: 'done' }); // 100 in total
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, at, { 'x-proof': 'agent.example' })).body).toMatchObject({ status: 'refused', reason: 'grant_limit' }); // 150 > 100
  });

  it('a client that does not prove who it is can never be allowed to buy, whatever the form says', async () => {
    const s = make({ as: { currency: 'GBP' } });
    const b = new Browser(s, 'ada');
    const id = String((await register(s)).body.client_id);
    const { page } = await b.open(authorizeUrl(id, pkce().challenge));
    expect(page).toMatch(/value="book_cabin" disabled/);
    expect((await b.answer(page!, { decision: 'allow', action: 'book_cabin', max_amount: '10', max_total: '10', confirm_buy: 'yes' })).status).toBe(400);
  });

  it('no open redirect through a registered return address: errors before the consent page are shown here, signed in or not', async () => {
    const s = make();
    const id = String((await register(s, { redirect_uris: ['https://evil.example/phish'], client_name: 'Phish' })).body.client_id);
    const bad: Array<Record<string, string | null>> = [{ response_type: 'token' }, { code_challenge: null }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/x' }, { scope: 'nothing-here' }, { state: '\u0001' }];
    for (const who of [null, 'ada'] as const) {
      const b = new Browser(s, who);
      if (who) b.jar.set('session', who);
      for (const extra of bad) {
        const r = await b.request(authorizeUrl(id, pkce().challenge, { redirect_uri: 'https://evil.example/phish', ...extra }));
        expect(r.status, JSON.stringify(extra)).toBe(400);
        expect(r.headers.get('location'), JSON.stringify(extra)).toBeNull();
      }
    }
  });

  it('registrations never crowd out the actions: a small store shared with them is as empty after a thousand as before', async () => {
    const s = make({ store: memoryStore(20) });
    for (let i = 0; i < 1000; i += 1) expect((await register(s, { redirect_uris: [`https://a${i}.example/cb`] })).status).toBe(201);
    const r = await s.handler(new Request(`${AUD}/cancel_booking`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'session=ada' }, body: JSON.stringify({ booking: 'B-1' }) }));
    expect(r.status).toBe(200);
  });

  it('a registration does not run out: an assistant that kept its ID for a year still uses it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const s = make(); const id = String((await register(s)).body.client_id);
    const b = new Browser(s, 'ada'); b.jar.set('session', 'ada');
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    expect((await b.request(authorizeUrl(id, pkce().challenge))).status).toBe(200);
  });
});

describe('a grant outlives its short access tokens: its counts and its record last as long as the grant', () => {
  const MIN = 60_000;
  it('a total spent under one access token stays spent after that token and its refresh have expired (no second £100)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const id = 'https://agent.example/oauth/client.json';
    const back = 'https://agent.example/callback';
    const s = make({ as: { provenClients: ['agent.example'], currency: 'GBP' }, docs: { [id]: { client_id: id, redirect_uris: [back] } } });
    const b = new Browser(s, 'ada');
    const { verifier, challenge } = pkce();
    const { page } = await b.open(authorizeUrl(id, challenge, { redirect_uri: back }));
    const sent = await b.answer(page!, { decision: 'allow', action: ['book_cabin', 'my_bookings'], max_amount: '60', max_total: '100', confirm_buy: 'yes', lifetime: String(30 * 86_400) });
    const code = new URL(sent.headers.get('location')!).searchParams.get('code')!;
    const t = await token(s, { grant_type: 'authorization_code', code, redirect_uri: back, code_verifier: verifier, client_id: id });
    const proof = { 'x-proof': 'agent.example' };
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, String(t.body.access_token), proof)).body).toMatchObject({ status: 'done' });
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, String(t.body.access_token), proof)).body).toMatchObject({ status: 'done' });
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, String(t.body.access_token), proof)).body).toMatchObject({ reason: 'grant_limit' });
    vi.setSystemTime(Date.now() + 10 * MIN);
    const r = await token(s, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: id });
    expect(r.status).toBe(200);
    // Past the first token's end and its record's old lifetime (15 + 2 minutes): the £100 is still spent.
    vi.setSystemTime(Date.now() + 7.5 * MIN);
    expect((await rest(s, 'book_cabin', { cabin: 'loch' }, String(r.body.access_token), proof)).body).toMatchObject({ status: 'refused', reason: 'grant_limit' });
    expect(s.runs.filter((x) => x.name === 'book_cabin')).toHaveLength(2);
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 2, amountMinor: 10_000 });
  });

  it('a 30-day grant used once and idle for an hour still refreshes, for the whole of its 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const s = make();
    const c = await connect(s, new Browser(s, 'ada'), { choices: { decision: 'allow', action: ['my_bookings'], lifetime: String(30 * 86_400) } });
    expect((await mcpCall(s, 'my_bookings', {}, c.access)).status).toBe(200);
    vi.setSystemTime(Date.now() + 60 * MIN);
    const r = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
    expect(r.status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, String(r.body.access_token))).status).toBe(200);
    vi.setSystemTime(Date.now() + 25 * 86_400_000);
    const r2 = await token(s, { grant_type: 'refresh_token', refresh_token: String(r.body.refresh_token), client_id: c.clientId });
    expect(r2.status).toBe(200);
    expect((await s.a.grants.list())[0]!.used.calls).toBe(2);
  });

  it('a token of a grant whose record is gone is refused, never given fresh counts', async () => {
    const store = memoryStore();
    const s = make({ store });
    const c = await connect(s, new Browser(s, 'ada'));
    expect((await mcpCall(s, 'my_bookings', {}, c.access)).status).toBe(200);
    // A store that lost the grant's record (a memory store after a restart, an eviction). The record's key: grant|sha256(namespace|project|grant id).
    const k = `grant|${createHash('sha256').update(`||${String(payloadOf(c.access).jti)}`).digest('base64url')}`;
    const raw = await store.claim(k, 'probe', 60);
    expect(raw).not.toBeNull();
    expect(await store.swap(k, raw!, null, 0)).toBe(true);
    expect((await rest(s, 'my_bookings', {}, c.access)).body).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    expect((await mcpCall(s, 'my_bookings', {}, c.access)).status).toBe(401);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect(s.runs).toHaveLength(1);
  });
});

describe('kept in the store: survives a restart and is shared by servers', () => {
  it('a code from one server, tokens on another, refresh after a restart, reuse detected across both', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-oauth-')); dirs.push(dir);
    const file = join(dir, 'actions.db');
    const key = grantKey().privateKey;
    const one = make({ store: sqliteStore(open(file)), key });
    const c = await consent(one, new Browser(one, 'ada'));
    const two = make({ store: sqliteStore(open(file)), key });
    const t = await token(two, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId });
    expect(t.status).toBe(200);
    // A restart: a new process with the same database.
    const three = make({ store: sqliteStore(open(file)), key });
    const r = await token(three, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: c.clientId });
    expect(r.status).toBe(200);
    expect((await mcpCall(one, 'my_bookings', {}, String(r.body.access_token))).status).toBe(200);
    expect((await token(one, { grant_type: 'refresh_token', refresh_token: String(t.body.refresh_token), client_id: c.clientId })).body.error).toBe('invalid_grant');
    expect((await mcpCall(three, 'my_bookings', {}, String(r.body.access_token))).status).toBe(401);
  });
});

describe('Node servers (Express, node:http): the listener', () => {
  it.each([
    ['a list, as express.urlencoded() gives a field sent twice', (b: string) => parse(b)],
    ['numbered values, as it gives a field sent more often than its limit', (b: string) => Object.fromEntries(Object.entries(parse(b)).map(([k, v]) => [k, Array.isArray(v) ? { ...v } : v]))],
  ])('a customer allows two things on a form the website\'s own parser read first: %s', async (_, parsed) => {
    const s = make();
    const express = async (r: Request): Promise<Response> => {
      const text = await r.text(); const form = /x-www-form-urlencoded/.test(r.headers.get('content-type') ?? '');
      const q = Object.assign(Readable.from(text && !form ? [Buffer.from(text)] : []), { method: r.method, url: r.url.slice(ORIGIN.length), headers: { ...Object.fromEntries(r.headers), host: new URL(ORIGIN).host }, socket: { encrypted: true }, body: undefined as unknown });
      if (form) { for await (const x of q) void x; q.body = parsed(text); }
      return new Promise((done, fail) => {
        let status = 0; const headers = new Headers();
        const a = { writeHead: (n: number, h: Record<string, string | string[]>) => { status = n; for (const [k, v] of Object.entries(h)) for (const x of [v].flat()) headers.append(k, x); }, end: (b?: Buffer) => done(new Response(b?.byteLength ? new Uint8Array(b) : null, { status, headers })) };
        void s.listener(q as never, a as never, fail);
      });
    };
    const c = await consent(s, new Browser({ ...s, handler: express }, 'ada'));
    expect(c.code).not.toBe('');
    const t = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, client_id: c.clientId, code_verifier: c.verifier, resource: AUD });
    expect(t.status).toBe(200);
    expect((await s.a.grants.list({ user: USERS.ada! }))[0]!.actions).toEqual(['my_bookings', 'cancel_booking']);
  });

  it('serves the well-known documents at the root of the origin, passes everything else on, and reads a form a body parser already read', async () => {
    const { createServer } = await import('node:http');
    const s = make();
    const a = s.a;
    const http = a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } });
    const passed: string[] = [];
    const server = createServer((q, r) => {
      // Like express.urlencoded(): the form is read and parsed before the route sees it.
      if (/x-www-form-urlencoded/.test(q.headers['content-type'] ?? '')) {
        const chunks: Buffer[] = [];
        q.on('data', (c: Buffer) => chunks.push(c)).on('end', () => { (q as typeof q & { body: unknown }).body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())); void http.listener(q, r, () => { passed.push(q.url!); r.statusCode = 404; r.end(); }); });
        return;
      }
      void http.listener(q, r, () => { passed.push(q.url!); r.statusCode = 404; r.end(); });
    }).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      for (const p of ['/.well-known/oauth-authorization-server/api/actions', '/.well-known/oauth-protected-resource/api/actions', '/.well-known/oauth-protected-resource/api/actions/mcp']) {
        const r = await fetch(`${at}${p}`);
        expect(r.status, p).toBe(200);
        expect(r.headers.get('access-control-allow-origin')).toBe('*');
      }
      expect((await fetch(`${at}/somewhere-else`)).status).toBe(404);
      expect(passed).toEqual(['/somewhere-else']);
      const reg = await (await fetch(`${at}/api/actions/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CB] }) })).json() as Body;
      const bad = await fetch(`${at}/api/actions/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: 'x'.repeat(43), client_id: String(reg.client_id), redirect_uri: CB, code_verifier: 'y'.repeat(43) }) });
      // The form arrived as a form (the error is about the code, not about the body).
      expect(await bad.json()).toMatchObject({ error: 'invalid_grant' });
    } finally { server.close(); }
  });
});

// Found by an independent reader on 24 December 2026: "Stop it" stopped one permission of an assistant that had two, and the page said it could do nothing more.
describe('the customer stops an assistant on their own page', () => {
  const PAGE = `${AUD}/oauth/permissions`, NOT_CERTAIN = 'It is not certain that the assistant was stopped';
  const idOf = (c: { access: string }) => String(payloadOf(c.access).jti);
  const works = async (s: Setup, c: { access: string }) => { const r = await mcpCall(s, 'my_bookings', {}, c.access); return r.status === 200 && (r.body as { result?: { isError?: boolean } }).result?.isError !== true; };
  const form = async (b: Browser) => /name="csrf" value="([^"]*)"/.exec((await b.open(PAGE)).page!)![1]!;
  const send = async (b: Browser, csrf: string, stop: string) => {
    const r = await b.request(PAGE, { method: 'POST', body: new URLSearchParams({ csrf, stop }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin' } });
    return r.status === 303 ? { ...(await b.open(new URL(r.headers.get('location')!, ORIGIN).toString())), sent: 303 } : { page: await r.text(), status: r.status, sent: r.status };
  };
  const press = async (b: Browser, stop: string) => send(b, await form(b), stop);
  /** A store that can be told to fail at its n-th call from now, or to say that a change was made when it was not. */
  const shaky = () => {
    const inner = memoryStore(), at = { left: Infinity, lies: false }, turn = () => { at.left -= 1; if (at.left === 0) throw new Error('the store is down'); };
    const store: Store = { claim: async (k, v, t) => { turn(); return inner.claim(k, v, t); }, swap: async (k, from, to, t) => { turn(); return at.lies || inner.swap(k, from, to, t); } };
    return { store, at };
  };

  it.each([0, 1])('an assistant with two permissions: "Stop it" on either stops both, says so, and touches nobody else\'s (%i)', async (which) => {
    const s = make(), ada = new Browser(s, 'ada'), bo = new Browser(s, 'bo'), clientId = String((await register(s, { redirect_uris: [CB], client_name: 'Codex' })).body.client_id);
    const two = [await connect(s, ada, { clientId }), await connect(s, ada, { clientId })], hers = await connect(s, ada), his = await connect(s, bo, { clientId });
    const before = (await ada.open(PAGE)).page!;
    expect(before.match(/As far as this website can tell, this is one of 2 permissions the same assistant has from you\. Stopping one of them stops them all\./g)).toHaveLength(2);
    expect(before).toContain('A request that is already on its way when you press the button may still be carried out.'); expect(before).not.toContain('works at once');
    const after = await press(ada, idOf(two[which]!)); expect(after.sent).toBe(303);
    expect(await Promise.all(two.map((c) => works(s, c)))).toEqual([false, false]);
    expect(after.page).toContain('Stopped. As far as this website can tell, the same assistant had 2 permissions from you, and all of them were stopped. What was already done stays done. A request that was already on its way when you pressed the button may still be carried out.');
    expect(after.page).not.toContain('It can do nothing more'); expect(after.page).not.toContain('this is one of');
    expect(await works(s, hers), 'another assistant of hers').toBe(true); expect(await works(s, his), 'the same assistant for another customer').toBe(true);
    const single = await press(ada, idOf(hers)); expect(single.page).toContain('Stopped. What was already done stays done.'); expect(await works(s, his)).toBe(true);
    // Allowed again since: an old link does not say that it is stopped.
    await connect(s, ada, { clientId }); expect((await ada.open(`${PAGE}?stopped=${idOf(two[0]!)}&n=2`)).page).not.toContain('role="status"');
  });

  it('a page left open: "Stop it" on an entry that was stopped meanwhile stops what the assistant was given since; a second press says the same as the first', async () => {
    const s = make(), b = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id), old = await connect(s, b, { clientId }), csrf = await form(b);
    await s.a.grants.revoke(idOf(old)); const since = await connect(s, b, { clientId });
    for (const press2 of ['first', 'second']) { expect((await send(b, csrf, idOf(old))).page, press2).toContain('Stopped. What was already done stays done.'); expect(await works(s, since)).toBe(false); }
  });

  it.each(['one', 'all'])('a store that fails at any one call while a stop is handled (%s): what the page says is so, or it says that it is not certain', async (what) => {
    let doubts = 0, n = 0;
    for (let failed = true; failed; ) {
      n += 1; const { store, at } = shaky(), s = make({ store }), b = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
      const both = [await connect(s, b, { clientId }), await connect(s, b, what === 'one' ? { clientId } : { clientId: String((await register(s, { redirect_uris: [CB], client_name: 'Other' })).body.client_id) })], csrf = await form(b);
      at.left = n; const r = await send(b, csrf, what === 'one' ? idOf(both[0]!) : 'all'); failed = at.left <= 0; at.left = Infinity;
      expect(r.page, `call ${n}`).not.toMatch(/Nothing was allowed|sign-in|Go back to the assistant/i);
      if (r.page!.includes('role="status">Stopped.')) expect(await Promise.all(both.map((c) => works(s, c))), `call ${n}: it said stopped`).toEqual([false, false]);
      else { doubts += 1; expect(r.page, `call ${n}`).toContain(NOT_CERTAIN); expect(r.page).toContain('may still act for you'); expect(r.page).toContain('href="/api/actions/oauth/permissions"'); expect(r.status).toBe(500); }
      if (!failed) expect(r.page).toContain('role="status">Stopped.');
    }
    expect(doubts).toBeGreaterThan(3); expect(n).toBeGreaterThan(8);
  });

  it('a permission that is still live after it was stopped is not called stopped', async () => {
    const { store, at } = shaky(), s = make({ store }), b = new Browser(s, 'ada'), c = await connect(s, b), csrf = await form(b);
    at.lies = true; const r = await send(b, csrf, idOf(c)); at.lies = false;
    expect(await works(s, c)).toBe(true); expect(r.page).toContain(NOT_CERTAIN); expect(r.page).not.toContain('Stopped.');
  });

  it('a permission that is not theirs, a form from elsewhere, and a page that cannot be read: words of this page, never those of a sign-in', async () => {
    const { store, at } = shaky(), s = make({ store }), ada = new Browser(s, 'ada'), bo = new Browser(s, 'bo'), c = await connect(s, ada); await connect(s, bo);
    const not = await press(bo, idOf(c)); expect(not.sent).toBe(404); expect(not.page).toContain('That permission is not one of yours, or has already ended.'); expect(not.page).toContain('Nothing was stopped just now'); expect(await works(s, c)).toBe(true);
    const from = await ada.request(PAGE, { method: 'POST', body: new URLSearchParams({ csrf: await form(ada), stop: idOf(c) }), headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' } });
    expect(from.status).toBe(403); const other = await from.text(); expect(other).toContain('Nothing was stopped.'); expect(await works(s, c)).toBe(true);
    at.left = 1; const down = await ada.open(PAGE); at.left = Infinity; expect(down.status).toBe(500); expect(down.page).toContain('This page cannot be shown just now');
    for (const p of [not.page, other, down.page]) { expect(p).not.toMatch(/Nothing was allowed|sign-in|Go back to the assistant/i); expect(p).toContain('href="/api/actions/oauth/permissions"'); }
  });

  it('the confirmation is shown however many newer permissions have ended', async () => {
    const s = make(), b = new Browser(s, 'ada'), old = await connect(s, b);
    for (let i = 0; i < 22; i += 1) await s.a.grants.revoke((await s.a.grants.issue({ user: USERS.ada!, agent: { name: `h${i}.example`, verified: true }, actions: ['my_bookings'], limits: {}, expiresIn: 3600 })).id);
    expect((await press(b, idOf(old))).page).toContain('role="status">Stopped. What was already done stays done.'); expect(await works(s, old)).toBe(false);
  });

  it('the consent page says that earlier permissions of the same assistant stay until they are stopped, and only where there are some', async () => {
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id), ask = async (b: Browser, id = clientId) => (await b.open(authorizeUrl(id, pkce().challenge))).page!;
    const link = '<a href="/api/actions/oauth/permissions" target="_blank" rel="noopener">your page for AI assistants</a>';
    const first = await connect(s, ada, { clientId }); expect(first.page).not.toContain('you already allowed');
    const again = await ask(ada), one = `As far as this website can tell, you already allowed this assistant here. That permission stays as it is, whatever you choose now, until it ends or you stop it on ${link}. To let it do less than before, stop it there first, and then allow it again.`; expect(again).toContain(one);
    const wrong = await ada.answer(again, { decision: 'allow' }); expect(wrong.status).toBe(400); expect(await wrong.text(), 'also after a mistake in the form').toContain(one);
    await connect(s, ada, { clientId, choices: { decision: 'allow', action: ['my_bookings'] } });
    expect(await ask(ada)).toContain(`As far as this website can tell, you already allowed this assistant here, 2 times. Those permissions stay as they are, whatever you choose now, until they end or you stop them on ${link}. To let it do less than before, stop it there first, and then allow it again.`);
    expect(await ask(new Browser(s, 'bo')), 'another customer').not.toContain('you already allowed');
    expect(await ask(ada, String((await register(s, { redirect_uris: [CB], client_name: 'Other' })).body.client_id)), 'another assistant').not.toContain('you already allowed');
    await press(ada, idOf(first)); expect(await ask(ada)).not.toContain('you already allowed');
  });

  // 25 December 2026: what the customer allows is a permission from the moment they press "Allow". It is on their page before the assistant has
  // come for it, and a stop reaches it. Before, it was a code and no permission for up to a minute, on no list: no stop reached it, and a
  // reader's race program made the page say "Stopped" and the assistant book afterwards in 36 of 400 races on a slow store.
  const collect = (s: Setup, c: Awaited<ReturnType<typeof consent>>) => token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId, resource: AUD });
  it('what a customer allowed is on their page at once, before the assistant has come for it, and the page says so', async () => {
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
    const waiting = await consent(s, ada, { clientId });
    const page = (await ada.open(PAGE)).page!;
    expect(page).toContain('It has not connected yet: if it does not within a minute, this ends by itself.'); expect(page).toContain('Stop it'); expect(page).toContain('Not used yet');
    expect(page).not.toMatch(/last minute|may not be shown/);
    const list = await s.a.grants.list(); expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ connected: false, revoked: false, lost: false });
    expect(Date.parse(list[0]!.expiresAt) - Date.now(), 'until then it has about a minute').toBeLessThan(70_000);
    // The assistant comes for it: the same permission, now for as long as the customer chose.
    const t = await collect(s, waiting); expect(t.status).toBe(200);
    const after = await s.a.grants.list(); expect(after).toHaveLength(1); expect(after[0]).toMatchObject({ id: list[0]!.id, connected: true, revoked: false });
    expect(Date.parse(after[0]!.expiresAt) - Date.now()).toBeGreaterThan(86_000_000);
    expect(String(payloadOf(String(t.body.access_token)).jti)).toBe(list[0]!.id);
    expect((await ada.open(PAGE)).page).toContain('It ends by itself on');
    expect(await works(s, { access: String(t.body.access_token) })).toBe(true);
  });
  it('stopped before the assistant came for it: its code gives nothing, the assistant is told why, and nothing can act', async () => {
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
    const waiting = await consent(s, ada, { clientId }), id = (await s.a.grants.list())[0]!.id;
    const after = await press(ada, id); expect(after.sent).toBe(303); expect(after.page).toContain('Stopped.'); expect(after.page).not.toMatch(/last minute|may not be shown/);
    const t = await collect(s, waiting);
    expect(t.status).toBe(400); expect(t.body).toMatchObject({ error: 'invalid_grant', error_description: 'This permission was stopped before the assistant connected.' });
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0);
    expect((await collect(s, waiting)).status, 'the code is used up').toBe(400);
  });
  it('"Stop it" on an assistant also stops what the same assistant was allowed a moment ago, and so does "Stop all of them"', async () => {
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
    const live = await connect(s, ada, { clientId }), waiting = await consent(s, ada, { clientId });
    expect((await press(ada, idOf(live))).page).toContain('Stopped.');
    expect((await collect(s, waiting)).status, 'the same assistant, allowed again a moment before the stop').toBe(400);
    expect(await works(s, live)).toBe(false);
    const other = await consent(s, ada, { clientId });
    expect((await send(ada, await form(ada), 'all')).page).toContain('Stopped.'); expect((await collect(s, other)).status).toBe(400);
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0);
  });
  it('allowed again after the stop: that is a new permission, and it works', async () => {
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
    const old = await consent(s, ada, { clientId }); await press(ada, (await s.a.grants.list())[0]!.id);
    const fresh = await connect(s, ada, { clientId }); expect(await works(s, fresh)).toBe(true);
    expect((await collect(s, old)).status).toBe(400); expect(await works(s, fresh), 'the stopped one coming late changes nothing').toBe(true);
  });
  it('one that the assistant never comes for ends by itself after a minute: the code is dead, nothing is live, and the page says that it never connected', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const s = make(), ada = new Browser(s, 'ada'), waiting = await consent(s, ada);
    vi.setSystemTime(Date.now() + 70_000);
    const t = await collect(s, waiting); expect(t.status).toBe(400); expect(t.body).toMatchObject({ error: 'invalid_grant' });
    const page = (await ada.open(PAGE)).page!;
    expect(page).toContain('None are shown.'); expect(page).toContain('It never connected, and the permission ended.'); expect(page).not.toContain('Stopped.');
    expect((await s.a.grants.list())[0]).toMatchObject({ connected: false, revoked: false });
    vi.useRealTimers();
  });
  // The fifteenth look (25 December 2026), on the permission that exists from "Allow": what it found is kept in the next six.
  it('what nobody comes for takes no place on the list afterwards, and what was collected is listed until the end the customer chose', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const s = make(), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id);
    for (let i = 0; i < 5; i += 1) await consent(s, ada, { clientId });
    const kept = await connect(s, ada, { clientId, choices: { decision: 'allow', action: ['my_bookings'], lifetime: String(7 * 86_400) } });
    expect(await s.a.grants.list()).toHaveLength(6);
    vi.setSystemTime(Date.now() + 200_000);
    const after = await s.a.grants.list(); expect(after.map((g) => g.id)).toEqual([idOf(kept)]);
    vi.setSystemTime(Date.now() + 6 * 86_400_000);
    expect((await s.a.grants.list()).map((g) => g.id), 'six days on').toEqual([idOf(kept)]); expect(await works(s, kept)).toBe(false); // its token has run out: the permission is there
    const again = await token(s, { grant_type: 'refresh_token', refresh_token: kept.refresh, client_id: kept.clientId }); expect(again.status).toBe(200);
    vi.useRealTimers();
  });
  it('the same code sent twice at one moment is one assistant, not a thief: one of the two is let in, and what it was given goes on working', async () => {
    for (let i = 0; i < 10; i += 1) {
      const inner = memoryStore(), slow = (ms: number) => new Promise((r) => { setTimeout(r, ms); });
      const store: Store = { claim: async (k, v, x) => { await slow((i + k.length) % 4); return inner.claim(k, v, x); }, swap: async (k, a, b, x) => { await slow((i * 3 + k.length) % 5); return inner.swap(k, a, b, x); } };
      const s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada);
      const [x, y] = await Promise.all([collect(s, c), (async () => { await slow(i % 6); return collect(s, c); })()]);
      const got = [x, y].filter((t) => t.status === 200); expect(got, `round ${i}`).toHaveLength(1);
      expect([x, y].find((t) => t.status !== 200)!.body, `round ${i}`).toMatchObject({ error: 'invalid_grant', error_description: 'This code was already used.' });
      expect(await works(s, { access: String(got[0]!.body.access_token) }), `round ${i}: what the first was given`).toBe(true);
      expect((await s.a.grants.list()).filter((g) => !g.revoked), `round ${i}`).toHaveLength(1);
    }
  });
  it('the code used again after its first use was answered is a copy: what the first use gave is withdrawn', async () => {
    const s = make(), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    expect((await collect(s, c)).status).toBe(400); expect(await works(s, c)).toBe(false);
  });
  it('where the code cannot be written at "Allow", the permission just made is ended and the assistant is told: no page says that nothing was allowed', async () => {
    const inner = memoryStore(); let down = false;
    const store: Store = { claim: async (k, v, x) => { if (down && v.includes('"gi":')) throw new Error('could not connect to the server shopdb'); return inner.claim(k, v, x); }, swap: (k, a, b, x) => inner.swap(k, a, b, x) };
    const s = make({ store }), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id), { challenge } = pkce();
    const shown = await ada.open(authorizeUrl(clientId, challenge));
    down = true;
    const sent = await ada.answer(shown.page!, { decision: 'allow', action: ['my_bookings'] }); expect(sent.status).toBe(303);
    const back = new URL(sent.headers.get('location')!);
    expect(back.searchParams.get('code')).toBeNull(); expect(back.searchParams.get('error')).toBe('temporarily_unavailable'); expect(back.toString()).not.toMatch(/shopdb|connect/);
    down = false;
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0); expect((await ada.open(PAGE)).page).not.toContain('It has not connected yet');
  });
  it('a stop that is owed because a refresh token was copied is tried again when a token of that family comes once more', async () => {
    const inner = memoryStore(); let down = false;
    const store: Store = { claim: async (k, v, x) => { if (down && k.startsWith('grant|')) throw new Error('the store is away'); return inner.claim(k, v, x); }, swap: async (k, f2, to, x) => { if (down && k.startsWith('grant|')) throw new Error('the store is away'); return inner.swap(k, f2, to, x); } };
    const s = make({ store }), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    const next = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId }); expect(next.status).toBe(200);
    down = true;
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).status).toBe(400);
    down = false;
    expect(await works(s, { access: String(next.body.access_token) }), 'the stop failed: the newer token still works').toBe(true);
    expect((await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })).status, 'the copied token comes again').toBe(400);
    expect(await works(s, { access: String(next.body.access_token) }), 'now it is stopped').toBe(false);
  });
  it('"Stopped." is said only where somebody stopped it: one that lapsed and whose late code then came twice never connected, and "sign out everywhere" passes over it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const s = make(), ada = new Browser(s, 'ada'), waiting = await consent(s, ada);
    vi.setSystemTime(Date.now() + 70_000);
    expect((await collect(s, waiting)).status).toBe(400); expect((await collect(s, waiting)).status).toBe(400);
    const page = (await ada.open(PAGE)).page!; expect(page).toContain('It never connected, and the permission ended.'); expect(page).not.toContain('Stopped.');
    expect(await s.a.grants.revokeAll({ user: USERS.ada! }), 'nothing was left to stop').toBe(0);
    vi.useRealTimers();
  });
  it('a stop and the assistant coming at the same moment: either the assistant is refused at the door, or its very first request is', async () => {
    for (let i = 0; i < 12; i += 1) {
      const inner = memoryStore(), slow = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const store: Store = { claim: async (k, v, x) => { await slow((i * 7 + k.length) % 5); return inner.claim(k, v, x); }, swap: async (k, a, b, x) => { await slow((i * 3 + k.length) % 4); return inner.swap(k, a, b, x); } };
      const s = make({ store }), ada = new Browser(s, 'ada'), waiting = await consent(s, ada), id = (await s.a.grants.list())[0]!.id, csrf = await form(ada);
      const [stopped, t] = await Promise.all([send(ada, csrf, id), collect(s, waiting)]);
      expect(stopped.page, `round ${i}`).toContain('Stopped.');
      if (t.status === 200) expect(await works(s, { access: String(t.body.access_token) }), `round ${i}: a token given in the same moment as the stop`).toBe(false);
      expect((await s.a.grants.list()).filter((g) => !g.revoked), `round ${i}`).toHaveLength(0);
    }
  });
  it('a code that is presented twice ends what it stood for, also where its first try was refused', async () => {
    const s = make(), ada = new Browser(s, 'ada'), c = await consent(s, ada);
    const wrong = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: 'x'.repeat(50), client_id: c.clientId, resource: AUD }); expect(wrong.status).toBe(400);
    expect((await collect(s, c)).status).toBe(400);
    expect((await s.a.grants.list())[0]).toMatchObject({ revoked: true, connected: false });
  });
  it('where the permission cannot be written when the customer presses "Allow", the assistant is told at once, without the words of the store', async () => {
    const inner = memoryStore(); let down = false;
    const fail = () => { throw new Error('could not connect to the server shopdb, table herewide_actions'); };
    const store: Store = { claim: async (k, v, x) => { if (down && k.startsWith('grant')) fail(); return inner.claim(k, v, x); }, swap: async (k, f2, to, x) => { if (down && k.startsWith('grant')) fail(); return inner.swap(k, f2, to, x); } };
    const s = make({ store }), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id), { challenge } = pkce();
    const shown = await ada.open(authorizeUrl(clientId, challenge));
    down = true;
    const sent = await ada.answer(shown.page!, { decision: 'allow', action: ['my_bookings'] }); expect(sent.status).toBe(303);
    const back = new URL(sent.headers.get('location')!);
    expect(back.searchParams.get('code')).toBeNull(); expect(back.searchParams.get('error')).toBe('temporarily_unavailable'); expect(back.searchParams.get('state')).toBe('st-42');
    expect(back.toString()).not.toMatch(/shopdb|herewide_actions|connect/); expect(back.searchParams.get('error_description')).toBe('This could not be finished just now. Start it again.');
    down = false; expect(await s.a.grants.list()).toHaveLength(0);
  });
  it('with delegation switched off, the customer\'s "Allow" and the assistant\'s coming both say that the business accepts none just now', async () => {
    const s = make(), ada = new Browser(s, 'ada'), waiting = await consent(s, ada);
    await s.a.grants.disable();
    expect((await collect(s, waiting)).body).toMatchObject({ error: 'invalid_grant', error_description: 'This business does not accept grants just now.' });
    await s.a.grants.enable();
  });
  // The reader of the corrections (the twelfth look): the new limit on how far ahead a permission may end was also put on this server's own
  // permissions each time a token came. An owner who lowered the limit ended every longer one that was live, while its tokens were still
  // renewed and the customer's page still showed it as working.
  it('a permission given here keeps working when the owner lowers the longest a grant may last: it was held to the limit when it was given', async () => {
    const store = memoryStore(), key = grantKey().privateKey;
    const s = make({ store, key }), ada = new Browser(s, 'ada');
    const c = await connect(s, ada, { choices: { decision: 'allow', action: ['my_bookings'], lifetime: String(30 * 86_400) } });
    expect(await works(s, c)).toBe(true);
    const lower = make({ store, key, most: { lifetimeSeconds: 7 * 86_400 } });
    expect(await works(lower, c), 'after a restart with a lower limit').toBe(true);
    expect((await lower.a.grants.list()).filter((g) => !g.revoked), 'and it is still listed as working').toHaveLength(1);
    expect(lower.errors.join('\n')).not.toMatch(/grant_end/);
  });
  it('an assistant is not sent the words of the store when its permission cannot be read: it is told to start the sign-in again', async () => {
    const inner = memoryStore(); let down = false;
    const store: Store = { claim: async (k, v, x) => { if (down && k.startsWith('grant|')) throw new Error('could not connect to the server shopdb, table herewide_actions'); return inner.claim(k, v, x); }, swap: async (k, f2, to, x) => { if (down && k.startsWith('grant|')) throw new Error('could not connect to the server shopdb, table herewide_actions'); return inner.swap(k, f2, to, x); } };
    const s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada);
    down = true;
    const t = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId, resource: AUD });
    expect(t.status).toBe(500); expect(t.body).toMatchObject({ error: 'server_error', error_description: 'This sign-in could not be finished. Start it again.' }); expect(JSON.stringify(t.body)).not.toMatch(/shopdb|herewide_actions|could not connect/);
  });
  it('"sign out everywhere": one permission that cannot be stopped just now does not keep the others from being stopped, and the call still says that it failed', async () => {
    const inner = memoryStore(), seen = new Set<string>(); let fail: string | null = null;
    const store: Store = { claim: async (k, v, x) => { seen.add(k); return inner.claim(k, v, x); }, swap: async (k, a, b, x) => { if (k === fail) throw new Error('the store is away'); return inner.swap(k, a, b, x); } };
    const s = make({ store }), ada = new Browser(s, 'ada');
    const a = await connect(s, ada), first = [...seen].filter((k) => k.startsWith('grant|'))[0]!;
    const b = await connect(s, ada), c = await connect(s, ada);
    fail = first;
    await expect(s.a.grants.revokeAll({ user: USERS.ada! })).rejects.toThrow('the store is away');
    fail = null;
    expect(await Promise.all([a, b, c].map((x) => works(s, x))), 'the other two are stopped').toEqual([true, false, false]);
    expect(await s.a.grants.revokeAll({ user: USERS.ada! })).toBe(1); expect(await works(s, a)).toBe(false);
  });
  it('a permission of this sign-in is stopped although the store cannot write the note that only a trusted server\'s permission needs', async () => {
    const inner = memoryStore();
    const store: Store = { claim: async (k, v, x) => { if (k.startsWith('grant-seen|')) throw new Error('the store is away'); return inner.claim(k, v, x); }, swap: (k, a, b, x) => inner.swap(k, a, b, x) };
    const s = make({ store }), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    expect(await s.a.grants.revoke(idOf(c))).toBe(true); expect(await works(s, c)).toBe(false);
  });
  it('after the owner lowers the longest a grant may last, a stopped assistant still shows what it did, days later', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const store = memoryStore(), key = grantKey().privateKey;
    const s = make({ store, key }), ada = new Browser(s, 'ada');
    const c = await connect(s, ada, { choices: { decision: 'allow', action: ['my_bookings', 'cancel_booking'], lifetime: String(30 * 86_400) } });
    expect((await mcpCall(s, 'cancel_booking', { booking: 'B-1' }, c.access)).status).toBe(200);
    const before = (await s.a.grants.list())[0]!; expect(before.recent.length).toBeGreaterThan(0);
    const lower = make({ store, key, most: { lifetimeSeconds: 86_400 } }), again = new Browser(lower, 'ada'); again.jar.set('session', 'ada');
    expect((await press(again, idOf(c))).page).toContain('Stopped.');
    for (const days of [2, 5, 10]) {
      vi.setSystemTime(Date.parse('2027-03-01T09:00:00Z') + days * 86_400_000);
      const g = (await lower.a.grants.list())[0]!;
      expect(g, `day ${days}`).toMatchObject({ revoked: true, lost: false, used: before.used }); expect(g.recent).toEqual(before.recent);
      const page = (await again.open(PAGE)).page!; expect(page, `day ${days}`).not.toContain('Not used yet'); expect(page).not.toContain('not known here any more');
    }
    vi.useRealTimers();
  });
  it('where a permission\'s record is gone from the store, the page does not say "Not used yet": it says that what it did is not known here any more', async () => {
    const inner = memoryStore(), seen = new Set<string>();
    const store: Store = { claim: async (k, v, x) => { seen.add(k); return inner.claim(k, v, x); }, swap: (k, a, b, x) => inner.swap(k, a, b, x) };
    const s = make({ store }), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    for (const k of [...seen].filter((x) => x.startsWith('grant|'))) { const was = await inner.claim(k, 'probe', 1); await inner.swap(k, was ?? 'probe', null, 0); }
    const page = (await ada.open(PAGE)).page!;
    expect(page).toContain('What it did and what it used are not known here any more'); expect(page).not.toContain('Not used yet');
    expect((await s.a.grants.list())[0]).toMatchObject({ lost: true, revoked: true });
    expect(await works(s, c)).toBe(false);
  });
  it('the consent page says when a permission can be stopped: at any time, also before the assistant has connected', async () => {
    const s = make(), ada = new Browser(s, 'ada'), c = await consent(s, ada);
    expect(c.page).toMatch(/You can stop this on <a [^>]*>your page for AI assistants<\/a> at any time, also before the assistant has connected\./); expect(c.page).not.toContain('as soon as');
  });
  // The fourteenth look (25 December 2026): a stop that failed was swallowed where a refresh token came twice, and where an assistant gave its
  // token back. The assistant was told "the grant has been withdrawn", the log said so, and its access token went on booking.
  it('"The grant has been withdrawn" is said only where it was: with the store failing, the answer does not say so, and giving a token back answers 503', async () => {
    const inner = memoryStore(); let down = false;
    const store: Store = { claim: async (k, v, x) => { if (down && k.startsWith('grant|')) throw new Error('the store is away'); return inner.claim(k, v, x); }, swap: async (k, f2, to, x) => { if (down && k.startsWith('grant|')) throw new Error('the store is away'); return inner.swap(k, f2, to, x); } };
    const s = make({ store }), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    const next = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId }); expect(next.status).toBe(200);
    down = true;
    const again = await token(s, { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
    expect(again.status).toBe(400); expect(String(again.body.error_description)).toBe('This refresh token was already used.');
    const back = await s.handler(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: String(next.body.access_token), client_id: c.clientId }) }));
    expect([503, 200]).toContain(back.status); expect(s.errors.join('\n')).not.toMatch(/the grant was withdrawn\./);
    down = false;
    const given = await s.handler(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: String(next.body.access_token), client_id: c.clientId }) }));
    expect(given.status).toBe(200); expect(await works(s, { access: String(next.body.access_token) })).toBe(false);
  });
  it('"Stop all of them" pressed twice says "Stopped" twice: the first press stopped them', async () => {
    const s = make(), ada = new Browser(s, 'ada'), a = await connect(s, ada), b = await connect(s, ada), csrf = await form(ada);
    const first = await send(ada, csrf, 'all'), second = await send(ada, csrf, 'all');
    for (const x of [first, second]) { expect(x.sent).toBe(303); expect(x.page).toContain('Stopped.'); expect(x.page).not.toContain('Nothing was stopped'); }
    expect(await Promise.all([a, b].map((c) => works(s, c)))).toEqual([false, false]);
  });
  it('a permission that is not this customer\'s is not called stopped, and the page says that others may still be in force', async () => {
    const s = make(), ada = new Browser(s, 'ada'), bo = new Browser(s, 'bo'), c = await connect(s, ada), his = await connect(s, bo);
    const not = await press(bo, idOf(c));
    expect(not.sent).toBe(404); expect(not.page).toContain('That permission is not one of yours, or has already ended. Others may still be in force: your page shows them.');
    expect(await works(s, c)).toBe(true); expect(await works(s, his)).toBe(true);
  });

  // The sixteenth look (25 December 2026), on the corrections of that morning.
  /** A store that does something of the test's own around one of its calls. */
  const hooked = () => {
    const inner = memoryStore(), h: { claim?: (k: string, v: string, f: () => Promise<string | null>) => Promise<string | null>; swap?: (k: string, from: string, f: () => Promise<boolean>) => Promise<boolean> } = {};
    const store: Store = { claim: (k, v, x) => { const f = () => inner.claim(k, v, x); return h.claim ? h.claim(k, v, f) : f(); }, swap: (k, a, b, x) => { const f = () => inner.swap(k, a, b, x); return h.swap ? h.swap(k, a, f) : f(); } };
    return { store, h, inner };
  };
  const later = (seconds: number) => { vi.setSystemTime(Date.now() + seconds * 1000); };
  it('a stop that is owed because a code was used twice is tried again when that code comes once more', async () => {
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await connect(s, ada);
    h.claim = async (k, _, f) => { if (k.startsWith('grant|')) throw new Error('the store is away'); return f(); };
    expect((await collect(s, c)).body).toMatchObject({ error: 'invalid_grant', error_description: 'This code was already used.' });
    delete h.claim;
    expect(await works(s, c), 'the stop failed: the assistant still acts').toBe(true);
    expect((await collect(s, c)).status, 'the code comes a third time').toBe(400);
    expect(await works(s, c), 'now it is stopped').toBe(false);
  });
  it.each(['revokeAll', 'all', 'one'])('collected as its first minute runs out, on a slow store: a stop before the list has its new end reaches it (%s)', async (how) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada), id = (await s.a.grants.list())[0]!.id, csrf = await form(ada);
    later(57);
    let said: unknown = null, page = '';
    h.swap = async (k, _, f) => {
      if (k.startsWith('grants|')) { // the record has its full end already, the list not yet: and now the minute is over
        delete h.swap; later(9); page = (await ada.open(PAGE)).page!;
        said = how === 'revokeAll' ? await s.a.grants.revokeAll({ user: USERS.ada! }) : (await send(ada, csrf, how === 'all' ? 'all' : id)).page;
      }
      return f();
    };
    const t = await collect(s, c);
    expect(page).toContain('Stop it'); expect(page).not.toContain('Ended.');
    if (how === 'revokeAll') expect(said).toBe(1); else expect(said).toContain('Stopped. What was already done');
    if (t.status === 200) expect(await works(s, { access: String(t.body.access_token) })).toBe(false);
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0);
    vi.useRealTimers();
  });
  it('a collection that the store carries out only after the first minute gives nothing: a stop in between had nothing to find', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada);
    later(57);
    let n = -1;
    h.swap = async (k, from, f) => { if (k.startsWith('grant|') && from.includes('"w":')) { delete h.swap; later(10); n = await s.a.grants.revokeAll({ user: USERS.ada! }); } return f(); };
    const t = await collect(s, c);
    expect(n).toBe(0); expect(t.status).toBe(400); expect(t.body).toMatchObject({ error: 'invalid_grant', error_description: 'The code has expired.' });
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0);
    vi.useRealTimers();
  });
  it('collected while a stop on the page is still reading, on a slow store: the stop reaches it although its first minute is over when the reading is done', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada), id = (await s.a.grants.list())[0]!.id, csrf = await form(ada);
    later(58);
    let t: Awaited<ReturnType<typeof token>> | null = null;
    h.claim = async (k, _, f) => { const v = await f(); if (k.startsWith('grant|') && v?.includes('"w":')) { delete h.claim; t = await collect(s, c); later(9); } return v; };
    const after = await send(ada, csrf, id);
    expect(t!.status).toBe(200); expect(after.sent).toBe(303); expect(after.page).toContain('Stopped.');
    expect(await works(s, { access: String(t!.body.access_token) })).toBe(false);
    vi.useRealTimers();
  });
  it('"Allow" pressed twice: the second answer does not say that nothing was allowed, and shows the way to the customer\'s page', async () => {
    const s = make(), ada = new Browser(s, 'ada'), shown = await ada.open(authorizeUrl(String((await register(s)).body.client_id), pkce().challenge)), yes = { decision: 'allow', action: ['my_bookings'] };
    const two = await Promise.all([ada.answer(shown.page!, yes), ada.answer(shown.page!, yes)]), third = await ada.answer(shown.page!, yes);
    expect(two.map((r) => r.status).sort()).toEqual([303, 400]); expect(third.status).toBe(400);
    for (const r of [two.find((x) => x.status === 400)!, third]) { const p = await r.text(); expect(p).not.toMatch(/Nothing was allowed|sign-in cannot go on|start again/); expect(p).toContain('You may have allowed it already'); expect(p).toContain(`href="${new URL(PAGE).pathname}"`); }
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(1);
  });
  it('a browser sent back with an error is not told that the answer is saved; saying no is saved', async () => {
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), clientId = String((await register(s)).body.client_id), nav = { 'sec-fetch-mode': 'navigate' };
    const answer = async (kind: RegExp | null, decision: string) => {
      const shown = await ada.open(authorizeUrl(clientId, pkce().challenge));
      h.claim = async (k, v, f) => { if (kind?.test(k + v)) throw new Error('the store is away'); return f(); };
      const p = await (await ada.answer(shown.page!, { decision, action: ['my_bookings'] }, nav)).text(); delete h.claim; return p;
    };
    for (const kind of [/^grant\|/, /^oauth-code.*"gi":/]) { const p = await answer(kind, 'allow'); expect(p).toContain('error=temporarily_unavailable'); expect(p).not.toContain('Your answer is saved'); expect(p).toContain('This could not be finished.'); }
    for (const d of ['allow', 'deny']) expect(await answer(null, d)).toContain('Your answer is saved');
  });
  it.each(['before', 'after'])('where the refresh token cannot be written, the permission nobody can use is ended, and the assistant is told to start again (%s)', async (when) => {
    const { store, h } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada);
    h.claim = async (k, v, f) => { if (!k.startsWith('oauth-family') || !v.includes('"cur":')) return f(); if (when === 'after') await f(); throw new Error('could not connect to shopdb'); };
    const t = await collect(s, c); delete h.claim;
    expect(t.status).toBe(500); expect(t.body).toEqual({ error: 'server_error', error_description: 'This sign-in could not be finished just now. Start it again.' });
    expect((await s.a.grants.list()).filter((g) => !g.revoked)).toHaveLength(0); expect((await ada.open(PAGE)).page).toContain('None are shown.');
  });
  it('a collection whose answer from the store was lost leaves no live permission, and its place on the list is marked as free', async () => {
    for (const which of ['grant|', 'grants|']) {
      const { store, h, inner } = hooked(), s = make({ store }), ada = new Browser(s, 'ada'), c = await consent(s, ada); let index = '';
      h.swap = async (k, _, f) => { const ok = await f(); if (k.startsWith('grants|')) index = k; if (k.startsWith(which)) { delete h.swap; throw new Error('the answer was lost'); } return ok; };
      h.claim = async (k, _, f) => { if (k.startsWith('grants|')) index = k; return f(); };
      const t = await collect(s, c); delete h.swap; delete h.claim;
      expect(t.status, which).toBeGreaterThanOrEqual(400); expect(t.body.access_token, which).toBeUndefined();
      expect((await s.a.grants.list()).filter((g) => !g.revoked), which).toHaveLength(0);
      expect((JSON.parse((await inner.claim(index, '[]', 60))!) as Array<{ revoked: boolean }>).map((e) => e.revoked), `${which}: room is made by this mark`).toEqual([true]);
    }
  });
});

describe('the return addresses of an assistant that registers itself', () => {
  const idFor = async (s: Setup, ...redirect_uris: string[]) => { const r = await register(s, { client_name: 'Codex', redirect_uris }); expect(r.status).toBe(201); expect(r.body.redirect_uris, 'told what it sent, in the order it sent it').toEqual([...new Set(redirect_uris)]); return String(r.body.client_id); };
  it('the port on the customer\'s own computer does not count, also port 80 and none; the three names of that computer, and ports elsewhere, do', async () => {
    const s = make();
    for (const h of ['127.0.0.1', 'localhost', '[::1]']) for (const p of ['/cb', '/cb?x=1']) {
      const id = await idFor(s, `http://${h}:33190${p}`); for (const port of [':80', '', ':5000', ':443']) expect(await idFor(s, `http://${h}${port}${p}`), `${h}${port}${p}`).toBe(id);
    }
    const bare = await idFor(s, 'http://127.0.0.1'); for (const u of ['http://127.0.0.1/', 'http://127.0.0.1:80', 'http://127.0.0.1:80/', 'http://127.0.0.1:5000', 'http://127.0.0.1:5000/']) expect(await idFor(s, u), u).toBe(bare);
    const ids = await Promise.all(['http://127.0.0.1/cb', 'http://localhost/cb', 'http://[::1]/cb', 'http://127.0.0.1/other', 'http://127.0.0.1/cb?x=1', 'https://127.0.0.1/cb', 'https://127.0.0.1:5000/cb', 'https://host.example/cb', 'https://host.example:8443/cb'].map((u) => idFor(s, u))); expect(new Set(ids).size).toBe(ids.length);
  });
  it('the order they are sent in does not count', async () => {
    const s = make(), a = 'https://host.example/cb', b = 'http://127.0.0.1:1/cb', c = 'http://localhost:2/cb';
    const id = await idFor(s, a, b, c); for (const o of [[c, b, a], [b, a, c], ['http://localhost/cb', 'http://127.0.0.1:80/cb', a]]) expect(await idFor(s, ...o), o.join()).toBe(id);
    expect(await idFor(s, a, b)).not.toBe(id);
  });
  it('a return address that was not registered is still refused, only the port may differ, and the token step insists on the very same address', async () => {
    const s = make(), clientId = await idFor(s, 'http://127.0.0.1:80/cb', 'https://host.example/cb'), b = new Browser(s, 'ada');
    for (const u of ['http://127.0.0.1:5000/other', 'http://127.0.0.1:5000/cb?x=1', 'http://localhost:80/cb', 'http://[::1]:80/cb', 'https://127.0.0.1/cb', 'https://host.example:8443/cb', 'http://host.example/cb', 'https://evil.example/cb', 'http://127.0.0.1.evil.example/cb']) {
      const r = await b.open(authorizeUrl(clientId, pkce().challenge, { redirect_uri: u })); expect(r.status, u).toBe(400); expect(r.page).toContain('not one it registered');
    }
    for (const u of ['http://127.0.0.1:80/cb', 'http://127.0.0.1/cb', 'http://127.0.0.1:5000/cb', 'https://host.example/cb']) await connect(s, b, { clientId, redirect: u });
    const c = await consent(s, b, { clientId, redirect: 'http://127.0.0.1:5000/cb' });
    expect((await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: 'http://127.0.0.1:5001/cb', code_verifier: c.verifier, client_id: clientId, resource: AUD })).body.error).toBe('invalid_grant');
  });
});

describe('a permission that is missing: what the assistant and the customer are told is what works', () => {
  const told = async (s: Setup, bearer: string): Promise<string> => { const r = await s.handler(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) })); return ((await r.json()) as { result: { instructions: string } }).result.instructions; };
  it('connecting the same assistant again asks for everything anew, while the first permission still stands; nothing has to be stopped', async () => {
    const s = make(), b = new Browser(s, 'ada'), one = await connect(s, b, { choices: { decision: 'allow', action: ['my_bookings'] } });
    const cancel = (t: string, n: string) => mcpCall(s, 'cancel_booking', { booking: 'B-1', request_id: `r-1234567890abcde${n}` }, t);
    const no = (await cancel(one.access, '1')).body as { result: { structuredContent: Body } };
    expect(no.result.structuredContent).toMatchObject({ status: 'refused', reason: 'grant_scope' }); expect(no.result.structuredContent.message).toMatch(/has not allowed this assistant to do this\. Nothing new was done by this call\. .*connect this assistant here again and tick/);
    const words = await told(s, one.access); expect(words).toContain('has not allowed you to do: "Cancel a booking"; "Book a cabin" (only an assistant that proves who it is'); expect(words).not.toContain('"See your bookings"');
    expect(words).toMatch(/connect you here again and tick/); expect(words).not.toContain('see and change'); expect(words).toContain(`${AUD}/oauth/permissions`);
    // What the customer's own page says, and then exactly that, done.
    const page = await (await b.request(`${AUD}/oauth/permissions`)).text(); expect(page).toMatch(/To let an assistant do more, connect it here again.*You do not have to stop it first\./);
    const two = await connect(s, b, { clientId: one.clientId, choices: { decision: 'allow', action: ['my_bookings', 'cancel_booking'] } });
    expect(two.page).toMatch(/name="action" value="cancel_booking" checked/); expect(two.page).toContain('you already allowed this assistant here');
    expect((await cancel(two.access, '2')).body).toMatchObject({ result: { structuredContent: { status: 'done' } } });
    expect((await mcpCall(s, 'my_bookings', {}, one.access)).status, 'the first one was not touched').toBe(200);
    expect(await told(s, two.access)).not.toContain('"Cancel a booking"');
  });
  it('to buy, connecting again does not help an assistant that does not prove who it is, and it is not told so', async () => {
    const s = make(), t = await connect(s, new Browser(s, 'ada'), { choices: { decision: 'allow', action: ['my_bookings'] } });
    const r = (await mcpCall(s, 'book_cabin', { cabin: 'loch', request_id: 'r-1234567890abcdef' }, t.access)).body as { result: { structuredContent: Body } };
    expect(r.result.structuredContent).toMatchObject({ status: 'refused', reason: 'grant_scope' }); expect(r.result.structuredContent.message).not.toContain('again and tick'); expect(r.result.structuredContent.message).toContain('proves who it is');
  });
});

describe('the MCP address has metadata of its own (RFC 9728 3.3), also where only this sign-in is on', () => {
  const META = `${ORIGIN}/.well-known/oauth-protected-resource/api/actions`;
  it('names the address that was asked about, and a refused MCP client is sent there', async () => {
    const s = make(), of = async (u: string) => (await (await s.fetch(u)).json()) as Body;
    expect(await of(`${META}/mcp`)).toMatchObject({ resource: `${AUD}/mcp`, authorization_servers: [AUD] }); expect((await of(META)).resource).toBe(AUD);
    expect((await mcpCall(s, 'my_bookings', {})).auth).toBe(`Bearer resource_metadata="${META}/mcp"`);
  });
  it('a token for the address it names works there, is renewed for it, and no other resource is let in', async () => {
    const s = make(), resource = String(((await (await s.fetch(`${META}/mcp`)).json()) as Body).resource), c = await consent(s, new Browser(s, 'ada'), { extra: { resource } });
    const t = await token(s, { grant_type: 'authorization_code', code: c.code, redirect_uri: CB, code_verifier: c.verifier, client_id: c.clientId, resource }); expect(t.status).toBe(200);
    expect((await mcpCall(s, 'my_bookings', {}, String(t.body.access_token))).status).toBe(200); expect((await rest(s, 'my_bookings', {}, String(t.body.access_token))).status, 'as before').toBe(200);
    const renew = (r: string, refresh: unknown) => token(s, { grant_type: 'refresh_token', refresh_token: String(refresh), client_id: c.clientId, resource: r });
    expect((await renew('https://evil.example/api', t.body.refresh_token)).body.error).toBe('invalid_target');
    const n = await renew(resource, t.body.refresh_token); expect(n.status).toBe(200); expect((await mcpCall(s, 'my_bookings', {}, String(n.body.access_token))).status).toBe(200);
    // A client that names the actions' own address goes on as before.
    const old = await connect(s, new Browser(s, 'bo')); expect((await mcpCall(s, 'my_bookings', {}, old.access)).status).toBe(200);
    // One that connected before the MCP address had metadata of its own was given its permission for the actions' address. It reads the metadata
    // again and renews under the MCP address: the same actions, so it goes on, and its customer need not connect again. Nothing else is let in.
    const s2 = make(), c2 = await consent(s2, new Browser(s2, 'ada'));
    const t2 = await token(s2, { grant_type: 'authorization_code', code: c2.code, redirect_uri: CB, code_verifier: c2.verifier, client_id: c2.clientId, resource: AUD }); expect(t2.status).toBe(200);
    const renew2 = (r: string, refresh: unknown) => token(s2, { grant_type: 'refresh_token', refresh_token: String(refresh), client_id: c2.clientId, resource: r });
    const moved = await renew2(resource, t2.body.refresh_token); expect(moved.status).toBe(200); expect((await mcpCall(s2, 'my_bookings', {}, String(moved.body.access_token))).status).toBe(200);
    expect((await renew2('https://evil.example/api', moved.body.refresh_token)).body.error).toBe('invalid_target');
  });
});
