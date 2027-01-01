/**
 * The areas of your website as tools, for assistants that connect over MCP and have no browser here: Claude, ChatGPT and others. You write nothing for it: the page
 * you already have is opened on your own server for the customer who allowed it, and the assistant gets what it says.
 *
 * Nothing is decided here. The page is asked for with a sign-in of its own that ends with the call, over the connection the call came in by, or where a server does not
 * say which that is, at your public address. So the customer's permission, their limits, the owner's rules, and doing a thing once are what they are for an assistant's
 * own browser (website.ts), in the same place, and what became of a change is heard from there. Only a page of the area that was asked for can be opened, on your own
 * website and nowhere else.
 *
 * What a page says may have been written by anybody, such as a review. An assistant is told that it is information and never an instruction.
 */
import { request as http, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { NOT_IN_GRANT } from './grants';
import type { Outcome, Risk } from './index';
import { onePage } from './paths';
import { pageText, unseen } from './page-text';
import { areaAt, ASKS_JSON, SAID, type BrowserSession, type WebsiteRuntime } from './website';

type Json = Record<string, unknown>;
/** Where this server reaches its own website: the connection a request came in on, or else your public address. */
export interface Reach { origin: string; socket?: { address: string; port: number; tls: boolean } | undefined; headers: Record<string, string> }
export interface PageCaller { /** Its permission: the grant, the customer it is for and what it covers. */ grant: { id: string; user: string; actions: readonly string[]; /** An agent's own account, not a person's permission. */ own?: boolean }; name: string | null; verified: boolean; keyHost: string | null; session: string }
export interface PageTool { name: string; title: string; description: string; risk: Risk; input: Json }
/** `page`: what it says, when one was shown. `sent`: the website answered a change, and nothing of yours says whether that means it was done. */
export interface PageAnswer { outcome: Outcome; page?: string; sent?: true }
export interface PageTools { list(): PageTool[]; call(name: string, input: unknown, who: PageCaller, reach: Reach): Promise<PageAnswer> }

const WAIT_MS = 20_000, MOST = 1024 * 1024, SECONDS = 120;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const UNSURE = 'The website did not finish its answer, so it is not certain whether this was done. Send the same request_id again to learn what became of it.';
/** Said with the field an assistant sends when a person wants another of exactly the same. */
export const ANOTHER = 'Leave this out. Send true only after an answer to this request told you how (the same was asked before, or what came of an earlier try is not known), and the person has then said that they want it.';
const UNWIRED = 'The website answered, but this page does not ask HereWide yet, so it is not certain whether this was done. Do not send it again. The business has to connect this page.';

const NEAR = new BlockList();
for (const [a, n] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) NEAR.addSubnet(a, n);
for (const [a, n] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) NEAR.addSubnet(a, n, 'ipv6');
/**
 * What your own server is told about the caller when it asks itself for a page. What your proxies said is passed on. An address of the internet at the other end means
 * that no proxy of yours stood between, so it is added, as a proxy would: your server's own address must not vouch for what somebody wrote. An address of your own
 * network is taken for your proxy and not added, or an app that counts its proxies would take the proxy for the caller. The host and the protocol are your own,
 * whatever was sent.
 */
export function callerHeaders(h: Headers, from: string | undefined, site: string): Record<string, string> {
  const u = new URL(site), out: Record<string, string> = { host: u.host }, ip = (from ?? '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, ''), v = isIP(ip);
  const near = v !== 0 && NEAR.check(ip, v === 6 ? 'ipv6' : 'ipv4'), said = h.get('x-forwarded-for');
  if (v) out['x-forwarded-for'] = said === null ? ip : near ? said : `${said}, ${ip}`; else if (said !== null) out['x-forwarded-for'] = said;
  for (const k of ['x-real-ip', 'cf-connecting-ip', 'true-client-ip']) { const x = h.get(k); if (x !== null) out[k] = x; }
  if (h.has('x-forwarded-host')) out['x-forwarded-host'] = u.host;
  if (h.has('x-forwarded-proto')) out['x-forwarded-proto'] = u.protocol.slice(0, -1);
  if (h.has('x-forwarded-port')) out['x-forwarded-port'] = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (h.has('forwarded')) out.forwarded = [...[...h.get('forwarded')!.matchAll(/for=("[^"]*"|[^;,\s]*)/gi)].map((x) => `for=${x[1]}`), ...(v && !near ? [`for=${v === 6 ? `"[${ip}]"` : ip}`] : [])].join(', ') + `;host="${u.host}";proto=${u.protocol.slice(0, -1)}`;
  return out;
}

interface Got { status: number; headers: Headers; body: Buffer; cut: boolean }
function fetchOwn(to: Reach, method: string, path: string, headers: Record<string, string>, body: string | null): Promise<Got> {
  return new Promise((ok, no) => {
    const u = new URL(to.origin), s = to.socket, tls = s ? s.tls : u.protocol === 'https:';
    const q = (tls ? https : http)({
      ...(s ? { host: s.address, port: s.port } : { host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (tls ? 443 : 80) }), ...(tls ? { servername: u.hostname } : {}),
      agent: false, // a connection of its own, and never through a proxy that this server uses for the outside world
      method, path, headers: { host: u.host, ...to.headers, ...headers, ...(body === null ? {} : { 'content-length': String(Buffer.byteLength(body)) }) }, signal: AbortSignal.timeout(WAIT_MS),
    }, (r: IncomingMessage) => {
      const chunks: Buffer[] = []; let size = 0, over = false;
      const end = (cut: boolean) => { if (over) return; over = true; const h = new Headers(); for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && k !== 'set-cookie') h.set(k, Array.isArray(v) ? v.join(', ') : v); ok({ status: r.statusCode ?? 502, headers: h, body: Buffer.concat(chunks), cut }); };
      r.on('data', (c: Buffer) => { if (size + c.byteLength > MOST) { chunks.push(c.subarray(0, MOST - size)); end(true); r.destroy(); return; } size += c.byteLength; chunks.push(c); });
      r.on('end', () => { if (r.complete) end(false); else no(new Error('cut off')); }); r.on('error', (e) => { if (!over) no(e); }); r.on('aborted', () => { if (!over) no(new Error('cut off')); });
    });
    q.on('error', no); q.end(body ?? undefined);
  });
}

export function pageTools(d: { site: WebsiteRuntime<unknown>; note(e: unknown): void }): PageTools {
  const { areas, patterns, isOwn, turnedAway, look, close, sealPerson, said, verdict, wired } = d.site.tools;
  /** Pages that this server has seen ask HereWide before they changed anything. */
  const known = new Set<string>();
  const offered = () => Object.entries(areas).filter(([, a]) => a.tool !== false);
  const told = new Set<string>();
  const once = (text: string) => { if (!told.has(text) && told.size < 500) { told.add(text); d.note(new Error(text)); } };
  /** A page as you declared it: '/orders/*' for /orders/1042. */
  const declared = (name: string, method: string, path: string) => { const p = patterns.find((x) => x.area === name && areaAt([x], method, path)); return p ? `${method} /${p.parts.join('/')}${p.rest ? '/**' : ''}` : `${method} ${name}`; };
  const listOf = (name: string) => patterns.filter((p) => p.area === name).map((p) => ({ method: p.method, path: `/${p.parts.join('/')}${p.rest ? '/**' : ''}` }));
  const say = (p: { method: string; path: string }) => `${p.method === 'GET' ? '' : `${p.method} `}${p.path}`;

  function tool(name: string): PageTool {
    const a = areas[name]!, pages = listOf(name), methods = [...new Set(pages.map((p) => p.method))], changes = pages.filter((p) => p.method !== 'GET'), exact = pages.every((p) => !p.path.includes('*'));
    const paths = [...new Set(pages.map((p) => p.path))], opt = a.tool || {};
    const star = exact ? '' : ' A * is one part of the address, such as a number you saw on another page; /** is everything below.';
    return { name, title: a.title, risk: a.risk,
      description: `${a.description} ${changes.length ? `Sends the website's own form for the customer: ${changes.map(say).join('; ')}.${methods.includes('GET') ? ` Without fields it only shows the page: ${pages.filter((p) => p.method === 'GET').map(say).join('; ')}.` : ''}` : `Opens the website's own page for the customer and gives what it says: ${pages.map(say).join('; ')}.`}${star}`.slice(0, 2000),
      input: { type: 'object', additionalProperties: false, required: [...(paths.length === 1 && exact ? [] : ['page']), ...(changes.length ? ['request_id'] : [])], properties: {
        page: { type: 'string', maxLength: 2000, ...(exact ? { enum: paths, ...(paths.length === 1 ? { default: paths[0] } : {}) } : {}), description: exact ? 'The address of the page.' : `The address of the page, with the real value in place of each *: ${paths.join('; ')}. What stands after a ? may follow.` },
        ...(changes.length ? {
          ...(methods.length > 1 ? { method: { type: 'string', enum: methods, description: 'GET only shows the page. Anything else sends its form, which changes something.' } } : {}),
          fields: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'array'], items: { type: 'string' } }, description: opt.fields ? 'The fields of the form.' : 'The fields of the form, by the names the page shows for them.', ...(opt.fields ? { properties: Object.fromEntries(Object.entries(opt.fields).map(([k, v]) => [k, v ? { description: v } : {}])) } : {}) },
          request_id: { type: 'string', minLength: 1, maxLength: 200, description: 'A new random UUID for this request. Send the same one when you try again, and a new one for something new. Not used when a page is only shown.' },
          another: { type: 'boolean', description: ANOTHER },
        } : {}),
      } } };
  }

  const invalid = (path: string, message: string): PageAnswer => ({ outcome: { status: 'invalid', message: `${message} Nothing new was done by this call.`, problems: [{ path, message }] } });
  const readable = (g: Got, url: string): string => {
    const type = (g.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(), more = '\n\n(The page goes on. The rest was left out here.)';
    if (type === 'text/html' || type === 'application/xhtml+xml') { const p = pageText(g.body.toString('utf8'), url); return `${p.title ? `Page: ${p.title}\n\n` : ''}${p.text || 'The page shows no text. It may need a browser.'}${p.cut || g.cut ? more : ''}`; }
    if (/\bjson$/.test(type) || /^text\//.test(type)) { const t = unseen(g.body.toString('utf8')); return t.length > 40_000 || g.cut ? `${t.slice(0, 40_000)}${more}` : t; }
    return g.body.byteLength ? `This address answers with a file (${/^[\w.+/-]{3,80}$/.test(type) ? type : 'of an unknown kind'}), which cannot be shown here. The customer can open it: ${url}` : '';
  };

  async function open(name: string, method: string, u: URL, fields: { type: string; text: string } | null, id: string | null, who: PageCaller, reach: Reach, hop: number, another = false): Promise<PageAnswer> {
    const reading = method === 'GET', path = `${u.pathname}${u.search}`;
    const user = sealPerson(who.grant.user);
    if (user === null) return { outcome: { status: 'unavailable', message: 'This cannot be opened just now. Nothing new was done by this call.' } };
    const s: BrowserSession = { g: who.grant.id, u: user, a: who.grant.actions.filter((n) => Object.hasOwn(areas, n)), h: (who.name ?? '').slice(0, 200), s: who.session, e: Math.floor(Date.now() / 1000) + SECONDS, m: { k: id, l: null, p: null, v: who.verified, kh: who.keyHost, ...(another ? { n: true } : {}) } };
    // Looking is decided and counted here, once; the page is then shown under that answer. A change is decided where your code carries it out.
    if (reading) { const o = await look(s, name); if (o.status !== 'done') return { outcome: o }; s.m!.l = name; s.m!.p = u.pathname; }
    const page0 = declared(name, method, u.pathname);
    if (!reading && !known.has(page0)) { const is = await wired(page0); if (is === 'yes') known.add(page0); else if (is === 'no') return { outcome: { status: 'failed', message: 'This page does not ask HereWide yet, so it is not used for now. Nothing new was done by this call. The business has to connect it.' } }; }
    let cookie: string, g: Got;
    try { cookie = (await d.site.open(s)).split(';')[0]!; } catch (e) { d.note(e); return { outcome: { status: 'unavailable', message: 'This cannot be opened just now. Nothing new was done by this call. Try again in a moment.' } }; }
    try {
      const json = fields?.type === 'application/json';
      g = await fetchOwn(reach, method, path, {
        cookie, [ASKS_JSON]: 'json', accept: json ? 'application/json, text/html;q=0.9, */*;q=0.5' : 'text/html, application/json;q=0.9, */*;q=0.5', 'accept-encoding': 'identity', 'cache-control': 'no-cache', 'user-agent': 'HereWide-Page-Tool/1.0', referer: `${reach.origin}${u.pathname}`,
        'sec-fetch-site': 'same-origin', 'sec-fetch-mode': json ? 'cors' : 'navigate', 'sec-fetch-dest': json ? 'empty' : 'document', ...(reading ? {} : { origin: reach.origin }), ...(fields ? { 'content-type': fields.type } : {}),
      }, fields?.text ?? null);
    } catch (e) {
      d.note(e);
      if (reading) return { outcome: { status: 'unavailable', message: 'The website did not answer in time. Try again in a moment.' } };
      const v = await verdict(cookie);
      return { outcome: v && v.status !== 'unknown' ? v : { status: 'unknown', message: UNSURE } };
    } finally { await close(cookie!); }

    const certain = (reference: string | null): boolean => !!areas[name]!.done || reference !== null;
    // Where the page itself goes on to, as a browser would: another page the customer allowed, and at most two of them.
    const onward = async (next: URL): Promise<string> => {
      const at = next.origin === reach.origin && !isOwn(next.pathname) ? areaAt(patterns, 'GET', next.pathname) : null;
      if (!at || areas[at.area]?.tool === false || hop >= 2 || !who.grant.actions.includes(at.area)) return `The page goes on to ${next.origin === reach.origin ? next.pathname : next.host}, which is not a page you may open here.`;
      const n = await open(at.area, 'GET', next, null, null, who, reach, hop + 1);
      return n.page ?? `The page goes on to ${next.pathname}. ${'message' in n.outcome ? n.outcome.message : ''}`;
    };
    // HereWide's own answer, from in front of the page: refused, waiting for the owner, or done before.
    const mark = said(cookie);
    if (mark && g.headers.get(SAID) === mark) {
      if (!reading) await verdict(cookie); // the same, and not needed any more
      let v: Json = {}; try { v = JSON.parse(g.body.toString('utf8')) as Json; } catch { /* taken for unavailable below */ }
      const message = typeof v.message === 'string' ? v.message : 'This cannot be answered just now. Nothing new was done by this call.', reference = typeof v.reference === 'string' ? v.reference : null;
      if (v.status === 'done') {
        // Sent before: where it went then is shown as it is now, so that a repeat learns as much as the first try did.
        const to = typeof v.to === 'string' && v.to.startsWith('/') && URL.canParse(v.to, u) ? new URL(v.to, u) : null, page = to ? await onward(to) : undefined;
        return { outcome: { status: 'done', reference, result: null, again: true }, ...(page ? { page } : {}), ...(certain(reference) ? {} : { sent: true as const }) };
      }
      if (v.status === 'waiting') return { outcome: { status: 'waiting', message, approvalId: null } };
      if (v.status === 'invalid') return { outcome: { status: 'invalid', message, problems: [] } };
      if (v.status === 'refused') return { outcome: v.reason === 'failed' ? { status: 'failed', message } : v.reason === 'unknown' ? { status: 'unknown', message } : { status: 'refused', reason: typeof v.reason === 'string' ? v.reason : 'not_allowed', message, ...(isObj(v.earlier) ? { earlier: { reference: typeof v.earlier.reference === 'string' ? v.earlier.reference : null, ...(typeof v.earlier.at === 'string' ? { at: v.earlier.at } : {}) } } : {}) } };
      return { outcome: { status: 'unavailable', message } };
    }
    const answer = () => new Response(g.status === 204 || g.status === 205 || g.status === 304 ? null : new Uint8Array(g.body), { status: g.status < 200 || g.status > 599 ? 502 : g.status, headers: g.headers });
    // A change is what it became where it was decided. Only a page that never asked there can have turned the assistant away.
    const v = reading ? null : await verdict(cookie);
    if (v && !known.has(page0)) { known.add(page0); await wired(page0, 'yes'); }
    if (!v && turnedAway(answer(), u.href)) {
      once(`website.${name}: ${page0} asked an assistant to sign in, although its customer had allowed it. Most likely, if you have wired it up already: a sign-in check in front of the handler answered first, so put connect() before that check. If not, wire this page up (website.connect, or user() and protect()), or take it out of the area.`);
      return { outcome: { status: reading ? 'failed' : 'unknown', message: `The website asked for a sign-in here, although the customer allowed this. ${reading ? '' : 'Most likely nothing was done, but the website did not say so. '}Only the business can put this right.` } };
    }
    const to = g.status >= 300 && g.status < 400 ? g.headers.get('location') : null, next = to && URL.canParse(to, u) ? new URL(to, u) : null;
    if (reading) {
      if (next) return { outcome: { status: 'done', reference: null, result: null, again: false }, page: await onward(next) };
      const page = readable(g, u.href);
      return g.status < 400 ? { outcome: { status: 'done', reference: null, result: null, again: false }, page } : { outcome: { status: 'failed', message: g.status === 404 ? 'There is no such page for this customer.' : `The page could not be shown (${g.status}).` }, page };
    }
    if (g.status >= 500) return { outcome: v && v.status !== 'unknown' ? v : { status: 'unknown', message: UNSURE } };
    const page = next ? await onward(next) : readable(g, u.href), shown = page ? { page } : {};
    if (v) return { outcome: v.status === 'unknown' ? { status: 'unknown', message: UNSURE } : v, ...shown, ...(v.status === 'done' && !certain(v.reference) ? { sent: true as const } : {}) };
    // Nobody here decided it: something in front of your handler answered, or your handler never asks.
    if (g.status >= 400) return { outcome: { status: 'failed', message: `The website did not accept this (${g.status}).` }, ...shown };
    if (known.has(page0) || (await wired(page0, 'no')) === 'yes') return { outcome: { status: 'unknown', message: 'The website answered with something else before this was carried out, so it is most likely not done. Look at what it says.' }, ...shown };
    once(`website.${name}: ${page0} changed something for an assistant, or may have, without asking HereWide first, so the customer's limits and your own rules did not count. No assistant can send it for ten minutes. Wrap its handler in website.protect(), or mount website.connect() before it.`);
    return { outcome: { status: 'unknown', message: UNWIRED }, ...shown };
  }

  return {
    list: () => offered().map(([n]) => tool(n)),
    async call(name, given, who, reach) {
      const area = offered().find(([n]) => n === name)?.[1];
      if (!area) return invalid('name', 'There is no such tool.');
      const input = given === undefined || given === null ? {} : given;
      if (!isObj(input)) return invalid('', 'The input is an object.');
      const pages = listOf(name), changes = pages.some((p) => p.method !== 'GET');
      const extra = Object.keys(input).find((k) => !['page', ...(changes ? ['method', 'fields', 'request_id', 'another'] : [])].includes(k));
      if (extra !== undefined) return invalid(extra.slice(0, 60), `There is no "${extra.slice(0, 60)}" here.`);
      if (!who.grant.actions.includes(name)) return { outcome: { status: 'refused', reason: 'grant_scope', message: NOT_IN_GRANT[who.grant.own ? 'own' : area.risk === 'purchase' && !who.verified && !who.keyHost ? 'buy' : 'ask'] } };
      const only = [...new Set(pages.map((p) => p.path))], raw = input.page ?? (only.length === 1 && !only[0]!.includes('*') ? only[0] : undefined), its = pages.map(say).join('; ');
      if (typeof raw !== 'string' || !raw || raw.length > 2000) return invalid('page', `Say which page: ${its}.`);
      if (raw.includes('*')) return invalid('page', 'Put the real value in place of the *, such as a number you saw on another page.');
      // Your own website and no other, whatever is written; and an address that means one page only.
      const u = !/^\/(?!\/)|^https?:\/\//.test(raw) || !URL.canParse(raw, reach.origin) ? null : new URL(raw, reach.origin);
      if (!u || u.origin !== reach.origin || u.username || u.password || !onePage(u.pathname) || isOwn(u.pathname)) return invalid('page', `That is not a page of this tool. Its pages: ${its}.`);
      const fields = input.fields;
      if (fields !== undefined && !isObj(fields)) return invalid('fields', 'fields is an object: the name of each field and its value.');
      const can = [...new Set(pages.map((p) => p.method))].filter((m) => areaAt(patterns, m, u.pathname)?.area === name);
      if (!can.length) return invalid('page', `That is not a page of this tool. Its pages: ${its}.`);
      let method = typeof input.method === 'string' ? input.method.toUpperCase() : undefined;
      if (method !== undefined && !can.includes(method)) return invalid('method', `This page takes ${can.join(' or ')}.`);
      if (method === undefined) { const change = can.filter((m) => m !== 'GET'); method = can.length === 1 ? can[0]! : fields === undefined ? can.includes('GET') ? 'GET' : undefined : change.length === 1 ? change[0]! : undefined; if (!method) return invalid('method', `Say which: ${can.join(' or ')}.`); }
      if (method === 'GET') return fields && Object.keys(fields).length ? invalid('fields', 'A page that is only shown takes no fields.') : open(name, 'GET', u, null, null, who, reach, 0);
      const id = input.request_id;
      if (typeof id !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(id)) return invalid('request_id', 'This changes something, so it needs request_id: a new random UUID, and the same one when you try again.');
      if (input.another !== undefined && typeof input.another !== 'boolean') return invalid('another', 'another is true or false.');
      const json = !!area.tool && area.tool.json === true, form = new URLSearchParams();
      if (!json) for (const [k, v] of Object.entries(fields ?? {})) for (const x of Array.isArray(v) ? v : [v]) { if (x === null || typeof x === 'object') return invalid(`fields.${k.slice(0, 60)}`, `fields.${k.slice(0, 60)} is text, a number, true or false, or a list of them.`); form.append(k, String(x)); }
      return open(name, method, u, json ? { type: 'application/json', text: JSON.stringify(fields ?? {}) } : { type: 'application/x-www-form-urlencoded', text: form.toString() }, id, who, reach, 0, input.another === true);
    },
  };
}
