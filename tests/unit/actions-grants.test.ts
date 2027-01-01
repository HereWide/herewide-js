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
  // Until 24 December 2026 a permission this server gave itself was let in for a minute after its end, as if its own clock could differ from itself. The
  // judge of labs/baseline found it: "a token lasts fifteen minutes at most" was sixteen. The minute is for a sign-in server you trust (tested with it, below).
  it('expired, or not yet valid: a permission this server gave ends when it says, to the second', async () => {
    const s = make();
    const g = await ada(s, { expiresIn: 120 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 110_000);
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' });
    vi.setSystemTime(Date.now() + 15_000);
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

  // The second reader of the review of 24 December (afternoon): a token of a sign-in server you trust that is renewed without saying when its permission ends
  // began the customer's limits from nothing once the first token's record had run out. One call was allowed; three were made.
  it('has a minute for its clock; and a permission whose renewed tokens do not say when it ends never starts its limits again', async () => {
    const fetcher = (async (url: string) => (url === JWKS ? new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'cache-control': 'max-age=600' } }) : new Response('', { status: 404 }))) as typeof fetch;
    const s = make({ grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
    const real = Date.now.bind(Date); let shift = 0; vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    try {
      const at = () => Math.floor(Date.now() / 1000), one = { max_calls: 1, currency: 'GBP', max_total_minor: 100_000 };
      // Half a minute after its end by this server's clock, the other server's clock may still be before it; a minute and a half after, it is not.
      const late = minted({ jti: 'g-late', iat: at() - 600, exp: at() - 30 }, { actions: ['my_bookings'] });
      expect((await s.rest('my_bookings', {}, as(late))).body).toMatchObject({ status: 'done' });
      expect((await s.rest('my_bookings', {}, as(minted({ jti: 'g-later', iat: at() - 600, exp: at() - 90 }, { actions: ['my_bookings'] })))).body).toMatchObject({ reason: 'grant_expired' });
      // One call was allowed. The first token is used once; its renewal ends later and says nothing of the permission's own end: refused, and why is said.
      const first = minted({ jti: 'g-renewed', exp: at() + 600 }, { limits: one });
      expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(first), 'idempotency-key': id() })).body).toMatchObject({ status: 'done' });
      shift = 300_000;
      expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(minted({ jti: 'g-renewed', exp: at() + 600 }, { limits: one })), 'idempotency-key': id() })).body).toMatchObject({ reason: 'grant_invalid' });
      expect(s.errors.join('\n')).toMatch(/must carry grant_end/);
      // Long after the first token's record has run out, the same permission is still not begun from nothing.
      for (const minutes of [18, 40, 600]) { shift = minutes * 60_000; expect((await s.rest('book_cabin', { cabin: 'glen' }, { ...as(minted({ jti: 'g-renewed', exp: at() + 600 }, { limits: one })), 'idempotency-key': id() })).body, `${minutes} minutes`).toMatchObject({ reason: 'grant_invalid' }); }
      expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(1);
      // With grant_end, as the documentation asks, the renewal is the same permission: its one call is used up, and nothing begins again.
      shift = 0;
      const end = at() + 86_400, ok = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-ends', exp: at() + 600, grant_end: end }, { limits: one })), 'idempotency-key': id() });
      expect((await ok('loch')).body).toMatchObject({ status: 'done' }); shift = 900_000; expect((await ok('glen')).body).toMatchObject({ reason: 'grant_limit' });
    } finally { vi.restoreAllMocks(); }
  });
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
  // The fifth look of 24 December 2026 (two readers, each checked by a second): three ways in which a permission that was stopped, used up or lost
  // could act again. None needed more than one slow or lost store entry, and the first needed nothing at all.
  const fetcher = (async (url: string) => (url === JWKS ? new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'cache-control': 'max-age=600' } }) : new Response('', { status: 404 }))) as typeof fetch;
  /** A store whose entries can be lost one kind at a time. */
  const lossy = () => {
    const m = memoryStore(), now = new Map<string, string>();
    const store: Store = { claim: async (k, v, x) => { const r = await m.claim(k, v, x); now.set(k, r ?? v); return r; }, swap: async (k, f2, to, x) => { const ok = await m.swap(k, f2, to, x); if (ok) { if (to === null) now.delete(k); else now.set(k, to); } return ok; } };
    return { m, store, lose: async (which: RegExp) => { let n = 0; for (const [k, v] of [...now]) if (which.test(k) && (await store.swap(k, v, null, 0))) n += 1; return n; } };
  };
  it('G1 a permission of a sign-in server you trust stays on the customer\'s list until the permission ends, not until its first short token does: "stop everything" stops it', async () => {
    const s = make({ grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
    const real = Date.now.bind(Date); let shift = 0; vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    try {
      const at = () => Math.floor(Date.now() / 1000), end = at() + 86_400;
      const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-listed', exp: at() + 900, grant_end: end })), 'idempotency-key': id() });
      expect((await book('loch')).body).toMatchObject({ status: 'done' });
      for (const minutes of [14, 28, 56]) { shift = minutes * 60_000; expect((await book('loch')).body, `${minutes} minutes: a renewed token`).toMatchObject({ status: 'done' }); expect(await s.a.grants.list({ user: USERS['user-ada-42']! }), `listed at ${minutes} minutes`).toHaveLength(1); }
      expect(await s.a.grants.revokeAll({ user: USERS['user-ada-42']! }), 'stop everything').toBe(1);
      expect((await book('glen')).body).toMatchObject({ reason: 'grant_revoked' }); expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(4);
    } finally { vi.restoreAllMocks(); }
  });
  it('G2 a trusted server\'s permission whose record the store lost does not begin again with nothing used, with grant_end or without, used up or stopped', async () => {
    for (const how of ['used up', 'stopped'] as const) {
      const a = lossy(), s = make({ store: a.store, grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher } });
      const at = () => Math.floor(Date.now() / 1000), jti = `g-lost-${how.replace(' ', '-')}`;
      const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 86_400 }, { limits: { max_calls: 1, currency: 'GBP', max_total_minor: 100_000 } })), 'idempotency-key': id() });
      expect((await book('loch')).body).toMatchObject({ status: 'done' });
      if (how === 'stopped') expect(await s.a.grants.revoke(jti)).toBe(true);
      expect((await book('glen')).body, 'before the loss').toMatchObject({ reason: how === 'stopped' ? 'grant_revoked' : 'grant_limit' });
      expect(await a.lose(/^grant\|/), 'the record of the permission').toBe(1);
      for (let i = 0; i < 3; i += 1) expect((await book('glen')).body, `${how}, after the loss, call ${i + 1}`).toMatchObject({ reason: 'grant_invalid' });
      expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(1); expect(s.errors.join('\n')).toMatch(/its record is gone from the store/);
    }
  });
  it('G3 a permission issued here whose record was lost is never active again, not for the moment it takes to clear up: a slow or failing store call lets nobody in', async () => {
    for (const how of ['the next store call fails', 'the next store call is slow and a second server is asked meanwhile'] as const) {
      const a = lossy(); let trouble = false;
      const store: Store = { claim: a.store.claim, swap: async (k, f2, to, x) => { if (trouble && k.startsWith('grant|')) { if (how.startsWith('the next store call fails')) throw new Error('blip'); await new Promise((r) => setTimeout(r, 150)); } return a.store.swap(k, f2, to, x); } };
      const one = make({ store }), g = await one.a.grants.issue({ user: USERS['user-ada-42']!, agent: 'chatgpt.com', actions: ['book_cabin'], limits: { currency: 'GBP', maxAmountMinor: 20_000, maxCalls: 1 }, expiresIn: 3600 });
      const book = (s: typeof one, cabin: string) => s.rest('book_cabin', { cabin }, { ...as(g.token), 'idempotency-key': id() });
      expect((await book(one, 'loch')).body).toMatchObject({ status: 'done' }); expect(await one.a.grants.revoke(g.id)).toBe(true);
      expect(await a.lose(/^grant\|/)).toBe(1); trouble = true;
      const answers = await Promise.all([book(one, 'glen'), new Promise((r) => setTimeout(r, 40)).then(() => book(one, 'glen')), new Promise((r) => setTimeout(r, 80)).then(() => book(one, 'glen'))]); trouble = false;
      for (const x of answers) expect(x.body, how).not.toMatchObject({ status: 'done' });
      expect((await book(one, 'glen')).body, `${how}: and afterwards`).toMatchObject({ reason: 'grant_invalid' }); expect(one.runs.filter((r) => r.input.cabin !== undefined), how).toHaveLength(1);
    }
  });

  // The eleventh look of 24 December 2026 (evening; two readers, each checked by a second). Everything that is remembered of a permission was kept for
  // as long as a grant may last here (thirty days unless you say otherwise), while a sign-in server you trust could say that its permission ends much
  // later, or go on renewing one id without saying when it ends. So with nothing lost from the store: a permission the customer had stopped acted
  // again a month later, one that had used all it was allowed began again from nothing, and one of ninety days fell off the customer's list while
  // it still worked.
  const trusting = (most: { lifetimeSeconds?: number } = {}, store?: Store) => make({ ...(store ? { store } : {}), grants: { signingKey: undefined, trust: [{ issuer: ISS, jwksUri: JWKS }], fetch: fetcher, most } });
  const DAY_MS = 86_400_000;
  const clock = () => { const real = Date.now.bind(Date); const c = { shift: 0 }; vi.spyOn(Date, 'now').mockImplementation(() => real() + c.shift); return c; };
  it('L1 a permission of a sign-in server you trust may last no longer than any grant may here: one that says it ends later is refused, and your log says what to do', async () => {
    const s = trusting(), at = () => Math.floor(Date.now() / 1000);
    const book = (m: typeof s, days: number) => m.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({ jti: `g-long-${days}`, exp: at() + 900, grant_end: at() + days * 86_400 })), 'idempotency-key': id() });
    expect((await book(s, 90)).body).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    expect(s.errors.join('\n')).toMatch(/ends in 90 days \(grant_end\), which is longer than grants\.most\.lifetimeSeconds allows \(30 days\)/);
    expect((await book(s, 30)).body, 'as long as a grant may last here').toMatchObject({ status: 'done' });
    expect(s.runs).toHaveLength(1);
    const long = trusting({ lifetimeSeconds: 90 * 86_400 });
    expect((await book(long, 90)).body, 'the business allows ninety days').toMatchObject({ status: 'done' });
    expect((await book(long, 91)).body, 'a day more than that').toMatchObject({ status: 'refused', reason: 'grant_invalid' });
  });
  it('L2 a stopped permission of a sign-in server you trust stays stopped for as long as its tokens keep coming: a month, three months and a year later, with grant_end and without', async () => {
    for (const how of ['with grant_end', 'without grant_end'] as const) {
      const s = trusting({ lifetimeSeconds: 90 * 86_400 }), c = clock();
      try {
        const at = () => Math.floor(Date.now() / 1000), first = at() + 90 * 86_400, jti = how === 'with grant_end' ? 'g-stopped-ends' : 'g-stopped-open';
        // The sign-in server goes on renewing the same id: with the end it first said for as long as that lies ahead, and with a later one after it.
        const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti, exp: at() + 3600, ...(how === 'with grant_end' ? { grant_end: Math.max(first, at() + 3600) } : {}) })), 'idempotency-key': id() });
        expect((await book('loch')).body, how).toMatchObject({ status: 'done' });
        c.shift = DAY_MS; expect(await s.a.grants.revoke(jti), 'the customer stops it on the second day').toBe(true);
        for (const day of [1, 2, 29, 30, 32, 60, 89, 91, 95, 200, 400]) {
          c.shift = day * DAY_MS + 7_200_000;
          const b = (await book('glen')).body;
          expect(b, `${how}, day ${day}`).toMatchObject({ status: 'refused' }); expect(['grant_revoked', 'grant_invalid'], `${how}, day ${day}: ${String(b.reason)}`).toContain(b.reason);
        }
        expect(s.runs.filter((r) => r.input.cabin !== undefined), how).toHaveLength(1);
      } finally { vi.restoreAllMocks(); }
    }
  });
  it('L3 a permission that has used all it was allowed does not begin again when the sign-in server renews the same id a month later without saying when it ends', async () => {
    const s = trusting(), c = clock();
    try {
      const at = () => Math.floor(Date.now() / 1000), one = { max_calls: 1, currency: 'GBP', max_total_minor: 100_000 };
      const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-one-call', exp: at() + 3600 }, { limits: one })), 'idempotency-key': id() });
      expect((await book('loch')).body).toMatchObject({ status: 'done' });
      for (const hours of [2, 26, 32 * 24, 100 * 24, 500 * 24]) { c.shift = hours * 3_600_000; expect((await book('glen')).body, `${hours} hours later`).toMatchObject({ status: 'refused', reason: 'grant_invalid' }); }
      expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(1);
    } finally { vi.restoreAllMocks(); }
  });
  it('L4 a long permission of a sign-in server you trust stays on the customer\'s list for as long as it works, and "stop everything" stops it', async () => {
    const s = trusting({ lifetimeSeconds: 90 * 86_400 }), c = clock();
    try {
      const at = () => Math.floor(Date.now() / 1000), end = at() + 90 * 86_400;
      const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-ninety', exp: at() + 3600, grant_end: end })), 'idempotency-key': id() });
      for (const day of [0, 15, 32, 60, 88]) {
        c.shift = day * DAY_MS;
        expect((await book('loch')).body, `day ${day}`).toMatchObject({ status: 'done' });
        expect(await s.a.grants.list({ user: USERS['user-ada-42']! }), `listed on day ${day}`).toHaveLength(1);
      }
      expect(await s.a.grants.revokeAll({ user: USERS['user-ada-42']! }), 'stop everything, on day 88').toBe(1);
      expect((await book('glen')).body).toMatchObject({ status: 'refused', reason: 'grant_revoked' });
      expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(5);
    } finally { vi.restoreAllMocks(); }
  });
  it('L5 a customer who names a permission that is not theirs is answered false and has ended nothing: its owner uses it for the first time afterwards', async () => {
    const s = trusting(), at = () => Math.floor(Date.now() / 1000);
    expect(await s.a.grants.revoke('g-adas-own', { user: USERS['user-bo-7']! }), 'Bo names an id this business has not seen').toBe(false);
    const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-adas-own', exp: at() + 900, grant_end: at() + 86_400 })), 'idempotency-key': id() });
    expect((await book('loch')).body, 'Ada, whose it is').toMatchObject({ status: 'done' });
    expect(await s.a.grants.revoke('g-adas-own', { user: USERS['user-bo-7']! }), 'Bo again, now that it is listed as Ada\'s').toBe(false);
    expect((await book('glen')).body).toMatchObject({ status: 'done' });
    expect(await s.a.grants.revoke('g-adas-own', { user: USERS['user-ada-42']! }), 'Ada herself').toBe(true);
    expect((await book('glen')).body).toMatchObject({ status: 'refused', reason: 'grant_revoked' });
    expect(s.errors.join('\n')).not.toMatch(/its record is gone/);
  });
  it('L6 the note that a permission was seen is written at its next use when its first write failed: its record lost later, it does not begin again with nothing used', async () => {
    const a = lossy(); let fail = 1;
    const store: Store = { claim: async (k, v, x) => { if (k.startsWith('grant-seen|') && fail > 0) { fail -= 1; throw new Error('blip'); } return a.store.claim(k, v, x); }, swap: a.store.swap };
    const s = trusting({}, store), at = () => Math.floor(Date.now() / 1000), two = { max_calls: 2, currency: 'GBP', max_total_minor: 100_000 };
    const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti: 'g-note-late', exp: at() + 900, grant_end: at() + 86_400 }, { limits: two })), 'idempotency-key': id() });
    expect((await book('loch')).body, 'the store failed at the note').toMatchObject({ status: 'unavailable' });
    expect((await book('loch')).body).toMatchObject({ status: 'done' }); expect((await book('loch')).body).toMatchObject({ status: 'done' });
    expect((await book('glen')).body, 'two were allowed').toMatchObject({ reason: 'grant_limit' });
    expect(await a.lose(/^grant\|/), 'the record of the permission').toBe(1);
    for (let i = 0; i < 3; i += 1) expect((await book('glen')).body, `after the loss, call ${i + 1}`).toMatchObject({ status: 'refused', reason: 'grant_invalid' });
    expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(2);
  });
  // My own first correction of L6 (the note written at every use) made two first uses at one moment refuse each other: the one that made the record
  // met the note the other had just written, and took its own record for a lost one. The reader's race program showed it within minutes
  // (304 of 600 refused). The note now holds the value of the record it was written for.
  it('L7 two first uses of one permission at the same moment are both let in, on a slow store, and a record lost afterwards is still refused', async () => {
    for (let round = 0; round < 16; round += 1) {
      const a = lossy();
      const wait = (k: string) => (k.startsWith('grant') ? new Promise((r) => setTimeout(r, Math.random() * 4)) : Promise.resolve());
      const slow: Store = { claim: async (k, v, x) => { await wait(k); return a.store.claim(k, v, x); }, swap: async (k, f2, to, x) => { await wait(k); return a.store.swap(k, f2, to, x); } };
      const s = trusting({}, slow), at = () => Math.floor(Date.now() / 1000), jti = `g-two-first-${round}`;
      const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 86_400 })), 'idempotency-key': id() });
      const both = await Promise.all([book('loch'), book('glen')]);
      for (const b of both) expect(b.body, `round ${round}`).toMatchObject({ status: 'done' });
      if (round % 8 === 0) { expect(await a.lose(/^grant\|/)).toBe(1); expect((await book('loch')).body, 'its record lost afterwards').toMatchObject({ status: 'refused', reason: 'grant_invalid' }); }
    }
  }, 30_000);

  // The reader of the corrections above (the twelfth look, the same evening): the note was read only by the call that made a record. A call that
  // made one over a record that was lost, or had run out, and then could not read the note or could not mark what it had made, left a fresh
  // record behind, and the next call found that record and asked nothing: a permission the customer had stopped booked again. One store answer
  // that failed was enough, or two requests at one moment with one slow answer.
  const HISTORIES = ['its record was lost', 'a month passed and nothing was lost'] as const;
  it('L8 a stopped permission whose record is gone does not act again when one store answer fails at the next request', async () => {
    for (const history of HISTORIES) for (const fault of ['the note cannot be read', 'the record cannot be marked lost', 'the answer to making the record is lost'] as const) {
      const a = lossy(); let armed = false, hit = 0;
      const store: Store = {
        claim: async (k, v, x) => {
          if (armed && fault === 'the note cannot be read' && k.startsWith('grant-seen|') && (hit += 1) === 1) throw new Error('blip');
          const r = await a.store.claim(k, v, x);
          if (armed && fault === 'the answer to making the record is lost' && k.startsWith('grant|') && r === null && (hit += 1) === 1) throw new Error('blip');
          return r;
        },
        swap: async (k, f2, to, x) => { if (armed && fault === 'the record cannot be marked lost' && k.startsWith('grant|') && to !== null && to.includes('"lost"') && (hit += 1) === 1) throw new Error('blip'); return a.store.swap(k, f2, to, x); },
      };
      const s = trusting({}, store), c = clock();
      try {
        const at = () => Math.floor(Date.now() / 1000), jti = `g-again-${history.length}-${fault.length}`, what = `${history}; ${fault}`;
        const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 20 * 86_400 })), 'idempotency-key': id() });
        expect((await book('loch')).body, what).toMatchObject({ status: 'done' });
        expect(await s.a.grants.revoke(jti), what).toBe(true);
        if (history === 'its record was lost') expect(await a.lose(/^grant\|/), what).toBe(1); else c.shift = 32 * DAY_MS;
        armed = true;
        for (let i = 0; i < 4; i += 1) { const b = (await book('glen')).body; expect(b.status, `${what}, call ${i + 1}: ${JSON.stringify(b).slice(0, 160)}`).not.toBe('done'); }
        expect(hit, `${what}: the fault was met`).toBeGreaterThan(0);
        expect(s.runs.filter((r) => r.input.cabin !== undefined), what).toHaveLength(1);
      } finally { vi.restoreAllMocks(); }
    }
  });
  // The reader of the last corrections (the thirteenth look): the list of permissions was kept for the limit of the day and a day, and a token of
  // this server's own was held to today's limit each time it came. An owner who lowered the limit ended permissions given by issue() (silently),
  // and lost the list while permissions from a sign-in went on working: a customer saw nothing on their page and could stop nothing.
  it('L10 a permission given here keeps working, stays on the customer\'s list and can be stopped by them after the owner lowered the longest a grant may last', async () => {
    const store = memoryStore(), signingKey = grantKey().privateKey, c = clock();
    try {
      const first = make({ store, grants: { signingKey } }), ada = USERS['user-ada-42']!, bo = USERS['user-bo-7']!;
      const g = await first.a.grants.issue({ user: ada, agent: 'chatgpt.com', actions: ['book_cabin'], limits: { currency: 'GBP', maxAmountMinor: 20_000 }, expiresIn: 20 * 86_400 });
      const book = (s: typeof first, cabin: string) => s.rest('book_cabin', { cabin }, { ...as(g.token), 'idempotency-key': id() });
      expect((await book(first, 'loch')).body).toMatchObject({ status: 'done' });
      const lower = make({ store, grants: { signingKey, most: { lifetimeSeconds: 86_400 } } });
      expect((await book(lower, 'loch')).body, 'after a restart with a limit of one day').toMatchObject({ status: 'done' });
      // Somebody else is given a permission, which writes the list anew; then days pass.
      await lower.a.grants.issue({ user: bo, agent: 'chatgpt.com', actions: ['book_cabin'], limits: { currency: 'GBP', maxAmountMinor: 20_000 }, expiresIn: 3600 });
      for (const day of [1, 3, 10, 19]) {
        c.shift = day * DAY_MS;
        expect((await book(lower, 'loch')).body, `day ${day}`).toMatchObject({ status: 'done' });
        expect((await lower.a.grants.list({ user: ada })).filter((x) => !x.revoked), `listed on day ${day}`).toHaveLength(1);
      }
      expect(await lower.a.grants.revoke(g.id, { user: ada }), 'the customer stops it on day 19').toBe(true);
      expect((await book(lower, 'glen')).body).toMatchObject({ status: 'refused', reason: 'grant_revoked' });
      expect(lower.errors.join('\n')).not.toMatch(/grant_end|lifetimeSeconds/);
    } finally { vi.restoreAllMocks(); }
  });
  // A stop of a permission that had not been used here yet: its note could not be written, which was only logged. When the stop's own record
  // had run out a month later, nothing was left to say that it had been stopped.
  it('L11 a stop is noted or it fails: a permission stopped before its first use does not begin a month later because one store answer failed', async () => {
    for (const fails of [1, 3] as const) {
      const a = lossy(); let left = fails;
      const store: Store = { claim: async (k, v, x) => { if (k.startsWith('grant-seen|') && left > 0) { left -= 1; throw new Error('blip'); } return a.store.claim(k, v, x); }, swap: a.store.swap };
      const s = trusting({}, store), c = clock();
      try {
        const at = () => Math.floor(Date.now() / 1000), jti = `g-early-${fails}`;
        const book = () => s.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 20 * 86_400 })), 'idempotency-key': id() });
        if (fails === 3) { await expect(s.a.grants.revoke(jti), 'the store fails three times: the stop says that it failed').rejects.toThrow('blip'); expect(await s.a.grants.revoke(jti), 'and works when it is tried again').toBe(true); }
        else expect(await s.a.grants.revoke(jti), 'the store fails once: tried again').toBe(true);
        for (const day of [0, 1, 29, 31, 33, 60]) { c.shift = day * DAY_MS; expect((await book()).body, `${fails} failures, day ${day}`).toMatchObject({ status: 'refused' }); }
        expect(s.runs.filter((r) => r.input.cabin !== undefined)).toHaveLength(0);
      } finally { vi.restoreAllMocks(); }
    }
  });
  // The sixteenth look (25 December 2026): "stop everything" wrote "stopped" over "lost", and the customer's page then said "Not used yet. Stopped."
  // of a permission that had been used.
  it('L12 "stop everything" keeps what is lost shown as lost, also a second time, and still writes the note that keeps it stopped', async () => {
    const a = lossy(), s = trusting({}, a.store), jti = 'g-lost-then-stopped', at = () => Math.floor(Date.now() / 1000);
    const book = () => s.rest('book_cabin', { cabin: 'loch' }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 86_400 })), 'idempotency-key': id() });
    expect((await book()).body).toMatchObject({ status: 'done' });
    expect(await a.lose(/^grant\|/)).toBe(1); expect(await a.lose(/^grant-seen\|/)).toBe(1);
    expect((await s.a.grants.list())[0]).toMatchObject({ lost: true, revoked: true });
    for (const n of [1, 2]) { expect(await s.a.grants.revokeAll({ user: USERS['user-ada-42']! })).toBe(0); expect((await s.a.grants.list())[0], `time ${n}`).toMatchObject({ lost: true, revoked: true }); }
    expect(await a.lose(/^grant-seen\|/), 'the note was written').toBe(1);
    expect((await book()).body).toMatchObject({ status: 'refused' }); expect(s.runs).toHaveLength(1);
  });
  it('L9 nor when two requests come at one moment and the store is slow to answer the first; and one that used all it was allowed does not begin again that way', async () => {
    for (const history of HISTORIES) for (const state of ['stopped', 'used up'] as const) {
      const a = lossy(); let slow = false;
      const store: Store = { claim: async (k, v, x) => { if (slow && k.startsWith('grant-seen|')) { slow = false; await new Promise((r) => setTimeout(r, 150)); } return a.store.claim(k, v, x); }, swap: a.store.swap };
      const s = trusting({}, store), c = clock();
      try {
        const at = () => Math.floor(Date.now() / 1000), jti = `g-two-${history.length}-${state.length}`, what = `${history}; ${state}`;
        const book = (cabin: string) => s.rest('book_cabin', { cabin }, { ...as(minted({ jti, exp: at() + 900, grant_end: at() + 20 * 86_400 }, { limits: { max_calls: 1, currency: 'GBP', max_total_minor: 100_000 } })), 'idempotency-key': id() });
        expect((await book('loch')).body, what).toMatchObject({ status: 'done' });
        if (state === 'stopped') expect(await s.a.grants.revoke(jti), what).toBe(true);
        if (history === 'its record was lost') expect(await a.lose(/^grant\|/), what).toBe(1); else c.shift = 32 * DAY_MS;
        slow = true;
        const both = await Promise.all([book('glen'), new Promise((r) => setTimeout(r, 30)).then(() => book('glen'))]);
        for (const b of both) expect(b.body.status, `${what}: ${JSON.stringify(b.body).slice(0, 160)}`).not.toBe('done');
        expect((await book('glen')).body, `${what}: afterwards`).toMatchObject({ status: 'refused' });
        expect(s.runs.filter((r) => r.input.cabin !== undefined), what).toHaveLength(1);
      } finally { vi.restoreAllMocks(); }
    }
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

describe('what HereWide is told about permissions', () => {
  const told = (o: { answer?: () => Response } = {}) => {
    const seen: Array<{ path: string; body: Body }> = [];
    const s = make({ actions: { standalone: false, projectKey: `pk_${'a'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: (async (u: string, i: RequestInit) => { seen.push({ path: new URL(u).pathname, body: JSON.parse(String(i.body)) as Body }); return (o.answer ?? (() => Response.json({ counted: true })))(); }) as typeof fetch } });
    return { ...s, seen };
  };
  it('that one was given or withdrawn, with the assistant\'s name: once each, and never whose', async () => {
    const s = told(); const g = await ada(s);
    await s.a.grants.revoke(g.id); await s.a.grants.revoke(g.id); await s.a.grants.revoke('never-issued-here');
    await expect.poll(() => s.seen.length).toBe(2); await new Promise((r) => setTimeout(r, 30));
    expect(s.seen).toEqual(['allowed', 'withdrawn'].map((kind) => ({ path: '/v1/agent-actions/access', body: { project_key: `pk_${'a'.repeat(24)}`, kind, name: 'chatgpt.com' } })));
    expect(s.errors).toEqual([]);
  });

  it('and nothing depends on it: away, or older than this, a permission is given and withdrawn all the same', async () => {
    const away = told({ answer: () => { throw new Error('down'); } }), older = told({ answer: () => new Response('{}', { status: 404 }) });
    for (const s of [away, older]) { const g = await ada(s); expect(await s.a.grants.revoke(g.id)).toBe(true); await expect.poll(() => s.seen.length).toBe(2); }
    await expect.poll(() => away.errors.length).toBe(2); expect(older.errors).toEqual([]);
    const alone = make({ actions: { fetch: (() => { throw new Error('nothing leaves the server'); }) as unknown as typeof fetch } }); await alone.a.grants.revoke((await ada(alone)).id); expect(alone.errors).toEqual([]);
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

describe('the same thing asked again under a new id (an answer that was lost, a new conversation)', () => {
  const book = (s: Made, token: string, more: Body = {}) => s.mcp('tools/call', { name: 'book_cabin', arguments: { cabin: 'loch', request_id: id(), ...more } }, as(token)).then((r) => (r.result as { structuredContent: Body }).structuredContent);
  it('over MCP it is not carried out twice and counts once against the limits; "another" is a second order', async () => {
    const s = make(); const g = await ada(s, { limits: { currency: 'GBP', maxAmountMinor: 20_000, maxTotalMinor: 12_000 } });
    expect(await book(s, g.token)).toMatchObject({ status: 'done', reference: 'B-1' });
    const lost = await book(s, g.token); expect(lost).toMatchObject({ status: 'refused', reason: 'asked_before', earlier: { reference: 'B-1' } }); expect(String(lost.message)).toContain('"another": true'); expect(s.runs).toHaveLength(1);
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 1, amountMinor: 5000 });
    expect(await book(s, g.token, { another: true })).toMatchObject({ status: 'done', reference: 'B-2' }); expect(s.runs).toHaveLength(2); expect(s.runs[1]!.input, 'the word is never part of what your code is given').toEqual({ cabin: 'loch' });
    expect(await book(s, g.token, { another: true }), '5,000 three times is more than 12,000').toMatchObject({ reason: 'grant_limit' });
    expect((await s.a.grants.list())[0]!.used).toEqual({ calls: 2, amountMinor: 10_000 });
    const tools = ((await s.mcp('tools/list', {}, as(g.token))).result as { tools: Array<{ name: string; inputSchema: { properties: Body } }> }).tools;
    expect(tools.find((t) => t.name === 'book_cabin')!.inputSchema.properties).toHaveProperty('another'); expect(tools.find((t) => t.name === 'my_bookings')!.inputSchema.properties).not.toHaveProperty('another');
  });
  it('a program over REST keeps its ids: there the id alone says what is the same', async () => {
    const s = make(); const g = await ada(s);
    for (const n of [1, 2]) expect((await s.rest('book_cabin', { cabin: 'loch' }, { ...as(g.token), 'idempotency-key': id() })).body).toMatchObject({ status: 'done', reference: `B-${n}` });
  });
  // Changed on 24 December 2026 after the sixth look of the independent review (P1): a second permission of the same person for the same assistant used to
  // book the same thing again without a word. A lost renewal is enough to get one. It is told nothing of the first, as before, and now nothing is done
  // either until the person says so. Another assistant of the same person is another matter: it knows only its own requests, and is told nothing.
  it('is each permission\'s own: another permission of the same person for the same assistant is told nothing of it, and books nothing unasked', async () => {
    const s = make(); const one = await ada(s), two = await ada(s), claude = await ada(s, { agent: 'claude.ai' });
    expect(await book(s, one.token)).toMatchObject({ status: 'done', reference: 'B-1' });
    const other = await book(s, two.token); expect(other).toMatchObject({ status: 'refused', reason: 'asked_under_earlier_permission' }); expect(JSON.stringify(other)).not.toContain('B-1'); expect(s.runs).toHaveLength(1);
    expect(await book(s, two.token, { another: true })).toMatchObject({ status: 'done', reference: 'B-2' });
    const third = await s.mcp('tools/call', { name: 'book_cabin', arguments: { cabin: 'loch', request_id: id() } }, as(claude.token, 'claude.ai')).then((r) => (r.result as { structuredContent: Body }).structuredContent);
    expect(third).toMatchObject({ status: 'done', reference: 'B-3' }); expect(JSON.stringify(third)).not.toMatch(/B-[12]"/);
  });
  // A file on a real disk: every write waits for the disk, so on a slow one this takes seconds. It is not a test of speed.
  it('holds after a restart and on a second server, as long as they share a store', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw-echo-')); const dbs: DatabaseSync[] = []; const open = () => { const d = new DatabaseSync(join(dir, 'echo.db')); dbs.push(d); return sqliteStore(d); };
    try {
      const first = make({ store: open() }), pem = first.key.export({ type: 'pkcs8', format: 'pem' }).toString(), g = await ada(first);
      expect(await book(first, g.token)).toMatchObject({ status: 'done', reference: 'B-1' });
      // The process ends; two others start on the same file.
      const second = make({ store: open(), grants: { signingKey: pem } }), third = make({ store: open(), grants: { signingKey: pem } });
      for (const r of await Promise.all([book(second, g.token), book(third, g.token)])) expect(r).toMatchObject({ status: 'refused', reason: 'asked_before', earlier: { reference: 'B-1' } });
      expect(second.runs.length + third.runs.length).toBe(0);
      // The same new request reaches both servers at the same moment, under two ids: one of them carries it out.
      const glen = (s: Made) => s.mcp('tools/call', { name: 'book_cabin', arguments: { cabin: 'glen', request_id: id() } }, as(g.token)).then((r) => (r.result as { structuredContent: Body }).structuredContent);
      const two = await Promise.all([glen(second), glen(third)]);
      expect(second.runs.length + third.runs.length).toBe(1); expect(two.filter((r) => r.status === 'done')).toHaveLength(1); expect(two.filter((r) => r.reason === 'asked_before')).toHaveLength(1);
    } finally { for (const d of dbs) d.close(); rmSync(dir, { recursive: true, force: true }); }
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

describe('a limit that is reached is named', () => {
  const buy = (s: Made, token: string, cabin = 'loch') => s.rest('book_cabin', { cabin }, { ...as(token), 'idempotency-key': id() });
  it('used as often as allowed is no matter of price', async () => {
    const s = make(), g = await ada(s, { actions: ['my_bookings'], limits: { maxCalls: 1 } });
    expect((await s.rest('my_bookings', {}, as(g.token))).body).toMatchObject({ status: 'done' }); const no = (await s.rest('my_bookings', {}, as(g.token))).body;
    expect(no).toMatchObject({ status: 'refused', reason: 'grant_limit' }); expect(no.message).toMatch(/used as many times as the person allowed \(once\)\. Nothing new was done by this call\. Do not try again: tell the person\.$/); expect(no.message).not.toMatch(/cost/);
  });
  it('too much for one order, in all, or in another currency, with the limit as people write it', async () => {
    const s = make(), said = async (limits: Body, first = false) => { const g = await ada(s, { limits: limits as never }); if (first) expect((await buy(s, g.token)).body).toMatchObject({ status: 'done' }); const b = (await buy(s, g.token, first ? 'loch' : 'glen')).body; expect(b).toMatchObject({ status: 'refused', reason: 'grant_limit' }); expect(b.message).toMatch(/Nothing new was done by this call\. Do not try again: tell the person\.$/); return String(b.message); };
    expect(await said({ currency: 'GBP', maxAmountMinor: 10_000 })).toMatch(/costs more than the person allowed for one order \(£100\.00\)/);
    expect(await said({ currency: 'GBP', maxTotalMinor: 8000 }, true)).toMatch(/costs more than is left of what the person allowed in total \(£80\.00\)/);
    expect(await said({ currency: 'EUR', maxTotalMinor: 100_000 })).toMatch(/allowed it to spend in EUR only/);
  });
});
