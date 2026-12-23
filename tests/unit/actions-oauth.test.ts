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
    expect(r.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/actions"`);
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

  it('refuses to start without a signing key, a sign-in page, or with an audience that is not this route', () => {
    const a = createActions({ standalone: true, grants: { audience: AUD, trust: [{ issuer: 'https://login.example', keys: [] }] } });
    expect(() => a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } })).toThrow(/signingKey/);
    const b = createActions({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey } });
    expect(() => b.http('/api/actions', { authorizationServer: { signIn: '/login' } })).toThrow(/\{return\}/);
    expect(() => b.http('/api/other', { authorizationServer: { signIn: '/login?next={return}' } })).toThrow(/audience/);
  });
});

describe('a simulated AI host connects for a customer', () => {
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
    expect(listed[0]).toMatchObject({ id: p.jti, agent: String(reg.body.client_id).split('.')[0], verified: false, actions: ['my_bookings', 'cancel_booking'], revoked: false });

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
    expect(after.auth).toBe(`Bearer error="invalid_token", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/actions"`);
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
    expect(asked.searchParams.get('resource')).toBe(AUD);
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

  it('registering without end fills nothing and keeps nobody out; the same assistant gets the same ID, on every server, and nobody else can make one', async () => {
    const claims: string[] = [], mem = memoryStore(50), key = grantKey().privateKey; const s = make({ key, store: { claim: (k, v, t) => { claims.push(k); return mem.claim(k, v, t); }, swap: mem.swap } });
    for (let i = 0; i < 2000; i += 1) expect((await register(s, { redirect_uris: [`https://a${i}.example/cb`] })).status).toBe(201);
    expect(claims).toEqual([]);
    const id = String((await register(s)).body.client_id); expect((await register(make({ key }))).body.client_id).toBe(id); expect((await register(make())).body.client_id).not.toBe(id);
    const b = new Browser(s, 'ada'); b.jar.set('session', 'ada'); expect((await b.request(authorizeUrl(id, pkce().challenge))).status).toBe(200);
    const [tag, body] = id.split('.') as [string, string], evil = Buffer.from(JSON.stringify(['Claude', 'https://evil.example/cb'])).toString('base64url');
    for (const bad of [`${tag}.${evil}`, `${tag}.${body}A`, `hwc_${'A'.repeat(22)}.${body}`, tag]) expect((await b.request(authorizeUrl(bad, pkce().challenge, { redirect_uri: 'https://evil.example/cb' }))).status, bad).toBe(400);
    const long = (n: number) => Array.from({ length: n }, (_, i) => `https://host.example/${'x'.repeat(150)}/${i}`);
    expect((await register(s, { redirect_uris: long(4) })).status).toBe(201); expect((await register(s, { redirect_uris: long(7) })).status).toBe(400);
  });

  it('client documents nobody has heard of: a bounded number is read, and an assistant a customer allowed is never kept out by them', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-03-01T09:00:00Z') });
    const good = 'https://agent.example/client.json', s = make({ docs: { [good]: { client_id: good, client_name: 'Agent', redirect_uris: [CB], token_endpoint_auth_method: 'none' } } });
    const flood = async (n: number, from: string) => { const t = randomBytes(3).toString('hex'); for (let i = 0; i < n; i += 1) await s.handler(new Request(`${AUD}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(`https://x${t}${i}.example/c.json`)}`, { headers: { 'x-forwarded-for': from } })); };
    await connect(s, new Browser(s, 'ada'), { clientId: good });
    const seen = s.fetched.length; await flood(200, '203.0.113.9'); expect(s.fetched.length - seen).toBeLessThanOrEqual(20); // one address
    for (let i = 0; i < 30; i += 1) await flood(1, `2001:db8:0:7::${i.toString(16)}`); expect(s.fetched.length - seen).toBeLessThanOrEqual(40); // one line
    for (let a = 0; a < 40; a += 1) await flood(20, `198.51.100.${a}`); expect(s.fetched.length - seen).toBeLessThanOrEqual(120);
    // Its document runs out (ten minutes) and has to be read again while all the room for new ones is taken.
    vi.setSystemTime(Date.now() + 660_000); for (let a = 0; a < 8; a += 1) await flood(20, `198.51.100.${a}`);
    const b = new Browser(s, 'ada'); b.jar.set('session', 'ada'); const before = s.fetched.filter((u) => u === good).length;
    expect((await b.request(authorizeUrl(good, pkce().challenge))).status).toBe(200); expect(s.fetched.filter((u) => u === good)).toHaveLength(before + 1);
    // One that does not answer is not asked again at once.
    vi.setSystemTime(Date.now() + 61_000); const n = s.fetched.length; for (let i = 0; i < 10; i += 1) await b.request(authorizeUrl('https://gone.example/c.json', pkce().challenge)); expect(s.fetched.length - n).toBe(1);
  });

  it('an address made of slashes, and a body without end, make no server wait', async () => {
    const s = make(), t = performance.now(); await s.handler(new Request(`${AUD}${'/'.repeat(60_000)}a`)); expect(performance.now() - t).toBeLessThan(1500);
    let mb = 0; const body = () => { mb = 0; return new ReadableStream({ pull(c) { if (mb >= 50) { c.close(); return; } mb += 1; c.enqueue(new Uint8Array(1 << 20).fill(97)); } }); };
    for (const [path, type] of [['/my_bookings', 'application/json'], ['/mcp', 'application/json'], ['/oauth/register', 'application/json'], ['/oauth/token', 'application/x-www-form-urlencoded']] as const) {
      // Copied first, as a check in front of the website does.
      const r = new Request(`${AUD}${path}`, { method: 'POST', headers: { 'content-type': type, cookie: 'session=ada' }, body: body(), duplex: 'half' } as RequestInit); r.clone();
      expect((await s.handler(r)).status, path).toBeGreaterThanOrEqual(400); expect(mb, path).toBeLessThan(8);
    }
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
