/**
 * Compact signed JWTs (RFC 7515) of the two kinds a client with its own key sends: ES256, and PS384 (RSA-PSS). Nothing else is accepted, whatever a header says:
 * an algorithm is taken from the key, and the header has to agree with it (RFC 8725 3.1).
 */
import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';

export type SignedAlg = 'ES256' | 'PS384';
export interface Signed { header: Record<string, unknown>; claims: Record<string, unknown>; data: Buffer; signature: Buffer }
export interface ClientKey { alg: SignedAlg; kid: string | null; key: KeyObject }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const PART = /^[A-Za-z0-9_-]+$/;

/** The parts of a compact JWT, or null for anything else. Nothing in it is true yet. */
export function readSigned(token: string, most = 8192): Signed | null {
  if (token.length > most) return null;
  const p = token.split('.');
  if (p.length !== 3 || !p.every((x) => PART.test(x))) return null;
  try {
    const header: unknown = JSON.parse(Buffer.from(p[0]!, 'base64url').toString('utf8')), claims: unknown = JSON.parse(Buffer.from(p[1]!, 'base64url').toString('utf8'));
    // An extension this does not understand must not be ignored (RFC 7515 4.1.11).
    if (!isObj(header) || !isObj(claims) || header.crit !== undefined) return null;
    return { header, claims, data: Buffer.from(`${p[0]}.${p[1]}`), signature: Buffer.from(p[2]!, 'base64url') };
  } catch { return null; }
}

/** A public key from a JWK: P-256 for ES256, RSA of 2048 bits or more for PS384. Null for anything else, a private key, or a key meant for something else. */
export function clientKey(jwk: unknown): ClientKey | null {
  if (!isObj(jwk) || jwk.d !== undefined || jwk.p !== undefined || jwk.k !== undefined) return null;
  if (jwk.use !== undefined && jwk.use !== 'sig') return null;
  if (jwk.key_ops !== undefined && !(Array.isArray(jwk.key_ops) && jwk.key_ops.includes('verify'))) return null;
  const s = (v: unknown): v is string => typeof v === 'string' && PART.test(v);
  const kid = typeof jwk.kid === 'string' ? jwk.kid : null;
  try {
    if (jwk.kty === 'EC' && jwk.crv === 'P-256' && s(jwk.x) && s(jwk.y) && (jwk.alg === undefined || jwk.alg === 'ES256')) return { alg: 'ES256', kid, key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }) };
    if (jwk.kty === 'RSA' && s(jwk.n) && s(jwk.e) && (jwk.alg === undefined || jwk.alg === 'PS384')) {
      const key = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
      return (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 ? { alg: 'PS384', kid, key } : null;
    }
  } catch { /* not a key */ }
  return null;
}

/** RFC 7638 thumbprint of a P-256 key. */
export const ecThumbprint = (jwk: { x?: unknown; y?: unknown }): string => createHash('sha256').update(JSON.stringify({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y })).digest('base64url');

export function holds(t: Signed, k: ClientKey): boolean {
  if (t.header.alg !== k.alg) return false;
  try {
    return k.alg === 'ES256'
      ? t.signature.byteLength === 64 && verify('sha256', t.data, { key: k.key, dsaEncoding: 'ieee-p1363' }, t.signature)
      : verify('sha384', t.data, { key: k.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 }, t.signature);
  } catch { return false; }
}

/** A person's id as it is kept beside a code, a refresh token or a browser's sign-in: sealed (AES-256-GCM), so that your store holds nobody's id in the clear. */
export function personSeal(key: Buffer): { hide(id: string): string; open(v: string): string | null } {
  const about = Buffer.from('oauth-sub');
  return {
    hide(id) { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(about); const x = Buffer.concat([c.update(id, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), x]).toString('base64url'); },
    open(v) { try { const b = Buffer.from(v, 'base64url'); const c = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)); c.setAAD(about); c.setAuthTag(b.subarray(12, 28)); return Buffer.concat([c.update(b.subarray(28)), c.final()]).toString('utf8'); } catch { return null; } },
  };
}
