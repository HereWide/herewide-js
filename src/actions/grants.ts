/**
 * Let an AI agent act for a customer, without the customer's session and without replacing your sign-in. A grant is one person's consent for ONE agent to do
 * SPECIFIC actions, within limits, until a time, revocable at once. It is an OAuth 2.0 access token, nothing of HereWide's own:
 *
 *   - a JWT (RFC 7519) in the access-token profile of RFC 9068 (header typ "at+jwt"), signed with EdDSA (Ed25519) or ES256; RS256 is also accepted from an
 *     authorisation server you already run;
 *   - what may be done in `authorization_details` (RFC 9396, Rich Authorization Requests), one element of type "herewide_actions": `actions`, `locations`,
 *     and the type's own `limits` and `agent_proof`;
 *   - who acts in the `act` claim (RFC 8693, token exchange): act.sub is the agent; `sub` is your own user, `aud` this business, `jti` the grant's id.
 *
 *   createActions({ grants: { audience: 'https://cabins.example/api/actions', signingKey: process.env.GRANT_KEY } })     // a tiny issuer of your own
 *   createActions({ grants: { audience: '…', trust: [{ issuer: 'https://login.cabins.example', jwksUri: 'https://login.cabins.example/jwks' }] } })   // yours
 *
 * Checked on every call, on your server: signature, issuer, audience, time, revocation (in your store; when the store cannot answer, nothing is let through),
 * the action, the limits (counted atomically in your store), and that the agent is the one the person chose. Your policy, approvals and limits still apply.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, KeyObject, randomUUID, sign, verify } from 'node:crypto';
import type { webcrypto } from 'node:crypto';
import type { Store } from './store';
import { CLIENT_ID_MOST } from './registrations';

/** A JSON Web Key (RFC 7517). */
export type JsonWebKey = webcrypto.JsonWebKey & { kid?: string };

/** The RFC 9396 authorization_details type of a grant. */
export const GRANT_TYPE = 'herewide_actions';
export type GrantAlgorithm = 'EdDSA' | 'ES256' | 'RS256';

/** What a person allows: all optional, but a grant that can buy needs a currency and an amount. Amounts in pence or cents. */
export interface GrantLimits { currency?: string; /** The most for one call. */ maxAmountMinor?: number; /** The most for all calls together. */ maxTotalMinor?: number; /** How many calls. */ maxCalls?: number }
/** What a run is told about the grant it runs under. The person is context.user. */
export interface GrantContext { id: string; /** The agent the person chose (act.sub). */ agent: string; /** True: the agent has to prove who it is on every call. False: a name it says, weaker. */ verified: boolean; scope: { actions: string[]; limits: GrantLimits }; issuer: string; /** When the grant ends, not the token in hand (an authorisation server refreshes shorter-lived tokens of one grant). */ expiresAt: string }
export interface GrantTrust { /** The `iss` your authorisation server writes. */ issuer: string; /** Where it publishes its public keys (JWKS). https only. */ jwksUri?: string; /** Or the public keys themselves: nothing is fetched. */ keys?: JsonWebKey[] }

export interface GrantOptions<U = unknown> {
  /** This business, as grants name it in `aud`: the address of your actions, such as https://cabins.example/api/actions. A grant for anybody else is refused. */
  audience: string;
  /** Issue grants yourself (actions.grants.issue): your private Ed25519 or P-256 key, PEM or JWK. Keep it with your other secrets. grantKey() makes one. */
  signingKey?: string | KeyObject | JsonWebKey;
  /** The `iss` of the grants you issue. Default: the audience. */
  issuer?: string;
  /** Authorisation servers you already run, whose grants are accepted too. */
  trust?: GrantTrust[];
  /** Your user from a grant's `sub` (the id you issued it for), given to the action as context.user. Null: the person is not known here any more. Default: { id: sub }. */
  user?: (sub: string) => U | null | Promise<U | null>;
  /**
   * UNSAFE, for demonstrations only. True lets a grant to an agent that only SAYS its name (anybody can say any name) buy something. Default false: only a grant
   * to an agent that proves who it is with a signed request can buy. Keeping payment separate does not make it safe: whoever copies the name spends the person's
   * limits. Reported through onError once when it is on.
   */
  unsafeAllowUnverifiedAgentPurchases?: boolean;
  /** The most any grant may allow, whatever it says. lifetimeSeconds: the longest a grant may last (default 30 days, at most 365). */
  most?: GrantLimits & { lifetimeSeconds?: number };
  /** False: no grant is accepted (delegation off). Default true. */
  enabled?: boolean;
  /** Clocks that differ by this much are taken as the same. Default 60, at most 300. */
  clockSkewSeconds?: number;
  fetch?: typeof fetch;
}

export interface IssueRequest<U = unknown> {
  /** The person, signed in by your own authentication, who just agreed on your consent page. */
  user: U | string;
  /** The agent they chose. A name alone means one that proves it with a signed request (verifySignatures); { verified: false } is weaker and cannot buy unless you allow it. */
  agent: string | { name: string; verified: boolean };
  actions: string[];
  limits?: GrantLimits;
  /** Seconds. */
  expiresIn: number;
}
export interface IssuedGrant { token: string; id: string; expiresAt: string }
export interface GrantSummary { id: string; /** A hash of the person's id, never the id. */ user: string; agent: string; verified: boolean; actions: string[]; limits: GrantLimits; issuer: string; expiresAt: string; revoked: boolean; used: { calls: number; amountMinor: number } }
/** What the business can do with grants. */
export interface Grants<U = unknown> {
  /** After your own consent page: a grant for one agent. Throws when it asks for more than you allow. */
  issue(request: IssueRequest<U>): Promise<IssuedGrant>;
  /**
   * Stops a grant from its next call on, on every server that shares your store, also after a restart. Also for grants your own authorisation server issued.
   * With `{ user }` (a customer withdrawing their own grant from your account page): only a grant listed here as that person's is revoked; anybody else's is left
   * as it is and false is answered. Without it (the business): always revoked, also a grant not seen here yet.
   */
  revoke(id: string, by?: { user: U | string }): Promise<boolean>;
  /** Every grant of one person: when they sign out everywhere, or their account is at risk. Answers how many. */
  revokeAll(filter: { user: U | string }): Promise<number>;
  /** The grants this business knows of (issued here, or used here once), newest first. */
  list(filter?: { user?: U | string }): Promise<GrantSummary[]>;
  /** Delegation off for every server that shares your store, at once; enable() turns it back on. */
  disable(): Promise<void>;
  enable(): Promise<void>;
  /** The public keys of grants you issue (a JWKS), for another server of yours that checks them. */
  jwks(): { keys: JsonWebKey[] };
}

/** Refused, in the shape of an Actions outcome. */
export interface GrantRefusal { status: 'refused' | 'unavailable'; reason?: string; message: string }
export interface GrantDeps<U> {
  store: Store;
  scope: string;
  action(name: string): { risk: 'read' | 'write' | 'purchase'; offered: boolean } | undefined;
  /** The person's id as your userId says, and its hash. Throws when it cannot tell. */
  userKey(user: U | string): { id: string; hash: string };
  note(error: unknown, action: string): void;
}

const SAYS: Record<string, string> = {
  grants_off: 'This business does not accept grants just now. Nothing was done.',
  grant_invalid: 'This grant is not valid here. Nothing was done.',
  grant_expired: 'This grant has expired. Ask the person for a new one. Nothing was done.',
  grant_not_yet_valid: 'This grant is not valid yet. Nothing was done.',
  grant_revoked: 'The person has withdrawn this grant. Nothing was done.',
  grant_scope: 'The person has not allowed this assistant to do this. Nothing was done.',
  grant_agent: 'This grant is for another assistant, or this assistant has not proved who it is. Nothing was done.',
  grant_unverified_purchase: 'A grant to an assistant that has not proved who it is cannot buy anything here. Nothing was done.',
  grant_limit: 'That is more than the person allowed this assistant. Nothing was done.',
};
const CLOSED = 'The grant could not be checked just now, so nothing was done. Try again in a moment.';
export const grantRefusal = (reason: string): GrantRefusal => ({ status: 'refused', reason, message: SAYS[reason] ?? SAYS.grant_invalid! });
const unavailable = (): GrantRefusal => ({ status: 'unavailable', message: CLOSED });
/** Reasons that mean "this token is no good" (HTTP 401, invalid_token) rather than "not for this" (403, insufficient_scope). */
export const INVALID_TOKEN = new Set(['grant_invalid', 'grant_expired', 'grant_not_yet_valid', 'grant_revoked', 'grants_off']);

const DAY = 86_400;
const NAME = /^[a-z][a-z0-9_]{0,59}$/;
const ID = /^[\x21-\x7e]{1,200}$/;
const PROVEN = /^[a-z0-9][a-z0-9_.:/-]{0,99}$/;
const SAID = /^[\w.:/ -]{1,100}$/;
const PART = /^[A-Za-z0-9_-]+$/;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const whole = (v: unknown, from: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= from;

/** RFC 7638 thumbprint: the key id of a key you issue with. */
function thumbprintOf(jwk: JsonWebKey): string {
  const members = jwk.kty === 'OKP' ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x } : jwk.kty === 'EC' ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } : { e: jwk.e, kty: jwk.kty, n: jwk.n };
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
}

interface Key { alg: GrantAlgorithm; kid: string | null; key: KeyObject }
/** One public key from a JWK, or null for anything that is not a signing key of an accepted kind. Never a private member, never a key for another algorithm. */
function publicKey(jwk: unknown): Key | null {
  if (!isObj(jwk)) return null;
  if (jwk.use !== undefined && jwk.use !== 'sig') return null;
  if (jwk.key_ops !== undefined && !(Array.isArray(jwk.key_ops) && jwk.key_ops.includes('verify'))) return null;
  const s = (v: unknown) => typeof v === 'string' && PART.test(v);
  let alg: GrantAlgorithm, parts: JsonWebKey;
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519' && s(jwk.x)) { alg = 'EdDSA'; parts = { kty: 'OKP', crv: 'Ed25519', x: jwk.x as string }; }
  else if (jwk.kty === 'EC' && jwk.crv === 'P-256' && s(jwk.x) && s(jwk.y)) { alg = 'ES256'; parts = { kty: 'EC', crv: 'P-256', x: jwk.x as string, y: jwk.y as string }; }
  else if (jwk.kty === 'RSA' && s(jwk.n) && s(jwk.e)) { alg = 'RS256'; parts = { kty: 'RSA', n: jwk.n as string, e: jwk.e as string }; }
  else return null;
  if (jwk.alg !== undefined && jwk.alg !== alg) return null;
  try {
    const key = createPublicKey({ key: parts, format: 'jwk' });
    if (alg === 'RS256' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return null;
    return { alg, kid: typeof jwk.kid === 'string' ? jwk.kid : null, key };
  } catch { return null; }
}

/** A new Ed25519 key for issuing grants: keep privateKey with your secrets (GRANT_KEY), and publish nothing; jwks() gives the public half. */
export function grantKey(): { privateKey: string; publicJwk: JsonWebKey } {
  const { privateKey, publicKey: pub } = generateKeyPairSync('ed25519');
  return { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicJwk: pub.export({ format: 'jwk' }) };
}

/** The grant in a request, if there is one: an OAuth bearer token (RFC 6750) whose authorization_details name this type. Not checked here; anything else is left to your own sign-in. */
export function grantToken(r: Request): string | null {
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+)\s*$/i.exec(r.headers.get('authorization') ?? '');
  if (!m || m[1]!.length > 8192) return null;
  try {
    const p: unknown = JSON.parse(Buffer.from(m[2]!, 'base64url').toString('utf8'));
    return isObj(p) && Array.isArray(p.authorization_details) && p.authorization_details.some((d) => isObj(d) && d.type === GRANT_TYPE) ? m[1]! : null;
  } catch { return null; }
}

class KeysUnavailable extends Error { constructor(m: string) { super(m); this.name = 'KeysUnavailable'; } }

/**
 * How the agent of a grant is known. signature: it proves who it is on every call (HTTP Message Signatures). none: a name it says, which the caller must say
 * too. client: the grant was obtained through the OAuth authorisation code flow by one OAuth client, which holds the token; nothing more is proven about the
 * caller than that it holds it (a bearer token), so for buying it is as weak as a said name.
 */
export type AgentProof = 'signature' | 'none' | 'client';
export interface Claims { iss: string; sub: string; jti: string; exp: number; /** When the grant itself ends (grant_end), for a token shorter-lived than its grant; null when not said. */ grantEnd: number | null; agent: string; verified: boolean; proof: AgentProof; clientId: string | null; actions: string[]; limits: GrantLimits }
/**
 * What is kept per grant in your store: whether it is withdrawn, what it has used, and what it was given when it was issued or first seen here (the bound no
 * later token with the same id can go beyond): a hash of the person (never the id), the agent, whether it proves who it is, the actions, the limits, the expiry.
 */
interface Rec { s: 'active' | 'revoked'; n: number; a: number; u?: string; g?: string; v?: boolean; x?: string[]; l?: GrantLimits; e?: number; /** The proof, when it is the OAuth client's. */ p?: 'client'; /** The OAuth client it was issued to by the authorisation server. */ c?: string }
interface Entry { id: string; user: string; agent: string; verified: boolean; actions: string[]; limits: GrantLimits; iss: string; exp: number; iat: number; revoked: boolean }

export interface GrantRuntime<U> {
  api: Grants<U>;
  /** Everything that can be said before the terms are known: the token, this action, this agent, revocation, the person. */
  admit(token: string, name: string, caller: { via: string; agent: string | null; identity: string; user: unknown }): Promise<{ user: U; grant: GrantContext; hash: string } | GrantRefusal>;
  /** Counts this call against the grant, atomically, or says why not. */
  reserve(grant: GrantContext, risk: string, terms: { amountMinor?: number; currency?: string }): Promise<GrantRefusal | null>;
  /** Gives back what reserve() counted, when nothing was done. */
  release(grant: GrantContext, terms: { amountMinor?: number }): Promise<void>;
  /** For the authorisation server (oauth.ts) only. */
  oauth: GrantIssuer<U>;
}

/** What the authorisation server needs of grants: a grant for an OAuth client, more short-lived tokens of that grant, and whether a token is still good. */
export interface GrantIssuer<U> {
  /** The issuer of your own grants; null when you issue none (no signingKey). */
  issuer: string | null;
  audience: string;
  /** The longest a grant may last here, in seconds. */
  lifetime: number;
  /** The most any grant may allow here (grants.most). */
  cap: GrantLimits;
  unsafeDeclared: boolean;
  /** 32 bytes derived from your signing key (HKDF-SHA-256), for the authorisation server to seal what it keeps about a person; null without a signing key. */
  sealKey: Buffer | null;
  /** A grant after the customer's consent. Its token lasts tokenSeconds at most; the grant itself (record, bound, counts) until expiresIn. */
  create(q: IssueRequest<U> & { proof: 'signature' | 'client'; clientId: string; tokenSeconds: number }): Promise<IssuedGrant & { tokenExpiresAt: number }>;
  /** Another short-lived token of a grant that is still active, for the same person, with the same or fewer actions. A string: why not. */
  mint(id: string, sub: string, o: { actions?: string[]; tokenSeconds: number }): Promise<{ token: string; tokenExpiresAt: number; actions: string[]; limits: GrantLimits } | string>;
  /** The claims of a token that is still good here, or why not ('unavailable' when it cannot be told). Records nothing. */
  inspect(token: string): Promise<Claims | string>;
}

function limitsOf(v: unknown): GrantLimits | null {
  if (v === undefined) return {};
  if (!isObj(v)) return null;
  const out: GrantLimits = {};
  if (v.currency !== undefined) { if (typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) return null; out.currency = v.currency; }
  for (const [wire, k, from] of [['max_amount_minor', 'maxAmountMinor', 0], ['max_total_minor', 'maxTotalMinor', 0], ['max_calls', 'maxCalls', 1]] as const) {
    if (v[wire] === undefined) continue;
    if (!whole(v[wire], from)) return null;
    out[k] = v[wire];
  }
  if ((out.maxAmountMinor !== undefined || out.maxTotalMinor !== undefined) && !out.currency) return null;
  return out;
}
const lower = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

export function grantRuntime<U>(o: GrantOptions<U> | undefined, d: GrantDeps<U>): GrantRuntime<U> {
  const off = (): never => { throw new Error('Delegation is not set up: give createActions grants: { audience, signingKey }.'); };
  if (o && (o as { allowDeclaredPurchases?: unknown }).allowDeclaredPurchases !== undefined) throw new Error('grants.allowDeclaredPurchases is now grants.unsafeAllowUnverifiedAgentPurchases (off by default; for demonstrations only).');
  if (!o) {
    const refuse = async () => grantRefusal('grants_off');
    return { api: { issue: off, revoke: off, revokeAll: off, list: off, disable: off, enable: off, jwks: off }, admit: refuse, reserve: refuse, release: async () => undefined,
      oauth: { issuer: null, audience: '', lifetime: 0, cap: {}, unsafeDeclared: false, sealKey: null, create: off, mint: async () => 'grants_off', inspect: async () => 'grants_off' } };
  }
  if (typeof o.audience !== 'string' || !o.audience || o.audience.length > 500) throw new Error('grants needs audience: the address of your actions, such as https://cabins.example/api/actions.');
  const skew = o.clockSkewSeconds ?? 60;
  if (!(Number.isFinite(skew) && skew >= 0 && skew <= 300)) throw new Error('grants.clockSkewSeconds is between 0 and 300.');
  const most = o.most ?? {};
  const capped = limitsOf({ currency: most.currency, max_amount_minor: most.maxAmountMinor, max_total_minor: most.maxTotalMinor, max_calls: most.maxCalls });
  if (!capped && !(most.currency === undefined && Object.values(most).every((v) => v === undefined))) throw new Error('grants.most: currency is three letters such as GBP; amounts and maxCalls are whole numbers.');
  const cap: GrantLimits = capped ?? {};
  const lifetime = most.lifetimeSeconds ?? 30 * DAY;
  if (!whole(lifetime, 60) || lifetime > 365 * DAY) throw new Error('grants.most.lifetimeSeconds is a whole number from 60 to 365 days.');
  const audience = o.audience;
  const issuer = o.issuer ?? audience;
  const unsafeDeclared = o.unsafeAllowUnverifiedAgentPurchases === true;
  if (unsafeDeclared) d.note(new Error('grants.unsafeAllowUnverifiedAgentPurchases is on: an agent that only says its name can buy with a person\'s grant. For demonstrations only.'), 'grants');
  const get = o.fetch ?? fetch;

  // The issuer of your own.
  let signer: { key: KeyObject; pub: KeyObject; alg: GrantAlgorithm; kid: string; jwk: JsonWebKey } | null = null;
  if (o.signingKey !== undefined) {
    const k = typeof o.signingKey === 'string' ? createPrivateKey(o.signingKey) : o.signingKey instanceof KeyObject ? o.signingKey : createPrivateKey({ key: o.signingKey, format: 'jwk' });
    if (k.type !== 'private') throw new Error('grants.signingKey is your private key: grantKey() makes one.');
    const jwk = createPublicKey(k).export({ format: 'jwk' });
    const own = publicKey(jwk);
    if (!own || own.alg === 'RS256') throw new Error('grants.signingKey is an Ed25519 or P-256 key.');
    const kid = thumbprintOf(jwk);
    signer = { key: k, pub: own.key, alg: own.alg, kid, jwk: { ...jwk, kid, alg: own.alg, use: 'sig' } };
  }
  const trusted = new Map<string, GrantTrust>();
  for (const t of o.trust ?? []) {
    if (typeof t.issuer !== 'string' || !t.issuer || trusted.has(t.issuer) || (signer && t.issuer === issuer)) throw new Error('grants.trust: each issuer once, and not the issuer of your own grants.');
    if (!t.keys && !t.jwksUri) throw new Error(`grants.trust ${t.issuer}: give jwksUri or keys.`);
    if (t.jwksUri) { const u = new URL(t.jwksUri); if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)) throw new Error('grants.trust: jwksUri must be https.'); }
    trusted.set(t.issuer, t);
  }
  if (!signer && trusted.size === 0) throw new Error('grants needs signingKey (to issue grants yourself) or trust (an authorisation server of yours), or both.');

  // Keys of authorisation servers, fetched only from the addresses you gave, kept as long as they say (5 minutes to a day).
  const cache = new Map<string, { at: number; until: number; keys: Key[] }>();
  const asking = new Map<string, Promise<void>>();
  async function load(url: string): Promise<void> {
    const now = Date.now();
    try {
      const r = await get(url, { redirect: 'error', signal: AbortSignal.timeout(3000), headers: { accept: 'application/jwk-set+json, application/json' } });
      const text = await r.text();
      if (r.status !== 200 || text.length > 65_536) throw new Error(`the key set answered ${r.status}`);
      const list: unknown = (JSON.parse(text) as { keys?: unknown }).keys;
      const max = Number(/max-age=(\d{1,9})/.exec(r.headers.get('cache-control') ?? '')?.[1] ?? 600);
      cache.set(url, { at: now, until: now + Math.min(Math.max(max, 300), DAY) * 1000, keys: (Array.isArray(list) ? list.slice(0, 50) : []).map(publicKey).filter((k): k is Key => k !== null) });
    } catch (e) {
      // A key set that is away for a moment does not take away keys already known: a day at most.
      const was = cache.get(url);
      cache.set(url, was && was.at > now - DAY * 1000 ? { ...was, until: now + 60_000 } : { at: 0, until: now + 60_000, keys: [] });
      d.note(new Error(`grants: ${url}: ${(e as Error).message}`), 'grants');
    }
  }
  async function keysOf(iss: string, kid: string | null): Promise<Key[]> {
    if (signer && iss === issuer) return [{ alg: signer.alg, kid: signer.kid, key: signer.pub }];
    const t = trusted.get(iss);
    if (!t) return [];
    if (t.keys) return t.keys.map(publicKey).filter((k): k is Key => k !== null);
    const url = t.jwksUri!;
    const ask = async () => { const p = asking.get(url) ?? load(url).finally(() => asking.delete(url)); asking.set(url, p); await p; };
    const have = cache.get(url);
    // A key not seen before may be a new one: asked for again, at most once a minute.
    if (!have || have.until < Date.now() || (kid !== null && !have.keys.some((k) => k.kid === kid) && have.at > 0 && have.at < Date.now() - 60_000)) await ask();
    const got = cache.get(url);
    if (!got || got.at === 0) throw new KeysUnavailable(`The keys of ${iss} could not be read just now.`);
    return got.keys;
  }

  /** The token as claims, or the reason it is refused. Throws KeysUnavailable when it cannot be told. */
  async function check(token: string): Promise<Claims | string> {
    if (token.length > 8192) return 'grant_invalid';
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((p) => PART.test(p))) return 'grant_invalid';
    let header: unknown, p: unknown;
    try { header = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')); p = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')); } catch { return 'grant_invalid'; }
    if (!isObj(header) || !isObj(p)) return 'grant_invalid';
    const alg = header.alg;
    // RFC 9068: an access token says so, which keeps an ID token or any other JWT of the same server from being taken for one. Nothing critical is understood.
    if ((alg !== 'EdDSA' && alg !== 'ES256' && alg !== 'RS256') || typeof header.typ !== 'string' || !/^(application\/)?at\+jwt$/i.test(header.typ) || header.crit !== undefined) return 'grant_invalid';
    if (typeof p.iss !== 'string' || !((signer && p.iss === issuer) || trusted.has(p.iss))) return 'grant_invalid';
    const kid = typeof header.kid === 'string' ? header.kid : null;
    const candidates = (await keysOf(p.iss, kid)).filter((k) => k.alg === alg && (kid === null || k.kid === null || k.kid === kid)).slice(0, 10);
    const data = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = Buffer.from(parts[2]!, 'base64url');
    const holds = candidates.some((k) => {
      try {
        return alg === 'EdDSA' ? verify(null, data, k.key, signature) : alg === 'ES256' ? verify('sha256', data, { key: k.key, dsaEncoding: 'ieee-p1363' }, signature) : verify('sha256', data, k.key, signature);
      } catch { return false; }
    });
    if (!holds) return 'grant_invalid';
    // From here on the issuer you trust wrote it.
    const now = Date.now() / 1000;
    const aud = typeof p.aud === 'string' ? [p.aud] : Array.isArray(p.aud) ? p.aud : [];
    if (!aud.includes(audience)) return 'grant_invalid';
    if (typeof p.exp !== 'number' || !Number.isFinite(p.exp)) return 'grant_invalid';
    if (now > p.exp + skew) return 'grant_expired';
    if (p.nbf !== undefined && (typeof p.nbf !== 'number' || now + skew < p.nbf)) return typeof p.nbf === 'number' ? 'grant_not_yet_valid' : 'grant_invalid';
    if (p.iat !== undefined && (typeof p.iat !== 'number' || p.iat > now + skew)) return 'grant_invalid';
    if (p.exp - now > lifetime + skew) return 'grant_invalid';
    if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 200) return 'grant_invalid';
    if (typeof p.jti !== 'string' || !ID.test(p.jti)) return 'grant_invalid';
    if (!isObj(p.act) || typeof p.act.sub !== 'string' || !SAID.test(p.act.sub)) return 'grant_invalid';
    const mine = Array.isArray(p.authorization_details) ? p.authorization_details.filter((x) => isObj(x) && x.type === GRANT_TYPE) as Array<Record<string, unknown>> : [];
    if (mine.length !== 1) return 'grant_invalid';
    const g = mine[0]!;
    if (!Array.isArray(g.actions) || g.actions.length === 0 || g.actions.length > 100 || !g.actions.every((x) => typeof x === 'string' && NAME.test(x))) return 'grant_invalid';
    if (g.locations !== undefined && !(Array.isArray(g.locations) && g.locations.includes(audience))) return 'grant_invalid';
    const limits = limitsOf(g.limits);
    if (!limits) return 'grant_invalid';
    if (g.agent_proof !== undefined && g.agent_proof !== 'signature' && g.agent_proof !== 'none' && g.agent_proof !== 'client') return 'grant_invalid';
    const proof = (g.agent_proof as AgentProof | undefined) ?? 'none';
    if (p.client_id !== undefined && (typeof p.client_id !== 'string' || p.client_id.length > 300)) return 'grant_invalid';
    if (p.grant_end !== undefined && !(typeof p.grant_end === 'number' && Number.isSafeInteger(p.grant_end) && p.grant_end >= p.exp)) return 'grant_invalid';
    return { iss: p.iss, sub: p.sub, jti: p.jti, exp: p.exp, grantEnd: typeof p.grant_end === 'number' ? p.grant_end : null, agent: p.act.sub, verified: proof === 'signature', proof, clientId: typeof p.client_id === 'string' ? p.client_id : null, actions: [...new Set(g.actions as string[])], limits };
  }

  /** Limits `l` under `bound`: the lower of each, never more. A currency of the bound that is not l's leaves it nothing to spend. */
  const within = (l: GrantLimits, bound: GrantLimits): GrantLimits => {
    const out: GrantLimits = { ...l };
    for (const k of ['maxAmountMinor', 'maxTotalMinor', 'maxCalls'] as const) { const v = lower(l[k], bound[k]); if (v !== undefined) out[k] = v; }
    if (bound.currency && l.currency && bound.currency !== l.currency) { out.maxAmountMinor = 0; out.maxTotalMinor = 0; }
    out.currency ??= bound.currency;
    return out;
  };
  /** The grant's limits under yours. */
  const effective = (l: GrantLimits): GrantLimits => within(l, cap);

  const recordKey = (id: string) => `grant|${sha(`${d.scope}|${id}`)}`;
  const indexKey = `grants|${sha(d.scope)}`;
  const switchKey = `grants-off|${sha(d.scope)}`;
  const ttlTo = (exp: number) => Math.max(60, Math.ceil(exp - Date.now() / 1000) + skew + 60);
  const fresh: Rec = { s: 'active', n: 0, a: 0 };

  /** Changes one value in the store atomically: read, change, swap only if nobody changed it in between; tried again otherwise. */
  async function update<T>(key: string, seconds: number, initial: T, f: (now: T) => T | string): Promise<T | string> {
    for (let i = 0; i < 400; i += 1) {
      const start = JSON.stringify(initial);
      const was = await d.store.claim(key, start, seconds);
      const cur = was ?? start;
      const next = f(JSON.parse(cur) as T);
      if (typeof next === 'string') return next;
      const text = JSON.stringify(next);
      if (text === cur || (await d.store.swap(key, cur, text, seconds))) return next;
      await sleep(Math.random() * Math.min(2 + i, 20));
    }
    throw new Error('The grant could not be updated: too many at once.');
  }
  const remember = (e: Entry) => update<Entry[]>(indexKey, lifetime + DAY, [], (list) => {
    const now = Date.now() / 1000;
    const kept = list.filter((x) => x.exp + skew > now && x.id !== e.id);
    if (kept.length >= 2000) return 'full';
    return [e, ...kept];
  });
  async function on(): Promise<boolean> {
    if (o!.enabled === false) return false;
    return (await d.store.claim(switchKey, 'on', 60)) !== 'off';
  }

  /** Signs a grant token of your own. */
  const signed = (payload: Record<string, unknown>): string => {
    const input = `${b64(JSON.stringify({ alg: signer!.alg, typ: 'at+jwt', kid: signer!.kid }))}.${b64(JSON.stringify(payload))}`;
    const sig = signer!.alg === 'EdDSA' ? sign(null, Buffer.from(input), signer!.key) : sign('sha256', Buffer.from(input), { key: signer!.key, dsaEncoding: 'ieee-p1363' });
    return `${input}.${b64(sig)}`;
  };
  const wireOf = (l: GrantLimits) => Object.fromEntries(Object.entries({ currency: l.currency, max_amount_minor: l.maxAmountMinor, max_total_minor: l.maxTotalMinor, max_calls: l.maxCalls }).filter(([, v]) => v !== undefined));
  const payloadOf = (o: { sub: string; agent: string; clientId: string; iat: number; exp: number; grantEnd: number; jti: string; actions: string[]; limits: GrantLimits; proof: AgentProof }) => {
    const wire = wireOf(o.limits);
    // grant_end: when the grant ends, which may be long after this token. It also says the grant is kept in your store from its issue on, so a token of it
    // whose record is gone (expired, or a store that lost it) is refused rather than given fresh counts.
    return { iss: issuer, aud: audience, sub: o.sub, client_id: o.clientId, iat: o.iat, nbf: o.iat, exp: o.exp, grant_end: o.grantEnd, jti: o.jti, act: { sub: o.agent },
      authorization_details: [{ type: GRANT_TYPE, locations: [audience], actions: o.actions, ...(Object.keys(wire).length ? { limits: wire } : {}), agent_proof: o.proof }] };
  };

  /** issue(), and the authorisation server's grants: those last longer than their tokens, and are bound to the OAuth client that asked. */
  async function create(q: IssueRequest<U>, oauth?: { proof: 'signature' | 'client'; clientId: string; tokenSeconds: number }): Promise<IssuedGrant & { tokenExpiresAt: number }> {
      if (!signer) throw new Error('To issue grants here, give grants.signingKey. With an authorisation server of yours, it issues them.');
      if (!(await on())) throw new Error('Delegation is off for this business.');
      const who = d.userKey(q.user);
      const agent = oauth ? { name: typeof q.agent === 'string' ? q.agent : q.agent.name, verified: oauth.proof === 'signature' } : typeof q.agent === 'string' ? { name: q.agent, verified: true } : q.agent;
      if (!agent || typeof agent.name !== 'string' || !(agent.verified ? PROVEN : SAID).test(agent.name)) throw new Error('grants.issue: agent is the name of the agent, such as chatgpt.com (small letters, digits and _ . : / -).');
      if (oauth && (typeof oauth.clientId !== 'string' || !oauth.clientId || oauth.clientId.length > CLIENT_ID_MOST || !whole(oauth.tokenSeconds, 60))) throw new Error('grants: an OAuth grant needs its client and a token lifetime of 60 seconds or more.');
      const actions = [...new Set(q.actions)];
      if (!actions.length) throw new Error('grants.issue: name at least one action.');
      let buys = false;
      for (const n of actions) {
        const a = typeof n === 'string' ? d.action(n) : undefined;
        if (!a || !a.offered) throw new Error(`grants.issue: ${String(n)} is not an action that is offered.`);
        if (a.risk === 'purchase') buys = true;
      }
      const l = q.limits ?? {};
      const wire = { currency: l.currency, max_amount_minor: l.maxAmountMinor, max_total_minor: l.maxTotalMinor, max_calls: l.maxCalls };
      const limits = limitsOf(Object.fromEntries(Object.entries(wire).filter(([, v]) => v !== undefined)));
      if (!limits) throw new Error('grants.issue: limits need a currency with any amount; amounts and maxCalls are whole numbers (maxCalls from 1).');
      for (const k of ['maxAmountMinor', 'maxTotalMinor', 'maxCalls'] as const) if (cap[k] !== undefined && (limits[k] === undefined || limits[k]! > cap[k]!)) throw new Error(`grants.issue: ${k} may be at most ${cap[k]} here (grants.most).`);
      if (cap.currency && limits.currency && limits.currency !== cap.currency) throw new Error(`grants.issue: only ${cap.currency} here (grants.most).`);
      if (buys && (!limits.currency || (limits.maxAmountMinor === undefined && limits.maxTotalMinor === undefined))) throw new Error('grants.issue: a grant that can buy needs limits: a currency and maxAmountMinor or maxTotalMinor.');
      if (buys && !agent.verified && !unsafeDeclared) throw new Error('grants.issue: an agent that does not prove who it is cannot be allowed to buy.');
      if (!whole(q.expiresIn, 60) || q.expiresIn > lifetime) throw new Error(`grants.issue: expiresIn is a whole number of seconds from 60 to ${lifetime}.`);
      const iat = Math.floor(Date.now() / 1000), exp = iat + q.expiresIn, jti = randomUUID();
      const proof: AgentProof = oauth ? oauth.proof : agent.verified ? 'signature' : 'none';
      const tokenExp = oauth ? Math.min(exp, iat + oauth.tokenSeconds) : exp;
      const token = signed({ ...payloadOf({ sub: who.id, agent: agent.name, clientId: oauth?.clientId ?? agent.name, iat, exp: tokenExp, grantEnd: exp, jti, actions, limits, proof }) });
      // Not listed, not given: a grant the business cannot see is one it cannot be sure to revoke.
      if ((await remember({ id: jti, user: who.hash, agent: agent.name, verified: agent.verified, actions, limits, iss: issuer, exp, iat, revoked: false })) === 'full') throw new Error('There are 2,000 grants that have not expired: revoke some first.');
      // The grant as given, kept with its counts: no later token with this id can be for anybody else, or allow more.
      const kept: Rec = { ...fresh, u: who.hash, g: agent.name, v: agent.verified, x: actions, l: limits, e: exp, ...(proof === 'client' ? { p: 'client' as const } : {}), ...(oauth ? { c: oauth.clientId } : {}) };
      if ((await d.store.claim(recordKey(jti), JSON.stringify(kept), ttlTo(exp))) !== null) throw new Error('grants.issue: this grant id is taken. Try again.');
      return { token, id: jti, expiresAt: new Date(exp * 1000).toISOString(), tokenExpiresAt: tokenExp };
  }

  /** What the store holds for a grant, without making a record where there is none. Null: none (it ended, or was never here). */
  async function recordOf(id: string): Promise<Rec | null> {
    const probe = JSON.stringify({ ...fresh, probe: randomUUID() });
    const v = await d.store.claim(recordKey(id), probe, 60);
    if (v === null) { await d.store.swap(recordKey(id), probe, null, 0).catch((e: unknown) => d.note(e, 'grants')); return null; }
    return JSON.parse(v) as Rec;
  }

  const oauth: GrantIssuer<U> = {
    issuer: signer ? issuer : null, audience, lifetime, cap, unsafeDeclared,
    // A key of its own for another purpose, never the signing key itself (HKDF, RFC 5869, with its own label).
    sealKey: signer ? Buffer.from(hkdfSync('sha256', signer.key.export({ type: 'pkcs8', format: 'der' }), Buffer.alloc(0), 'herewide actions: oauth records', 32)) : null,
    create: (q) => create(q, { proof: q.proof, clientId: q.clientId, tokenSeconds: q.tokenSeconds }),
    async mint(id, sub, m) {
      if (!signer) return 'grants_off';
      if (!ID.test(id) || !whole(m.tokenSeconds, 60)) return 'grant_invalid';
      if (!(await on())) return 'grants_off';
      const r = await recordOf(id);
      if (!r || r.e === undefined || r.x === undefined || r.g === undefined || r.u === undefined) return 'grant_invalid';
      if (r.s !== 'active') return 'grant_revoked';
      // The person the grant was given by, and nobody else.
      if (d.userKey(sub).hash !== r.u) return 'grant_invalid';
      const now = Math.floor(Date.now() / 1000);
      if (r.e <= now) return 'grant_expired';
      const actions = m.actions ?? r.x;
      if (!actions.length || !actions.every((a) => r.x!.includes(a))) return 'grant_scope';
      const limits = r.l ?? {};
      const tokenExp = Math.min(r.e, now + m.tokenSeconds);
      const proof: AgentProof = r.v ? 'signature' : r.p === 'client' ? 'client' : 'none';
      return { token: signed(payloadOf({ sub, agent: r.g, clientId: r.c ?? r.g, iat: now, exp: tokenExp, grantEnd: r.e, jti: id, actions, limits, proof })), tokenExpiresAt: tokenExp, actions, limits };
    },
    async inspect(token) {
      try {
        if (!(await on())) return 'grants_off';
        const g = await check(token);
        if (typeof g === 'string') return g;
        const r = await recordOf(g.jti);
        if (r && r.s !== 'active') return 'grant_revoked';
        if (!r && signer && g.iss === issuer && g.grantEnd !== null) return 'grant_invalid';
        return g;
      } catch (e) { d.note(e, 'grants'); return 'unavailable'; }
    },
  };

  const api: Grants<U> = {
    issue: (q) => create(q).then(({ token, id, expiresAt }) => ({ token, id, expiresAt })),
    async revoke(id, by) {
      if (typeof id !== 'string' || !ID.test(id)) throw new Error('grants.revoke: the id of a grant.');
      let h: string | null = null;
      if (by !== undefined) {
        // A customer: only a grant this business has listed as theirs, never one of somebody else, and never one it has not seen.
        h = d.userKey(by.user).hash;
        const listed = JSON.parse((await d.store.claim(indexKey, '[]', lifetime + DAY)) ?? '[]') as Entry[];
        if (!listed.some((e) => e.id === id && e.user === h)) return false;
      }
      // Kept for as long as any grant can last, so a grant not yet seen here is refused when it comes.
      const done = await update<Rec>(recordKey(id), lifetime + skew + 60, { s: 'revoked', n: 0, a: 0 }, (r) => (h !== null && r.u !== undefined && r.u !== h ? 'not_theirs' : { ...r, s: 'revoked' }));
      if (done === 'not_theirs') return false;
      await update<Entry[]>(indexKey, lifetime + DAY, [], (list) => list.map((x) => (x.id === id ? { ...x, revoked: true } : x))).catch((e: unknown) => d.note(e, 'grants'));
      return true;
    },
    async revokeAll({ user }) {
      const h = d.userKey(user).hash;
      const mine = (await api.list()).filter((g) => g.user === h && !g.revoked);
      for (const g of mine) await api.revoke(g.id, { user });
      return mine.length;
    },
    async list(filter = {}) {
      const h = filter.user === undefined ? null : d.userKey(filter.user).hash;
      const now = Date.now() / 1000;
      const raw = await d.store.claim(indexKey, '[]', lifetime + DAY);
      const list = (JSON.parse(raw ?? '[]') as Entry[]).filter((e) => e.exp + skew > now && (h === null || e.user === h)).sort((x, y) => y.iat - x.iat);
      const out: GrantSummary[] = [];
      for (const e of list) {
        const v = await d.store.claim(recordKey(e.id), JSON.stringify(fresh), ttlTo(e.exp));
        const r = v ? (JSON.parse(v) as Rec) : fresh;
        out.push({ id: e.id, user: e.user, agent: e.agent, verified: e.verified, actions: e.actions, limits: e.limits, issuer: e.iss, expiresAt: new Date(e.exp * 1000).toISOString(), revoked: r.s === 'revoked' || e.revoked, used: { calls: r.n, amountMinor: r.a } });
      }
      return out;
    },
    async disable() {
      if ((await d.store.claim(switchKey, 'off', 100 * 365 * DAY)) === 'on' && !(await d.store.swap(switchKey, 'on', 'off', 100 * 365 * DAY))) await api.disable();
    },
    async enable() { await d.store.swap(switchKey, 'off', null, 0); },
    jwks: () => ({ keys: signer ? [signer.jwk] : [] }),
  };

  return {
    api,
    oauth,
    async admit(token, name, c) {
      try { if (!(await on())) return grantRefusal('grants_off'); } catch (e) { d.note(e, name); return unavailable(); }
      if (c.user !== null) return { status: 'refused', reason: 'grant_invalid', message: 'Send a grant or a signed-in session, not both. Nothing was done.' };
      if (c.via === 'website') return grantRefusal('grant_invalid');
      let g: Claims | string;
      try { g = await check(token); } catch (e) { d.note(e, name); return unavailable(); }
      if (typeof g === 'string') return grantRefusal(g);
      const a = d.action(name);
      if (!a || !g.actions.includes(name)) return grantRefusal('grant_scope');
      // The agent the person chose, and no other: proven when the grant says so, else at least the same name.
      // A grant to an OAuth client (proof 'client') is held by that client: whatever name the caller gives itself proves nothing more, so none is asked for.
      if ((g.proof !== 'client' && c.agent !== g.agent) || (g.verified && c.identity !== 'verified')) return grantRefusal('grant_agent');
      if (a.risk === 'purchase' && !g.verified && !unsafeDeclared) return grantRefusal('grant_unverified_purchase');
      let created = false;
      let limits = g.limits;
      // When the grant ends: what its record says, else the token's grant_end, else the token's own end. Every write of the record keeps it until then.
      let ends = g.grantEnd ?? g.exp;
      try {
        const subHash = d.userKey(g.sub).hash;
        const seen: Rec = { ...fresh, u: subHash, g: g.agent, v: g.verified, x: g.actions, l: g.limits, e: ends, ...(g.proof === 'client' ? { p: 'client' as const } : {}) };
        const text = JSON.stringify(seen);
        const v = await d.store.claim(recordKey(g.jti), text, ttlTo(ends));
        created = v === null;
        // A grant of your own that says it is kept here, and is not: its counts are gone with it. Never started again from nothing (that would let it spend again).
        if (created && signer && g.iss === issuer && g.grantEnd !== null) {
          await d.store.swap(recordKey(g.jti), text, null, 0).catch((e: unknown) => d.note(e, name));
          return grantRefusal('grant_invalid');
        }
        if (v !== null) {
          const r = JSON.parse(v) as Rec;
          if (r.s !== 'active') return grantRefusal('grant_revoked');
          // A token that reuses the id of a grant already known here is held to that grant: the same person, agent and proof, no other action, no later end,
          // and never more than it allowed. Only an issuer you trust can mint one; this keeps a mistake or a compromise there from widening a grant.
          if (r.u !== undefined && (r.u !== subHash || r.g !== g.agent || r.v !== g.verified || (r.p === 'client') !== (g.proof === 'client') || (r.c !== undefined && g.clientId !== r.c) || !g.actions.every((x) => r.x?.includes(x)) || (r.e !== undefined && g.exp > r.e + skew))) {
            d.note(new Error(`grants: a token reuses the id of grant ${g.jti} for more than it allowed, or for somebody else. Refused.`), name);
            return grantRefusal('grant_invalid');
          }
          if (r.l) limits = within(g.limits, r.l);
          if (r.e !== undefined) ends = r.e;
        }
      } catch (e) { d.note(e, name); return unavailable(); }
      let user: U | null;
      try { user = o!.user ? await o!.user(g.sub) : ({ id: g.sub } as U); } catch (e) { d.note(e, name); return unavailable(); }
      if (user === null || user === undefined) return { status: 'refused', reason: 'grant_invalid', message: 'The person this grant is for is not known here any more. Nothing was done.' };
      let key: { id: string; hash: string };
      try { key = d.userKey(user); } catch (e) { d.note(e, name); return unavailable(); }
      // Your user() must give back the person the grant names: never somebody else.
      if (key.id !== g.sub) { d.note(new Error('grants.user gave back a user whose id is not the grant\'s sub.'), name); return grantRefusal('grant_invalid'); }
      // A grant of your authorisation server, seen here for the first time: listed, so that it can be seen and revoked.
      if (created && !(signer && g.iss === issuer)) {
        const r = await remember({ id: g.jti, user: key.hash, agent: g.agent, verified: g.verified, actions: g.actions, limits: g.limits, iss: g.iss, exp: g.exp, iat: Math.floor(Date.now() / 1000), revoked: false }).catch((e: unknown) => { d.note(e, name); return 'full'; });
        if (r === 'full') d.note(new Error('grants: the list of grants is full, so this one is not listed. It can still be revoked by its id.'), name);
      }
      return { user, hash: key.hash, grant: { id: g.jti, agent: g.agent, verified: g.verified, scope: { actions: g.actions, limits: effective(limits) }, issuer: g.iss, expiresAt: new Date(ends * 1000).toISOString() } };
    },
    async reserve(grant, risk, terms) {
      const l = grant.scope.limits;
      const amount = terms.amountMinor ?? 0;
      if (risk === 'purchase' && (!l.currency || (l.maxAmountMinor === undefined && l.maxTotalMinor === undefined))) return grantRefusal('grant_limit');
      if (terms.amountMinor !== undefined && l.currency !== undefined && terms.currency !== l.currency) return grantRefusal('grant_limit');
      if (l.maxAmountMinor !== undefined && amount > l.maxAmountMinor) return grantRefusal('grant_limit');
      try {
        const r = await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), fresh, (now) => {
          if (now.s !== 'active') return 'grant_revoked';
          if (l.maxCalls !== undefined && now.n + 1 > l.maxCalls) return 'grant_limit';
          if (l.maxTotalMinor !== undefined && now.a + amount > l.maxTotalMinor) return 'grant_limit';
          return { ...now, n: now.n + 1, a: now.a + amount };
        });
        return typeof r === 'string' ? grantRefusal(r) : null;
      } catch (e) { d.note(e, 'grants'); return unavailable(); }
    },
    async release(grant, terms) {
      const amount = terms.amountMinor ?? 0;
      try { await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), fresh, (now) => ({ ...now, n: Math.max(0, now.n - 1), a: Math.max(0, now.a - amount) })); }
      catch (e) { d.note(e, 'grants'); } // counted as used: never more than the person allowed
    },
  };
}

/** What a client needs to find out how to get a grant for your actions (RFC 9728, OAuth 2.0 Protected Resource Metadata). */
export interface ResourceMetadataOptions {
  /** Your actions, exactly as grants name them in `aud`: grants.audience, such as https://cabins.example/api/actions. */
  resource: string;
  /** The issuer address of each authorisation server that issues grants for them (RFC 8414). Its own metadata says where a client signs the person in. */
  authorizationServers: string[];
  /** Shown to the person, such as "Loch Cabins". */
  resourceName?: string;
  /** A page for developers about your actions. */
  documentation?: string;
  /** OAuth scopes your authorisation server uses for them, if any. Grants themselves are authorization_details of type herewide_actions. */
  scopes?: string[];
}

/**
 * The protected resource metadata of your actions (RFC 9728), where an MCP client or any OAuth client looks first: it names your authorisation servers and says
 * that grants are bearer tokens in the Authorization header with authorization_details of type herewide_actions (RFC 9396). Serve `GET` at `path`, on the same
 * host, outside your actions route, and give that address to actions.http as `resourceMetadata`:
 *
 *   const meta = protectedResourceMetadata({ resource: 'https://cabins.example/api/actions', authorizationServers: ['https://login.cabins.example'] });
 *   // app/.well-known/oauth-protected-resource/api/actions/route.ts:  export const GET = meta.GET;     (meta.path is that address)
 *   actions.http('/api/actions', { resourceMetadata: meta.url });
 *
 * Public by design: nothing in it is secret.
 */
export function protectedResourceMetadata(o: ResourceMetadataOptions): { path: string; url: string; metadata: Record<string, unknown>; GET: (request?: Request) => Response } {
  const web = (v: unknown, what: string): URL => {
    if (typeof v !== 'string' || !URL.canParse(v)) throw new Error(`protectedResourceMetadata: ${what} is an address, such as https://cabins.example/api/actions.`);
    const u = new URL(v);
    if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(u.hostname))) || u.hash || u.username || u.password) throw new Error(`protectedResourceMetadata: ${what} must be https, without a fragment or a password.`);
    return u;
  };
  const r = web(o.resource, 'resource');
  if (r.search) throw new Error('protectedResourceMetadata: resource has no query (RFC 9728).');
  if (!Array.isArray(o.authorizationServers) || o.authorizationServers.length === 0) throw new Error('protectedResourceMetadata: authorizationServers names at least one authorisation server.');
  for (const a of o.authorizationServers) { const u = web(a, 'each authorisation server'); if (u.search) throw new Error('protectedResourceMetadata: an issuer has no query (RFC 8414).'); }
  if (o.documentation !== undefined) web(o.documentation, 'documentation');
  if (o.scopes !== undefined && !(Array.isArray(o.scopes) && o.scopes.every((s) => typeof s === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/.test(s)))) throw new Error('protectedResourceMetadata: scopes are OAuth scope names.');
  if (o.resourceName !== undefined && (typeof o.resourceName !== 'string' || !o.resourceName.trim() || o.resourceName.length > 200)) throw new Error('protectedResourceMetadata: resourceName is a short name.');
  // RFC 9728 section 3.1: the well-known part goes between the host and the path of the resource.
  const path = `/.well-known/oauth-protected-resource${r.pathname === '/' ? '' : r.pathname.replace(/\/+$/, '')}`;
  const metadata: Record<string, unknown> = {
    resource: o.resource,
    authorization_servers: [...o.authorizationServers],
    bearer_methods_supported: ['header'],
    authorization_details_types_supported: [GRANT_TYPE],
    ...(o.scopes ? { scopes_supported: [...o.scopes] } : {}),
    ...(o.resourceName ? { resource_name: o.resourceName } : {}),
    ...(o.documentation ? { resource_documentation: o.documentation } : {}),
  };
  const body = JSON.stringify(metadata);
  return { path, url: `${r.origin}${path}`, metadata, GET: () => new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' } }) };
}
