/**
 * `herewide actions try <address> --customer`: one customer's assistant, end to end, on your own running website.
 *
 * A test assistant in this terminal registers itself with your website, as Claude, ChatGPT or Codex do. You sign in there as one of your own customers and allow it
 * to look at one area. It opens that page the way an assistant does, says what came back, and gives the permission back. Only an area that looks is used, so
 * nothing on your website is changed. Nothing here is a key of yours, and nobody but the person at the browser can press Allow: a coding assistant that runs this
 * command gets the address to pass on, and waits.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CustomerTry =
  /** `title`: what the customer reads on the consent page for that area. `page`: the title of the page that came back, never its text. */
  | { state: 'confirmed'; title: string; page: string; ms: number; allowedIn: number; /** Whether your website took the permission back when the check gave it back. */ givenBack: boolean }
  /** Nothing to try: no customers' assistants here, or no area that only looks at one exact page. */
  | { state: 'not_offered'; why: string }
  | { state: 'not_allowed' | 'timed_out' | 'failed'; why: string };

export interface CustomerTryOptions {
  /** The address of your actions, such as http://localhost:3000/api/actions. */
  base: string;
  fetcher?: typeof fetch;
  /** Given the address the person has to open. */
  show(url: string, area: string): void;
  /** How long to wait for the person, in milliseconds. Default three minutes. */
  waitMs?: number;
}

const b64 = (b: Buffer) => b.toString('base64url');

export async function tryAsCustomer(o: CustomerTryOptions): Promise<CustomerTry> {
  const fetcher = o.fetcher ?? fetch, base = o.base.replace(/\/+$/, ''), u = new URL(base), mcp = `${base}/mcp`;
  // Nothing here follows a redirect: what is sent stays at the address it was sent to.
  const get = async (url: string): Promise<Json | null> => { try { const r = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) }); return r.ok ? ((await r.json()) as Json) : null; } catch { return null; } };
  const rpc = async (method: string, params: Json, token?: string): Promise<Json | null> => {
    try {
      const r = await fetcher(mcp, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      return (await r.json()) as Json;
    } catch { return null; }
  };
  // Where an assistant is told to sign in (RFC 9728, RFC 8414), as it finds it.
  const resource = await get(`${u.origin}/.well-known/oauth-protected-resource${u.pathname}/mcp`);
  const named = Array.isArray(resource?.authorization_servers) ? resource.authorization_servers[0] : null;
  const issuer = typeof named === 'string' && URL.canParse(named) ? new URL(named) : null;
  if (!resource || !issuer) return { state: 'not_offered', why: 'this website does not let customers\' assistants in (npx herewide install --products assistants)' };
  // This check goes to your own website and nowhere else: a description that names another address is not followed, and gets nothing that was typed or allowed here.
  if (issuer.origin !== u.origin) return { state: 'not_offered', why: `its customers sign in at another address (${issuer.host}), and this check only goes to your own website` };
  const as = await get(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname}`);
  const at = (k: string) => (typeof as?.[k] === 'string' ? (as[k] as string) : null);
  if (!as || !at('authorization_endpoint') || !at('token_endpoint') || !at('registration_endpoint')) return { state: 'not_offered', why: 'this website does not let customers\' assistants in (npx herewide install --products assistants)' };
  if (String(as.issuer ?? '').replace(/\/+$/, '') !== issuer.href.replace(/\/+$/, '')) return { state: 'failed', why: 'your website\'s description of its sign-in names another issuer than the one it is found under' };
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) { const v = at(k); if (v !== null && (!URL.canParse(v) || !/^https?:$/.test(new URL(v).protocol) || new URL(v).origin !== issuer.origin)) return { state: 'failed', why: `your website's description of its sign-in names an address outside your website (${k})` }; }

  // An area that only looks, with one exact page: nothing can change, and nothing has to be guessed.
  const list = async (token?: string): Promise<unknown> => ((await rpc('tools/list', {}, token))?.result as Json | undefined)?.tools, listed = await list();
  type Tool = { name: string; title?: string; annotations?: Json; inputSchema?: Json; securitySchemes?: Array<{ type?: string; scopes?: string[] }> };
  const tools = (Array.isArray(listed) ? listed : []) as Tool[];
  const pageOf = (t: Tool): string | null | undefined => {
    const page = isObj(t.inputSchema?.properties) ? (t.inputSchema.properties as Json).page : undefined, needed = Array.isArray(t.inputSchema?.required) && (t.inputSchema.required as unknown[]).includes('page');
    if (!isObj(page)) return undefined;
    return Array.isArray(page.enum) && typeof page.enum[0] === 'string' ? (needed ? (page.enum[0] as string) : null) : undefined;
  };
  const pick = tools.find((t) => t.annotations?.readOnlyHint === true && t.securitySchemes?.[0]?.type === 'oauth2' && /^web:/.test(t.securitySchemes[0].scopes?.[0] ?? '') && pageOf(t) !== undefined);
  // Where nothing is offered without a customer, even the list asks for one first. Its description for assistants then says which areas only look, and the page is
  // known once the customer has allowed one.
  const told = pick || Array.isArray(listed) ? null : (await get(`${u.origin}/.well-known/poppy.json`))?.auth, scopes = isObj(told) && isObj(told.scopes) ? told.scopes : {}, hints = isObj(told) && isObj(told.scope_hints) ? told.scope_hints : {};
  const looks = Object.keys(scopes).find((k) => /^web:\w+$/.test(k) && isObj(hints[k]) && hints[k].changes === 'none');
  if (!pick && !looks) return { state: 'not_offered', why: tools.some((t) => t.securitySchemes?.[0]?.type === 'oauth2') ? 'no area that only looks at one exact page is offered, and this check never changes anything' : 'no area of your website is offered to customers\' assistants yet ("offered": true in herewide.actions.json)' };
  // "On the website: See your orders. Opens …": the title is its first sentence.
  const scope = pick ? pick.securitySchemes![0]!.scopes![0]! : looks!, title = pick ? pick.title ?? pick.name : /^On the website: ([^.]{1,100})\./.exec(String(scopes[scope]))?.[1] ?? scope.slice(4);

  // The answer comes back to this computer only, as it does for an assistant that runs on it.
  const state = b64(randomBytes(12));
  const heard = createServer(); let done: (q: URLSearchParams) => void = () => undefined; const came = new Promise<URLSearchParams>((ok) => { done = ok; });
  heard.on('request', (q, a) => {
    const got = new URL(q.url ?? '/', 'http://127.0.0.1');
    // Only the answer to this very check ends it: anything else that knocks is turned away, and the check goes on waiting.
    if (got.pathname !== '/callback' || got.searchParams.get('state') !== state) { a.writeHead(404).end(); return; }
    a.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end('<!doctype html><meta charset="utf-8"><title>HereWide check</title><p style="font: 18px system-ui; margin: 3rem">Done. Go back to your terminal: it says what your website answered.</p>');
    done(got.searchParams);
  });
  await new Promise<void>((ok) => { heard.listen(0, '127.0.0.1', ok); });
  const redirect = `http://127.0.0.1:${(heard.address() as AddressInfo).port}/callback`;
  try {
    let answered = 0;
    const post = async (url: string, body: URLSearchParams | Json): Promise<Json | null> => {
      answered = 0;
      try { const r = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), ...(body instanceof URLSearchParams ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); answered = r.status; return (await r.json().catch(() => ({}))) as Json; } catch { return null; }
    };
    const client = (await post(at('registration_endpoint')!, { client_name: 'HereWide check (your terminal)', redirect_uris: [redirect] }))?.client_id;
    if (typeof client !== 'string') return { state: 'failed', why: 'your website did not register the test assistant' };
    const verifier = b64(randomBytes(32)), began = Date.now();
    o.show(`${at('authorization_endpoint')}?${new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect, state, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: String(resource.resource ?? mcp), scope })}`, title);
    const back = await Promise.race([came, new Promise<null>((ok) => { setTimeout(() => ok(null), o.waitMs ?? 180_000).unref(); })]);
    if (back === null) return { state: 'timed_out', why: 'nobody allowed it in time' };
    if (!back.get('code')) return back.get('error') === 'access_denied' ? { state: 'not_allowed', why: 'you pressed "Do not allow", so the test assistant was told nothing' } : { state: 'failed', why: `your website sent the test assistant back without a permission (${(back.get('error') ?? 'no reason given').slice(0, 60)})` };
    const allowedIn = Date.now() - began;
    const t = await post(at('token_endpoint')!, new URLSearchParams({ grant_type: 'authorization_code', client_id: client, code: back.get('code')!, redirect_uri: redirect, code_verifier: verifier, resource: String(resource.resource ?? mcp) }));
    if (typeof t?.access_token !== 'string') {
      // Whatever did arrive is given back; where nothing readable came, a permission may still have been made, and that is said.
      const part = typeof t?.refresh_token === 'string' ? t.refresh_token : null;
      if (part && at('revocation_endpoint')) await post(at('revocation_endpoint')!, new URLSearchParams({ token: part, client_id: client }));
      const back = part !== null && at('revocation_endpoint') !== null && answered >= 200 && answered < 300;
      return { state: 'failed', why: `your website gave no usable permission after you allowed it${typeof t?.error_description === 'string' ? ` (${t.error_description.slice(0, 120)})` : ''}${back || typeof t?.error === 'string' ? '' : '. If one was made all the same, stop it on your page for AI assistants'}` };
    }
    let outcome: CustomerTry;
    try {
      const now = pick ? null : await list(t.access_token), tool = pick ?? (Array.isArray(now) ? now as Tool[] : []).find((x) => x.name === scope.slice(4) && x.annotations?.readOnlyHint === true), page = tool ? pageOf(tool) : undefined;
      if (!tool || page === undefined) throw new Error(tool ? 'this area has no exact page, and this check guesses none' : 'your website does not list that area for this permission');
      const asked = Date.now(), r = await rpc('tools/call', { name: tool.name, arguments: page ? { page } : {} }, t.access_token);
      const result = r?.result as { content?: Array<{ text?: string }>; isError?: boolean } | undefined, text = result?.content?.[0]?.text ?? '';
      // The page's title only: its text is your customer's, and is not printed here.
      outcome = !result || result.isError ? { state: 'failed', why: `allowed, but your website did not show the page: ${(text || String((r?.error as Json | undefined)?.message ?? 'no answer')).split('\n')[0]!.slice(0, 200)}` }
        : { state: 'confirmed', title, page: (/^Page: (.*)$/m.exec(text)?.[1] ?? tool.name).slice(0, 100), ms: Date.now() - asked, allowedIn, givenBack: false };
    } catch (e) { outcome = { state: 'failed', why: `allowed, but the page could not be asked for (${(e as Error).message.slice(0, 120)})` }; }
    // The permission is given back, and whether your website took it back is said as it is.
    if (at('revocation_endpoint')) await post(at('revocation_endpoint')!, new URLSearchParams({ token: String(t.refresh_token ?? t.access_token), client_id: client }));
    const back2 = at('revocation_endpoint') !== null && answered >= 200 && answered < 300;
    if (outcome.state === 'confirmed') return { ...outcome, givenBack: back2 };
    return back2 ? outcome : { ...outcome, why: `${outcome.why}. The permission it was given could not be given back: stop it on your page for AI assistants` };
  } finally { heard.closeAllConnections(); heard.close(); }
}
