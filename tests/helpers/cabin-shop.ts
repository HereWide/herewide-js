/**
 * A small shop with an ordinary cookie sign-in of its own, HereWide Actions beside it, and a customer who allows a simulated assistant (personal-agent.ts) on it.
 * Used by the unit tests (without HereWide) and the integration tests (with HereWide's real rules and records).
 */
import { expect } from 'vitest';
import { createActions, grantKey, memoryStore, type ActionEvent, type ActionsOptions, type AgentAccountOptions, type AgentApplicant, type PersonalAgentOptions, type SignInOptions, type Store } from '../../src/actions/index';
import { Browser, join, PersonalAgent } from './personal-agent';

export type Body = Record<string, unknown>;
export type User = { id: string; name: string; /** The address of the agent whose own account this is. */ agent?: string };
export const ORIGIN = 'https://cabins.example', AUD = `${ORIGIN}/api/actions`, JOIN = `${AUD}/browser-session`;
export const USERS: Record<string, User> = { ada: { id: 'user-ada-42', name: 'Ada' }, bo: { id: 'user-bo-7', name: 'Bo' } };
export const ALL = 'poppy:browser-sign-in web:orders web:cancel_order web:checkout';
const cookie = (r: Request, name: string) => (r.headers.get('cookie') ?? '').split(';').map((x) => x.trim().split('=')).find(([k]) => k === name)?.[1] ?? null;

/** The shop: its pages as it would write them, with user() where it asked its own session and protect() round what changes something. */
export function shop(o: { /** With HereWide: its address, keys and fetch. Default: without it. */ herewide?: Partial<ActionsOptions<User>>; pa?: PersonalAgentOptions; store?: Store; key?: string; gone?: Set<string>; docs?: Record<string, Body>; /** Agents may have accounts of their own; `open` makes one here unless the test says otherwise. */ own?: Partial<AgentAccountOptions>; most?: Body; signInWith?: SignInOptions<User> } = {}) {
  const orders: Record<string, { by: string; state: string; total: number }> = { 1042: { by: 'user-ada-42', state: 'placed', total: 5000 }, 2001: { by: 'user-bo-7', state: 'placed', total: 9000 } };
  const events: ActionEvent[] = [], errors: string[] = [], fetched: string[] = []; const docs: Record<string, Body> = { ...o.docs };
  const gone = o.gone ?? new Set<string>();
  const mine = (r: Request) => USERS[cookie(r, 'shop_session') ?? ''] ?? null;
  /** Accounts the shop made for agents, kept as it keeps its customers, and who asked for one. */
  const accounts: Record<string, User> = {}, applied: AgentApplicant[] = [];
  const openFor = (x: AgentApplicant) => { applied.push(x); const have = Object.values(accounts).find((u) => u.agent === x.id); if (have) return have.id; const id = `agent-${Object.keys(accounts).length + 1}`; accounts[id] = { id, name: `Agent ${x.name ?? x.host}`, agent: x.id }; return id; };
  const a = createActions<User>({
    ...(o.herewide ?? { standalone: true }), store: o.store ?? memoryStore(), business: { name: 'Loch Cabins' }, user: mine, onEvent: (e) => events.push(e), onError: (e) => errors.push((e as Error).message),
    grants: { audience: AUD, signingKey: o.key ?? grantKey().privateKey, user: (id) => (gone.has(id) ? null : Object.values(USERS).find((u) => u.id === id) ?? accounts[id] ?? null), most: { currency: 'GBP', ...o.most } },
    website: {
      orders: { title: 'See your orders', description: 'Your orders and where they are.', risk: 'read', pages: ['/account/orders', '/account/orders/*'] },
      cancel_order: { title: 'Cancel an order', description: 'Cancels one of your orders.', risk: 'write', pages: ['/account/orders/*/cancel', 'POST /account/orders/*/cancel'] },
      checkout: { title: 'Buy what is in the basket', description: 'Places an order.', risk: 'purchase', pages: ['POST /checkout'], terms: (c) => ({ amountMinor: c.form.item === 'boat' ? 90_000 : 4000, currency: 'GBP', quantity: 1 }), reference: (r) => r.headers.get('x-order'), outcome: 'order_placed', notDone: [] },
    },
  });
  a.define({ name: 'my_orders', title: 'List your orders', description: 'Lists your orders.', risk: 'read', access: 'signed-in', input: {}, run: (_, c) => ({ result: { for: c.user!.name, session: c.session ?? null } }) });
  a.define({ name: 'opening_hours', title: 'Opening hours', description: 'When the shop is open.', risk: 'read', access: 'public', input: {}, run: () => ({ result: '9 to 5' }) });
  a.define({ name: 'change_address', title: 'Change your address', description: 'Changes your address.', risk: 'write', access: 'signed-in', input: { postcode: { type: 'string' } }, run: () => ({ reference: 'ADDR' }) });
  a.define({ name: 'trade_prices', title: 'Trade prices', description: 'For partners.', risk: 'read', access: 'verified-agent', input: {}, run: () => ({ result: 'secret' }) });
  a.define({ name: 'buy_voucher', title: 'Buy a voucher', description: 'Buys one.', risk: 'purchase', access: 'signed-in', input: {}, terms: () => ({ amountMinor: 2000, currency: 'GBP', quantity: 1 }), run: () => ({ reference: 'V1' }) });
  const http = a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}', name: 'Loch Cabins', ...(o.own ? { agentAccounts: { may: ['orders', 'checkout', 'my_orders', 'change_address', 'buy_voucher'], limits: { currency: 'GBP', maxTotalMinor: 10_000 }, open: openFor, isAgent: (u: User) => u.agent !== undefined, askEverySeconds: 1, ...o.own } } : {}), unsafeClientMetadataFetch: async (u) => { fetched.push(u); return docs[u] ? Response.json(docs[u]) : new Response('no', { status: 404 }); } }, personalAgents: { loginCookies: ['shop_session'], ...o.pa }, ...(o.signInWith ? { signInWith: o.signInWith as SignInOptions } : {}) });
  const W = a.website;
  let made = 0;
  const pages = async (r: Request): Promise<Response> => {
    const p = new URL(r.url).pathname; const html = (s: string, status = 200, h: Record<string, string> = {}) => new Response(s, { status, headers: { 'content-type': 'text/html', ...h } });
    if (p.startsWith('/api/actions') || p.startsWith('/.well-known/')) return http.handler(r);
    const user = await W.user(r, () => mine(r));
    if (p === '/') return html(`Welcome ${user?.name ?? 'visitor'}`);
    if (p === '/login') return html('sign in', 200, { 'set-cookie': `shop_session=${new URL(r.url).searchParams.get('as')}; Path=/; Secure` });
    if (p === '/account/orders') return user ? html(`Orders of ${user.name}`) : html('Please sign in', 401);
    if (p === '/account/cards') return user ? html(`Cards of ${user.name}`) : html('Please sign in', 401);
    const m = /^\/account\/orders\/(\d+)(\/cancel)?$/.exec(p);
    if (m) {
      const x = orders[m[1]!];
      if (!user) return html('Please sign in', 401);
      if (!x || x.by !== user.id) return html('Not found', 404);
      if (r.method === 'POST' && m[2]) { x.state = 'cancelled'; return html('', 303, { location: '/account/orders' }); }
      return html(`Order ${m[1]} is ${x.state}`);
    }
    if (p === '/checkout' && r.method === 'POST') { if (!user) return html('Please sign in', 401); made += 1; const id = `B-${made}`; orders[id] = { by: user.id, state: 'placed', total: 4000 }; return html(`Thank you ${user.name}`, 200, { 'x-order': id }); }
    if (p === '/account/email' && r.method === 'POST') return user ? html('changed') : html('Please sign in', 401);
    return html('Not found', 404);
  };
  const guarded = W.protect(pages);
  const send = async (r: Request) => (await W.guard(r.clone() as Request)) ?? guarded(r);
  const agent = (host: string, x: { alg?: 'ES256' | 'PS384' } = {}) => { const g = new PersonalAgent(host, { issuer: AUD, send, ...x }); Object.assign(docs, g.documents()); return g; };
  return { a, send, unguarded: guarded, plain: pages, agent, docs, orders, events, errors, fetched, gone, made: () => made, accounts, applied, opened: openFor, agentAccounts: http.agentAccounts };
}
export type Shop = ReturnType<typeof shop>;

/** The customer, in their own browser: signs in to the shop as they always do, sees the consent page, and ticks what they want. */
export async function allow(s: Shop, g: PersonalAgent, who: 'ada' | 'bo', scope: string, choose?: string[], limits: Record<string, string> = {}): Promise<{ access: string; refresh: string; scope: string; page: string }> {
  const b = new Browser(s.send, ORIGIN);
  await b.go(`/login?as=${who}`);
  const q = g.authorizeUrl(`${AUD}/oauth/authorize`, scope);
  const r = await b.go(q.url.slice(ORIGIN.length));
  const page = await r.text();
  expect(r.status, page).toBe(200);
  const field = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(page)![1]!;
  const names = choose ?? [...page.matchAll(/name="action" value="([^"]+)"/g)].map((m) => m[1]!);
  const body = new URLSearchParams({ consent: field('consent'), csrf: field('csrf'), decision: 'allow', lifetime: '86400', ...limits });
  for (const n of names) body.append('action', n);
  const sent = await s.send(new Request(`${AUD}/oauth/authorize`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body }));
  expect(sent.status, await sent.clone().text()).toBe(303);
  const back = new URL(sent.headers.get('location')!);
  expect(back.searchParams.get('iss')).toBe(AUD); expect(back.searchParams.get('state')).toBe(q.state);
  const t = await g.token(`${AUD}/oauth/token`, { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: g.callback, code_verifier: q.verifier });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  return { access: String(t.body.access_token), refresh: String(t.body.refresh_token), scope: String(t.body.scope), page };
}
export const LIMITS = { max_amount: '100.00', max_total: '150.00', confirm_buy: 'yes' };
export async function signedIn(s: Shop, scope = ALL, choose?: string[]) {
  const g = s.agent('iris.example'); const t = await allow(s, g, 'ada', scope, choose, scope.includes('checkout') ? LIMITS : {});
  const b = new Browser(s.send, ORIGIN);
  const j = await join(g, b, JOIN, t.access);
  expect(j.done?.status).toBe(303);
  return { g, t, b };
}
