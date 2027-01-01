/**
 * AI assistants that act for their own user on your website and your actions, as the Personal Agent Protocol 1.0 ("Poppy", personalagentprotocol.org) describes:
 *
 *   actions.http('/api/actions', { authorizationServer: { signIn: '/login?next={return}' }, personalAgents: {} })
 *
 * What it adds to your authorisation server (oauth.ts) is discovery (/.well-known/poppy.json), the proof an assistant sends with every request (the
 * Poppy-Session header, signed with a key its own domain vouches for), and a way for the assistant's browser to be signed in to your website without anybody's
 * password (website.ts). What an assistant may do is not decided here: that is the customer's grant, and the same check as for every other way in.
 *
 * A proven name says which domain an assistant is from, and anybody can have a domain. So it counts as 'verified' in your access rules only when you list it in
 * `trust`; for anybody else it counts for what a customer allowed that very assistant to do, and for nothing more.
 *
 * Status: implemented and locally tested against the published specification. Not offered: conversations, device sign-in, DPoP, Mediated Sign-In, Operations.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { grantToken, type GrantIssuer } from './grants';
import { BROWSER_SIGN_IN, fromHere, readForm, same, unread, type AuthorizationServer } from './oauth';
import { clientKey, ecThumbprint, holds, readSigned, type ClientKey } from './signed';
import type { Store } from './store';
import type { WebsiteRuntime } from './website';
import type { Action } from './index';

export interface PersonalAgentOptions {
  /** Which assistants a customer may connect, by host, such as ['muse.ai']. Default 'any': the customer sees which one it is and decides. */
  accept?: 'any' | string[];
  /** Assistants your own access rules may take as verified without a customer's grant (access: 'verified-agent'), by host. Default: none. */
  trust?: string[];
  /** The page an assistant's browser sees first once it is signed in. Default '/'. */
  home?: string;
  /** How long an assistant's browser stays signed in, in seconds: 60 to 86400, default 3600. Never longer than what the customer allowed. */
  browserSeconds?: number;
  /** Your own sign-in's cookies (path /), removed from an assistant's browser when it is signed in for a customer, so that no earlier sign-in is left in it. */
  loginCookies?: string[];
  /** An https address of your logo, for the assistant to show. */
  logo?: string;
}
/** An assistant that proved itself on this request. */
export interface AgentSession { host: string; clientId: string; /** The conversation it belongs to, and the assistant's own id for its user: neither says who the user is. */ sid: string; sub: string }
export interface PersonalAgents {
  wellKnownPaths: string[];
  /** Answers poppy.json and the browser's sign-in, or null for anything else. */
  handle(r: Request, tail: string | null): Promise<Response | null>;
  /** The proof on a request: null when there is none, a Response when it does not hold. */
  session(r: Request): Promise<AgentSession | null | Response>;
  /** Signs an agent's own browser in, for what a permission covers: the cookies to set. Null when no pages are offered. */
  admit(s: { host: string; session: string; grant: string; person: string; areas: string[]; ends: number }): Promise<Headers | null>;
  /** What an action needs, for a challenge. */
  scopeOf(name: string): string;
}
export interface PersonalAgentDeps {
  store: Store; scope: string; base: string; name: string;
  grants: GrantIssuer<unknown>; as: AuthorizationServer; site: WebsiteRuntime<unknown>;
  actions(): Action[];
  pages(): Array<{ name: string; title: string; description: string; risk: 'read' | 'write' | 'purchase'; pages: readonly string[] }>;
  trust(hosts: string[]): void;
  note(error: unknown): void;
}

const POPPY = '/.well-known/poppy.json';
const BROWSER_SCOPE = 'poppy:browser-sign-in';
const TOKEN = /^[\x21-\x7e]{1,255}$/;
const HOST = /^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?::\d{1,5})?$/;
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const random = (n: number) => randomBytes(n).toString('base64url');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const answer = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...(body === null ? {} : { 'content-type': 'application/json' }), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
/** 400, never 401: OAuth libraries take a 401 as a problem with the token and would throw a good one away (5.3). */
const badSession = (why: string) => answer(400, { error: 'invalid_session', error_description: why });
const bearerOf = (r: Request): string | null => /^Bearer\s+(\S+)\s*$/i.exec(r.headers.get('authorization') ?? '')?.[1] ?? null;

/** The website these actions belong to: the host of grants.audience, which is where poppy.json is served and pages are opened. */
export function siteOf(audience: string): string { return new URL(audience).origin; }

export function personalAgents(o: PersonalAgentOptions, d: PersonalAgentDeps): PersonalAgents {
  for (const h of [...(Array.isArray(o.accept) ? o.accept : []), ...(o.trust ?? [])]) if (typeof h !== 'string' || !HOST.test(h)) throw new Error(`personalAgents: "${String(h)}" is not a host name, such as muse.ai.`);
  if (o.accept !== undefined && o.accept !== 'any' && !Array.isArray(o.accept)) throw new Error("personalAgents.accept is 'any' or a list of host names.");
  const seconds = o.browserSeconds ?? 3600;
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86_400) throw new Error('personalAgents.browserSeconds is a whole number from 60 to 86400.');
  const home = o.home ?? '/';
  if (!/^\/(?![/\\])[^\s\\]*$/.test(home)) throw new Error("personalAgents.home is a page of your own website, such as '/account'.");
  for (const c of o.loginCookies ?? []) if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,200}$/.test(c)) throw new Error(`personalAgents.loginCookies: "${String(c)}" is not a cookie's name.`);
  if (o.logo !== undefined && !/^https:\/\//.test(o.logo)) throw new Error('personalAgents.logo is an https address.');
  d.trust(o.trust ?? []);
  const site = siteOf(d.grants.audience);
  const issuer = d.grants.issuer!;
  const hasPages = d.pages().length > 0;
  const joinPath = `${d.base}/browser-session`;
  const joinCookie = d.site.secure ? '__Host-poppy_join' : 'poppy_join';

  /* ---------------- discovery */
  function document(): string {
    const scopes: Record<string, string> = {}, hints: Record<string, { changes: string; personal_data: boolean }> = {};
    const list = d.actions();
    // An action without a title of its own has its description for one: said once. A title may end as a sentence does.
    const said = (title: string, description: string): string => (description.startsWith(title) ? description : `${title.replace(/\.+$/, '')}. ${description}`);
    const add = (scope: string, description: string, risk: 'read' | 'write' | 'purchase', personal: boolean) => { scopes[scope] = description; hints[scope] = { changes: risk === 'read' ? 'none' : 'irreversible', personal_data: personal }; };
    for (const [scope, risk, words] of [['actions:read', 'read', 'Everything that only looks'], ['actions:write', 'write', 'Everything that changes something'], ['actions:buy', 'purchase', 'Everything that costs money, within limits you set']] as const) {
      const of = list.filter((a) => a.risk === risk);
      if (of.length) add(scope, `${words}: ${of.map((a) => a.title).join(', ')}`.slice(0, 1000), risk, of.some((a) => a.access !== 'public'));
    }
    for (const a of list) add(`action:${a.name}`, said(a.title, a.description), a.risk, a.access !== 'public');
    for (const p of d.pages()) if (p.name === BROWSER_SIGN_IN) add(BROWSER_SCOPE, 'Use the website signed in, only for the other access you approve', 'read', true); else add(`web:${p.name}`, `On the website: ${said(p.title, p.description)}`, p.risk, true);
    const apis = [
      ...(list.some((a) => a.offer.rest) ? [{ type: 'openapi', url: `${site}${d.base}/openapi.json`, description: `What ${d.name} lets an assistant do` }] : []),
      ...(list.some((a) => a.offer.mcp) ? [{ type: 'mcp', url: `${site}${d.base}/mcp`, description: `The same, as MCP tools of ${d.name}` }] : []),
    ];
    return JSON.stringify({
      protocol_version: '1.0', organization: { name: d.name, domain: new URL(site).host, ...(o.logo ? { logo_uri: o.logo } : {}) },
      auth: { issuer, scopes, scope_hints: hints }, web: hasPages ? { browser_session_endpoint: `${site}${joinPath}` } : {}, ...(apis.length ? { apis } : {}),
    });
  }

  /* ---------------- the proof on a request (5.2, 5.3) */
  const delegations = new Map<string, { until: number; iss: string; exp: number; key: ClientKey; print: string; host: string }>();
  /** Requests seen in the last two minutes: a copied one is refused here. In this process only; anything that changes something is also carried out once by its request id. */
  const seen = new Map<string, number>();
  async function delegated(token: string, iss: string, r: Request): Promise<{ key: ClientKey; print: string; host: string; exp: number } | string> {
    const id = sha(token), now = Date.now();
    const have = delegations.get(id);
    if (have && have.until > now) return have.iss === iss ? have : 'The delegation is from another assistant.';
    const t = readSigned(token, 4096);
    const c = t?.claims;
    if (!t || !c || t.header.typ !== 'poppy-delegation+jwt') return 'poppy_dlg is not a delegation.';
    if (c.iss !== iss) return 'The delegation is from another assistant.';
    if (typeof c.iat !== 'number' || typeof c.exp !== 'number' || c.exp * 1000 <= now || c.exp - c.iat > 86_400 || c.exp <= c.iat || c.iat * 1000 > now + 60_000) return 'The delegation has expired, or lasts longer than 24 hours.';
    if (typeof t.header.kid !== 'string') return 'The delegation does not say which key signed it.';
    const cnf = isObj(c.cnf) && isObj(c.cnf.jwk) ? c.cnf.jwk : null;
    const key = clientKey(cnf);
    if (!cnf || !key || key.alg !== 'ES256') return 'The delegation names no P-256 key.';
    const k = await d.as.keyOf(iss, t.header.kid, t.header.alg, r);
    if (typeof k === 'string') return k;
    if (!holds(t, k.key)) return 'The delegation is not signed by this assistant.';
    const out = { until: Math.min(c.exp * 1000, now + 300_000), iss, exp: c.exp, key, print: ecThumbprint(cnf), host: k.host };
    if (delegations.size > 5000) delegations.clear();
    delegations.set(id, out);
    return out;
  }
  async function session(r: Request): Promise<AgentSession | null | Response> {
    const header = r.headers.get('poppy-session');
    if (header === null) return null;
    if (!/^1\.\d{1,4}$/.test(r.headers.get('poppy-version')?.trim() ?? '')) return answer(400, { error: 'version_unsupported', error_description: 'Send Poppy-Version: 1.0.' });
    const t = readSigned(header.trim());
    const c = t?.claims;
    if (!t || !c || t.header.typ !== 'poppy-session+jwt' || t.header.alg !== 'ES256') return badSession('Poppy-Session is not a Session JWT signed with ES256.');
    if (typeof c.iss !== 'string' || c.iss.length > 100) return badSession('iss is the address of the assistant\'s client document.');
    if (typeof c.aud !== 'string' || c.aud !== issuer) return badSession(`aud is ${issuer}, as one text.`);
    if (typeof c.sid !== 'string' || !TOKEN.test(c.sid) || typeof c.sub !== 'string' || !TOKEN.test(c.sub) || typeof c.jti !== 'string' || !TOKEN.test(c.jti) || (c.agent_id !== undefined && typeof c.agent_id !== 'string')) return badSession('sid, sub and jti are needed.');
    const now = Date.now() / 1000;
    if (typeof c.iat !== 'number' || Math.abs(now - c.iat) > 60) return badSession('iat is more than a minute away from the time here. Sign a new one for each request.');
    // The address people use, from your own configuration: what a proxy or a Host header says does not count.
    const here = `${site}${new URL(r.url).pathname}`;
    const there = typeof c.htu === 'string' && URL.canParse(c.htu) ? new URL(c.htu) : null;
    if (c.htm !== r.method || !there || `${there.origin}${there.pathname}` !== here) return badSession(`htm and htu are for another request than ${r.method} ${here}.`);
    if (typeof t.header.poppy_dlg !== 'string' || typeof t.header.kid !== 'string') return badSession('A delegation (poppy_dlg) and kid are needed.');
    const k = await delegated(t.header.poppy_dlg, c.iss, r);
    if (typeof k === 'string') return unread(k) ? answer(503, { error: 'temporarily_unavailable', error_description: k }, { 'retry-after': '15' }) : badSession(k);
    if (t.header.kid !== k.print || !holds(t, k.key)) return badSession('It is not signed with the delegated key.');
    const bearer = bearerOf(r);
    if (bearer === null ? c.ath !== undefined || r.headers.has('authorization') : typeof c.ath !== 'string' || !same(c.ath, sha(bearer))) return badSession(bearer === null ? 'ath belongs to a request with a bearer token.' : 'ath is not the hash of this access token.');
    const copy = sha(`${c.iss}|${c.jti}`);
    if ((seen.get(copy) ?? 0) > Date.now()) return badSession('This Session JWT was already used.');
    if (seen.size >= 20_000) { const at = Date.now(); for (const [x, until] of seen) if (until <= at || seen.size >= 20_000) seen.delete(x); else break; }
    seen.set(copy, Date.now() + 125_000);
    if (bearer !== null) {
      const g = grantToken(r) === null ? 'grant_invalid' : await d.grants.inspect(bearer);
      if (g === 'unavailable') return answer(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' });
      if (typeof g === 'string') return invalidToken(r);
      if (g.clientId !== c.iss) return badSession('The access token was given to another assistant.');
    }
    return { host: k.host, clientId: c.iss, sid: c.sid, sub: c.sub };
  }
  const mcpAddress = `${d.base}/mcp`;
  const invalidToken = (r: Request) => answer(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer error="invalid_token", resource_metadata="${new URL(r.url).pathname === mcpAddress ? d.as.mcpMetadataUrl : d.as.resourceMetadataUrl}"` });

  /* ---------------- the browser's sign-in (6) */
  // The code says for itself what it is, so that loading the page keeps nothing here: anybody can load it. It is remembered once an assistant has authorised it.
  const mac = (s: string) => createHmac('sha256', d.grants.sealKey!).update(`join|${d.scope}|${s}`).digest('base64url');
  const newCode = (cookie: string) => { const s = `${(Math.floor(Date.now() / 1000) + 60).toString(36)}.${random(18)}.${sha(cookie)}`; return `bc_${s}.${mac(s)}`; };
  const readCode = (v: unknown): { bind: string } | null => {
    const m = typeof v === 'string' ? /^bc_(([a-z0-9]{6,8})\.[A-Za-z0-9_-]{24}\.([A-Za-z0-9_-]{43}))\.([A-Za-z0-9_-]{43})$/.exec(v) : null;
    return m && timingSafeEqual(Buffer.from(mac(m[1]!)), Buffer.from(m[4]!)) && parseInt(m[2]!, 36) * 1000 > Date.now() ? { bind: m[3]! } : null;
  };
  const joinKey = (code: string) => `web-join|${sha(`${d.scope}|${code}`)}`;
  interface Joined { h: string; s: string; g?: string; u?: string; a: string[]; e: number }
  const tries = { at: 0, n: 0 };
  function screen(status: number, title: string, body: string, cookies: string[] = [], more: Record<string, string> = {}): Response {
    const h = new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'cross-origin-opener-policy': 'same-origin', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', ...more });
    for (const c of cookies) h.append('set-cookie', c);
    return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="same-origin"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`, { status, headers: h });
  }
  const setCookie = (name: string, value: string, age: number, site_ = 'Strict') => `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=${site_}${d.site.secure ? '; Secure' : ''}`;
  function openPage(): Response {
    const cookie = random(32);
    return screen(200, 'Connecting', `<form method="post" action="${joinPath}"><input type="hidden" name="code" value="${newCode(cookie)}"><p>This page is for an AI assistant's own browser.</p><button>Continue</button></form>`, [setCookie(joinCookie, cookie, 60)]);
  }
  async function authorise(r: Request): Promise<Response> {
    const s = await session(r);
    if (s === null) return badSession('This needs the Poppy-Session header.');
    if (s instanceof Response) return s;
    let code: unknown = null;
    try { const text = await r.text(); if (text.length <= 2048) code = (JSON.parse(text) as { code?: unknown }).code; } catch { /* not a code */ }
    const no = () => answer(400, { error: 'invalid_request', error_description: 'This code is not one of ours, has expired or was already authorised. Load the page again.' });
    if (!readCode(code)) return no();
    const now = Math.floor(Date.now() / 1000);
    const joined: Joined = { h: s.host, s: sha(`${s.clientId}|${s.sid}`), a: [], e: now + seconds };
    const bearer = bearerOf(r);
    if (bearer !== null) {
      const g = await d.grants.inspect(bearer);
      if (g === 'unavailable') return answer(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' });
      // A token for the MCP endpoint is good there only.
      if (typeof g === 'string' || g.resource !== null || g.proof !== 'key') return invalidToken(r);
      if (!g.actions.includes(BROWSER_SIGN_IN)) return answer(403, { error: 'insufficient_scope' }, { 'www-authenticate': `Bearer error="insufficient_scope", scope="${BROWSER_SCOPE}", resource_metadata="${d.as.resourceMetadataUrl}"` });
      const areas = new Set(d.pages().filter((p) => p.name !== BROWSER_SIGN_IN).map((p) => p.name));
      Object.assign(joined, { g: g.jti, u: d.as.sealPerson(g.sub), a: g.actions.filter((a) => areas.has(a)), e: Math.min(joined.e, g.grantEnd ?? g.exp) });
    }
    try { if ((await d.store.claim(joinKey(code as string), JSON.stringify(joined), 90)) !== null) return no(); } catch (e) { d.note(e); return answer(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' }); }
    return answer(204, null);
  }
  async function cookies(j: Joined): Promise<Headers> {
    const h = new Headers();
    h.append('set-cookie', await d.site.open({ h: j.h, s: j.s, a: j.a, e: j.e, ...(j.g && j.u ? { g: j.g, u: j.u } : {}) }));
    // Signed in with a permission: a sign-in this browser had before is gone, and does not come back when this one ends.
    if (j.g) for (const c of o.loginCookies ?? []) h.append('set-cookie', `${c}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${d.site.secure ? '; Secure' : ''}`);
    return h;
  }
  async function submit(r: Request): Promise<Response> {
    const bad = (text: string, status = 400) => screen(status, 'Not connected', `<p>${text}</p>`, [], status === 429 ? { 'retry-after': '60' } : {});
    const minute = Math.floor(Date.now() / 60_000);
    if (tries.at !== minute) Object.assign(tries, { at: minute, n: 0 });
    if ((tries.n += 1) > 3000) return bad('Too many requests just now. Try again in a minute.', 429);
    if (!/^application\/x-www-form-urlencoded\b/i.test(r.headers.get('content-type') ?? '')) return bad('This is not the form of this page.');
    const codes = (await readForm(r))?.getAll('code') ?? [];
    const code = codes.length === 1 ? codes[0]! : '';
    const known = readCode(code);
    let cookie: string | null = null;
    for (const p of (r.headers.get('cookie') ?? '').split(';')) { const i = p.indexOf('='); if (i > 0 && p.slice(0, i).trim() === joinCookie) cookie = p.slice(i + 1).trim(); }
    const again = 'This page has expired or was already used. Open it again.';
    if (!known) return bad(again);
    try {
      // Used by the first request that sends it, whatever comes of it: one that fails cannot be tried again with a cookie taken later.
      const was = await d.store.claim(joinKey(code), 'used', 90);
      const mine_ = was !== null && was !== 'used' && await d.store.swap(joinKey(code), was, 'used', 90);
      // "none": an assistant's browser that opens the form itself. Then nothing may say that it came from elsewhere.
      if (!fromHere(r, site) && !(r.headers.get('sec-fetch-site') === 'none' && [null, site].includes(r.headers.get('origin')))) return bad('This form can only be sent from its own page.', 403);
      if (!mine_ || cookie === null || !same(sha(cookie), known.bind)) return bad(again);
      const j = JSON.parse(was) as Joined;
      const h = await cookies(j);
      h.set('location', home); h.set('cache-control', 'no-store'); h.set('referrer-policy', 'no-referrer');
      h.append('set-cookie', setCookie(joinCookie, '', 0));
      return new Response(null, { status: 303, headers: h });
    } catch (e) { d.note(e); return bad('This could not be done just now. Try again in a moment.', 503); }
  }

  return {
    wellKnownPaths: [POPPY],
    scopeOf: (name) => (name === BROWSER_SIGN_IN ? BROWSER_SCOPE : d.pages().some((p) => p.name === name) ? `web:${name}` : `action:${name}`),
    session,
    admit: async (s) => (hasPages ? cookies({ h: s.host, s: sha(s.session), g: s.grant, u: d.as.sealPerson(s.person), a: s.areas, e: Math.min(Math.floor(Date.now() / 1000) + seconds, s.ends) }) : null),
    async handle(r, tail) {
      const path = new URL(r.url).pathname;
      if (path === POPPY && r.method === 'GET') return new Response(document(), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' } });
      if (!hasPages) return null;
      if (tail === 'browser-session') return r.method === 'GET' ? openPage() : r.method === 'POST' ? submit(r) : null;
      if (tail === 'browser-session/authorize' && r.method === 'POST') return authorise(r);
      return null;
    },
  };
}
