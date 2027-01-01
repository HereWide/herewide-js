/**
 * Your customers sign in to your website with an account they have already, such as ChatGPT or Claude, and stay your customers: your accounts, your sessions.
 *
 *   actions.http('/api/actions', { authorizationServer: { … }, signInWith: { providers: [chatgpt({ clientId, clientSecret }), claude({ … })], accounts } })
 *
 * One system for every provider. A provider is a short description (chatgpt, claude, or openIdProvider for any other OpenID Connect one); finding the account,
 * registering, returning, connecting an assistant, security notices and what is recorded are the same for all. It all runs on your own server: nothing is asked
 * of HereWide in a sign-in. A provider without a client ID is off, and nothing else depends on it.
 *
 *   GET  {base}/sign-in                    a page with a button for each provider, and your own sign-in
 *   GET  {base}/sign-in/{id}?return=/path  goes to the provider
 *   GET  {base}/sign-in/{id}/callback      comes back: the address you register with the provider
 *   *    {base}/sign-in/{id}/link          an account that is there already: your customer signs in to it once, then agrees
 *   POST {base}/sign-in/{id}/create        no account yet: your terms and privacy notice first
 *   *    {base}/sign-in/{id}/add           somebody signed in adds a provider to their account
 *   POST {base}/sign-in/{id}/logout        security notices from the provider (OpenID Connect Back-Channel Logout 1.0)
 *
 * Who somebody is comes from issuer, client and `sub`, never from an e-mail address. An address only connects a new sign-in to an account when the provider says it
 * is verified AND you had verified the same address yourself: otherwise anybody could register your customer's address here first, or there.
 *
 * Signing in is never permission: what an assistant may do is still asked on the consent page (oauth.ts).
 *
 * Status: implemented and locally tested with a simulated provider. ChatGPT needs OpenAI's approval of your business, Claude an app in your own Claude Console.
 */
import { constants, createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import type { AgentAccountRuntime } from './agent-accounts';
import type { GrantIssuer, GrantSummary } from './grants';
import { cookieOf, esc, fromHere, nameOf, one, onward, page, readForm, same } from './oauth';
import type { PersonalAgents } from './personal-agents';
import { personSeal, readSigned, type Signed } from './signed';
import type { Store } from './store';
import { quiet } from './quiet';

type Alg = 'RS256' | 'ES256';
/** Headers your session needs on the answer: anything `new Headers()` takes. */
export type AddedHeaders = NonNullable<ConstructorParameters<typeof Headers>[0]>;
export interface SignInProvider {
  /** Short, in addresses: chatgpt, claude. Do not change it once customers use it. */
  id: string;
  /** What your customers call it. */
  name: string;
  /** Its OpenID Connect issuer. Its other addresses are read from there. */
  issuer: string;
  /** Your own client there. Empty: this provider is off, and is not shown. */
  clientId: string;
  clientSecret?: string | undefined;
  /** How your server proves itself at the token endpoint. Default: client_secret_basic with a secret, none without. */
  auth?: 'client_secret_basic' | 'client_secret_post' | 'none';
  /** What its ID tokens may be signed with. Nothing else is accepted, whatever a token says. */
  algorithms: Alg[];
  scopes?: string[];
  /** The parameter its assistant adds when it asks to connect, which says that the person has an account there. */
  hint?: { param: string; value: string };
  /** The parameter that carries the assistant's own `state` on to the provider, when it asks for that. */
  carryState?: string;
  /** The assistants of this provider, by host: when it says that an account is no longer safe, what the customer allowed them here ends too. */
  assistants?: string[];
  button?: { label: string; attributes?: Record<string, string> };
  /**
   * How its ID token says that this is an agent and not a person. An agent never gets a person's session: it gets an account of its own under your rules for
   * agents (authorizationServer.agentAccounts), and your website only for what that account may do. `only`: it vouches for agents and for nobody else.
   */
  agents?: { claim: string; value: string; only?: boolean };
  /** What has to happen before anybody can use it, for whoever installs it. */
  approval?: string;
}
type Own = { clientId: string | null | undefined; clientSecret?: string | null | undefined };

/** "Sign in with ChatGPT" (developers.openai.com/siwc). OpenAI has to approve your business first: until then leave the client ID empty. */
export const chatgpt = (o: Own): SignInProvider => ({
  id: 'chatgpt', name: 'ChatGPT', issuer: 'https://auth.openai.com', clientId: o.clientId?.trim() ?? '', clientSecret: o.clientSecret?.trim() || undefined, algorithms: ['RS256'],
  hint: { param: 'target_flow', value: 'chatgpt_siwc' }, carryState: 'oai_connection_id', assistants: ['chatgpt.com'],
  button: { label: 'Continue with ChatGPT', attributes: { 'data-oai-siwc-button': '' } },
  approval: 'OpenAI approves each business: ask at openai.com/form/sign-in-with-chatgpt-interest, then register an app at platform.openai.com/oauth-apps.',
});
/** "Sign in with Claude" (beta, platform.claude.com). An administrator of your Claude Console registers the app; Anthropic reviews it before everybody can use it. */
export const claude = (o: Own): SignInProvider => ({
  id: 'claude', name: 'Claude', issuer: 'https://identity.anthropic.com/users', clientId: o.clientId?.trim() ?? '', clientSecret: o.clientSecret?.trim() || undefined, algorithms: ['ES256', 'RS256'],
  // It does not take HTTP Basic.
  auth: o.clientSecret?.trim() ? 'client_secret_post' : 'none', hint: { param: 'idp_hint', value: 'claude' }, assistants: ['claude.ai', 'claude.com'],
  button: { label: 'Continue with Claude' },
  approval: 'An administrator of your Claude Console registers an app and adds test users; Anthropic reviews it before everybody can use it.',
});
/** AgentID, by AgentMail (agentid.com): an identity for agents that act for themselves. It gives a client ID in its console; an https address of your own works too. */
export const agentid = (o: { clientId: string | null | undefined }): SignInProvider => ({
  id: 'agentid', name: 'AgentID', issuer: 'https://auth.agentid.com', clientId: o.clientId?.trim() ?? '', algorithms: ['ES256'], scopes: ['openid', 'email', 'profile'],
  agents: { claim: 'actor_type', value: 'agent', only: true }, button: { label: 'For AI agents: continue with AgentID' },
  approval: 'Register your website in AgentID\'s console, and switch on accounts for agents (agentAccounts).',
});
/** Any other OpenID Connect provider with the authorisation code flow and PKCE. */
export const openIdProvider = (p: SignInProvider): SignInProvider => p;

export interface SignInProfile { email: string; name: string | null; provider: string }
/** Your accounts. `start` makes your own session, as your own sign-in does. */
export interface SignInAccounts<U = unknown> {
  /** The customer with this address, or null. Asked with the address as the provider gives it; compare without regard to capitals. */
  byEmail: (email: string) => U | null | Promise<U | null>;
  /** The customer's address with you, and whether you have checked that it is theirs (a link they clicked). Never say true for one they only typed. */
  email: (user: U) => { address: string; verified: boolean } | null | Promise<{ address: string; verified: boolean } | null>;
  /** Makes your own session for this customer in a new session (never the one the visitor had), and keeps `mark` in it. Answer headers to add, if your session needs any. */
  start: (user: U, mark: string, request: Request) => AddedHeaders | void | Promise<AddedHeaders | void>;
  /** The mark in this request's session. */
  mark: (request: Request) => string | null | undefined | Promise<string | null | undefined>;
  /** Ends this request's session, as your own sign-out does. */
  end: (request: Request) => AddedHeaders | void | Promise<AddedHeaders | void>;
  /** Makes a new account. Not given: nobody is registered here, only customers you have can sign in. Throw when it cannot be made. */
  create?: (profile: SignInProfile) => U | Promise<U>;
  /** With create: the pages a new customer is shown before their account is made. */
  terms?: string;
  privacy?: string;
}
export interface SignInEvent { at: string; provider: string; /** What it was: somebody returning, a provider added to an account, a new account, a refusal, or a security notice. */ kind: 'returning' | 'linked' | 'registered' | 'refused' | 'ended'; reason: string | null; /** Whether it began with an assistant asking to connect. */ assistant: boolean }
export interface SignInOptions<U = unknown> {
  providers: SignInProvider[];
  accounts: SignInAccounts<U>;
  /** Told about every sign-in. No address, no name, no id. */
  onSignIn?: (event: SignInEvent) => void;
  /** Tests only: asks the provider with this instead of fetch. */
  unsafeFetch?: typeof fetch;
}
export interface SignInStatus { id: string; name: string; on: boolean; /** To register with the provider, exactly. */ callback: string; /** For its security notices. */ logout: string; note: string | null }
export interface SignIns<U = unknown> {
  providers(): SignInStatus[];
  /** For your own sign-in page: one link for each provider that is on. */
  buttons(returnTo?: string): Array<{ id: string; label: string; href: string; attributes: Record<string, string> }>;
  /** Which providers this customer signs in with, for your account page. */
  list(user: U | string): Promise<Array<{ provider: string; since: string }>>;
  /** Takes a provider off this account (all of them without `provider`), and ends the sessions it began. For your account page, and when an account is closed. */
  remove(user: U | string, provider?: string): Promise<number>;
  /** False when this request's session began with a provider and has been ended since. True for every other session. */
  current(request: Request): Promise<boolean>;
}
export interface SignInDeps {
  store: Store; storeGiven: boolean; scope: string; base: string; business: string;
  grants: GrantIssuer<unknown>;
  /** Your own sign-in page, with where to come back to. */
  ownSignIn(returnTo: string): string;
  user(request: Request): unknown;
  userKey(user: unknown): { id: string; hash: string };
  byId(id: string): unknown;
  allowed(user: string): Promise<GrantSummary[]>;
  revoke(id: string): Promise<boolean>;
  note(error: unknown): void;
  /** One more sign-in: what it was and the provider's id, never who. */
  counted?(kind: 'returning' | 'linked' | 'registered' | 'refused', provider: string): void;
  /** Agents' own accounts (agent-accounts.ts), and the cookies that sign one's browser in. Null when they are off. */
  agents?(): { website: AgentAccountRuntime['website']; owns: AgentAccountRuntime['owns']; admit: PersonalAgents['admit'] } | null;
}
export interface SignInRuntime {
  /** Whether this address signs in agents and nobody else: then an agent's own browser may use it. Never one where a person could be signed in. */
  forAgents(tail: string): boolean;
  api: SignIns;
  handle(request: Request, tail: string | null): Promise<Response | null>;
  /** The provider an assistant's request names, and the way there. The hint is taken out of the way back, so that it counts once. */
  hinted(request: Request): string | null;
  /** The name of the account on the consent page, and the way to another one. */
  whose(request: Request): Promise<string>;
}

type Json = Record<string, unknown>;
interface Identity { sub: string; sid: string | null; email: string | null; verified: boolean; name: string | null; agent: boolean }
/** A journey to the provider and back: once, in one browser. */
interface Trip { p: string; n: string; v: string; ck: string; ret: string; add?: string; /** The address of your terms for agents, sent as accepted. */ t?: string; at: number }
/** What a customer still has to agree to. `who` is sealed: it holds an address. */
interface Pending { p: string; how: 'link' | 'create'; who: string; ck: string; csrf: string; ret: string; at: number }
/** A person at a provider, and whose account that is. `ended`: sessions the provider ended, by a hash of their sid; `all`: every session made up to then (ms). */
interface Link { u: string; h: string; p: string; at: number; ended: string[]; all: number }
interface Used { used: true }

const DAY = 86_400;
/** Renewed by every sign-in. Somebody who was not here for this long is asked to connect again. */
const KEEP_LINK = 800 * DAY;
const TRIP_SECONDS = 900;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?(\/|$)/;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
/** Capitals A to Z only: a wider rule makes two people's addresses one. */
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
/** An address on this website, and nothing a browser could read as another's. */
export const onSite = (v: string | null | undefined): string => (typeof v === 'string' && v.length <= 4000 && /^\/(?![/\\])[\x21-\x7e]*$/.test(v) && !v.includes('\\') ? v : '/');
const text = (v: unknown, most: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= most ? v : null);
/** A provider could not be asked, which may pass. Everything else is a refusal. */
class Unavailable extends Error {}
class Refused extends Error {}

interface Key { alg: Alg; kid: string | null; key: KeyObject }
function providerKey(jwk: unknown): Key | null {
  if (!isObj(jwk) || jwk.d !== undefined || jwk.k !== undefined || (jwk.use !== undefined && jwk.use !== 'sig')) return null;
  const kid = typeof jwk.kid === 'string' ? jwk.kid : null;
  try {
    if (jwk.kty === 'EC' && jwk.crv === 'P-256' && (jwk.alg === undefined || jwk.alg === 'ES256')) return { alg: 'ES256', kid, key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: String(jwk.x), y: String(jwk.y) }, format: 'jwk' }) };
    if (jwk.kty === 'RSA' && (jwk.alg === undefined || jwk.alg === 'RS256')) {
      const key = createPublicKey({ key: { kty: 'RSA', n: String(jwk.n), e: String(jwk.e) }, format: 'jwk' });
      return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 ? { alg: 'RS256', kid, key } : null;
    }
  } catch { /* not a key */ }
  return null;
}
const signedBy = (t: Signed, k: Key): boolean => {
  try {
    return k.alg === 'ES256' ? t.signature.byteLength === 64 && verify('sha256', t.data, { key: k.key, dsaEncoding: 'ieee-p1363' }, t.signature)
      : verify('sha256', t.data, { key: k.key, padding: constants.RSA_PKCS1_PADDING }, t.signature);
  } catch { return false; }
};

/* ------------------------------------------------------------------ one provider: its addresses, its keys, and what its tokens say */

interface Found { authorize: string; token: string; jwks: string; saysIssuer: boolean }
function client(p: SignInProvider, ask: typeof fetch, note: (e: unknown) => void) {
  const local = LOCAL.test(p.issuer);
  const address = (v: unknown): string => { if (typeof v === 'string' && URL.canParse(v) && (v.startsWith('https://') || (local && LOCAL.test(v)))) return v; throw new Error('an address in its description is not https'); };
  const get = async (url: string): Promise<{ body: Json; seconds: number }> => {
    const r = await ask(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (r.status !== 200) throw new Error(`it answered ${r.status}`);
    const body: unknown = JSON.parse((await r.text()).slice(0, 262_144));
    if (!isObj(body)) throw new Error('it did not answer with a description');
    return { body, seconds: Math.min(Math.max(Number(/max-age=(\d{1,9})/.exec(r.headers.get('cache-control') ?? '')?.[1] ?? 3600), 300), DAY) };
  };
  let found: { v: Found; until: number } | null = null, keys: { v: Key[]; until: number; at: number } | null = null;
  let finding: Promise<Found> | null = null;
  const find = async (): Promise<Found> => {
    if (found && found.until > Date.now()) return found.v;
    // Many people at once: one question to the provider.
    finding ??= (async () => {
      try {
        const { body: b, seconds } = await get(`${p.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
        if (b.issuer !== p.issuer) throw new Error('its description is for another issuer');
        found = { v: { authorize: address(b.authorization_endpoint), token: address(b.token_endpoint), jwks: address(b.jwks_uri), saysIssuer: b.authorization_response_iss_parameter_supported === true }, until: Date.now() + seconds * 1000 };
      } catch (e) {
        note(new Error(`${p.id}: its description could not be read: ${(e as Error).message}`));
        // What it said before is still the best there is, for a few minutes at a time.
        if (!found) throw new Unavailable();
        found.until = Date.now() + 300_000;
      }
      return found.v;
    })().finally(() => { finding = null; });
    return finding;
  };
  const keyFor = async (t: Signed): Promise<Key> => {
    const alg = t.header.alg, kid = typeof t.header.kid === 'string' ? t.header.kid : null;
    if (!p.algorithms.includes(alg as Alg)) throw new Refused('its signature is of a kind that is not accepted');
    const pick = () => { const all = (keys?.v ?? []).filter((k) => k.alg === alg); return kid === null ? (all.length === 1 ? all[0] : undefined) : all.find((k) => k.kid === kid); };
    let k = keys && keys.until > Date.now() ? pick() : undefined;
    if (!k && (!keys || keys.until <= Date.now() || keys.at < Date.now() - 30_000)) {
      try {
        const { body, seconds } = await get((await find()).jwks);
        if (!Array.isArray(body.keys)) throw new Error('there are no keys');
        keys = { v: body.keys.slice(0, 50).map(providerKey).filter((x): x is Key => x !== null), until: Date.now() + seconds * 1000, at: Date.now() };
      } catch (e) { if (!(e instanceof Unavailable)) note(new Error(`${p.id}: its keys could not be read: ${(e as Error).message}`)); throw new Unavailable(); }
      k = pick();
    }
    if (!k) throw new Refused('it is signed with a key the provider has not published');
    return k;
  };
  /** What every token of a provider has to hold, whatever it is for. */
  const checked = async (token: string): Promise<Signed> => {
    const t = readSigned(token, 16_384);
    if (!t) throw new Refused('it is not a signed token');
    if (!signedBy(t, await keyFor(t))) throw new Refused('its signature does not hold');
    const c = t.claims, now = Date.now() / 1000;
    if (c.iss !== p.issuer) throw new Refused('it is from another issuer');
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (!aud.includes(p.clientId) || (aud.length > 1 && c.azp !== p.clientId) || (c.azp !== undefined && c.azp !== p.clientId)) throw new Refused('it is for another client');
    if (typeof c.exp !== 'number' || c.exp <= now - 30 || typeof c.iat !== 'number' || c.iat > now + 60 || (typeof c.nbf === 'number' && c.nbf > now + 60)) throw new Refused('it is out of date');
    if (c.sub !== undefined && !(typeof c.sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(c.sub))) throw new Refused('it names nobody');
    if (c.sid !== undefined && !text(c.sid, 500)) throw new Refused('its session is not valid');
    return t;
  };
  return {
    p, find,
    async identity(code: string, verifier: string, nonce: string, redirect: string): Promise<Identity> {
      const { token } = await find();
      const auth = p.auth ?? (p.clientSecret ? 'client_secret_basic' : 'none');
      const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
      const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };
      const formed = (s: string) => new URLSearchParams([['', s]]).toString().slice(1); // RFC 6749 2.3.1: both are form-encoded first
      if (auth === 'client_secret_basic') headers.authorization = `Basic ${Buffer.from(`${formed(p.clientId)}:${formed(p.clientSecret ?? '')}`).toString('base64')}`;
      else { body.set('client_id', p.clientId); if (auth === 'client_secret_post') body.set('client_secret', p.clientSecret ?? ''); }
      let got: unknown;
      try {
        // Once only: a code that was sent twice is a stolen one.
        const r = await ask(token, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (r.status >= 500 || r.status === 429) throw new Error(`it answered ${r.status}`);
        got = JSON.parse((await r.text()).slice(0, 65_536));
        if (r.status !== 200) { note(new Error(`${p.id}: the code was not accepted: ${isObj(got) ? String(got.error).slice(0, 60) : r.status}`)); throw new Refused('the provider did not accept it'); }
      } catch (e) { if (e instanceof Refused) throw e; note(new Error(`${p.id}: its token address could not be used: ${(e as Error).message}`)); throw new Unavailable(); }
      if (!isObj(got) || typeof got.id_token !== 'string') throw new Refused('the provider did not say who it is');
      const t = await checked(got.id_token), c = t.claims;
      if (t.header.typ !== undefined && !/^jwt$/i.test(String(t.header.typ))) throw new Refused('it is a token of another kind');
      if (typeof c.sub !== 'string') throw new Refused('it names nobody');
      if (typeof c.nonce !== 'string' || !same(c.nonce, nonce)) throw new Refused('it was made for another sign-in');
      const email = text(c.email, 254);
      return { sub: c.sub, sid: text(c.sid, 500), email: email && /^[^\s@<>"]+@[^\s@<>"]+$/.test(email) ? email : null, verified: c.email_verified === true, name: nameOf(c.name, p.agents?.only ? 80 : 200), 
        // A token that says so itself is an agent's, also from a provider nobody said that about: never a person by oversight.
        agent: (!!p.agents && c[p.agents.claim] === p.agents.value) || c.actor_type === 'agent' };
    },
    /** A security notice (OpenID Connect Back-Channel Logout 1.0, 2.4 and 2.6). */
    async notice(token: string): Promise<{ sub: string | null; sid: string | null; at: number }> {
      const { header, claims: c } = await checked(token);
      if (!/^(application\/)?logout\+jwt$/i.test(String(header.typ))) throw new Refused('it is not a security notice');
      if (!isObj(c.events) || !isObj(c.events['http://schemas.openid.net/event/backchannel-logout'])) throw new Refused('it is not a security notice');
      if (c.nonce !== undefined) throw new Refused('it carries a nonce');
      if (!text(c.jti, 500)) throw new Refused('it has no id');
      if (c.sub === undefined && c.sid === undefined) throw new Refused('it names nobody');
      return { sub: (c.sub as string | undefined) ?? null, sid: (c.sid as string | undefined) ?? null, at: (c.iat as number) * 1000 };
    },
  };
}

/* ------------------------------------------------------------------ the same for all of them */

/** Throws when something is missing or unsafe, before anybody signs in. */
export function checkSignInWith(o: SignInOptions): void {
  const a = o.accounts;
  if (!a || (['byEmail', 'email', 'start', 'mark', 'end'] as const).some((k) => typeof a[k] !== 'function')) throw new Error('signInWith.accounts needs byEmail, email, start, mark and end.');
  if (a.create && !(a.terms && a.privacy)) throw new Error('signInWith.accounts.create needs terms and privacy: the pages a new customer is shown before their account is made.');
  const ids = new Set<string>();
  for (const p of o.providers) {
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(p.id) || ids.has(p.id)) throw new Error(`signInWith: "${p.id}" is not an id of its own: small letters, digits and -.`);
    if (!p.issuer.startsWith('https://') && !LOCAL.test(p.issuer)) throw new Error(`signInWith: the issuer of ${p.id} has to be https.`);
    if (!p.algorithms.length || p.algorithms.some((x) => x !== 'RS256' && x !== 'ES256')) throw new Error(`signInWith: ${p.id} needs algorithms, RS256 or ES256.`);
    if (p.clientId && p.auth && p.auth !== 'none' && !p.clientSecret) throw new Error(`signInWith: ${p.id} needs its clientSecret.`);
    ids.add(p.id);
  }
}

export function signInRuntime(o: SignInOptions, d: SignInDeps): SignInRuntime {
  if (!d.grants.issuer || !d.grants.sealKey) throw new Error('signInWith needs grants: { audience, signingKey }.');
  checkSignInWith(o);
  const site = new URL(d.grants.audience).origin, secure = site.startsWith('https:'), a = o.accounts;
  const at = (id: string, rest = '') => `${d.base}/sign-in/${id}${rest}`;
  const known = new Map(o.providers.filter((p) => p.clientId).map((p) => [p.id, client(p, o.unsafeFetch ?? fetch, d.note)]));
  const cookieName = secure ? '__Host-herewide-sign-in' : 'herewide-sign-in';
  // Lax: the browser comes back from the provider's website with it. One for all of a browser's sign-ins, so that two tabs do not break each other.
  const browser = (r: Request): { ck: string; set: Record<string, string> } => { const had = cookieOf(r, cookieName); const ck = had && TOKEN.test(had) ? had : random(); return { ck, set: { 'set-cookie': `${cookieName}=${ck}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TRIP_SECONDS * 2}${secure ? '; Secure' : ''}` } }; };
  const mine = (r: Request, hash: string): boolean => { const ck = cookieOf(r, cookieName); return !!ck && same(sha(ck), hash); };
  const seal = personSeal(d.grants.sealKey);

  /* ---------------- what is kept */
  const key = (kind: string, id: string) => `signin-${kind}|${sha(`${d.scope}|${id}`)}`;
  async function read<T>(k: string): Promise<{ raw: string; v: T } | null> {
    const probe = `probe:${random(9)}`;
    const v = await d.store.claim(k, probe, 60);
    if (v === null) { await d.store.swap(k, probe, null, 0).catch((e: unknown) => d.note(e)); return null; }
    return v.startsWith('probe:') ? null : { raw: v, v: JSON.parse(v) as T };
  }
  /** Changes a record whoever else changes it meanwhile. `none`: what to begin with when there is nothing; null leaves it so. */
  async function change<T>(k: string, seconds: number, none: T | null, f: (v: T) => T): Promise<T | null> {
    for (let i = 0; i < 20; i++) {
      const got = await read<T>(k);
      if (!got) { if (none === null) return null; const v = f(none); if ((await d.store.claim(k, JSON.stringify(v), seconds)) === null) return v; } else { const v = f(got.v); if (await d.store.swap(k, got.raw, JSON.stringify(v), seconds)) return v; }
      await new Promise((ok) => setTimeout(ok, 5 + Math.random() * 20));
    }
    throw new Error('sign-in: a record was changed by too many at once.');
  }
  const linkId = (p: SignInProvider, sub: string) => sha(`${d.scope}|${p.issuer}|${p.clientId}|${sub}`);
  const linkKey = (id: string) => `signin-link|${id}`;
  const sessionKey = (p: SignInProvider, sid: string) => key('session', `${p.issuer}|${p.clientId}|${sid}`);
  const sidHash = (sid: string) => sha(`sid|${sid}`).slice(0, 22);
  const ofKey = (hash: string) => key('of', hash);
  const once = async (k: string, raw: string, seconds: number) => d.store.swap(k, raw, JSON.stringify({ used: true } satisfies Used), seconds);

  // Anybody can begin a sign-in, and each one is kept for a quarter of an hour: bounded, so that it never crowds out what your actions keep.
  const begun = { at: 0, n: 0 }, MOST_BEGUN = d.storeGiven ? 6000 : 600;
  const room = (): boolean => { const now = Math.floor(Date.now() / 60_000); if (begun.at !== now) Object.assign(begun, { at: now, n: 0 }); return (begun.n += 1) <= MOST_BEGUN; };

  const tell = (p: SignInProvider, kind: SignInEvent['kind'], reason: string | null, ret: string): void => { if (kind !== 'ended') d.counted?.(kind, p.id); try { quiet(o.onSignIn?.({ at: new Date().toISOString(), provider: p.id, kind, reason, assistant: ret.startsWith(`${d.base}/oauth/authorize`) })); } catch { /* a log that fails changes nothing */ } };

  /* ---------------- pages */
  const go = (to: string, headers: AddedHeaders = {}) => { const h = new Headers(headers); h.set('location', to); h.set('cache-control', 'no-store'); h.set('referrer-policy', 'no-referrer'); return new Response(null, { status: 303, headers: h }); };
  const usual = (ret: string) => d.ownSignIn(ret);
  const link = (href: string, label: string) => `<p><a href="${esc(href)}">${esc(label)}</a></p>`;
  /** Never a dead end: the customer's own sign-in is always there. */
  const stop = (p: SignInProvider, message: string, ret: string, status = 400) => page(`${p.name} sign-in`, `<h1>You are not signed in yet</h1><p class="err">${esc(message)}</p>${link(at(p.id, `?return=${encodeURIComponent(ret)}`), `Try ${p.name} again`)}${link(usual(ret), 'Sign in the usual way')}`, status, null);
  const own = (r: Request): boolean => fromHere(r, site);
  const agree = (action: string, fields: Record<string, string>, yes: string, no: string) => `<form method="post" action="${esc(action)}">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}<div class="row"><button class="yes" type="submit" name="decision" value="yes">${esc(yes)}</button><button type="submit" name="decision" value="no">${esc(no)}</button></div></form>`;

  /* ---------------- to the provider */
  async function begin(r: Request, c: ReturnType<typeof client>, ret: string, add?: string, terms?: string): Promise<Response> {
    const { p } = c;
    if (!room()) return stop(p, 'Too many people are signing in just now. Try again in a minute.', ret, 429);
    let f: Found;
    try { f = await c.find(); } catch { return stop(p, `${p.name} could not be reached just now.`, ret, 503); }
    const { ck, set } = browser(r);
    const state = random(), trip: Trip = { p: p.id, n: random(), v: random(), ck: sha(ck), ret, at: Date.now(), ...(add ? { add } : {}), ...(terms ? { t: terms } : {}) };
    if ((await d.store.claim(key('trip', state), JSON.stringify(trip), TRIP_SECONDS)) !== null) return stop(p, 'Try again.', ret, 503);
    const to = new URL(f.authorize);
    for (const [k, v] of Object.entries({ client_id: p.clientId, redirect_uri: `${site}${at(p.id, '/callback')}`, response_type: 'code', scope: (p.scopes ?? ['openid', 'profile', 'email']).join(' '), state, nonce: trip.n, code_challenge: sha(trip.v), code_challenge_method: 'S256' })) to.searchParams.set(k, v);
    // An assistant asked: its own state goes along unchanged, so that the provider knows the two requests are one.
    const outer = p.carryState && ret.startsWith(`${d.base}/oauth/authorize?`) ? new URL(ret, site).searchParams.get('state') : null;
    if (outer) to.searchParams.set(p.carryState!, outer);
    const on = onward(r, to.toString(), `On to ${p.name}`, `You are being taken to ${p.name}.`, 'Go there now');
    return on ? adding(on, set) : go(to.toString(), set);
  }

  /* ---------------- and back */
  async function callback(r: Request, c: ReturnType<typeof client>): Promise<Response> {
    const { p } = c, q = new URL(r.url).searchParams;
    const state = one(q, 'state');
    const k = key('trip', state ?? '');
    const got = state && TOKEN.test(state) ? await read<Trip | Used>(k) : null;
    // Not a journey this browser began: nothing of it is used, and nobody is signed in with it.
    if (!got || 'used' in got.v || got.v.p !== p.id || !mine(r, got.v.ck)) return stop(p, 'This sign-in was not started in this browser, was already used, or took too long.', '/');
    const trip = got.v;
    if (!(await once(k, got.raw, TRIP_SECONDS))) return stop(p, 'This sign-in was already used.', '/');
    const no = (why: string, message: string, status = 400) => { tell(p, 'refused', why, trip.ret); return stop(p, message, trip.ret, status); };
    try {
      const f = await c.find(), iss = one(q, 'iss');
      // Another provider's answer brought to this one (RFC 9207).
      if (iss === null || (iss !== undefined ? iss !== p.issuer : f.saysIssuer)) return no('issuer', `This answer is not from ${p.name}.`);
      if (q.has('error')) return q.get('error') === 'access_denied' ? (tell(p, 'refused', 'denied', trip.ret), go(usual(trip.ret))) : no('provider', `${p.name} did not sign you in.`);
      const code = one(q, 'code');
      if (!code || code.length > 4000) return no('provider', `${p.name} did not sign you in.`);
      const who = await c.identity(code, trip.v, trip.n, `${site}${at(p.id, '/callback')}`);
      if (who.agent) return trip.add === undefined ? await agent(r, p, who, trip) : no('agent', 'An agent has an account of its own here. It cannot be added to a person\'s.', 403);
      if (p.agents?.only) return no('not_an_agent', `${p.name} did not say that this is an agent.`, 403);
      return trip.add !== undefined ? await added(r, p, who, trip) : await settle(r, p, who, trip.ret);
    } catch (e) {
      if (e instanceof Unavailable) return no('unavailable', `${p.name} could not be asked just now. Nothing was changed.`, 503);
      if (e instanceof Refused) { d.note(new Error(`${p.id}: a sign-in was refused: ${e.message}.`)); return no('token', `${p.name}'s answer could not be accepted.`); }
      throw e;
    }
  }

  /** An agent that a provider vouches for: an account of its own, and this website for what that account may do. Never a person's account, whatever address it has. */
  async function agent(r: Request, p: SignInProvider, who: Identity, trip: Trip): Promise<Response> {
    const no = (why: string, message: string, status = 403) => { tell(p, 'refused', why, trip.ret); return stop(p, message, trip.ret, status); };
    const on = d.agents?.() ?? null;
    if (!on) return no('agent', 'This business has no accounts for agents. An assistant is let in by the customer it acts for.');
    // A link elsewhere can begin this sign-in: it must not end a customer's session, nor leave them in an agent's account without knowing.
    if (await whoIsIn(r)) return no('person_signed_in', 'A customer is signed in in this browser. Sign out first: an agent has an account of its own.', 409);
    // The name its permissions go by is one agent's, and says nothing about whose.
    const host = new URL(p.issuer).host, name = `${host}/${createHash('sha256').update(`${p.issuer}|${who.sub}`).digest('hex').slice(0, 12)}`;
    const got = await on.website({ id: `${p.issuer}#${who.sub}`, host, name: who.name, contact: who.verified ? who.email : null, agent: name, many: true }, trip.t ?? null);
    if ('error' in got) return no(got.error, got.why, got.error === 'temporarily_unavailable' ? 503 : 403);
    const set = await on.admit({ host: name, session: random(), grant: got.grant, person: got.account, areas: got.areas, ends: got.ends });
    if (!set) return no('agent', 'This business offers agents nothing on its website itself.');
    // What is left of an earlier sign-in goes: an agent never goes on in somebody's session.
    const out = new Headers((await a.end(r)) ?? {});
    for (const [k, v] of set) if (k === 'set-cookie') out.append(k, v); else out.set(k, v);
    out.append('set-cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`);
    tell(p, got.isNew ? 'registered' : 'returning', null, trip.ret);
    return go(trip.ret, out);
  }

  /** An agent's account is no person's, also where the address the agent gave is this person's: whoever is signed in to it would share it with that agent. */
  const isAgents = async (user: unknown): Promise<boolean> => !!(await d.agents?.()?.owns(user));
  const byAddress = async (address: string): Promise<unknown> => { const u = await a.byEmail(address); return u && !(await isAgents(u)) ? u : null; };
  const NOT_YOURS = 'This is the account of an AI agent. A person cannot sign in to it.';

  /** Whose account is it? */
  async function settle(r: Request, p: SignInProvider, who: Identity, ret: string): Promise<Response> {
    const id = linkId(p, who.sub);
    const have = await read<Link>(linkKey(id));
    if (have) {
      const user = await customer(have.v);
      if (!user) { tell(p, 'refused', 'closed', ret); return stop(p, 'This account is closed or blocked.', ret, 403); }
      if (await isAgents(user)) { tell(p, 'refused', 'agent_account', ret); return stop(p, NOT_YOURS, ret, 403); }
      return enter(r, p, who, id, user, ret, 'returning');
    }
    const theirs = who.email ? await byAddress(who.email) : null;
    const known_ = theirs ? await a.email(theirs) : null;
    const match = !!theirs && !!known_ && !!who.email && lower(known_.address) === lower(who.email);
    if (match && who.verified && known_.verified) return connect(r, p, who, theirs, ret, 'linked');
    // Not verified there: the same is said whether there is an account or not, so that nobody can find out who your customers are.
    if (who.email && (match || !who.verified)) return ask(r, p, 'link', who, ret);
    if (who.email && who.verified && !theirs && a.create) return ask(r, p, 'create', who, ret);
    tell(p, 'refused', 'no_account', ret);
    return stop(p, who.email ? `There is no account here for this ${p.name} account. Sign in or register the usual way first; then you can add ${p.name}.` : `${p.name} gave no e-mail address, so your account could not be found. Sign in the usual way first; then you can add ${p.name}.`, ret, 403);
  }
  const customer = async (l: Link): Promise<unknown> => { const u = seal.open(l.u); return u === null ? null : ((await d.byId(u)) || null); };

  /** Remembers that this person at the provider is this customer. False: somebody else's already. */
  async function remember(p: SignInProvider, who: Identity, user: unknown): Promise<string | null> {
    const id = linkId(p, who.sub), u = d.userKey(user);
    const fresh: Link = { u: seal.hide(u.id), h: u.hash, p: p.id, at: Date.now(), ended: [], all: 0 };
    const had = await d.store.claim(linkKey(id), JSON.stringify(fresh), KEEP_LINK);
    if (had !== null && (had.startsWith('probe:') || (JSON.parse(had) as Link).h !== u.hash)) return null;
    await change<Array<{ i: string; p: string; at: number }>>(ofKey(u.hash), KEEP_LINK, [], (all) => [...all.filter((x) => x.i !== id), { i: id, p: p.id, at: Date.now() }].slice(-20));
    return id;
  }
  async function connect(r: Request, p: SignInProvider, who: Identity, user: unknown, ret: string, kind: 'linked' | 'registered'): Promise<Response> {
    // Asked again by id: a closed account may still be found by its address.
    if (!(await d.byId(d.userKey(user).id))) { tell(p, 'refused', 'closed', ret); return stop(p, 'This account is closed or blocked.', ret, 403); }
    if (await isAgents(user)) { tell(p, 'refused', 'agent_account', ret); return stop(p, NOT_YOURS, ret, 403); }
    const id = await remember(p, who, user);
    if (!id) { tell(p, 'refused', 'taken', ret); return stop(p, `This ${p.name} account belongs to another account here.`, ret, 409); }
    return enter(r, p, who, id, user, ret, kind);
  }
  /** Your own session, with a mark that says which sign-in began it. */
  async function enter(r: Request, p: SignInProvider, who: Identity, id: string, user: unknown, ret: string, kind: 'returning' | 'linked' | 'registered'): Promise<Response> {
    if (who.sid) await change<{ i: string }>(sessionKey(p, who.sid), 90 * DAY, { i: id }, () => ({ i: id }));
    const now = Date.now();
    await change<Link>(linkKey(id), KEEP_LINK, null, (l) => l); // renewed
    const extra = await a.start(user, `v1.${p.id}.${id}.${who.sid ? sidHash(who.sid) : '-'}.${now}`, r);
    tell(p, kind, null, ret);
    const h = new Headers(extra ?? {});
    h.append('set-cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`);
    return go(ret, h);
  }

  /* ---------------- what a customer has to agree to first */
  async function ask(r: Request, p: SignInProvider, how: Pending['how'], who: Identity, ret: string): Promise<Response> {
    const { ck, set } = browser(r);
    const id = random(), csrf = random();
    const v: Pending = { p: p.id, how, who: seal.hide(JSON.stringify(who)), ck: sha(ck), csrf, ret, at: Date.now() };
    if ((await d.store.claim(key('pending', id), JSON.stringify(v), TRIP_SECONDS)) !== null) return stop(p, 'Try again.', ret, 503);
    if (how === 'create') return adding(page(`Your account at ${d.business}`, `<h1>Make an account at ${esc(d.business)}?</h1><div class="who"><p>${who.name ? `<strong>${esc(who.name)}</strong><br>` : ''}${esc(who.email!)}</p><p class="muted">From your ${esc(p.name)} account. ${esc(d.business)} gets your name and e-mail address, and nothing you have said to ${esc(p.name)}.</p></div>
<p>By making an account you accept the <a href="${esc(a.terms!)}">terms</a>. The <a href="${esc(a.privacy!)}">privacy notice</a> says what is done with your details.</p>${agree(at(p.id, '/create'), { pending: id, csrf }, 'Make my account', 'Not now')}${link(usual(ret), 'I have an account already')}`, 200, null), set);
    // Whoever is signed in now may have been signed in by somebody else. So this browser is signed out, and the account's owner signs in again.
    const out = (await a.end(r)) ?? {};
    const to = usual(at(p.id, `/link?pending=${id}`));
    return adding(page(`Add ${p.name}`, `<h1>One more step</h1><p>To protect accounts at ${esc(d.business)}, sign in the usual way once. After that, ${esc(p.name)} signs you in by itself.</p>${link(to, 'Sign in the usual way')}`, 200, null), out, set);
  }
  const adding = (to: Response, ...more: AddedHeaders[]): Response => { for (const m of more) for (const [k, v] of new Headers(m)) if (k === 'set-cookie') to.headers.append(k, v); else to.headers.set(k, v); return to; };
  async function pending(r: Request, p: SignInProvider, how: Pending['how'], id: string | null | undefined): Promise<{ k: string; raw: string; v: Pending; who: Identity } | null> {
    if (!id || !TOKEN.test(id)) return null;
    const k = key('pending', id), got = await read<Pending | Used>(k);
    if (!got || 'used' in got.v || got.v.p !== p.id || got.v.how !== how || !mine(r, got.v.ck)) return null;
    const who = seal.open(got.v.who);
    return who === null ? null : { k, raw: got.raw, v: got.v, who: JSON.parse(who) as Identity };
  }
  const GONE = 'This page has expired or was already answered.';
  async function create(r: Request, p: SignInProvider): Promise<Response> {
    const f = own(r) ? await readForm(r) : null;
    if (!f) return stop(p, 'This form can only be sent from this website.', '/', 403);
    const x = await pending(r, p, 'create', one(f, 'pending'));
    if (!x || !a.create) return stop(p, GONE, '/');
    if (!same(f.get('csrf') ?? '', x.v.csrf)) return stop(p, 'This form was not sent from the page this website showed you.', '/', 403);
    if (!(await once(x.k, x.raw, TRIP_SECONDS))) return stop(p, GONE, '/');
    if (f.get('decision') !== 'yes') return go(usual(x.v.ret));
    // Somebody may have registered this address, or connected this person, while the page was open.
    if ((await read<Link>(linkKey(linkId(p, x.who.sub)))) || (await byAddress(x.who.email!))) return settle(r, p, x.who, x.v.ret);
    let user: unknown;
    try { user = await a.create({ email: x.who.email!, name: x.who.name, provider: p.id }); } catch (e) { d.note(e); user = null; }
    if (!user) { tell(p, 'refused', 'not_created', x.v.ret); return stop(p, 'Your account could not be made just now. Nothing was changed.', x.v.ret, 503); }
    return connect(r, p, x.who, user, x.v.ret, 'registered');
  }
  /** The account's owner has signed in the usual way: is it the account with this address, and do they agree? */
  async function linkPage(r: Request, p: SignInProvider): Promise<Response> {
    const post = r.method === 'POST';
    const f = post ? (own(r) ? await readForm(r) : null) : new URL(r.url).searchParams;
    if (!f) return stop(p, 'This form can only be sent from this website.', '/', 403);
    const id = one(f, 'pending'), x = await pending(r, p, 'link', id);
    if (!x) return stop(p, GONE, '/');
    const user = await whoIsIn(r);
    if (!user) return post ? stop(p, 'You are not signed in.', x.v.ret, 403) : go(usual(at(p.id, `/link?pending=${id!}`)));
    const about = await a.email(user);
    if (!about || lower(about.address) !== lower(x.who.email!)) { tell(p, 'refused', 'other_account', x.v.ret); await once(x.k, x.raw, TRIP_SECONDS); return page(`Add ${p.name}`, `<h1>${esc(p.name)} was not added</h1><p class="err">The e-mail address of this account is not the one of your ${esc(p.name)} account.</p><p>You are signed in here as before.</p>${link(x.v.ret, 'Go on')}`, 409, null); }
    if (!post) return page(`Add ${p.name}`, `<h1>Sign in with ${esc(p.name)} from now on?</h1><div class="who"><p>${esc(p.name)} account: <strong>${esc(x.who.name ?? x.who.email!)}</strong><br>Your account at ${esc(d.business)}: <strong>${esc(about.address)}</strong></p></div><p>Only continue if this ${esc(p.name)} account is yours: whoever has it can sign in here as you.</p>${agree(at(p.id, '/link'), { pending: id!, csrf: x.v.csrf }, `Add ${p.name}`, 'Do not add it')}`, 200, null);
    if (!same(f.get('csrf') ?? '', x.v.csrf)) return stop(p, 'This form was not sent from the page this website showed you.', x.v.ret, 403);
    if (!(await once(x.k, x.raw, TRIP_SECONDS))) return stop(p, GONE, '/');
    if (f.get('decision') !== 'yes') return go(x.v.ret);
    return connect(r, p, x.who, user, x.v.ret, 'linked');
  }
  const whoIsIn = async (r: Request): Promise<unknown> => { try { return (await d.user(r)) || null; } catch { return null; } };

  /** Somebody signed in adds a provider: from a form of this website that names the account, for the account it names. */
  async function add(r: Request, c: ReturnType<typeof client>): Promise<Response> {
    const { p } = c, user = await whoIsIn(r);
    const ret = onSite(new URL(r.url).searchParams.get('return'));
    if (!user) return go(usual(`${at(p.id, '/add')}?return=${encodeURIComponent(ret)}`));
    const u = d.userKey(user), { ck, set } = browser(r);
    const token = sha(`add|${sha(ck)}|${u.hash}|${p.id}|${d.grants.sealKey!.toString('base64url')}`);
    if (r.method === 'GET') {
      const about = await a.email(user);
      return adding(page(`Add ${p.name}`, `<h1>Add ${esc(p.name)} to your account?</h1><p>Your account at ${esc(d.business)}: <strong>${esc(about?.address ?? 'the one you are signed in to')}</strong></p><p class="muted">Only continue if this is your account. Whoever has the ${esc(p.name)} account you choose next can then sign in to it.</p>${agree(`${at(p.id, '/add')}?return=${encodeURIComponent(ret)}`, { csrf: token }, `Continue with ${p.name}`, 'Not now')}`, 200, new URL((await c.find()).authorize).origin), set);
    }
    const f = own(r) ? await readForm(r) : null;
    if (!f || !same(f.get('csrf') ?? '', token)) return stop(p, 'This form was not sent from the page this website showed you.', ret, 403);
    return f.get('decision') === 'yes' ? begin(r, c, ret, u.hash) : go(ret);
  }
  async function added(r: Request, p: SignInProvider, who: Identity, trip: Trip): Promise<Response> {
    const user = await whoIsIn(r);
    const no = (why: string, message: string, status: number) => { tell(p, 'refused', why, trip.ret); return page(`Add ${p.name}`, `<h1>${esc(p.name)} was not added</h1><p class="err">${esc(message)}</p>${link(trip.ret, 'Go back')}`, status, null); };
    if (!user || !same(d.userKey(user).hash, trip.add!)) return no('other_account', 'You are no longer signed in to the account you started from.', 403);
    if (await isAgents(user)) return no('agent_account', NOT_YOURS, 403);
    if (!(await remember(p, who, user))) return no('taken', `This ${p.name} account belongs to another account here.`, 409);
    tell(p, 'linked', null, trip.ret);
    return go(trip.ret);
  }

  /* ---------------- security notices */
  async function logout(r: Request, c: ReturnType<typeof client>): Promise<Response> {
    const answer = (status: number, error?: string) => new Response(error ? JSON.stringify({ error, error_description: 'This notice was not accepted.' }) : null, { status, headers: { 'cache-control': 'no-store', ...(error ? { 'content-type': 'application/json' } : {}) } });
    const f = await readForm(r), token = f ? one(f, 'logout_token') : null;
    if (!token) return answer(400, 'invalid_request');
    const { p } = c;
    let n: Awaited<ReturnType<typeof c.notice>>;
    try { n = await c.notice(token); } catch (e) { if (e instanceof Unavailable) return answer(503, 'temporarily_unavailable'); d.note(new Error(`${p.id}: a security notice was refused: ${(e as Error).message}.`)); return answer(400, 'invalid_request'); }
    // What is recorded comes from the notice alone, so one that arrives twice (its jti is not kept) changes nothing the second time.
    try {
      const named = n.sub !== null ? linkId(p, n.sub) : null;
      if (n.sid !== null) {
        const of = (await read<{ i: string }>(sessionKey(p, n.sid)))?.v.i ?? null;
        // A session nobody here began, or another person's: never taken for all of theirs.
        if (of === null || (named !== null && of !== named)) return answer(200);
        const h = sidHash(n.sid);
        if (await change<Link>(linkKey(of), KEEP_LINK, null, (l) => ({ ...l, ended: [...l.ended.filter((x) => x !== h), h].slice(-200) }))) tell(p, 'ended', 'session', '/');
        return answer(200);
      }
      const l = await change<Link>(linkKey(named!), KEEP_LINK, null, (x) => ({ ...x, all: Math.max(x.all, n.at) }));
      if (l) {
        // The account there may be in somebody else's hands, and so may its assistant: what it was allowed here ends as well. The customer can allow it again.
        // One that registered itself is known by where it returns people to, or, when that is a program on their own computer, by the name it gives itself: ending one too many does no harm.
        const u = seal.open(l.u), hosts = new Set(p.assistants ?? []);
        const theirs = (g: GrantSummary): boolean => hosts.has(g.agent.replace(/^https:\/\//, '').split('/')[0]!) || !!g.registered && (g.registered.returnsTo.some((h) => hosts.has(h)) || (g.registered.name ?? '').toLowerCase().includes(p.name.toLowerCase()));
        // One that cannot be stopped just now does not keep the others from being stopped. The provider then hears that it did not all work, and
        // sends its notice again.
        let failed: unknown = null;
        if (u !== null && hosts.size) for (const g of await d.allowed(u)) if (!g.revoked && theirs(g)) await d.revoke(g.id).catch((e: unknown) => { failed ??= e ?? new Error('A permission could not be stopped.'); });
        if (failed !== null) throw failed;
        tell(p, 'ended', 'account', '/');
      }
      return answer(200);
    } catch (e) { d.note(e); return answer(503, 'temporarily_unavailable'); }
  }

  /* ---------------- */
  const buttons = (ret = '/') => [...known.values()].map(({ p }) => ({ id: p.id, label: p.button?.label ?? `Continue with ${p.name}`, href: at(p.id, `?return=${encodeURIComponent(onSite(ret))}`), attributes: p.button?.attributes ?? {} }));
  const hash = (user: unknown): { hash: string } => d.userKey(user);
  const api: SignIns = {
    providers: () => o.providers.map((p) => ({ id: p.id, name: p.name, on: known.has(p.id), callback: `${site}${at(p.id, '/callback')}`, logout: `${site}${at(p.id, '/logout')}`, note: known.has(p.id) ? null : (p.approval ?? 'It has no client ID yet.') })),
    buttons,
    async list(user) { return ((await read<Array<{ i: string; p: string; at: number }>>(ofKey(hash(user).hash)))?.v ?? []).map((x) => ({ provider: x.p, since: new Date(x.at).toISOString() })); },
    async remove(user, provider) {
      const k = ofKey(hash(user).hash), gone: string[] = [];
      await change<Array<{ i: string; p: string; at: number }>>(k, KEEP_LINK, null, (all) => { gone.length = 0; return all.filter((x) => { const out = provider === undefined || x.p === provider; if (out) gone.push(x.i); return !out; }); });
      // Without its record a session that it began is over (current, below).
      for (const id of gone) for (let i = 0; i < 20; i++) { const got = await read<Link>(linkKey(id)); if (!got || (await d.store.swap(linkKey(id), got.raw, null, 0))) break; }
      return gone.length;
    },
    async current(r) {
      const m = /^v1\.([a-z0-9-]{1,31})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22}|-)\.(\d{1,15})$/.exec((await a.mark(r)) || 'none');
      if (!m) return !(await a.mark(r));
      // One question to your store, for these sessions only. No answer is an error: what cannot be checked is not taken as signed in.
      const l = await read<Link>(linkKey(m[2]!));
      return !!l && l.v.p === m[1] && !(m[3] !== '-' && l.v.ended.includes(m[3]!)) && Math.floor(Number(m[4]) / 1000) * 1000 > l.v.all;
    },
  };
  return {
    api,
    hinted(r) {
      const u = new URL(r.url);
      for (const c of known.values()) {
        const h = c.p.hint;
        if (!h || one(u.searchParams, h.param) !== h.value) continue;
        u.searchParams.delete(h.param);
        return at(c.p.id, `?return=${encodeURIComponent(`${u.pathname}${u.search}`)}`);
      }
      return null;
    },
    async whose(r) {
      const user = await whoIsIn(r), about = user ? await a.email(user) : null;
      return about ? `<p class="muted">You are signed in as ${esc(about.address)}.</p>` : '';
    },
    forAgents: (tail) => known.get(tail.split('/')[1] ?? '')?.p.agents?.only === true,
    async handle(r, tail) {
      if (tail === null || (tail !== 'sign-in' && !tail.startsWith('sign-in/'))) return null;
      const [, id, step, ...more] = tail.split('/'), q = new URL(r.url).searchParams, ret = onSite(q.get('return'));
      const missing = () => new Response(JSON.stringify({ status: 'invalid', message: 'There is nothing at this address.' }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      if (id === undefined) return r.method === 'GET' ? page(`Sign in to ${d.business}`, `<h1>Sign in to ${esc(d.business)}</h1>${buttons(ret).map((b) => `<p><a href="${esc(b.href)}"${Object.entries(b.attributes).map(([k, v]) => ` ${esc(k)}="${esc(v)}"`).join('')}>${esc(b.label)}</a></p>`).join('')}${link(usual(ret), 'Sign in the usual way')}`, 200, null) : missing();
      const c = known.get(id);
      if (!c || more.length) return missing();
      const get = r.method === 'GET', way = `${get ? 'GET' : 'POST'} ${step ?? ''}`;
      try {
        if (way === 'GET ') return await begin(r, c, ret, undefined, c.p.agents && !/^(?:cross|same)-site$/.test(r.headers.get('sec-fetch-site') ?? '') ? text(q.get('terms_accepted'), 500) ?? undefined : undefined); // a link on another website accepts nothing for anybody
        if (way === 'GET callback') return await callback(r, c);
        if (step === 'link') return await linkPage(r, c.p);
        if (way === 'POST create') return await create(r, c.p);
        if (step === 'add') return await add(r, c);
        if (way === 'POST logout') return await logout(r, c);
      } catch (e) { if (!(e instanceof Unavailable)) d.note(e); return stop(c.p, 'This could not be done just now. Nothing was changed.', '/', 503); }
      return missing();
    },
  };
}
