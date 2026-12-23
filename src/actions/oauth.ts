/**
 * A small OAuth 2.1 authorisation server for your actions, for a business that has none: an AI host (an MCP client such as Claude's connectors or ChatGPT's
 * apps) sends your customer to your own sign-in, your customer chooses on a consent page what the assistant may do, and the host gets a grant (grants.ts)
 * without anybody copying a token. Standards only, nothing of HereWide's own:
 *
 *   - RFC 8414 authorisation server metadata, and the RFC 9728 protected resource metadata of your actions pointing at it;
 *   - the authorisation code flow of OAuth 2.1 with PKCE (S256 only), exact redirect_uri, `state`, RFC 8707 `resource`, RFC 9207 `iss`;
 *   - clients identified by a Client ID Metadata Document (an https address as client_id) or registered with RFC 7591 Dynamic Client Registration;
 *   - access tokens that are grants (RFC 9068 JWTs, RFC 9396 authorization_details), short-lived, with refresh tokens that rotate, where a refresh token
 *     used twice withdraws the whole grant; RFC 7009 revocation.
 *
 *   actions.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' } })
 *
 * The customer signs in with YOUR sign-in (the same `user(request)` the actions use): no password field here, nothing of HereWide's. Your consent page is
 * this one: which assistant, which actions, which limits, until when. The assistant never sees the customer's session. A business with its own OAuth server
 * keeps using grants.trust instead.
 *
 * Kept in your store (the same one as grants): registered clients, consent requests (10 minutes), codes (60 seconds), refresh token families (as long as their
 * grant). Codes and refresh tokens are kept as hashes only.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { GRANT_TYPE, protectedResourceMetadata, type GrantIssuer, type GrantLimits } from './grants';
import { registrar, shortId, type Registration } from './registrations';
import type { Store } from './store';
import { noEndSlash } from './paths';

export interface AuthorizationServerOptions {
  /**
   * Your own sign-in page. `{return}` is replaced by the address on this site to come back to (URL-encoded), such as '/login?next={return}'. Or a function
   * that gives the address. Your sign-in must send the customer back only to addresses on your own site.
   */
  signIn: string | ((returnTo: string) => string);
  /** Your business's name, shown on the consent page. Default: the server name given to http, else your host name. */
  name?: string;
  /**
   * OAuth clients that prove who they are on every request with HTTP Message Signatures (http's `agents`, such as verifySignatures), by the host of their
   * Client ID Metadata Document, such as ['chatgpt.com']. A grant to one of them is a grant to that host, checked on every call; only they can be allowed to
   * buy (unless grants.unsafeAllowUnverifiedAgentPurchases). Every other client holds a bearer token, and anybody who takes it can use it.
   */
  provenClients?: string[];
  /** The currency of spending limits on the consent page. Default: grants.most.currency. Without one, nothing can be bought through this consent page. */
  currency?: string;
  /** How long an access token lasts, in seconds: 60 to 3600, default 900. The grant lasts as long as the customer chose; the client refreshes. */
  accessTokenSeconds?: number;
  /** How long a grant may last, the customer's choices, in seconds. Default: an hour, a day, 7 days and 30 days, none longer than grants.most.lifetimeSeconds. */
  lifetimes?: number[];
  /**
   * RFC 7591 Dynamic Client Registration, which anybody may call: default on. Nothing is kept for it (the client ID carries what the assistant said about
   * itself, with a tag only you can make), so registrations cannot crowd out anything. False: only Client ID Metadata Documents.
   */
  registration?: boolean;
  /**
   * The network address of whoever calls, for the limit on how many new Client ID Metadata Documents one address can make this server read. Default: the last
   * X-Forwarded-For entry (the one your own proxy added), else X-Real-IP.
   */
  clientAddress?: (request: Request) => string | null;
  /** Client ID Metadata Documents (an https address as client_id). Default true. */
  clientIdMetadataDocuments?: boolean;
  /**
   * True (default): an MCP request without a grant and without anybody signed in is answered 401, with where to get a grant, so that the AI host starts this
   * sign-in (Claude asks for exactly that). False: anybody may use your public actions over MCP without one.
   */
  mcpNeedsGrant?: boolean;
  /** Development only: Client ID Metadata Documents on this computer (http://localhost, 127.0.0.1, [::1]) are accepted. Never in production. */
  unsafeAllowLocalClients?: boolean;
  /**
   * Tests only: reads Client ID Metadata Documents with this instead of the guarded reader. The guard against addresses inside your network (SSRF) is then
   * yours: the address comes from whoever starts a sign-in.
   */
  unsafeClientMetadataFetch?: (url: string) => Promise<Response>;
}

/** What the authorisation server needs from the actions around it. */
export interface AuthorizationServerDeps {
  store: Store;
  scope: string;
  grants: GrantIssuer<unknown>;
  /** Grants.revoke as the business: the grant and, through it, every token and refresh token of it. */
  revoke(id: string): Promise<boolean>;
  /** Whoever is signed in, by the business's own sign-in. */
  user(request: Request): unknown;
  userKey(user: unknown): { id: string; hash: string };
  /** The actions a grant can name. */
  actions(): Array<{ name: string; title: string; description: string; risk: 'read' | 'write' | 'purchase' }>;
  /** The route of the actions, such as /api/actions. */
  base: string;
  serverName?: string;
  note(error: unknown): void;
}

export interface AuthorizationServer {
  /** Where the protected resource metadata is, for WWW-Authenticate. */
  resourceMetadataUrl: string;
  /** The two well-known paths at the root of your origin, which your framework must route to these handlers. */
  wellKnownPaths: string[];
  mcpNeedsGrant: boolean;
  /** Answers a request for one of its addresses, or null when it is not one. `tail`: the path below the actions route, or null. */
  handle(request: Request, tail: string | null): Promise<Response | null>;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
/** Equal, in a time that does not depend on where they differ. */
export const same = (a: string, b: string): boolean => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const DAY = 86_400;
const CODE_SECONDS = 60;
const CONSENT_SECONDS = 600;
const FORM_MOST = 16 * 1024;
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CLIENT_URL = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~-]+)+\/?$/;
const LOCAL_CLIENT_URL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[A-Za-z0-9._~-]+)+\/?$/;
const GROUPS = { 'actions:read': 'read', 'actions:write': 'write', 'actions:buy': 'purchase' } as const;
type Group = keyof typeof GROUPS;

/* ------------------------------------------------------------------ addresses a client document may be read from */

/** Addresses inside a network, or of this computer: a client document is never read from them (SSRF). */
// IPv4-mapped IPv6 addresses (::ffff:10.0.0.1) are checked against the IPv4 rules by BlockList itself.
const PRIVATE = new BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(a, p, 'ipv6');
const LOOP = new BlockList();
LOOP.addSubnet('127.0.0.0', 8, 'ipv4'); LOOP.addAddress('::1', 'ipv6');
/** True for an address no client document may come from. `local`: this computer is allowed (development). */
export function privateAddress(address: string, local = false): boolean {
  const v = isIP(address);
  if (v === 0) return true;
  const type = v === 4 ? 'ipv4' : 'ipv6';
  if (local && LOOP.check(address, type)) return false;
  return PRIVATE.check(address, type);
}

/** Reads a client document: https only (http for this computer in development), the address checked after the name is looked up and then used as it is (no second lookup), no redirect, 3 seconds, 8 KB. */
async function guardedGet(url: URL, local: boolean): Promise<{ status: number; type: string; cache: string; body: string }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('only https');
  if (!local && (host === 'localhost' || host.endsWith('.localhost'))) throw new Error('this computer');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((a) => privateAddress(a.address, local))) throw new Error('an address inside a network');
  const pick = addresses[0]!;
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return await new Promise((resolve, reject) => {
    const q = request(url, {
      method: 'GET', headers: { accept: 'application/json' }, timeout: 3000,
      lookup: ((_h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) => (o?.all ? cb(null, [{ address: pick.address, family: pick.family }]) : cb(null, pick.address, pick.family))) as never,
    }, (res) => {
      let size = 0; const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => { size += c.byteLength; if (size > 8192) { res.destroy(); reject(new Error('too large')); } else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), cache: String(res.headers['cache-control'] ?? ''), body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    const stop = setTimeout(() => q.destroy(new Error('too slow')), 3000);
    q.on('timeout', () => q.destroy(new Error('too slow')));
    q.on('error', (e) => { clearTimeout(stop); reject(e); });
    q.on('close', () => clearTimeout(stop));
    q.end();
  });
}

/* ------------------------------------------------------------------ clients */

interface Client {
  id: string;
  /** cimd: its address is its id, and the document was read from that host. registered: anybody may have registered it. */
  kind: 'cimd' | 'registered';
  /** The name it gives itself: never shown as checked. */
  name: string | null;
  /** cimd: the host its document came from, which is known. */
  host: string | null;
  redirectUris: string[];
}

/** An address a code may be sent to: https, or http on this computer (RFC 8252); no fragment, no password. */
/** Who counts as one caller: an IPv4 address, or the /64 of an IPv6 one, all of which one line has to itself. */
function network(address: string): string {
  const a = address.replace(/^\[|\](:\d+)?$/g, '').replace(/%.*$/, '').toLowerCase();
  if (isIP(a) !== 6) return address.slice(0, 60);
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) return v4[1]!;
  const [head, tail] = a.split('::') as [string, string?];
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  return `${[...h, ...Array<string>(Math.max(0, tail === undefined ? 0 : 8 - h.length - t.length)).fill('0'), ...t].slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':')}::/64`;
}
function redirectOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) return false;
  const u = new URL(v);
  if (u.hash || u.username || u.password || v.includes('#')) return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOST.test(u.hostname));
}
const nameOf = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- control characters are taken out
  const n = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return n || null;
};

/* ------------------------------------------------------------------ HTML */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const STYLE = `body{margin:0;background:#f6f7f9;color:#14161a;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:34rem;margin:2rem auto;padding:1.75rem;background:#fff;border:1px solid #e2e5ea;border-radius:12px}
h1{font-size:1.35rem;line-height:1.3;margin:0 0 .75rem}h2{font-size:1rem;margin:1.5rem 0 .5rem}p{margin:.5rem 0}
.who{padding:.75rem 1rem;background:#f1f4f8;border-radius:8px}.warn{color:#8a4b00}.err{padding:.75rem 1rem;background:#fdecec;color:#8a1f1f;border-radius:8px}
label{display:block;margin:.4rem 0}.act small{display:block;margin-left:1.6rem;color:#555c66}input[type=text]{width:8rem;padding:.35rem;font:inherit}
select{padding:.35rem;font:inherit}.row{display:flex;gap:.75rem;margin-top:1.5rem}button{font:inherit;padding:.6rem 1.2rem;border-radius:8px;border:1px solid #14161a;background:#fff;cursor:pointer}
button.yes{background:#14161a;color:#fff}.muted{color:#555c66;font-size:.9rem}@media (max-width:36rem){main{margin:0;border-radius:0;border-width:0 0 1px}}`;

/** Was this form sent from this site's own page? `Origin: null` is a browser that will not say (a site's own `Referrer-Policy: no-referrer` does that): then only `Sec-Fetch-Site`, which no page can set, answers. */
export function fromHere(r: Request, site: string): boolean {
  const from = r.headers.get('origin'), fetchSite = r.headers.get('sec-fetch-site');
  if (from === 'null') return fetchSite === 'same-origin';
  return (from === null || from === site || from === new URL(r.url).origin) && (fetchSite ?? 'same-origin') === 'same-origin';
}

/** `next`: where the page takes the browser by itself, at once. */
function page(title: string, body: string, status: number, formTo: string | null, cookie?: string, next?: string): Response {
  const nonce = random(16);
  // Referrer "same-origin", never "no-referrer": with that, a browser sends this page's own form with `Origin: null`, which is what a stranger's looks like.
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="same-origin">${next ? `<meta http-equiv="refresh" content="0;url=${esc(next)}">` : ''}<title>${esc(title)}</title><style nonce="${nonce}">${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin',
      // Never inside another page (clickjacking): a consent page that can be framed can be clicked for the customer.
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; img-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${formTo ? ` ${formTo}` : ''}`,
      ...(cookie ? { 'set-cookie': cookie } : {}),
    },
  });
}
const problemPage = (message: string, status = 400) => page('This sign-in cannot go on', `<h1>This sign-in cannot go on</h1><p class="err">${esc(message)}</p><p class="muted">Nothing was allowed. Go back to the assistant and try again, or ask the business.</p>`, status, null);

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', ...headers } });
/** Public documents and endpoints a client in a browser may call: never with cookies, so open to any origin. */
const OPEN = { 'access-control-allow-origin': '*' };
const oauthError = (error: string, description: string, status = 400) => json(status, { error, error_description: description }, OPEN);

async function readBody(r: Request, most = FORM_MOST): Promise<string | null> {
  if (Number(r.headers.get('content-length') ?? 0) > most) return null;
  const chunks: Uint8Array[] = []; let size = 0;
  const reader = r.body?.getReader();
  for (;;) {
    const x = await reader?.read();
    if (!x || x.done) break;
    size += x.value.byteLength;
    if (size > most) { void reader!.cancel().catch(() => undefined); return null; }
    chunks.push(x.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function readForm(r: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(r.headers.get('content-type') ?? '')) return null;
  const text = await readBody(r);
  return text === null ? null : new URLSearchParams(text);
}
/** One value of a parameter that may be given once only (RFC 6749 3.1); undefined when missing, null when repeated. */
const one = (p: URLSearchParams, k: string): string | undefined | null => { const all = p.getAll(k); return all.length > 1 ? null : all[0]; };
const cookieOf = (r: Request, name: string): string | null => {
  for (const part of (r.headers.get('cookie') ?? '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
};
const human = (s: number) => (s % DAY === 0 ? `${s / DAY} day${s === DAY ? '' : 's'}` : s % 3600 === 0 ? `${s / 3600} hour${s === 3600 ? '' : 's'}` : `${Math.round(s / 60)} minutes`);

/* ------------------------------------------------------------------ the server */

interface Consent { cid: string; ru: string; st?: string; ch: string; res: string; cand: string[]; req: string[]; u: string; csrf: string; ck: string; at: number }
interface Code { c: string; ru: string; ch: string; res: string; s: string; a: string[]; l: GrantLimits; t: number; g: string; p: 'signature' | 'client'; sc: string; e: number; used?: string }
interface Family { g: string; s: string; c: string; cur: string; prev: string[]; sc: string; a: string[]; res: string; e: number; st: 'active' | 'revoked' }

export function authorizationServer(o: AuthorizationServerOptions, d: AuthorizationServerDeps): AuthorizationServer {
  const g = d.grants;
  if (!g.issuer) throw new Error('authorizationServer issues grants itself: give createActions grants: { audience, signingKey }.');
  if (!o || (typeof o.signIn !== 'function' && !(typeof o.signIn === 'string' && o.signIn.includes('{return}')))) throw new Error("authorizationServer needs signIn: your sign-in page with {return} where the address to come back to goes, such as '/login?next={return}', or a function.");
  const audience = new URL(g.audience);
  const issuer = new URL(g.issuer);
  if (audience.pathname.replace(/\/+$/, '') !== d.base) throw new Error(`authorizationServer: grants.audience (${g.audience}) must be the address of this route (${d.base}).`);
  if (issuer.origin !== audience.origin || issuer.search || issuer.hash) throw new Error('authorizationServer: the issuer of your grants must be on the same origin as your actions, without a query.');
  const secure = audience.protocol === 'https:';
  if (!secure && !/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(audience.hostname)) throw new Error('authorizationServer: your actions must be served over https.');
  const tokenSeconds = o.accessTokenSeconds ?? 900;
  if (!(Number.isSafeInteger(tokenSeconds) && tokenSeconds >= 60 && tokenSeconds <= 3600)) throw new Error('authorizationServer.accessTokenSeconds is a whole number from 60 to 3600.');
  const lifetimes = [...new Set((o.lifetimes ?? [3600, DAY, 7 * DAY, 30 * DAY]).filter((s) => Number.isSafeInteger(s) && s >= 60 && s <= g.lifetime))].sort((a, b) => a - b);
  if (!lifetimes.length) throw new Error(`authorizationServer.lifetimes: whole numbers of seconds from 60 to ${g.lifetime} (grants.most.lifetimeSeconds).`);
  const currency = o.currency ?? g.cap.currency;
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) throw new Error('authorizationServer.currency is three letters, such as GBP.');
  if (currency && g.cap.currency && currency !== g.cap.currency) throw new Error('authorizationServer.currency must be grants.most.currency.');
  const digits = currency ? new Intl.NumberFormat('en-GB', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2 : 2;
  const money = (minor: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: currency! }).format(minor / 10 ** digits);
  const proven = new Set((o.provenClients ?? []).map((h) => { const x = h.trim().toLowerCase(); if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(x)) throw new Error(`authorizationServer.provenClients: "${h}" is not a host name.`); return x; }));
  const registration = o.registration !== false;
  const cimd = o.clientIdMetadataDocuments !== false;
  const local = o.unsafeAllowLocalClients === true;
  if (local) d.note(new Error('authorizationServer.unsafeAllowLocalClients is on: client documents on this computer are accepted. Development only.'));
  const business = o.name ?? d.serverName ?? audience.hostname;
  const cookieName = secure ? '__Host-herewide-consent' : 'herewide-consent';

  const at = (path: string) => `${audience.origin}${d.base}/oauth/${path}`;
  const endpoints = { authorize: at('authorize'), token: at('token'), register: at('register'), revoke: at('revoke') };
  const groupScopes = Object.keys(GROUPS) as Group[];
  const prm = protectedResourceMetadata({ resource: g.audience, authorizationServers: [g.issuer], scopes: groupScopes, resourceName: business });
  const asPath = `/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname.replace(/\/+$/, '')}`;
  const asMetadata = {
    issuer: g.issuer, authorization_endpoint: endpoints.authorize, token_endpoint: endpoints.token, ...(registration ? { registration_endpoint: endpoints.register } : {}), revocation_endpoint: endpoints.revoke,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: groupScopes,
    authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: cimd, authorization_details_types_supported: [GRANT_TYPE],
  };
  // MCP clients that were not told where the metadata is look for it under the MCP endpoint's own path (RFC 9728 3.1 applied to {route}/mcp): the same document there.
  const docs: Record<string, string> = { [prm.path]: JSON.stringify(prm.metadata), [`${prm.path}/mcp`]: JSON.stringify(prm.metadata), [asPath]: JSON.stringify(asMetadata) };

  // The person's id, which a code and a refresh token need to give a grant, is kept sealed (AES-256-GCM): the store holds no person's id in the clear.
  const sealKey = g.sealKey!;
  const sealPersonId = (id: string): string => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', sealKey, iv); c.setAAD(Buffer.from('oauth-sub')); const x = Buffer.concat([c.update(id, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), x]).toString('base64url'); };
  const openPersonId = (v: string): string | null => {
    try { const b = Buffer.from(v, 'base64url'); const c = createDecipheriv('aes-256-gcm', sealKey, b.subarray(0, 12)); c.setAAD(Buffer.from('oauth-sub')); c.setAuthTag(b.subarray(12, 28)); return Buffer.concat([c.update(b.subarray(28)), c.final()]).toString('utf8'); } catch { return null; }
  };
  const key = (kind: string, id: string) => `oauth-${kind}|${sha(`${d.scope}|${id}`)}`;
  const getJson = async <T>(k: string, st: Store = d.store): Promise<{ raw: string; v: T } | null> => {
    const probe = `probe:${random(9)}`;
    const v = await st.claim(k, probe, 60);
    if (v === null) { await st.swap(k, probe, null, 0).catch((e: unknown) => d.note(e)); return null; }
    if (v.startsWith('probe:')) return null;
    return { raw: v, v: JSON.parse(v) as T };
  };

  /* ---------------- clients */
  const registered = registrar(g.sealKey!, g.audience);
  // What was read, and what could not be: kept apart, so that made-up addresses push out no assistant that works. The oldest goes first, one that somebody here allowed last.
  const fetched = new Map<string, { until: number; client: Client }>(), failed = new Map<string, { until: number; why: string }>();
  const allowed = new Set<string>();
  const hold = <T>(m: Map<string, T>, id: string, v: T): void => {
    m.delete(id); m.set(id, v);
    if (m.size > 500) m.delete([...m.keys()].find((x) => x !== id && !allowed.has(x)) ?? m.keys().next().value!);
  };
  const isKnown = async (id: string): Promise<boolean> => {
    if (allowed.has(id)) return true;
    if (!(await getJson<number>(key('known', id)))) return false;
    allowed.add(id);
    if (allowed.size > 400) allowed.delete(allowed.values().next().value!);
    return true;
  };
  /** Somebody here allowed this assistant: from now on made-up ones cannot keep it out. */
  const known = async (id: string): Promise<void> => {
    try { const k = key('known', id), was = await d.store.claim(k, '1', 30 * DAY); if (was !== null) await d.store.swap(k, was, was, 30 * DAY); await isKnown(id); } catch (e) { d.note(e); }
  };
  // Anybody can name an address here, so how many new ones are read is bounded: this server must not become somebody's way to send requests elsewhere.
  // One network address gets a part of that only, and assistants somebody here allowed have room of their own.
  const reads = { at: 0, n: 0, known: 0, by: new Map<string, number>() };
  const addressOf = (r: Request): string | null => {
    let a: string | null | undefined;
    try { a = o.clientAddress ? o.clientAddress(r) : r.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() || r.headers.get('x-real-ip')?.trim(); } catch { return null; }
    return a ? network(a) : null;
  };
  async function mayRead(id: string, from: string | null): Promise<boolean> {
    const now = Math.floor(Date.now() / 60_000);
    if (reads.at !== now) { Object.assign(reads, { at: now, n: 0, known: 0 }); reads.by.clear(); }
    const by = from === null ? 0 : reads.by.get(from) ?? 0;
    if (by < 20 && reads.n < 120) { reads.n += 1; if (from !== null) reads.by.set(from, by + 1); return true; }
    return reads.known < 120 && (await isKnown(id)) && (reads.known += 1) <= 120;
  }
  async function get(id: string, from: string | null): Promise<{ status: number; type: string; cache: string; body: string }> {
    if (!(await mayRead(id, from))) throw new Error('too many new addresses this minute');
    if (!o.unsafeClientMetadataFetch) return guardedGet(new URL(id), local);
    const r = await o.unsafeClientMetadataFetch(id);
    const body = (await r.text()).slice(0, 8193);
    if (body.length > 8192) throw new Error('too large');
    return { status: r.status, type: r.headers.get('content-type') ?? '', cache: r.headers.get('cache-control') ?? '', body };
  }
  async function clientOf(id: string, from: string | null = null): Promise<Client | string> {
    if (id.startsWith('hwc_')) {
      const said = registration ? registered.read(id) : null;
      return said ? { id, kind: 'registered', name: said.name, host: null, redirectUris: said.redirectUris } : 'This assistant is not known here. It may have to connect again.';
    }
    if (!cimd || !(CLIENT_URL.test(id) || (local && LOCAL_CLIENT_URL.test(id))) || id.length > 100) return 'This assistant is not known here.';
    const u = new URL(id);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    // Names and addresses of this computer or a private network are refused before anything is asked (SSRF); names are looked up and checked again when read.
    if (!local && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) !== 0 && privateAddress(host)))) return 'This assistant\'s address is not one that can be read from here.';
    const have = fetched.get(id);
    if (have && have.until > Date.now()) return have.client;
    const not = failed.get(id);
    if (not && not.until > Date.now()) return not.why;
    const c = await documentOf(id, u, from);
    if (typeof c.client === 'string') hold(failed, id, { until: Date.now() + c.seconds * 1000, why: c.client });
    else { failed.delete(id); hold(fetched, id, { until: Date.now() + c.seconds * 1000, client: c.client }); }
    return c.client;
  }
  async function documentOf(id: string, u: URL, from: string | null): Promise<{ client: Client | string; seconds: number }> {
    const not = (client: string) => ({ client, seconds: 15 });
    let status: number, type: string, cache: string, text: string;
    try {
      ({ status, type, cache, body: text } = await get(id, from));
    } catch (e) { d.note(new Error(`authorizationServer: the client document ${id} could not be read: ${(e as Error).message}`)); return not('This assistant\'s description could not be read.'); }
    if (status !== 200 || !/^application\/(.+\+)?json\b/i.test(type)) return not('This assistant\'s description could not be read.');
    let doc: unknown;
    try { doc = JSON.parse(text); } catch { return not('This assistant\'s description is not valid.'); }
    if (!isObj(doc) || doc.client_id !== id) return not('This assistant\'s description is not for this address.');
    if (doc.client_secret !== undefined || doc.client_secret_expires_at !== undefined || (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none')) return not('This assistant asks for a kind of sign-in this business does not offer (public clients only).');
    if (!Array.isArray(doc.redirect_uris) || doc.redirect_uris.length === 0 || doc.redirect_uris.length > 10 || !doc.redirect_uris.every(redirectOk)) return not('This assistant\'s return addresses are not valid.');
    const client: Client = { id, kind: 'cimd', name: nameOf(doc.client_name), host: u.host, redirectUris: doc.redirect_uris as string[] };
    const max = Number(/max-age=(\d{1,9})/.exec(cache)?.[1] ?? 3600);
    return { client, seconds: Math.min(Math.max(max, 300), DAY) };
  }
  /** A client whose every request is signed by its host: its grants are to the host, and only they can buy. */
  const provenHost = (c: Client): string | null => (c.kind === 'cimd' && c.host && proven.has(c.host) ? c.host : null);
  const canBuy = (c: Client) => !!currency && (provenHost(c) !== null || g.unsafeDeclared);

  /* ---------------- scopes */
  const grantable = () => d.actions();
  /** The actions a request may ask for: scopes (or RFC 9396 authorization_details), never more than are offered. A string: what is wrong. */
  function candidates(scope: string | undefined, details: string | undefined): { names: string[]; asked: string[] } | string {
    const all = grantable();
    if (!all.length) return 'This business offers no actions to assistants.';
    const names = new Set<string>(); const asked: string[] = [];
    if (scope !== undefined && scope.trim()) {
      for (const s of scope.trim().split(/\s+/)) {
        if (s in GROUPS) { asked.push(s); for (const a of all) if (a.risk === GROUPS[s as Group]) names.add(a.name); }
        else if (s.startsWith('action:')) { const a = all.find((x) => `action:${x.name}` === s); if (!a) return `There is no action ${s.slice(7, 67)} here.`; asked.push(s); names.add(a.name); }
        // offline_access and scopes of other servers give nothing here: never more than is named.
      }
      if (!asked.length) return 'None of the scopes asked for is offered here: actions:read, actions:write, actions:buy or action:<name>.';
    }
    if (details !== undefined) {
      let list: unknown;
      try { list = JSON.parse(details); } catch { return 'authorization_details is not valid JSON.'; }
      if (!Array.isArray(list) || list.length === 0 || list.length > 5) return 'authorization_details is a list.';
      const mine = new Set<string>();
      for (const x of list) {
        if (!isObj(x) || x.type !== GRANT_TYPE || !Array.isArray(x.actions) || !x.actions.every((n) => typeof n === 'string')) return `authorization_details: only type ${GRANT_TYPE} with actions.`;
        if (x.locations !== undefined && !(Array.isArray(x.locations) && x.locations.every((l) => l === g.audience))) return 'authorization_details: locations must be these actions.';
        for (const n of x.actions as string[]) { if (!all.some((a) => a.name === n)) return `There is no action ${n.slice(0, 60)} here.`; mine.add(n); }
      }
      // Both: only what both ask for.
      if (scope !== undefined && scope.trim()) { for (const n of [...names]) if (!mine.has(n)) names.delete(n); } else for (const n of mine) names.add(n);
      asked.push(...[...mine].map((n) => `action:${n}`));
    }
    if (scope === undefined && details === undefined) for (const a of all) names.add(a.name);
    return { names: all.filter((a) => names.has(a.name)).map((a) => a.name), asked };
  }
  /** The scope of a grant, for the token response: each group all of whose offered actions it has, and each other action by name. */
  function scopeOf(actions: string[]): string {
    const all = grantable();
    const out: string[] = [];
    const covered = new Set<string>();
    for (const s of groupScopes) {
      const of = all.filter((a) => a.risk === GROUPS[s]).map((a) => a.name);
      if (of.length && of.every((n) => actions.includes(n))) { out.push(s); of.forEach((n) => covered.add(n)); }
    }
    for (const n of actions) if (!covered.has(n)) out.push(`action:${n}`);
    return out.join(' ');
  }
  const risks = () => new Map(grantable().map((a) => [a.name, a.risk]));
  /** The actions of a scope asked for at refresh, out of the grant's own: each scope must name some of them, and none can name anything else. Null: it asks for more. */
  function narrowed(asked: string, f: Family): string[] | null {
    const r = risks();
    const out = new Set<string>();
    for (const s of asked.trim().split(/\s+/)) {
      const of = s in GROUPS ? f.a.filter((n) => r.get(n) === GROUPS[s as Group]) : s.startsWith('action:') && f.a.includes(s.slice(7)) ? [s.slice(7)] : [];
      if (!of.length) return null;
      of.forEach((n) => out.add(n));
    }
    return f.a.filter((n) => out.has(n));
  }

  /* ---------------- /authorize */
  const back = (r: Request, ru: string, params: Record<string, string | undefined>) => {
    const u = new URL(ru);
    for (const [k, v] of Object.entries({ ...params, iss: g.issuer! })) if (v !== undefined) u.searchParams.set(k, v);
    // A browser is sent on by a page, not by a redirect. A browser may hold the redirect after a form to the website's own `form-action` policy, and a website that
    // sets one policy for every page has never heard of the assistant's address: the customer pressed Allow, and nothing happened. A page that moves on is no form.
    if (r.headers.get('sec-fetch-mode') === 'navigate') return page('Back to the assistant', `<h1>Back to the assistant</h1><p>Your answer is saved. You are being taken back.</p><p><a href="${esc(u.toString())}" rel="noreferrer">Go back now</a></p>`, 200, null, undefined, u.toString());
    return new Response(null, { status: 303, headers: { location: u.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  };
  async function signedIn(r: Request): Promise<{ id: string; hash: string } | null | 'error'> {
    let who: unknown;
    try { who = await d.user(r); } catch { return null; }
    if (!who) return null;
    try { return d.userKey(who); } catch (e) { d.note(e); return 'error'; }
  }

  async function authorize(r: Request): Promise<Response> {
    const p = new URL(r.url).searchParams;
    const cid = one(p, 'client_id');
    // Until the client and its return address are certain, nothing is sent anywhere: an error is shown here (RFC 6749 4.1.2.1), never an open redirect.
    if (!cid) return problemPage(cid === null ? 'client_id is given more than once.' : 'The assistant did not say who it is (client_id).');
    let client: Client | string;
    try { client = await clientOf(cid, addressOf(r)); } catch (e) { d.note(e); return problemPage('This could not be checked just now. Try again in a moment.', 503); }
    if (typeof client === 'string') return problemPage(client);
    const ru = one(p, 'redirect_uri');
    if (!ru || !client.redirectUris.includes(ru)) return problemPage('The address the assistant wants to return to is not one it registered.');
    const state = one(p, 'state');
    // Every client here registered itself or named its own document, so its return address may be anybody's: until the person has seen the consent page,
    // an error is shown here and never sent there, or this site's address would forward people to any page (RFC 9700 4.11.2).
    const fail = (error: string, description: string) => problemPage(`${description} (${error})`);
    if (state === null || (state !== undefined && !/^[\x20-\x7e]{1,500}$/.test(state))) return fail('invalid_request', 'state is given once, as visible text.');
    for (const k of ['response_type', 'code_challenge', 'code_challenge_method', 'resource', 'scope', 'authorization_details']) if (one(p, k) === null) return fail('invalid_request', `${k} is given more than once.`);
    if (p.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code.');
    const challenge = p.get('code_challenge');
    if (!challenge) return fail('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256.');
    if (p.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'Only code_challenge_method=S256: plain is not accepted.');
    if (!CHALLENGE.test(challenge)) return fail('invalid_request', 'code_challenge is not an S256 challenge.');
    const resource = p.get('resource') ?? g.audience;
    if (resource !== g.audience) return fail('invalid_target', `This server issues grants for ${g.audience} only.`);
    if (p.has('request') || p.has('request_uri')) return fail('request_not_supported', 'Request objects are not supported.');
    const c = candidates(p.get('scope') ?? undefined, p.get('authorization_details') ?? undefined);
    if (typeof c === 'string') return fail(c.startsWith('authorization_details') ? 'invalid_authorization_details' : 'invalid_scope', c);
    if (!c.names.length) return fail('invalid_scope', 'Nothing asked for is offered here.');

    const who = await signedIn(r);
    if (who === 'error') return problemPage('It is not clear who is signed in.', 500);
    if (!who) {
      const u = new URL(r.url);
      const to = `${u.pathname}${u.search}`;
      return new Response(null, { status: 303, headers: { location: typeof o.signIn === 'function' ? o.signIn(to) : o.signIn.replace('{return}', encodeURIComponent(to)), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    }
    // Ties the form to this browser: a page of another site cannot send it (the cookie stays here, SameSite=Strict), nor can anybody who has not seen the form.
    const had = cookieOf(r, cookieName);
    const ck = had && /^[A-Za-z0-9_-]{43}$/.test(had) ? had : random();
    const consent: Consent = { cid, ru, ...(state !== undefined ? { st: state } : {}), ch: challenge, res: resource, cand: c.names, req: c.asked, u: who.hash, csrf: random(), ck: sha(ck), at: Date.now() };
    const id = random(18);
    if ((await d.store.claim(key('consent', id), JSON.stringify(consent), CONSENT_SECONDS)) !== null) return problemPage('Try again.', 503);
    const cookie = `${cookieName}=${ck}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${CONSENT_SECONDS}${secure ? '; Secure' : ''}`;
    return consentPage(id, consent, client, null, cookie);
  }

  function consentPage(id: string, c: Consent, client: Client, error: string | null, cookie?: string, before?: URLSearchParams): Response {
    const all = grantable().filter((a) => c.cand.includes(a.name));
    const returnHost = new URL(c.ru).host;
    const host = provenHost(client);
    const said = client.name ? `It says it is “${esc(client.name)}”.` : 'It gives no name.';
    const who = client.kind === 'cimd'
      ? `<p><strong>An assistant from ${esc(client.host!)}</strong>. ${said}${host ? ' It proves it is from there on every request.' : ''}</p>`
      : `<p><strong>An assistant that says it is “${esc(client.name ?? 'unnamed')}”</strong>. ${esc(business)} has not checked who made it.</p>`;
    const buys = canBuy(client);
    const ticked = (n: string, risk: string) => (before ? before.getAll('action').includes(n) : risk !== 'purchase');
    const box = (a: { name: string; title: string; description: string; risk: string }, enabled: boolean) => `<label class="act"><input type="checkbox" name="action" value="${esc(a.name)}"${enabled && ticked(a.name, a.risk) ? ' checked' : ''}${enabled ? '' : ' disabled'}> ${esc(a.title)}<small>${esc(a.description)}</small></label>`;
    const sees = all.filter((a) => a.risk === 'read'), changes = all.filter((a) => a.risk === 'write'), buying = all.filter((a) => a.risk === 'purchase');
    const capped = (k: 'maxAmountMinor' | 'maxTotalMinor') => (g.cap[k] !== undefined && currency ? ` <span class="muted">at most ${esc(money(g.cap[k]!))}</span>` : '');
    const val = (k: string) => esc(before?.get(k) ?? '');
    const life = Number(before?.get('lifetime') ?? lifetimes.find((s) => s >= DAY) ?? lifetimes[0]);
    const body = `<h1>Let an assistant act for you at ${esc(business)}?</h1>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<div class="who">${who}<p class="muted">After you choose, you go back to ${esc(returnHost)}.</p></div>
<form method="post" action="${esc(`${d.base}/oauth/authorize`)}">
<input type="hidden" name="consent" value="${esc(id)}"><input type="hidden" name="csrf" value="${esc(c.csrf)}">
${sees.length ? `<h2>It may see</h2>${sees.map((a) => box(a, true)).join('')}` : ''}
${changes.length ? `<h2>It may change</h2>${changes.map((a) => box(a, true)).join('')}` : ''}
${buying.length ? `<h2>It may buy for you</h2>${buys ? `${buying.map((a) => box(a, true)).join('')}
<p>Only within these limits${currency ? ` (${esc(currency)})` : ''}:</p>
<label>Most for one order <input type="text" inputmode="decimal" name="max_amount" value="${val('max_amount')}" autocomplete="off">${capped('maxAmountMinor')}</label>
<label>Most in total <input type="text" inputmode="decimal" name="max_total" value="${val('max_total')}" autocomplete="off">${capped('maxTotalMinor')}</label>
<label><input type="checkbox" name="confirm_buy" value="yes"${before?.get('confirm_buy') === 'yes' ? ' checked' : ''}> I allow it to spend my money up to these limits.</label>`
    : `${buying.map((a) => box(a, false)).join('')}<p class="warn">This assistant cannot be allowed to buy here: ${currency ? 'it does not prove who it is on every request, so anybody who took its key could spend for you.' : 'this business has not set a currency for limits.'}</p>`}` : ''}
<h2>For how long</h2>
<label><select name="lifetime">${lifetimes.map((s) => `<option value="${s}"${s === life ? ' selected' : ''}>${esc(human(s))}</option>`).join('')}</select></label>
<p class="muted">You can withdraw this at any time. What was already done stays done.</p>
<div class="row"><button class="yes" type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny">Do not allow</button></div>
</form>`;
    return page(`Allow an assistant at ${business}?`, body, error ? 400 : 200, new URL(c.ru).origin, cookie);
  }

  /** The minor units of an amount the customer typed, such as 50 or 50.00. Null: not an amount; undefined: empty. */
  const amount = (v: string | null): number | null | undefined => {
    const t = (v ?? '').trim().replace(/^[£$€]/, '').replace(/,/g, '');
    if (!t) return undefined;
    const m = new RegExp(`^(\\d{1,9})(?:\\.(\\d{1,${Math.max(digits, 1)}}))?$`).exec(t);
    if (!m || (m[2] && digits === 0)) return null;
    return Number(m[1]) * 10 ** digits + Number((m[2] ?? '').padEnd(digits, '0') || 0);
  };

  async function decide(r: Request): Promise<Response> {
    // Only from this site's own page: a form another site posts here is refused (with the SameSite cookie, twice over).
    if (!fromHere(r, audience.origin)) return problemPage('This form can only be sent from this site.', 403);
    const f = await readForm(r);
    if (!f) return problemPage('The form could not be read.');
    const id = f.get('consent') ?? '';
    if (!/^[A-Za-z0-9_-]{24}$/.test(id)) return problemPage('This page has expired. Go back to the assistant and start again.');
    const k = key('consent', id);
    const got = await getJson<Consent | { used: true }>(k);
    if (!got || 'used' in got.v) return problemPage('This page has expired or was already answered. Go back to the assistant and start again.');
    const c = got.v;
    const ck = cookieOf(r, cookieName);
    if (!same(f.get('csrf') ?? '', c.csrf) || !ck || !same(sha(ck), c.ck)) return problemPage('This form was not sent from the page this site showed you.', 403);
    const who = await signedIn(r);
    if (!who || who === 'error' || !same(who.hash, c.u)) return problemPage('You are not signed in as the person who was asked. Nothing was allowed.', 403);
    let client: Client | string;
    try { client = await clientOf(c.cid); } catch (e) { d.note(e); return problemPage('This could not be checked just now. Try again in a moment.', 503); }
    if (typeof client === 'string' || !client.redirectUris.includes(c.ru)) return problemPage(typeof client === 'string' ? client : 'The assistant has changed its return addresses.');
    const finish = async (): Promise<boolean> => d.store.swap(k, got.raw, JSON.stringify({ used: true }), CONSENT_SECONDS);
    if (f.get('decision') !== 'allow') {
      if (!(await finish())) return problemPage('This page was already answered.');
      return back(r, c.ru, { error: 'access_denied', error_description: 'The person did not allow it.', state: c.st });
    }
    const again = (message: string) => consentPage(id, c, client as Client, message, undefined, f);
    const chosen = [...new Set(f.getAll('action'))];
    // Never more than was asked for and shown.
    if (chosen.some((n) => !c.cand.includes(n))) return again('That choice was not offered.');
    if (!chosen.length) return again('Choose at least one thing, or choose “Do not allow”.');
    const r2 = risks();
    const buying = chosen.some((n) => r2.get(n) === 'purchase');
    const limits: GrantLimits = {};
    if (buying) {
      if (!canBuy(client)) return again('This assistant cannot be allowed to buy here.');
      const each = amount(f.get('max_amount')), total = amount(f.get('max_total'));
      if (each === null || total === null) return again('Write amounts as numbers, such as 50 or 49.99.');
      if (each === undefined && total === undefined) return again('To let it buy, give the most for one order, the most in total, or both.');
      if (f.get('confirm_buy') !== 'yes') return again('To let it buy, tick that you allow it to spend up to these limits.');
      limits.currency = currency!;
      if (each !== undefined) limits.maxAmountMinor = each;
      if (total !== undefined) limits.maxTotalMinor = total;
      for (const [k2, v] of [['maxAmountMinor', each], ['maxTotalMinor', total]] as const) {
        if (g.cap[k2] === undefined) continue;
        if (v !== undefined && v > g.cap[k2]!) return again(`The most here is ${money(g.cap[k2]!)}${k2 === 'maxAmountMinor' ? ' for one order' : ' in total'}.`);
        // A limit the customer left empty is the business's own: never more than grants.most.
        limits[k2] ??= g.cap[k2];
      }
    } else if (g.cap.currency && (g.cap.maxAmountMinor !== undefined || g.cap.maxTotalMinor !== undefined)) {
      // grants.most caps every grant: one that cannot buy names the business's own caps, which it never reaches.
      limits.currency = g.cap.currency;
      if (g.cap.maxAmountMinor !== undefined) limits.maxAmountMinor = g.cap.maxAmountMinor;
      if (g.cap.maxTotalMinor !== undefined) limits.maxTotalMinor = g.cap.maxTotalMinor;
    }
    if (g.cap.maxCalls !== undefined) limits.maxCalls = g.cap.maxCalls;
    const lifetime = Number(f.get('lifetime'));
    if (!lifetimes.includes(lifetime)) return again('Choose for how long.');
    if (!(await finish())) return problemPage('This page was already answered.');
    const code = random();
    const host = provenHost(client);
    if (client.kind === 'cimd') await known(client.id);
    const kept: Code = { c: c.cid, ru: c.ru, ch: c.ch, res: c.res, s: sealPersonId(who.id), a: chosen, l: limits, t: lifetime, g: host ?? shortId(c.cid), p: host ? 'signature' : 'client', sc: scopeOf(chosen), e: Date.now() + CODE_SECONDS * 1000 };
    // Kept longer than it is valid, as a hash: so that a code used twice can withdraw what the first use gave (RFC 6749 4.1.2).
    if ((await d.store.claim(key('code', code), JSON.stringify(kept), CONSENT_SECONDS)) !== null) return problemPage('Try again.', 503);
    return back(r, c.ru, { code, state: c.st });
  }

  /* ---------------- /token */
  async function withdraw(familyKey: string | null, grantId: string | null, why: string): Promise<void> {
    if (familyKey) {
      for (let i = 0; i < 20; i += 1) {
        const f = await getJson<Family>(familyKey);
        if (!f || f.v.st === 'revoked') break;
        grantId ??= f.v.g;
        if (await d.store.swap(familyKey, f.raw, JSON.stringify({ ...f.v, st: 'revoked' }), Math.max(60, Math.ceil((f.v.e - Date.now()) / 1000) + 60))) { grantId = f.v.g; break; }
      }
    }
    if (grantId) await d.revoke(grantId).catch((e: unknown) => d.note(e));
    d.note(new Error(`authorizationServer: ${why}; the grant was withdrawn.`));
  }
  const tokenAnswer = (access: { token: string; tokenExpiresAt: number }, refresh: string, sc: string, actions: string[], limits: GrantLimits) => {
    const wire = Object.fromEntries(Object.entries({ currency: limits.currency, max_amount_minor: limits.maxAmountMinor, max_total_minor: limits.maxTotalMinor, max_calls: limits.maxCalls }).filter(([, v]) => v !== undefined));
    return json(200, { access_token: access.token, token_type: 'Bearer', expires_in: Math.max(0, access.tokenExpiresAt - Math.floor(Date.now() / 1000)), refresh_token: refresh, scope: sc,
      authorization_details: [{ type: GRANT_TYPE, locations: [g.audience], actions, ...(Object.keys(wire).length ? { limits: wire } : {}) }] }, OPEN);
  };
  const parseRefresh = (t: string) => { const m = /^hwr_([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/.exec(t); return m ? { fid: m[1]!, secret: m[2]! } : null; };

  async function token(r: Request): Promise<Response> {
    if (r.headers.get('authorization')) return oauthError('invalid_client', 'Clients here are public (token_endpoint_auth_method none): send client_id in the body, and no secret.', 401);
    const f = await readForm(r);
    if (!f) return oauthError('invalid_request', 'Send application/x-www-form-urlencoded, at most 16 KB.');
    for (const k of ['grant_type', 'code', 'redirect_uri', 'code_verifier', 'client_id', 'refresh_token', 'resource', 'scope']) if (one(f, k) === null) return oauthError('invalid_request', `${k} is given more than once.`);
    const cid = f.get('client_id');
    if (!cid) return oauthError('invalid_client', 'client_id is missing.', 401);
    if (f.has('client_secret')) return oauthError('invalid_client', 'Clients here have no secret.', 401);
    const resource = f.get('resource');
    if (resource !== null && resource !== g.audience) return oauthError('invalid_target', `This server issues grants for ${g.audience} only.`);
    const type = f.get('grant_type');
    if (type === 'authorization_code') {
      const code = f.get('code') ?? '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return oauthError('invalid_grant', 'The code is not valid.');
      const k = key('code', code);
      const got = await getJson<Code>(k);
      if (!got) return oauthError('invalid_grant', 'The code is not valid, or has expired.');
      const c = got.v;
      if (c.used !== undefined) {
        // A code used again: whoever has it is not to be trusted with what the first use gave.
        if (c.used) await withdraw(key('family', c.used), null, 'an authorisation code was used twice');
        return oauthError('invalid_grant', 'This code was already used.');
      }
      // Whatever the answer, the code is used up now: nobody gets a second try at its verifier.
      const fid = random(18);
      const ok = c.e > Date.now() && same(cid, c.c) && same(f.get('redirect_uri') ?? '', c.ru) && (resource === null || resource === c.res) && VERIFIER.test(f.get('code_verifier') ?? '') && same(sha(f.get('code_verifier')!), c.ch);
      if (!(await d.store.swap(k, got.raw, JSON.stringify({ ...c, used: ok ? fid : '' }), CONSENT_SECONDS))) return oauthError('invalid_grant', 'This code was already used.');
      if (!ok) return oauthError('invalid_grant', c.e <= Date.now() ? 'The code has expired.' : 'The code was not issued for this client, return address, resource or code_verifier.');
      const sub = openPersonId(c.s);
      if (sub === null) return oauthError('invalid_grant', 'The code is not valid here.');
      let made;
      try { made = await g.create({ user: sub, agent: c.g, actions: c.a, limits: c.l, expiresIn: c.t, proof: c.p, clientId: c.c, tokenSeconds }); } catch (e) { d.note(e); return oauthError('invalid_grant', (e as Error).message.replace(/^grants\.issue: /, '')); }
      const secret = random();
      const fam: Family = { g: made.id, s: c.s, c: c.c, cur: sha(secret), prev: [], sc: c.sc, a: c.a, res: c.res, e: Date.parse(made.expiresAt), st: 'active' };
      if ((await d.store.claim(key('family', fid), JSON.stringify(fam), Math.max(60, c.t + 60))) !== null) return oauthError('server_error', 'Try again.', 500);
      return tokenAnswer(made, `hwr_${fid}.${secret}`, c.sc, c.a, c.l);
    }
    if (type === 'refresh_token') {
      const t = parseRefresh(f.get('refresh_token') ?? '');
      if (!t) return oauthError('invalid_grant', 'The refresh token is not valid.');
      const k = key('family', t.fid);
      for (let i = 0; i < 5; i += 1) {
        const got = await getJson<Family>(k);
        if (!got || got.v.st !== 'active' || got.v.e <= Date.now()) return oauthError('invalid_grant', 'The refresh token is not valid any more.');
        const fam = got.v;
        const presented = sha(t.secret);
        if (!same(presented, fam.cur)) {
          // An old refresh token, used again: it was copied, so the whole grant is withdrawn (OAuth 2.1, refresh token rotation).
          if (fam.prev.some((h) => same(h, presented))) { await withdraw(k, fam.g, 'a refresh token was used twice'); return oauthError('invalid_grant', 'This refresh token was already used. The grant has been withdrawn.'); }
          return oauthError('invalid_grant', 'The refresh token is not valid.');
        }
        if (!same(cid, fam.c)) { await withdraw(k, fam.g, 'a refresh token was used by another client'); return oauthError('invalid_grant', 'This refresh token is not for this client. The grant has been withdrawn.'); }
        if (resource !== null && resource !== fam.res) return oauthError('invalid_target', 'The refresh token is for another resource.');
        const asked = f.get('scope');
        const actions = asked ? narrowed(asked, fam) : fam.a;
        if (!actions || !actions.length) return oauthError('invalid_scope', 'A refresh token gives only what the person allowed, never more.');
        const sub = openPersonId(fam.s);
        const minted = sub === null ? 'grant_invalid' : await g.mint(fam.g, sub, { actions, tokenSeconds });
        if (typeof minted === 'string') {
          if (minted === 'grant_revoked' || minted === 'grant_expired' || minted === 'grant_invalid') await d.store.swap(k, got.raw, JSON.stringify({ ...fam, st: 'revoked' }), 60).catch(() => false);
          return oauthError('invalid_grant', minted === 'grants_off' ? 'This business does not accept grants just now.' : 'The grant has been withdrawn or has ended.');
        }
        const secret = random();
        const next: Family = { ...fam, cur: sha(secret), prev: [fam.cur, ...fam.prev].slice(0, 50) };
        if (!(await d.store.swap(k, got.raw, JSON.stringify(next), Math.max(60, Math.ceil((fam.e - Date.now()) / 1000) + 60)))) continue;
        return tokenAnswer(minted, `hwr_${t.fid}.${secret}`, asked ? scopeOf(actions) : fam.sc, minted.actions, minted.limits);
      }
      return oauthError('invalid_grant', 'This refresh token is being used at the same moment elsewhere.');
    }
    return oauthError('unsupported_grant_type', 'Only authorization_code and refresh_token.');
  }

  /* ---------------- /register (RFC 7591) */
  async function register(r: Request): Promise<Response> {
    if (!registration) return json(404, { error: 'not_found' }, OPEN);
    if (!/^application\/json\b/i.test(r.headers.get('content-type') ?? '')) return oauthError('invalid_client_metadata', 'Send application/json.');
    const text = await readBody(r);
    let m: unknown;
    try { m = text === null ? null : JSON.parse(text); } catch { m = null; }
    if (!isObj(m)) return oauthError('invalid_client_metadata', 'Send the client metadata as one JSON object, at most 16 KB.');
    const uris = m.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every(redirectOk)) return oauthError('invalid_redirect_uri', 'redirect_uris: one to ten addresses, each https, or http on this computer (localhost, 127.0.0.1, [::1]), without a fragment.');
    if (m.grant_types !== undefined && !(Array.isArray(m.grant_types) && m.grant_types.every((x) => x === 'authorization_code' || x === 'refresh_token'))) return oauthError('invalid_client_metadata', 'grant_types: authorization_code and refresh_token only.');
    if (m.response_types !== undefined && !(Array.isArray(m.response_types) && m.response_types.every((x) => x === 'code'))) return oauthError('invalid_client_metadata', 'response_types: code only.');
    const client: Registration = { name: nameOf(m.client_name), redirectUris: [...new Set(uris as string[])] };
    const id = registered.idFor(client);
    if (id === null) return oauthError('invalid_client_metadata', 'The name and the return addresses are too long together.');
    // A public client: whatever method it asked for, it is given none, and no secret (RFC 7591 3.2.1 lets the server say what it registered).
    return json(201, { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: client.redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...(client.name ? { client_name: client.name } : {}) }, OPEN);
  }

  /* ---------------- /revoke (RFC 7009) */
  async function revoke(r: Request): Promise<Response> {
    const f = await readForm(r);
    if (!f) return oauthError('invalid_request', 'Send application/x-www-form-urlencoded.');
    const t = f.get('token') ?? '';
    const cid = f.get('client_id');
    const refresh = parseRefresh(t);
    if (refresh) {
      const k = key('family', refresh.fid);
      const got = await getJson<Family>(k);
      if (got && (same(sha(refresh.secret), got.v.cur) || got.v.prev.some((h) => same(h, sha(refresh.secret)))) && (cid === null || same(cid, got.v.c))) await withdraw(k, got.v.g, 'the client revoked its refresh token');
    } else if (t) {
      const claims = await g.inspect(t);
      if (claims === 'unavailable') return oauthError('temporarily_unavailable', 'Try again in a moment.', 503);
      if (typeof claims !== 'string' && claims.iss === g.issuer && (cid === null || (claims.clientId !== null && same(cid, claims.clientId)))) await withdraw(null, claims.jti, 'the client revoked its access token');
    }
    // RFC 7009 2.2: the same answer whether or not there was anything to revoke.
    return new Response(null, { status: 200, headers: { 'cache-control': 'no-store', ...OPEN } });
  }

  return {
    resourceMetadataUrl: prm.url,
    wellKnownPaths: Object.keys(docs),
    mcpNeedsGrant: o.mcpNeedsGrant !== false,
    async handle(r, tail) {
      const path = noEndSlash(new URL(r.url).pathname);
      const doc = docs[path];
      if (doc !== undefined) {
        if (r.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'mcp-protocol-version' } });
        if (r.method !== 'GET') return json(405, { error: 'invalid_request' }, { allow: 'GET', ...OPEN });
        return new Response(doc, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', ...OPEN } });
      }
      if (tail === null || !tail.startsWith('oauth/')) return null;
      const what = tail.slice(6);
      try {
        if (what === 'authorize') return r.method === 'GET' ? await authorize(r) : r.method === 'POST' ? await decide(r) : problemPage('Use GET.', 405);
        if (what === 'token' || what === 'register' || what === 'revoke') {
          if (r.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
          if (r.method !== 'POST') return json(405, { error: 'invalid_request', error_description: 'Use POST.' }, { allow: 'POST', ...OPEN });
          return what === 'token' ? await token(r) : what === 'register' ? await register(r) : await revoke(r);
        }
      } catch (e) {
        d.note(e);
        return what === 'authorize' ? problemPage('Something went wrong here. Nothing was allowed.', 500) : oauthError('server_error', 'Something went wrong here.', 500);
      }
      return json(404, { error: 'not_found' }, OPEN);
    },
  };
}
