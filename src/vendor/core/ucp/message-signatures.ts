/**
 * UCP message signatures (Message Signatures page of the UCP specification): RFC 9421 HTTP Message Signatures with ES256 keys (ECDSA P-256,
 * SHA-256, raw r||s signatures as RFC 9421 section 3.3.1 requires, never DER) and RFC 9530 Content-Digest (sha-256) over the raw body bytes.
 * Node's crypto does the arithmetic; no cryptography is invented here. No imports but node:crypto, so that HereWide Actions (the public
 * package) signs order webhooks with this same code. The gateway's keys are kept by signing.ts.
 */
import { createHash, createPublicKey, sign as nodeSign, verify as nodeVerify, type KeyObject } from 'node:crypto';

/** The components an order webhook signature covers (order capability, Order Event Webhook). */
export const WEBHOOK_COMPONENTS = ['@method', '@authority', '@path', 'ucp-agent', 'webhook-id', 'webhook-timestamp', 'content-digest', 'content-type'];

export function publicKeyFromJwk(jwk: { kty?: unknown; crv?: unknown; x?: unknown; y?: unknown }): KeyObject | null {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return null;
  try {
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  } catch {
    return null;
  }
}

/** RFC 9530 Content-Digest with sha-256 over the raw bytes. */
export function contentDigest(body: string | Buffer): string {
  return `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
}

/** SHA-256 of a raw body, for the idempotency store. */
export function bodyHash(body: string | Buffer): Buffer {
  return createHash('sha256').update(body).digest();
}

export interface SignatureTarget {
  method: string;
  url: URL;
  /** Lower-case header names to values. */
  headers: Record<string, string>;
}

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function componentValue(name: string, t: SignatureTarget): string | null {
  switch (name) {
    case '@method': return t.method.toUpperCase();
    case '@authority': return t.url.host.toLowerCase();
    case '@path': return t.url.pathname || '/';
    case '@query': return t.url.search || '?';
    default: {
      const v = t.headers[name];
      return v === undefined ? null : v.trim();
    }
  }
}

/** The RFC 9421 signature base for the given components and the serialised signature parameters. */
export function signatureBase(components: string[], params: string, t: SignatureTarget): string {
  const lines: string[] = [];
  for (const c of components) {
    const v = componentValue(c, t);
    if (v === null) throw new Error(`missing component ${c}`);
    lines.push(`${quote(c)}: ${v}`);
  }
  lines.push(`"@signature-params": ${params}`);
  return lines.join('\n');
}

/** Sign a message: returns the Signature-Input and Signature header values (label sig1). */
export function signMessage(t: SignatureTarget, components: string[], kid: string, key: KeyObject, created = Math.floor(Date.now() / 1000)): { signatureInput: string; signature: string } {
  const params = `(${components.map(quote).join(' ')});created=${created};keyid=${quote(kid)}`;
  const base = signatureBase(components, params, t);
  const sig = nodeSign('sha256', Buffer.from(base, 'utf8'), { key, dsaEncoding: 'ieee-p1363' });
  return { signatureInput: `sig1=${params}`, signature: `sig1=:${sig.toString('base64')}:` };
}

export type VerifyOutcome = { ok: true; keyid: string; components: string[] } | { ok: false; code: 'signature_missing' | 'signature_invalid' | 'key_not_found' | 'digest_mismatch' | 'algorithm_unsupported' };

/** Parse `sig1=("a" "b");created=1;keyid="k"` into its label, components and parameters. */
export function parseSignatureInput(value: string): { label: string; components: string[]; params: string; keyid: string | null } | null {
  const m = /^\s*([a-z][a-z0-9_-]*)=(\(([^)]*)\)((?:;[a-z][a-z0-9_-]*=(?:"[^"]*"|[0-9]+))*))\s*$/i.exec(value);
  if (!m) return null;
  const components = [...m[3]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
  const keyid = /;keyid="([^"]*)"/.exec(m[4] ?? '')?.[1] ?? null;
  const alg = /;alg="([^"]*)"/.exec(m[4] ?? '')?.[1];
  if (alg && alg !== 'ecdsa-p256-sha256') return { label: m[1]!, components, params: m[2]!, keyid: null };
  return { label: m[1]!, components, params: m[2]!, keyid };
}

/**
 * Verify a signed message (a webhook we sent, in tests; or a platform's signed request) against a JWK set.
 * The Content-Digest, when covered, must match the raw body.
 */
export interface VerifyPolicy {
  /** Components the signature must cover (security review CSR-05): without this, a signature over the digest alone verifies on any method, host or path. */
  requiredComponents?: readonly string[];
  /** The signature's `created` parameter must be present and within this many seconds of now, either way. */
  maxAgeSeconds?: number;
  nowSeconds?: number;
}

export function verifyMessage(t: SignatureTarget, rawBody: string | Buffer | null, keys: Array<Record<string, unknown>>, policy: VerifyPolicy = {}): VerifyOutcome {
  const input = t.headers['signature-input'];
  const sigHeader = t.headers['signature'];
  if (!input || !sigHeader) return { ok: false, code: 'signature_missing' };
  const parsed = parseSignatureInput(input);
  if (!parsed) return { ok: false, code: 'signature_invalid' };
  if (policy.requiredComponents?.some((c) => !parsed.components.includes(c))) return { ok: false, code: 'signature_invalid' };
  if (policy.maxAgeSeconds !== undefined) {
    const created = Number(/;created=([0-9]{1,12})(?:;|$)/.exec(parsed.params)?.[1] ?? NaN);
    const now = policy.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(created) || Math.abs(now - created) > policy.maxAgeSeconds) return { ok: false, code: 'signature_invalid' };
  }
  if (!parsed.keyid) return { ok: false, code: 'algorithm_unsupported' };
  const jwk = keys.find((k) => k.kid === parsed.keyid);
  if (!jwk) return { ok: false, code: 'key_not_found' };
  const pub = publicKeyFromJwk(jwk);
  if (!pub) return { ok: false, code: 'algorithm_unsupported' };
  if (rawBody !== null && rawBody.length > 0) {
    if (!parsed.components.includes('content-digest')) return { ok: false, code: 'signature_invalid' };
    if (t.headers['content-digest'] !== contentDigest(rawBody)) return { ok: false, code: 'digest_mismatch' };
  }
  const m = new RegExp(`^\\s*${parsed.label}=:([A-Za-z0-9+/=]+):\\s*$`).exec(sigHeader);
  if (!m) return { ok: false, code: 'signature_invalid' };
  let base: string;
  try {
    base = signatureBase(parsed.components, parsed.params, t);
  } catch {
    return { ok: false, code: 'signature_invalid' };
  }
  const sig = Buffer.from(m[1]!, 'base64');
  if (sig.length !== 64) return { ok: false, code: 'signature_invalid' };
  const ok = nodeVerify('sha256', Buffer.from(base, 'utf8'), { key: pub, dsaEncoding: 'ieee-p1363' }, sig);
  return ok ? { ok: true, keyid: parsed.keyid, components: parsed.components } : { ok: false, code: 'signature_invalid' };
}

/**
 * The `profile` member of an RFC 8941 Dictionary header such as UCP-Agent: `profile="https://..."`.
 * Returns null when the header is absent or not a dictionary with a quoted-string profile.
 */
export function profileFromDictionary(header: string | null | undefined): string | null {
  if (!header || header.length > 2048) return null;
  // Members are separated by commas outside quoted strings; keys are lower-case tokens.
  let i = 0;
  const s = header;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const keyMatch = /^[a-z*][a-z0-9_.*-]*/.exec(s.slice(i));
    if (!keyMatch) return null;
    const key = keyMatch[0];
    i += key.length;
    let value: string | null = null;
    if (s[i] === '=') {
      i++;
      if (s[i] === '"') {
        i++;
        let v = '';
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\') { i++; if (s[i] !== '"' && s[i] !== '\\') return null; }
          if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) > 0x7e) return null;
          v += s[i];
          i++;
        }
        if (s[i] !== '"') return null;
        i++;
        value = v;
      } else {
        const tok = /^[^,;]*/.exec(s.slice(i))![0];
        i += tok.length;
      }
    }
    // Parameters of the member are ignored.
    while (s[i] === ';') {
      const p = /^;[^,;]*/.exec(s.slice(i))![0];
      i += p.length;
    }
    if (key === 'profile') return value;
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i < s.length) {
      if (s[i] !== ',') return null;
      i++;
    }
  }
  return null;
}
