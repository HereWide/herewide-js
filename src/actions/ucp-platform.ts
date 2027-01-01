/**
 * The platform side of UCP for actions.ucp(): reading a platform's profile (overview, "Negotiation Protocol" and "Request-Time Validation") and
 * signing order webhooks (order capability, "Order Event Webhook"; Message Signatures). Kept apart from ucp.ts so that each part is small.
 *
 * A platform's profile is fetched only from the platforms you list in `platforms`, never from an address a request brings along: the UCP-Agent
 * header names a URL, and a business that fetched any URL it is given could be made to reach its own private network. https only; plain http only
 * for a loopback host you listed yourself (a local test platform). No redirects, 5 seconds, 256 KiB, kept for 5 minutes.
 */
import { createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { contentDigest, signMessage, WEBHOOK_COMPONENTS } from '../vendor/core/ucp/message-signatures';
import { quiet } from './quiet';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What negotiation needs from a platform's profile. */
export interface PlatformProfile {
  url: string;
  version: string;
  /** Capability name: the versions the platform declares, and the first config given. */
  capabilities: Map<string, { versions: string[]; config: Json | null }>;
  /** Where the platform takes order webhooks (its dev.ucp.shopping.order config), when it gives one. */
  webhookUrl: string | null;
}

/** A platform you accept: by host name (its profile is fetched), or with its profile given here (nothing is fetched). */
export type UcpPlatform = string | { host: string; profile: unknown };

export class NegotiationFailure extends Error {
  constructor(readonly status: number, readonly code: 'invalid_profile_url' | 'profile_unreachable' | 'profile_malformed' | 'version_unsupported', message: string) { super(message); this.name = 'NegotiationFailure'; }
}

const LOOPBACK = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost');
const CACHE_MS = 5 * 60_000;
const MOST_BYTES = 256 * 1024;

/** The profile URL in a UCP-Agent header (an RFC 8941 dictionary: profile="https://..."), or null. */
export function profileUrlOf(header: string | null): string | null {
  return /(?:^|[,;\s])profile="([^"\\]{1,500})"/.exec(header ?? '')?.[1] ?? null;
}

/** A platform's profile, the parts negotiation reads. Throws NegotiationFailure (profile_malformed) when it is not one. */
export function parsePlatformProfile(url: string, doc: unknown): PlatformProfile {
  const bad = (m: string) => new NegotiationFailure(422, 'profile_malformed', m);
  if (!isObj(doc) || !isObj(doc.ucp)) throw bad('The platform profile is not a UCP profile (no ucp object).');
  const ucp = doc.ucp;
  if (typeof ucp.version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ucp.version)) throw bad('The platform profile has no valid ucp.version.');
  const capabilities: PlatformProfile['capabilities'] = new Map();
  if (ucp.capabilities !== undefined) {
    if (!isObj(ucp.capabilities)) throw bad('ucp.capabilities must be an object of arrays.');
    for (const [name, entries] of Object.entries(ucp.capabilities)) {
      if (!Array.isArray(entries)) throw bad(`ucp.capabilities["${name.slice(0, 80)}"] must be an array.`);
      const versions: string[] = [];
      let config: Json | null = null;
      for (const e of entries) {
        if (!isObj(e) || typeof e.version !== 'string') throw bad(`ucp.capabilities["${name.slice(0, 80)}"] has an entry without a version.`);
        versions.push(e.version);
        if (isObj(e.config) && !config) config = e.config;
      }
      capabilities.set(name, { versions, config });
    }
  }
  const hook = capabilities.get('dev.ucp.shopping.order')?.config?.webhook_url;
  let webhookUrl: string | null = null;
  if (typeof hook === 'string' && hook.length <= 500) { try { const u = new URL(hook); if (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK(u.hostname))) webhookUrl = u.href; } catch { webhookUrl = null; } }
  return { url, version: ucp.version, capabilities, webhookUrl };
}

/**
 * Reads the profile the request names, for a platform you listed. null: no profile named, or a platform you did not list (then nothing is
 * fetched and the request is answered at the version of the endpoint it came to). Throws NegotiationFailure when a listed platform's profile
 * cannot be read.
 */
export function platformReader(platforms: readonly UcpPlatform[] = [], get: typeof fetch = fetch): (ucpAgent: string | null) => Promise<PlatformProfile | null> {
  const listed = new Map<string, unknown>();
  for (const p of platforms) {
    const host = typeof p === 'string' ? p : p?.host;
    if (typeof host !== 'string' || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) || host.length > 253) throw new Error(`ucp: platforms lists host names, such as 'platform.example': ${String(host)}`);
    listed.set(host.toLowerCase(), typeof p === 'string' ? null : p.profile);
  }
  const cache = new Map<string, { at: number; profile: PlatformProfile }>();
  return async (header) => {
    const raw = profileUrlOf(header);
    if (!raw || listed.size === 0) return null;
    let url: URL;
    try { url = new URL(raw); } catch { return null; }
    const host = listed.has(url.host.toLowerCase()) ? url.host.toLowerCase() : listed.has(url.hostname.toLowerCase()) ? url.hostname.toLowerCase() : null;
    if (host === null) return null; // not a platform you listed: nothing is fetched
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK(url.hostname))) throw new NegotiationFailure(400, 'invalid_profile_url', 'The profile URL in UCP-Agent must use https.');
    if (url.username || url.password || url.hash) throw new NegotiationFailure(400, 'invalid_profile_url', 'The profile URL must not carry credentials or a fragment.');
    const given = listed.get(host);
    if (given !== null && given !== undefined) return parsePlatformProfile(url.href, given);
    const hit = cache.get(url.href);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.profile;
    let text: string;
    try {
      const res = await get(url.href, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new NegotiationFailure(424, 'profile_unreachable', `The platform profile answered HTTP ${res.status}.`);
      if (Number(res.headers.get('content-length') ?? 0) > MOST_BYTES) throw new NegotiationFailure(422, 'profile_malformed', 'The platform profile is too large.');
      text = await res.text();
    } catch (e) {
      if (e instanceof NegotiationFailure) throw e;
      throw new NegotiationFailure(424, 'profile_unreachable', 'The platform profile could not be fetched.');
    }
    if (text.length > MOST_BYTES) throw new NegotiationFailure(422, 'profile_malformed', 'The platform profile is too large.');
    let doc: unknown;
    try { doc = JSON.parse(text); } catch { throw new NegotiationFailure(422, 'profile_malformed', 'The platform profile is not JSON.'); }
    const profile = parsePlatformProfile(url.href, doc);
    if (cache.size > 100) cache.clear();
    cache.set(url.href, { at: Date.now(), profile });
    return profile;
  };
}

/** The capabilities both sides have at this version (exact version equality), then extensions whose parent did not survive are dropped. */
export function intersect(offered: readonly string[], platform: PlatformProfile, version: string, parents: Record<string, readonly string[]>): string[] {
  let active = offered.filter((name) => platform.capabilities.get(name)?.versions.includes(version));
  for (;;) {
    const next = active.filter((name) => !parents[name] || parents[name]!.some((p) => active.includes(p)));
    if (next.length === active.length) return next;
    active = next;
  }
}

/* ------------------------------------------------------------------ signing */

/** Your UCP signing key: an EC P-256 private JWK with a kid. Its public half is published in your profile (keys[]). */
export interface UcpSigningKey { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string; kid: string }
export interface PublicSigningJwk { kty: 'EC'; crv: 'P-256'; x: string; y: string; kid: string; alg: 'ES256'; use: 'sig' }

/** Checks a signing key at start-up. Its private part is kept in a KeyObject, never in the profile, a response or a log. */
export function signingKeyFrom(k: UcpSigningKey): { key: KeyObject; kid: string; publicJwk: PublicSigningJwk } {
  if (!isObj(k) || k.kty !== 'EC' || k.crv !== 'P-256' || typeof k.d !== 'string' || typeof k.kid !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(k.kid)) throw new Error('ucp: orders.signingKey is an EC P-256 private JWK (kty EC, crv P-256, x, y, d) with a kid of letters, digits, _ . : -.');
  let key: KeyObject;
  try { key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y, d: k.d }, format: 'jwk' }); } catch { throw new Error('ucp: orders.signingKey is not a valid EC P-256 private key.'); }
  const pub = createPublicKey(key).export({ format: 'jwk' }) as { x: string; y: string };
  if (pub.x !== k.x || pub.y !== k.y) throw new Error('ucp: orders.signingKey: x and y do not belong to d.');
  // Node.js 22 keeps the x and y it is given and does not compare them with d: for a d that is not theirs the line above does not fail there (found
  // by the tests on Node.js 22, 1 January 2027). What d signs must be accepted by x and y alone: otherwise whoever checks a webhook with the
  // published key refuses every one.
  let fits = false;
  try { const probe = Buffer.from('herewide: signing key check'); fits = verify('sha256', probe, createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, format: 'jwk' }), sign('sha256', probe, key)); } catch { /* x and y are not a point of the curve */ }
  if (!fits) throw new Error('ucp: orders.signingKey: x and y do not belong to d.');
  return { key, kid: k.kid, publicJwk: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y, kid: k.kid, alg: 'ES256', use: 'sig' } };
}

export interface SignedWebhook { url: string; headers: Record<string, string>; body: string; id: string }

/**
 * An order webhook: the full order, signed by your key (RFC 9421, ES256) over the components the order capability names, with Content-Digest
 * (RFC 9530), Webhook-Id and Webhook-Timestamp (Standard Webhooks, the same on every retry) and UCP-Agent naming your profile.
 */
export function signWebhook(url: string, body: unknown, profileUrl: string, signing: { key: KeyObject; kid: string }, id = `wh_${randomBytes(18).toString('base64url')}`, timestamp = Math.floor(Date.now() / 1000)): SignedWebhook {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'ucp-agent': `profile="${profileUrl}"`, 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'content-digest': contentDigest(raw) };
  const s = signMessage({ method: 'POST', url: new URL(url), headers }, WEBHOOK_COMPONENTS, signing.kid, signing.key, timestamp);
  return { url, headers: { ...headers, 'signature-input': s.signatureInput, signature: s.signature }, body: raw, id };
}

/** Retries after the first attempt. In this process only: a delivery still being retried when it stops is not sent again. */
export const WEBHOOK_RETRIES_MS = [1000, 5000, 30_000];

/** Sends a signed webhook, then retries any answer that is not 2xx. Never throws. */
export function deliver(w: SignedWebhook, get: typeof fetch, told: (r: { webhookId: string; status: 'delivered' | 'failed'; attempts: number }) => void, retries: readonly number[] = WEBHOOK_RETRIES_MS): Promise<void> {
  return new Promise((done) => {
    const attempt = async (n: number): Promise<void> => {
      let ok = false;
      try { const r = await get(w.url, { method: 'POST', headers: w.headers, body: w.body, redirect: 'error', signal: AbortSignal.timeout(8000) }); ok = r.status >= 200 && r.status < 300; } catch { ok = false; }
      if (ok) { try { quiet(told({ webhookId: w.id, status: 'delivered', attempts: n + 1 })); } catch { /* the listener's own problem */ } done(); return; }
      if (n >= retries.length) { try { quiet(told({ webhookId: w.id, status: 'failed', attempts: n + 1 })); } catch { /* the listener's own problem */ } done(); return; }
      const t = setTimeout(() => void attempt(n + 1), retries[n]);
      (t as { unref?: () => void }).unref?.();
    };
    void attempt(0);
  });
}
