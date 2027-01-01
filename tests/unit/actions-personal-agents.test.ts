/**
 * A customer's own AI assistant on a business's website and actions (personal-agents.ts, website.ts), against a small shop with an ordinary cookie sign-in of its
 * own: discovery, sign-in with the assistant's key, the website opened in the assistant's browser, and what is refused.
 *
 * Evidence: the assistant is simulated (tests/helpers/personal-agent.ts, written from the specification). Locally tested; no real assistant has used it.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActions, grantKey, memoryStore, type Store } from '../../src/actions/index';
import { areaAt, pagePatterns } from '../../src/actions/website';
import { ALL, allow, AUD, JOIN, LIMITS, ORIGIN, shop, signedIn, USERS, type Body, type Shop, type User } from '../helpers/cabin-shop';
import { Browser, join, signJwt, thumb } from '../helpers/personal-agent';

afterEach(() => { vi.useRealTimers(); });

describe('discovery', () => {
  it('publishes what an assistant needs to start, all naming one issuer and one website', async () => {
    const s = shop();
    const get = async (p: string) => { const r = await s.send(new Request(`${ORIGIN}${p}`)); expect(r.status, p).toBe(200); return await r.json() as Body; };
    const poppy = await get('/.well-known/poppy.json');
    expect(poppy).toMatchObject({ protocol_version: '1.0', organization: { name: 'Loch Cabins', domain: 'cabins.example' }, auth: { issuer: AUD }, web: { browser_session_endpoint: JOIN },
      apis: [{ type: 'openapi', url: `${AUD}/openapi.json` }, { type: 'mcp', url: `${AUD}/mcp` }] });
    const prm = await get('/.well-known/oauth-protected-resource');
    expect(prm).toMatchObject({ resource: ORIGIN, authorization_servers: [AUD] });
    const as = await get('/.well-known/oauth-authorization-server/api/actions');
    expect(as).toMatchObject({ issuer: AUD, protected_resources: [ORIGIN, AUD, `${AUD}/mcp`], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_signing_alg_values_supported: ['ES256', 'PS384'], revocation_endpoint: `${AUD}/oauth/revoke` });
    expect(as.grant_types_supported).toEqual(expect.arrayContaining(['authorization_code', 'refresh_token']));
    expect((await get('/.well-known/oauth-protected-resource/api/actions/mcp')).resource).toBe(`${AUD}/mcp`);
    // Every scope it can ask for is listed and described, with how much it matters.
    const { scopes, scope_hints } = poppy.auth as { scopes: Record<string, string>; scope_hints: Record<string, { changes: string; personal_data: boolean }> };
    for (const x of as.scopes_supported as string[]) expect(scopes[x], x).toBeTruthy();
    expect(Object.keys(scopes).sort()).toEqual(Object.keys(scope_hints).sort());
    expect(scope_hints['web:orders']).toEqual({ changes: 'none', personal_data: true }); expect(scope_hints['web:checkout']!.changes).toBe('irreversible'); expect(scope_hints['action:opening_hours']!.personal_data).toBe(false);
    // The API description says what each action needs, before anybody has signed in.
    const api = await get('/api/actions/openapi.json') as { paths: Record<string, { post: { security: unknown[] } }>; components: Body };
    expect(api.paths['/api/actions/my_orders']!.post.security).toEqual([{ customer: ['action:my_orders'] }, { customer: ['actions:read'] }]);
    expect(api.paths['/api/actions/opening_hours']!.post.security[0]).toEqual({});
  });

  it('nothing of it is there until it is asked for', async () => {
    const a = createActions<User>({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey }, user: () => null });
    a.define({ name: 'x', title: 'X', description: 'X.', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    const h = a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } });
    for (const p of ['/.well-known/poppy.json', '/.well-known/oauth-protected-resource', '/api/actions/browser-session']) expect((await h.handler(new Request(ORIGIN + p))).status, p).toBe(404);
    const as = await (await h.handler(new Request(`${ORIGIN}/.well-known/oauth-authorization-server/api/actions`))).json() as Body;
    expect(as).not.toHaveProperty('protected_resources'); expect(as.token_endpoint_auth_methods_supported).toEqual(['none']);
    expect(() => a.http('/api/actions', { personalAgents: {} })).toThrow(/authorizationServer/);
  });

  it('says so at once when areas are declared wrongly', () => {
    const w = (website: Body) => () => createActions<User>({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey }, website: website as never });
    const ok = { title: 'T', description: 'D.', risk: 'read', pages: ['/x'] };
    expect(w({ x: ok })).not.toThrow();
    expect(w({ x: { ...ok, pages: ['POST /x'] } })).toThrow(/only reads/); expect(w({ x: { ...ok, risk: 'write' } })).toThrow(/name the request/); expect(w({ x: { ...ok, risk: 'purchase', pages: ['POST /x'] } })).toThrow(/terms/);
    expect(w({ x: ok, y: ok })).toThrow(/two areas/); expect(w({ 'X-1': ok })).toThrow(/not a name/); expect(w({ x: { ...ok, pages: ['/a*b'] } })).toThrow(/whole part/); expect(w({ website_sign_in: ok })).toThrow(/not a name/);
    expect(() => createActions<User>({ standalone: true, website: { x: ok } as never })).toThrow(/grants/);
  });
});

describe('a page belongs to one area, the most exact one', () => {
  const at = (m: string, p: string) => areaAt(pagePatterns({ account: { risk: 'read', pages: ['/account/**'] }, orders: { risk: 'read', pages: ['/account/orders', '/account/orders/*'] }, cancel: { risk: 'write', pages: ['POST /account/orders/*/cancel'] } }), m, p);
  it('a wide area never opens what a narrow one keeps apart, and odd addresses belong to none', () => {
    expect(at('GET', '/account/orders')?.area).toBe('orders'); expect(at('GET', '/account/orders/')?.area).toBe('orders'); expect(at('HEAD', '/account/orders/7')).toEqual({ area: 'orders', params: ['7'] });
    expect(at('GET', '/account/cards')?.area).toBe('account'); expect(at('GET', '/account')?.area).toBe('account'); expect(at('GET', '/account/orders/7/x')?.area).toBe('account');
    expect(at('POST', '/account/orders/7/cancel')?.area).toBe('cancel'); expect(at('POST', '/account/orders/7')).toBeNull(); expect(at('DELETE', '/account/orders/7/cancel')).toBeNull();
    for (const p of ['/account/orders/7%2F..%2Fcards', '/account//orders', '/account/orders/%5Ccards', '/accounts', '/ACCOUNT/orders', '//account/orders']) expect(at('GET', p) === null || at('GET', p)!.area === 'none', p).toBe(true);
  });
});

describe.each(['ES256', 'PS384'] as const)('an assistant with a %s key', (alg) => {
  it('is allowed by the customer, uses an action and the website, and its sign-in stops when it signs out', async () => {
    const s = shop(); const g = s.agent('iris.example', { alg });
    const t = await allow(s, g, 'ada', `${ALL} action:my_orders`, undefined, LIMITS);
    expect(t.page).toContain('An assistant from iris.example'); expect(t.page).toContain('has proved it is from there with its own key'); expect(t.page).toContain('Only continue if you asked it to');
    expect(t.scope.split(' ').sort()).toEqual(`${ALL} action:my_orders`.split(' ').sort());
    const r = await g.call('POST', `${AUD}/my_orders`, { token: t.access, body: {} });
    expect(await r.json()).toMatchObject({ status: 'done', result: { for: 'Ada', session: { id: g.sid, user: g.sub } } });
    const b = new Browser(s.send, ORIGIN);
    const j = await join(g, b, JOIN, t.access);
    expect(j.done!.headers.get('location')).toBe('/');
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Ada');
    expect(await (await b.go('/account/orders/1042')).text()).toBe('Order 1042 is placed');
    // Signing out at the shop: the refresh token is revoked, and the browser is signed out with the next page it opens.
    const out = await s.send(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh, token_type_hint: 'refresh_token', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: g.assertion() }) }));
    expect(out.status).toBe(200);
    expect((await b.go('/account/orders')).status).toBe(401);
    expect((await g.call('POST', `${AUD}/my_orders`, { token: t.access, body: {} })).status).toBe(401);
  });
});

describe('on the website, an assistant can do what the customer allowed and nothing else', () => {
  it('opens only the areas allowed: every other page meets it as somebody who is not signed in', async () => {
    const s = shop(); const { b } = await signedIn(s, 'poppy:browser-sign-in web:orders');
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Ada');
    expect(await (await b.go('/')).text()).toBe('Welcome visitor');
    expect((await b.go('/account/cards')).status).toBe(401);
    // Nor the page where the customer sees and stops their assistants.
    const own = await b.go('/api/actions/oauth/permissions'); expect(own.status).toBe(303); expect(own.headers.get('location')).toContain('/login');
    // Another customer's order stays that customer's: the shop's own check, with the customer the grant names.
    expect((await b.go('/account/orders/2001')).status).toBe(404);
    // Not allowed: the page says what is missing, so that the assistant can ask for it.
    const no = await b.go('/account/orders/1042/cancel', { form: { why: 'late' } });
    expect(no.status).toBe(403); expect(await no.text()).toContain('web:cancel_order');
    expect(s.orders[1042]!.state).toBe('placed');
    // Changes outside every area are refused, whatever the page behind them would do.
    expect((await b.go('/account/email', { form: { email: 'x@evil.example' } })).status).toBe(403);
    expect((await b.go('/checkout', { form: { item: 'mug' } })).status).toBe(403);
    expect(s.made()).toBe(0);
  });

  it('is refused the same without the middleware: the check is where the change is made', async () => {
    const s = shop(); const { b } = await signedIn(s, 'poppy:browser-sign-in web:orders');
    const bare = new Browser(s.unguarded, ORIGIN); bare.jar = b.jar;
    expect((await bare.go('/account/orders/1042/cancel', { form: {} })).status).toBe(403);
    expect((await bare.go('/account/email', { form: {} })).status).toBe(403);
    // And without protect() too: nobody is signed in while something is being changed.
    const plain = new Browser(s.plain, ORIGIN); plain.jar = b.jar;
    expect((await plain.go('/account/orders/1042/cancel', { form: {} })).status).toBe(401);
    expect((await plain.go('/account/email', { form: {} })).status).toBe(401);
    expect(s.orders[1042]!.state).toBe('placed');
  });

  it('changes something it was allowed to, once decided, and the business sees it', async () => {
    const s = shop(); const { b } = await signedIn(s);
    expect(await (await b.go('/account/orders/1042/cancel')).text()).toContain('Order 1042');
    const r = await b.go('/account/orders/1042/cancel', { form: { csrf: 'abc' } });
    expect(r.status).toBe(303); expect(s.orders[1042]!.state).toBe('cancelled');
    const e = s.events.filter((x) => x.action === 'cancel_order' && x.risk === 'write');
    expect(e).toHaveLength(1); expect(e[0]).toMatchObject({ via: 'browser', agent: 'iris.example', status: 'done', grant: { agent: 'iris.example', verified: true } });
    // The shop saying no is recorded as not done, and the assistant gets the shop's own answer.
    const no = await b.go('/account/orders/2001/cancel', { form: {} });
    expect(no.status).toBe(404); expect(s.events.at(-1)).toMatchObject({ action: 'cancel_order', status: 'failed' }); expect(s.orders[2001]!.state).toBe('placed');
  });

  it('buys within the customer\'s limits, never over them, and the same order once', async () => {
    const s = shop(); const { b } = await signedIn(s);
    const buy = (f: Record<string, string>) => b.go('/checkout', { form: f });
    const first = await buy({ item: 'mug', csrf: '1' });
    expect(await first.text()).toBe('Thank you Ada');
    expect(s.events.at(-1)).toMatchObject({ action: 'checkout', risk: 'purchase', status: 'done', reference: 'B-1', amountMinor: 4000, currency: 'GBP' });
    // The same form again (a new one-time token): not a second order.
    const twice = await buy({ item: 'mug', csrf: '2' });
    expect(twice.status).toBe(200); expect(await twice.text()).toContain('Reference: B-1'); expect(s.made()).toBe(1);
    // £900 is over the £100 for one order; £40 + £40 + £40 + £40 is over the £150 in all.
    expect((await buy({ item: 'boat' })).status).toBe(403);
    expect((await buy({ item: 'plate' })).status).toBe(200); expect((await buy({ item: 'bowl' })).status).toBe(200);
    expect((await buy({ item: 'jug' })).status).toBe(403); expect(s.made()).toBe(3);
  });

  it('twenty copies of one order at the same moment make one, and twenty different ones stay within the total', async () => {
    const s = shop(); const { b } = await signedIn(s);
    const all = await Promise.all(Array.from({ length: 20 }, () => b.go('/checkout', { form: { item: 'mug' } })));
    expect(all.every((r) => r.status === 200)).toBe(true); expect(s.made()).toBe(1);
    const more = await Promise.all(Array.from({ length: 20 }, (_, i) => b.go('/checkout', { form: { item: `m${i}` } })));
    expect(more.filter((r) => r.status === 200)).toHaveLength(2); expect(s.made()).toBe(3);
  });

  it('does not change what people see and do', async () => {
    const s = shop(); await signedIn(s);
    const ada = new Browser(s.send, ORIGIN);
    expect(await (await ada.go('/')).text()).toBe('Welcome visitor'); expect((await ada.go('/account/orders')).status).toBe(401);
    await ada.go('/login?as=ada');
    expect(await (await ada.go('/account/cards')).text()).toBe('Cards of Ada');
    expect((await ada.go('/account/email', { form: { email: 'a@b.example' } })).status).toBe(200);
    // Two of the same, on purpose, as a person may; no limit of an assistant's applies.
    await ada.go('/checkout', { form: { item: 'boat' } }); await ada.go('/checkout', { form: { item: 'boat' } });
    expect(s.made()).toBe(2); expect(s.events.filter((e) => e.action === 'checkout')).toHaveLength(0);
  });

  it('act() does the same for code that is given no request', async () => {
    const s = shop(); const { b } = await signedIn(s);
    const h = new Headers({ cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'next-action': 'abc' });
    let ran = 0;
    const who = () => s.a.website.user(h, () => USERS.bo!, 'orders');
    expect(await who()).toBeNull(); // sending something: nobody until it is decided
    const done = await s.a.website.act('cancel_order', h, { order: 1042 }, async () => { ran += 1; return (await who())?.name; });
    expect(done).toMatchObject({ status: 'done', result: 'Ada' });
    const person = await s.a.website.act('cancel_order', new Headers(), {}, async () => { ran += 1; return 'person'; });
    expect(person).toMatchObject({ status: 'done', result: 'person' }); expect(ran).toBe(2);
    h.delete('next-action');
    expect((await who())?.name).toBe('Ada'); expect(await s.a.website.user(h, () => USERS.bo!)).toBeNull();
    const less = shop(); const x = await signedIn(less, 'poppy:browser-sign-in web:orders');
    expect(await less.a.website.act('cancel_order', new Headers({ cookie: [...x.b.jar].map(([k, v]) => `${k}=${v}`).join('; ') }), {}, () => { ran += 1; })).toMatchObject({ status: 'refused', reason: 'grant_scope' });
    expect(ran).toBe(2);
  });
});

describe('the customer and the business can end it at any moment', () => {
  it('revoked by the customer, by the business, by turning it all off, or by closing the account: the next page is refused', async () => {
    for (const end of [
      async (s: Shop) => { const [x] = await s.a.grants.list({ user: USERS.ada! }); expect(await s.a.grants.revoke(x!.id, { user: USERS.ada! })).toBe(true); },
      async (s: Shop) => { await s.a.grants.revokeAll({ user: USERS.ada! }); },
      async (s: Shop) => { await s.a.grants.disable(); },
      async (s: Shop) => { s.gone.add('user-ada-42'); },
    ]) {
      const s = shop(); const { b, g, t } = await signedIn(s);
      expect((await b.go('/account/orders')).status).toBe(200);
      await end(s);
      expect((await b.go('/account/orders')).status).toBe(401); expect((await b.go('/checkout', { form: { item: 'mug' } })).status).toBe(401); expect(s.made()).toBe(0);
      const again = await join(g, new Browser(s.send, ORIGIN), JOIN, t.access);
      if (again.done) { const n = new Browser(s.send, ORIGIN); const j = await join(g, n, JOIN, t.access); expect(j.done?.status).toBe(303); expect((await n.go('/account/orders')).status).toBe(401); } else expect(again.authorised.status).toBe(401);
    }
  });

  it('ends with the time the customer gave, and with the browser\'s own hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = shop(); const { b } = await signedIn(s);
    vi.setSystemTime(Date.now() + 59 * 60_000); expect((await b.go('/account/orders')).status).toBe(200);
    vi.setSystemTime(Date.now() + 2 * 60_000); expect((await b.go('/account/orders')).status).toBe(401);
    // An earlier sign-in never comes back in its place.
    b.jar.set('shop_session', 'bo'); expect((await b.go('/account/orders')).status).toBe(401); expect(await (await b.go('/')).text()).toBe('Welcome visitor');
  });

  it('signing out on the website ends this browser only', async () => {
    const s = shop(); const { b, g, t } = await signedIn(s);
    const had = b.jar.get('__Host-herewide-agent')!;
    expect(await s.a.website.end(new Request(ORIGIN, { headers: { cookie: `__Host-herewide-agent=${had}` } }))).toMatch(/^__Host-herewide-agent=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    expect((await b.go('/account/orders')).status).toBe(401);
    expect((await g.call('POST', `${AUD}/mcp`, { token: t.access, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(200);
  });
});

describe('in front of a site whose own check sends everybody without an account to its sign-in page', () => {
  /** Next.js's NextResponse, as far as it is used: what is passed on to the page is in "on". */
  const Onward = { next: (i?: { request?: { headers?: Headers } }) => new Response('page', { headers: { on: i?.request?.headers?.get('x-herewide-page') ? 'with the page' : 'plain' } }) };
  const gate = (more: (r: Request) => Response | null = () => null) => { const asked: Request[] = []; return { asked, yours: async (r: Request, event?: unknown) => { asked.push(r); void event; return more(r) ?? (/shop_session=/.test(r.headers.get('cookie') ?? '') ? new Response('page', { headers: { on: 'yours' } }) : new Response(null, { status: 307, headers: { location: `${ORIGIN}/login?next=/x` } })); } }; };
  const req = (b: Browser | null, path: string, method = 'GET', cookie = '') => new Request(ORIGIN + path, { method, headers: { cookie: [...(b ? [...b.jar].map(([k, v]) => `${k}=${v}`) : []), cookie].filter(Boolean).join('; ') } });

  it('people are answered by your check alone, with the very request and what comes after it', async () => {
    const s = shop(), g = gate(), event = {}; const seen: unknown[] = [];
    const front = s.a.website.front<[unknown]>(Onward, (r: Request, e: unknown) => { seen.push(e); return g.yours(r); });
    const visitor = req(null, '/account/orders'), known = req(null, '/account/orders', 'GET', 'shop_session=bo');
    expect((await front(visitor, event)).headers.get('location')).toBe(`${ORIGIN}/login?next=/x`); expect((await front(known, event)).headers.get('on')).toBe('yours');
    expect(g.asked[0]).toBe(visitor); expect(g.asked[1]).toBe(known); expect(seen).toEqual([event, event]);
  });
  it('an assistant gets to what its customer allowed, to look and to change, and nowhere else', async () => {
    const s = shop(); const { b } = await signedIn(s); const g = gate(), front = s.a.website.front(Onward, g.yours);
    for (const [path, method] of [['/account/orders', 'GET'], ['/account/orders/7/cancel', 'POST']] as const) { const r = await front(req(b, path, method)); expect([r.status, r.headers.get('on')], path).toEqual([200, 'with the page']); }
    expect(g.asked).toHaveLength(2); // yours ran all the same
    // Not allowed, not an area, and an area nobody allowed: your check, or HereWide's own refusal.
    expect((await front(req(b, '/account/security'))).headers.get('location')).toContain('/login'); expect((await front(req(b, '/account/security', 'POST'))).status).toBe(403);
    expect((await front(req(b, '/account/cards'))).status).not.toBe(200);
    // Withdrawn, and a made-up cookie: never past your check.
    b.jar.set('__Host-herewide-agent', `s.${'A'.repeat(43)}.${'A'.repeat(32)}`); expect((await front(req(b, '/account/orders'))).status).toBe(401);
  });
  it('only "not signed in" is passed over: every other answer of yours is kept', async () => {
    const s = shop(); const { b } = await signedIn(s); const to = (location: string) => new Response(null, { status: 308, headers: { location } });
    for (const [answer, kept] of [[to('/en/account/orders'), true], [to('https://cabins.example/closed-today'), true], [new Response('blocked', { status: 403 }), true], [new Response('slow down', { status: 429 }), true],
      [to('/login'), false], [to('/api/auth/signin?callbackUrl=/x'), false], [to('/en/sign-in'), false], [new Response('{}', { status: 401 }), false]] as Array<[Response, boolean]>) {
      const r = await s.a.website.front(Onward, () => answer)(req(b, '/account/orders'));
      expect(r === answer, `${answer.status} ${answer.headers.get('location')}`).toBe(kept);
    }
    // Yours says nothing at all, as a proxy may: the request goes on.
    expect((await s.a.website.front(Onward, () => undefined)(req(b, '/account/orders'))).headers.get('on')).toBe('with the page');
  });
  it('a sign-in page of any name is known from the plan, and HereWide\'s own addresses are open to those your check does not know', async () => {
    const a = createActions<User>({ standalone: true, places: { actions: '/api/actions', signIn: '/anmelden?weiter={return}' } }); const g = gate(() => new Response(null, { status: 307, headers: { location: '/anmelden?weiter=/x' } })), front = a.website.front(Onward, g.yours);
    for (const p of ['/api/actions', '/api/actions/mcp', '/.well-known/poppy.json']) expect((await front(req(null, p))).status, p).toBe(200);
    // Yours is asked for them too: what it takes off or sets on a request is true for HereWide's addresses as well, and so is a limit of yours.
    expect(g.asked).toHaveLength(3); expect((await front(req(null, '/api/actionsx'))).status).toBe(307);
    const plain = createActions<User>({ standalone: true, places: { actions: '/api/actions' } }); expect((await plain.website.front(Onward, g.yours)(req(null, '/api/actions'))).status).toBe(307); // nobody said that this page is where people sign in
    expect(() => a.website.front(undefined as never)).toThrow(/website\.front needs NextResponse/);
  });
});

describe('joining a browser', () => {
  it('knows its own addresses from the site\'s: only those go past a check that wants an account', () => {
    const s = shop(); const own = (path: string) => s.a.website.own(new Request(`${ORIGIN}${path}`)); const at = new URL(AUD).pathname;
    for (const p of [at, `${at}/mcp`, `${at}/oauth/authorize`, '/.well-known/poppy.json', `/.well-known/oauth-authorization-server${at}`, '/.well-known/oauth-protected-resource', '/.well-known/ucp']) expect(own(p), p).toBe(true);
    for (const p of ['/', '/account', `${at}x`, `${at}/../account`, `${at}/%2e%2e/account`, '/.well-known/security.txt', '/.well-known/apple-app-site-association', '/.well-known/poppy.json.bak', '/account?next=/api/actions']) expect(own(p), p).toBe(false);
  });
  it('without a customer: the website knows which assistant it is, and a sign-in the browser already has stays', async () => {
    const s = shop(); const g = s.agent('iris.example'); const b = new Browser(s.send, ORIGIN);
    await b.go('/login?as=bo');
    expect((await join(g, b, JOIN)).done!.status).toBe(303);
    const r = new Request(ORIGIN, { headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    expect(await s.a.website.agent(r)).toMatchObject({ name: 'iris.example', signedIn: false });
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Bo');
    expect(await s.a.website.agent(new Request(ORIGIN))).toBeNull();
  });

  it('for a customer: a sign-in the browser had before is replaced', async () => {
    const s = shop(); const g = s.agent('iris.example'); const t = await allow(s, g, 'ada', 'poppy:browser-sign-in web:orders'); const b = new Browser(s.send, ORIGIN);
    await b.go('/login?as=bo');
    await join(g, b, JOIN, t.access);
    expect(b.jar.has('shop_session')).toBe(false); b.jar.set('shop_session', 'bo');
    expect(await (await b.go('/account/orders')).text()).toBe('Orders of Ada'); expect((await b.go('/account/cards')).status).toBe(401);
  });

  it('needs the scope for it, and a code of this website, this browser and this minute, once', async () => {
    const s = shop(); const g = s.agent('iris.example');
    const t = await allow(s, g, 'ada', 'web:orders'); const b = new Browser(s.send, ORIGIN);
    const no = await join(g, b, JOIN, t.access);
    expect(no.authorised.status).toBe(403); expect(no.authorised.headers.get('www-authenticate')).toMatch(/error="insufficient_scope", scope="poppy:browser-sign-in"/);
    const full = await allow(s, g, 'ada', 'poppy:browser-sign-in web:orders');
    const authorise = (code: unknown, token: string | null = full.access) => g.call('POST', `${JOIN}/authorize`, { token, body: { code } });
    const open = async (x: Browser) => { const r = await x.go('/api/actions/browser-session'); return { r, code: /value="([^"]+)"/.exec(await r.text())![1]! }; };
    // The page itself: kept nowhere, framed nowhere, and tied to this browser.
    const { r, code } = await open(b);
    expect(r.headers.get('cache-control')).toBe('no-store'); expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'"); expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.getSetCookie()).toEqual([expect.stringMatching(/^__Host-poppy_join=[\w-]{43}; Path=\/; Max-Age=60; HttpOnly; SameSite=Strict; Secure$/)]);
    for (const bad of ['', 'bc_x', null, 7, `${code.slice(0, -2)}AA`, code.replace(/^bc_\w/, 'bc_z')]) expect((await authorise(bad)).status, String(bad)).toBe(400);
    expect((await authorise(code)).status).toBe(204); expect((await authorise(code)).status).toBe(400);
    // An attacker's authorised code in somebody else's browser joins nothing (10.6), and is used up by it: it cannot be tried again with a cookie taken later.
    const victim = new Browser(s.send, ORIGIN); await open(victim);
    expect((await victim.go('/api/actions/browser-session', { form: { code } })).status).toBe(400); expect(victim.jar.has('__Host-herewide-agent')).toBe(false);
    expect((await b.go('/api/actions/browser-session', { form: { code } })).status).toBe(400); expect(b.jar.has('__Host-herewide-agent')).toBe(false);
    const x = new Browser(s.send, ORIGIN), one = await open(x); expect((await authorise(one.code)).status).toBe(204);
    expect((await x.go('/api/actions/browser-session', { form: { code: one.code }, headers: { origin: 'https://evil.example' } })).status).toBe(403); expect((await x.go('/api/actions/browser-session', { form: { code: one.code } })).status).toBe(400);
    const good = await open(x); expect((await authorise(good.code)).status).toBe(204); const kept = x.jar.get('__Host-poppy_join')!;
    expect((await x.go('/api/actions/browser-session', { form: { code: good.code } })).status).toBe(303);
    x.jar.set('__Host-poppy_join', kept); expect((await x.go('/api/actions/browser-session', { form: { code: good.code } })).status).toBe(400);
    // Submitted before it was authorised: used up all the same.
    const c = new Browser(s.send, ORIGIN); const early = await open(c);
    expect((await c.go('/api/actions/browser-session', { form: { code: early.code } })).status).toBe(400); expect((await authorise(early.code)).status).toBe(400);
    vi.useFakeTimers({ toFake: ['Date'] }); const late = await open(new Browser(s.send, ORIGIN)); vi.setSystemTime(Date.now() + 61_000);
    expect((await authorise(late.code, null)).status).toBe(400);
  });

  it('a made-up or copied-and-changed cookie is nobody', async () => {
    const s = shop(); const { b } = await signedIn(s); const real = b.jar.get('__Host-herewide-agent')!;
    for (const v of ['x', `s.${'a'.repeat(43)}.${'b'.repeat(32)}`, real.replace(/^s/, 'o'), `${real.slice(0, -1)}${real.endsWith('A') ? 'B' : 'A'}`]) { b.jar.set('__Host-herewide-agent', v); expect((await b.go('/account/orders')).status, v).toBe(401); }
  });
});

describe('the proof on each request (5.3)', () => {
  it('everything that does not hold is 400 invalid_session, and nothing is done', async () => {
    const s = shop(); const g = s.agent('iris.example'), other = s.agent('other.example'); const t = await allow(s, g, 'ada', 'action:my_orders action:change_address');
    const url = `${AUD}/my_orders`; const n = Math.floor(Date.now() / 1000);
    const direct = signJwt({ typ: 'poppy-session+jwt', kid: thumb(g.delegated.jwk) }, { iss: g.clientId, aud: AUD, sid: 'a', sub: 'b', htm: 'POST', htu: url, iat: n, jti: 'c' }, g.delegated.key);
    const copied = g.session('POST', url, t.access);
    expect((await g.call('POST', url, { token: t.access, body: {}, session: copied })).status).toBe(200);
    const bad: Record<string, string> = {
      'used twice': copied, 'no delegation': direct, 'not a token': 'x.y.z', 'for another business': g.session('POST', url, t.access, { claims: { aud: 'https://other-shop.example' } }), 'aud as a list': g.session('POST', url, t.access, { claims: { aud: [AUD] } }),
      'for another method': g.session('GET', url, t.access), 'for another address': g.session('POST', `${AUD}/change_address`, t.access), 'for another host': g.session('POST', url.replace('cabins', 'evil'), t.access), 'old': g.session('POST', url, t.access, { claims: { iat: n - 70 } }), 'from tomorrow': g.session('POST', url, t.access, { claims: { iat: n + 90 } }),
      'without ath': g.session('POST', url), 'with ath of another token': g.session('POST', url, 'other'), 'of another type': g.session('POST', url, t.access, { header: { typ: 'jwt' } }), 'with another kid': g.session('POST', url, t.access, { header: { kid: 'x' } }),
      'delegation expired': g.session('POST', url, t.access, { dlg: g.delegation({ iat: n - 7200, exp: n - 5 }) }), 'delegation of 25 hours': g.session('POST', url, t.access, { dlg: g.delegation({ exp: n + 90_000 }) }), 'delegation by somebody else': g.session('POST', url, t.access, { dlg: other.delegation({ cnf: { jwk: g.delegated.jwk } }) }),
      'delegation signed by another key': g.session('POST', url, t.access, { dlg: signJwt({ typ: 'poppy-delegation+jwt', kid: 'main-1' }, { iss: g.clientId, cnf: { jwk: g.delegated.jwk }, iat: n, exp: n + 60, jti: 'x' }, g.delegated.key) }), 'delegation for another key': g.session('POST', url, t.access, { dlg: g.delegation({ cnf: { jwk: other.delegated.jwk } }) }),
      'an assertion as delegation': g.session('POST', url, t.access, { dlg: g.assertion({ cnf: { jwk: g.delegated.jwk } }) }), 'token of another assistant': other.session('POST', url, t.access), 'critical extension': g.session('POST', url, t.access, { header: { crit: ['x'] } }),
    };
    for (const [why, session] of Object.entries(bad)) { const r = await g.call('POST', url, { token: t.access, body: {}, session }); expect(r.status, why).toBe(400); expect((await r.json() as Body).error, why).toBe('invalid_session'); }
    const v = await g.call('POST', url, { token: t.access, body: {}, headers: { 'poppy-version': '2.0' } }); expect(v.status).toBe(400); expect((await v.json() as Body).error).toBe('version_unsupported');
  });

  it('a stolen token changes nothing without the assistant\'s key, and works for no other assistant', async () => {
    const s = shop(); const g = s.agent('iris.example'), thief = s.agent('thief.example'); const t = await allow(s, g, 'ada', 'action:my_orders action:change_address action:buy_voucher', undefined, LIMITS);
    const bare = (name: string, body: Body) => s.send(new Request(`${AUD}/${name}`, { method: 'POST', headers: { authorization: `Bearer ${t.access}`, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify(body) }));
    for (const [n, b] of [['change_address', { postcode: 'X' }], ['buy_voucher', {}]] as const) expect(await (await bare(n, b)).json(), n).toMatchObject({ status: 'refused', reason: 'grant_agent' });
    expect((await thief.call('POST', `${AUD}/my_orders`, { token: t.access, body: {} })).status).toBe(400);
    expect(await (await g.call('POST', `${AUD}/change_address`, { token: t.access, body: { postcode: 'X' } })).json()).toMatchObject({ status: 'done' });
    expect(await (await g.call('POST', `${AUD}/buy_voucher`, { token: t.access, body: {} })).json()).toMatchObject({ status: 'done', reference: 'V1' });
    // Not in the grant: said the standard way, with what is missing.
    const less = await allow(s, g, 'ada', 'action:my_orders'); const no = await g.call('POST', `${AUD}/change_address`, { token: less.access, body: { postcode: 'X' } });
    expect(no.status).toBe(403); expect(no.headers.get('www-authenticate')).toContain('error="insufficient_scope", scope="action:change_address"');
    const out = await g.call('POST', `${AUD}/my_orders`, { body: {} }); expect(out.status).toBe(401); expect(out.headers.get('www-authenticate')).toMatch(/^Bearer scope="action:my_orders"/);
  });

  it('proving a domain is not being trusted: anybody has one', async () => {
    const s = shop({ pa: { trust: ['partner.example'] } }); const g = s.agent('stranger.example'), p = s.agent('partner.example');
    expect(await (await g.call('POST', `${AUD}/opening_hours`, { body: {} })).json()).toMatchObject({ status: 'done' });
    expect((await g.call('POST', `${AUD}/trade_prices`, { body: {} })).status).toBe(403);
    // Nor with a customer's grant: a stranger could be its own customer.
    const t = await allow(s, g, 'bo', 'action:trade_prices'); expect((await g.call('POST', `${AUD}/trade_prices`, { token: t.access, body: {} })).status).toBe(403);
    expect(await (await p.call('POST', `${AUD}/trade_prices`, { body: {} })).json()).toMatchObject({ status: 'done', result: 'secret' });
  });
});

describe('the assistant\'s own sign-in at the token endpoint', () => {
  it('its key is needed for a code, a refresh and a revocation, and every assertion is used once, for this issuer', async () => {
    const s = shop(); const g = s.agent('iris.example'), other = s.agent('other.example'); const t = await allow(s, g, 'ada', 'action:my_orders'); const T = `${AUD}/oauth/token`; const n = Math.floor(Date.now() / 1000);
    const refresh = (a: string | null) => g.token(T, { grant_type: 'refresh_token', refresh_token: t.refresh }, a);
    const used = g.assertion();
    for (const [why, a] of Object.entries({ none: null, 'to the token endpoint': g.assertion({ aud: T }), 'to a list': g.assertion({ aud: [AUD] }), expired: g.assertion({ iat: n - 400, exp: n - 100 }), 'six minutes': g.assertion({ exp: n + 360 }), 'without jti': g.assertion({ jti: undefined }), 'for somebody else': g.assertion({ sub: other.clientId }), 'by another client': other.assertion(), 'a delegation': g.delegation({ sub: g.clientId, aud: AUD }) })) {
      const r = await refresh(a); expect(r.status, why).toBe(401); expect(r.body.error, why).toBe('invalid_client');
    }
    const ok = await refresh(used); expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await g.token(T, { grant_type: 'refresh_token', refresh_token: String(ok.body.refresh_token) }, used)).body.error).toBe('invalid_client');
    const none = await s.send(new Request(`${AUD}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: String(ok.body.refresh_token), client_id: g.clientId }) }));
    expect(none.status).toBe(401);
    expect((await g.call('POST', `${AUD}/my_orders`, { token: String(ok.body.access_token), body: {} })).status).toBe(200);
  });

  it('a token for the MCP endpoint is good there and nowhere else', async () => {
    const s = shop(); const g = s.agent('iris.example'); const t = await allow(s, g, 'ada', 'poppy:browser-sign-in web:orders action:my_orders');
    const m = await g.token(`${AUD}/oauth/token`, { grant_type: 'refresh_token', refresh_token: t.refresh, resource: `${AUD}/mcp` }); expect(m.status, JSON.stringify(m.body)).toBe(200);
    const token = String(m.body.access_token);
    const rpc = (method: string, params: Body = {}) => g.call('POST', `${AUD}/mcp`, { token, body: { jsonrpc: '2.0', id: 1, method, params } });
    expect(((await (await rpc('tools/list')).json() as Body).result as { tools: Array<{ name: string }> }).tools.map((x) => x.name).sort(), 'the action, and the area of the website as a tool').toEqual(['my_orders', 'orders']);
    expect((await (await rpc('tools/call', { name: 'my_orders', arguments: {} })).json() as Body).result).toMatchObject({ structuredContent: { status: 'done' } });
    const no = await rpc('tools/call', { name: 'change_address', arguments: { postcode: 'x' } }); expect(no.status).toBe(403); expect(no.headers.get('www-authenticate')).toContain('scope="action:change_address"');
    expect((await g.call('POST', `${AUD}/my_orders`, { token, body: {} })).status).toBe(401);
    expect((await join(g, new Browser(s.send, ORIGIN), JOIN, token)).authorised.status).toBe(401);
    expect((await g.token(`${AUD}/oauth/token`, { grant_type: 'refresh_token', refresh_token: String(m.body.refresh_token), resource: 'https://evil.example' })).body.error).toBe('invalid_target');
  });

  it('asks only for what is offered, never gets more, and an assistant you do not accept gets nothing', async () => {
    const s = shop(); const g = s.agent('iris.example'); const b = new Browser(s.send, ORIGIN); await b.go('/login?as=ada');
    for (const scope of [null, 'orders:read', 'action:my_orders web:nothing']) { const r = await b.go(g.authorizeUrl(`${AUD}/oauth/authorize`, scope ?? '', scope === null ? { scope: null } : {}).url.slice(ORIGIN.length)); expect(r.status).toBe(400); const p = await r.text(); expect(p).toContain('invalid_scope'); expect(p).toContain('https://iris.example/oauth/callback?error=invalid_scope'); }
    // actions:read is for actions: the website is never part of it.
    const t = await allow(s, g, 'ada', 'actions:read'); expect(t.page).not.toContain('value="orders"');
    const only = shop({ pa: { accept: ['muse.example'] } }); const x = only.agent('iris.example'); const c = new Browser(only.send, ORIGIN); await c.go('/login?as=ada');
    expect((await c.go(x.authorizeUrl(`${AUD}/oauth/authorize`, 'action:my_orders').url.slice(ORIGIN.length))).status).toBe(400); expect((await x.call('POST', `${AUD}/opening_hours`, { body: {} })).status).toBe(400);
  });

  it('its keys and return addresses are on its own domain, or it is not accepted', async () => {
    for (const over of [{ jwks_uri: 'https://keys.example/jwks.json' }, { jwks_uri: 'http://iris.example/jwks.json' }, { jwks_uri: undefined }, { redirect_uris: ['https://evil.example/cb'] }, { client_secret: 'x' }]) {
      const s = shop(); const g = s.agent('iris.example'); Object.assign(s.docs, g.documents(over)); const b = new Browser(s.send, ORIGIN); await b.go('/login?as=ada');
      const r = await b.go(g.authorizeUrl(`${AUD}/oauth/authorize`, 'action:my_orders', over.redirect_uris ? { redirect_uri: over.redirect_uris[0]! } : {}).url.slice(ORIGIN.length)); expect(r.status, JSON.stringify(over)).toBe(400);
      expect(await r.text()).not.toContain('evil.example/cb');
    }
  });
});

describe('when something is away', () => {
  it('without the store nothing of the customer is shown and nothing is changed; people go on', async () => {
    let down = false; const m = memoryStore(); const store: Store = { claim: async (...a) => { if (down) throw new Error('store is away'); return m.claim(...a); }, swap: async (...a) => { if (down) throw new Error('store is away'); return m.swap(...a); } };
    const s = shop({ store }); const { b } = await signedIn(s); down = true;
    expect((await b.go('/account/orders')).status).toBe(503); expect((await b.go('/checkout', { form: { item: 'mug' } })).status).toBe(503); expect(s.made()).toBe(0);
    const ada = new Browser(s.send, ORIGIN); await ada.go('/login?as=ada'); expect(await (await ada.go('/account/orders')).text()).toBe('Orders of Ada'); await ada.go('/checkout', { form: { item: 'mug' } }); expect(s.made()).toBe(1);
    down = false; expect((await b.go('/account/orders')).status).toBe(200);
  });

  it('when the assistant\'s keys cannot be read it is told to come back, not that it is wrong', async () => {
    const s = shop(); const g = s.agent('iris.example'); delete s.docs['https://iris.example/jwks.json'];
    const r = await g.call('POST', `${AUD}/opening_hours`, { body: {} }); expect(r.status).toBe(503); expect(r.headers.get('retry-after')).toBe('15');
  });

  it('a browser signed in on one server is known to another, with nothing about the customer in the store', async () => {
    const kept: string[] = []; const m = memoryStore(); const store: Store = { claim: (k, v, n) => { kept.push(k, v); return m.claim(k, v, n); }, swap: (k, a, z, n) => { if (z) kept.push(z); return m.swap(k, a, z, n); } };
    const key = grantKey().privateKey; const one = shop({ store, key }), two = shop({ store, key }); const { b } = await signedIn(one);
    const there = new Browser(two.send, ORIGIN); there.jar = b.jar; expect(await (await there.go('/account/orders')).text()).toBe('Orders of Ada');
    expect(kept.join(' ')).not.toContain('user-ada-42'); expect(kept.join(' ')).not.toContain(b.jar.get('__Host-herewide-agent')!.split('.')[1]!);
  });
});

describe('a scope is described once', () => {
  it('where an action has no title of its own, and where a title ends as a sentence does', async () => {
    const a = createActions<User>({ standalone: true, grants: { audience: AUD, signingKey: grantKey().privateKey }, user: () => null, website: { looks: { title: 'See your hires.', description: 'See your hires.', risk: 'read', pages: ['/hires'] }, trips: { title: 'Your trips.', description: 'Opens them.', risk: 'read', pages: ['/trips'] } } });
    const define = (name: string, title: string | undefined, description: string) => a.define({ name, ...(title === undefined ? {} : { title }), description, risk: 'read', access: 'public', input: {}, run: () => ({}) });
    const free = 'Which bikes are free to hire on a day, and what each costs.';
    define('free_bikes', free, free); define('prices', 'Prices', 'Prices of every bike.'); define('hours', 'Opening hours.', 'When it is open.'); define('no_title', undefined, 'Says hello.');
    const h = a.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' }, personalAgents: {} });
    const { scopes } = ((await (await h.handler(new Request(`${ORIGIN}/.well-known/poppy.json`))).json()) as { auth: { scopes: Record<string, string> } }).auth;
    expect(scopes).toMatchObject({ 'action:free_bikes': free, 'action:prices': 'Prices of every bike.', 'action:hours': 'Opening hours. When it is open.', 'action:no_title': 'No title. Says hello.', 'web:looks': 'On the website: See your hires.', 'web:trips': 'On the website: Your trips. Opens them.' });
  });
});
