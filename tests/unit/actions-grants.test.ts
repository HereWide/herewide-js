/**
 * Grants: a person lets ONE agent do SPECIFIC actions for them, within limits, until they withdraw it. Standard OAuth access tokens (RFC 9068 JWTs, RFC 9396
 * authorization_details, the RFC 8693 act claim), checked on every call on the business's own server. What is shown here: a grant works over REST and MCP and
 * gives the action the person and the grant; anything expired, early, withdrawn, for another business, altered, for another agent, outside its scope or over
 * its limits does nothing; limits hold under 20 calls at once; a store that cannot answer lets nothing through; grants of an authorisation server the business
 * already runs are accepted from its JWKS; the business can list, revoke, cap and switch off.
 */
import { createHmac, createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActions, GRANT_TYPE, grantKey, memoryStore, protectedResourceMetadata, sqliteStore, type ActionEvent, type ActionsOptions, type GrantContext, type GrantOptions, type Store } from '../../src/actions/index';

type Body = Record<string, unknown>;
type User = { id: string; name: string };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const AUD = 'https://cabins.example/api/actions';
const USERS: Record<string, User> = { 'user-ada-42': { id: 'user-ada-42', name: 'Ada' }, 'user-bo-7': { id: 'user-bo-7', name: 'Bo' } };
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
/** A JWT signed as an authorisation server would sign it. */
function jwt(header: Body, payload: Body, key: KeyObject): string {
  const input = `${b64(header)}.${b64(payload)}`;
  const alg = header.alg;
  const sig = alg === 'EdDSA' ? sign(null, Buffer.from(input), key) : alg === 'ES256' ? sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }) : sign('sha256', Buffer.from(input), key);
  return `${input}.${sig.toString('base64url')}`;
}
const claims = (o: Body = {}, detail: Body = {}): Body => {
  const now = Math.floor(Date.now() / 1000);
  return { iss: AUD, aud: AUD, sub: 'user-ada-42', iat: now, exp: now + 3600, jti: `g-${Math.random().toString(36).slice(2)}`, act: { sub: 'chatgpt.com' },
    authorization_details: [{ type: GRANT_TYPE, actions: ['book_cabin'], limits: { currency: 'GBP', max_total_minor: 100_000 }, agent_proof: 'signature', ...detail }], ...o };
};

interface Made { a: ReturnType<typeof createActions<User>>; runs: Array<{ user: User | null; grant: GrantContext | undefined; input: Body }>; events: ActionEvent[]; errors: string[]; rest: (name: string, body: Body, h?: Record<string, string>) => Promise<{ status: number; body: Body; auth: string | null }>; mcp: (method: string, params: Body, h?: Record<string, string>) => Promise<Body>; key: KeyObject; kid: string }
function make(o: { grants?: Partial<GrantOptions<User>> | null; actions?: Partial<ActionsOptions<User>>; store?: Store; resourceMetadata?: string } = {}): Made {
  const { privateKey } = grantKey();
  const runs: Made['runs'] = []; const events: ActionEvent[] = []; const errors: string[] = [];
  const grants = o.grants === null ? undefined : { audience: AUD, signingKey: privateKey, user: async (sub: string) => USERS[sub] ?? null, ...o.grants } as GrantOptions<User>;
  const a = createActions<User>({ standalone: true, store: o.store ?? memoryStore(), user: (r) => USERS[r.headers.get('cookie') ?? ''] ?? null, onEvent: (e) => events.push(e), onError: (e) => errors.push((e as Error).message), ...(grants ? { grants } : {}), ...o.actions });
  const run = (input: Body, c: { user: User | null; grant?: GrantContext }) => { runs.push({ user: c.user, grant: c.grant, input }); return { reference: `B-${runs.length}`, result: { for: c.user?.name } }; };
  a.define({ name: 'book_cabin', description: 'Books a cabin.', risk: 'purchase', access: 'signed-in', input: { cabin: { type: 'string', enum: ['loch', 'glen'] } },
    terms: ({ cabin }: { cabin: string }) => ({ amountMinor: cabin === 'loch' ? 5000 : 12000, currency: 'GBP', quantity: 1 }), run });
  a.define({ name: 'my_bookings', description: 'Your bookings.', risk: 'read', access: 'signed-in', input: {}, run });
  a.define({ name: 'cancel_booking', description: 'Cancels a booking.', risk: 'write', access: 'signed-in', input: { booking: { type: 'string' } }, run });
  const http = a.http('/api/actions', { agents: async (r) => (r.headers.get('x-proof') ? { name: r.headers.get('x-proof')! } : null), ...(o.resourceMetadata ? { resourceMetadata: o.resourceMetadata } : {}) });
  const rest = async (name: string, body: Body, h: Record<string, string> = {}) => {
    const r = await http.POST(new Request(`https://cabins.example/api/actions/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'ShopBot/2', ...h }, body: JSON.stringify(body) }));
    return { status: r.status, body: (await r.json()) as Body, auth: r.headers.get('www-authenticate') };
  };
  const mcp = async (method: string, params: Body, h: Record<string, string> = {}) => {
    const r = await http.POST(new Request('https://cabins.example/api/actions/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
    return (await r.json()) as Body;
  };
  const kid = grants?.signingKey ? a.grants.jwks().keys[0]!.kid! : '';
  return { a, runs, events, errors, rest, mcp, key: createPrivateKey(privateKey), kid };
}
const as = (token: string, agent = 'chatgpt.com') => ({ authorization: `Bearer ${token}`, ...(agent ? { 'x-proof': agent } : {}) });
const id = () => `req-${Math.random().toString(36).slice(2)}-0000000000`;
const ada = (s: Made, o: Partial<Parameters<Made['a']['grants']['issue']>[0]> = {}) => s.a.grants.issue({ user: USERS['user-ada-42']!, agent: 'chatgpt.com', actions: ['book_cabin', 'my_bookings'], limits: { currency: 'GBP', maxAmountMinor: 20_000, maxTotalMinor: 100_000 }, expiresIn: 3600, ...o });

describe('a grant lets one agent act for one person', () => {
  it('works over REST: the action gets the person as context.user and the grant as context.grant', async () => {
    const s = make();
    const g = await ada(s);
    expect(g.token.split('.')).toHaveLength(3);
    const header = JSON.parse(Buffer.from(g.token.split('.')[0]!, 'base64url').toString()) as Body;
    const payload = JSON.parse(Buffer.from(g.token.split('.')[1]!, 'base64url').toString()) as Body;
    expect(header).toMatchObject({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid });
    expect(payload).toMatchObject({ iss: AUD, aud: AUD, sub: 'user-ada-42', client_id: 'chatgpt.com', jti: g.id, act: { sub: 'chatgpt.com' },
      authorization_details: [{ type: GRANT_TYPE, locations: [AUD], actions: ['book_cabin', 'my_bookings'], limits: { currency: 'GBP', max_amount_minor: 20_000, max_total_minor: 100_000 }, agent_proof: 'signature' }] });
    const r = await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() });
    expect(r).toMatchObject({ status: 200, body: { status: 'done', reference: 'B-1', result: { for: 'Ada' } } });
    expect(s.runs[0]!.user).toEqual(USERS['user-ada-42']);
    expect(s.runs[0]!.grant).toEqual({ id: g.id, agent: 'chatgpt.com', verified: true, issuer: AUD, expiresAt: g.expiresAt, scope: { actions: ['book_cabin', 'my_bookings'], limits: { currency: 'GBP', maxAmountMinor: 20_000, maxTotalMinor: 100_000 } } });
    // The same request again is the same request: done once, counted once.
    const key = id();
    await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': key });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': key })).body).toMatchObject({ status: 'done', already_done: true });
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 2, amountMinor: 10_000 });
  });

  it('works over MCP: the tools it lists are the ones the grant allows, and a call runs for the person', async () => {
    const s = make();
    const g = await ada(s, { actions: ['my_bookings'] });
    const list = (await s.mcp('tools/list', {}, as(g.token))).result as { tools: Array<{ name: string }> };
    expect(list.tools.map((t) => t.name)).toEqual(['my_bookings']);
    expect(((await s.mcp('tools/list', {})).result as { tools: unknown[] }).tools).toEqual([]);
    const call = (await s.mcp('tools/call', { name: 'my_bookings', arguments: {} }, as(g.token))).result as Body;
    expect(call.structuredContent).toEqual({ status: 'done', reference: 'B-1', result: { for: 'Ada' } });
    expect(s.runs[0]!.grant?.id).toBe(g.id);
    const no = (await s.mcp('tools/call', { name: 'book_cabin', arguments: { cabin: 'loch', request_id: id() } }, as(g.token))).result as Body;
    expect(no).toMatchObject({ isError: true, structuredContent: { status: 'refused', reason: 'grant_scope' } });
  });

  it('is never needed for what a signed-in person does themselves, and a token that is not a grant is left to your own sign-in', async () => {
    const s = make();
    expect((await s.rest('my_bookings', {}, { cookie: 'user-bo-7' })).body).toMatchObject({ status: 'done', result: { for: 'Bo' } });
    expect((await s.rest('my_bookings', {}, { authorization: 'Bearer abc.def.ghi' })).status).toBe(401);
    expect(s.runs).toHaveLength(1);
  });
});

describe('a refused grant says where to get a proper one', () => {
  it('names the protected resource metadata (RFC 9728) on invalid_token when the server publishes it, as the MCP authorization specification asks', async () => {
    const META = 'https://cabins.example/.well-known/oauth-protected-resource/api/actions';
    const s = make({ resourceMetadata: META });
    const g = await ada(s, { expiresIn: 120 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 200_000);
    const r = await s.rest('my_bookings', {}, as(g.token));
    vi.useRealTimers();
    expect(r).toMatchObject({ status: 401, body: { reason: 'grant_expired' }, auth: `Bearer error="invalid_token", resource_metadata="${META}"` });
  });
});

describe('what a grant does not allow, it never does', () => {
  it('expired (with a minute of clock skew), or not yet valid', async () => {
    const s = make();
    const g = await ada(s, { expiresIn: 120 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 170_000);
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' });
    vi.setSystemTime(Date.now() + 20_000);
    const r = await s.rest('my_bookings', {}, as(g.token));
    expect(r).toMatchObject({ status: 401, body: { status: 'refused', reason: 'grant_expired' }, auth: 'Bearer error="invalid_token"' });
    vi.useRealTimers();
    const now = Math.floor(Date.now() / 1000);
    const early = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ nbf: now + 3600, exp: now + 7200 }, { actions: ['my_bookings'] }), s.key);
    expect((await s.rest('my_bookings', {}, as(early))).body).toMatchObject({ reason: 'grant_not_yet_valid' });
    expect(s.runs).toHaveLength(1);
  });

  it('revoked between two calls: the next call is refused, on every server that shares the store', async () => {
    const store = memoryStore();
    const one = make({ store });
    // Two servers of one business share the store and the key.
    const both = make({ store, grants: { signingKey: one.key.export({ type: 'pkcs8', format: 'pem' }).toString() } });
    const g = await ada(one);
    expect((await both.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' });
    await one.a.grants.revoke(g.id);
    expect((await both.rest('my_bookings', {}, as(g.token)))).toMatchObject({ status: 401, body: { reason: 'grant_revoked' } });
    expect((await one.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ reason: 'grant_revoked' });
    expect((await one.a.grants.list())[0]).toMatchObject({ id: g.id, revoked: true });
    expect(both.runs).toHaveLength(1);
  });

  it('for another business: another audience, or another namespace in the same store, is refused', async () => {
    const store = memoryStore();
    const a = make({ store, actions: { namespace: 'a' } });
    const pem = a.key.export({ type: 'pkcs8', format: 'pem' }).toString();
    // Even with the same key (the worst case), business B is not the grant's audience.
    const b = make({ store, actions: { namespace: 'b' }, grants: { audience: 'https://inn.example/api/actions', issuer: AUD, signingKey: pem } });
    const g = await ada(a);
    expect((await b.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ reason: 'grant_invalid' });
    expect(b.runs).toHaveLength(0);
    // Revoking in A does nothing to B's grants, and the other way round.
    const gb = await ada(b);
    await a.a.grants.revoke(gb.id);
    expect((await b.rest('my_bookings', {}, as(gb.token))).body).toMatchObject({ status: 'done' });
    expect(await b.a.grants.list()).toHaveLength(1);
  });

  it('altered in any way: another person, more actions, other limits, another algorithm or kind of token', async () => {
    const s = make();
    const g = await ada(s);
    const [h, p, sig] = g.token.split('.') as [string, string, string];
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as Body;
    const forged = (x: Body) => `${h}.${b64({ ...payload, ...x })}.${sig}`;
    for (const t of [forged({ sub: 'user-bo-7' }), forged({ authorization_details: [{ type: GRANT_TYPE, actions: ['book_cabin', 'cancel_booking'] }] }), forged({ exp: (payload.exp as number) + 3600 }), `${h}.${p}.${sig.slice(0, -4)}AAAA`]) {
      expect((await s.rest('my_bookings', {}, as(t))).body).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    }
    expect((await s.rest('my_bookings', {}, as(`${b64({ alg: 'none', typ: 'at+jwt' })}.${p}.x`))).body).toMatchObject({ reason: 'grant_invalid' });
    // The public key as an HMAC secret: the classic confusion of algorithms.
    const hs = `${b64({ alg: 'HS256', typ: 'at+jwt', kid: s.kid })}.${p}`;
    expect((await s.rest('my_bookings', {}, as(`${hs}.${createHmac('sha256', s.a.grants.jwks().keys[0]!.x!).update(hs).digest('base64url')}`))).body).toMatchObject({ reason: 'grant_invalid' });
    // An ID token (typ JWT) of the same issuer is not an access token.
    expect((await s.rest('my_bookings', {}, as(jwt({ alg: 'EdDSA', typ: 'JWT', kid: s.kid }, claims({}, { actions: ['my_bookings'] }), s.key)))).body).toMatchObject({ reason: 'grant_invalid' });
    // Somebody else's key with this key's id.
    expect((await s.rest('my_bookings', {}, as(jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({}, { actions: ['my_bookings'] }), generateKeyPairSync('ed25519').privateKey)))).body).toMatchObject({ reason: 'grant_invalid' });
    expect(s.runs).toHaveLength(0);
  });

  it('for another agent: a grant to a proven agent needs that proof, from that agent', async () => {
    const s = make();
    const g = await ada(s);
    expect((await s.rest('my_bookings', {}, as(g.token, 'perplexity.ai')))).toMatchObject({ status: 403, body: { reason: 'grant_agent' }, auth: 'Bearer error="insufficient_scope"' });
    // The same name, said but not proved.
    expect((await s.rest('my_bookings', {}, { authorization: `Bearer ${g.token}`, 'user-agent': 'chatgpt.com/1' })).body).toMatchObject({ reason: 'grant_agent' });
    expect(s.runs).toHaveLength(0);
  });

  it('a grant to an agent that only says its name is weaker: it cannot buy unless the business turns on the unsafe demonstration switch', async () => {
    const s = make();
    const declared = { name: 'ShopBot', verified: false };
    await expect(ada(s, { agent: declared })).rejects.toThrow(/cannot be allowed to buy/);
    const g = await ada(s, { agent: declared, actions: ['my_bookings', 'cancel_booking'] });
    expect((await s.rest('my_bookings', {}, { authorization: `Bearer ${g.token}` })).body).toMatchObject({ status: 'done' });
    expect((await s.rest('my_bookings', {}, { authorization: `Bearer ${g.token}`, 'user-agent': 'OtherBot/1' })).body).toMatchObject({ reason: 'grant_agent' });
    // A grant an authorisation server minted for a declared agent, with a purchase in it.
    const minted = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ act: { sub: 'ShopBot' } }, { agent_proof: 'none' }), s.key);
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { authorization: `Bearer ${minted}`, 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_unverified_purchase' });
    // No agent_proof at all is the weaker kind too.
    const unsaid = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ act: { sub: 'ShopBot' } }, { agent_proof: undefined }), s.key);
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { authorization: `Bearer ${unsaid}`, 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_unverified_purchase' });
    expect(s.runs).toHaveLength(1);
    // The old name is refused rather than silently ignored or taken: the relaxation is only ever on under its loud name.
    expect(() => make({ grants: { allowDeclaredPurchases: true } as Partial<GrantOptions<User>> })).toThrow(/unsafeAllowUnverifiedAgentPurchases/);
    const allowing = make({ grants: { unsafeAllowUnverifiedAgentPurchases: true } });
    expect(allowing.errors.join()).toMatch(/unsafeAllowUnverifiedAgentPurchases is on/);
    const ok = await ada(allowing, { agent: declared });
    expect((await allowing.rest('book_cabin', { cabin: 'loch' }, { authorization: `Bearer ${ok.token}`, 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect(allowing.runs[0]!.grant).toMatchObject({ agent: 'ShopBot', verified: false });
  });

  it('outside its scope, and never as a person who did not give it', async () => {
    const s = make();
    const g = await ada(s, { actions: ['my_bookings'] });
    expect((await s.rest('cancel_booking', { booking: 'B-1' }, { ...as(g.token), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_scope' });
    // Your own code may not mix a session and a grant either.
    expect(await s.a.call('my_bookings', {}, { via: 'rest', agent: 'chatgpt.com', identity: 'verified', user: USERS['user-bo-7']!, grantToken: g.token })).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    // A person who is not known any more.
    const gone = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ sub: 'user-gone' }, { actions: ['my_bookings'] }), s.key);
    expect((await s.rest('my_bookings', {}, as(gone))).body).toMatchObject({ reason: 'grant_invalid' });
    expect(s.runs).toHaveLength(0);
    await expect(ada(s, { actions: ['refund_everything'] })).rejects.toThrow(/not an action that is offered/);
  });
});

describe('limits, counted atomically in the store', () => {
  it('the most for one call, and the currency', async () => {
    const s = make();
    const g = await ada(s, { limits: { currency: 'GBP', maxAmountMinor: 10_000, maxTotalMinor: 100_000 } });
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(g.token), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
    const eur = await ada(s, { limits: { currency: 'EUR', maxTotalMinor: 100_000 } });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(eur.token), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
  });

  it('the total, under 20 calls at once: exactly as many as it allows', async () => {
    const s = make();
    const g = await ada(s, { limits: { currency: 'GBP', maxTotalMinor: 25_000 } });
    const all = await Promise.all(Array.from({ length: 20 }, () => s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() })));
    expect(all.filter((r) => r.body.status === 'done')).toHaveLength(5);
    expect(all.filter((r) => r.body.reason === 'grant_limit')).toHaveLength(15);
    expect(s.runs).toHaveLength(5);
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 5, amountMinor: 25_000 });
  });

  it('the number of calls, under 20 at once; and one grant\'s count never touches another\'s', async () => {
    const s = make();
    const g = await ada(s, { actions: ['my_bookings'], limits: { maxCalls: 3 } });
    const other = await ada(s, { actions: ['my_bookings'], limits: { maxCalls: 3 } });
    const all = await Promise.all(Array.from({ length: 20 }, () => s.rest('my_bookings', {}, as(g.token))));
    expect(all.filter((r) => r.body.status === 'done')).toHaveLength(3);
    expect(all.filter((r) => r.body.reason === 'grant_limit')).toHaveLength(17);
    expect((await s.rest('my_bookings', {}, as(other.token))).body).toMatchObject({ status: 'done' });
  });

  it('a call that did nothing is given back: refused by your limits, waiting for approval, or NotDone', async () => {
    let wait = true;
    const s = make({ actions: { policy: (q) => (q.terms.amountMinor! > 10_000 && wait ? 'wait' : 'allow') } });
    const g = await ada(s, { limits: { currency: 'GBP', maxAmountMinor: 20_000, maxTotalMinor: 12_000 } });
    const key = id();
    // A grant never skips the business's approval: it waits, and nothing is counted.
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(g.token), 'idempotency-key': key }))).toMatchObject({ status: 202, body: { status: 'waiting' } });
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 0, amountMinor: 0 });
    wait = false;
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(g.token), 'idempotency-key': key })).body).toMatchObject({ status: 'done' });
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 1, amountMinor: 12_000 });
  });
});

describe('fails closed', () => {
  it('a store that cannot answer: nothing runs, also when it fails in the middle of a run of calls', async () => {
    let broken = false;
    const inner = memoryStore();
    const store: Store = { claim: (k, v, s) => (broken && k.startsWith('grant') ? Promise.reject(new Error('store away')) : inner.claim(k, v, s)), swap: (k, f, t, s) => (broken && k.startsWith('grant') ? Promise.reject(new Error('store away')) : inner.swap(k, f, t, s)) };
    const s = make({ store });
    const g = await ada(s);
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' });
    broken = true;
    expect((await s.rest('my_bookings', {}, as(g.token)))).toMatchObject({ status: 503, body: { status: 'unavailable' } });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() })).status).toBe(503);
    expect(s.runs).toHaveLength(1);
    expect(s.errors.join()).toMatch(/store away/);
  });

  it('delegation off: not set up, switched off in the options, or switched off at once for every server', async () => {
    const none = make({ grants: null });
    const s = make();
    const g = await ada(s);
    expect((await none.rest('my_bookings', {}, as(g.token)))).toMatchObject({ status: 401, body: { reason: 'grants_off' } });
    expect(() => none.a.grants.jwks()).toThrow(/not set up/);
    await s.a.grants.disable();
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ reason: 'grants_off' });
    await expect(ada(s)).rejects.toThrow(/off/);
    await s.a.grants.enable();
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' });
    const off = make({ grants: { enabled: false } });
    await expect(ada(off)).rejects.toThrow(/off/);
  });

  it('the business caps what any grant may allow', async () => {
    const s = make({ grants: { most: { currency: 'GBP', maxTotalMinor: 20_000, lifetimeSeconds: 7200 } } });
    await expect(ada(s)).rejects.toThrow(/maxTotalMinor may be at most 20000/);
    await expect(ada(s, { limits: { currency: 'GBP', maxTotalMinor: 20_000 }, expiresIn: 86_400 })).rejects.toThrow(/expiresIn/);
    // A grant minted elsewhere that asks for more is held to the cap.
    const big = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({}, { limits: { currency: 'GBP', max_total_minor: 1_000_000 } }), s.key);
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
    const long = jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ exp: Math.floor(Date.now() / 1000) + 30 * 86_400 }), s.key);
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(long), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_invalid' });
  });
});

describe('an authorisation server the business already runs', () => {
  const ISS = 'https://login.cabins.example';
  const JWKS = `${ISS}/.well-known/jwks.json`;
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'oauth-1', alg: 'ES256', use: 'sig' };
  const minted = (o: Body = {}, d: Body = {}, key: KeyObject = ec.privateKey) => jwt({ alg: 'ES256', typ: 'at+jwt', kid: 'oauth-1' }, claims({ iss: ISS, ...o }, d), key);

  it('mints the same claims; Actions checks them with its JWKS (fetched once, from the address configured), lists and revokes them', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => { asked.push(url); return url === JWKS ? new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'cache-control': 'max-age=600' } }) : new Response('', { status: 404 }); }) as typeof fetch;
    const s = make({ grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
    await expect(ada(s)).rejects.toThrow(/signingKey/);
    const t = minted();
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(t), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(t), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect(asked).toEqual([JWKS]);
    expect(s.runs[0]!.grant).toMatchObject({ issuer: ISS, agent: 'chatgpt.com', verified: true });
    const [listed] = await s.a.grants.list({ user: 'user-ada-42' });
    expect(listed).toMatchObject({ issuer: ISS, agent: 'chatgpt.com', used: { calls: 2, amountMinor: 10_000 } });
    expect(await s.a.grants.list({ user: 'user-bo-7' })).toEqual([]);
    expect(await s.a.grants.revokeAll({ user: USERS['user-ada-42']! })).toBe(1);
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(t), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_revoked' });
    // Not that issuer's key; an issuer not trusted; locations that do not name this business.
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({}, {}, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_invalid' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({ iss: 'https://evil.example' })), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_invalid' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({}, { locations: ['https://inn.example/api'] })), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_invalid' });
    expect(asked.every((u) => u === JWKS)).toBe(true);
  });

  it('RS256 keys of 2048 bits are accepted; a JWKS that cannot be read lets nothing through', async () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keys = { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', alg: 'RS256' }] };
    let up = true;
    const fetcher = (async () => (up ? Response.json(keys) : Promise.reject(new Error('down')))) as unknown as typeof fetch;
    const s = make({ grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
    const t = jwt({ alg: 'RS256', typ: 'at+jwt', kid: 'rsa-1' }, claims({ iss: ISS }, { actions: ['my_bookings'] }), rsa.privateKey);
    expect((await s.rest('my_bookings', {}, as(t))).body).toMatchObject({ status: 'done' });
    up = false;
    const cold = make({ grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
    expect((await cold.rest('my_bookings', {}, as(t)))).toMatchObject({ status: 503, body: { status: 'unavailable' } });
    expect(cold.runs).toHaveLength(0);
  });
});

describe('the record', () => {
  it('onEvent tells the agent and the person apart: the grant id, a hash of the person, the agent and whether it proved who it is', async () => {
    const s = make();
    const g = await ada(s);
    await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() });
    await s.rest('book_cabin', { cabin: 'glen' }, { ...as(g.token, 'perplexity.ai'), 'idempotency-key': id() });
    const [done, refused] = s.events;
    expect(done).toMatchObject({ action: 'book_cabin', via: 'rest', agent: 'chatgpt.com', identity: 'verified', status: 'done', amountMinor: 5000, currency: 'GBP', grant: { id: g.id, agent: 'chatgpt.com', verified: true } });
    expect(done!.grant!.user).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(s.events)).not.toContain('user-ada-42');
    expect(JSON.stringify(s.events)).not.toContain(g.token.split('.')[2]);
    expect(refused).toMatchObject({ status: 'refused', reason: 'grant_agent', agent: 'perplexity.ai' });
    expect(refused!.grant).toBeUndefined();
    const [summary] = await s.a.grants.list();
    expect(summary!.user).toBe(done!.grant!.user);
    expect(JSON.stringify(summary)).not.toContain('user-ada-42');
  });
});

describe('the customer, the business and the stored grant', () => {
  it('a customer revokes their own grant, and only theirs; the business revokes any', async () => {
    const s = make();
    const mine = await ada(s);
    const bos = await ada(s, { user: USERS['user-bo-7']! });
    // Bo, signed in on the business's account page, tries Ada's grant id: nothing changes.
    expect(await s.a.grants.revoke(mine.id, { user: USERS['user-bo-7']! })).toBe(false);
    expect(await s.a.grants.revoke('never-issued-here', { user: USERS['user-bo-7']! })).toBe(false);
    expect((await s.rest('my_bookings', {}, as(mine.token))).body).toMatchObject({ status: 'done' });
    expect(await s.a.grants.revoke(bos.id, { user: 'user-bo-7' })).toBe(true);
    expect((await s.rest('my_bookings', {}, as(bos.token))).body).toMatchObject({ reason: 'grant_revoked' });
    expect((await s.rest('my_bookings', {}, as(mine.token))).body).toMatchObject({ status: 'done' });
    // revokeAll for one person leaves the other's grants alone.
    const again = await ada(s, { user: USERS['user-bo-7']! });
    expect(await s.a.grants.revokeAll({ user: 'user-ada-42' })).toBe(1);
    expect((await s.rest('my_bookings', {}, as(again.token))).body).toMatchObject({ status: 'done' });
    // The business: any grant, also one it has not seen yet.
    expect(await s.a.grants.revoke(again.id)).toBe(true);
    expect((await s.rest('my_bookings', {}, as(again.token))).body).toMatchObject({ reason: 'grant_revoked' });
  });

  it('a token that reuses a grant id cannot widen it: not for another person or agent, no other action, no later end, never above its limits', async () => {
    const s = make();
    const g = await ada(s, { limits: { currency: 'GBP', maxAmountMinor: 6000, maxTotalMinor: 10_000 } });
    const payload = JSON.parse(Buffer.from(g.token.split('.')[1]!, 'base64url').toString()) as Body;
    // Minted with the issuer's own key (the worst case: a mistake or a compromise at the issuer), with the same jti.
    const same = (o: Body, d: Body = {}) => jwt({ alg: 'EdDSA', typ: 'at+jwt', kid: s.kid }, claims({ jti: g.id, exp: payload.exp, ...o }, { actions: ['book_cabin', 'my_bookings'], limits: { currency: 'GBP', max_amount_minor: 6000, max_total_minor: 10_000 }, ...d }), s.key);
    const wider: Array<[string, string]> = [[same({ sub: 'user-bo-7' }), 'chatgpt.com'], [same({ act: { sub: 'perplexity.ai' } }), 'perplexity.ai'], [same({}, { actions: ['book_cabin', 'my_bookings', 'cancel_booking'] }), 'chatgpt.com'], [same({ exp: (payload.exp as number) + 600 }), 'chatgpt.com']];
    for (const [t, agent] of wider) expect((await s.rest('my_bookings', {}, as(t, agent))).body).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    expect(s.runs).toHaveLength(0);
    // Bigger limits in the token: held to the stored ones.
    const big = same({}, { limits: { currency: 'GBP', max_amount_minor: 50_000, max_total_minor: 1_000_000 } });
    expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
    expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(big), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
    expect(s.runs.map((r) => r.grant?.scope.limits)).toEqual([{ currency: 'GBP', maxAmountMinor: 6000, maxTotalMinor: 10_000 }, { currency: 'GBP', maxAmountMinor: 6000, maxTotalMinor: 10_000 }]);
    expect(s.errors.join()).toMatch(/reuses the id of grant/);
  });

  it('the agent never gets the customer\'s session: with a grant, your sign-in is not asked, and the action sees neither cookie nor token', async () => {
    const s = make();
    const g = await ada(s, { actions: ['my_bookings'] });
    // Bo's session cookie on a request that carries Ada's grant: the grant decides, for Ada only.
    const r = await s.rest('my_bookings', {}, { ...as(g.token), cookie: 'user-bo-7' });
    expect(r.body).toMatchObject({ status: 'done', result: { for: 'Ada' } });
    const seen = JSON.stringify(s.runs[0]);
    expect(seen).not.toContain(g.token.split('.')[2]);
    expect(seen).not.toContain('user-bo-7');
    // What the business hands over is a grant, never a session: a token that names the agent and the actions, and nothing to sign in with.
    expect(Object.keys(g).sort()).toEqual(['expiresAt', 'id', 'token']);
  });

  it('every refusal is recorded with the agent\'s identity as proven or only said; a said name is never reported as verified', async () => {
    const s = make();
    const declared = await ada(s, { agent: { name: 'ShopBot', verified: false }, actions: ['my_bookings', 'cancel_booking'] });
    await s.rest('my_bookings', {}, { authorization: `Bearer ${declared.token}`, 'user-agent': 'ShopBot/2' });
    // Somebody claiming to be chatgpt.com by name only, with a grant for the proven chatgpt.com.
    const proven = await ada(s);
    await s.rest('my_bookings', {}, { authorization: `Bearer ${proven.token}`, 'user-agent': 'chatgpt.com/1' });
    expect(s.events[0]).toMatchObject({ status: 'done', agent: 'ShopBot', identity: 'declared', grant: { id: declared.id, agent: 'ShopBot', verified: false } });
    expect(s.events[1]).toMatchObject({ status: 'refused', reason: 'grant_agent', identity: 'declared' });
    expect(s.events.some((e) => e.identity === 'verified')).toBe(false);
  });
});

describe('after a restart (a store on disk)', () => {
  it('revocations, counts, the off switch and request ids are all still there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-grants-'));
    const dbs: DatabaseSync[] = [];
    const open = () => { const d = new DatabaseSync(join(dir, 'grants.db')); dbs.push(d); return sqliteStore(d); };
    try {
      const first = make({ store: open() });
      const pem = first.key.export({ type: 'pkcs8', format: 'pem' }).toString();
      const kept = await ada(first, { limits: { currency: 'GBP', maxTotalMinor: 10_000 } });
      const gone = await ada(first);
      const key = id();
      expect((await first.rest('book_cabin', { cabin: 'loch' }, { ...as(kept.token), 'idempotency-key': key })).body).toMatchObject({ status: 'done' });
      await first.a.grants.revoke(gone.id);
      // The process ends; another starts on the same file.
      const second = make({ store: open(), grants: { signingKey: pem } });
      expect((await second.rest('my_bookings', {}, as(gone.token))).body).toMatchObject({ reason: 'grant_revoked' });
      expect((await second.rest('book_cabin', { cabin: 'loch' }, { ...as(kept.token), 'idempotency-key': key })).body).toMatchObject({ status: 'done', already_done: true });
      expect((await second.rest('book_cabin', { cabin: 'loch' }, { ...as(kept.token), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
      expect((await second.rest('book_cabin', { cabin: 'loch' }, { ...as(kept.token), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_limit' });
      expect((await second.a.grants.list()).find((x) => x.id === kept.id)!.used).toEqual({ calls: 2, amountMinor: 10_000 });
      await second.a.grants.disable();
      const third = make({ store: open(), grants: { signingKey: pem } });
      expect((await third.rest('my_bookings', {}, as(kept.token))).body).toMatchObject({ reason: 'grants_off' });
      expect(first.runs.length + second.runs.length + third.runs.length).toBe(2);
    } finally { for (const d of dbs) d.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
  }, 30_000); // Real files on disk, several stores in turn: correct but slow on a busy machine (timed out at the 5 s default on 22 Dec under load). Assertions unchanged.
});

describe('discovery (RFC 9728)', () => {
  it('protected resource metadata names the authorisation server and the grant type, at the well-known address for the resource', async () => {
    const m = protectedResourceMetadata({ resource: AUD, authorizationServers: ['https://login.cabins.example'], resourceName: 'Loch Cabins' });
    expect(m.path).toBe('/.well-known/oauth-protected-resource/api/actions');
    expect(m.url).toBe('https://cabins.example/.well-known/oauth-protected-resource/api/actions');
    const r = m.GET();
    expect(r.headers.get('content-type')).toBe('application/json');
    expect(await r.json()).toEqual({ resource: AUD, authorization_servers: ['https://login.cabins.example'], bearer_methods_supported: ['header'], authorization_details_types_supported: [GRANT_TYPE], resource_name: 'Loch Cabins' });
    expect(protectedResourceMetadata({ resource: 'https://cabins.example', authorizationServers: ['https://cabins.example'] }).path).toBe('/.well-known/oauth-protected-resource');
    expect(() => protectedResourceMetadata({ resource: 'http://cabins.example/api', authorizationServers: ['https://a.example'] })).toThrow(/https/);
    expect(() => protectedResourceMetadata({ resource: AUD, authorizationServers: [] })).toThrow(/at least one/);
    expect(() => protectedResourceMetadata({ resource: `${AUD}?x=1`, authorizationServers: ['https://a.example'] })).toThrow(/query/);
  });
});
