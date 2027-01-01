/**
 * Who is really calling. An agent's name is whatever it writes; a signature is proof. This checks the one standard there is for it: HTTP Message Signatures
 * (RFC 9421) as the IETF working group "webbotauth" profiles them (draft-ietf-webbotauth-httpsig-protocol-01, October 2026), where an agent signs its requests and
 * publishes its public keys at https://{agent}/.well-known/http-message-signatures-directory. Both forms of Signature-Agent are read: today's dictionary and the
 * older plain string. Ed25519 only. Node's crypto does the arithmetic. Tested with the draft's own test vectors.
 *
 *   actions.http('/api/actions', { agents: verifySignatures({ hosts: ['cabins.example'], trust: ['chatgpt.com'] }) })
 *
 * What it proves: the request was signed, for this website and not long ago, by somebody who holds a key that the named operator publishes. What it does not prove:
 * which person is behind it, or that the order is what that person wants. A signature that covers only the host (the least the draft asks for) can be used again
 * for other requests to the same host until it expires, by anybody who gets hold of it; the connection is encrypted, so that is your own server, its logs and proxies.
 *
 * Keys are fetched only from the operators in `trust`, never from an address a request brings along.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { quiet } from './quiet';

/**
 * Proves who is calling, or answers null. Anything of yours that proves it fits here too: an OAuth client, a key you issued, a client certificate.
 * Throw when it cannot be told right now (your key server is away): nothing that changes something runs then. Answering null instead would make the same agent somebody
 * else for a moment, and its repeat another order.
 */
export type AgentVerifier = (request: Request) => { name: string } | null | Promise<{ name: string } | null>;
export interface Jwk { kty?: unknown; crv?: unknown; x?: unknown; kid?: unknown; nbf?: unknown; exp?: unknown }
export interface SignatureOptions {
  /** The host names your website is reached by, such as ['cabins.example']. A signature made for any other host proves nothing here. */
  hosts: string[];
  /** The operators you accept, by host name. With `keys`, only those keys count and nothing is fetched. */
  trust: Array<string | { name: string; keys: Jwk[] }>;
  /** The oldest signature accepted, in seconds. Default 3600. */
  maxAgeSeconds?: number;
  /** Told why a signature was not accepted, for your log. */
  onReject?: (why: string) => void;
  fetch?: typeof fetch;
}

/** The request says that an operator you trust signed it, and that does not hold (any more). It is sent back to be signed again, never taken for an unsigned one: the same agent would otherwise be two. */
export class BadSignature extends Error { constructor(why: string) { super(why); this.name = 'BadSignature'; } }

const DIRECTORY = '/.well-known/http-message-signatures-directory';
/** The example key printed in RFC 9421: everybody has its private half. */
const EXAMPLE_KEY = 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U';
const MOST_BODY = 256 * 1024;

export const thumbprint = (x: string): string => createHash('sha256').update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`).digest('base64url');

/** The members of a structured-field dictionary, each as it was written. Null when it is not one. */
export function dictionary(v: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let start = 0, quote = false, depth = 0;
  const add = (end: number): boolean => { const m = /^\s*([a-z*][a-z0-9_.*-]*)=(.+?)\s*$/s.exec(v.slice(start, end)); if (!m) return false; out.set(m[1]!, m[2]!); return true; };
  for (let i = 0; i < v.length; i += 1) {
    const c = v[i];
    if (quote) { if (c === '\\') i += 1; else if (c === '"') quote = false; } else if (c === '"') quote = true; else if (c === '(') depth += 1; else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) { if (!add(i)) return null; start = i + 1; }
  }
  return !quote && depth === 0 && add(v.length) ? out : null;
}

interface Covered { name: string; key: string | null }
interface Input { covered: Covered[]; raw: string; params: Map<string, string | number> }
/** `("@authority" "signature-agent";key="sig1");created=1;keyid="…"`. Null for anything this does not understand: never a guess. */
export function signatureInput(raw: string): Input | null {
  const m = /^\(([^()]*)\)((?:;[a-z*][a-z0-9_.*-]*=(?:"[^"\\]*"|-?\d{1,15}))*)$/.exec(raw);
  if (!m) return null;
  const covered: Covered[] = [];
  for (const part of m[1]!.split(' ').filter(Boolean)) {
    const c = /^"([a-z0-9@-]+)"(?:;key="([^"\\]+)")?$/.exec(part);
    if (!c) return null;
    covered.push({ name: c[1]!, key: c[2] ?? null });
  }
  if (new Set(covered.map((c) => `${c.name}|${c.key}`)).size !== covered.length) return null;
  const params = new Map<string, string | number>();
  for (const p of m[2]!.matchAll(/;([a-z*][a-z0-9_.*-]*)=(?:"([^"\\]*)"|(-?\d{1,15}))/g)) { if (params.has(p[1]!)) return null; params.set(p[1]!, p[2] ?? Number(p[3])); }
  return { covered, raw, params };
}

/** The text that was signed, for one of your hosts. Null when it covers something this cannot read. */
function base(r: Request, i: Input, host: string, agents: Map<string, string> | null): string | null {
  const u = new URL(r.url);
  const lines: string[] = [];
  for (const c of i.covered) {
    let v: string | null;
    if (c.key !== null) v = c.name === 'signature-agent' ? agents?.get(c.key) ?? null : dictionary(r.headers.get(c.name) ?? '')?.get(c.key) ?? null;
    else switch (c.name) {
      case '@method': v = r.method.toUpperCase(); break;
      case '@authority': v = host; break;
      case '@path': v = u.pathname || '/'; break;
      case '@query': v = u.search || '?'; break;
      case '@target-uri': v = `https://${host}${u.pathname}${u.search}`; break;
      default: v = c.name.startsWith('@') ? null : r.headers.get(c.name)?.trim() ?? null;
    }
    if (v === null) return null;
    lines.push(`"${c.name}"${c.key === null ? '' : `;key="${c.key}"`}: ${v}`);
  }
  return [...lines, `"@signature-params": ${i.raw}`].join('\n');
}

async function bodyMatches(r: Request): Promise<boolean> {
  const want = /(?:^|,)\s*sha-256=:([A-Za-z0-9+/=]+):/.exec(r.headers.get('content-digest') ?? '')?.[1];
  if (!want || Number(r.headers.get('content-length') ?? 0) > MOST_BODY) return false;
  const h = createHash('sha256'); let size = 0;
  const reader = r.clone().body?.getReader();
  for (;;) { const x = await reader?.read(); if (!x || x.done) break; size += x.value.byteLength; if (size > MOST_BODY) { void reader!.cancel().catch(() => undefined); return false; } h.update(x.value); }
  return h.digest('base64') === want;
}

interface Key { key: KeyObject; from: number; to: number }
interface Keys { /** When they were last read; 0: never. */ at: number; until: number; byId: Map<string, Key> }
/** Usable keys by their thumbprint. A `kid` that is not the thumbprint is not believed. */
function usable(list: unknown): Map<string, Key> {
  const out = new Map<string, Key>();
  for (const k of (Array.isArray(list) ? list.slice(0, 50) : []) as Jwk[]) {
    if (k?.kty !== 'OKP' || k.crv !== 'Ed25519' || typeof k.x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(k.x)) continue;
    const seconds = (v: unknown) => (typeof v === 'number' ? (v > 1e11 ? v / 1000 : v) : null);
    const id = thumbprint(k.x);
    if (k.kid !== undefined && k.kid !== id) continue;
    try { out.set(id, { key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' }), from: seconds(k.nbf) ?? 0, to: seconds(k.exp) ?? Infinity }); } catch { /* not a key */ }
  }
  return out;
}

export function verifySignatures(o: SignatureOptions): AgentVerifier {
  /** Your onReject is told, and no more: one that fails, at once or later, changes nothing. */
  const reject = (why: string): void => { try { quiet(o.onReject?.(why)); } catch { /* a log that fails changes nothing */ } };
  const host = (h: string) => { const x = h.trim().toLowerCase(); if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(x)) throw new Error(`"${h}" is not a host name, such as cabins.example.`); return x; };
  if (!o.hosts?.length) throw new Error('verifySignatures needs hosts: the names your website is reached by. Without them, a signature made for another website would count here.');
  if (!o.trust?.length) throw new Error('verifySignatures needs trust: the operators you accept, such as chatgpt.com.');
  const hosts = o.hosts.map(host);
  const pinned = new Map<string, Jwk[] | null>(o.trust.map((t) => (typeof t === 'string' ? [host(t), null] : [host(t.name), t.keys])));
  const age = o.maxAgeSeconds ?? 3600;
  const get = o.fetch ?? fetch;
  const cache = new Map<string, Keys>();
  const asking = new Map<string, Promise<void>>();

  async function load(url: string): Promise<void> {
    const now = Date.now();
    try {
      const r = await get(url, { redirect: 'error', signal: AbortSignal.timeout(3000), headers: { accept: 'application/http-message-signatures-directory+json, application/json' } });
      const text = await r.text();
      if (r.status !== 200 || text.length > 65_536) throw new Error(`the key directory answered ${r.status}`);
      const max = Number(/max-age=(\d{1,9})/.exec(r.headers.get('cache-control') ?? '')?.[1] ?? 3600);
      cache.set(url, { at: now, until: now + Math.min(Math.max(max, 300), 86_400) * 1000, byId: usable((JSON.parse(text) as { keys?: unknown }).keys) });
    } catch (e) {
      // A directory that is away for a moment does not take away keys already known: a day at most.
      const was = cache.get(url);
      cache.set(url, was && was.at > now - 86_400_000 ? { ...was, until: now + 60_000 } : { at: 0, until: now + 60_000, byId: new Map() });
      reject(`${url}: ${(e as Error).message}`);
    }
  }
  async function keyOf(name: string, url: string, id: string): Promise<KeyObject | null> {
    const now = Date.now() / 1000;
    const good = (k: Key | undefined): KeyObject | null => (k && k.from <= now + 60 && k.to > now ? k.key : null);
    const fixed = pinned.get(name);
    if (fixed) return good(usable(fixed).get(id));
    const ask = async () => { const p = asking.get(url) ?? load(url).finally(() => asking.delete(url)); asking.set(url, p); await p; };
    const have = cache.get(url);
    // A key not seen before may be a new one: asked for again, at most once a minute.
    if (!have || have.until < Date.now() || (!have.byId.has(id) && have.at > 0 && have.at < Date.now() - 60_000)) await ask();
    const got = cache.get(url);
    // Never read: it cannot be told who this is. That is not the same as a key that is not there.
    if (!got || got.at === 0) throw new Error(`The keys of ${name} could not be read just now.`);
    return good(got.byId.get(id));
  }

  return async (r) => {
    const no = (why: string): null => { reject(why); return null; };
    let bad: string | null = null;
    /** From here on the signature names somebody you trust. */
    const broken = (why: string): void => { bad ??= why; reject(why); };
    const [si, sg, sa] = [r.headers.get('signature-input'), r.headers.get('signature'), r.headers.get('signature-agent')?.trim()];
    if (!si || !sg) return null; // not signed: nothing to say about it
    if (!sa) return no('no Signature-Agent');
    if (si.length + sg.length + sa.length > 8192) return no('the signature headers are too long');
    const [inputs, signatures] = [dictionary(si), dictionary(sg)];
    if (!inputs || !signatures || inputs.size > 5) return no('the signature headers cannot be read');
    const legacy = sa.startsWith('"');
    const agents = legacy ? null : dictionary(sa);
    if (!legacy && !agents) return no('Signature-Agent cannot be read');
    for (const [label, raw] of inputs) {
      const i = signatureInput(raw);
      if (!i || i.params.get('tag') !== 'web-bot-auth') continue;
      const named = legacy ? sa : agents!.get(label);
      const address = /^"(https:\/\/[^"\\\s]+)"$/.exec(named ?? '')?.[1];
      if (!address || !URL.canParse(address)) { no('Signature-Agent names no https address for this signature'); continue; }
      const u = new URL(address);
      if (u.username || u.password || !pinned.has(u.host)) { no(`${u.host} is not one of the operators you trust`); continue; }
      // The draft lets a signature name any address for its keys. Only the one place an operator controls as a whole counts here: elsewhere on the same host, others may be able to put a file.
      if (u.pathname !== '/' || u.search || u.hash) { broken('Signature-Agent must be the operator’s address alone, without a path'); continue; }
      if (!i.covered.some((c) => c.name === 'signature-agent' && c.key === (legacy ? null : label)) || !i.covered.some((c) => c.name === '@authority' || c.name === '@target-uri')) { broken('the signature does not cover the host and Signature-Agent'); continue; }
      const [created, expires, keyid, alg] = ['created', 'expires', 'keyid', 'alg'].map((k) => i.params.get(k));
      const now = Date.now() / 1000;
      if (typeof created !== 'number' || typeof expires !== 'number' || typeof keyid !== 'string' || (alg !== undefined && alg !== 'ed25519')) { broken('created, expires or keyid is missing, or the algorithm is not ed25519'); continue; }
      if (created > now + 60 || expires <= now || created < now - age) { broken('the signature is not valid at this time'); continue; }
      if (keyid === EXAMPLE_KEY && !pinned.get(u.host)) { broken('signed with the example key from the standard'); continue; }
      const bytes = /^:([A-Za-z0-9+/]{86}==):$/.exec(signatures.get(label) ?? '')?.[1];
      if (!bytes) { broken('there is no Ed25519 signature under this label'); continue; }
      const key = await keyOf(u.host, `${u.origin}${DIRECTORY}`, keyid);
      if (!key) { broken(`${u.host} publishes no such key`); continue; }
      // Your hosts as signed (never the request's Host header alone). On this machine while you develop, a loopback name you listed without a port
      // (localhost, 127.0.0.1, *.localhost) also counts with the port the request came in on (localhost:3000). A public name never does: another service
      // on another port of the same name is not yours to trust (security review, 22 December 2026); list cabins.example:8443 itself if you serve there.
      const at = (() => { try { return new URL(r.url); } catch { return null; } })();
      const loopback = (h: string) => /^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/.test(h);
      const tried = at?.port && loopback(at.hostname.toLowerCase()) && hosts.includes(at.hostname.toLowerCase()) && !hosts.includes(at.host.toLowerCase()) ? [...hosts, at.host.toLowerCase()] : hosts;
      const made = tried.some((h) => { const b = base(r, i, h, agents); return b !== null && verify(null, Buffer.from(b, 'utf8'), key, Buffer.from(bytes, 'base64')); });
      if (!made) { broken('the signature does not match this request'); continue; }
      if (i.covered.some((c) => c.name === 'content-digest') && !(await bodyMatches(r))) { broken('the body is not the one that was signed'); continue; }
      return { name: u.host };
    }
    if (bad !== null) throw new BadSignature(bad);
    return null;
  };
}

export interface AgentSigning {
  /** Your operator's host name, as you publish it: your keys are at https://{operator}/.well-known/http-message-signatures-directory. */
  operator: string;
  /** Your Ed25519 private key (a KeyObject, or PEM). It never leaves your process. */
  key: KeyObject | string;
  /** How long the signature holds, in seconds. Default 60. */
  lifeSeconds?: number;
}

/**
 * The other side of verifySignatures, for whoever builds an AI agent (and for testing your own site as a verified agent): signs a request the way the web bot
 * auth draft profiles HTTP Message Signatures (RFC 9421), Ed25519, keyid the JWK thumbprint, tag web-bot-auth. It covers the host and the Signature-Agent
 * header (what the draft asks), and also the method, the path and, with a body, its Content-Digest (RFC 9530), so a captured signature cannot be used for
 * another request while it holds. Answers a new Request with the headers added; the original is not changed. A site verifies it only if it trusts your
 * operator and your key.
 *
 *   const signed = await signAgentRequest(new Request('https://cabins.example/api/actions/mcp', { method: 'POST', body }), { operator: 'agent.example', key });
 */
export async function signAgentRequest(request: Request, o: AgentSigning): Promise<Request> {
  const operator = o.operator.trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(operator)) throw new Error(`signAgentRequest: "${o.operator}" is not a host name, such as agent.example.`);
  const key = typeof o.key === 'string' ? createPrivateKey(o.key) : o.key;
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('signAgentRequest: the key is Ed25519 (generateKeyPairSync(\'ed25519\')).');
  const x = String(createPublicKey(key).export({ format: 'jwk' }).x);
  const created = Math.floor(Date.now() / 1000);
  const agent = `"https://${operator}"`;
  const url = new URL(request.url);
  const body = request.body ? Buffer.from(await request.clone().arrayBuffer()) : null;
  const digest = body ? `sha-256=:${createHash('sha256').update(body).digest('base64')}:` : null;
  const covered = ['"@authority"', '"signature-agent";key="a"', '"@method"', '"@path"', ...(digest ? ['"content-digest"'] : [])];
  const value: Record<string, string> = { '"@authority"': url.host, '"signature-agent";key="a"': agent, '"@method"': request.method.toUpperCase(), '"@path"': url.pathname, '"content-digest"': digest ?? '' };
  const params = `(${covered.join(' ')});created=${created};expires=${created + (o.lifeSeconds ?? 60)};keyid="${thumbprint(x)}";tag="web-bot-auth"`;
  const base = [...covered.map((c) => `${c}: ${value[c]}`), `"@signature-params": ${params}`].join('\n');
  const headers = new Headers(request.headers);
  if (digest) headers.set('content-digest', digest);
  headers.set('signature-agent', `a=${agent}`);
  headers.set('signature-input', `a=${params}`);
  headers.set('signature', `a=:${sign(null, Buffer.from(base, 'utf8'), key).toString('base64')}:`);
  return new Request(request, { headers, ...(body ? { body, duplex: 'half' } : {}) } as RequestInit);
}
