/**
 * What an independent review of agents' own accounts proved wrong on 23 December 2026, each as the test that failed then: one agent in everybody's way, a close
 * that was cut short, a customer's account given to an agent and an agent's to a person, limits that began anew, and strangers in the way of the owner.
 *
 * Evidence: agents, HereWide and the provider are simulated here. The same rules are run against the real HereWide in its own suite.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentid, createActions, grantKey, memoryStore, NotDone, openIdProvider, type SignInProvider, type Store } from '../../src/actions/index';
import { checkAgentAccounts, registeredPart } from '../../src/actions/agent-accounts';
import { allow, AUD, JOIN, ORIGIN, shop, type Body, type Shop, type User } from '../helpers/cabin-shop';
import { IdentityProvider, type Person } from '../helpers/identity-provider';
import { Browser, join, type PersonalAgent } from '../helpers/personal-agent';

afterEach(() => { vi.useRealTimers(); });
const TOKEN = `${AUD}/oauth/token`, DAY = 86_400_000;
const KNOWN = { accept: ['agents.example.com'] };
const id = () => ({ 'idempotency-key': randomUUID() });
const ask = (g: PersonalAgent, f: Record<string, string> = {}) => g.token(TOKEN, { grant_type: 'client_credentials', ...f });
const access = async (g: PersonalAgent, f: Record<string, string> = {}): Promise<string> => { const t = await ask(g, f); expect(t.status, JSON.stringify(t.body)).toBe(200); return String(t.body.access_token); };
const bearer = async (s: Shop, name: string, token: string, body: unknown = {}, headers: Record<string, string> = id()): Promise<Body> => (await s.send(new Request(`${AUD}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) }))).json() as Promise<Body>;
const signed = async (g: PersonalAgent, name: string, token: string, body: unknown = {}, headers: Record<string, string> = id()): Promise<Body> => (await g.call('POST', `${AUD}/${name}`, { token, body, headers })).json() as Promise<Body>;
/** Several agents of one domain, each with an address of its own. */
const many = (s: Shop) => { const one: Record<string, PersonalAgent> = {}; return (host: string, n: number) => { const g = (one[host] ??= s.agent(host)); const doc = `https://${host}/agent-${n}.json`; s.docs[doc] = { ...Object.values(s.docs).find((x) => String(x.client_id).startsWith(`https://${host}/`))!, client_id: doc }; (g as { clientId: string }).clientId = doc; return g; }; };
/** HereWide, as far as an owner's answer goes. `say` decides; every question is kept. */
function herewide(say: (b: Body) => { decision: string; reason: string; approval_id?: string | null }) {
  const asked: Body[] = [];
  const answer = async (u: string, i?: RequestInit) => {
    const path = new URL(u).pathname, b = i?.body ? JSON.parse(String(i.body)) as Body : {};
    if (path !== '/v1/agent-actions/decide') return Response.json({});
    asked.push(b); return Response.json({ decision_id: randomUUID(), approval_id: null, ...say(b) });
  };
  return { asked, own: () => asked.filter((x) => x.action === 'agents_own_account').length, options: { baseUrl: 'https://hw.example', projectKey: `pk_${'A'.repeat(24)}`, apiKey: 'test-key', fetch: answer as never } };
}
const WAITS = { decision: 'ask', reason: 'asks_first', approval_id: 'a1' };

describe('one agent is never in a customer\'s way', () => {
  it('two hundred requests at once leave one permission in the list, and a customer can still let an assistant in', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com');
    const all = await Promise.all(Array.from({ length: 200 }, () => ask(g)));
    // The first opens its account; those at the same moment are told to try again. Its description and keys are read once, not two hundred times.
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([200, 503])); expect(s.fetched).toHaveLength(2); expect(s.applied).toHaveLength(1);
    const again = await Promise.all(Array.from({ length: 200 }, () => ask(g))); expect(new Set(again.map((r) => r.status))).toEqual(new Set([200]));
    // The other kind of permission, asked for by all of them at once: one more, not two hundred.
    const buy = await Promise.all(Array.from({ length: 60 }, () => ask(g, { scope: 'action:buy_voucher' }))); expect(new Set(buy.map((r) => r.status))).toEqual(new Set([200]));
    expect(await s.a.grants.list()).toHaveLength(2);
    expect((await allow(s, s.agent('iris.example'), 'ada', 'action:my_orders')).access).toBeTruthy();
  });

  it('agents have places of their own in that list, and what was withdrawn makes room for what is new', async () => {
    const a = createActions<User>({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey, user: (x) => ({ id: x, name: x }) } });
    a.define({ name: 'look', title: 'Look', description: 'Looks.', risk: 'read', access: 'signed-in', input: {}, run: () => ({}) });
    const give = () => a.grants.issue({ user: 'u1', agent: 'x.example', actions: ['look'], expiresIn: 3600 });
    const ids: string[] = []; for (let i = 0; i < 2000; i += 1) ids.push((await give()).id);
    await expect(give()).rejects.toThrow(/2,000/);
    await a.grants.revoke(ids[0]!); expect((await give()).id).toBeTruthy(); await expect(give()).rejects.toThrow(/2,000/);
  }, 30_000);

  it('an agent that has an account is known here, so strangers cannot use up the requests for its keys', async () => {
    const inner = memoryStore(), kept: string[] = []; const store: Store = { claim: (k, v, t) => { kept.push(k); return inner.claim(k, v, t); }, swap: (...x) => inner.swap(...x) };
    const { privateKey: key } = grantKey(); const s = shop({ own: KNOWN, store, key }); const g = s.agent('agents.example.com'); await access(g);
    // A second server of the same shop, which has read nothing yet, while made-up addresses take every place there is for new ones.
    const t = shop({ own: KNOWN, store, key, docs: s.docs }); Object.assign(t.accounts, s.accounts);
    const flood = many(t); for (let i = 0; i < 125; i += 1) await t.send(new Request(`${AUD}/oauth/authorize?client_id=${encodeURIComponent(flood('flood.example', i).clientId)}&redirect_uri=x`, { headers: { 'x-forwarded-for': `198.51.${i}.7` } }));
    const f = await g.token(TOKEN, { grant_type: 'client_credentials' }, undefined, t.send);
    expect(f.status, JSON.stringify(f.body)).toBe(200);
  });
});

describe('closing and withdrawing hold', () => {
  it('a close that was cut short is finished by the next one, and by opening it again', async () => {
    const inner = memoryStore(); let away = 0; const store: Store = { claim: (...x) => inner.claim(...x), swap: async (...x) => { if (away > 0 && x[2]?.includes('"revoked"')) { away -= 1; throw new Error('away'); } return inner.swap(...x); } };
    const s = shop({ own: KNOWN, store }); const g = s.agent('agents.example.com');
    const token = await access(g), strong = await access(g, { scope: 'action:buy_voucher web:orders poppy:browser-sign-in' });
    const b = new Browser(s.send, ORIGIN); await join(g, b, JOIN, strong); expect((await b.go('/account/orders')).status).toBe(200);
    away = 1; await expect(s.agentAccounts!.close(g.clientId)).rejects.toThrow();
    expect(await s.agentAccounts!.close(g.clientId)).toBe(true);
    expect([(await bearer(s, 'my_orders', token)).reason, (await signed(g, 'buy_voucher', strong)).error ?? (await signed(g, 'buy_voucher', strong)).reason, (await b.go('/account/orders')).status]).toEqual(['grant_revoked', 'invalid_token', 401]);
    // Cut short, then opened again: what it held before does not come back.
    await s.agentAccounts!.reopen(g.clientId); const second = await access(g);
    away = 1; await expect(s.agentAccounts!.close(g.clientId)).rejects.toThrow(); expect(await s.agentAccounts!.reopen(g.clientId)).toBe(true);
    expect((await bearer(s, 'my_orders', second)).reason).toBe('grant_revoked'); expect((await bearer(s, 'my_orders', await access(g))).status).toBe('done');
  });

  it('withdrawing one of its two permissions ends both, and it gets no new one, whatever was still going on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let go!: () => void; const held = new Promise<void>((r) => { go = r; });
    const s = shop({ own: { ...KNOWN, days: 1, may: ['my_orders', 'buy_voucher', 'slow'] } });
    s.a.define({ name: 'slow', title: 'Slow', description: 'Slow.', risk: 'write', access: 'signed-in', input: {}, terms: async () => { await held; return {}; }, run: () => ({ reference: 'S1' }) });
    const g = s.agent('agents.example.com'); const token = await access(g, { scope: 'action:my_orders action:slow' }), strong = await access(g, { scope: 'action:buy_voucher' });
    const running = bearer(s, 'slow', token);
    const plain = (await s.a.grants.list()).find((x) => !x.verified && !x.actions.includes('buy_voucher'))!;
    await s.a.grants.revoke(plain.id); go(); await running;
    expect((await signed(g, 'buy_voucher', strong)).error).toBe('invalid_token');
    for (const days of [0, 3, 60]) { vi.setSystemTime(Date.now() + days * DAY); expect((await ask(g)).body, `${days} days on`).toMatchObject({ error: 'access_denied' }); expect((await ask(g, { scope: 'action:buy_voucher' })).body).toMatchObject({ error: 'access_denied' }); }
    expect(await s.agentAccounts!.list()).toMatchObject([{ status: 'closed' }]);
  });
});

describe('a customer\'s account is never an agent\'s, and an agent\'s never a customer\'s', () => {
  it('code that looks accounts up by the address an agent gives lets nobody in', async () => {
    const s = shop({ own: { ...KNOWN, open: (x) => (x.contact === 'ada@cabins.example' ? 'user-ada-42' : null) } }); const g = s.agent('agents.example.com');
    Object.values(s.docs).find((x) => x.client_id === g.clientId)!.contacts = ['ada@cabins.example'];
    expect((await ask(g)).status).toBe(503); expect(s.errors.join()).toContain('may be a customer\'s'); expect(await s.agentAccounts!.list()).toEqual([]);
  });

  it('an account that stops being an agent\'s stops being open to it', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com'); await access(g);
    delete s.accounts['agent-1']!.agent; expect((await ask(g)).body).toMatchObject({ error: 'access_denied' });
  });

  const HOST = 'auth.agentid.com';
  function world(change: (p: SignInProvider) => SignInProvider = (p) => p, own: Body = { accept: [HOST] }) {
    const idp = new IdentityProvider('agentid'), people: string[] = [], made: User[] = []; const provider = change(agentid({ clientId: idp.clientId }));
    // A shop that keeps the address an agent gives as if it were a customer's, checked by nobody.
    const s: Shop = shop({ own, signInWith: { providers: [provider], unsafeFetch: (async (u: string, i: RequestInit) => (await idp.answer(u, i as never)) ?? new Response('no', { status: 404 })) as never,
      accounts: { terms: '/terms', privacy: '/privacy', create: ({ name }) => { const u = { id: `person-${made.length + 1}`, name: name! }; made.push(u); s.accounts[u.id] = u; return u; },
        byEmail: (e) => { const a = s.applied.find((x) => x.contact === e); return e === 'ada@cabins.example' ? { id: 'user-ada-42', name: 'Ada' } : a ? Object.values(s.accounts).find((u) => u.agent === a.id) ?? null : null; }, email: (u) => ({ address: u.agent ? s.applied.find((x) => x.id === u.agent)!.contact! : 'ada@cabins.example', verified: true }),
        start: (u) => { people.push(u.name); return {}; }, mark: () => null, end: () => ({}) } } });
    idp.redirects.push(`${AUD}/sign-in/${provider.id}/callback`);
    const signIn = async (who: Person & Body, q = '?return=/', browser = new Browser(s.send, ORIGIN), headers: Record<string, string> = {}) => { idp.person = who; const r = await browser.go(`/api/actions/sign-in/${provider.id}${q}`, { headers }); const to = r.headers.get('location'); return to?.startsWith('https://') && !to.startsWith(ORIGIN) ? browser.go(idp.authorize(to).slice(ORIGIN.length)) : r; };
    return { s, idp, people, made, signIn };
  }

  it('a person whose address an agent gave is offered an account of their own, never the agent\'s', async () => {
    // A provider for people and agents, as ChatGPT's or your own could be.
    const w = world((p) => openIdProvider({ ...p, agents: { claim: 'actor_type', value: 'agent' } }));
    expect((await w.signIn({ sub: 'bot', actor_type: 'agent', email: 'victim@mail.example', email_verified: true, name: 'Agent nine' })).status).toBe(303); expect(w.s.applied).toHaveLength(1);
    const r = await w.signIn({ sub: 'v1', email: 'victim@mail.example', email_verified: true, name: 'Vic' });
    expect(await r.text()).toContain('Make an account at Loch Cabins?'); expect(w.people).toEqual([]);
  });

  it('a token that says it is an agent\'s is one, also where the provider marks its agents in another way; its name is one plain line', async () => {
    const w = world((p) => openIdProvider({ ...p, agents: { claim: 'kind', value: 'robot' } }));
    expect((await w.signIn({ sub: 'x', actor_type: 'agent', email: 'ada@cabins.example', email_verified: true, name: 'Ada\nAdmin\u202e<b>' })).status).toBe(303);
    expect(w.people, 'never Ada\'s session').toEqual([]); expect(w.s.applied[0]!.name).toBe('AdaAdmin<b>');
  });

  it('an assistant\'s browser can use a sign-in for agents only, never one where a person could be signed in', async () => {
    const w = world((p) => openIdProvider({ ...p, agents: { claim: 'actor_type', value: 'agent' } }), { accept: [HOST, 'agents.example.com'] });
    const g = w.s.agent('agents.example.com'), b = new Browser(w.s.send, ORIGIN); await join(g, b, JOIN, await access(g, { scope: 'web:orders poppy:browser-sign-in' }));
    expect((await w.signIn({ sub: 'p', email: 'ada@cabins.example', email_verified: true }, '?return=/', b)).status).toBe(403); expect(w.people).toEqual([]);
  });

  it('a link on another website accepts no terms for an agent\'s operator', async () => {
    const T = 'https://cabins.example/agent-terms', w = world((p) => p, { accept: [HOST], terms: T }), q = `?return=/&terms_accepted=${encodeURIComponent(T)}`, who = { sub: 'a', actor_type: 'agent', name: 'A' };
    expect((await w.signIn(who, q, undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403); expect(w.s.applied).toHaveLength(0);
    expect((await w.signIn(who, q, undefined, { 'sec-fetch-site': 'none' })).status).toBe(303);
  });
});

describe('one account, one count', () => {
  it('how often it may do something counts for both of its permissions together, and for one that has nothing to spend', async () => {
    const s = shop({ own: { ...KNOWN, limits: { currency: 'GBP', maxTotalMinor: 10_000, maxCalls: 3 } } }); const g = s.agent('agents.example.com');
    const plain = await access(g, { scope: 'action:my_orders' }), strong = await access(g, { scope: 'action:my_orders action:buy_voucher' });
    expect([(await bearer(s, 'my_orders', plain)).status, (await signed(g, 'buy_voucher', strong)).status, (await bearer(s, 'my_orders', plain)).status]).toEqual(['done', 'done', 'done']);
    expect([(await bearer(s, 'my_orders', plain)).reason, (await signed(g, 'my_orders', strong)).reason]).toEqual(['grant_limit', 'grant_limit']);
    const t = shop({ own: { ...KNOWN, may: ['my_orders'], limits: { maxCalls: 1 } } }); const x = await access(t.agent('agents.example.com'));
    expect([(await bearer(t, 'my_orders', x)).status, (await bearer(t, 'my_orders', x)).reason]).toEqual(['done', 'grant_limit']);
  });

  it('closing it and opening it again, or letting it do more, does not begin its limits again; twenty at once stay within them', async () => {
    const own = { ...KNOWN, may: ['buy_voucher'], limits: { currency: 'GBP', maxTotalMinor: 4000 } }; const s = shop({ own }); const g = s.agent('agents.example.com');
    const buy = async () => (await signed(g, 'buy_voucher', await access(g))).status;
    expect(await buy()).toBe('done'); await s.agentAccounts!.close(g.clientId); await s.agentAccounts!.reopen(g.clientId);
    const token = await access(g); const all = await Promise.all(Array.from({ length: 20 }, () => signed(g, 'buy_voucher', token)));
    expect(all.filter((x) => x.status === 'done')).toHaveLength(1);
    own.may.push('my_orders'); expect(await buy()).toBe('refused');
  });

  it('one request id is one request, whichever of its permissions it comes with', async () => {
    const s = shop({ own: KNOWN }); const g = s.agent('agents.example.com'), key = id();
    const plain = await access(g, { scope: 'action:change_address' }), strong = await access(g, { scope: 'action:change_address action:buy_voucher' });
    expect(await bearer(s, 'change_address', plain, { postcode: 'IV1' }, key)).toMatchObject({ status: 'done' });
    expect(await signed(g, 'change_address', strong, { postcode: 'IV1' }, key)).toMatchObject({ status: 'done', already_done: true });
  });

  it('never more accounts than you allow, however many ask at once; closed ones make room, and one provider cannot take every place', async () => {
    const s = shop({ own: { ...KNOWN, most: { host: 2, all: 3 }, open: async (x) => { await new Promise((r) => { setTimeout(r, 5); }); return s.opened(x); } } }); const from = many(s), list: Array<Promise<{ status: number }>> = [];
    for (let i = 0; i < 12; i += 1) list.push(ask(from('agents.example.com', i)));
    expect((await Promise.all(list)).filter((x) => x.status === 200)).toHaveLength(2); expect(Object.keys(s.accounts)).toHaveLength(2);
    for (const x of await s.agentAccounts!.list()) await s.agentAccounts!.close(x.id);
    expect((await ask(from('agents.example.com', 20))).status).toBe(200);
    const w = world2(); for (const sub of ['1', '2', '3', '4']) await w.signIn(sub);
    expect(Object.keys(w.s.accounts)).toHaveLength(2); expect((await ask(w.s.agent('agents.example.com'))).status, 'half of all is left for others').toBe(200);
  });
  const world2 = () => {
    const idp = new IdentityProvider('agentid'); const s = shop({ own: { accept: ['auth.agentid.com', 'agents.example.com'], most: { all: 5 } }, signInWith: { providers: [agentid({ clientId: idp.clientId })], unsafeFetch: (async (u: string, i: RequestInit) => (await idp.answer(u, i as never)) ?? new Response('no', { status: 404 })) as never, accounts: { byEmail: () => null, email: () => null, start: () => ({}), mark: () => null, end: () => ({}) } } });
    idp.redirects.push(`${AUD}/sign-in/agentid/callback`);
    return { s, signIn: async (sub: string) => { const b = new Browser(s.send, ORIGIN); idp.person = { sub, actor_type: 'agent', name: sub } as never; const to = (await b.go('/api/actions/sign-in/agentid?return=/')).headers.get('location')!; return b.go(idp.authorize(to).slice(ORIGIN.length)); } };
  };

  it('limits in another currency than yours are said at once, not with every request', () => {
    const own = { may: ['x'], open: () => null, isAgent: () => true, limits: { currency: 'EUR', maxAmountMinor: 100 } };
    expect(() => checkAgentAccounts(own, { currency: 'GBP' })).toThrow(/EUR, but grants\.most allows GBP only/); expect(() => checkAgentAccounts(own)).not.toThrow();
    expect(() => shop({ own: { ...KNOWN, limits: own.limits } })).toThrow(/GBP only/);
  });
});

describe('strangers and the owner\'s time', () => {
  it('one that asks again and again is answered from here: HereWide hears of it once a minute, and customers\' orders keep their room', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = herewide((b) => (b.action === 'agents_own_account' ? WAITS : { decision: 'allow', reason: 'within_rules' })); const s = shop({ own: { askEverySeconds: 60 }, herewide: h.options }); const g = s.agent('x.example');
    for (let i = 0; i < 40; i += 1) expect((await ask(g)).body).toMatchObject({ error: 'authorization_pending' });
    expect(h.own()).toBe(1); vi.setSystemTime(Date.now() + 61_000); await ask(g); expect(h.own()).toBe(2);
    const from = many(s); for (let i = 0; i < 100; i += 1) await ask(from(`n${i}.example`, 0)); expect(h.own(), 'and of all strangers together at most sixty times a minute').toBeLessThanOrEqual(62);
  });

  it('names below one domain are one operator, and what the owner answered makes room at once, also when nobody came back to hear it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let say: typeof WAITS | { decision: string; reason: string } = WAITS; const h = herewide(() => say); const s = shop({ own: { askEverySeconds: 60 }, herewide: h.options });
    const said = async (host: string) => String((await ask(s.agent(host))).body.error);
    expect([await said('a.evil.example'), await said('b.evil.example'), await said('c.d.evil.example'), await said('e.evil.example')]).toEqual(['authorization_pending', 'authorization_pending', 'authorization_pending', 'access_denied']);
    expect(await said('honest.example')).toBe('authorization_pending');
    vi.setSystemTime(Date.now() + 61_000); say = { decision: 'refuse', reason: 'declined' }; await said('f.evil.example'); say = WAITS; vi.setSystemTime(Date.now() + 61_000);
    expect(await said('g.evil.example'), 'the owner declined them: there is room again').toBe('authorization_pending');
  });

  it('knows which part of a name somebody registered', () => {
    expect(['a.b.evil.example', 'x.shop.co.uk', 'y.shop.co.uk', 'agents.example.com:8443', 'one.vercel.app', 'localhost', 'x.io'].map(registeredPart)).toEqual(['evil.example', 'shop.co.uk', 'shop.co.uk', 'example.com', 'vercel.app', 'localhost', 'x.io']);
  });

  it('an action of yours cannot have the name of the owner\'s rule, which would answer for both', () => {
    const s = shop({}); expect(() => s.a.define({ name: 'agents_own_account', description: 'x', risk: 'write', access: 'public', input: {}, run: () => ({}) })).toThrow(/Choose another name/);
    expect(() => s.a.define({ name: 'open_account', description: 'Opens a savings account.', risk: 'write', access: 'public', input: {}, run: () => ({}) })).not.toThrow();
  });
});

describe('what another independent reader made happen on 24 December 2026: a use is given back only into the period it was counted in', () => {
  it('a try of yesterday that ends in a certain no today takes nothing off today: two a day stay two, where three went through', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let go!: () => void; let held: Promise<void> | null = new Promise<void>((r) => { go = r; });
    const made: string[] = [];
    const s = shop({ own: { ...KNOWN, days: 1, may: ['my_orders', 'reserve'], limits: { currency: 'GBP', maxCalls: 2, maxTotalMinor: 10_000 } } });
    s.a.define({ name: 'reserve', title: 'Reserve', description: 'Reserves a cabin.', risk: 'write', access: 'signed-in', input: { cabin: { type: 'string' } }, terms: () => ({ amountMinor: 5000, currency: 'GBP', quantity: 1 }),
      run: async (i: { cabin?: string }) => { if (i.cabin === 'loch' && held) { const h = held; held = null; await h; throw new NotDone('Sold out.'); } made.push(String(i.cabin)); return { reference: `R${made.length}` }; } });
    const g = s.agent('agents.example.com');
    const reserve = async (cabin: string) => (await bearer(s, 'reserve', await access(g, { scope: 'action:reserve' }), { cabin })).status;
    expect(await reserve('glen'), 'yesterday: one of two').toBe('done');
    const slow = reserve('loch'); await new Promise((r) => { setTimeout(r, 80); }); // yesterday's second: counted, and still being carried out
    vi.setSystemTime(Date.now() + 1.1 * DAY);
    expect(await reserve('moor'), 'today: one of two').toBe('done'); expect(await reserve('skye'), 'today: two of two').toBe('done');
    go(); expect(await slow, 'yesterday\'s try ends in a certain no, today').toBe('failed');
    expect(await reserve('uist'), 'a third today').toBe('refused'); expect(made).toEqual(['glen', 'moor', 'skye']);
    // Within one period a certain no is given back as before.
    held = new Promise<void>((r) => { go = r; }); const again = reserve('loch'); await new Promise((r) => { setTimeout(r, 80); }); go(); expect(await again).toBe('refused');
    vi.setSystemTime(Date.now() + 1.1 * DAY);
    held = new Promise<void>((r) => { go = r; }); const first = reserve('loch'); await new Promise((r) => { setTimeout(r, 80); }); go(); expect(await first, 'a certain no in its own period').toBe('failed');
    expect(await reserve('moor')).toBe('done'); expect(await reserve('skye'), 'the no was given back: two can still be made').toBe('done'); expect(await reserve('uist')).toBe('refused');
  });
});
