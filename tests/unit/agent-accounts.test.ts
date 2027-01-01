/**
 * An agent that acts for itself (packages/cli/src/actions/agent-accounts.ts): it comes to a shop it has never seen, proves itself with its own key, is given an
 * account under the shop's rules, uses it, and comes back later without anybody in between. Beside a customer's assistant on the same shop, and under attack.
 *
 * Evidence: the agents are simulated (tests/helpers/personal-agent.ts). Locally tested; no real agent has used it.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentid, createActions, grantKey, memoryStore, openIdProvider, type SignInProvider, type Store } from '../../src/actions/index';
import { allow, AUD, JOIN, ORIGIN, shop, type Body, type Shop, type User } from '../helpers/cabin-shop';
import { IdentityProvider, type Person } from '../helpers/identity-provider';
import { Browser, join, type PersonalAgent } from '../helpers/personal-agent';

afterEach(() => { vi.useRealTimers(); });
const TOKEN = `${AUD}/oauth/token`;
const KNOWN = { accept: ['agents.example.com'] };
const DAY = 86_400_000;
const ask = (g: PersonalAgent, f: Record<string, string> = {}, assertion?: string | null) => g.token(TOKEN, { grant_type: 'client_credentials', ...f }, assertion);
const access = async (g: PersonalAgent, f: Record<string, string> = {}): Promise<string> => { const t = await ask(g, f); expect(t.status, JSON.stringify(t.body)).toBe(200); return String(t.body.access_token); };
const bearer = (s: Shop, name: string, token: string, body: unknown = {}, headers: Record<string, string> = {}) => s.send(new Request(`${AUD}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) }));
const id = () => ({ 'idempotency-key': randomUUID() });

describe('an agent with an account of its own', () => {
  it('arrives, is given an account, does what it came for, and comes back a day later without anybody in between', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const meta = await (await s.send(new Request(`${ORIGIN}/.well-known/oauth-authorization-server/api/actions`))).json() as Body;
    expect(meta.grant_types_supported).toContain('client_credentials');
    expect(meta.agent_accounts).toEqual({ scopes_supported: ['web:orders', 'web:checkout', 'action:my_orders', 'action:change_address', 'action:buy_voucher', 'poppy:browser-sign-in'], opens: 'known_agents', signed_requests: ['web:orders', 'web:checkout', 'action:buy_voucher', 'poppy:browser-sign-in'] });

    const t = await ask(g);
    expect(t.body).toMatchObject({ token_type: 'Bearer', account: 'new', needs_signed_requests: false, scope: 'actions:write action:my_orders' }); // everything that changes something here is its one write action
    expect(t.body).not.toHaveProperty('refresh_token');
    expect(s.applied).toEqual([{ id: g.clientId, host: 'agents.example.com', name: 'Iris', contact: null, acceptedTerms: null }]);
    expect(await (await bearer(s, 'my_orders', String(t.body.access_token))).json()).toMatchObject({ status: 'done', result: { for: 'Agent Iris' } });
    expect((await bearer(s, 'change_address', String(t.body.access_token), { postcode: 'IV1' }, id())).status).toBe(200);

    vi.setSystemTime(Date.now() + DAY);
    expect((await bearer(s, 'my_orders', String(t.body.access_token))).status, 'its old token has ended').toBe(401);
    const later = await ask(g);
    expect(later.body).toMatchObject({ account: 'returning' });
    expect(await (await bearer(s, 'my_orders', String(later.body.access_token))).json()).toMatchObject({ result: { for: 'Agent Iris' } });
    expect(Object.keys(s.accounts), 'the same account').toEqual(['agent-1']); expect(s.applied).toHaveLength(1);
    expect(await s.agentAccounts!.list()).toMatchObject([{ id: g.clientId, host: 'agents.example.com', name: 'Iris', status: 'open' }]);
  });

  it('buys and uses the website only with its signature on every request, within the limits of its account', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const t = await ask(g, { scope: 'action:buy_voucher web:orders web:checkout poppy:browser-sign-in' });
    expect(t.body).toMatchObject({ needs_signed_requests: true, authorization_details: [{ limits: { currency: 'GBP', max_total_minor: 10_000 } }] });
    const token = String(t.body.access_token);
    expect((await bearer(s, 'buy_voucher', token, {}, id())).status, 'a token without the signature buys nothing').toBe(403);
    expect(await (await g.call('POST', `${AUD}/buy_voucher`, { token, body: {}, headers: id() })).json()).toMatchObject({ status: 'done', reference: 'V1' });
    const b = new Browser(s.send, ORIGIN);
    expect((await join(g, b, JOIN, token)).done!.status).toBe(303);
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Agent Iris');
    expect((await b.go('/account/cards')).status, 'a page nobody opened to it').toBe(401);
    // 20 + 40 + 40 is all it may spend; the next one is refused, by the action and by the website alike.
    expect((await b.go('/checkout', { form: { item: 'cabin' } })).status).toBe(200); expect((await b.go('/checkout', { form: { item: 'cabin', n: '2' } })).status).toBe(200);
    expect(await (await g.call('POST', `${AUD}/buy_voucher`, { token, body: {}, headers: id() })).json()).toMatchObject({ status: 'refused', reason: 'grant_limit' });
    // Asking again, or giving the token back first, does not begin the limits again.
    const back = await s.send(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, client_id: g.clientId, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: g.assertion() }) }));
    expect(await back.json()).toMatchObject({ error: 'unsupported_token_type' });
    const again = await access(g, { scope: 'action:buy_voucher' });
    expect(await (await g.call('POST', `${AUD}/buy_voucher`, { token: again, body: {}, headers: id() })).json()).toMatchObject({ reason: 'grant_limit' });
  });

  it('its limits begin again only with the next period', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = shop({ own: { ...KNOWN, days: 7, limits: { currency: 'GBP', maxTotalMinor: 2000 } } }); const g = s.agent('agents.example.com');
    const buy = async () => (await (await g.call('POST', `${AUD}/buy_voucher`, { token: await access(g, { scope: 'action:buy_voucher' }), body: {}, headers: id() })).json() as Body).status;
    expect(await buy()).toBe('done'); expect(await buy()).toBe('refused');
    vi.setSystemTime(Date.now() + 6 * DAY); expect(await buy()).toBe('refused');
    vi.setSystemTime(Date.now() + 1.1 * DAY); expect(await buy()).toBe('done'); expect(await buy()).toBe('refused');
    expect(Object.keys(s.accounts)).toHaveLength(1);
  });

  it('works over MCP with nothing but its token, as MCP clients send it', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const token = await access(g, { resource: `${AUD}/mcp` });
    const r = await s.send(new Request(`${AUD}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'my_orders', arguments: {} } }) }));
    expect(JSON.stringify(await r.json())).toContain('Agent Iris');
    expect((await bearer(s, 'my_orders', token)).status, 'and that token is good there only').toBe(401);
  });
});

describe('the two kinds of agent, on one shop', () => {
  it('the same agent acts for a customer with their permission, and for itself without: never one in the name of the other', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const forAda = await allow(s, g, 'ada', 'action:my_orders poppy:browser-sign-in web:orders');
    const itself = await access(g, { scope: 'action:my_orders web:orders poppy:browser-sign-in' });
    const who = async (token: string) => ((await (await g.call('POST', `${AUD}/my_orders`, { token, body: {} })).json() as { result: { for: string } }).result.for);
    expect(await who(forAda.access)).toBe('Ada'); expect(await who(itself)).toBe('Agent Iris');
    const b = new Browser(s.send, ORIGIN); await join(g, b, JOIN, itself);
    expect((await b.go('/account/orders/1042')).status, 'a customer\'s order is not the agent\'s').toBe(404);
    // Each is told apart in your list, and ends by itself.
    const list = await s.a.grants.list();
    expect(list.map((x) => [x.agent, x.own]).sort()).toEqual([['agents.example.com', false], ['agents.example.com', true]]);
    await s.a.grants.revokeAll({ user: 'user-ada-42' });
    expect((await g.call('POST', `${AUD}/my_orders`, { token: forAda.access, body: {} })).status).toBe(401); expect(await who(itself)).toBe('Agent Iris');
  });

  it('your code is told which kind it is', async () => {
    const s = shop({ own: { ...KNOWN, may: ['who'] } }); const seen: unknown[] = [];
    s.a.define({ name: 'who', title: 'Who', description: 'Who.', risk: 'read', access: 'signed-in', input: {}, run: (_, c) => { seen.push([c.user!.name, c.agent, c.grant!.own ?? false]); return {}; } });
    const g = s.agent('agents.example.com');
    await bearer(s, 'who', await access(g), {}, { 'user-agent': 'chatgpt.com/1.0' });
    await g.call('POST', `${AUD}/who`, { token: (await allow(s, g, 'ada', 'action:who')).access, body: {} });
    expect(seen, 'and the agent goes by the name it proved, whatever it calls itself').toEqual([['Agent Iris', 'agents.example.com', true], ['Ada', 'agents.example.com', false]]);
  });
});

describe('who gets an account is the business\'s decision', () => {
  it('nobody does until it is switched on', async () => {
    const s = shop(); const g = s.agent('agents.example.com');
    expect(await ask(g)).toMatchObject({ status: 400, body: { error: 'unsupported_grant_type' } }); expect(s.agentAccounts).toBeNull();
    expect((await (await s.send(new Request(`${ORIGIN}/.well-known/oauth-authorization-server/api/actions`))).json() as Body)).not.toHaveProperty('agent_accounts');
  });

  it('without HereWide only the agents it names do; your code can still say no, and the terms are agreed to first', async () => {
    const s = shop({ own: { ...KNOWN, terms: 'https://cabins.example/agent-terms' } });
    expect(await ask(s.agent('stranger.example'))).toMatchObject({ status: 400, body: { error: 'access_denied' } });
    const g = s.agent('agents.example.com');
    expect(await ask(g)).toMatchObject({ status: 400, body: { error: 'terms_not_accepted', terms_uri: 'https://cabins.example/agent-terms' } }); expect(s.applied).toHaveLength(0);
    expect((await ask(g, { terms_accepted: 'https://cabins.example/agent-terms' })).body).toMatchObject({ account: 'new' });
    expect(s.applied[0]!.acceptedTerms).toBe('https://cabins.example/agent-terms');
    const no = shop({ own: { ...KNOWN, open: () => null } });
    expect(await ask(no.agent('agents.example.com'))).toMatchObject({ status: 400, body: { error: 'access_denied' } });
  });

  it('nothing beyond what an agent\'s own account may do, whatever it asks for', async () => {
    const s = shop({ own: { ...KNOWN, may: ['my_orders'] } }); const g = s.agent('agents.example.com');
    expect(await ask(g, { scope: 'action:my_orders action:change_address' })).toMatchObject({ status: 400, body: { error: 'invalid_scope' } });
    expect((await ask(g, { scope: 'actions:read actions:write' })).body, 'of a group it gets what is covered, and is told so').toMatchObject({ scope: 'action:my_orders' });
    const token = await access(g);
    expect(await (await bearer(s, 'change_address', token, { postcode: 'X' }, id())).json()).toMatchObject({ reason: 'grant_scope' });
    expect(await (await bearer(s, 'buy_voucher', token, {}, id())).json()).toMatchObject({ reason: 'grant_scope' });
  });

  it('what costs money is left out until there is a limit', async () => {
    const s = shop({ own: { ...KNOWN, limits: undefined as never } }); const g = s.agent('agents.example.com');
    expect(await ask(g, { scope: 'action:buy_voucher' })).toMatchObject({ body: { error: 'invalid_scope' } });
    expect(s.errors.join()).toMatch(/buy_voucher.*costs money/);
  });

  it('closing one ends it with its next request and keeps it out, and opening it again gives the same account', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const token = await access(g), signed = await access(g, { scope: 'web:orders poppy:browser-sign-in' });
    const b = new Browser(s.send, ORIGIN); await join(g, b, JOIN, signed); expect((await b.go('/account/orders')).status).toBe(200);
    expect(await s.agentAccounts!.close(g.clientId)).toBe(true);
    expect((await bearer(s, 'my_orders', token)).status).toBe(401); expect((await b.go('/account/orders')).status).toBe(401);
    expect(await ask(g)).toMatchObject({ status: 400, body: { error: 'access_denied' } });
    expect(await s.agentAccounts!.list()).toMatchObject([{ status: 'closed' }]);
    expect(await s.agentAccounts!.reopen(g.clientId)).toBe(true);
    expect((await ask(g)).body).toMatchObject({ account: 'returning' }); expect(Object.keys(s.accounts)).toHaveLength(1);
    expect(await s.agentAccounts!.close('https://nobody.example/x')).toBe(false);
  });

  it('withdrawn once stays withdrawn, also long after the permission would have run out by itself', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = shop({ own: { ...KNOWN, days: 1 } }); const g = s.agent('agents.example.com');
    await access(g);
    await s.a.grants.revoke((await s.a.grants.list())[0]!.id);
    vi.setSystemTime(Date.now() + 60 * DAY);
    expect(await ask(g)).toMatchObject({ status: 400, body: { error: 'access_denied' } });
  });

  it('an account you deleted is not made again by itself', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    await access(g); s.gone.add('agent-1');
    expect(await ask(g)).toMatchObject({ body: { error: 'access_denied' } }); expect(await ask(g)).toMatchObject({ body: { error: 'access_denied' } });
    expect(s.applied).toHaveLength(1);
  });

  it('few from one domain, and so many in all', async () => {
    const s = shop({ own: { ...KNOWN, most: { host: 2, all: 3 }, accept: ['agents.example.com', 'b.example', 'c.example'] } });
    const one: Record<string, PersonalAgent> = {};
    // Several agents of one domain, each with an address of its own.
    const from = (host: string, n: number) => { const g = (one[host] ??= s.agent(host)); const doc = `https://${host}/agent-${n}.json`; s.docs[doc] = { ...Object.values(s.docs).find((x) => String(x.client_id).startsWith(`https://${host}/`))!, client_id: doc }; (g as { clientId: string }).clientId = doc; return g; };
    for (const n of [0, 1]) expect((await ask(from('agents.example.com', n))).status).toBe(200);
    expect(await ask(from('agents.example.com', 2))).toMatchObject({ body: { error: 'access_denied' } });
    expect((await ask(from('b.example', 0))).status).toBe(200); expect(await ask(from('c.example', 0))).toMatchObject({ body: { error: 'access_denied' } });
  });

  it('says so at once when it is set up wrongly', () => {
    const a = createActions<User>({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey, user: () => null } });
    const on = (agentAccounts: Body, more: Body = { personalAgents: {} }) => () => a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}', agentAccounts: { may: ['x'], open: () => null, isAgent: () => true, ...agentAccounts } as never }, ...more });
    expect(on({})).not.toThrow(); expect(on({}, {})).toThrow(/personalAgents/); expect(on({ may: [] })).toThrow(/may/); expect(on({ open: undefined })).toThrow(/open/); expect(on({ isAgent: undefined })).toThrow(/isAgent/); expect(on({ askEverySeconds: 0 })).toThrow(/askEverySeconds/); expect(on({ others: 'ask' })).toThrow(/needs HereWide/); expect(on({ days: 0 })).toThrow(/days/);
    expect(on({ accept: ['https://x.example'] })).toThrow(/host name/); expect(on({ terms: 'http://x' })).toThrow(/https/); expect(on({ accept: ['x.example'] }, { personalAgents: { accept: ['y.example'] } })).toThrow(/personalAgents\.accept/);
  });
});

describe('under attack', () => {
  it('only the key opens an account or an old one: not the name, a copied proof, another agent\'s, or one for another business', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com'), m = s.agent('mallory.example');
    expect(await ask(g, {}, null)).toMatchObject({ status: 401, body: { error: 'invalid_client' } });
    const used = g.assertion(); expect((await ask(g, {}, used)).status).toBe(200); expect(await ask(g, {}, used)).toMatchObject({ status: 401 });
    expect(await ask(g, {}, m.assertion())).toMatchObject({ status: 401 }); expect(await ask(g, {}, m.assertion({ iss: g.clientId, sub: g.clientId }))).toMatchObject({ status: 401 });
    expect(await ask(g, {}, g.assertion({ aud: 'https://other.example/api/actions' }))).toMatchObject({ status: 401 });
    expect(s.applied).toHaveLength(1);
  });

  it('a registered client without a key of its own cannot have one', async () => {
    const s = shop({ own: KNOWN });
    const c = await (await s.send(new Request(`${AUD}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'X', redirect_uris: ['https://x.example/cb'] }) }))).json() as Body;
    const r = await s.send(new Request(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: String(c.client_id) }) }));
    expect(r.status).toBe(401); expect(s.applied).toHaveLength(0);
  });

  it('a stolen token does not buy, does not open the website, and does not work with another agent\'s signature', async () => {
    const s = shop({ own: { accept: ['agents.example.com', 'mallory.example'] } }); const g = s.agent('agents.example.com'), m = s.agent('mallory.example');
    const token = await access(g, { scope: 'action:my_orders action:buy_voucher web:orders poppy:browser-sign-in' });
    expect(await (await bearer(s, 'my_orders', token)).json()).toMatchObject({ reason: 'grant_agent' });
    expect((await m.call('POST', `${AUD}/buy_voucher`, { token, body: {}, headers: id() })).status).toBe(400);
    const b = new Browser(s.send, ORIGIN); expect((await join(m, b, JOIN, token)).authorised.status).toBe(400);
  });

  it('fifty requests at the same moment make one account and one permission', async () => {
    const t = shop({ own: KNOWN }); const g = t.agent('agents.example.com');
    const all = await Promise.all(Array.from({ length: 50 }, () => ask(g)));
    for (const r of all) expect([200, 503], JSON.stringify(r.body)).toContain(r.status);
    expect(t.applied).toHaveLength(1); expect(Object.keys(t.accounts)).toHaveLength(1);
    expect((await ask(g)).status).toBe(200);
    expect((await t.a.grants.list()).filter((x) => !x.revoked)).toHaveLength(1);
  });

  it('your code giving out a customer\'s account, somebody else\'s or none at all opens nothing', async () => {
    const s = shop({ own: { ...KNOWN, open: () => 'user-ada-42' } }); const g = s.agent('agents.example.com');
    await allow(s, s.agent('iris.example'), 'ada', 'action:my_orders');
    expect((await ask(g)).status).toBe(503); expect(s.errors.join()).toMatch(/may be a customer's/); expect(await s.agentAccounts!.list()).toEqual([]);
    // Also where your own mark is wrong: somebody who let an assistant in is a person.
    const w = shop({ own: { ...KNOWN, open: () => 'user-ada-42', isAgent: () => true } }); await allow(w, w.agent('iris.example'), 'ada', 'action:my_orders');
    expect((await ask(w.agent('agents.example.com'))).status).toBe(503); expect(w.errors.join()).toMatch(/a person's/);
    const t = shop({ own: { accept: ['agents.example.com', 'b.example'], open: () => 'agent-1' } }); t.accounts['agent-1'] = { id: 'agent-1', name: 'One', agent: 'one' };
    expect((await ask(t.agent('agents.example.com'))).status).toBe(200); expect((await ask(t.agent('b.example'))).status).toBe(503); expect(t.errors.join()).toMatch(/another agent/);
    const u = shop({ own: { ...KNOWN, open: () => 'nobody-1' } }); expect((await ask(u.agent('agents.example.com'))).status).toBe(503);
  });

  it('a failure while the account is made leaves nothing behind that stops the next try', async () => {
    let n = 0; const s = shop({ own: { ...KNOWN, open: () => { n += 1; if (n === 1) throw new Error('the database is away'); return 'agent-1'; } } }); s.accounts['agent-1'] = { id: 'agent-1', name: 'One', agent: 'one' };
    const g = s.agent('agents.example.com');
    expect((await ask(g)).status).toBe(503); expect((await ask(g)).body).toMatchObject({ account: 'new' });
  });

  it('when the store is away nobody is let in, and nothing is made', async () => {
    const inner = memoryStore(); let away = false;
    const store: Store = { claim: (...a) => { if (away) throw new Error('away'); return inner.claim(...a); }, swap: (...a) => { if (away) throw new Error('away'); return inner.swap(...a); } };
    const s = shop({ own: KNOWN, store }); const g = s.agent('agents.example.com'); away = true;
    expect((await ask(g)).status).toBeGreaterThanOrEqual(500); expect(s.applied).toHaveLength(0);
  });

  it('the store holds no account number in the clear', async () => {
    const inner = memoryStore(); const kept: string[] = [];
    const store: Store = { claim: (k, v, t) => { kept.push(k, v); return inner.claim(k, v, t); }, swap: (k, a, b, t) => { kept.push(k, String(b)); return inner.swap(k, a, b, t); } };
    const s = shop({ own: { ...KNOWN, open: () => 'account-number-77' }, store }); s.accounts['account-number-77'] = { id: 'account-number-77', name: 'X', agent: 'x' };
    await access(s.agent('agents.example.com'));
    expect(kept.join('\n')).not.toContain('account-number-77'); expect(kept.length).toBeGreaterThan(5);
  });
});

describe('an agent whose identity another provider vouches for (AgentID, simulated)', () => {
  const HOST = 'auth.agentid.com';
  function world(own: Body | null = { accept: [HOST] }, change: (p: SignInProvider) => SignInProvider = (p) => p) {
    const idp = new IdentityProvider('agentid'); const people: string[] = [];
    const provider = change(agentid({ clientId: idp.clientId }));
    const s = shop({ ...(own ? { own } : {}), signInWith: { providers: [provider], unsafeFetch: (async (u: string, i: RequestInit) => (await idp.answer(u, i as never)) ?? new Response('no', { status: 404 })) as never,
      accounts: { byEmail: (e) => (e === 'ada@cabins.example' ? { id: 'user-ada-42', name: 'Ada' } : null), email: () => ({ address: 'ada@cabins.example', verified: true }), start: (u) => { people.push(u.name); return { 'set-cookie': 'shop_session=ada; Path=/; Secure' }; }, mark: () => null, end: () => ({ 'set-cookie': 'shop_session=; Path=/; Max-Age=0; Secure' }) } } });
    idp.redirects.push(`${AUD}/sign-in/agentid/callback`);
    const b = new Browser(s.send, ORIGIN);
    const signIn = async (who: Person & Body, q = '?return=/account/orders', browser = b) => { idp.person = who; const r = await browser.go(`/api/actions/sign-in/agentid${q}`); const to = r.headers.get('location')!; return browser.go(idp.authorize(to).slice(ORIGIN.length)); };
    return { s, idp, b, signIn, people };
  }
  const AGENT = { sub: 'inb_7', actor_type: 'agent', email: 'buyer@agentmail.example', email_verified: true, name: 'Buyer Agent' };

  it('has an account of its own, sees only what agents may, and comes back to the same one', async () => {
    const { s, b, signIn, people } = world();
    const r = await signIn(AGENT);
    expect(r.status, await r.clone().text()).toBe(303); expect(r.headers.get('location')).toBe('/account/orders');
    expect(s.applied).toEqual([{ id: `https://${HOST}#inb_7`, host: HOST, name: 'Buyer Agent', contact: 'buyer@agentmail.example', acceptedTerms: null }]);
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Agent Buyer Agent'); expect((await b.go('/account/cards')).status).toBe(401);
    expect(people, 'never a person\'s session').toEqual([]);
    const later = new Browser(s.send, ORIGIN); await signIn(AGENT, '?return=/', later);
    expect(await (await later.go('/account/orders')).text()).toBe('Orders of Agent Buyer Agent'); expect(Object.keys(s.accounts)).toHaveLength(1);
    await signIn({ ...AGENT, sub: 'inb_8', name: 'Other' }, '?return=/', new Browser(s.send, ORIGIN)); expect(Object.keys(s.accounts)).toHaveLength(2);
    expect(await s.agentAccounts!.close(`https://${HOST}#inb_7`)).toBe(true);
    expect((await b.go('/account/orders')).status).toBe(401); expect((await signIn(AGENT)).status).toBe(403);
  });

  it('never gets the account of the customer whose address it has, and never takes over the browser of somebody signed in', async () => {
    const { b, s, signIn, people } = world(); await b.go('/login?as=ada'); expect(await (await b.go('/')).text()).toBe('Welcome Ada');
    // A link on another website can begin this sign-in: Ada stays signed in, and no account is made.
    expect((await signIn({ ...AGENT, email: 'ada@cabins.example' }, '?return=/')).status).toBe(409); expect(await (await b.go('/')).text()).toBe('Welcome Ada'); expect(s.applied).toHaveLength(0);
    await b.go('/login?as=nobody');
    expect((await signIn({ ...AGENT, email: 'ada@cabins.example' }, '?return=/')).status).toBe(303);
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Agent Buyer Agent');
    // Outside what agents may use it is a visitor.
    expect(await (await b.go('/')).text()).toBe('Welcome visitor'); expect((await b.go('/account/cards')).status).toBe(401); expect(people).toEqual([]);
  });

  it('is refused where agents have no accounts, where nobody accepted its provider, and where terms were not agreed to', async () => {
    const off = world(null); expect((await off.signIn(AGENT)).status).toBe(403); expect(off.people).toEqual([]);
    const no = world({ accept: [] }); expect((await no.signIn(AGENT)).status).toBe(403); expect(no.s.applied).toHaveLength(0);
    const T = 'https://cabins.example/agent-terms', t = world({ accept: [HOST], terms: T });
    expect(await (await t.signIn(AGENT)).text()).toContain(T); expect(t.s.applied).toHaveLength(0);
    expect((await t.signIn(AGENT, `?return=/&terms_accepted=${encodeURIComponent(T)}`)).status).toBe(303); expect(t.s.applied[0]!.acceptedTerms).toBe(T);
  });

  it('a person cannot come in as an agent, nor an agent as a person, whatever the provider was set up as', async () => {
    const w = world(); expect((await w.signIn({ ...AGENT, actor_type: 'user' })).status).toBe(403); expect(w.s.applied).toHaveLength(0);
    // A provider added without saying anything about agents: a token that says "agent" is still never a person's.
    const x = world(null, (p) => { const { agents: _a, ...rest } = p; return openIdProvider(rest); });
    expect((await x.signIn({ ...AGENT, email: 'ada@cabins.example' })).status).toBe(403); expect(x.people).toEqual([]);
    expect((await x.signIn({ sub: 'p1', email: 'ada@cabins.example', email_verified: true })).status).toBe(303); expect(x.people).toEqual(['Ada']);
  });
});

describe('an agent that only ever acts for itself', () => {
  it('needs no return address, and then no customer can be asked for it', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const { redirect_uris: _r, ...doc } = s.docs[g.clientId]!; s.docs[g.clientId] = { ...doc, grant_types: ['client_credentials'], contacts: ['ops@agents.example.com'] };
    expect((await ask(g)).status).toBe(200); expect(s.applied[0]!.contact).toBe('ops@agents.example.com');
    const b = new Browser(s.send, ORIGIN); await b.go('/login?as=ada');
    const r = await b.go(g.authorizeUrl(`${AUD}/oauth/authorize`, 'action:my_orders').url.slice(ORIGIN.length)); expect(r.status).toBe(400); expect(await r.text()).not.toContain('name="action"');
    const off = shop(); const h = off.agent('agents.example.com'); off.docs[h.clientId] = s.docs[g.clientId]!;
    expect((await ask(h)).status, 'where agents have no accounts it is not a client at all').toBe(401);
  });
});
