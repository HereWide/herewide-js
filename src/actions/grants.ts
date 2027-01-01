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
import { CLIENT_ID_MOST, registrationOf, ruledName } from './registrations';

/** A JSON Web Key (RFC 7517). */
export type JsonWebKey = webcrypto.JsonWebKey & { kid?: string };

/** The RFC 9396 authorization_details type of a grant. */
export const GRANT_TYPE = 'herewide_actions';
export type GrantAlgorithm = 'EdDSA' | 'ES256' | 'RS256';

/** What a person allows: all optional, but a grant that can buy needs a currency and an amount. Amounts in pence or cents. */
export interface GrantLimits { currency?: string; /** The most for one call. */ maxAmountMinor?: number; /** The most for all calls together. */ maxTotalMinor?: number; /** How many calls. */ maxCalls?: number }
/** What a run is told about the grant it runs under. The person is context.user. */
export interface GrantContext { id: string; /** The agent the person chose (act.sub). */ agent: string; /** True: the agent has to prove who it is on every call. False: a name it says, weaker. */ verified: boolean; scope: { actions: string[]; limits: GrantLimits }; issuer: string; /** When the grant ends, not the token in hand (an authorisation server refreshes shorter-lived tokens of one grant). */ expiresAt: string; /** True: nobody gave it. The agent acts for itself, on an account of its own (agent-accounts.ts), and context.user is that account. */ own?: true }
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
  /** Clocks that differ by this much are taken as the same, for tokens of a sign-in server you trust. Default 60, at most 300. A token this server
   *  issued itself ends when it says, to the second: there is no other clock to allow for. */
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
export interface GrantSummary { id: string; /** A hash of the person's id, never the id. */ user: string; agent: string; /** For an assistant that registered itself: the name it gives itself, and the hosts it returns people to. Null for any other. */ registered: { name: string | null; returnsTo: string[] } | null; verified: boolean; actions: string[]; limits: GrantLimits; issuer: string; /** When the person allowed it. */ issuedAt: string; /** The last changes it made or sent, newest first, at most ten: when, which action, your number for it, and whether your website said that it was done. */ recent: Array<{ at: string; action: string; reference: string | null; certain: boolean }>; expiresAt: string; revoked: boolean; used: { calls: number; amountMinor: number }; /** An agent's own account (agent-accounts.ts): no customer gave this. */ own: boolean; /** False from the moment the customer allowed it until the assistant has come for it, which it must within about a minute: after that, one that never connected has ended. */ connected: boolean; /** Its record is not in your store any more: what it did and what it used are not known here. */ lost: boolean }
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
  /** A customer let this assistant in, or withdrew that: the assistant's name and nothing else. */
  tell?(kind: 'allowed' | 'withdrawn', agent: string, /** Its OAuth client, where it has one. */ client?: string): void;
}

// A refusal says what this call did: nothing new. It never says "nothing was done": the call may be a second try of a request that an earlier try carried
// out before the permission ended (found by an independent reader on 24 December 2026: "The person has withdrawn this grant. Nothing was done." was
// said of a booking that stood). Where the permission has ended, the assistant is told where the truth is: the person's own pages.
const EARLIER = 'If this was a second try, the first may have been carried out: the person\'s own pages say.';
const NOT_ALLOWED = 'The person has not allowed this assistant to do this. Nothing new was done by this call.';
/**
 * What an assistant is told when it was not allowed something, with the way that works to get it: signing in again shows the customer the same page anew, while the
 * permission it has stands. An assistant that cannot be let buy is not sent that way, and neither is an account of an agent's own, which no person allows anything.
 */
export const NOT_IN_GRANT = {
  ask: `${NOT_ALLOWED} Tell them so. If they want to allow it, they connect this assistant here again and tick it on the page that opens, with everything else it may do; they do not have to stop it first.`,
  buy: `${NOT_ALLOWED} Tell them so. Only an assistant that proves who it is with a key of its own can be let buy here.`,
  own: 'This account of yours may not do this here. Nothing new was done by this call.',
} as const;
const SAYS: Record<string, string> = {
  grants_off: `This business does not accept grants just now. Nothing new was done by this call. ${EARLIER}`,
  grant_invalid: `This grant is not valid here. Nothing new was done by this call. ${EARLIER}`,
  grant_expired: `This grant has expired. Ask the person for a new one. Nothing new was done by this call. ${EARLIER}`,
  grant_not_yet_valid: 'This grant is not valid yet. Nothing new was done by this call.',
  grant_revoked: `The person has withdrawn this grant. Nothing new was done by this call. ${EARLIER} If they want this assistant to act here again, they connect it again and allow it.`,
  grant_scope: NOT_IN_GRANT.ask,
  grant_agent: 'This grant is for another assistant, or this assistant has not proved who it is. Nothing new was done by this call.',
  grant_unverified_purchase: 'A grant to an assistant that has not proved who it is cannot buy anything here. Nothing new was done by this call.',
  // Said where only money can be meant and the limit is not at hand; limitRefusal() below says which limit it was.
  grant_limit: 'This is not within what the person allowed this assistant to spend. Nothing new was done by this call. Do not try again: tell the person.',
};
const CLOSED = 'The grant could not be checked just now, so nothing new was done by this call. Send the same request again in a moment.';
/** Whether an amount is more than a grant allows for one order. What was spent before is counted only as the order is placed (reserve). */
export function overLimit(l: GrantLimits, risk: string, terms: { amountMinor?: number; currency?: string }): boolean {
  if (risk === 'purchase' && (!l.currency || (l.maxAmountMinor === undefined && l.maxTotalMinor === undefined))) return true;
  if (terms.amountMinor !== undefined && l.currency !== undefined && terms.currency !== l.currency) return true;
  const amount = terms.amountMinor ?? 0;
  return (l.maxAmountMinor !== undefined && amount > l.maxAmountMinor) || (l.maxTotalMinor !== undefined && amount > l.maxTotalMinor);
}
export const grantRefusal = (reason: string): GrantRefusal => ({ status: 'refused', reason, message: SAYS[reason] ?? SAYS.grant_invalid! });
const moneyOf = (minor: number, currency: string): string => { const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency }); return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2)); };
/**
 * Which limit was reached: how often, or how much. An assistant that cannot tell looks for something cheaper when the permission is simply used up. `uses`: it is the
 * number of uses. An agent's own account has limits that the business set, and that begin again.
 */
export function limitRefusal(grant: Pick<GrantContext, 'scope' | 'own'>, terms: { amountMinor?: number; currency?: string }, uses = false): GrantRefusal {
  const l = grant.scope.limits, amount = terms.amountMinor ?? 0, who = grant.own ? 'the business allows this account' : 'the person allowed';
  const why = uses ? `This ${grant.own ? 'account' : 'permission'} has been used as many times as ${who}${l.maxCalls === undefined ? '' : ` (${l.maxCalls === 1 ? 'once' : `${l.maxCalls} times`})`}${grant.own ? ' for now' : ''}.`
    : !l.currency || (l.maxAmountMinor === undefined && l.maxTotalMinor === undefined) ? (grant.own ? 'This account may not spend anything here.' : 'The person did not allow this assistant to spend anything.')
      : terms.amountMinor !== undefined && terms.currency !== l.currency ? `This is not priced in ${l.currency}, and ${grant.own ? 'the business allows this account' : 'the person allowed it'} to spend in ${l.currency} only.`
        : l.maxAmountMinor !== undefined && amount > l.maxAmountMinor ? `This costs more than ${who} for one order (${moneyOf(l.maxAmountMinor, l.currency)}).`
          : `This costs more than is left of what ${who} in total (${moneyOf(l.maxTotalMinor ?? 0, l.currency)}).`;
  return { status: 'refused', reason: 'grant_limit', message: `${why} Nothing new was done by this call. Do not try again${grant.own ? ' now' : ': tell the person'}.` };
}
const unavailable = (): GrantRefusal => ({ status: 'unavailable', message: CLOSED });
/** Reasons that mean "this token is no good" (HTTP 401, invalid_token) rather than "not for this" (403, insufficient_scope). */
export const INVALID_TOKEN = new Set(['grant_invalid', 'grant_expired', 'grant_not_yet_valid', 'grant_revoked', 'grants_off']);

const DAY = 86_400;
/** How long it is remembered that an agent's own account was stopped. */
const OWN_KEPT = 800 * DAY;
/** How long it is remembered that a permission of a sign-in server you trust was seen here. */
const SEEN_KEPT = 800 * DAY;
/** How long the list of permissions is kept from each write: as long as any permission may ever last, and a day. It was kept for the limit of the
 *  day (most.lifetimeSeconds) and a day: an owner who lowered the limit lost the list while permissions given before went on working, so that a
 *  customer could neither see nor stop one (found by an independent reader on 24 December 2026). What has ended is left out when it is read. */
const LIST_KEPT = 366 * DAY;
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

/** Your signing key as it was given: PEM, a JWK, or the one line that `npx herewide actions key` prints (the same key without PEM's line breaks, for a settings file). */
export function privateKeyOf(k: string | KeyObject | JsonWebKey): KeyObject {
  if (k instanceof KeyObject) return k;
  if (typeof k !== 'string') return createPrivateKey({ key: k, format: 'jwk' });
  // PEM on one line, with \n where its lines end: how many hosts' settings pages keep it.
  const s = k.trim().replace(/\\n/g, '\n');
  return /^[A-Za-z0-9+/]{40,}={0,2}$/.test(s) ? createPrivateKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'pkcs8' }) : createPrivateKey(s);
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
 * caller than that it holds it (a bearer token), so for buying it is as weak as a said name. key: the same, but the client proved itself with its own key when
 * it got the grant (private_key_jwt) and can prove itself on a call too (the Session header of the Personal Agent Protocol, personal-agents.ts): it may be
 * allowed to buy, and then has to prove itself on that very call.
 */
export type AgentProof = 'signature' | 'none' | 'client' | 'key';
/** The proofs that are an OAuth client's: whatever name the caller gives itself is not asked for. */
const BY_CLIENT = (p: AgentProof): p is 'client' | 'key' => p === 'client' || p === 'key';
export interface Claims { iss: string; sub: string; jti: string; exp: number; /** When the grant itself ends (grant_end), for a token shorter-lived than its grant; null when not said. */ grantEnd: number | null; agent: string; verified: boolean; proof: AgentProof; clientId: string | null; actions: string[]; limits: GrantLimits; /** The one service this token is for (RFC 8707), when it is not for all of them. */ resource: string | null }
/**
 * What is kept per grant in your store: whether it is withdrawn, what it has used, and what it was given when it was issued or first seen here (the bound no
 * later token with the same id can go beyond): a hash of the person (never the id), the agent, whether it proves who it is, the actions, the limits, the expiry.
 */
interface Rec { /** 'lost': the store had no record where one must have been. Written in its place, so that the permission is refused and never begun again with nothing used. */ s: 'active' | 'revoked' | 'lost'; n: number; a: number; /** Its last changes: seconds, action, number, and 1 where it certainly was done. */ h?: Array<[number, string, string | null, 0 | 1]>; u?: string; g?: string; v?: boolean; x?: string[]; l?: GrantLimits; e?: number; /** The proof, when it is the OAuth client's. */ p?: 'client' | 'key'; /** The OAuth client it was issued to by the authorisation server. */ c?: string; /** The agent's own account, not a person's. */ o?: 1; /** Of one: after how many seconds its limits begin again. */ per?: number; /** Of one: another took its place; nobody withdrew it. */ r?: 1; /** A value of its own, from when a first use made the record: the note that the permission was seen holds it. */ q?: string; /** Allowed on the consent page and not yet collected by the assistant: when the permission will end once it is. Until then `e` is about a minute ahead, so that one nobody comes for ends by itself. */ w?: number; /** A sign-in server's permission that is not on the customers' list yet (the list could not be written at its first use): tried again at each use. */ nl?: 1; /** Stopped after its record was lost: what it did is still not known. */ lost?: 1 }
/** What an agent's own account has used in this period, whatever permission it used: a second token, or an account closed and opened again, begins nothing anew. */
interface Used { n: number; a: number; e: number; c?: string }
interface Entry { id: string; user: string; agent: string; verified: boolean; actions: string[]; limits: GrantLimits; iss: string; exp: number; iat: number; revoked: boolean; o?: 1 }

export interface GrantRuntime<U> {
  api: Grants<U>;
  /** Everything that can be said before the terms are known: the token, this action, this agent, revocation, the person. */
  admit(token: string, name: string, caller: { via: string; agent: string | null; identity: string; user: unknown }, /** The host that proved itself with its own key on this very call (personal-agents.ts). */ byKey?: string | null): Promise<{ user: U; grant: GrantContext; hash: string; /** The name your rules in HereWide know it by, unless it proves another on this call. */ name: string | null } | GrantRefusal>;
  /** Counts this call against the grant, atomically, or says why not. */
  reserve(grant: GrantContext, risk: string, terms: { amountMinor?: number; currency?: string }, /** Filled in for an agent's own account: the end of the period this use was counted in. Give it back to release(). */ counted?: { period?: number }): Promise<GrantRefusal | null>;
  /** Whether the permission still stands, read from the store once more straight before a request is begun. Null: it does. Since it was let in, the
   *  business's rules, its owner and its records may have been asked, and a customer who stopped the assistant meanwhile was told that it is stopped
   *  (found by an independent reader on 24 December 2026: a booking began after that). */
  still(grant: GrantContext): Promise<GrantRefusal | null>;
  /** What a change came to, for the person who gave the permission: kept with it, the last ten. Never stops anything. */
  noted(grant: GrantContext, action: string, reference: string | null, certain: boolean): Promise<void>;
  /** Gives back what reserve() counted, when nothing was done. `period`: what reserve() said for an agent's own account. Its shared count is given back
   *  only while that period lasts: a use counted yesterday is never taken off today's (found by an independent reader on 24 December 2026: it let
   *  three through where two a day were allowed). */
  release(grant: GrantContext, terms: { amountMinor?: number; period?: number }): Promise<void>;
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
  create(q: IssueRequest<U> & { proof: 'signature' | 'client' | 'key'; clientId: string; tokenSeconds: number; resource?: string | undefined; /** No person agreed: it is the agent's own account. */ own?: boolean; /** The customer allowed it on the consent page and the assistant has not come for it yet: it has that many seconds (30 or more). Until then the grant is listed and can be stopped, no token is made (the one given back is empty), and it ends by itself if nobody comes. mint with `first` collects it. */ waiting?: number }): Promise<IssuedGrant & { tokenExpiresAt: number }>;
  /** Whether a grant still holds, was withdrawn, had another take its place, or is not known (any more). */
  state(id: string): Promise<'active' | 'revoked' | 'replaced' | 'none'>;
  /** Ends one grant of an agent's own account that another takes the place of. Withdrawing one (revoke) ends all of that account's. */
  replaced(id: string): Promise<void>;
  /** Another short-lived token of a grant that is still active, for the same person, with the same or fewer actions. A string: why not. */
  mint(id: string, sub: string, o: { actions?: string[]; tokenSeconds: number; resource?: string | undefined; /** The first token of a grant that was created waiting: the assistant has come for it. Only this collects one that waits, and only one that waits can be collected. */ first?: boolean }): Promise<{ token: string; tokenExpiresAt: number; actions: string[]; limits: GrantLimits; /** When the grant itself ends. */ expiresAt: string } | string>;
  /** The claims of a token that is still good here, or why not ('unavailable' when it cannot be told). Records nothing. */
  inspect(token: string): Promise<(Claims & { own?: boolean }) | string>;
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
    return { api: { issue: off, revoke: off, revokeAll: off, list: off, disable: off, enable: off, jwks: off }, admit: refuse, reserve: refuse, still: refuse, release: async () => undefined, noted: async () => undefined,
      oauth: { issuer: null, audience: '', lifetime: 0, cap: {}, unsafeDeclared: false, sealKey: null, create: off, state: async () => 'none', replaced: off, mint: async () => 'grants_off', inspect: async () => 'grants_off' } };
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
    const k = privateKeyOf(o.signingKey);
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
    // A token of this server's own ends when it says. The allowance is for the clock of another server: a sign-in server you trust.
    if (now > p.exp + (signer && p.iss === issuer ? 0 : skew)) return 'grant_expired';
    if (p.nbf !== undefined && (typeof p.nbf !== 'number' || now + skew < p.nbf)) return typeof p.nbf === 'number' ? 'grant_not_yet_valid' : 'grant_invalid';
    if (p.iat !== undefined && (typeof p.iat !== 'number' || p.iat > now + skew)) return 'grant_invalid';
    // Held to the longest a grant may last, as of today. Not a token that this server gave out itself (it says when its permission ends, and has a
    // record from that moment, without which it is refused below): that one was held to the limit of its day, and an owner who lowers the limit
    // later does not end it by that (found by an independent reader on 24 December 2026: it was refused, silently, and worked again weeks
    // later). A token made elsewhere with your key has no such record, and stays held to today's limit.
    if (p.exp - now > lifetime + skew && !(signer && p.iss === issuer && typeof p.grant_end === 'number')) return 'grant_invalid';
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
    if (g.agent_proof !== undefined && g.agent_proof !== 'signature' && g.agent_proof !== 'none' && g.agent_proof !== 'client' && g.agent_proof !== 'key') return 'grant_invalid';
    const proof = (g.agent_proof as AgentProof | undefined) ?? 'none';
    if (p.client_id !== undefined && (typeof p.client_id !== 'string' || p.client_id.length > 300)) return 'grant_invalid';
    if (p.resource !== undefined && (typeof p.resource !== 'string' || !p.resource || p.resource.length > 500)) return 'grant_invalid';
    if (p.grant_end !== undefined && !(typeof p.grant_end === 'number' && Number.isSafeInteger(p.grant_end) && p.grant_end >= p.exp)) return 'grant_invalid';
    // The permission itself may last no longer than any grant may here, like its token (above). Until 24 December 2026 only the token was held to
    // that, so a sign-in server's permission could outlast everything that is remembered of it: stopped by the customer, it acted again a month
    // later, and one that ran for ninety days fell off the customer's list while it still worked (found by an independent reader).
    // Not a permission of this server's own: that one was held to the limit when it was given, and its record says when it ends. Held to it again
    // here, an owner who lowered the limit would have ended every longer permission that was live, while its tokens were still renewed and the
    // customer's page still showed it as working (found by the reader of this correction).
    if (typeof p.grant_end === 'number' && p.grant_end - now > lifetime + skew && !(signer && p.iss === issuer)) {
      d.note(new Error(`grants: a token says that its permission ends in ${Math.round((p.grant_end - now) / DAY)} days (grant_end), which is longer than grants.most.lifetimeSeconds allows (${Math.round(lifetime / DAY)} days). Refused. Have the sign-in server give shorter permissions, or raise most.lifetimeSeconds (up to 365 days).`), 'grants');
      return 'grant_invalid';
    }
    return { iss: p.iss, sub: p.sub, jti: p.jti, exp: p.exp, grantEnd: typeof p.grant_end === 'number' ? p.grant_end : null, agent: p.act.sub, verified: proof === 'signature', proof, clientId: typeof p.client_id === 'string' ? p.client_id : null, actions: [...new Set(g.actions as string[])], limits, resource: typeof p.resource === 'string' ? p.resource : null };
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
  const usedKey = (user: string) => `grant-own|${sha(`${d.scope}|${user}`)}`;
  /** That a permission of a sign-in server you trust was let in here, or stopped here: by its id, and for much longer than any permission may last
   *  (more than two years, and from anew whenever it is met without its record). Until 24 December 2026 it was kept only as long as a permission
   *  may last, so the same id sent again a month later began afresh: a stopped permission acted again, and one that had used all it was allowed
   *  began again from nothing (found by an independent reader). */
  const seenKey = (id: string) => `grant-seen|${sha(`${d.scope}|${id}`)}`;
  const ttlTo = (exp: number) => Math.max(60, Math.ceil(exp - Date.now() / 1000) + skew + 60);
  /** How long a record that was stopped is kept: as long as any grant can last, and at least until this one would have ended, so that the list,
   *  which keeps it that long, still finds what it did. Until 25 December 2026 only the first: after the limit was lowered, a stopped assistant
   *  that had booked was shown for weeks as "Not used yet" (found by an independent reader). */
  const stoppedFor = (r: Rec): number => Math.max(lifetime + skew + 60, r.e !== undefined ? ttlTo(r.w ?? r.e) : 0);
  const fresh: Rec = { s: 'active', n: 0, a: 0 };
  /** What is written where a record must have been and is not (pushed out of the store, or not in a copy that was brought back): never an active one.
   *  Counting, giving back, noting and listing all read the record by claiming it, and until 24 December 2026 claimed a blank active one: a permission
   *  whose record was lost came back with nothing used, also after the customer had stopped it (found by an independent reader). */
  const missing: Rec = { s: 'lost', n: 0, a: 0 };

  /** Changes one value in the store atomically: read, change, swap only if nobody changed it in between; tried again otherwise. */
  async function update<T>(key: string, seconds: number | ((value: T) => number), initial: T, f: (now: T) => T | string): Promise<T | string> {
    const kept = (v: T): number => (typeof seconds === 'number' ? seconds : seconds(v));
    for (let i = 0; i < 400; i += 1) {
      const start = JSON.stringify(initial);
      const was = await d.store.claim(key, start, kept(initial));
      const cur = was ?? start;
      const next = f(JSON.parse(cur) as T);
      if (typeof next === 'string') return next;
      const text = JSON.stringify(next);
      if (text === cur || (await d.store.swap(key, cur, text, kept(next)))) return next;
      await sleep(Math.random() * Math.min(2 + i, 20));
    }
    throw new Error('The grant could not be updated: too many at once.');
  }
  const remember = (e: Entry, onlyWhereMissing = false) => update<Entry[]>(indexKey, LIST_KEPT, [], (list) => {
    if (onlyWhereMissing && list.some((x) => x.id === e.id)) return list;
    const now = Date.now() / 1000;
    let kept = list.filter((x) => x.exp + skew > now && x.id !== e.id);
    // Agents' own accounts have places of their own: they never take a customer's. And what was withdrawn makes room: it stays withdrawn by its own record.
    const full = () => kept.filter((x) => x.o === e.o).length >= 2000;
    if (full()) kept = kept.filter((x) => !x.revoked);
    return full() ? 'full' : [e, ...kept];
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
  const payloadOf = (o: { sub: string; agent: string; clientId: string; iat: number; exp: number; grantEnd: number; jti: string; actions: string[]; limits: GrantLimits; proof: AgentProof; resource?: string | undefined }) => {
    const wire = wireOf(o.limits);
    // grant_end: when the grant ends, which may be long after this token. It also says the grant is kept in your store from its issue on, so a token of it
    // whose record is gone (expired, or a store that lost it) is refused rather than given fresh counts.
    return { iss: issuer, aud: audience, sub: o.sub, client_id: o.clientId, iat: o.iat, nbf: o.iat, exp: o.exp, grant_end: o.grantEnd, jti: o.jti, act: { sub: o.agent }, ...(o.resource ? { resource: o.resource } : {}),
      authorization_details: [{ type: GRANT_TYPE, locations: [audience], actions: o.actions, ...(Object.keys(wire).length ? { limits: wire } : {}), agent_proof: o.proof }] };
  };

  /** issue(), and the authorisation server's grants: those last longer than their tokens, and are bound to the OAuth client that asked. */
  async function create(q: IssueRequest<U>, oauth?: { proof: 'signature' | 'client' | 'key'; clientId: string; tokenSeconds: number; resource?: string | undefined; own?: boolean | undefined; waiting?: number | undefined }): Promise<IssuedGrant & { tokenExpiresAt: number }> {
      if (!signer) throw new Error('To issue grants here, give grants.signingKey. With an authorisation server of yours, it issues them.');
      if (!(await on())) throw new Error('Delegation is off for this business.');
      const who = d.userKey(q.user);
      const agent = oauth ? { name: typeof q.agent === 'string' ? q.agent : q.agent.name, verified: oauth.proof === 'signature' } : typeof q.agent === 'string' ? { name: q.agent, verified: true } : q.agent;
      if (!agent || typeof agent.name !== 'string' || !(agent.verified ? PROVEN : SAID).test(agent.name)) throw new Error('grants.issue: agent is the name of the agent, such as chatgpt.com (small letters, digits and _ . : / -).');
      if (oauth && (typeof oauth.clientId !== 'string' || !oauth.clientId || oauth.clientId.length > CLIENT_ID_MOST || !whole(oauth.tokenSeconds, 60))) throw new Error('grants: an OAuth grant needs its client and a token lifetime of 60 seconds or more.');
      if (oauth?.waiting !== undefined && (!whole(oauth.waiting, 30) || oauth.own)) throw new Error('grants: waiting is a whole number of seconds, 30 or more, for a grant a person allowed.');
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
      if (buys && !agent.verified && oauth?.proof !== 'key' && !unsafeDeclared) throw new Error('grants.issue: an agent that does not prove who it is cannot be allowed to buy.');
      if (!whole(q.expiresIn, 60) || q.expiresIn > lifetime) throw new Error(`grants.issue: expiresIn is a whole number of seconds from 60 to ${lifetime}.`);
      const iat = Math.floor(Date.now() / 1000), exp = iat + q.expiresIn, jti = randomUUID();
      const proof: AgentProof = oauth ? oauth.proof : agent.verified ? 'signature' : 'none';
      const tokenExp = oauth ? Math.min(exp, iat + oauth.tokenSeconds) : exp;
      // Allowed on the consent page and not yet collected by the assistant (oauth.waiting): the permission is there from this moment, on the customer's
      // list and to be stopped like any other, and it ends by itself if nobody comes for it. No token is made until somebody does (mint, `first`).
      // Until 25 December 2026 there was no permission at all between "Allow" and the assistant's coming, at most a minute: no stop reached it.
      const waits = oauth?.waiting !== undefined, first = waits ? Math.min(exp, iat + oauth!.waiting!) : exp;
      const token = waits ? '' : signed({ ...payloadOf({ sub: who.id, agent: agent.name, clientId: oauth?.clientId ?? agent.name, iat, exp: tokenExp, grantEnd: exp, jti, actions, limits, proof, resource: oauth?.resource }) });
      // The grant as given, kept with its counts: no later token with this id can be for anybody else, or allow more.
      // The record first, the list after it. Until 25 December 2026 it was the other way round, and a page that read the list between the two
      // writes took the record that was not there yet for a lost one and marked it so: that sign-in failed and had to be started again.
      const kept: Rec = { ...fresh, u: who.hash, g: agent.name, v: agent.verified, x: actions, l: limits, e: first, ...(waits ? { w: exp } : {}), ...(BY_CLIENT(proof) ? { p: proof } : {}), ...(oauth ? { c: oauth.clientId } : {}), ...(oauth?.own ? { o: 1 as const, per: q.expiresIn } : {}) };
      const text = JSON.stringify(kept);
      if ((await d.store.claim(recordKey(jti), text, ttlTo(exp))) !== null) throw new Error('grants.issue: this grant id is taken. Try again.');
      // Not listed, not given: a grant the business cannot see is one it cannot be sure to revoke. Its record, for which nobody holds a token, is ended.
      let full = false, failed: unknown = null;
      // One that waits has its place on the list only until its short end: collected, the list is given the end the customer chose (mint). So what
      // nobody comes for takes no place among the 2,000 afterwards. (On 25 December 2026 it first kept its place for the whole time the customer
      // chose, and 2,000 abandoned "Allow" presses kept every new sign-in out for up to 30 days: found by an independent reader.)
      try { full = (await remember({ id: jti, user: who.hash, agent: agent.name, verified: agent.verified, actions, limits, iss: issuer, exp: first, iat, revoked: false, ...(oauth?.own ? { o: 1 as const } : {}) })) === 'full'; } catch (e) { failed = e ?? new Error('The list of grants could not be written.'); }
      if (full || failed !== null) {
        await d.store.swap(recordKey(jti), text, JSON.stringify({ ...kept, s: 'revoked' }), ttlTo(exp)).catch((e: unknown) => d.note(e, 'grants'));
        throw full ? new Error('There are 2,000 grants that have not expired: revoke some first.') : failed;
      }
      // An agent's own account is not a customer who let one in: it is not counted as one. One that waits is counted when the assistant comes for it.
      if (!oauth?.own && !waits) d.tell?.('allowed', agent.name, oauth?.clientId);
      return { token, id: jti, expiresAt: new Date(exp * 1000).toISOString(), tokenExpiresAt: tokenExp };
  }

  /** What the store holds for a grant, without making a record where there is none. Null: none (it ended, or was never here). */
  async function recordOf(id: string): Promise<Rec | null> {
    const probe = JSON.stringify({ ...missing, probe: randomUUID() });
    const v = await d.store.claim(recordKey(id), probe, 60);
    if (v === null) { await d.store.swap(recordKey(id), probe, null, 0).catch((e: unknown) => d.note(e, 'grants')); return null; }
    return JSON.parse(v) as Rec;
  }

  const oauth: GrantIssuer<U> = {
    issuer: signer ? issuer : null, audience, lifetime, cap, unsafeDeclared,
    // A key of its own for another purpose, never the signing key itself (HKDF, RFC 5869, with its own label).
    sealKey: signer ? Buffer.from(hkdfSync('sha256', signer.key.export({ type: 'pkcs8', format: 'der' }), Buffer.alloc(0), 'herewide actions: oauth records', 32)) : null,
    create: (q) => create(q, { proof: q.proof, clientId: q.clientId, tokenSeconds: q.tokenSeconds, resource: q.resource, own: q.own, waiting: q.waiting }),
    async mint(id, sub, m) {
      if (!signer) return 'grants_off';
      if (!ID.test(id) || !whole(m.tokenSeconds, 60)) return 'grant_invalid';
      if (!(await on())) return 'grants_off';
      let r = await recordOf(id);
      if (!r || r.e === undefined || r.x === undefined || r.g === undefined || r.u === undefined) return 'grant_invalid';
      if (r.s !== 'active') return 'grant_revoked';
      // The person the grant was given by, and nobody else.
      if (d.userKey(sub).hash !== r.u) return 'grant_invalid';
      const now = Math.floor(Date.now() / 1000);
      if (r.e <= now) return 'grant_expired';
      const all = r.x, actions = m.actions ?? all;
      if (!actions.length || !actions.every((a) => all.includes(a))) return 'grant_scope';
      // Only the first token collects a grant that waits, and no other token is made for one that still does.
      if ((r.w !== undefined) !== (m.first === true)) return 'grant_invalid';
      if (m.first) {
        // The assistant has come for what the customer allowed: from now the grant lasts as long as the customer chose. In one step with the look
        // at whether it was stopped: a stop a moment before leaves nothing to collect, and one a moment after stops a grant like any other.
        const due = r.e;
        // Collected, but not given after all: ended again, and its place on the list marked as free (remember). One that still waits is left to end by
        // itself. Best effort: nobody holds a token of it.
        const undo = async (): Promise<void> => {
          try {
            const ended = await update<Rec>(recordKey(id), stoppedFor, missing, (was) => (was.s === 'active' && was.w === undefined ? { ...was, s: 'revoked' } : 'as it is'));
            if (typeof ended !== 'string') await update<Entry[]>(indexKey, LIST_KEPT, [], (list) => list.map((x) => (x.id === id ? { ...x, revoked: true } : x)));
          } catch (e) { d.note(e, 'grants'); }
        };
        const got = await update<Rec>(recordKey(id), ttlTo(r.w!), missing, (was) => {
          if (was.s !== 'active') return was.s === 'lost' ? 'grant_invalid' : 'grant_revoked';
          if (was.w === undefined) return 'grant_invalid';
          if ((was.e ?? 0) <= Math.floor(Date.now() / 1000)) return 'grant_expired';
          const { w, ...rest } = was;
          return { ...rest, e: w };
        }).catch(async (e: unknown) => { await undo(); throw e; }); // it may have been carried out, and only the answer lost
        if (typeof got === 'string') return got;
        r = got;
        // Its place on the customers' list was kept until its short end only: now the list is given the end the customer chose. Where that cannot
        // be written, the grant is ended again and no token is made: listed, or not given.
        // And where the short end passed before the store had answered, a stop may have looked meanwhile and taken it for one that had ended: then it
        // has (25 December 2026, with what the sixteenth look found of the list below).
        const ends = r.e!;
        const listed = Date.now() / 1000 >= due ? 'gone' : await update<Entry[]>(indexKey, LIST_KEPT, [], (list) => (list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? { ...x, exp: ends } : x)) : 'gone')).catch((e: unknown) => { d.note(e, 'grants'); return 'unavailable'; });
        if (typeof listed === 'string') {
          await undo();
          return listed === 'gone' ? 'grant_expired' : 'unavailable';
        }
        if (r.o !== 1) d.tell?.('allowed', r.g!, r.c);
      }
      const limits = r.l ?? {};
      const tokenExp = Math.min(r.e!, now + m.tokenSeconds);
      const proof: AgentProof = r.v ? 'signature' : r.p ?? 'none';
      return { token: signed(payloadOf({ sub, agent: r.g!, clientId: r.c ?? r.g!, iat: now, exp: tokenExp, grantEnd: r.e!, jti: id, actions, limits, proof, resource: m.resource })), tokenExpiresAt: tokenExp, actions, limits, expiresAt: new Date(r.e! * 1000).toISOString() };
    },
    async state(id) { const r = await recordOf(id); return r === null || r.s === 'lost' || (r.u === undefined && r.s !== 'revoked') ? 'none' : r.s === 'revoked' && r.r === 1 ? 'replaced' : r.s; },
    async replaced(id) {
      await update<Rec>(recordKey(id), stoppedFor, { s: 'revoked', n: 0, a: 0, r: 1 }, (r) => (r.s === 'revoked' && r.r !== 1 ? r : { ...r, s: 'revoked', r: 1 }));
      await update<Entry[]>(indexKey, LIST_KEPT, [], (list) => list.filter((x) => x.id !== id)).catch((e: unknown) => d.note(e, 'grants'));
    },
    async inspect(token) {
      try {
        if (!(await on())) return 'grants_off';
        const g = await check(token);
        if (typeof g === 'string') return g;
        const r = await recordOf(g.jti);
        if (r && r.s !== 'active') return 'grant_revoked';
        if (!r && signer && g.iss === issuer && g.grantEnd !== null) return 'grant_invalid';
        return r?.o ? { ...g, own: true } : g;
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
        const listed = JSON.parse((await d.store.claim(indexKey, '[]', LIST_KEPT)) ?? '[]') as Entry[];
        if (!listed.some((e) => e.id === id && e.user === h)) return false;
      }
      // The stop itself, first: kept for as long as any grant can last and at least until this one's own end, so a grant not yet seen here is
      // refused when it comes.
      let stood: string | undefined, client: string | undefined; // the assistant's name, where the grant still held until now and had been collected
      let own = false, whose: string | undefined, ours = false;
      const done = await update<Rec>(recordKey(id), stoppedFor, { s: 'revoked', n: 0, a: 0 }, (r) => { stood = r.s === 'revoked' || r.w !== undefined ? undefined : r.g; client = r.c; own = r.o === 1; whose = r.u; ours = r.c !== undefined; return h !== null && r.u !== undefined && r.u !== h ? 'not_theirs' : { ...r, s: 'revoked', ...(r.s === 'lost' ? { lost: 1 as const } : {}) }; });
      if (done === 'not_theirs') return false;
      // Then the note that this id was stopped here, for much longer than the record: a permission of a sign-in server you trust that is met again
      // without its record is refused by it. A permission this server's own sign-in issued (its record names the client) needs none (without its record it is refused anyway), so for
      // those nothing more can fail here. Written after the ownership checks (before 24 December 2026 it came first, and a customer who named an
      // id that was not theirs ended that permission before its first use) and after the stop itself (on 24 December it came before it, and
      // where the store failed at that moment nothing was stopped at all, while three ways of stopping said that it was: found by the reader of
      // that correction). Tried three times. Where it cannot be written, the stop holds for as long as its record does and no longer: that is said
      // by throwing, so that whoever asked can say "not certain" and ask again. Where the note is there already it is kept anew, so that its
      // time counts from the stop.
      if (!ours) for (let i = 0; ; i += 1) { try { const was = await d.store.claim(seenKey(id), '1', SEEN_KEPT); if (was !== null) await d.store.swap(seenKey(id), was, was, SEEN_KEPT); break; } catch (e) { if (i === 2) throw e; await sleep(40 * (i + 1)); } }
      // An agent comes back for its own account by itself, so what was withdrawn stays withdrawn long after the grant would have ended.
      if (own) await update<Rec & { kept?: 1 }>(recordKey(id), OWN_KEPT, { s: 'revoked', n: 0, a: 0, o: 1 }, (r) => ({ ...r, s: 'revoked', kept: 1 }));
      else if (stood) d.tell?.('withdrawn', stood, client);
      await update<Entry[]>(indexKey, LIST_KEPT, [], (list) => list.map((x) => (x.id === id ? { ...x, revoked: true } : x))).catch((e: unknown) => d.note(e, 'grants'));
      // An agent's own account may hold a second permission, for requests it signs: withdrawing one of them is meant for the account.
      if (own && whose !== undefined) for (const x of JSON.parse((await d.store.claim(indexKey, '[]', LIST_KEPT)) ?? '[]') as Entry[]) if (x.o === 1 && x.user === whose && !x.revoked && x.id !== id) await api.revoke(x.id);
      return true;
    },
    async revokeAll({ user }) {
      const h = d.userKey(user).hash;
      // What has ended by itself is passed over: it is not stopped, and not counted. A permission of a sign-in server you trust that is stopped
      // already is stopped once more, uncounted: an earlier call may have failed before what keeps it stopped was written.
      const now = Date.now(), mine = (await api.list()).filter((g) => g.user === h && (g.revoked ? g.issuer !== issuer : Date.parse(g.expiresAt) > now));
      // One that cannot be stopped just now does not keep the others from being stopped (until 25 December 2026 the first failure left every
      // later one running: found by an independent reader). The failure is thrown at the end all the same: not all of them were stopped.
      let failed: unknown = null, n = 0;
      for (const g of mine) { try { if ((await api.revoke(g.id, { user })) && !g.revoked) n += 1; } catch (e) { failed ??= e ?? new Error('grants.revokeAll: one of them could not be stopped.'); } }
      if (failed !== null) throw failed;
      return n;
    },
    async list(filter = {}) {
      const h = filter.user === undefined ? null : d.userKey(filter.user).hash;
      const now = Date.now() / 1000;
      const raw = await d.store.claim(indexKey, '[]', LIST_KEPT);
      const list = (JSON.parse(raw ?? '[]') as Entry[]).filter((e) => h === null || e.user === h).sort((x, y) => y.iat - x.iat);
      const out: GrantSummary[] = [];
      for (const e of list) {
        const v = await d.store.claim(recordKey(e.id), JSON.stringify(missing), ttlTo(e.exp));
        const r = v ? (JSON.parse(v) as Rec) : missing;
        // When it ends is what its record says, and only then is it left out. While one is being collected the list still has its short end: until
        // 25 December 2026 that was believed, and a stop at that moment passed over a permission that then acted (found by an independent reader).
        const ends = r.e ?? e.exp;
        if (ends + skew <= now) continue;
        const own = r.c === undefined ? null : registrationOf(r.c);
        out.push({ id: e.id, user: e.user, agent: e.agent, registered: own && { name: own.name, returnsTo: [...new Set(own.redirectUris.map((x) => new URL(x).host))] }, verified: e.verified, actions: e.actions, limits: e.limits, issuer: e.iss, issuedAt: new Date(e.iat * 1000).toISOString(), recent: [...(r.h ?? [])].reverse().map(([at, action, reference, c]) => ({ at: new Date(at * 1000).toISOString(), action, reference, certain: c === 1 })), expiresAt: new Date(ends * 1000).toISOString(), revoked: r.s !== 'active' || e.revoked, used: { calls: r.n, amountMinor: r.a }, own: e.o === 1, connected: r.w === undefined, lost: v === null || r.s === 'lost' || r.lost === 1 });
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
    async admit(token, name, c, byKey = null) {
      try { if (!(await on())) return grantRefusal('grants_off'); } catch (e) { d.note(e, name); return unavailable(); }
      if (c.user !== null) return { status: 'refused', reason: 'grant_invalid', message: `Send a grant or a signed-in session, not both. Nothing new was done by this call. ${EARLIER}` };
      if (c.via === 'website') return grantRefusal('grant_invalid');
      let g: Claims | string;
      try { g = await check(token); } catch (e) { d.note(e, name); return unavailable(); }
      if (typeof g === 'string') return grantRefusal(g);
      const a = d.action(name);
      if (!a || !g.actions.includes(name)) {
        // Only the words depend on this. A permission issued here has its record from the start, so looking for it puts nothing in anybody's way.
        const lone = !!signer && g.iss === issuer && (await recordOf(g.jti).then((r) => r?.o === 1, () => false));
        return { ...grantRefusal('grant_scope'), message: NOT_IN_GRANT[lone ? 'own' : a?.risk === 'purchase' && !g.verified && g.proof !== 'key' && !unsafeDeclared ? 'buy' : 'ask'] };
      }
      // The agent the person chose, and no other: proven when the grant says so, else at least the same name.
      // A grant to an OAuth client (proof 'client') is held by that client: whatever name the caller gives itself proves nothing more, so none is asked for.
      if ((!BY_CLIENT(g.proof) && c.agent !== g.agent) || (g.verified && c.identity !== 'verified')) return grantRefusal('grant_agent');
      // A client with a key of its own proves itself on every call, and is the one the person chose: a stolen token alone is worth nothing.
      const keyed = g.proof === 'key' && byKey === g.agent;
      if (g.proof === 'key' && !keyed) return grantRefusal('grant_agent');
      if (a.risk === 'purchase' && !g.verified && !keyed && !unsafeDeclared) return grantRefusal('grant_unverified_purchase');
      // A token asked for one service is good there only (RFC 8707): the only service with an address of its own here is the MCP endpoint.
      if (g.resource !== null && c.via !== 'mcp') return grantRefusal('grant_invalid');
      let created = false, own = false, unlisted = false;
      let limits = g.limits;
      // What is put on the list: what the permission's record holds, not what the token at hand carries (a later token may ask for less).
      let listedActions = g.actions, listedLimits = g.limits;
      // When the grant ends: what its record says, else the token's grant_end, else the token's own end. Every write of the record keeps it until then.
      let ends = g.grantEnd ?? g.exp;
      try {
        const subHash = d.userKey(g.sub).hash;
        // A value of its own for the record this call may make: the note that the permission was seen (below) holds it.
        const made = randomUUID().slice(0, 13);
        const seen: Rec = { ...fresh, u: subHash, g: g.agent, v: g.verified, x: g.actions, l: g.limits, e: ends, ...(BY_CLIENT(g.proof) ? { p: g.proof } : {}), q: made, ...(signer && g.iss === issuer ? {} : { nl: 1 as const }) };
        const text = JSON.stringify(seen);
        // A grant of your own that says it is kept here has a record from its issue on. Where there is none, its counts are gone with it: it is never
        // started again from nothing (that would let it spend again, or act after it was stopped). So what is claimed in that place is the mark of a
        // lost record, never an active one, not even for the moment it takes to remove it (an independent reader got in during that moment).
        const kept = !!signer && g.iss === issuer && g.grantEnd !== null;
        const v = await d.store.claim(recordKey(g.jti), kept ? JSON.stringify(missing) : text, ttlTo(ends));
        created = v === null;
        if (created && kept) return grantRefusal('grant_invalid');
        // A sign-in server you trust: every permission of it that was let in here, or stopped here, is remembered by its id for as long as any
        // permission may last. Met again without its record, the record was lost: refused, with or without grant_end, and marked so.
        // The note holds the value of the record it was written for. So the call that makes a record can tell a note of an earlier record (this
        // one was lost) from the note that a second first use at the same moment has just written for this very record (below).
        if (created && !kept) {
          const before = await d.store.claim(seenKey(g.jti), made, SEEN_KEPT);
          if (before !== null && before !== made) {
            await d.store.swap(recordKey(g.jti), text, JSON.stringify(missing), ttlTo(ends)).catch((e: unknown) => d.note(e, name));
            // Remembered from now on anew: a server that keeps sending it keeps being refused.
            await d.store.swap(seenKey(g.jti), before, before, SEEN_KEPT).catch((e: unknown) => d.note(e, name));
            d.note(new Error(g.grantEnd === null
              ? `grants: the permission ${g.jti} was seen here before, and its tokens do not say when the permission itself ends (grant_end). A token that is renewed must carry grant_end, or what the permission has used could not be kept. Refused.`
              : `grants: the permission ${g.jti} was seen here before and its record is gone from the store, with what it had used and whether it was stopped. Refused, so that it does not begin again from nothing.`), name);
            return grantRefusal('grant_invalid');
          }
        }
        if (v !== null) {
          const r = JSON.parse(v) as Rec;
          // One that is stopped or lost has its note written too where it is missing, so that it is still refused when this record has run out.
          if (r.s !== 'active') { if (!kept) await d.store.claim(seenKey(g.jti), r.q ?? '1', SEEN_KEPT); return grantRefusal(r.s === 'lost' ? 'grant_invalid' : 'grant_revoked'); }
          // Every record an admission or an issue wrote says whose it is. One that does not stands where the real one was lost: refused, and marked so.
          if (r.u === undefined) {
            await d.store.swap(recordKey(g.jti), v, JSON.stringify(missing), ttlTo(ends)).catch((e: unknown) => d.note(e, name));
            return grantRefusal('grant_invalid');
          }
          // A token that reuses the id of a grant already known here is held to that grant: the same person, agent and proof, no other action, no later end,
          // and never more than it allowed. Only an issuer you trust can mint one; this keeps a mistake or a compromise there from widening a grant.
          if (r.u !== undefined && (r.u !== subHash || r.g !== g.agent || r.v !== g.verified || (r.p ?? null) !== (BY_CLIENT(g.proof) ? g.proof : null) || (r.c !== undefined && g.clientId !== r.c) || !g.actions.every((x) => r.x?.includes(x)) || (r.e !== undefined && g.exp > r.e + skew))) {
            d.note(new Error(r.e !== undefined && g.exp > r.e + skew && g.grantEnd === null
              ? `grants: a later token of the permission ${g.jti} ends after the first one did, and neither says when the permission itself ends (grant_end). Tokens of one permission that are renewed must carry grant_end. Refused.`
              : `grants: a token reuses the id of grant ${g.jti} for more than it allowed, or for somebody else. Refused.`), name);
            return grantRefusal('grant_invalid');
          }
          // Its note, where it has none: the first one could not be written (the store failed at that moment), or an older version made the record.
          // An independent reader lost a record after such a failure, and the permission began again with nothing used.
          // And where there is a note, it must be this record's. A note of another record shows that this one was begun over one that was lost
          // or had run out, by a call that then could not read the note or could not mark what it had begun (one store answer that failed, or two
          // requests at one moment with one slow answer, were enough for a stopped permission to act again: found by the reader of this very
          // correction, on 24 December 2026). Marked lost, and refused, as where the record is made.
          if (!kept) {
            const noted = await d.store.claim(seenKey(g.jti), r.q ?? '1', SEEN_KEPT);
            if (noted !== null && noted !== (r.q ?? '1')) {
              await d.store.swap(recordKey(g.jti), v, JSON.stringify(missing), ttlTo(ends)).catch((e: unknown) => d.note(e, name));
              await d.store.swap(seenKey(g.jti), noted, noted, SEEN_KEPT).catch((e: unknown) => d.note(e, name));
              d.note(new Error(`grants: the permission ${g.jti} was seen here before and its record is gone from the store, with what it had used and whether it was stopped. Refused, so that it does not begin again from nothing.`), name);
              return grantRefusal('grant_invalid');
            }
          }
          if (r.l) limits = within(g.limits, r.l);
          if (r.e !== undefined) ends = r.e;
          own = r.o === 1;
          unlisted = r.nl === 1;
          if (r.x) listedActions = r.x;
          if (r.l) listedLimits = r.l;
        }
      } catch (e) { d.note(e, name); return unavailable(); }
      let user: U | null;
      try { user = o!.user ? await o!.user(g.sub) : ({ id: g.sub } as U); } catch (e) { d.note(e, name); return unavailable(); }
      if (user === null || user === undefined) return { status: 'refused', reason: 'grant_invalid', message: `The person this grant is for is not known here any more. Nothing new was done by this call. ${EARLIER}` };
      let key: { id: string; hash: string };
      try { key = d.userKey(user); } catch (e) { d.note(e, name); return unavailable(); }
      // Your user() must give back the person the grant names: never somebody else.
      if (key.id !== g.sub) { d.note(new Error('grants.user gave back a user whose id is not the grant\'s sub.'), name); return grantRefusal('grant_invalid'); }
      // A grant of a sign-in server you trust, seen here for the first time: listed, so that it can be seen and revoked. Where the list could not
      // be written then (the store failed at that moment, or the list was full), it is tried again at every later use until it is. Until
      // 25 December 2026 it was tried once, and such a permission could work for as long as it lasted without ever being on the customer's page.
      if ((created || unlisted) && !(signer && g.iss === issuer)) {
        const r = await remember({ id: g.jti, user: key.hash, agent: g.agent, verified: g.verified, actions: listedActions, limits: listedLimits, iss: g.iss, exp: ends, iat: Math.floor(Date.now() / 1000), revoked: false }, !created).catch((e: unknown) => { d.note(e, name); return 'failed'; });
        if (r === 'full') d.note(new Error('grants: the list of grants is full, so this one is not listed yet. It can still be revoked by its id.'), name);
        else if (r !== 'failed') await update<Rec>(recordKey(g.jti), ttlTo(ends), missing, (now) => { if (now.s !== 'active' || now.nl !== 1) return 'as it is'; const rest = { ...now }; delete rest.nl; return rest; }).catch((e: unknown) => d.note(e, name));
      }
      return { user, hash: key.hash, name: BY_CLIENT(g.proof) ? ruledName(g.agent, g.clientId) : g.agent, grant: { id: g.jti, agent: g.agent, verified: g.verified || keyed, scope: { actions: g.actions, limits: effective(limits) }, issuer: g.iss, expiresAt: new Date(ends * 1000).toISOString(), ...(own ? { own: true as const } : {}) } };
    },
    async reserve(grant, risk, terms, counted) {
      const l = grant.scope.limits;
      const amount = terms.amountMinor ?? 0;
      if (overLimit(l, risk, terms)) return limitRefusal(grant, terms);
      try {
        let uses = false; // whether it was the number of uses that was reached: for the words only
        const over = (u: { n: number; a: number }) => { uses = l.maxCalls !== undefined && u.n + 1 > l.maxCalls; return uses || (l.maxTotalMinor !== undefined && u.a + amount > l.maxTotalMinor); };
        const refusal = (reason: string): GrantRefusal => (reason === 'grant_limit' ? limitRefusal(grant, terms, uses) : grantRefusal(reason));
        const r = await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), missing, (now) => {
          if (now.s !== 'active') return now.s === 'lost' ? 'grant_invalid' : 'grant_revoked';
          if (now.per === undefined && over(now)) return 'grant_limit';
          return { ...now, n: now.n + 1, a: now.a + amount };
        });
        if (typeof r === 'string') return refusal(r);
        if (r.per === undefined || r.u === undefined) return null;
        const at = Math.floor(Date.now() / 1000), per = r.per;
        const all = await update<Used>(usedKey(r.u), per + DAY, { n: 0, a: 0, e: 0 }, (was) => {
          const now: Used = was.e <= at ? { n: 0, a: 0, e: at + per } : was;
          // Amounts of another currency are not added up with these.
          if (l.currency !== undefined && now.c !== l.currency) { now.a = 0; now.c = l.currency; }
          return over(now) ? 'grant_limit' : { ...now, n: now.n + 1, a: now.a + amount };
        });
        if (typeof all !== 'string') { if (counted) counted.period = all.e; return null; }
        await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), missing, (now) => (now.s === 'active' ? { ...now, n: Math.max(0, now.n - 1), a: Math.max(0, now.a - amount) } : 'gone'));
        return refusal(all);
      } catch (e) { d.note(e, 'grants'); return unavailable(); }
    },
    async still(grant) {
      try {
        if (!(await on())) return grantRefusal('grants_off');
        const r = await recordOf(grant.id);
        if (r === null || r.s !== 'active') return grantRefusal(r?.s === 'revoked' ? 'grant_revoked' : 'grant_invalid');
        // Its end may have come while the request was on its way: the record is kept a while longer than the permission lasts, and said "active"
        // through all of that. A request that came in before the end and was held up (your rules, the owner, a slow store) was carried out after
        // it, up to two minutes later for a read (found by the seventeenth reader on 25 December 2026). Judged as where the request came in:
        // by this server's own clock for a permission it issued itself, with the allowed difference for a sign-in server's.
        const end = r.e ?? Date.parse(grant.expiresAt) / 1000;
        return Date.now() / 1000 > end + (signer && grant.issuer === issuer ? 0 : skew) ? grantRefusal('grant_expired') : null;
      } catch (e) { d.note(e, 'grants'); return unavailable(); }
    },
    async noted(grant, action, reference, certain) {
      const line = [Math.floor(Date.now() / 1000), action, reference === null || reference === undefined ? null : String(reference).slice(0, 60), certain ? 1 : 0] as [number, string, string | null, 0 | 1];
      // The same change with the same number is listed once, however often it is heard of (a request that your own records settle is heard of again).
      const added = (now: Rec): Rec => (line[2] !== null && (now.h ?? []).some((x) => x[1] === line[1] && x[2] === line[2] && x[3] === line[3]) ? now : { ...now, h: [...(now.h ?? []), line].slice(-10) });
      try {
        const r = await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), missing, (now) => (now.s === 'active' ? added(now) : 'gone'));
        // Stopped while this was being carried out: it was carried out all the same, and the customer's page must show it. The record stays withdrawn,
        // and is kept as long as a withdrawal is.
        if (r === 'gone') await update<Rec>(recordKey(grant.id), stoppedFor, missing, (now) => (now.s === 'revoked' ? added(now) : 'gone'));
      } catch (e) { d.note(e, 'grants'); }
    },
    async release(grant, terms) {
      const amount = terms.amountMinor ?? 0;
      const less = <T extends { n: number; a: number }>(now: T): T => ({ ...now, n: Math.max(0, now.n - 1), a: Math.max(0, now.a - amount) });
      try {
        let rec: Rec | null = null;
        // One that was withdrawn meanwhile is left as it is: writing it again would shorten how long it is remembered.
        await update<Rec>(recordKey(grant.id), ttlTo(Date.parse(grant.expiresAt) / 1000), missing, (now) => { rec = now; return now.s === 'active' ? less(now) : 'gone'; });
        const { u, per } = (rec ?? {}) as Partial<Rec>;
        // An agent's own account: only into the period the use was counted in. That period over, or not known, nothing is given back.
        if (u !== undefined && per !== undefined) await update<Used>(usedKey(u), per + DAY, { n: 0, a: 0, e: 0 }, (was) => (terms.period !== undefined && was.e === terms.period ? less(was) : 'gone'));
      }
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
