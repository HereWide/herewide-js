/**
 * A simulated OpenID Connect provider, written from what OpenAI ("Sign in with ChatGPT"), Anthropic ("Sign in with Claude", beta) and AgentMail ("AgentID", for agents) publish, and sharing no code
 * with what it tests. It is as strict as they say they are: exact return addresses, PKCE S256, their own kind of client authentication, a code that works once.
 * Simulated: none of them is involved, and passing here says nothing about their approval.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, unknown>;
export interface Person { sub: string; email?: string; email_verified?: boolean; name?: string; sid?: string; actor_type?: string }
type Kind = 'chatgpt' | 'claude' | 'agentid';
interface Asked { q: URLSearchParams; person: Person }
const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

export class IdentityProvider {
  readonly issuer: string; readonly authorizeUrl: string; readonly tokenUrl: string; readonly jwksUrl: string;
  readonly kind: Kind;
  readonly clientId: string; readonly clientSecret: string;
  readonly redirects: string[] = [];
  /** Who is signed in at the provider in the visitor's browser. Null: they press "Cancel". */
  person: Person | null = null;
  /** Changes an ID token before it is signed (attacks). */
  claims: (c: Json) => Json = (c) => c;
  header: (h: Json) => Json = (h) => h;
  /** What is out of order: 'discovery', 'jwks', 'token'. */
  readonly down = new Set<string>();
  readonly log: Array<{ what: string; params: URLSearchParams }> = [];
  private codes = new Map<string, Asked | 'used'>();
  private keys: { kid: string; alg: 'RS256' | 'ES256'; key: KeyObject; jwk: Json }[] = [];
  constructor(kind: Kind, o: { origin?: string } = {}) {
    this.kind = kind;
    this.issuer = o.origin ?? { chatgpt: 'https://auth.openai.com', claude: 'https://identity.anthropic.com/users', agentid: 'https://auth.agentid.com' }[kind];
    const at = o.origin ?? { chatgpt: 'https://auth.openai.com', claude: 'https://auth.claude.com', agentid: 'https://auth.agentid.com' }[kind];
    this.authorizeUrl = `${at}/${kind === 'chatgpt' ? 'api/accounts/authorize' : 'oauth/authorize'}`; this.tokenUrl = `${at}/${kind === 'chatgpt' ? 'api/accounts/oauth/token' : 'v1/oauth/token'}`;
    this.jwksUrl = kind === 'chatgpt' ? `${o.origin ?? 'https://auth.openai.com'}/.well-known/jwks.json` : `${this.issuer}/jwks.json`;
    // Characters that a client has to form-encode before HTTP Basic (RFC 6749 2.3.1).
    this.clientId = { chatgpt: 'oaiapp_test', claude: 'clid_test', agentid: 'agentid_test' }[kind]; this.clientSecret = `s+cret/${randomBytes(6).toString('hex')}:%`;
    this.newKey();
  }
  newKey(): void {
    const alg = this.kind === 'chatgpt' ? 'RS256' : 'ES256', kid = `k-${randomBytes(4).toString('hex')}`;
    const k = alg === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.keys = [{ kid, alg, key: k.privateKey, jwk: { ...(k.publicKey.export({ format: 'jwk' }) as Json), kid, alg, use: 'sig' } }];
  }
  jwt(header: Json, claims: Json, key: KeyObject = this.keys[0]!.key): string {
    const h = this.header({ alg: this.keys[0]!.alg, kid: this.keys[0]!.kid, typ: 'JWT', ...header });
    const data = `${b64(JSON.stringify(h))}.${b64(JSON.stringify(claims))}`;
    const s = this.keys[0]!.alg === 'RS256' ? sign('sha256', Buffer.from(data), key) : sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
    return `${data}.${b64(s)}`;
  }
  /** A security notice, as OpenAI describes it. */
  notice(about: { sub?: string; sid?: string }, over: Json = {}, header: Json = {}): string {
    return this.jwt({ typ: 'logout+jwt', ...header }, { iss: this.issuer, aud: this.clientId, iat: now(), exp: now() + 120, jti: randomBytes(12).toString('hex'), events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...about, ...over });
  }
  /** The page at the provider, where the person agrees: where the browser goes next. */
  authorize(url: string): string {
    const q = new URL(url).searchParams;
    this.log.push({ what: 'authorize', params: q });
    for (const k of ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method']) if (q.getAll(k).length !== 1) throw new Error(`the provider was not given one ${k}`);
    if (q.get('client_id') !== this.clientId) throw new Error('unknown client');
    if (!this.redirects.includes(q.get('redirect_uri')!)) throw new Error(`not a registered return address: ${q.get('redirect_uri')}`);
    if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge')!) || !q.get('scope')!.split(' ').includes('openid')) throw new Error('not a sign-in request');
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('state', q.get('state')!); back.searchParams.set('iss', this.issuer);
    if (!this.person) back.searchParams.set('error', 'access_denied');
    else { const code = randomBytes(24).toString('base64url'); this.codes.set(code, { q, person: this.person }); back.searchParams.set('code', code); }
    return back.toString();
  }
  private token(headers: Headers, p: URLSearchParams): Response {
    this.log.push({ what: 'token', params: p });
    const no = (error: string, status = 400) => Response.json({ error }, { status });
    if (this.kind === 'chatgpt') {
      const m = /^Basic (.+)$/.exec(headers.get('authorization') ?? ''), [id, secret] = m ? Buffer.from(m[1]!, 'base64').toString().split(':').map((x) => decodeURIComponent(x.replace(/\+/g, ' '))) : [];
      if (id !== this.clientId || secret !== this.clientSecret || p.has('client_secret')) return no('invalid_client', 401);
    } else if (this.kind === 'agentid') {
      // A public client: PKCE and nothing else.
      if (headers.has('authorization') || p.has('client_secret') || p.get('client_id') !== this.clientId) return no('invalid_client', 401);
    } else if (headers.has('authorization') || p.get('client_id') !== this.clientId || p.get('client_secret') !== this.clientSecret) return no('invalid_client', 401);
    const code = p.get('code') ?? '', got = this.codes.get(code);
    if (p.get('grant_type') !== 'authorization_code' || !got || got === 'used') return no('invalid_grant');
    this.codes.set(code, 'used');
    if (p.get('redirect_uri') !== got.q.get('redirect_uri') || createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') !== got.q.get('code_challenge')) return no('invalid_grant');
    const claims = this.claims({ iss: this.issuer, aud: this.clientId, iat: now(), exp: now() + 600, nonce: got.q.get('nonce'), ...got.person });
    return Response.json({ access_token: 'not-used', token_type: 'Bearer', expires_in: 600, id_token: this.jwt({}, claims) });
  }
  /** What the business's server asks. Null: not this provider's address. */
  async answer(url: string, init: { method?: string; headers?: ConstructorParameters<typeof Headers>[0]; body?: unknown } = {}): Promise<Response | null> {
    const u = url.split('?')[0]!;
    if (u === `${this.issuer}/.well-known/openid-configuration`) return this.down.has('discovery') ? new Response('no', { status: 502 }) : Response.json({ issuer: this.issuer, authorization_endpoint: this.authorizeUrl, token_endpoint: this.tokenUrl, jwks_uri: this.jwksUrl, authorization_response_iss_parameter_supported: true, code_challenge_methods_supported: ['S256'] });
    if (u === this.jwksUrl) return this.down.has('jwks') ? new Response('no', { status: 502 }) : Response.json({ keys: this.keys.map((k) => k.jwk) });
    if (u === this.tokenUrl && init.method === 'POST') return this.down.has('token') ? new Response('no', { status: 502 }) : this.token(new Headers(init.headers), new URLSearchParams(String(init.body)));
    return null;
  }
  /**
   * On this computer, for demonstrations with a real server: the person is asked nothing, `person` says who it is. `official`: it keeps the addresses the company
   * publishes, and answers for https://host/path at /host/path here (assistant-documents.mjs sends the shop's requests there).
   */
  static async listen(kind: Kind, o: { official?: boolean } = {}): Promise<{ provider: IdentityProvider; port: number; close: () => Promise<void> }> {
    const server: Server = createServer((q, a) => {
      void (async () => {
        const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer);
        const url = o.official ? `https:/${q.url}` : `${provider.issuer}${q.url}`;
        if (url.split('?')[0] === provider.authorizeUrl) { a.writeHead(302, { location: provider.authorize(url) }); a.end(); return; }
        const r = await provider.answer(url, { method: q.method ?? 'GET', headers: q.headers as Record<string, string>, body: Buffer.concat(chunks).toString() });
        a.writeHead(r?.status ?? 404, Object.fromEntries(r?.headers ?? [])); a.end(r ? Buffer.from(await r.arrayBuffer()) : 'no');
      })().catch((e: unknown) => { a.writeHead(400); a.end((e as Error).message); });
    });
    await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
    const port = (server.address() as AddressInfo).port;
    const provider = new IdentityProvider(kind, o.official ? {} : { origin: `http://127.0.0.1:${port}` });
    return { provider, port, close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); }) };
  }
}
