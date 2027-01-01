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
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { GRANT_TYPE, protectedResourceMetadata, type GrantIssuer, type GrantLimits, type GrantSummary } from './grants';
import type { Store } from './store';
import { clientKey, holds, personSeal, readSigned, type ClientKey } from './signed';
import { registrar, shortId, type Registration } from './registrations';
import { noEndSlash } from './paths';
import { agentAccounts, type AgentAccountOptions, type AgentAccountRuntime, type AskOwner } from './agent-accounts';

export interface AuthorizationServerOptions {
  /**
   * Your own sign-in page. `{return}` is replaced by the address on this site to come back to (URL-encoded), such as '/login?next={return}'. Or a function
   * that gives the address. Your sign-in must send the customer back only to addresses on your own site. A page that cannot send people back ('/login', without
   * {return}) works too: the customer signs in there in a second tab, and goes on in the first.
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
  /** Your business's time zone, such as Europe/London, for the days and times your customers read. Default: UTC. */
  timeZone?: string;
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
   * sign-in (Claude asks for exactly that). False: anybody may use your public actions over MCP without one, sees which others need a customer, and is
   * answered 401 only when one of those is called ("lazy authentication" in Claude's documentation). 'auto': false where you offer a public action over MCP,
   * true where you do not. assistants() uses 'auto', so that adding it closes nothing that was open.
   */
  mcpNeedsGrant?: boolean | 'auto';
  /** Agents that act for themselves can have an account of their own with your business (agent-accounts.ts). Not given: only your customers' assistants can connect. Needs personalAgents. */
  agentAccounts?: AgentAccountOptions;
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
  /** The actions a grant can name. `pages`: pages of the website an assistant's own browser may open under it, not an action it calls. */
  actions(): Array<{ name: string; title: string; description: string; risk: 'read' | 'write' | 'purchase'; pages?: readonly string[] | undefined }>;
  /**
   * With personal agents on (personal-agents.ts): the address of the website, whose issuer this then is (RFC 9728 protected_resources), and which agents are
   * taken. Clients with a key of their own (private_key_jwt) are accepted, tokens can be asked for one service, and the MCP endpoint is a resource of its own.
   */
  agents?: { site: string; accepts(host: string): boolean } | undefined;
  /** The areas of the website that are tools over MCP (page-tool.ts), by name. */
  tools?: (() => string[]) | undefined;
  /** For agents' own accounts: your account by id, the grants of one, and the owner's answer (null without HereWide). */
  own?: { byId?: ((id: string) => unknown) | undefined; grantsOf(id: string): Promise<GrantSummary[]>; ask: AskOwner | null; counted(kind: 'opened' | 'closed', host: string): void } | undefined;
  /** The route of the actions, such as /api/actions. */
  base: string;
  serverName?: string;
  /** Sign-in with an account the customer has elsewhere (sign-in.ts): the way there when an assistant's request names it, and whose account is signed in. */
  signIns?(): { api: { list(user: unknown): Promise<unknown[]> }; hinted(request: Request): string | null; whose(request: Request): Promise<string> } | null;
  note(error: unknown): void;
}

export interface AuthorizationServer {
  /** Where the protected resource metadata is, for WWW-Authenticate. */
  resourceMetadataUrl: string;
  /** The two well-known paths at the root of your origin, which your framework must route to these handlers. */
  wellKnownPaths: string[];
  mcpNeedsGrant: boolean | 'auto';
  /** Where the MCP endpoint's own metadata is, for its WWW-Authenticate. */
  mcpMetadataUrl: string;
  /** The key a client with keys of its own signs with, read from its own document's jwks_uri. A string: why not; it is safe to show. */
  keyOf(clientId: string, kid: string | null, alg: unknown, request?: Request): Promise<{ host: string; name: string | null; key: ClientKey } | string>;
  /** Seals a customer's id for your store. */
  sealPerson(id: string): string;
  /** Agents' own accounts: for your administration, and for one that signs in with an identity from elsewhere. Null when they are off. */
  agentAccounts: Pick<AgentAccountRuntime, 'api' | 'website' | 'owns'> | null;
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
async function guardedGet(url: URL, local: boolean, most = 8192): Promise<{ status: number; type: string; cache: string; body: string }> {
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
      res.on('data', (c: Buffer) => { size += c.byteLength; if (size > most) { res.destroy(); reject(new Error('too large')); } else chunks.push(c); });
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

interface Client { /** Where its operator can be asked. Not checked. */ contact?: string;
  id: string;
  /** cimd: its address is its id, and the document was read from that host. registered: anybody may have registered it. */
  kind: 'cimd' | 'registered';
  /** The name it gives itself: never shown as checked. */
  name: string | null;
  /** cimd: the host its document came from, which is known. */
  host: string | null;
  redirectUris: string[];
  /** cimd: where its public keys are, when it proves itself with a key of its own (private_key_jwt) rather than being a public client. */
  jwksUri?: string;
}
/** The one pseudo-action behind the scope of the Personal Agent Protocol that signs an assistant's browser in to this website. */
export const BROWSER_SIGN_IN = 'website_sign_in';
const BROWSER_SCOPE = 'poppy:browser-sign-in';
/** RFC 8252 7.3: an app on the person's own computer listens on whichever port is free, so the port of a loopback address may differ. */
export function returnsTo(client: { redirectUris: string[] }, ru: string): boolean {
  if (client.redirectUris.includes(ru)) return true;
  if (!redirectOk(ru)) return false;
  const u = new URL(ru);
  if (u.protocol !== 'http:' || !LOOPBACK_HOST.test(u.hostname)) return false;
  return client.redirectUris.some((x) => { const k = new URL(x); return k.protocol === 'http:' && k.hostname === u.hostname && k.pathname === u.pathname && k.search === u.search; });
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
/** What somebody calls themselves, as one line without marks that turn or hide text. Still theirs: escape it where you show it. */
export const nameOf = (v: unknown, most = 80): string | null => {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- control characters are taken out
  const n = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, most);
  return n || null;
};

/* ------------------------------------------------------------------ HTML */

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const STYLE = `body{margin:0;background:#f6f7f9;color:#14161a;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:34rem;margin:2rem auto;padding:1.75rem;background:#fff;border:1px solid #e2e5ea;border-radius:12px}
h1{font-size:1.35rem;line-height:1.3;margin:0 0 .75rem}h2{font-size:1rem;margin:1.5rem 0 .5rem}p{margin:.5rem 0}
.who{padding:.75rem 1rem;background:#f1f4f8;border-radius:8px}.warn{color:#8a4b00}.err{padding:.75rem 1rem;background:#fdecec;color:#8a1f1f;border-radius:8px}
label{display:block;margin:.4rem 0}.act{padding-left:1.6rem}.act input{margin-left:-1.35rem}.act small{display:block;color:#555c66}input[type=text]{width:8rem;padding:.35rem;font:inherit}
select{padding:.35rem;font:inherit}.row{display:flex;gap:.75rem;margin-top:1.5rem}button{font:inherit;padding:.6rem 1.2rem;border-radius:8px;border:1px solid #14161a;background:#fff;cursor:pointer}
button.yes,a.yes{background:#14161a;color:#fff}a.go{padding:.6rem 1.2rem;border-radius:8px;border:1px solid #14161a;text-decoration:none}a.go:not(.yes){color:#14161a}.muted{color:#555c66;font-size:.9rem}@media (max-width:36rem){main{margin:0;border-radius:0;border-width:0 0 1px}}`;

/** Was this form sent from this site's own page? `Origin: null` is a browser that will not say (a site's own `Referrer-Policy: no-referrer` does that): then only `Sec-Fetch-Site`, which no page can set, answers. */
export function fromHere(r: Request, site: string): boolean {
  const from = r.headers.get('origin'), fetchSite = r.headers.get('sec-fetch-site');
  if (from === 'null') return fetchSite === 'same-origin';
  return (from === null || from === site || from === new URL(r.url).origin) && (fetchSite ?? 'same-origin') === 'same-origin';
}

/** A path on this site and nothing else: never another website, however it is written. */
export const onSite = (v: string | null): v is string => v !== null && v.length <= 4000 && /^\/(?![/\\])[^\s\\]*$/.test(v);
/** The business's own sign-in page with the way back in it; for a page that has none, ours, which opens it in a second tab. */
export const signInAt = (signIn: AuthorizationServerOptions['signIn'], base: string) => (to: string): string => (typeof signIn === 'function' ? signIn(to)
  : signIn.includes('{return}') ? signIn.replace('{return}', encodeURIComponent(to)) : `${base}/oauth/sign-in?return=${encodeURIComponent(to)}`);

/** `next`: where the page takes the browser by itself, at once. */
export function page(title: string, body: string, status: number, formTo: string | null, cookie?: string, next?: string): Response {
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
/**
 * On to another website after a form was sent. A browser is taken there by a page, not by a redirect: it may hold a redirect after a form to the page's own `form-action`
 * policy, and a website that sets one policy for every page has never heard of the other address. The person pressed the button, and nothing happened. A page that
 * moves on is no form. Null: not a browser's form, so a redirect will do.
 */
export const onward = (r: Request, to: string, title: string, words: string, label: string): Response | null => (r.method === 'POST' && r.headers.get('sec-fetch-mode') === 'navigate'
  ? page(title, `<h1>${esc(title)}</h1><p>${esc(words)}</p><p><a href="${esc(to)}" rel="noreferrer">${esc(label)}</a></p>`, 200, null, undefined, to) : null);
const problemPage = (message: string, status = 400) => page('This sign-in cannot go on', `<h1>This sign-in cannot go on</h1><p class="err">${esc(message)}</p><p class="muted">Nothing was allowed. Go back to the assistant and try again, or ask the business.</p>`, status, null);

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache', 'x-content-type-options': 'nosniff', ...headers } });
/** Public documents and endpoints a client in a browser may call: never with cookies, so open to any origin. */
const OPEN = { 'access-control-allow-origin': '*' };
const oauthError = (error: string, description: string, status = 400, headers: Record<string, string> = {}) => json(status, { error, error_description: description }, { ...OPEN, ...headers });
/** An assistant's document or keys were not reached, which may pass, rather than being wrong. */
export const unread = (why: string): boolean => why.endsWith('could not be read.');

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
export async function readForm(r: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(r.headers.get('content-type') ?? '')) return null;
  const text = await readBody(r);
  return text === null ? null : new URLSearchParams(text);
}
/** One value of a parameter that may be given once only (RFC 6749 3.1); undefined when missing, null when repeated. */
export const one = (p: URLSearchParams, k: string): string | undefined | null => { const all = p.getAll(k); return all.length > 1 ? null : all[0]; };
export const cookieOf = (r: Request, name: string): string | null => {
  for (const part of (r.headers.get('cookie') ?? '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
};
const human = (s: number) => (s % DAY === 0 ? `${s / DAY} day${s === DAY ? '' : 's'}` : s % 3600 === 0 ? `${s / 3600} hour${s === 3600 ? '' : 's'}` : `${Math.round(s / 60)} minutes`);

/* ------------------------------------------------------------------ the server */

interface Consent { cid: string; ru: string; st?: string; ch: string; res: string; cand: string[]; req: string[]; u: string; csrf: string; ck: string; at: number }
interface Code { c: string; ru: string; ch: string; res: string; s: string; a: string[]; l: GrantLimits; t: number; g: string; p: 'signature' | 'client' | 'key'; sc: string; e: number; used?: string; /** The permission the customer's "Allow" made, which the assistant comes for with this code. */ gi?: string }
interface Family { g: string; s: string; c: string; cur: string; prev: string[]; sc: string; a: string[]; res: string; e: number; st: 'active' | 'revoked'; /** True: only the client with its key may use it. */ k?: true }

export function authorizationServer(o: AuthorizationServerOptions, d: AuthorizationServerDeps): AuthorizationServer {
  const g = d.grants;
  if (!g.issuer) throw new Error('authorizationServer issues grants itself: give createActions grants: { audience, signingKey }.');
  if (!o || (typeof o.signIn !== 'function' && !(typeof o.signIn === 'string' && (o.signIn.includes('{return}') || onSite(o.signIn))))) throw new Error("authorizationServer needs signIn: your sign-in page with {return} where the address to come back to goes, such as '/login?next={return}', or a function.");
  const audience = new URL(g.audience);
  const issuer = new URL(g.issuer);
  if (audience.pathname.replace(/\/+$/, '') !== d.base) throw new Error(`authorizationServer: grants.audience (${g.audience}) must be the address of this route (${d.base}).`);
  if (issuer.origin !== audience.origin || issuer.search || issuer.hash) throw new Error('authorizationServer: the issuer of your grants must be on the same origin as your actions, without a query.');
  const secure = audience.protocol === 'https:';
  if (!secure && !/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(audience.hostname)) throw new Error('authorizationServer: your actions must be served over https.');
  const tokenSeconds = o.accessTokenSeconds ?? 900;
  if (!(Number.isSafeInteger(tokenSeconds) && tokenSeconds >= 60 && tokenSeconds <= 3600)) throw new Error('authorizationServer.accessTokenSeconds is a whole number from 60 to 3600.');
  const lifetimes = [...new Set((o.lifetimes ?? [3600, DAY, 7 * DAY, 30 * DAY]).filter((s) => Number.isSafeInteger(s) && s >= 60 && s <= g.lifetime))].sort((a, b) => a - b);
  if (o.timeZone !== undefined) try { new Intl.DateTimeFormat('en-GB', { timeZone: o.timeZone }); } catch { throw new Error('authorizationServer.timeZone is the name of a time zone, such as Europe/London.'); }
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
  const mcpResource = `${g.audience.replace(/\/+$/, '')}/mcp`;
  /** Only groups that hold something here: an assistant is told of nothing it could not be given. */
  const usedGroups = () => { const all = d.agents ? called() : []; return groupScopes.filter((s) => all.some((a) => a.risk === GROUPS[s])); };
  const pageScopes = () => { const all = d.agents ? d.actions() : []; return all.filter((a) => a.pages || a.name === BROWSER_SIGN_IN).map(scopeName); };
  /** What an assistant that connects over MCP can ask for: groups that hold something, and the website's areas that are tools there. */
  const toolScopes = () => { const t = new Set(d.tools?.() ?? []); return [...usedGroups(), ...d.actions().filter((a) => a.pages && t.has(a.name)).map(scopeName)]; };
  const prm = protectedResourceMetadata({ resource: g.audience, authorizationServers: [g.issuer], scopes: groupScopes, resourceName: business });
  const mcpPrm = protectedResourceMetadata({ resource: mcpResource, authorizationServers: [g.issuer], scopes: groupScopes, resourceName: business });
  const asPath = `/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname.replace(/\/+$/, '')}`;
  const asMetadata = {
    issuer: g.issuer, authorization_endpoint: endpoints.authorize, token_endpoint: endpoints.token, ...(registration ? { registration_endpoint: endpoints.register } : {}), revocation_endpoint: endpoints.revoke,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'], scopes_supported: groupScopes,
    authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: cimd, authorization_details_types_supported: [GRANT_TYPE],
  };
  // MCP clients look for it under the MCP endpoint's own path (RFC 9728 3.1 applied to {route}/mcp), and one that checks strictly takes only a document whose
  // `resource` is the address it asked about (3.3). It is that everywhere; without customers' assistants a token for it is one for all of these actions (onlyFor).
  const asked = () => { const m = alone?.metadata() ?? null; return m && { grant_types_supported: [...asMetadata.grant_types_supported, 'client_credentials'], agent_accounts: m }; };
  const docs: Record<string, () => string> = { [prm.path]: () => JSON.stringify(prm.metadata), [mcpPrm.path]: () => JSON.stringify(d.agents ? { ...mcpPrm.metadata, scopes_supported: d.tools?.().length ? toolScopes() : groupScopes } : mcpPrm.metadata),
    [asPath]: () => JSON.stringify(d.agents ? { ...asMetadata, scopes_supported: [...usedGroups(), ...pageScopes()], protected_resources: [d.agents.site, g.audience, mcpResource],
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], revocation_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_signing_alg_values_supported: ['ES256', 'PS384'], revocation_endpoint_auth_signing_alg_values_supported: ['ES256', 'PS384'], ...asked() } : asMetadata),
    // The website itself, which is where a personal agent starts (Personal Agent Protocol 1.0, 3.2). Only when this is the website's own issuer.
    ...(d.agents ? { '/.well-known/oauth-protected-resource': () => JSON.stringify({ resource: d.agents!.site, authorization_servers: [g.issuer], bearer_methods_supported: ['header'], scopes_supported: [...usedGroups(), ...pageScopes()], resource_name: business }) } : {}) };

  // The person's id, which a code and a refresh token need to give a grant, is kept sealed (AES-256-GCM): the store holds no person's id in the clear.
  const { hide: sealPersonId, open: openPersonId } = personSeal(g.sealKey!);
  const key = (kind: string, id: string) => `oauth-${kind}|${sha(`${d.scope}|${id}`)}`;
  const getJson = async <T>(k: string, st: Store = d.store): Promise<{ raw: string; v: T } | null> => {
    const probe = `probe:${random(9)}`;
    const v = await st.claim(k, probe, 60);
    if (v === null) { await st.swap(k, probe, null, 0).catch((e: unknown) => d.note(e)); return null; }
    if (v.startsWith('probe:')) return null;
    return { raw: v, v: JSON.parse(v) as T };
  };

  /** Agents that act for themselves, on accounts of their own. */
  let alone: AgentAccountRuntime | null = null;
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
  interface Read { status: number; type: string; cache: string; body: string }
  // Asked for by many requests at the same moment, an address is read once for all of them: one assistant's burst does not use up everybody's reads.
  const reading = new Map<string, Promise<Read>>();
  function get(at: string, most: number, id: string, from: string | null): Promise<Read> {
    const k = `${most} ${id} ${at}`; let r = reading.get(k);
    if (!r) { r = readFrom(at, most, id, from).finally(() => reading.delete(k)); reading.set(k, r); }
    return r;
  }
  async function readFrom(at: string, most: number, id: string, from: string | null): Promise<Read> {
    if (!(await mayRead(id, from))) throw new Error('too many new addresses this minute');
    if (!o.unsafeClientMetadataFetch) return guardedGet(new URL(at), local, most);
    const r = await o.unsafeClientMetadataFetch(at);
    const body = (await r.text()).slice(0, most + 1);
    if (body.length > most) throw new Error('too large');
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
      ({ status, type, cache, body: text } = await get(id, 8192, id, from));
    } catch (e) {
      d.note(new Error(`authorizationServer: the client document ${id} could not be read: ${(e as Error).message}`));
      return not('This assistant\'s description could not be read.');
    }
    if (status !== 200 || !/^application\/(.+\+)?json\b/i.test(type)) return not('This assistant\'s description could not be read.');
    let doc: unknown;
    try { doc = JSON.parse(text); } catch { return not('This assistant\'s description is not valid.'); }
    if (!isObj(doc) || doc.client_id !== id) return not('This assistant\'s description is not for this address.');
    if (doc.client_secret !== undefined || doc.client_secret_expires_at !== undefined || (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none' && !(d.agents && doc.token_endpoint_auth_method === 'private_key_jwt'))) return not(`This assistant asks for a kind of sign-in this business does not offer (${d.agents ? 'public clients, or clients with a key of their own' : 'public clients only'}).`);
    const keyed = doc.token_endpoint_auth_method === 'private_key_jwt';
    // Its keys, and the addresses it returns people to, are on the host its name comes from: nobody else's keys, nobody else's pages.
    const own = (v: unknown): v is string => { if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) return false; const k = new URL(v); return k.protocol === u.protocol && k.host === u.host && !k.username && !k.password && !k.hash; };
    if (keyed && !own(doc.jwks_uri)) return not('This assistant\'s keys are not at its own address.');
    // An agent that only ever acts for itself sends nobody back anywhere: then it has no return address, and no customer can be asked for it.
    const only = keyed && !!alone && doc.redirect_uris === undefined && Array.isArray(doc.grant_types) && doc.grant_types.length === 1 && doc.grant_types[0] === 'client_credentials';
    if (!only && (!Array.isArray(doc.redirect_uris) || doc.redirect_uris.length === 0 || doc.redirect_uris.length > 10 || !doc.redirect_uris.every(redirectOk))) return not('This assistant\'s return addresses are not valid.');
    const returns = only ? [] : doc.redirect_uris as string[];
    if (keyed && !returns.every((x) => own(x) || LOOPBACK_HOST.test(new URL(x).hostname))) return not('This assistant\'s return addresses are not its own.');
    if (keyed && !d.agents!.accepts(u.host)) return not('This business does not accept this assistant.');
    const client: Client = { id, kind: 'cimd', name: nameOf(doc.client_name), host: u.host, redirectUris: returns, ...(keyed ? { jwksUri: doc.jwks_uri as string } : {}) };
    if (keyed && alone) { const mail = Array.isArray(doc.contacts) ? doc.contacts.find((x) => typeof x === 'string' && x.length <= 200 && /^[^\s@<>"]+@[^\s@<>"]+$/.test(x)) : undefined; if (mail) client.contact = mail as string; }
    const max = Number(/max-age=(\d{1,9})/.exec(cache)?.[1] ?? 3600);
    return { client, seconds: Math.min(Math.max(max, 300), DAY) };
  }
  const keySets = new Map<string, { of: string; at: number; until: number; keys: ClientKey[] }>();
  const holdKeys = (at: string, of: string, v: { at: number; until: number; keys: ClientKey[] }): void => {
    keySets.delete(at); keySets.set(at, { of, ...v });
    if (keySets.size > 500) keySets.delete([...keySets].find(([x, y]) => x !== at && !allowed.has(y.of))?.[0] ?? keySets.keys().next().value!);
  };
  /** The public keys of a client, from its own jwks_uri: kept 5 minutes to a day as it says; a key not seen before is asked for again, at most once every 30 seconds. */
  async function keyOf(clientId: string, kid: string | null, alg: unknown, r?: Request): Promise<{ host: string; name: string | null; key: ClientKey } | string> {
    const from = r ? addressOf(r) : null, client = await clientOf(clientId, from);
    if (typeof client === 'string') return client;
    if (!client.jwksUri || !client.host) return 'This assistant has no key of its own.';
    const find = () => { const all = (keySets.get(client.jwksUri!)?.keys ?? []).filter((k) => k.alg === alg); return kid === null ? (all.length === 1 ? all[0] : undefined) : all.find((k) => k.kid === kid); };
    const have = keySets.get(client.jwksUri);
    let key = have && have.until > Date.now() ? find() : undefined;
    if (!key && (!have || have.until <= Date.now() || have.at < Date.now() - 30_000)) {
      try {
        const r = await get(client.jwksUri, 65_536, clientId, from);
        const list = r.status === 200 ? (JSON.parse(r.body) as { keys?: unknown }).keys : null;
        if (!Array.isArray(list)) throw new Error(`it answered ${r.status} without keys`);
        const max = Number(/max-age=(\d{1,9})/.exec(r.cache)?.[1] ?? 600);
        holdKeys(client.jwksUri, clientId, { at: Date.now(), until: Date.now() + Math.min(Math.max(max, 300), DAY) * 1000, keys: list.slice(0, 50).map(clientKey).filter((k): k is ClientKey => k !== null) });
      } catch (e) {
        d.note(new Error(`authorizationServer: the keys of ${clientId} could not be read: ${(e as Error).message}`));
        // Not known is not trusted: keys that cannot be read again are used no longer than they said.
        holdKeys(client.jwksUri, clientId, { at: Date.now(), until: Date.now() + 5_000, keys: [] });
        return 'This assistant\'s keys could not be read.';
      }
      key = find();
    }
    return key ? { host: client.host, name: client.name, key } : 'This assistant has not published this key.';
  }
  const signIns = { at: 0, all: 0, by: new Map<string, number>() };
  const roomFor = (host: string): boolean => {
    const now = Math.floor(Date.now() / 60_000);
    if (signIns.at !== now) { signIns.at = now; signIns.all = 0; signIns.by.clear(); }
    const n = (signIns.by.get(host) ?? 0) + 1;
    signIns.by.set(host, n);
    return (signIns.all += 1) <= 3000 && n <= 1500;
  };
  const ASSERTION = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
  /** Who a token or revocation request is from: a public client by its name only, or one that proves itself with its key (RFC 7523 private_key_jwt). */
  async function clientAuth(f: URLSearchParams, r: Request): Promise<{ cid: string | null; keyed: boolean } | Response> {
    const cid = f.get('client_id');
    if (!f.has('client_assertion') && !f.has('client_assertion_type')) return { cid, keyed: false };
    const no = (why: string) => oauthError('invalid_client', why, 401);
    if (!d.agents) return no('Clients here are public.');
    if (f.getAll('client_assertion').length !== 1 || f.get('client_assertion_type') !== ASSERTION) return no('client_assertion_type is the JWT bearer type, and client_assertion one signed JWT.');
    const t = readSigned(f.get('client_assertion')!);
    const c = t?.claims;
    if (!t || !c || typeof c.iss !== 'string' || c.sub !== c.iss || (cid !== null && !same(cid, c.iss))) return no('The assertion names its client in iss and sub.');
    // Never a token of another kind that the same key signs (RFC 8725 3.11).
    if (t.header.typ !== undefined && !/^(jwt|client-authentication\+jwt)$/i.test(String(t.header.typ))) return no('This is not a client assertion.');
    if (typeof c.aud !== 'string' || !same(c.aud, g.issuer!)) return no(`The assertion is for ${g.issuer} only, as one text.`);
    const now = Date.now() / 1000;
    if (typeof c.exp !== 'number' || typeof c.iat !== 'number' || c.exp <= now - 30 || c.iat > now + 30 || c.exp - c.iat > 300 || c.exp <= c.iat || (c.nbf !== undefined && !(typeof c.nbf === 'number' && c.nbf <= now + 30))) return no('The assertion has expired, or lasts longer than five minutes.');
    if (typeof c.jti !== 'string' || c.jti.length < 8 || c.jti.length > 200) return no('The assertion needs a jti of its own.');
    const k = await keyOf(c.iss, typeof t.header.kid === 'string' ? t.header.kid : null, t.header.alg, r);
    if (typeof k === 'string') return unread(k) ? oauthError('temporarily_unavailable', k, 503, { 'retry-after': '15' }) : no(k);
    if (!holds(t, k.key)) return no('The assertion is not signed by this client.');
    // Each is remembered until it can no longer be used, so how many are taken is bounded: they must never crowd out the actions.
    if (!roomFor(k.host)) return oauthError('temporarily_unavailable', 'Too many requests just now. Try again in a minute.', 429, { 'retry-after': '60' });
    if ((await d.store.claim(key('assertion', `${c.iss}|${c.jti}`), '1', 400)) !== null) return no('This assertion was already used.');
    return { cid: c.iss, keyed: true };
  }
  /** A client whose every request is signed by its host: its grants are to the host, and only they can buy. */
  const provenHost = (c: Client): string | null => (c.kind === 'cimd' && c.host && proven.has(c.host) ? c.host : null);
  const canBuy = (c: Client) => !!currency && (provenHost(c) !== null || !!c.jwksUri || g.unsafeDeclared);

  /* ---------------- scopes */
  const grantable = () => d.actions();
  function scopeName(a: { name: string; pages?: readonly string[] | undefined }): string { return a.name === BROWSER_SIGN_IN ? BROWSER_SCOPE : a.pages ? `web:${a.name}` : `action:${a.name}`; }
  const called = () => grantable().filter((a) => !a.pages && a.name !== BROWSER_SIGN_IN);
  /** The actions a request may ask for: scopes (or RFC 9396 authorization_details), never more than are offered. A string: what is wrong. */
  function candidates(scope: string | undefined, details: string | undefined, strict = false): { names: string[]; asked: string[] } | string {
    const all = grantable();
    if (!all.length) return 'This business offers no actions to assistants.';
    const names = new Set<string>(); const asked: string[] = [];
    if (scope !== undefined && scope.trim()) {
      for (const s of scope.trim().split(/\s+/)) {
        if (s in GROUPS) { asked.push(s); for (const a of called()) if (a.risk === GROUPS[s as Group]) names.add(a.name); }
        else if (/^(action|web|poppy):/.test(s)) { const a = all.find((x) => scopeName(x) === s); if (!a) return `There is no ${s.slice(0, 67)} here.`; asked.push(s); names.add(a.name); }
        else if (strict && s !== 'offline_access') return `There is no scope ${s.slice(0, 60)} here.`;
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
    if (scope === undefined && details === undefined) { const t = new Set(d.tools?.() ?? []); for (const a of all) if (a.name !== BROWSER_SIGN_IN && (!a.pages || t.has(a.name))) names.add(a.name); }
    return { names: all.filter((a) => names.has(a.name)).map((a) => a.name), asked };
  }
  /** The scope of a grant, for the token response: each group all of whose offered actions it has, and each other action by name. */
  function scopeOf(actions: string[]): string {
    const all = grantable();
    const out: string[] = [];
    const covered = new Set<string>();
    for (const s of groupScopes) {
      const of = called().filter((a) => a.risk === GROUPS[s]).map((a) => a.name);
      if (of.length && of.every((n) => actions.includes(n))) { out.push(s); of.forEach((n) => covered.add(n)); }
    }
    for (const n of actions) if (!covered.has(n)) out.push(scopeName(all.find((a) => a.name === n) ?? { name: n }));
    return out.join(' ');
  }
  const risks = () => new Map(grantable().map((a) => [a.name, a.risk]));
  /** The actions of a scope asked for at refresh, out of the grant's own: each scope must name some of them, and none can name anything else. Null: it asks for more. */
  function narrowed(asked: string, f: Family): string[] | null {
    const r = new Map(called().map((a) => [a.name, a.risk])), names = new Map(grantable().map((a) => [scopeName(a), a.name]));
    const out = new Set<string>();
    for (const s of asked.trim().split(/\s+/)) {
      const one = names.get(s) ?? (s.startsWith('action:') ? s.slice(7) : undefined);
      const of = s in GROUPS ? f.a.filter((n) => r.get(n) === GROUPS[s as Group]) : one !== undefined && f.a.includes(one) ? [one] : [];
      if (!of.length) return null;
      of.forEach((n) => out.add(n));
    }
    return f.a.filter((n) => out.has(n));
  }

  /**
   * The services a token can be for: all of them (these actions, or the website whose issuer this is), or the MCP endpoint alone.
   * The MCP endpoint is always one of them: an MCP client names the address it connects to as its resource, as the MCP specification asks of it. Until
   * 25 December 2026 that was accepted only where customers' assistants were on, and a website that had turned on this sign-in alone refused every such
   * client (found by the check of an installation, on a website wired by hand). Without customers' assistants it gives what the actions' own address
   * gives, and no more.
   */
  const served = (resource: string) => resource === g.audience || resource === mcpResource || (!!d.agents && resource === d.agents.site);
  const onlyFor = (resource: string | null): string | undefined => (d.agents && resource === mcpResource ? mcpResource : undefined);

  /* ---------------- /authorize */
  const back = (r: Request, ru: string, params: Record<string, string | undefined>) => {
    const u = new URL(ru);
    for (const [k, v] of Object.entries({ ...params, iss: g.issuer! })) if (v !== undefined) u.searchParams.set(k, v);
    // An error other than the person's own no: their "Allow" came to nothing, and is not called saved.
    const words = params.error === undefined || params.error === 'access_denied' ? 'Your answer is saved. You are being taken back.' : 'This could not be finished. You are being taken back to the assistant: to try again, start again there.';
    return onward(r, u.toString(), 'Back to the assistant', words, 'Go back now') ?? new Response(null, { status: 303, headers: { location: u.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  };
  async function signedIn(r: Request): Promise<{ id: string; hash: string } | null | 'error'> {
    let who: unknown;
    try { who = await d.user(r); } catch { return null; }
    if (!who) return null;
    try { return d.userKey(who); } catch (e) { d.note(e); return 'error'; }
  }

  /** For a sign-in page that cannot send people back: it opens in a second tab, and this one keeps the question. Somebody signed in goes straight on. */
  async function signInFirst(r: Request): Promise<Response> {
    const to = new URL(r.url).searchParams.get('return');
    if (!onSite(to)) return problemPage('This link is not complete.');
    if (await signedIn(r)) return new Response(null, { status: 303, headers: { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    return page(`Sign in to ${business} first`, `<h1>Sign in to ${esc(business)} first</h1><p>The sign-in page opens in a new tab. Sign in there as you always do, then come back to this tab and go on.</p>
<p class="row"><a class="go yes" href="${esc(o.signIn as string)}" target="_blank" rel="noopener">Open the sign-in page</a><a class="go" href="${esc(to)}">I have signed in</a></p>`, 200, null);
  }

  /** Who an assistant is in the grants it gets, and in the list of them: the host that is proved, or else its client ID. */
  const agentOf = (client: Client): string => provenHost(client) ?? (client.jwksUri ? client.host! : shortId(client.id));
  const isLive = (x: GrantSummary, at = Date.now()): boolean => !x.revoked && Date.parse(x.expiresAt) > at;
  /** For the consent page: this customer's earlier permissions for the same assistant, which another answer does not change. */
  async function already(client: Client, user: string): Promise<string> {
    const agent = agentOf(client);
    let n: number;
    try { n = d.own ? (await d.own.grantsOf(user)).filter((x) => !x.own && x.agent === agent && isLive(x)).length : 0; } catch (e) { d.note(e); return '<p>Whether you allowed this assistant before could not be looked up just now.</p>'; }
    const where = `<a href="${esc(permissionsAt)}" target="_blank" rel="noopener">your page for AI assistants</a>`;
    return n === 0 ? '' : `<p>As far as this website can tell, you already allowed this assistant here${n === 1 ? '. That permission stays as it is, whatever you choose now, until it ends or you stop it' : `, ${n} times. Those permissions stay as they are, whatever you choose now, until they end or you stop them`} on ${where}. To let it do less than before, stop it there first, and then allow it again.</p>`;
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
    if (!ru || !returnsTo(client, ru)) return problemPage('The address the assistant wants to return to is not one it registered.');
    const state = one(p, 'state');
    // Every client here registered itself or named its own document, so its return address may be anybody's: until the person has seen the consent page,
    // an error is shown here and never sent there, or this site's address would forward people to any page (RFC 9700 4.11.2).
    // Shown here, never an automatic redirect (that would make this site send people anywhere). A client with keys of its own gets a link back with the error.
    const fail = (error: string, description: string) => {
      if (!client.jwksUri) return problemPage(`${description} (${error})`);
      const to = new URL(ru); to.searchParams.set('error', error); to.searchParams.set('error_description', description); to.searchParams.set('iss', g.issuer!);
      if (p.get('state')) to.searchParams.set('state', p.get('state')!);
      return page('This sign-in cannot go on', `<h1>This sign-in cannot go on</h1><p class="err">${esc(description)} (${esc(error)})</p><p class="muted">Nothing was allowed.</p><p><a href="${esc(to.toString())}">Go back to ${esc(to.host)}</a></p>`, 400, null);
    };
    if (state === null || (state !== undefined && !/^[\x20-\x7e]{1,500}$/.test(state))) return fail('invalid_request', 'state is given once, as visible text.');
    for (const k of ['response_type', 'code_challenge', 'code_challenge_method', 'resource', 'scope', 'authorization_details']) if (one(p, k) === null) return fail('invalid_request', `${k} is given more than once.`);
    if (p.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code.');
    const challenge = p.get('code_challenge');
    if (!challenge) return fail('invalid_request', 'PKCE is required: code_challenge with code_challenge_method=S256.');
    if (p.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'Only code_challenge_method=S256: plain is not accepted.');
    if (!CHALLENGE.test(challenge)) return fail('invalid_request', 'code_challenge is not an S256 challenge.');
    const resource = p.get('resource') ?? g.audience;
    if (!served(resource)) return fail('invalid_target', `This server issues grants for ${g.audience} only.`);
    if (p.has('request') || p.has('request_uri')) return fail('request_not_supported', 'Request objects are not supported.');
    // A client of the Personal Agent Protocol says what it wants, all of it known here (1.0, 4.7).
    if (client.jwksUri && !p.get('scope')?.trim() && !p.has('authorization_details')) return fail('invalid_scope', 'The assistant did not say what it wants to do (scope).');
    const c = candidates(p.get('scope') ?? undefined, p.get('authorization_details') ?? undefined, !!client.jwksUri);
    if (typeof c === 'string') return fail(c.startsWith('authorization_details') ? 'invalid_authorization_details' : 'invalid_scope', c);
    // Only an assistant with a key of its own can sign its browser in, so nobody else's customer is asked about it.
    if (!client.jwksUri) c.names = c.names.filter((n) => n !== BROWSER_SIGN_IN);
    if (!c.names.length) return fail('invalid_scope', 'Nothing asked for is offered here.');

    const who = await signedIn(r);
    if (who === 'error') return problemPage('It is not clear who is signed in.', 500);
    if (!who) {
      const there = d.signIns?.()?.hinted(r);
      if (there) return new Response(null, { status: 303, headers: { location: there, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
      const u = new URL(r.url);
      const to = `${u.pathname}${u.search}`;
      return new Response(null, { status: 303, headers: { location: signInAt(o.signIn, d.base)(to), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    }
    // Ties the form to this browser: a page of another site cannot send it (the cookie stays here, SameSite=Strict), nor can anybody who has not seen the form.
    const had = cookieOf(r, cookieName);
    const ck = had && /^[A-Za-z0-9_-]{43}$/.test(had) ? had : random();
    const consent: Consent = { cid, ru, ...(state !== undefined ? { st: state } : {}), ch: challenge, res: resource, cand: c.names, req: c.asked, u: who.hash, csrf: random(), ck: sha(ck), at: Date.now() };
    const id = random(18);
    if ((await d.store.claim(key('consent', id), JSON.stringify(consent), CONSENT_SECONDS)) !== null) return problemPage('Try again.', 503);
    const cookie = `${cookieName}=${ck}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${CONSENT_SECONDS}${secure ? '; Secure' : ''}`;
    return consentPage(id, consent, client, null, cookie, undefined, `${await d.signIns?.()?.whose(r).catch(() => '') ?? ''}${await already(client, who.id)}`);
  }

  /** Where the person goes afterwards, in words: an app on their own computer listens at an address that says nothing to them. */
  const returnsIn = (uri: string): string => { const h = URL.canParse(uri) ? new URL(uri).hostname : uri; return /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(h) ? 'the app on this computer' : /^https?:/i.test(uri) ? new URL(uri).host : `the app that opens ${uri.split(':')[0]!.slice(0, 40)}: links`; };
  function consentPage(id: string, c: Consent, client: Client, error: string | null, cookie?: string, before?: URLSearchParams, whose = ''): Response {
    const all = grantable().filter((a) => c.cand.includes(a.name));
    const host = provenHost(client);
    const said = client.name ? `It says it is “${esc(client.name)}”.` : 'It gives no name.';
    const who = client.kind === 'cimd'
      ? `<p><strong>An assistant from ${esc(client.host!)}</strong>. ${said}${host ? ' It proves it is from there on every request.' : client.jwksUri ? ' It has proved it is from there with its own key.' : ''}</p>`
      : `<p><strong>An assistant that says it is “${esc(client.name ?? 'unnamed')}”</strong>. ${esc(business)} has not checked who made it.</p>`;
    const buys = canBuy(client);
    const ticked = (n: string, risk: string) => (before ? before.getAll('action').includes(n) : risk !== 'purchase');
    const box = (a: { name: string; title: string; description: string; risk: string }, enabled: boolean) => `<label class="act"><input type="checkbox" name="action" value="${esc(a.name)}"${enabled && ticked(a.name, a.risk) ? ' checked' : ''}${enabled ? '' : ' disabled'}> ${esc(a.title)}${a.description === a.title ? '' : `<small>${esc(a.description)}</small>`}</label>`;
    const sees = all.filter((a) => a.risk === 'read' && a.name !== BROWSER_SIGN_IN), changes = all.filter((a) => a.risk === 'write'), buying = all.filter((a) => a.risk === 'purchase');
    const browses = all.filter((a) => a.name === BROWSER_SIGN_IN);
    const capped = (k: 'maxAmountMinor' | 'maxTotalMinor') => (g.cap[k] !== undefined && currency ? ` <span class="muted">at most ${esc(money(g.cap[k]!))}</span>` : '');
    const val = (k: string) => esc(before?.get(k) ?? '');
    const life = Number(before?.get('lifetime') ?? lifetimes.find((s) => s >= DAY) ?? lifetimes[0]);
    const body = `<h1>Let an assistant act for you at ${esc(business)}?</h1>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<div class="who">${who}<p class="muted">After you choose, you go back to ${esc(returnsIn(c.ru))}.</p>${whose}</div>
<form method="post" action="${esc(`${d.base}/oauth/authorize`)}">
<input type="hidden" name="consent" value="${esc(id)}"><input type="hidden" name="csrf" value="${esc(c.csrf)}">
${client.jwksUri ? `<p><strong>Only continue if you asked it to do this just now.</strong></p>` : ''}
${browses.length ? `<h2>On this website</h2>${browses.map((a) => box(a, true)).join('')}` : ''}
${sees.length ? `<h2>It may see</h2>${sees.map((a) => box(a, true)).join('')}` : ''}
${changes.length ? `<h2>It may change</h2>${changes.map((a) => box(a, true)).join('')}` : ''}
${buying.length ? `<h2>It may buy for you</h2>${buys ? `${buying.map((a) => box(a, true)).join('')}
<p>Only within these limits${currency ? ` (${esc(currency)})` : ''}:</p>
<label>Most for one order <input type="text" inputmode="decimal" name="max_amount" value="${val('max_amount')}" autocomplete="off">${capped('maxAmountMinor')}</label>
<label>Most in total <input type="text" inputmode="decimal" name="max_total" value="${val('max_total')}" autocomplete="off">${capped('maxTotalMinor')}</label>
<label><input type="checkbox" name="confirm_buy" value="yes"${before?.get('confirm_buy') === 'yes' ? ' checked' : ''}> I allow it to spend my money up to these limits.</label>`
    : `${buying.map((a) => box(a, false)).join('')}<p class="warn">This assistant cannot be allowed to buy here: ${currency ? 'it does not prove who it is on every request, so anybody who took its key could spend for you.' : 'this business has not set a currency for limits.'}</p>`}` : ''}
<h2 id="for-how-long">For how long</h2>
<label><select name="lifetime" aria-labelledby="for-how-long">${lifetimes.map((s) => `<option value="${s}"${s === life ? ' selected' : ''}>${esc(human(s))}</option>`).join('')}</select></label>
<p class="muted">You can stop this${d.own ? ` on <a href="${esc(`${d.base}/oauth/permissions`)}" target="_blank" rel="noopener">your page for AI assistants</a>` : ''} at any time, also before the assistant has connected. What was already done stays done.</p>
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

  /* ---------------- /permissions: the customer's own page */
  const permissionsAt = `${d.base}/oauth/permissions`;
  // What a customer allows is a permission from the moment they press "Allow" (decide, and grants.ts, `waiting`): it is on this page before the
  // assistant has come for it, and a stop reaches it like any other. Until 25 December 2026 it was only a code for up to a minute, on no list,
  // and no stop reached it. A note that every stop wrote, and that the code was held against, had been tried on 24 December and taken out the
  // same evening (its reader made a sign-in survive a stop in two ways); the page then said that an assistant allowed in the last minute might
  // not be on it yet. There is nothing of either left: one record, one stop.
  /** What went wrong on that page, in its own words: nobody is signing in there, and nothing was asked. */
  const permissionsProblem = (title: string, words: string, status: number): Response => page(title, `<h1>${esc(title)}</h1><p class="err">${esc(words)}</p><p><a href="${esc(permissionsAt)}">Open your page for AI assistants again</a></p>`, status, null);
  /** Said whenever a stop may not have worked: never that it did, and never that nothing happened. */
  const notCertain = (): Response => permissionsProblem('It is not certain that the assistant was stopped', 'Something went wrong here. The assistant may still act for you. If you stopped more than one, some may have been stopped and others not. Open your page again and look: if the assistant still has a button to stop it, press it again.', 500);
  /**
   * What the signed-in customer has allowed, what each assistant has used of it, and a button that ends it. Only their own, and only from this page: the form is tied to
   * this browser and this customer. An assistant is never let in here, whoever it acts for.
   */
  async function permissions(r: Request): Promise<Response> {
    const at = permissionsAt, who = await signedIn(r);
    if (who === 'error') return r.method === 'POST' || new URL(r.url).searchParams.has('stopped') ? notCertain() : permissionsProblem('This page cannot be shown just now', 'It is not clear who is signed in. Nothing was changed.', 500);
    if (!who) return new Response(null, { status: 303, headers: { location: signInAt(o.signIn, d.base)(at), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    const had = cookieOf(r, cookieName), ck = had && /^[A-Za-z0-9_-]{43}$/.test(had) ? had : random(), csrf = (c: string) => sha(`permissions\n${c}\n${who.hash}`);
    // Live as of the moment before the reading began: one that is collected while a slow store is read must not pass for one that ended meanwhile.
    const since = Date.now(), mine = await d.own!.grantsOf(who.id), live = (x: GrantSummary) => isLive(x, since);
    // A customer thinks of an assistant, not of a permission: one that signed in twice has two, which look alike.
    const sameAs = (a: GrantSummary) => (x: GrantSummary): boolean => x.agent === a.agent && x.own === a.own;
    if (r.method === 'POST') {
      if (!fromHere(r, audience.origin)) return permissionsProblem('Open this page again', 'This form can only be sent from this site. Nothing was stopped.', 403);
      const f = await readForm(r), id = f?.get('stop') ?? '';
      if (!f || !had || !same(f.get('csrf') ?? '', csrf(had))) return page('Open this page again', `<h1>Open this page again</h1><p class="err">It was open for too long, or you signed in as somebody else since. Nothing was changed.</p><p><a href="${esc(at)}">Open it again</a></p>`, 403, null);
      // One assistant with all it holds, or all of them; never one that is not this customer's.
      const chosen = mine.find((x) => x.id === id), meant = chosen ? sameAs(chosen) : () => id === 'all', stop = mine.filter((x) => live(x) && meant(x));
      // Pressed once more (a double click, a page left open): it was stopped by the first press, and that is what is said again.
      const once = id === 'all' ? mine.some((x) => x.revoked) : !!chosen?.revoked;
      if (!stop.length && !once) return permissionsProblem('Nothing was stopped just now', 'That permission is not one of yours, or has already ended. Others may still be in force: your page shows them.', 404);
      // One that fails does not keep the others from being stopped. Then it is looked at again: what is still live was not stopped, whatever the store said.
      let failed = false;
      for (const x of stop) await d.revoke(x.id).catch((e: unknown) => { d.note(e); failed = true; });
      if (failed || (await d.own!.grantsOf(who.id)).some((x) => live(x) && meant(x))) return notCertain();
      const shown = id === 'all' || chosen?.revoked || stop.some((x) => x.id === id) ? id : stop[0]!.id;
      return new Response(null, { status: 303, headers: { location: `${at}?stopped=${encodeURIComponent(shown)}${id !== 'all' && stop.length > 1 ? `&n=${stop.length}` : ''}`, 'cache-control': 'no-store', 'referrer-policy': 'same-origin' } });
    }
    const known = new Map(d.actions().map((a) => [a.name, a])), day = (t: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: o.timeZone ?? 'UTC', timeZoneName: 'short' }).format(new Date(t));
    const sum = (l: GrantLimits, minor: number) => { const c = l.currency ?? currency; if (!c) return String(minor); const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency: c }); return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2)); };
    const alike = (x: GrantSummary) => mine.filter((y) => live(y) && sameAs(x)(y)).length;
    const one = (x: GrantSummary) => {
      const from = URL.canParse(x.agent) ? new URL(x.agent).host : x.agent, name = x.registered ? `An assistant that says it is “${esc(x.registered.name ?? 'unnamed')}”` : `An assistant from ${esc(from)}`, l = x.limits;
      // Limits on money say something only where it may spend.
      const money = !x.actions.some((n) => known.get(n)?.risk === 'purchase') ? '' : [l.maxAmountMinor !== undefined ? `Up to ${sum(l, l.maxAmountMinor)} for one order` : '', l.maxTotalMinor !== undefined ? `${sum(l, x.used.amountMinor)} of ${sum(l, l.maxTotalMinor)} spent` : ''].filter(Boolean).join(', ');
      return `<div class="who"><p><strong>${name}</strong>${x.registered ? ` <span class="muted">It goes back to ${esc([...new Set(x.registered.returnsTo.map((u) => returnsIn(/^[a-z][a-z\d+.-]*:\/\//i.test(u) ? u : `http://${u}`)))].join(', '))}.</span>` : ''}</p><p>What it may see and do:</p><ul>${x.actions.map((n) => `<li>${esc((known.get(n)?.title ?? n).replace(/\.$/, ''))}</li>`).join('')}</ul><p class="muted">${x.lost ? 'What it did and what it used are not known here any more' : x.used.calls === 0 ? `Not used yet${l.maxCalls !== undefined ? ` (at most ${l.maxCalls === 1 ? 'once' : `${l.maxCalls} times`})` : ''}` : `Used ${x.used.calls === 1 ? 'once' : `${x.used.calls} times`}${l.maxCalls !== undefined ? ` of ${l.maxCalls}` : ''}`}${money && !x.lost ? `. ${esc(money)}` : ''}. ${live(x) ? (x.connected ? `You allowed it on ${esc(day(x.issuedAt))}. It ends by itself on ${esc(day(x.expiresAt))}.` : `You allowed it on ${esc(day(x.issuedAt))}. It has not connected yet: if it does not within a minute, this ends by itself.`) : x.lost ? 'It does not work any more.' : !x.connected && Date.parse(x.expiresAt) <= Date.now() ? 'It never connected, and the permission ended.' : x.revoked ? 'Stopped.' : 'Ended.'}</p>${x.recent.length ? `<p>What it did last:</p><ul>${x.recent.map((h) => `<li>${esc((known.get(h.action)?.title ?? h.action).replace(/\.$/, ''))}${h.reference ? `, ${esc(h.reference)}` : ''}, ${esc(day(h.at))}${h.certain ? '' : ' (sent: your account shows what came of it)'}</li>`).join('')}</ul>` : ''}${live(x) && alike(x) > 1 ? `<p>As far as this website can tell, this is one of ${alike(x)} permissions the same assistant has from you. Stopping one of them stops them all.</p>` : ''}${live(x) ? `<button type="submit" name="stop" value="${esc(x.id)}" aria-label="Stop ${esc(x.registered?.name ?? from)}">Stop it</button>` : ''}</div>`;
    };
    const on = mine.filter(live), ended = mine.filter((x) => !live(x)), off = ended.slice(0, 20), q = new URL(r.url).searchParams, which = q.get('stopped');
    // Said only where it is so: anybody can make a link with these words in it.
    const it = ended.find((x) => x.id === which && x.revoked), stopped = which === 'all' ? ended.some((x) => x.revoked) && !on.length : !!it && !on.some(sameAs(it));
    const n = it ? Number(q.get('n')) : 0, many = it && Number.isInteger(n) && n > 1 && n <= ended.filter((x) => x.revoked && sameAs(it)(x)).length;
    const body = `<h1>AI assistants that act for you at ${esc(business)}</h1>
${stopped ? `<p class="who" role="status">Stopped. ${many ? `As far as this website can tell, the same assistant had ${n} permissions from you, and all of them were stopped. ` : ''}What was already done stays done. A request that was already on its way when you pressed the button may still be carried out.</p>` : ''}
${on.length ? `<p>You allowed these. Once you stop an assistant, every new request it makes for you here is refused. A request that is already on its way when you press the button may still be carried out. Stopping does not undo an order, or what the assistant has already read.</p>
<p>To let an assistant do more, connect it here again from the assistant, and tick everything it may do. You do not have to stop it first. To let it do less, stop it here first, and then connect it again.</p>
<form method="post" action="${esc(at)}"><input type="hidden" name="csrf" value="${esc(csrf(ck))}">${on.map(one).join('<br>')}${on.length > 1 ? '<div class="row"><button type="submit" name="stop" value="all">Stop all of them</button></div>' : ''}</form>` : '<p>None are shown. An assistant can do nothing for you here until you allow it.</p>'}
${off.length ? `<h2>Before</h2>${off.map(one).join('<br>')}` : ''}`;
    return page(`AI assistants that act for you at ${business}`, body, 200, null, `${cookieName}=${ck}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAY}${secure ? '; Secure' : ''}`);
  }

  /** A form that was answered before, such as by the first press of a double click: what that answer gave may stand, so it is never said that nothing was allowed. */
  const answered = (words: string): Response => page('This page cannot be used again', `<h1>This page cannot be used again</h1><p class="err">${esc(words)}</p><p>You may have allowed it already${d.own ? `: <a href="${esc(permissionsAt)}">your page for AI assistants</a> shows it if so` : ''}. If not, go back to the assistant and try again.</p>`, 400, null);
  async function decide(r: Request): Promise<Response> {
    // Only from this site's own page: a form another site posts here is refused (with the SameSite cookie, twice over).
    if (!fromHere(r, audience.origin)) return problemPage('This form can only be sent from this site.', 403);
    const f = await readForm(r);
    if (!f) return problemPage('The form could not be read.');
    const id = f.get('consent') ?? '';
    if (!/^[A-Za-z0-9_-]{24}$/.test(id)) return problemPage('This page has expired. Go back to the assistant and start again.');
    const k = key('consent', id);
    const got = await getJson<Consent | { used: true }>(k);
    if (!got || 'used' in got.v) return answered('This page has expired or was already answered.');
    const c = got.v;
    const ck = cookieOf(r, cookieName);
    if (!same(f.get('csrf') ?? '', c.csrf) || !ck || !same(sha(ck), c.ck)) return problemPage('This form was not sent from the page this site showed you.', 403);
    const who = await signedIn(r);
    if (!who || who === 'error' || !same(who.hash, c.u)) return problemPage('You are not signed in as the person who was asked.', 403);
    let client: Client | string;
    try { client = await clientOf(c.cid); } catch (e) { d.note(e); return problemPage('This could not be checked just now. Try again in a moment.', 503); }
    if (typeof client === 'string' || !returnsTo(client, c.ru)) return problemPage(typeof client === 'string' ? client : 'The assistant has changed its return addresses.');
    const finish = async (): Promise<boolean> => d.store.swap(k, got.raw, JSON.stringify({ used: true }), CONSENT_SECONDS);
    if (f.get('decision') !== 'allow') {
      if (!(await finish())) return answered('This page was already answered.');
      return back(r, c.ru, { error: 'access_denied', error_description: 'The person did not allow it.', state: c.st });
    }
    const again = async (message: string) => consentPage(id, c, client as Client, message, undefined, f, await already(client as Client, who.id));
    const chosen = [...new Set(f.getAll('action'))];
    // Never more than was asked for and shown.
    if (chosen.some((n) => !c.cand.includes(n))) return again('That choice was not offered.');
    if (!chosen.length || (chosen.length === 1 && chosen[0] === BROWSER_SIGN_IN && c.cand.length > 1)) return again('Choose at least one thing, or choose “Do not allow”.');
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
    if (!(await finish())) return answered('This page was already answered.');
    const code = random();
    const host = provenHost(client);
    if (client.kind === 'cimd') await known(client.id);
    const proof = host ? 'signature' as const : client.jwksUri ? 'key' as const : 'client' as const;
    // The code's minute begins here, before the permission is written, whose own time is a few seconds longer: a slow store cannot leave a code
    // that outlives what it stands for.
    const until = Date.now() + CODE_SECONDS * 1000;
    // The permission itself, from this moment: on the customer's page, and to be stopped there, before the assistant has come for it. It has no
    // token yet, and ends by itself a few seconds after the code does if nobody comes. (Until 25 December 2026 it was made only when the code
    // was collected: what a customer had allowed in the last minute was on no list, and no stop reached it.)
    let made: { id: string };
    try { made = await g.create({ user: who.id, agent: agentOf(client), actions: chosen, limits, expiresIn: lifetime, proof, clientId: c.cid, tokenSeconds, waiting: CODE_SECONDS + 5 }); }
    catch (e) {
      // The assistant is told, so that it does not wait for a code that will not come. Only this package's own words are passed on, never a store's.
      d.note(e); const said = String((e as Error | undefined)?.message ?? '');
      return back(r, c.ru, said.startsWith('grants.issue: ') ? { error: 'server_error', error_description: said.replace(/^grants\.issue: /, ''), state: c.st } : { error: 'temporarily_unavailable', error_description: said.startsWith('Delegation is off') ? 'This business does not accept grants just now.' : 'This could not be finished just now. Start it again.', state: c.st });
    }
    const kept: Code = { c: c.cid, ru: c.ru, ch: c.ch, res: c.res, s: sealPersonId(who.id), a: chosen, l: limits, t: lifetime, g: agentOf(client), p: proof, sc: scopeOf(chosen), e: until, gi: made.id };
    // Kept longer than it is valid, as a hash: so that a code used twice can withdraw what the first use gave (RFC 6749 4.1.2).
    // Where the code cannot be written, the permission just made is ended again and the assistant is told, as where the permission itself could
    // not be made: a page that said "Nothing was allowed" would not be true of a permission that stands on the customer's list for a minute.
    let written = false;
    try { written = (await d.store.claim(key('code', code), JSON.stringify(kept), CONSENT_SECONDS)) === null; } catch (e) { d.note(e); }
    if (!written) {
      await d.revoke(made.id).catch((e: unknown) => d.note(e));
      return back(r, c.ru, { error: 'temporarily_unavailable', error_description: 'This could not be finished just now. Start it again.', state: c.st });
    }
    return back(r, c.ru, { code, state: c.st });
  }

  /* ---------------- /token */
  async function withdraw(familyKey: string | null, grantId: string | null, why: string): Promise<boolean> {
    if (familyKey) {
      for (let i = 0; i < 20; i += 1) {
        const f = await getJson<Family>(familyKey);
        if (!f) break;
        // Taken before the family is looked at: where it was withdrawn before and the stop of its permission failed then, that stop is owed still.
        grantId ??= f.v.g;
        if (f.v.st === 'revoked') break;
        if (await d.store.swap(familyKey, f.raw, JSON.stringify({ ...f.v, st: 'revoked' }), Math.max(60, Math.ceil((f.v.e - Date.now()) / 1000) + 60))) { grantId = f.v.g; break; }
      }
    }
    // Said only where it is so. Until 25 December 2026 a stop that failed was swallowed here: the caller was told "the grant has been withdrawn",
    // the log said so too, and the assistant went on (found by an independent reader).
    const done = grantId ? await d.revoke(grantId).then(() => true, (e: unknown) => { d.note(e); return false; }) : true;
    d.note(new Error(`authorizationServer: ${why}; ${!grantId ? 'there was no grant to withdraw' : done ? 'the grant was withdrawn' : 'the grant could NOT be withdrawn just now'}.`));
    return done;
  }
  const tokenAnswer = (access: { token: string; tokenExpiresAt: number }, refresh: string | null, sc: string, actions: string[], limits: GrantLimits, more: Record<string, unknown> = {}) => {
    const wire = Object.fromEntries(Object.entries({ currency: limits.currency, max_amount_minor: limits.maxAmountMinor, max_total_minor: limits.maxTotalMinor, max_calls: limits.maxCalls }).filter(([, v]) => v !== undefined));
    return json(200, { access_token: access.token, token_type: 'Bearer', expires_in: Math.max(0, access.tokenExpiresAt - Math.floor(Date.now() / 1000)), ...(refresh === null ? {} : { refresh_token: refresh }), scope: sc,
      authorization_details: [{ type: GRANT_TYPE, locations: [g.audience], actions, ...(Object.keys(wire).length ? { limits: wire } : {}) }], ...more }, OPEN);
  };
  const parseRefresh = (t: string) => { const m = /^hwr_([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/.exec(t); return m ? { fid: m[1]!, secret: m[2]! } : null; };

  async function token(r: Request): Promise<Response> {
    if (r.headers.get('authorization')) return oauthError('invalid_client', 'Clients here are public (token_endpoint_auth_method none): send client_id in the body, and no secret.', 401);
    const f = await readForm(r);
    if (!f) return oauthError('invalid_request', 'Send application/x-www-form-urlencoded, at most 16 KB.');
    for (const k of ['grant_type', 'code', 'redirect_uri', 'code_verifier', 'client_id', 'refresh_token', 'resource', 'scope', 'client_assertion', 'client_assertion_type', 'terms_accepted']) if (one(f, k) === null) return oauthError('invalid_request', `${k} is given more than once.`);
    if (f.has('client_secret')) return oauthError('invalid_client', 'Clients here have no secret.', 401);
    const who = await clientAuth(f, r);
    if (who instanceof Response) return who;
    const { cid, keyed } = who;
    if (!cid) return oauthError('invalid_client', 'client_id is missing.', 401);
    const resource = f.get('resource');
    if (resource !== null && !served(resource)) return oauthError('invalid_target', `This server issues grants for ${g.audience} only.`);
    const type = f.get('grant_type');
    if (type === 'authorization_code') {
      const code = f.get('code') ?? '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return oauthError('invalid_grant', 'The code is not valid.');
      const k = key('code', code);
      const got = await getJson<Code>(k);
      if (!got) return oauthError('invalid_grant', 'The code is not valid, or has expired.');
      const c = got.v;
      // Issued to a client with a key: only that key opens it. Said before the code is used up, so that somebody without the key cannot spoil it either.
      if (c.p === 'key' && !keyed) return oauthError('invalid_client', 'This client proves itself with its key (private_key_jwt).', 401);
      if (c.used !== undefined) {
        // A code used again: whoever has it is not to be trusted with what the first use gave.
        // Where the first use was let in, what it gave is withdrawn through its refresh token's record: while the first request is still being
        // answered there is none yet, and nothing is withdrawn (two sends a few milliseconds apart are one assistant, not a thief). Where the
        // first use was refused, the permission that still waits is ended. (On 25 December 2026 the waiting permission was ended in both cases,
        // and a double send ended the sign-in in 242 of 300 rounds: found by an independent reader.)
        if (c.used) await withdraw(key('family', c.used), null, 'an authorisation code was used twice');
        else if (c.gi) await withdraw(null, c.gi, 'an authorisation code was used again after it was refused');
        return oauthError('invalid_grant', 'This code was already used.');
      }
      // Whatever the answer, the code is used up now: nobody gets a second try at its verifier.
      const fid = random(18);
      const ok = c.e > Date.now() && same(cid, c.c) && same(f.get('redirect_uri') ?? '', c.ru) && (resource === null || resource === c.res || (!!d.agents && c.res === g.audience)) && VERIFIER.test(f.get('code_verifier') ?? '') && same(sha(f.get('code_verifier')!), c.ch);
      if (!(await d.store.swap(k, got.raw, JSON.stringify({ ...c, used: ok ? fid : '' }), CONSENT_SECONDS))) return oauthError('invalid_grant', 'This code was already used.');
      if (!ok) return oauthError('invalid_grant', c.e <= Date.now() ? 'The code has expired.' : 'The code was not issued for this client, return address, resource or code_verifier.');
      const sub = openPersonId(c.s);
      if (sub === null || c.gi === undefined) return oauthError('invalid_grant', 'The code is not valid here.');
      // The permission was made when the customer allowed it (decide). The assistant comes for it here and gets its first token. One that the
      // customer stopped in between, or that ran out, gives nothing.
      let made;
      try { made = await g.mint(c.gi, sub, { actions: c.a, tokenSeconds, resource: onlyFor(resource ?? c.res), first: true }); } catch (e) { d.note(e); return oauthError('server_error', 'This sign-in could not be finished. Start it again.', 500); }
      if (typeof made === 'string') return oauthError('invalid_grant', made === 'grants_off' ? 'This business does not accept grants just now.' : made === 'grant_revoked' ? 'This permission was stopped before the assistant connected.' : made === 'grant_expired' ? 'The code has expired.' : made === 'unavailable' ? 'This sign-in could not be finished just now. Start it again.' : 'The code is not valid here.');
      const secret = random();
      const fam: Family = { g: c.gi, s: c.s, c: c.c, cur: sha(secret), prev: [], sc: c.sc, a: c.a, res: c.res, e: Date.parse(made.expiresAt), st: 'active', ...(c.p === 'key' ? { k: true as const } : {}) };
      // Where it cannot be written, nobody is given anything: the permission is ended again, or it would stand unused for as long as the customer chose.
      let kept = false;
      try { kept = (await d.store.claim(key('family', fid), JSON.stringify(fam), Math.max(60, c.t + 60))) === null; } catch (e) { d.note(e); }
      if (!kept) {
        await d.revoke(c.gi).catch((e: unknown) => d.note(e));
        return oauthError('server_error', 'This sign-in could not be finished just now. Start it again.', 500);
      }
      return tokenAnswer(made, `hwr_${fid}.${secret}`, c.sc, c.a, c.l);
    }
    if (type === 'refresh_token') {
      const t = parseRefresh(f.get('refresh_token') ?? '');
      if (!t) return oauthError('invalid_grant', 'The refresh token is not valid.');
      const k = key('family', t.fid);
      for (let i = 0; i < 5; i += 1) {
        const got = await getJson<Family>(k);
        // A family that was withdrawn (a token of it came twice, or was given back): where the stop of its permission failed then, it is owed
        // still, and is tried again whenever one of its own tokens comes.
        if (got && got.v.st === 'revoked' && (same(sha(t.secret), got.v.cur) || got.v.prev.some((h) => same(h, sha(t.secret))))) await d.revoke(got.v.g).catch((e: unknown) => d.note(e));
        if (!got || got.v.st !== 'active' || got.v.e <= Date.now()) return oauthError('invalid_grant', 'The refresh token is not valid any more.');
        const fam = got.v;
        if (fam.k && !keyed) return oauthError('invalid_client', 'This client proves itself with its key (private_key_jwt).', 401);
        const presented = sha(t.secret);
        if (!same(presented, fam.cur)) {
          // An old refresh token, used again: it was copied, so the whole grant is withdrawn (OAuth 2.1, refresh token rotation).
          if (fam.prev.some((h) => same(h, presented))) { const gone = await withdraw(k, fam.g, 'a refresh token was used twice'); return oauthError('invalid_grant', gone ? 'This refresh token was already used. The grant has been withdrawn.' : 'This refresh token was already used.'); }
          return oauthError('invalid_grant', 'The refresh token is not valid.');
        }
        if (!same(cid, fam.c)) { const gone = await withdraw(k, fam.g, 'a refresh token was used by another client'); return oauthError('invalid_grant', gone ? 'This refresh token is not for this client. The grant has been withdrawn.' : 'This refresh token is not for this client.'); }
        // A permission given for these actions' own address is renewed under the MCP address too: the token is for the same actions either way, and a
        // client that connected before the MCP address had metadata of its own reads that metadata now and names it (it was answered invalid_target,
        // and its customer had to connect again: found on 25 December 2026). Any other resource is refused as before.
        if (resource !== null && resource !== fam.res && !(fam.res === g.audience && (d.agents || resource === mcpResource))) return oauthError('invalid_target', 'The refresh token is for another resource.');
        const asked = f.get('scope');
        const actions = asked ? narrowed(asked, fam) : fam.a;
        if (!actions || !actions.length) return oauthError('invalid_scope', 'A refresh token gives only what the person allowed, never more.');
        const sub = openPersonId(fam.s);
        const minted = sub === null ? 'grant_invalid' : await g.mint(fam.g, sub, { actions, tokenSeconds, resource: onlyFor(resource ?? fam.res) });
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
    if (type === 'client_credentials' && alone) {
      if (!keyed) return oauthError('invalid_client', 'An account of an agent\'s own needs an agent that proves itself with its key (private_key_jwt).', 401);
      const c = await clientOf(cid, addressOf(r));
      if (typeof c === 'string' || !c.host) return oauthError('invalid_client', typeof c === 'string' ? c : 'This assistant is not known here.', 401);
      const got = await alone.token({ id: cid, host: c.host, name: c.name, contact: c.contact ?? null }, { scope: f.get('scope') ?? undefined, terms: f.get('terms_accepted'), resource: onlyFor(resource) });
      // An agent with an account here is known, as one a customer allowed is: strangers cannot use up its place.
      if (got.status === 200) await known(cid);
      return got;
    }
    return oauthError('unsupported_grant_type', alone ? 'Only authorization_code, refresh_token and client_credentials.' : 'Only authorization_code and refresh_token.');
  }

  /* ---------------- an agent's own account (client_credentials) */
  if (o.agentAccounts) {
    if (!d.agents) throw new Error('agentAccounts: an agent proves itself with its key, so give personalAgents too: {}.');
    if (!d.own?.byId) throw new Error('agentAccounts: give createActions grants: { user } (your account by id).');
    for (const h of o.agentAccounts.accept ?? []) if (!d.agents.accepts(h)) throw new Error(`agentAccounts.accept: ${h} is not in personalAgents.accept.`);
    const mine = d.own;
    alone = agentAccounts(o.agentAccounts, { store: d.store, key, grants: g, tokenSeconds, seal: { hide: sealPersonId, open: openPersonId }, userKey: d.userKey, byId: (id) => mine.byId!(id), grantsOf: mine.grantsOf, revoke: d.revoke, signsIn: async (user) => !!(await d.signIns?.()?.api.list(user))?.length, ask: mine.ask, counted: mine.counted,
      named: (scope) => candidates(scope, undefined, true), offered: grantable, browser: BROWSER_SIGN_IN, nameOf: scopeName, scopeOf, error: (code, why, status, headers, more) => (more ? json(status ?? 400, { error: code, error_description: why, ...more }, { ...OPEN, ...headers }) : oauthError(code, why, status, headers)),
      answer: (t, scope, names, limits, more) => tokenAnswer(t, null, scope, names, limits, more), note: d.note });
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
    // A program on the customer's own computer listens on whichever port is free (RFC 8252 7.3), and some register anew every time they sign in,
    // each time with another port (OpenAI's Codex does). The port is therefore left out of what the ID carries: the same program is the same
    // assistant every time, whose permissions the customer's page stops together, and one assistant for the rule that another permission asks the person before
    // it repeats something. Found with Codex itself on 24 December 2026: stopped and allowed again, it had become "another assistant", and the
    // same sentence booked the same bike a second time unasked. No independent reader had tried the real sign-in.
    // One form for every port, also 80 (which reads as none) and none; and one order, since a list in another order is the same list.
    const portless = (v: string): string => { const u = new URL(v); if (u.protocol !== 'http:' || !LOOPBACK_HOST.test(u.hostname)) return v; u.port = ''; return u.href; };
    const client: Registration = { name: nameOf(m.client_name), redirectUris: [...new Set((uris as string[]).map(portless))].sort() };
    const id = registered.idFor(client);
    if (id === null) return oauthError('invalid_client_metadata', 'The name and the return addresses are too long together.');
    // A public client: whatever method it asked for, it is given none, and no secret (RFC 7591 3.2.1 lets the server say what it registered).
    return json(201, { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: [...new Set(uris as string[])], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...(client.name ? { client_name: client.name } : {}) }, OPEN);
  }

  /* ---------------- /revoke (RFC 7009) */
  async function revoke(r: Request): Promise<Response> {
    // Wherever the store fails here, the assistant is told to try again (RFC 7009 2.2.1): its token may still work.
    try {
      const f = await readForm(r);
      if (!f) return oauthError('invalid_request', 'Send application/x-www-form-urlencoded.');
      const t = f.get('token') ?? '';
      const who = await clientAuth(f, r);
      if (who instanceof Response) return who;
      const { cid, keyed } = who;
      const needsKey = () => oauthError('invalid_client', 'This client proves itself with its key (private_key_jwt).', 401);
      const refresh = parseRefresh(t);
      if (refresh) {
        const k = key('family', refresh.fid);
        const got = await getJson<Family>(k);
        if (got?.v.k && !keyed) return needsKey();
        if (got && (same(sha(refresh.secret), got.v.cur) || got.v.prev.some((h) => same(h, sha(refresh.secret)))) && (cid === null || same(cid, got.v.c)) && !(await withdraw(k, got.v.g, 'the client revoked its refresh token'))) return oauthError('temporarily_unavailable', 'It could not be revoked just now. Try again in a moment.', 503);
      } else if (t) {
        const claims = await g.inspect(t);
        if (claims === 'unavailable') return oauthError('temporarily_unavailable', 'Try again in a moment.', 503);
        if (typeof claims !== 'string' && claims.proof === 'key' && !keyed) return needsKey();
        // An agent's own account has nothing but this token, which ends by itself in minutes: giving it back must not close the account, nor begin its limits again.
        if (typeof claims !== 'string' && claims.own) return oauthError('unsupported_token_type', 'A token of an agent\'s own account ends by itself in minutes. The business can close the account.');
        if (typeof claims !== 'string' && claims.iss === g.issuer && (cid === null || (claims.clientId !== null && same(cid, claims.clientId))) && !(await withdraw(null, claims.jti, 'the client revoked its access token'))) return oauthError('temporarily_unavailable', 'It could not be revoked just now. Try again in a moment.', 503);
      }
      // RFC 7009 2.2: the same answer whether or not there was anything to revoke.
      return new Response(null, { status: 200, headers: { 'cache-control': 'no-store', ...OPEN } });
    } catch (e) { d.note(e); return oauthError('temporarily_unavailable', 'It could not be revoked just now. Try again in a moment.', 503); }
  }

  return {
    resourceMetadataUrl: prm.url,
    wellKnownPaths: Object.keys(docs),
    mcpMetadataUrl: mcpPrm.url,
    keyOf,
    sealPerson: sealPersonId,
    agentAccounts: alone,
    mcpNeedsGrant: o.mcpNeedsGrant ?? true,
    async handle(r, tail) {
      const path = noEndSlash(new URL(r.url).pathname);
      const doc = docs[path];
      if (doc !== undefined) {
        if (r.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'mcp-protocol-version' } });
        if (r.method !== 'GET') return json(405, { error: 'invalid_request' }, { allow: 'GET', ...OPEN });
        return new Response(doc(), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff', ...OPEN } });
      }
      if (tail === null || !tail.startsWith('oauth/')) return null;
      const what = tail.slice(6);
      try {
        if (what === 'sign-in' && typeof o.signIn === 'string' && !o.signIn.includes('{return}')) return r.method === 'GET' ? await signInFirst(r) : problemPage('Use GET.', 405);
        if (what === 'permissions' && d.own) return r.method === 'GET' || r.method === 'POST' ? await permissions(r) : problemPage('Use GET.', 405);
        if (what === 'authorize') return r.method === 'GET' ? await authorize(r) : r.method === 'POST' ? await decide(r) : problemPage('Use GET.', 405);
        if (what === 'token' || what === 'register' || what === 'revoke') {
          if (r.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
          if (r.method !== 'POST') return json(405, { error: 'invalid_request', error_description: 'Use POST.' }, { allow: 'POST', ...OPEN });
          return what === 'token' ? await token(r) : what === 'register' ? await register(r) : await revoke(r);
        }
      } catch (e) {
        d.note(e);
        if (what === 'permissions') return r.method === 'POST' || new URL(r.url).searchParams.has('stopped') ? notCertain() : permissionsProblem('This page cannot be shown just now', 'Something went wrong here. Nothing was changed.', 500);
        return what === 'authorize' ? problemPage('Something went wrong here.', 500) : oauthError('server_error', 'Something went wrong here.', 500);
      }
      return json(404, { error: 'not_found' }, OPEN);
    },
  };
}
