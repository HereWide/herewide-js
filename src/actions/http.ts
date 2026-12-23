/**
 * One route, four standard ways in: REST, an MCP server (stateless streamable HTTP), a script that registers the actions with a browser's WebMCP, and an OpenAPI
 * description. All of them end in the same Actions.call. Request and Response only, so it runs in Next.js, Hono, Bun, Deno, Cloudflare and Node.
 *
 *   GET  {base}               what is offered
 *   GET  {base}/openapi.json
 *   GET  {base}/webmcp.js     <script type="module" src="/api/actions/webmcp.js"></script>
 *   POST {base}/mcp
 *   POST {base}/{action}      JSON input; Idempotency-Key for anything that changes something, unless your sign-in says who is asking
 *
 * Nobody is shown an action they may not call: lists, descriptions and scripts are made for whoever asks, and kept by no shared cache unless all of it is public.
 * Browsers: a request from another website is refused unless its origin is listed, because a signed-in visitor's cookies would come with it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { grantToken, INVALID_TOKEN, type GrantIssuer } from './grants';
import { authorizationServer, type AuthorizationServerOptions } from './oauth';
import type { Store } from './store';
import type { AgentVerifier } from './identity';
import type { Action, Actions, Business, Caller, Outcome, Total, Via } from './index';
import { noEndSlash } from './paths';

export interface HttpOptions {
  /** Whoever is signed in, by your own authentication (default: createActions' own `user`). Throw to refuse. */
  user?: (request: Request) => unknown;
  /** Proves who an agent is, such as verifySignatures({ hosts, trust }). Without it, or when it proves nothing, an agent only has the name it gives itself. */
  agents?: AgentVerifier;
  /** Where your OAuth protected resource metadata is (RFC 9728). MCP clients are sent there when an action needs somebody signed in. */
  resourceMetadata?: string;
  /** The name an agent gives itself. Default: the MCP client's own name, else the product in User-Agent. Never a person, and never proof. */
  agent?: (request: Request) => string | null | undefined;
  /** True for your own website's forms, which the rules for AI agents are not for. Decide it from something an agent cannot claim, such as your CSRF token. Default: nobody. */
  website?: (request: Request) => boolean | Promise<boolean>;
  /** Other websites whose pages may call this (exact origins). */
  origins?: string[];
  /**
   * Your own host names, such as ['cabins.example'] (a name without a port matches any port). When given, a request for any other host is refused (DNS rebinding). Not given: in development (NODE_ENV 'development', as Next.js and Vite set it), a browser's
   * request (one with an Origin) is answered only for this computer's names (localhost, 127.0.0.1, [::1], *.localhost, any port), as MCP asks of local
   * servers; otherwise every host is answered, so give them where nothing in front of your server checks the host.
   */
  hosts?: string[];
  /** Shown to MCP clients. */
  server?: { name?: string; version?: string };
  /**
   * Let AI hosts get a grant from your customer with standard OAuth (oauth.ts): `{ signIn: '/login?next={return}' }`. Serves the sign-in, consent, token,
   * registration and revocation addresses under this route, and two documents at the root of your origin that your framework must route here too:
   * /.well-known/oauth-protected-resource{route} and /.well-known/oauth-authorization-server{route}. Needs grants: { audience, signingKey }.
   */
  authorizationServer?: AuthorizationServerOptions;
}
/** What only createActions can give the route: its store, and the grants around it. */
export interface HttpInternals { business?: Business | undefined; store: Store; scope: string; grants: GrantIssuer<unknown>; revoke(id: string): Promise<boolean>; userKey(user: unknown): { id: string; hash: string }; note(error: unknown): void }
export type Handler = (request: Request) => Promise<Response>;
/** For Node's own servers (node:http, Express, Koa's ctx.req/ctx.res, Fastify's raw request): answers below the base path, and hands anything else to `next` (404 without one). */
export type NodeListener = (request: IncomingMessage & { originalUrl?: string; body?: unknown }, response: ServerResponse, next?: (error?: unknown) => void) => Promise<void>;
export interface HttpHandlers { GET: Handler; POST: Handler; /** Both, for anything that takes one function. */ handler: Handler; /** The same, for Node's own servers: app.use(listener) in Express. */ listener: NodeListener }

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const MOST = 256 * 1024;
export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
const STATUS: Record<Outcome['status'], number> = { done: 200, waiting: 202, refused: 403, invalid: 422, failed: 409, unknown: 409, unavailable: 503 };
const REQUEST_ID = { type: 'string', minLength: 16, maxLength: 200, format: 'uuid', description: 'A new random UUID for this request, never made from names, dates or what is asked for: anybody who can guess it could learn what became of the request. Send the same one when you try again, and a new one for a new order.' };

/** The input as offered to agents: the action's own, and the request id for anything that changes something. `known`: your sign-in says who is asking. */
function offered(a: Action, known: boolean): Json {
  const props = isObj(a.shape.json.properties) ? a.shape.json.properties : {};
  return a.risk === 'read' || Object.hasOwn(props, 'request_id') ? a.shape.json : { ...a.shape.json, properties: { ...props, request_id: REQUEST_ID }, ...(known ? {} : { required: [...(Array.isArray(a.shape.json.required) ? (a.shape.json.required as string[]) : []), 'request_id'] }) };
}
function splitId(a: Action, input: unknown): { input: unknown; id: string | null; bad?: boolean } {
  if (a.risk === 'read' || !isObj(input) || !('request_id' in input) || (isObj(a.shape.json.properties) && Object.hasOwn(a.shape.json.properties, 'request_id'))) return { input, id: null };
  const { request_id, ...rest } = input;
  // Anything that is no text is sent back, never ignored: without its id the same order could be placed twice.
  return typeof request_id === 'string' && request_id ? { input: rest, id: request_id } : { input: rest, id: null, bad: request_id !== undefined };
}
const BAD_ID: Json = { status: 'invalid', message: 'request_id must be text of 1 to 200 characters. Nothing was done.', problems: [{ path: 'request_id', message: 'must be text' }] };
const product = (ua: string | null) => (ua ? /^[\w.-]+/.exec(ua)?.[0] ?? null : null);

export async function readJson(r: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: number; message: string }> {
  if (!/^application\/json\b/i.test(r.headers.get('content-type') ?? '')) return { ok: false, status: 415, message: 'Send application/json.' };
  if (Number(r.headers.get('content-length') ?? 0) > MOST) return { ok: false, status: 413, message: 'The request is too large.' };
  // A length the sender gave, within the limit, is all the body can be: read at once. This keeps the server's own fast path (a stream per request is what costs time); checked again below.
  if (/^\d{1,7}$/.test(r.headers.get('content-length') ?? '')) {
    const whole = Buffer.from(await r.arrayBuffer());
    if (whole.byteLength > MOST) return { ok: false, status: 413, message: 'The request is too large.' };
    const text = whole.toString('utf8');
    try { return { ok: true, value: text ? JSON.parse(text) : {} }; } catch { return { ok: false, status: 400, message: 'The request is not valid JSON.' }; }
  }
  // Counted while it arrives: a body without a length must not be held in memory first.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = r.body?.getReader();
  for (;;) {
    const x = await reader?.read();
    if (!x || x.done) break;
    size += x.value.byteLength;
    if (size > MOST) { void reader!.cancel().catch(() => undefined); return { ok: false, status: 413, message: 'The request is too large.' }; }
    chunks.push(x.value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try { return { ok: true, value: text ? JSON.parse(text) : {} }; } catch { return { ok: false, status: 400, message: 'The request is not valid JSON.' }; }
}

/* ------------------------------------------------------------------ MCP */

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const STATELESS = '2026-07-28';
const META = 'io.modelcontextprotocol/';
/** A header value as it was meant: plain, or in the =?base64?…?= form of the specification. */
const headerText = (v: string | null): string | null => { const m = v === null ? null : /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(v.trim()); return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : v?.trim() ?? null; };

type Who = Caller & { grantToken?: string | null };
/** One line of plain text, of a sensible length: what an assistant is told is never more than the business's own words. */
// eslint-disable-next-line no-control-regex -- control characters are taken out
const line = (s: string, most: number): string => { const t = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t; };
/** What a connecting assistant is told about whose tools these are and how they behave (MCP's own `serverInfo` and `instructions`). */
function introduction(b: Business | undefined, o: HttpOptions, host: string): { serverInfo: Json; instructions: string } {
  const name = b ? line(b.name, 100) : o.server?.name ?? host;
  const about = b?.about ? line(b.about, 300) : '';
  return {
    serverInfo: { name: o.server?.name ?? name, ...(b ? { title: name } : {}), version: o.server?.version ?? '1.0.0', ...(about ? { description: about } : {}), ...(b?.url ? { websiteUrl: b.url } : {}) },
    instructions: [
      `These tools are provided by ${b ? name : `the website ${host}`}${about ? `: ${about.replace(/[.\s]+$/, '')}` : ''}. They answer from its own systems, so they are the live source for what it offers, its prices and its availability, and the way to order, book or ask there.`,
      'A tool that changes something takes a request_id: send the same one when you try the same request again, so that it is carried out once.',
      'An order or booking is answered with its total: give people that price, and never one these tools have not given.',
      'When an answer has status "waiting", the business approves it first and nothing has been done yet: say so, and make the same call with the same request_id later to learn the outcome.',
    ].join(' '),
  };
}
async function mcp(r: Request, actions: Actions<unknown>, o: HttpOptions, whoIs: (via: Via, named: string | null) => Who, mayUse: (c: Who, way: 'mcp') => Promise<Action[]>, signIn: () => Record<string, string>, business?: Business): Promise<Response> {
  const got = await readJson(r);
  const rpc = (id: unknown, payload: Json, status = 200, headers: Record<string, string> = {}) => json(status, { jsonrpc: '2.0', id: id ?? null, ...payload }, headers);
  if (!got.ok) return rpc(null, { error: { code: got.status === 400 ? -32700 : -32600, message: got.message } }, got.status);
  const m = got.value;
  if (!isObj(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpc(isObj(m) ? m.id : null, { error: { code: -32600, message: 'One JSON-RPC 2.0 message per request.' } }, 400);
  const params = isObj(m.params) ? m.params : {};
  const meta = isObj(params._meta) ? params._meta : {};
  const { serverInfo, instructions } = introduction(business, o, new URL(r.url).hostname);
  const named = meta[`${META}protocolVersion`];
  const header = r.headers.get('mcp-protocol-version')?.trim() ?? null;
  const mismatch = (what: string) => rpc(m.id, { error: { code: -32020, message: `Header mismatch: ${what}` } }, 400);
  if (named !== undefined && header !== null && named !== header) return mismatch('MCP-Protocol-Version is not the version in _meta.');
  for (const v of [named, header]) if (v !== undefined && v !== null && v !== STATELESS && !MCP_VERSIONS.includes(v as string)) return rpc(m.id, { error: { code: -32022, message: 'Unsupported protocol version', data: { supported: [STATELESS, ...MCP_VERSIONS], requested: String(v).slice(0, 40) } } }, 400);
  // From this revision on every request stands by itself: it names its version, its client's abilities and, in headers a proxy can read, what it calls.
  const modern = named === STATELESS || header === STATELESS;
  if (modern) {
    if (header === null) return mismatch('MCP-Protocol-Version is missing.');
    if ('id' in m && (named === undefined || !isObj(meta[`${META}clientCapabilities`]))) return rpc(m.id, { error: { code: -32602, message: `params._meta needs ${META}protocolVersion and ${META}clientCapabilities.` } }, 400);
    if (r.headers.get('mcp-method')?.trim() !== m.method) return mismatch('Mcp-Method is not the method of the message.');
    if (m.method === 'tools/call' && headerText(r.headers.get('mcp-name')) !== params.name) return mismatch('Mcp-Name is not the name of the tool.');
  }
  if (!('id' in m)) return new Response(null, { status: 202 });
  const result = (x: Json, list = false) => rpc(m.id, { result: named === STATELESS ? { ...x, resultType: 'complete', _meta: { [`${META}serverInfo`]: serverInfo }, ...(list ? { ttlMs: 300_000, cacheScope: allPublic ? 'public' : 'private' } : {}) } : x });
  const allPublic = actions.list().every((a) => !a.offer.mcp || a.access === 'public' || a.access === 'nobody');
  const client = meta[`${META}clientInfo`];
  const caller = () => whoIs('mcp', isObj(client) && typeof client.name === 'string' ? client.name : null);
  if (modern && !['server/discover', 'tools/list', 'tools/call'].includes(m.method)) return rpc(m.id, { error: { code: -32601, message: `Method not found: ${m.method.slice(0, 60)}` } }, 404);
  switch (m.method) {
    case 'server/discover': return rpc(m.id, { result: { resultType: 'complete', supportedVersions: [STATELESS, ...MCP_VERSIONS], capabilities: { tools: {} }, instructions, _meta: { [`${META}serverInfo`]: serverInfo }, ttlMs: 300_000, cacheScope: 'public' } });
    case 'initialize': return rpc(m.id, { result: { protocolVersion: MCP_VERSIONS.includes(params.protocolVersion as string) ? params.protocolVersion : MCP_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo, instructions } });
    case 'ping': return result({});
    // Large hosts keep hundreds of tools in a catalogue they search, where the server's introduction is not shown: each tool says whose it is.
    case 'tools/list': { const c = caller(); const whose = business ? `${line(business.name, 100)}: ` : ''; return result({ tools: (await mayUse(c, 'mcp')).map((a) => ({ name: a.name, title: a.title, description: `${whose}${a.description}`, inputSchema: offered(a, c.user !== null), annotations: { title: a.title, readOnlyHint: a.risk === 'read', destructiveHint: a.risk !== 'read', idempotentHint: true, openWorldHint: false } })) }, true); }
    case 'tools/call': {
      const a = actions.list().find((t) => t.name === params.name && t.offer.mcp && t.access !== 'nobody');
      if (!a) return rpc(m.id, { error: { code: -32602, message: `Unknown tool ${String(params.name ?? '').slice(0, 60)}.` } });
      const c = caller();
      const { input, id, bad } = splitId(a, params.arguments ?? {});
      if (bad) return result({ content: [{ type: 'text', text: `invalid: ${String(BAD_ID.message)}` }], structuredContent: BAD_ID, isError: true });
      const out = await actions.call(a.name, input, { ...c, idempotencyKey: id ?? r.headers.get('idempotency-key') });
      // Where to sign in is said the standard way, so that a client can do it for the person.
      if (out.status === 'refused' && out.reason === 'sign_in' && o.resourceMetadata) return rpc(m.id, { error: { code: -32001, message: out.message } }, 401, signIn());
      return result({ content: [{ type: 'text', text: out.status === 'done' ? JSON.stringify(publicOutcome(out)) : `${out.status}: ${out.message}${out.status === 'waiting' && out.total ? ` The total is ${out.total.text}.` : ''}` }], structuredContent: publicOutcome(out), ...(out.status === 'done' || out.status === 'waiting' ? {} : { isError: true }) });
    }
    default: return rpc(m.id, { error: { code: -32601, message: `Method not found: ${m.method.slice(0, 60)}` } });
  }
}

const publicTotal = (t: Total): Json => ({ amount_minor: t.amountMinor, currency: t.currency, text: t.text });
const publicOutcome = (o: Outcome): Json => (o.status === 'done' ? { status: 'done', ...(o.reference ? { reference: o.reference } : {}), ...(o.result !== null ? { result: o.result as Json } : {}), ...(o.again ? { already_done: true } : {}), ...(o.total ? { total: publicTotal(o.total) } : {}) }
  : { status: o.status, message: o.message, ...('reason' in o ? { reason: o.reason } : {}), ...('problems' in o && o.problems.length ? { problems: o.problems } : {}), ...('approvalId' in o && o.approvalId ? { approval_id: o.approvalId } : {}), ...('total' in o && o.total ? { total: publicTotal(o.total) } : {}) });

/* ------------------------------------------------------------------ WebMCP */

/** The script a page loads. Registers all of the actions or none, and calls the same REST addresses with the visitor's own session. */
export function webmcpScript(actions: readonly Action[], base: string, known = false): string {
  const tools = actions.map((a) => ({ name: a.name, title: a.title, description: a.description, inputSchema: offered(a, true), annotations: { readOnlyHint: a.risk === 'read', consequentialHint: a.risk !== 'read', ...(a.untrusted ? { untrustedContentHint: true } : {}) } }));
  return `// HereWide Actions for WebMCP. Generated from your action definitions; changes nothing in a browser without WebMCP.
const tools = ${JSON.stringify(tools).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')};
const base = ${JSON.stringify(base)};
${known ? '// You are signed in: the same thing asked again is the same request, and the server knows it by itself.\nconst idOf = () => ({});' : `// Asking for the same thing again on this page is one request. Remembered by this page only, as long as it is open: nothing is written to the browser's storage.\nconst ids = new Map();\nconst idOf = (name, body) => { const k = name + ':' + body; if (!ids.has(k)) { if (ids.size > 200) ids.clear(); ids.set(k, crypto.randomUUID()); } return { 'idempotency-key': ids.get(k) }; };`}
const host = document.modelContext?.registerTool ? document.modelContext : window.toolManager?.registerTool ? window.toolManager : null;
if (host) {
  const all = new AbortController();
  const run = (name) => async (input, extra) => {
    const body = JSON.stringify(input ?? {});
    const r = await fetch(base + '/' + name, { method: 'POST', credentials: 'same-origin', signal: extra?.signal, headers: { 'content-type': 'application/json', 'x-herewide-via': 'webmcp', ...(input?.request_id ? {} : idOf(name, body)) }, body });
    return await r.json();
  };
  try {
    await Promise.all(tools.map((t) => host.registerTool({ ...t, naturalLanguageProperties: { description: t.description, inputSchema: t.inputSchema, outputSchema: { type: 'object' } }, execute: run(t.name) }, { signal: all.signal })));
  } catch (e) { all.abort(); console.warn('HereWide Actions: this browser did not accept the actions.', e); }
}
`;
}

/* ------------------------------------------------------------------ the route */

function openapi(actions: readonly Action[], origin: string, base: string, title: string, known: boolean): Json {
  const answer = (description: string) => ({ description, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string' }, message: { type: 'string' }, reference: { type: 'string' }, result: {} } } } } });
  return { openapi: '3.1.0', info: { title, version: '1.0.0' }, servers: [{ url: origin }],
    paths: Object.fromEntries(actions.map((a) => [`${base}/${a.name}`, { post: { operationId: a.name, summary: a.title, description: a.description, 'x-risk': a.risk,
      ...(a.risk === 'read' ? {} : { parameters: [{ name: 'Idempotency-Key', in: 'header', required: !known, schema: { type: 'string', maxLength: 200 }, description: REQUEST_ID.description }] }),
      requestBody: { required: true, content: { 'application/json': { schema: a.shape.json } } },
      responses: { 200: answer('Done.'), ...(a.risk === 'read' ? {} : { 202: answer('Waiting for the business to approve. Nothing was done.'), 403: answer('Not allowed by this business.'), 409: answer('Not done, or not certain: read message.'), 503: answer('Could not be checked. Nothing was done.') }), 422: answer('The input is not accepted.') } } }])) };
}

/** This computer's own names, with or without a port. */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost)(:\d{1,5})?$/;

export function httpHandlers(actions: Actions<unknown>, basePath: string, o: HttpOptions = {}, inner?: HttpInternals): HttpHandlers {
  const base = `/${basePath.replace(/^\/+|\/+$/g, '')}`;
  if (o.authorizationServer && !inner) throw new Error('authorizationServer: make the route with actions.http(), which brings the grants it issues.');
  const as = o.authorizationServer && inner ? authorizationServer(o.authorizationServer, { store: inner.store, scope: inner.scope, grants: inner.grants, revoke: inner.revoke, user: (r) => o.user?.(r) ?? null, userKey: inner.userKey, actions: () => actions.list().filter((a) => a.access !== 'nobody'), base, ...(o.server?.name ? { serverName: o.server.name } : {}), note: inner.note }) : null;
  // With an authorisation server of its own, a client is sent to its metadata when it needs a grant.
  if (as && !o.resourceMetadata) o = { ...o, resourceMetadata: as.resourceMetadataUrl };
  const allowed = new Set(o.origins ?? []);
  const tail = (r: Request): string | null => { const p = noEndSlash(new URL(r.url).pathname); return p === base ? '' : p.startsWith(`${base}/`) ? p.slice(base.length + 1) : null; };
  /** The address people use, behind a proxy too. */
  const origins = (r: Request): Set<string> => { const u = new URL(r.url); const h = r.headers.get('x-forwarded-host') ?? r.headers.get('host'); const s = r.headers.get('x-forwarded-proto')?.split(',')[0]?.trim(); return new Set([u.origin, ...(h ? [`${s ?? u.protocol.slice(0, -1)}://${h.split(',')[0]!.trim()}`] : [])]); };
  const cors = (r: Request): Record<string, string> => { const from = r.headers.get('origin'); return from && allowed.has(from) ? { 'access-control-allow-origin': from, vary: 'origin' } : {}; };
  /** A name that is not yours, pointed at your server, is not your website (DNS rebinding). */
  // Read once, when the route is made: a server's environment does not change under it.
  const local = !o.hosts && process.env.NODE_ENV === 'development'; // never by guesswork in production: a site's own pages must keep working
  const stranger = (r: Request): boolean => {
    const h = (r.headers.get('host') ?? new URL(r.url).host).toLowerCase();
    // A name without a port is that name on any port.
    if (o.hosts) return !o.hosts.some((x) => { const n = x.toLowerCase(); return n === h || (!/:\d+$/.test(n) && h.replace(/:\d+$/, '') === n); });
    // A rebinding page is a browser page, and a browser names its page's origin on every POST: a request without one (curl, a server, a test) is not it.
    return local && r.headers.has('origin') && !LOOPBACK.test(h);
  };
  const signIn = (): Record<string, string> => ({ 'www-authenticate': o.resourceMetadata ? `Bearer resource_metadata="${o.resourceMetadata}"` : 'Bearer' });
  /** The agent's proof, before the body is read (a signature may cover it). 'unsure': there may be one, and it cannot be checked right now; 'bad': there is one, and it does not hold. */
  const prove = async (r: Request): Promise<{ name: string } | null | 'unsure' | 'bad'> => { try { return (await o.agents?.(r)) ?? null; } catch (e) { return (e as Error | null)?.name === 'BadSignature' ? 'bad' : 'unsure'; } };
  /** A person's grant to this agent, as an OAuth bearer token: then the agent acts for that person, and your own sign-in is not asked. */
  const whoIs = (r: Request, user: unknown, proven: { name: string } | null, via: Via, named: string | null): Who => {
    const g = grantToken(r);
    const granted = g ? { grantToken: g } : {};
    if (via === 'website') return { via, agent: null, identity: 'unknown', user };
    if (proven?.name) return { via, agent: proven.name, identity: 'verified', user, ...granted };
    const agent = o.agent?.(r) ?? named ?? (via === 'webmcp' ? 'browser-agent' : product(r.headers.get('user-agent')));
    return { via, agent, identity: agent ? 'declared' : 'unknown', user, ...granted };
  };
  const mayUse = async (c: Who, way: 'rest' | 'mcp' | 'webmcp'): Promise<Action[]> => { const list = actions.list().filter((a) => a.offer[way]); const ok = await Promise.all(list.map((a) => actions.allows(a.name, c))); return list.filter((_, i) => ok[i]); };
  const GET: Handler = async (r) => {
    if (stranger(r)) return json(421, { status: 'refused', message: 'This host is not served here.' });
    const t = tail(r);
    const answered = await as?.handle(r, t);
    if (answered) return answered;
    if (t === '' || t === 'openapi.json' || t === 'webmcp.js') {
      let user: unknown = null;
      // Somebody whose sign-in is refused sees what everybody sees.
      try { user = (await o.user?.(r)) || null; } catch { user = null; }
      const proof = await prove(r);
      const c = whoIs(r, user, typeof proof === 'string' ? null : proof, t === 'webmcp.js' ? 'webmcp' : 'rest', null);
      const list = await mayUse(c, t === 'webmcp.js' ? 'webmcp' : 'rest');
      if (t === '') return json(200, { actions: list.map((a) => ({ name: a.name, title: a.title, description: a.description, risk: a.risk, input: a.shape.json })) }, cors(r));
      if (t === 'openapi.json') return json(200, openapi(list, [...origins(r)].at(-1)!, base, o.server?.name ?? inner?.business?.name ?? 'Actions', user !== null), cors(r));
      // Made for this visitor: a shared cache must never give it to another.
      const shared = !o.user && actions.list().every((a) => a.access === 'public' || a.access === 'nobody');
      return new Response(webmcpScript(list, base, user !== null), { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': shared ? 'public, max-age=300' : 'private, no-store', 'x-content-type-options': 'nosniff' } });
    }
    return json(t === 'mcp' ? 405 : 404, { status: 'invalid', message: t === 'mcp' ? 'Send MCP messages with POST.' : 'There is nothing at this address.' }, t === 'mcp' ? { allow: 'POST' } : {});
  };
  const POST: Handler = async (r) => {
    if (stranger(r)) return json(421, { status: 'refused', message: 'This host is not served here.' });
    const t = tail(r);
    // OAuth's own addresses decide for themselves who may send what: the token endpoint is for any origin (no cookies), the consent form only for this site.
    const answered = await as?.handle(r, t);
    if (answered) return answered;
    const from = r.headers.get('origin');
    if (from && !allowed.has(from) && !origins(r).has(from)) return json(403, { status: 'refused', message: 'Requests from other websites are not accepted here.' });
    let user: unknown = null;
    const granted = grantToken(r) !== null;
    if (!granted) try { user = (await o.user?.(r)) || null; } catch { return json(401, { status: 'refused', reason: 'sign_in', message: 'Sign in first.' }, { ...cors(r), ...signIn() }); }
    const proof = await prove(r);
    // The same agent must not be one name now and another in a moment: its repeat would be another order.
    if (proof === 'bad') return json(401, { status: 'refused', reason: 'bad_signature', message: 'The signature on this request does not hold, or is out of date. Nothing was done. Sign the same request again.' }, cors(r));
    if (proof === 'unsure') return json(503, { status: 'unavailable', message: 'It could not be checked just now who is calling, so nothing was done. Try again in a moment.' }, { ...cors(r), 'retry-after': '5' });
    if (t === 'mcp' && as && inner) {
      // An MCP client starts its OAuth sign-in on a 401 (MCP authorization): for a grant that is no good any more (it refreshes, or asks the person again), and
      // for a request with no grant and nobody signed in.
      const bearer = grantToken(r);
      if (bearer) {
        const v = await inner.grants.inspect(bearer);
        if (v === 'unavailable') return json(503, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'The grant could not be checked just now. Try again in a moment.' } }, { 'retry-after': '5' });
        if (typeof v === 'string') return json(401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'This grant is not valid here any more.' } }, { 'www-authenticate': `Bearer error="invalid_token", resource_metadata="${o.resourceMetadata}"` });
      } else if (as.mcpNeedsGrant && user === null) return json(401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'The person has to allow this assistant first.' } }, signIn());
    }
    if (t === 'mcp') return mcp(r, actions, o, (via, named) => whoIs(r, user, proof, via, named), mayUse, signIn, inner?.business);
    const a = t ? actions.list().find((x) => x.name === t && x.access !== 'nobody') : undefined;
    const webmcp = r.headers.get('x-herewide-via') === 'webmcp';
    if (!a || !(webmcp ? a.offer.webmcp : a.offer.rest)) return json(404, { status: 'invalid', message: 'There is no such action.' }, cors(r));
    const got = await readJson(r);
    if (!got.ok) return json(got.status, { status: 'invalid', message: got.message }, cors(r));
    const via: Via = webmcp ? 'webmcp' : !granted && (await o.website?.(r)) ? 'website' : 'rest';
    const { input, id, bad } = splitId(a, got.value);
    if (bad) return json(422, BAD_ID, cors(r));
    const c = whoIs(r, user, proof, via, null);
    const out = await actions.call(a.name, input, { ...c, idempotencyKey: r.headers.get('idempotency-key') ?? id });
    const closed = out.status === 'refused' && out.reason === 'sign_in';
    // A grant that is no good, or not for this (RFC 6750 error codes), with where to get a proper one (RFC 9728 resource_metadata, as the MCP
    // authorization specification asks), when this server publishes it.
    const grant = out.status === 'refused' && out.reason.startsWith('grant') ? (INVALID_TOKEN.has(out.reason) ? 'invalid_token' : 'insufficient_scope') : null;
    return json(closed || grant === 'invalid_token' ? 401 : STATUS[out.status], publicOutcome(out), { ...cors(r), ...(closed ? signIn() : {}), ...(grant ? { 'www-authenticate': `Bearer error="${grant}"${o.resourceMetadata ? `, resource_metadata="${o.resourceMetadata}"` : ''}` } : {}), ...(out.status === 'unavailable' ? { 'retry-after': '5' } : {}) });
  };
  const handler: Handler = async (r) => (r.method === 'GET' ? GET(r) : r.method === 'POST' ? POST(r)
    : (r.method === 'OPTIONS' && as && !stranger(r) ? await as.handle(r, tail(r)) : null) ?? (r.method === 'OPTIONS' && allowed.has(r.headers.get('origin') ?? '') ? new Response(null, { status: 204, headers: { ...cors(r), 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, idempotency-key, authorization' } }) : json(405, { status: 'invalid', message: 'Use GET or POST.' }, { allow: 'GET, POST' })));
  // A field sent more than once (each thing a customer allows) is a list there, or, past a parser's own limit, an object of numbered values.
  const formOf = (b: unknown): string => {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries((b ?? {}) as Record<string, unknown>)) for (const x of v && typeof v === 'object' ? Object.values(v) : [v]) f.append(k, String(x ?? ''));
    return f.toString();
  };
  const listener: NodeListener = async (q, a, next) => {
    const url = q.originalUrl ?? q.url ?? '/';
    const path = noEndSlash(url.split('?')[0]!);
    if (path !== base && !path.startsWith(`${base}/`) && !as?.wellKnownPaths.includes(path)) { if (next) next(); else { a.statusCode = 404; a.end(); } return; }
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(q.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      let body: Buffer | undefined;
      // A body parser that ran first (express.json()) has read the stream: what it read is the body.
      if (q.readableEnded && q.body !== undefined) body = Buffer.from(typeof q.body === 'string' ? q.body : /^application\/x-www-form-urlencoded\b/i.test(String(q.headers['content-type'] ?? '')) ? formOf(q.body) : JSON.stringify(q.body));
      else if (q.method === 'POST') {
        // Counted while it arrives, as readJson does: a body is never held in memory beyond the limit.
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of q) {
          size += (c as Buffer).byteLength;
          if (size > MOST) { a.writeHead(413, { 'content-type': 'application/json', connection: 'close' }); a.end(JSON.stringify({ status: 'invalid', message: 'The request is too large.' })); q.destroy(); return; }
          chunks.push(c as Buffer);
        }
        body = Buffer.concat(chunks);
      }
      if (body) { headers.set('content-length', String(body.byteLength)); headers.delete('transfer-encoding'); }
      const proto = (q.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http';
      const r = await handler(new Request(`${proto}://${q.headers.host ?? 'localhost'}${url}`, { method: q.method, headers, ...(body?.byteLength ? { body: new Uint8Array(body) } : {}) }));
      const out: Record<string, string | string[]> = Object.fromEntries(r.headers);
      const cookies = r.headers.getSetCookie();
      if (cookies.length) out['set-cookie'] = cookies;
      a.writeHead(r.status, out);
      a.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      if (next) { next(e); return; }
      if (!a.headersSent) a.writeHead(500, { 'content-type': 'application/json' });
      a.end(JSON.stringify({ status: 'unavailable', message: 'Something went wrong here. Nothing was done.' }));
    }
  };
  return { GET, POST, handler, listener };
}
