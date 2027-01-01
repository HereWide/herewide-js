/**
 * A simulated AI assistant of the Personal Agent Protocol 1.0, written from the published specification and sharing no code with what it tests: its client
 * document and keys, client assertions (ES256 or PS384), delegated keys, a signed Poppy-Session for each request, OAuth with PKCE, and a browser with its own
 * cookies that joins a website. Simulated: no real assistant is involved.
 */
import { constants, createHash, generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from 'node:crypto';

type Json = Record<string, unknown>;
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest('base64url');
const now = () => Math.floor(Date.now() / 1000);
export const thumb = (k: { x?: unknown; y?: unknown }) => sha(JSON.stringify({ crv: 'P-256', kty: 'EC', x: k.x, y: k.y }));
export function signJwt(header: Json, claims: Json, key: KeyObject, alg: 'ES256' | 'PS384' = 'ES256'): string {
  const data = `${b64(JSON.stringify({ alg, ...header }))}.${b64(JSON.stringify(claims))}`;
  const sig = alg === 'ES256' ? sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }) : sign('sha384', Buffer.from(data), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 });
  return `${data}.${b64(sig)}`;
}
const ec = () => { const k = generateKeyPairSync('ec', { namedCurve: 'P-256' }); return { key: k.privateKey, jwk: k.publicKey.export({ format: 'jwk' }) as Json }; };

export type Send = (r: Request) => Promise<Response>;
export interface Tokens { access: string; refresh: string; scope: string }

export class PersonalAgent {
  readonly clientId: string; readonly callback: string;
  readonly main; readonly alg: 'ES256' | 'PS384';
  private mainKey: KeyObject; private mainKid = 'main-1';
  delegated = ec();
  sid = randomBytes(16).toString('base64url');
  sub = `usr_${randomBytes(6).toString('hex')}`;
  constructor(readonly host: string, private o: { issuer: string; send: Send; alg?: 'ES256' | 'PS384' }) {
    this.clientId = `https://${host}/agent.json`; this.callback = `https://${host}/oauth/callback`; this.alg = o.alg ?? 'ES256';
    if (this.alg === 'ES256') { const k = ec(); this.mainKey = k.key; this.main = { ...k.jwk, kid: this.mainKid, use: 'sig', alg: 'ES256' }; } else {
      const k = generateKeyPairSync('rsa', { modulusLength: 2048 }); this.mainKey = k.privateKey; this.main = { ...(k.publicKey.export({ format: 'jwk' }) as Json), kid: this.mainKid, use: 'sig', alg: 'PS384' };
    }
  }
  /** What this assistant publishes on its own domain. */
  documents(over: Json = {}): Record<string, Json> {
    return {
      [this.clientId]: { client_id: this.clientId, client_name: 'Iris', jwks_uri: `https://${this.host}/jwks.json`, redirect_uris: [this.callback, 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'private_key_jwt', ...over },
      [`https://${this.host}/jwks.json`]: { keys: [this.main] },
    };
  }
  assertion(over: Json = {}, header: Json = {}): string {
    return signJwt({ kid: this.mainKid, ...header }, { iss: this.clientId, sub: this.clientId, aud: this.o.issuer, iat: now(), exp: now() + 120, jti: randomUUID(), ...over }, this.mainKey, this.alg);
  }
  delegation(over: Json = {}, header: Json = {}): string {
    return signJwt({ typ: 'poppy-delegation+jwt', kid: this.mainKid, ...header }, { iss: this.clientId, cnf: { jwk: this.delegated.jwk }, iat: now(), exp: now() + 6 * 3600, jti: randomUUID(), ...over }, this.mainKey, this.alg);
  }
  /** The Session header for one request. */
  session(method: string, url: string, token?: string | null, over: { claims?: Json; header?: Json; dlg?: string } = {}): string {
    const u = new URL(url);
    return signJwt({ typ: 'poppy-session+jwt', kid: thumb(this.delegated.jwk), poppy_dlg: over.dlg ?? this.delegation(), ...over.header }, {
      iss: this.clientId, aud: this.o.issuer, sid: this.sid, sub: this.sub, htm: method, htu: `${u.origin}${u.pathname}`, iat: now(), jti: randomUUID(), ...(token ? { ath: sha(token) } : {}), ...over.claims,
    }, this.delegated.key);
  }
  /** One request to the business, as its own HTTP client sends it. */
  call(method: string, url: string, o: { token?: string | null; body?: unknown; headers?: Record<string, string>; session?: string } = {}): Promise<Response> {
    return this.o.send(new Request(url, { method, headers: { 'poppy-session': o.session ?? this.session(method, url, o.token), 'poppy-version': '1.0', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers }, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) }));
  }
  authorizeUrl(endpoint: string, scope: string, over: Record<string, string | null> = {}): { url: string; verifier: string; state: string } {
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(9).toString('base64url');
    const u = new URL(endpoint);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: this.clientId, redirect_uri: this.callback, scope, state, prompt: 'consent', code_challenge: sha(verifier), code_challenge_method: 'S256', ...over })) if (v !== null) u.searchParams.set(k, v);
    return { url: u.toString(), verifier, state };
  }
  async token(endpoint: string, f: Record<string, string>, assertion: string | null = this.assertion(), send: Send = this.o.send): Promise<{ status: number; body: Json }> {
    const r = await send(new Request(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.clientId, ...(assertion ? { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion } : {}), ...f }) }));
    return { status: r.status, body: await r.json().catch(() => ({})) as Json };
  }
}

/** A browser: cookies as RFC 6265 keeps them for one site, forms sent with the headers a browser sends. */
export class Browser {
  jar = new Map<string, string>();
  constructor(private send: Send, readonly origin: string) {}
  async go(path: string, init: { method?: string; form?: Record<string, string>; json?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
    const url = new URL(path, this.origin);
    const method = init.method ?? (init.form || init.json !== undefined ? 'POST' : 'GET');
    const headers = new Headers({ accept: init.json !== undefined ? 'application/json' : 'text/html', 'sec-fetch-site': 'same-origin', ...(method !== 'GET' ? { origin: this.origin } : {}), ...init.headers });
    if (this.jar.size) headers.set('cookie', [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '));
    if (init.json !== undefined) headers.set('content-type', 'application/json');
    const r = await this.send(new Request(url, { method, headers, ...(init.form ? { body: new URLSearchParams(init.form) } : init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) }));
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...at] = c.split(';'); const i = kv!.indexOf('='); const name = kv!.slice(0, i);
      if (name.startsWith('__Host-') && !(at.some((a) => /^\s*secure$/i.test(a)) && at.some((a) => /^\s*path=\/$/i.test(a)) && !at.some((a) => /^\s*domain=/i.test(a)))) throw new Error(`a browser refuses ${c}`);
      if (at.some((a) => /^\s*max-age=0$/i.test(a))) this.jar.delete(name); else this.jar.set(name, kv!.slice(i + 1));
    }
    return r;
  }
}
/** Joins an assistant's browser to its session (section 6): the page, the assistant's own authorisation of its code, the form. */
export async function join(agent: PersonalAgent, browser: Browser, endpoint: string, token?: string | null): Promise<{ authorised: Response; done: Response | null; code: string }> {
  const page = await browser.go(new URL(endpoint).pathname);
  const code = /name="code" value="([^"]+)"/.exec(await page.text())![1]!;
  const authorised = await agent.call('POST', `${endpoint}/authorize`, { token: token ?? null, body: { code } });
  if (authorised.status !== 204) return { authorised, done: null, code };
  return { authorised, done: await browser.go(new URL(endpoint).pathname, { form: { code } }), code };
}
