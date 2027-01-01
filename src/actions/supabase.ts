/**
 * Supabase Auth, as it is: your customers keep their accounts, their sessions and your row-level security.
 *
 *   const customers = supabaseCustomers({ url, publishableKey, secretKey, jwtKey });
 *   createActions({ user: customers.user, grants: { …, user: customers.byId }, website: { … } })
 *
 * and in the one file that makes your server's Supabase client:
 *
 *   customers.client(createServerClient, actions.website, await headers())(url, key, { cookies: { getAll: () => store.getAll(), setAll: … } })
 *
 * For people nothing changes. For an assistant's browser that a customer allowed, on a page of an area the customer allowed, that client is signed in as the
 * customer with a token that your server makes for this request, lasts two minutes and never leaves it: your pages, getUser() and your row-level security work as
 * they are. The token says which assistant it is (client_id), so that a policy of yours can shut assistants out of a table. Anywhere else it is nobody, whatever
 * other sign-in that browser has. In the browser itself (createBrowserClient) an assistant is never signed in.
 *
 * Status: implemented; locally tested with Supabase's own libraries against a stand-in for its API with real PostgreSQL row-level security.
 */
import { createHmac, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import type { Website, WebsiteSource } from './website';

export interface SupabaseCustomersOptions {
  /** Your project's address: https://abcdefgh.supabase.co */
  url: string;
  /** The key your website already uses in browsers (publishable, or the older anon key). */
  publishableKey: string;
  /** Your server's own key (secret, or the older service_role key): only to ask whether a customer's account still exists and is not banned. Never sent anywhere else. */
  secretKey: string;
  /**
   * What your project trusts to sign in with: the private key you made for it (Supabase > JWT keys > Import, as a JWK with its kid; ES256), or the older JWT
   * secret. It can sign in as any customer, so it belongs with your server's secrets.
   */
  jwtKey: string;
  /** Your own cookie name, if you gave your Supabase client one (cookieOptions.name). */
  cookieName?: string;
  /** More claims for an assistant's token, when your policies read some (app_metadata, for example). It cannot change who it is or its role. */
  claims?: (user: SupabaseCustomer) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** Your fetch, for tests. */
  fetch?: typeof fetch;
}
export interface SupabaseCustomer { id: string; email?: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown>; [more: string]: unknown }
interface CookieMethods { getAll(): unknown; setAll?(cookies: never, ...rest: never[]): unknown }
export interface SupabaseCustomers {
  /** The names of the cookies your customers' sign-in is kept in. */
  loginCookies: string[];
  /** Who is signed in, from your Supabase cookies: for createActions({ user }). */
  user(request: Request): Promise<SupabaseCustomer | null>;
  /** The customer a grant names, or null when the account is gone or banned: for grants.user. */
  byId(id: string): Promise<SupabaseCustomer | null>;
  /**
   * Supabase's own createServerClient, given back with the same types: it reads your own cookies for people, a two-minute sign-in for an assistant a customer
   * allowed here, and none for it anywhere else. Your `cookies` need getAll (Supabase's older get, set and remove are not enough).
   */
  client<F>(create: F, website: Pick<Website<SupabaseCustomer>, 'user' | 'agent'>, source: WebsiteSource, area?: string): F;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
/** The Supabase client writes a session as one cookie, or as numbered pieces when it is long. */
function sessionOf(header: string, name: string): { access_token?: unknown } | null {
  const jar = new Map<string, string>();
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim()); }
  let v = jar.get(name);
  if (v === undefined) { const out: string[] = []; for (let i = 0; jar.has(`${name}.${i}`); i += 1) out.push(jar.get(`${name}.${i}`)!); if (!out.length) return null; v = out.join(''); }
  try {
    v = decodeURIComponent(v);
    const got: unknown = JSON.parse(v.startsWith('base64-') ? Buffer.from(v.slice(7), 'base64url').toString('utf8') : v);
    return typeof got === 'object' && got !== null ? got : null;
  } catch { return null; }
}

export function supabaseCustomers(o: SupabaseCustomersOptions): SupabaseCustomers {
  for (const k of ['url', 'publishableKey', 'secretKey', 'jwtKey'] as const) if (typeof o[k] !== 'string' || !o[k].trim()) throw new Error(`supabaseCustomers: ${k} is missing.`);
  const base = new URL(o.url);
  if (base.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(base.hostname)) throw new Error('supabaseCustomers.url is the https address of your project.');
  if (o.secretKey === o.publishableKey) throw new Error('supabaseCustomers.secretKey is the same as publishableKey. It is the key only your server has.');
  const auth = `${base.origin}${base.pathname.replace(/\/+$/, '')}/auth/v1`;
  const cookie = o.cookieName ?? `sb-${base.hostname.split('.')[0]}-auth-token`;
  let key: { secret: string } | { key: KeyObject; kid: string };
  if (o.jwtKey.trim().startsWith('{')) {
    let jwk: { kty?: unknown; crv?: unknown; d?: unknown; kid?: unknown };
    try { jwk = JSON.parse(o.jwtKey) as typeof jwk; } catch { throw new Error('supabaseCustomers.jwtKey is not a JWK.'); }
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string' || typeof jwk.kid !== 'string') throw new Error('supabaseCustomers.jwtKey is a private P-256 key (ES256) as a JWK, with the kid your project gave it.');
    key = { key: createPrivateKey({ key: jwk as never, format: 'jwk' }), kid: jwk.kid };
  } else if (o.jwtKey.length < 32 || /^(sb_|eyJ)/.test(o.jwtKey)) throw new Error('supabaseCustomers.jwtKey is what signs your project\'s sign-ins (a private JWK, or the JWT secret), not one of its API keys.');
  else key = { secret: o.jwtKey };
  const get = o.fetch ?? fetch;

  async function ask(path: string, headers: Record<string, string>): Promise<SupabaseCustomer | null> {
    const r = await get(`${auth}${path}`, { headers, signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) { await r.body?.cancel(); return null; }
    if (!r.ok) { await r.body?.cancel(); throw new Error(`Supabase answered ${r.status} when asked who is signed in.`); }
    const u = await r.json() as SupabaseCustomer & { banned_until?: string; deleted_at?: string };
    if (typeof u?.id !== 'string' || !UUID.test(u.id) || u.deleted_at || (u.banned_until && !(Date.parse(u.banned_until) <= Date.now()))) return null;
    return u;
  }
  function tokenFor(u: SupabaseCustomer, agent: string | null, more: Record<string, unknown>): string {
    const now = Math.floor(Date.now() / 1000);
    // Never an MFA the customer did not do here (aal1), never another role, and no session of the customer's own.
    const claims = { app_metadata: u.app_metadata ?? {}, user_metadata: u.user_metadata ?? {}, ...more, ...(u.email ? { email: u.email } : {}), iss: auth, sub: u.id, aud: 'authenticated', role: 'authenticated', is_anonymous: false, aal: 'aal1', amr: [{ method: 'oauth', timestamp: now }], client_id: agent ?? 'assistant', iat: now, exp: now + 120 };
    const data = `${b64(JSON.stringify('secret' in key ? { alg: 'HS256', typ: 'JWT' } : { alg: 'ES256', typ: 'JWT', kid: key.kid }))}.${b64(JSON.stringify(claims))}`;
    return `${data}.${b64('secret' in key ? createHmac('sha256', key.secret).update(data).digest() : sign('sha256', Buffer.from(data), { key: key.key, dsaEncoding: 'ieee-p1363' }))}`;
  }

  return {
    loginCookies: [cookie, ...Array.from({ length: 5 }, (_, i) => `${cookie}.${i}`)],
    async user(r) {
      const s = sessionOf(r.headers.get('cookie') ?? '', cookie);
      return typeof s?.access_token === 'string' ? ask('/user', { apikey: o.publishableKey, authorization: `Bearer ${s.access_token}` }) : null;
    },
    async byId(id) {
      if (!UUID.test(id)) return null;
      return ask(`/admin/users/${id}`, { apikey: o.secretKey, ...(o.secretKey.startsWith('sb_') ? {} : { authorization: `Bearer ${o.secretKey}` }) });
    },
    client<F>(create: F, website: Pick<Website<SupabaseCustomer>, 'user' | 'agent'>, source: WebsiteSource, area?: string): F {
      let was: Promise<{ person: true } | { person: false; cookies: Array<{ name: string; value: string }> }> | null = null;
      const who = () => (was ??= (async () => {
        let person = false;
        const u = await website.user<SupabaseCustomer>(source, () => { person = true; return null; }, area);
        if (person) return { person: true as const };
        if (!u || !UUID.test(u.id)) return { person: false as const, cookies: [] };
        const agent = await website.agent(source);
        const token = tokenFor(u, agent?.name ?? null, (await o.claims?.(u)) ?? {});
        // The end of the session is an hour away only so that the client does not try to renew it: the token itself lasts two minutes.
        const session = { access_token: token, refresh_token: 'none', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: u };
        return { person: false as const, cookies: [{ name: cookie, value: `base64-${b64(JSON.stringify(session))}` }] };
      })());
      const ours = (n: unknown) => typeof n === 'string' && (n === cookie || n.startsWith(`${cookie}.`) || n.startsWith(`${cookie}-`));
      const cookies = (own: CookieMethods) => ({
        ...own,
        async getAll() {
          const w = await who();
          const all = await own.getAll() as Array<{ name: string; value: string }> | null;
          return w.person ? all : [...(all ?? []).filter((c) => !ours(c.name)), ...w.cookies];
        },
        // Nothing of an assistant's sign-in is ever written to its browser.
        ...(own.setAll ? { async setAll(...a: never[]) { if ((await who()).person) await (own.setAll as (...x: never[]) => unknown)(...a); } } : {}),
      });
      return ((address: unknown, publishable: unknown, options: { cookies?: Partial<CookieMethods> } | undefined, ...rest: unknown[]) => {
        const own = options?.cookies;
        if (typeof own?.getAll !== 'function') throw new Error('HereWide: createServerClient needs cookies: { getAll, setAll } here. Its older get, set and remove cannot show it an assistant\'s customer.');
        return (create as (...x: unknown[]) => unknown)(address, publishable, { ...options, cookies: cookies(own as CookieMethods) }, ...rest);
      }) as F;
    },
  };
}
