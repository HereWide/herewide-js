/**
 * A website whose customers sign in with Supabase Auth, and an assistant one of them allowed (supabase.ts), with a stand-in for Supabase's API that checks
 * every token as Supabase does.
 */
import { createHmac, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createActions, grantKey, memoryStore, supabaseCustomers, type SupabaseCustomer } from '../../src/actions/index';
import { Browser, join, PersonalAgent } from '../helpers/personal-agent';

type Body = Record<string, unknown>;
const ORIGIN = 'https://cabins.example', AUD = `${ORIGIN}/api/actions`, JOIN = `${AUD}/browser-session`, URL_ = 'https://abcdefgh.supabase.co';
const SECRET = 'a-test-jwt-secret-of-more-than-32-characters', PUB = 'sb_publishable_test', KEY = 'sb_secret_test', COOKIE = 'sb-abcdefgh-auth-token';
const ADA = '11111111-1111-4111-8111-111111111111', BO = '22222222-2222-4222-8222-222222222222';
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const hs = (claims: Body) => { const d = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`; return `${d}.${createHmac('sha256', SECRET).update(d).digest('base64url')}`; };
const read = (t: string) => JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString()) as Body;

/** Declared as @supabase/ssr declares it: two forms, and the database's types given by the caller. `npm run typecheck` proves that wrapping it keeps both. */
interface Cookie { name: string; value: string }
interface OldWay { cookies: { get: (name: string) => string | undefined; set?: (name: string, value: string, options: object) => void } }
interface NewWay { cookies: { getAll: () => Cookie[] | null | Promise<Cookie[] | null>; setAll?: (list: Array<Cookie & { options: object }>) => void | Promise<void> } }
interface Tables { orders: { id: string } }
function createServerClient<Db = unknown>(url: string, key: string, options: OldWay): { db?: Db };
function createServerClient<Db = unknown>(url: string, key: string, options: NewWay): { db?: Db; cookies: { getAll(): Promise<Cookie[]>; setAll?: NewWay['cookies']['setAll'] } };
function createServerClient(_url: string, _key: string, options: OldWay | NewWay): unknown { return options; }

function setUp(o: { jwtKey?: string } = {}) {
  const users: Record<string, Body> = { [ADA]: { id: ADA, email: 'ada@example.test', app_metadata: { plan: 'pro' } }, [BO]: { id: BO, email: 'bo@example.test' } };
  const asked: string[] = []; let down = false;
  const api: typeof fetch = async (u, i) => {
    const path = new URL(String(u)).pathname, h = new Headers(i?.headers); asked.push(path);
    if (down) return new Response(null, { status: 503 });
    if (path === '/auth/v1/user') { const c = read(h.get('authorization')!.slice(7)); return h.get('apikey') === PUB && users[String(c.sub)] ? Response.json(users[String(c.sub)]) : new Response(null, { status: 403 }); }
    const id = /^\/auth\/v1\/admin\/users\/(.+)$/.exec(path)?.[1];
    return h.get('apikey') === KEY && !h.has('authorization') && id && users[id] ? Response.json(users[id]) : new Response(null, { status: 404 });
  };
  const customers = supabaseCustomers({ url: URL_, publishableKey: PUB, secretKey: KEY, jwtKey: o.jwtKey ?? SECRET, fetch: api });
  const docs: Record<string, Body> = {};
  const actions = createActions<SupabaseCustomer>({ standalone: true, store: memoryStore(), user: customers.user, onError: () => undefined, grants: { audience: AUD, signingKey: grantKey().privateKey, user: customers.byId },
    website: { orders: { title: 'See your orders', description: 'Your orders.', risk: 'read', pages: ['/account/orders'] }, cancel: { title: 'Cancel an order', description: 'Cancels one.', risk: 'write', pages: ['POST /account/orders/*/cancel'] } } });
  const http = actions.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}', unsafeClientMetadataFetch: async (u) => docs[u] ? Response.json(docs[u]) : new Response(null, { status: 404 }) }, personalAgents: {} });
  const wrote: unknown[] = [];
  /** A page of the website: what its Supabase client would find in its cookies, as @supabase/ssr reads them. */
  const signedIn = async (source: Request | Headers): Promise<{ claims: Body | null; token: string | null; names: string[] }> => {
    const jar = (source instanceof Headers ? source : source.headers).get('cookie') ?? '';
    const c = customers.client(createServerClient, actions.website, source)<Tables>('u', 'k', { cookies: { getAll: () => jar.split(';').filter(Boolean).map((x) => { const i = x.indexOf('='); return { name: x.slice(0, i).trim(), value: x.slice(i + 1) }; }), setAll: (list) => { list.forEach(({ name, value }) => wrote.push([name, value])); } } }).cookies;
    const all = await c.getAll();
    await c.setAll!([{ name: COOKIE, value: 'renewed', options: {} }]);
    const v = all.find((x) => x.name === COOKIE)?.value;
    const token = v ? (JSON.parse(Buffer.from(v.slice(7), 'base64url').toString()) as { access_token: string }).access_token : null;
    return { claims: token ? read(token) : null, token, names: all.map((x) => x.name) };
  };
  const typed: Tables['orders'] | undefined = customers.client(createServerClient, actions.website, new Headers())<Tables>('u', 'k', { cookies: { getAll: () => [] } }).db?.orders; void typed;
  const send = async (r: Request): Promise<Response> => {
    if (/^\/(api\/actions|\.well-known)/.test(new URL(r.url).pathname)) return http.handler(r);
    // As in Next.js: middleware says which page it is, and the page is given headers only.
    if (r.method === 'GET') return Response.json(await signedIn(actions.website.headers(r)));
    return actions.website.protect(async (q) => Response.json(await signedIn(q.headers)))(r);
  };
  const person = (id: string) => `${COOKIE}=base64-${b64({ access_token: hs({ sub: id, role: 'authenticated', exp: 9e9 }), refresh_token: 'r', expires_at: 9e9 })}`;
  async function assistant(who: string, scope: string, host = 'iris.example') {
    const g = new PersonalAgent(host, { issuer: AUD, send }); Object.assign(docs, g.documents());
    const q = g.authorizeUrl(`${AUD}/oauth/authorize`, scope);
    const page = await send(new Request(q.url, { headers: { cookie: person(who) } })); const html = await page.text(); expect(page.status, html).toBe(200);
    const f = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(html)![1]!;
    const body = new URLSearchParams({ consent: f('consent'), csrf: f('csrf'), decision: 'allow', lifetime: '3600' }); for (const m of html.matchAll(/name="action" value="([^"]+)"/g)) body.append('action', m[1]!);
    const ok = await send(new Request(`${AUD}/oauth/authorize`, { method: 'POST', headers: { origin: ORIGIN, cookie: [person(who), ...page.headers.getSetCookie().map((x) => x.split(';')[0]!)].join('; ') }, body }));
    const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
    const t = await g.token(`${AUD}/oauth/token`, { grant_type: 'authorization_code', code, redirect_uri: g.callback, code_verifier: q.verifier }); expect(t.status, JSON.stringify(t.body)).toBe(200);
    const b = new Browser(send, ORIGIN); expect((await join(g, b, JOIN, String(t.body.access_token))).done?.status).toBe(303);
    return b;
  }
  return { customers, actions, users, asked, wrote, signedIn, send, person, assistant, down: (v: boolean) => { down = v; } };
}

describe('customers who sign in with Supabase', () => {
  it('are found from their own cookie, whole or in pieces, and left exactly as they are', async () => {
    const s = setUp(); const req = (cookie: string) => new Request(ORIGIN, { headers: { cookie } });
    expect((await s.customers.user(req(s.person(ADA))))?.id).toBe(ADA);
    const [name, value] = [COOKIE, s.person(ADA).slice(COOKIE.length + 1)];
    expect((await s.customers.user(req(`${name}.0=${value.slice(0, 60)}; ${name}.1=${value.slice(60)}`)))?.id).toBe(ADA);
    for (const c of ['', `${COOKIE}=base64-xx`, `${COOKIE}=null`, 'other=1']) expect(await s.customers.user(req(c))).toBeNull();
    const own = await s.signedIn(new Headers({ cookie: `${s.person(ADA)}; theme=dark` }));
    expect(own.names).toEqual([COOKIE, 'theme']); expect(own.claims).toMatchObject({ exp: 9e9 }); expect(s.wrote).toHaveLength(1);
  });
  it('are gone when the account is deleted or banned, and "not known" is never taken for "gone"', async () => {
    const s = setUp();
    expect((await s.customers.byId(ADA))?.id).toBe(ADA);
    s.users[ADA]!.banned_until = new Date(Date.now() + 1e6).toISOString(); expect(await s.customers.byId(ADA)).toBeNull();
    s.users[ADA]!.banned_until = new Date(Date.now() - 1e6).toISOString(); expect(await s.customers.byId(ADA)).not.toBeNull();
    s.users[ADA]!.deleted_at = 'x'; expect(await s.customers.byId(ADA)).toBeNull(); expect(await s.customers.byId('../users')).toBeNull(); expect(await s.customers.byId(randomUUID())).toBeNull();
    s.down(true); await expect(s.customers.byId(BO)).rejects.toThrow(/503/);
  });
  it('wrong keys are said at once', () => {
    const ok = { url: URL_, publishableKey: PUB, secretKey: KEY, jwtKey: SECRET };
    expect(() => supabaseCustomers({ ...ok, jwtKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.x.y' })).toThrow(/not one of its API keys/); expect(() => supabaseCustomers({ ...ok, jwtKey: 'sb_secret_0123456789012345678901234567' })).toThrow(/API keys/);
    expect(() => supabaseCustomers({ ...ok, secretKey: PUB })).toThrow(/same as/); expect(() => supabaseCustomers({ ...ok, url: 'http://x.example' })).toThrow(/https/); expect(() => supabaseCustomers({ ...ok, jwtKey: '{"kty":"RSA"}' })).toThrow(/P-256/);
  });
});

describe('an assistant a Supabase customer allowed', () => {
  it('is that customer on the pages allowed, with a two-minute token that says which assistant it is, and nobody on the others', async () => {
    const s = setUp(); const b = await s.assistant(ADA, 'poppy:browser-sign-in web:orders');
    b.jar.set(COOKIE, s.person(BO).slice(COOKIE.length + 1)); b.jar.set('theme', 'dark');
    const page = await (await b.go('/account/orders')).json() as { claims: Body; token: string; names: string[] };
    expect(page.names.sort()).toEqual(['__Host-herewide-agent', COOKIE, 'theme']);
    expect(page.claims).toMatchObject({ sub: ADA, role: 'authenticated', aud: 'authenticated', iss: `${URL_}/auth/v1`, client_id: 'iris.example', aal: 'aal1', email: 'ada@example.test', app_metadata: { plan: 'pro' } });
    expect(Number(page.claims.exp) - Number(page.claims.iat)).toBe(120);
    const [h, p, sig] = page.token.split('.'); expect(createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')).toBe(sig);
    for (const path of ['/account/cards', '/']) expect(await (await b.go(path)).json()).toMatchObject({ claims: null, names: ['__Host-herewide-agent', 'theme'] });
    // Nothing of it is written to the assistant's browser, and other sign-ins there are left out.
    expect(s.wrote).toHaveLength(0); expect((await b.go('/account/orders/7/cancel', { form: {} })).status).toBe(403);
  });
  it('can change what it was allowed to, as the customer', async () => {
    const s = setUp(); const b = await s.assistant(ADA, 'poppy:browser-sign-in web:cancel');
    expect(await (await b.go('/account/orders/7/cancel', { form: {} })).json()).toMatchObject({ claims: { sub: ADA } });
  });
  it('signs with the project\'s own private key where it has one', async () => {
    const k = generateKeyPairSync('ec', { namedCurve: 'P-256' }); const s = setUp({ jwtKey: JSON.stringify({ ...k.privateKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'ES256' }) });
    const b = await s.assistant(ADA, 'poppy:browser-sign-in web:orders'); const { token } = await (await b.go('/account/orders')).json() as { token: string };
    const [h, p, sig] = token.split('.'); expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'key-1' });
    expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: k.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url'))).toBe(true);
  });
  it('is nobody as soon as the customer is banned or Supabase cannot be asked', async () => {
    const s = setUp(); const b = await s.assistant(ADA, 'poppy:browser-sign-in web:orders'); const who = async () => (await (await b.go('/account/orders')).json() as { claims: Body | null }).claims;
    expect(await who()).toMatchObject({ sub: ADA }); s.down(true); expect(await who()).toBeNull(); s.down(false); expect(await who()).not.toBeNull();
    s.users[ADA]!.banned_until = new Date(Date.now() + 1e6).toISOString(); expect(await who()).toBeNull();
  });
  it('cannot say itself which page it is on', async () => {
    const s = setUp(); const b = await s.assistant(ADA, 'poppy:browser-sign-in web:orders'); const cookie = [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const real = s.actions.website.headers(new Request(`${ORIGIN}/account/orders`, { headers: { cookie } })).get('x-herewide-page')!; expect((await s.signedIn(new Headers({ cookie, 'x-herewide-page': real }))).claims).toMatchObject({ sub: ADA });
    // From outside it is replaced; made up, or of another browser, it does not hold.
    expect(s.actions.website.headers(new Request(`${ORIGIN}/account/cards`, { headers: { cookie, 'x-herewide-page': real } })).get('x-herewide-page')).not.toBe(real);
    expect((await s.signedIn(new Headers({ cookie, 'x-herewide-page': `${b64('GET /account/orders')}.${'a'.repeat(32)}` }))).claims).toBeNull(); expect((await s.signedIn(new Headers({ cookie }))).claims).toBeNull();
    const other = await s.assistant(BO, 'poppy:browser-sign-in web:orders', 'other.example'); expect((await s.signedIn(new Headers({ cookie: [...other.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-herewide-page': real }))).claims).toBeNull();
    expect(s.actions.website.headers(new Request(ORIGIN, { headers: { 'x-herewide-page': real } })).has('x-herewide-page')).toBe(false);
  });

  it('says so at once when a client still keeps its cookies the older way, instead of quietly not knowing the customer', () => {
    const { customers, actions } = setUp();
    expect(() => customers.client(createServerClient, actions.website, new Headers())('u', 'k', { cookies: { get: () => undefined } })).toThrow('needs cookies: { getAll, setAll }');
  });
});
