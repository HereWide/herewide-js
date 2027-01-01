/**
 * Your website's own pages, for an AI assistant's browser that a customer has allowed in (personal-agents.ts). The browser holds a sign-in of its own, never the
 * customer's: it opens the areas the customer agreed to and nothing else, decided here on your server for every request, by the same grant, limits, policy and
 * owner's rules as your actions.
 *
 *   createActions({ website: { orders: { title: 'See your orders', description: 'Your orders and where they are.', risk: 'read', pages: ['/account/orders', '/account/orders/*'] } } })
 *
 *   const user = await actions.website.user(request, () => yourOwnSession(request));   // where you ask who is signed in
 *   export const POST = actions.website.protect(async (request) => …);                 // where something is changed
 *
 * People are not affected: without an assistant's sign-in, user() is your own session and protect() is your own handler. A page that is not wired up, or not in an
 * area, meets an assistant as somebody who is not signed in.
 */
import { SAYS_DONE, TO_SIGN_IN } from './address-says';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NOT_IN_GRANT, type GrantIssuer } from './grants';
import { personSeal } from './signed';
import type { Store } from './store';
import type { ActionOutcome, Outcome, Risk, Terms } from './index';
import { noEndSlash, onePage } from './paths';

/** One request to a page of an area, as your `terms` and `same` see it. */
export interface WebsiteCall {
  method: string;
  path: string;
  /** What stood where the page has `*`, in order: ['1042'] for '/orders/*' and /orders/1042. */
  params: string[];
  /** What stands after the ? in its address (a name given twice is a list). For a purchase, only the names you give in the area's `query` can be there. */
  query: Record<string, string | string[]>;
  /** The fields of the form, when it is one (a field given twice is a list). */
  form: Record<string, string | string[]>;
  /** The JSON body, when it is one, or what you gave act(). */
  json: unknown;
}
export interface WebsiteArea<U = unknown> {
  /** What the customer reads when asked to allow it: 'See your orders'. */
  title: string;
  /** One sentence for the customer and the assistant. */
  description: string;
  /** read: only looks. write: changes something. purchase: costs money, and needs terms. */
  risk: Risk;
  // The pages of it: '/account/orders' (which is GET), or 'POST /account/orders/*/cancel'. A * is one part of an address; /** at its end is everything below.
  /** Its pages, each with its method unless that is GET. */
  pages: string[];
  /** What it costs, worked out by your server and never taken from the request: held against the customer's limits. Needed for a purchase. */
  terms?: (call: WebsiteCall, user: U) => Terms | Promise<Terms>;
  /**
   * For a purchase: the names after the ? in its address that your `terms` look at, or that change nothing about what is bought, such as ['lang']. A purchase with any
   * other name there is refused: your handler might read an amount from it that your terms never saw.
   */
  query?: string[];
  /** Which of the owner's rules it follows. Default: reading an order, or for a purchase, buying. */
  rule?: string;
  /**
   * Whether what your handler answered means that it was done. Without it, an answer of 400 or more is a no, and so is what `notDone` names; anything else is passed on
   * to the assistant as "the website answered", with the page it leads to, and never as "done": a website often says no with a page like any other.
   */
  done?: (response: Response) => boolean | Promise<boolean>;
  /** Names after the ? in the address your handler sends on to, when it did not do it: ['problem'] for /account?problem=full. Such a request counts for nothing and can be sent again. */
  notDone?: string[];
  /** Your order or booking number, read from your handler's answer. */
  reference?: (response: Response) => string | null | undefined | Promise<string | null | undefined>;
  /** The confirmed business outcome this makes, as in define(). */
  outcome?: ActionOutcome;
  /** What makes two requests the same one: the same is carried out once. Default for a purchase: the page and its form, without one-time form tokens. Default for anything else: nothing, as on any website. */
  same?: (call: WebsiteCall) => unknown;
  /**
   * Assistants that connect over MCP (Claude, ChatGPT) get this area as a tool, once a customer allowed it: HereWide opens the page here for them and gives them its
   * text. false: only an assistant's own browser may use it. fields: what your form's fields mean, by name. json: your page's script sends JSON, not a form.
   */
  tool?: false | { fields?: Record<string, string>; json?: boolean };
}
/** Where a request's cookies are: the Request, a Headers object, or anything with headers (Next.js: await headers()). */
export type WebsiteSource = Request | Headers | { headers: Headers | Record<string, string | string[] | undefined>; method?: string; url?: string; originalUrl?: string };
export interface ConnectOptions<U = unknown> {
  /**
   * Makes your own code see the customer an assistant acts for, in the way it looks for anybody who is signed in: (request, user) => { request.user = user ?? undefined }.
   * Asked for every request of an assistant's browser, with null where nobody is signed in. Change this request only: never start a sign-in or set a cookie here,
   * or the assistant would keep it. Behind express-session, mount this first and set request.session to standInSession({ userId: user.id }).
   */
  become: (request: IncomingMessage & Record<string, unknown>, user: U | null) => void | Promise<void>;
  /** Your own sign-in's cookies. They are taken off an assistant's requests, so that a sign-in left in that browser is never used. */
  loginCookies: string[];
}
type Next = (error?: unknown) => void;
export interface WebsiteAgent { /** The assistant, by the host it proved it is from: muse.ai. null: it proved none, as most that connect over MCP. */ name: string | null; /** Whether a customer has signed it in. */ signedIn: boolean; /** The same for one conversation with it. */ session: string }
export interface Website<U = unknown> {
  /**
   * Who is signed in, for your page. `own`: your own session, asked only when no assistant is. For an assistant: the customer, on a page of an area the customer
   * allowed; otherwise null. `area`: names the area where the page's address is not known (Next.js server components), for pages that only show something.
   */
  user<T = U>(source: WebsiteSource, own?: () => T | null | undefined | Promise<T | null | undefined>, area?: string): Promise<T | U | null>;
  /** Your handler, with an assistant's request checked first and what became of it recorded. People's requests go straight to it. */
  protect<R extends Request = Request, A extends unknown[] = []>(handler: (request: R, ...rest: A) => Response | Promise<Response>): (request: R, ...rest: A) => Promise<Response>;
  /** The same for code that is given no Request (Next.js server actions): `await actions.website.act('cancel_booking', await headers(), { booking }, () => cancel(booking))`. */
  act<R>(area: string, source: WebsiteSource, input: unknown, work: () => R | Promise<R>): Promise<Outcome<R>>;
  /**
   * Whether this is one of HereWide's own addresses: your actions' route, and the documents below /.well-known where assistants find out how to ask. In your middleware,
   * around a check that sends everybody who is not signed in to your sign-in page, front() does it. Never leave your check out for them where it also sets or takes off
   * headers that your code trusts, such as who is signed in: anybody could then send such a header.
   */
  own(request: Request): boolean;
  /** For your middleware: null to go on, or a page that tells an assistant what it lacks. It refuses changes outside every area; it does not replace protect(). */
  guard(request: Request): Promise<Response | null>;
  /**
   * The request's headers for your page, with the page's address in them, for frameworks whose pages are given only headers (Next.js server components). In your
   * middleware: `NextResponse.next({ request: { headers: actions.website.headers(request) } })`. Then user(await headers(), …) knows which page it is.
   */
  headers(request: Request): Headers;
  /**
   * All of the above in one line, for Express and other servers that take (request, response, next): mount it before your routes, and before your session middleware.
   * People's requests pass straight through. An assistant's are checked here, and your routes run as they are.
   */
  connect(options: ConnectOptions<U>): (request: IncomingMessage, response: ServerResponse, next: Next) => Promise<void>;
  /**
   * All of it for what runs in front of a Next.js site (proxy.ts), around the check you have already: `export const proxy = actions.website.front(NextResponse, yours)`.
   * People's requests go to yours as they are. An assistant is stopped outside what its customer allowed; where the customer did allow it, yours still runs, and only
   * its "not signed in" (401, or a redirect to your sign-in page) is passed over, because your check knows no assistant. The same holds for HereWide's own addresses,
   * which decide for themselves who may send what. A request that is passed over goes on without any header your check may have wanted to set or take off.
   */
  front<A extends unknown[]>(next: { next(init?: { request?: { headers?: Headers } }): Response }, yours?: (...args: never[]) => unknown): (request: Request, ...rest: A) => Promise<Response>;
  /** Which assistant's browser this is, or null for everybody else. */
  agent(source: WebsiteSource): Promise<WebsiteAgent | null>;
  /** Ends an assistant's sign-in in this browser: a Set-Cookie value for your sign-out page's answer. */
  end(source: WebsiteSource): Promise<string>;
}

/** A session for this one request, for connect(): express-session leaves a request that has one alone, so nothing is saved and no cookie is set. */
export function standInSession<T extends Record<string, unknown>>(values: T): T & { id: string } {
  const back = function (this: unknown, cb?: (e?: unknown) => void) { if (typeof cb === 'function') queueMicrotask(() => cb()); return this; };
  const s = { id: 'assistant', ...values };
  for (const k of ['save', 'touch', 'reload', 'resetMaxAge', 'regenerate', 'destroy']) Object.defineProperty(s, k, { value: back, enumerable: false });
  Object.defineProperty(s, 'cookie', { value: {}, enumerable: false });
  return s;
}

/** What is kept about an assistant's browser. The customer's id is sealed. */
export interface BrowserSession { /** The grant, and the customer (sealed): only when signed in. */ g?: string; u?: string; /** The areas its sign-in covers. */ a: string[]; /** The assistant's host. */ h: string; /** The conversation. */ s: string; e: number;
  /** For one call over MCP (page-tool.ts) and not a browser: the id of the request, the area and the page that may be shown without asking again, and what the call itself proved. */
  m?: { k: string | null; l: string | null; p: string | null; v: boolean; kh: string | null; /** The person wants another of exactly the same. */ n?: boolean } }
export interface Pattern { area: string; method: string; parts: string[]; rest: boolean; weight: number }
/** What one call brings beside its input. Kept apart, so that nothing of it is stored or sent. */
export interface Judged { reference?: string; /** Where the page went on to, on this website: shown again when the same request comes again. */ result?: { to: string }; /** Sent and answered, and the answer may as well be a no. */ unsure?: true }
export interface PageCall { call: WebsiteCall; run: () => Promise<Judged>; /** The customer, once the grant has been checked. */ user?: unknown; /** The owner's rules were asked a moment ago: only the grant is checked now. */ fresh?: boolean }
export interface WebsiteDeps<U> {
  areas: Record<string, WebsiteArea<U>>;
  store: Store;
  scope: string;
  grants: GrantIssuer<U>;
  /** Agents that you list as trusted: only they are 'verified' to your access rules. */
  trusted(host: string): boolean;
  enter(area: string, input: Record<string, unknown>, agent: { name: string; trusted: boolean; session: string; mcp?: { proven: boolean; keyHost: string | null; another?: boolean } }, token: string, key: string | null, view: boolean, page: PageCall): Promise<Outcome>;
  notDone(message: string): Error;
  note(error: unknown): void;
  /** Where the site has things: the route of the actions, when there are no grants to say it, and the page where customers sign in. */
  places?: { actions?: string; signIn?: string };
}
export interface WebsiteRuntime<U> {
  api: Website<U>;
  /** Signs a browser in (personal-agents.ts): the cookie to set. */
  open(s: BrowserSession): Promise<string>;
  cookieName: string; secure: boolean;
  /** For page-tool.ts: which area a page belongs to; HereWide's own addresses; whether a page asks for a sign-in; one look at an area, decided and counted; and the end of a sign-in. */
  tools: { areas: Record<string, WebsiteArea<U>>; patterns: readonly Pattern[]; isOwn(path: string): boolean; turnedAway(a: Response, url: string): boolean; look(s: BrowserSession, area: string): Promise<Outcome>; close(cookie: string): Promise<void>; sealPerson(user: string): string | null;
    /** What HereWide's own answers to this call are marked with. A page cannot know it. */
    said(cookie: string): string;
    /** What became of the change this call asked for, from where it was decided and never from the page's own answer. null: nothing here ever decided it. */
    verdict(cookie: string): Promise<Outcome | null>;
    /** Whether a page that changes something is known to ask here first. 'no' is kept for ten minutes, so that one that does not is not sent anything more meanwhile. */
    wired(page: string, is?: 'yes' | 'no'): Promise<'yes' | 'no' | null> };
}
/** On a request of page-tool.ts: what HereWide itself answers is JSON then, and marked for that one call by a header, so that a page's own words are never taken for it. */
export const ASKS_JSON = 'x-herewide-answer', SAID = 'x-herewide-said';

const MOST = 1024 * 1024;
/** What is kept of a change that was asked for over MCP: that it was begun, then what became of it. */
const BEGUN = 'begun', VERDICT_SECONDS = 120;
type Rest<F> = F extends (said: string, r: Request, ...rest: infer A) => Response ? A : never;
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('base64url');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Next.js answers by throwing: redirect(), notFound(). That is an answer like any other, and no fault. */
const thrownAnswer = (e: unknown): Response | null => {
  const said = isObj(e) && typeof e.digest === 'string' ? e.digest : '';
  const to = /^NEXT_REDIRECT;(?:replace|push);(.*);(30[12378]);?$/s.exec(said);
  if (to) { const at = URL.canParse(to[1]!, 'http://site.invalid') ? new URL(to[1]!, 'http://site.invalid') : null; return new Response(null, { status: Number(to[2]), headers: at ? { location: at.host === 'site.invalid' ? `${at.pathname}${at.search}` : at.href } : {} }); }
  const no = /^NEXT_HTTP_ERROR_FALLBACK;(4\d\d)$/.exec(said);
  return no || said === 'NEXT_NOT_FOUND' ? new Response(null, { status: Number(no?.[1] ?? 404) }) : null;
};
/** Where an answer sends the browser on to. */
const onwardTo = (a: Response, url: string): URL | null => {
  const to = a.status >= 300 && a.status < 400 ? a.headers.get('location') : null;
  return !to || to.length > 2000 || !URL.canParse(to, url) ? null : new URL(to, url);
};
/** The names after the ? or the # that say something: ?full and ?problem=full do, ?problem= and ?problem=0 do not. */
const saidBy = (to: URL): string[] => `${to.search.slice(1)}&${to.hash.slice(1)}`.split('&').filter(Boolean).flatMap((x) => { const [n, v] = [...new URLSearchParams(x)][0] ?? ['', '']; return !x.includes('=') || !/^(?:|0|false|no|none)$/i.test(v) ? [n] : []; });
/** What your own function gave back says by itself that something went wrong. */
const sounds = (v: Record<string, unknown>): boolean => v.ok === false || v.success === false || !!v.error || (Array.isArray(v.errors) ? v.errors.length > 0 : !!v.errors);
/** Fields that are new on every showing of a form, by the names common frameworks give them. */
const ONE_TIME = /^(_?csrf(_?token)?|csrfmiddlewaretoken|authenticity_token|__requestverificationtoken|_token|_wpnonce|nonce|\$action_.*)$/i;
/** The page a request is for, said by your own middleware to your page (headers()). */
const PAGE = 'x-herewide-page';
/** Ways in which some frameworks are told of another method than the one a request was sent with. */
const OTHER_METHOD = ['x-http-method-override', 'x-http-method', 'x-method-override'];
/**
 * What goes on after your own check turned a request away: what a browser, an assistant and the network say by themselves. A header that your check sets or takes off,
 * such as who is signed in, was not looked at then, so one that came from outside stays behind.
 */
const PLAIN = /^(?:accept(?:-[a-z-]+)?|authorization|cache-control|cf-connecting-ip|connection|content-[a-z-]+|cookie|date|dpop|forwarded|host|idempotency-key|if-[a-z-]+|last-event-id|mcp-[a-z-]+|next-[a-z-]+|origin|poppy-[a-z-]+|pragma|priority|range|referer|rsc|sec-[a-z-]+|signature(?:-[a-z]+)?|transfer-encoding|true-client-ip|upgrade-insecure-requests|user-agent|via|x-forwarded-(?:for|host|port|proto)|x-herewide-(?:page|via)|x-real-ip|x-vercel-forwarded-for|x-client-ip|fly-client-ip)$/i;
const reading = (method: string) => method === 'GET' || method === 'HEAD';
const headersOf = (s: WebsiteSource): Headers => {
  const h = s instanceof Headers ? s : s.headers;
  if (typeof (h as Headers).get === 'function') return h as Headers;
  const out = new Headers();
  for (const [k, v] of Object.entries(h as Record<string, string | string[] | undefined>)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(k.toLowerCase() === 'cookie' ? '; ' : ', ') : v);
  return out;
};

/** The business results an action or an area can be counted as (ActionOutcome). */
export const OUTCOMES: readonly string[] = ['enquiry_submitted', 'enquiry_qualified', 'quote_accepted', 'booking_confirmed', 'order_placed', 'order_completed', 'payment_confirmed', 'subscription_started', 'refund_recorded', 'revenue'];

/*
 * What the owner reads about a request that waits comes from fields with these names only, whole, in small letters with _ between words. Any other field is left out,
 * its name too: a form can have a field for anything, and an assistant can send one that the form never had.
 */
const PLAIN_WHEN = String.raw`day|date|time|slot|when`;
/** A day or a time of what is asked for. */
const WHEN_FIELD = new RegExp(String.raw`^(?:(?:(?:preferred|requested|booking|appointment|visit|start|end|from|to|pick_?up|drop_?off|collection|delivery|return|arrival|departure|check_?(?:in|out))_)?(?:${PLAIN_WHEN})(?:_(?:time|from|to|start|end))?|starts?|ends?|from|to|until|arrival|departure|pick_?up|drop_?off|check_?(?:in|out)|jour|heure|debut|fin|arrivee|depart|tag|datum|uhrzeit|beginn|ende|anreise|abreise|dia|fecha|hora|inicio|llegada|salida|giorno|ora|orario|arrivo|partenza|data|chegada|partida|dag|tijd)(?:_?\d{1,2})?$`);
/** How many. */
const COUNT_FIELD = /^(?:number_of_)?(?:people|persons|guests?|adults?|children|party|seats?|places|spaces?|tickets?|nights?|days|hours?|minutes?|duration|quantity|qty|count)(?:_(?:size|count))?$/;
/** What of yours is wanted. */
const WHAT_FIELD = /^(?:service|class|course|lesson|type|plan|size|slot|room|table|item|product|option|event|activity|package|menu|level|bike|colou?r|variant)(?:_(?:id|type|code|slug|size))?$/;
const PLAIN_VALUE = /^(?:\d{1,6}|[a-z][a-z0-9]{0,19}(?:[-_][a-z0-9]{1,20}){0,3}|[A-Z]{1,4}-?\d{1,8})$/;
const WHEN_VALUE = /^(?:(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?)?|(?:[01]?\d|2[0-3])[:.][0-5]\d)$/;
/** What an area was asked to do, for the owner's approval: its title, the number in the address, the days and times, and what is wanted and how many. Never what somebody wrote, nor a day that has passed: nobody books one, and somebody may have been born on it. At most 160 characters. */
export function whatIsAsked(title: string, call: WebsiteCall, now = Date.now()): string {
  const soon = (day: string | undefined) => day === undefined || Date.parse(day) >= now - 2 * 86_400_000;
  const given: Array<[string, unknown]> = [...Object.entries(call.form), ...(isObj(call.json) ? Object.entries(call.json) : [])];
  const said = given.flatMap(([k, v]) => { const x = typeof v === 'number' || typeof v === 'string' ? String(v).trim() : ''; const n = k.length > 40 ? '' : k.normalize('NFD').replace(/\p{M}/gu, '').replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase(), when = WHEN_FIELD.test(n) ? WHEN_VALUE.exec(x) : null; return (when && soon(when[1])) || (COUNT_FIELD.test(n) && /^\d{1,3}$/.test(x)) || (WHAT_FIELD.test(n) && PLAIN_VALUE.test(x)) ? [`${n.replace(/_/g, ' ')} ${x}`] : []; });
  const which = call.path.split('/').filter((x) => /^[A-Za-z]{0,4}[-_]?\d{1,8}$/.test(x));
  const head = title.replace(/[\p{Cc}<>@]/gu, ' ').trim().slice(0, 80);
  let out = head; for (const x of [...which, ...said]) { const next = `${out}${out === head ? ': ' : ', '}${x}`; if (next.length > 160) break; out = next; }
  return /\d[\d\s-]{8,}\d/.test(out.replace(/\d{4}-\d{2}-\d{2}/g, '')) ? head : out;
}
/** Why an area cannot say what became of a request, or null. A booking is only counted as one where your code says how a "no" looks. */
export function areaUnclear(a: Pick<WebsiteArea, 'done' | 'notDone' | 'outcome'>): string | null {
  if (a.notDone !== undefined && (!Array.isArray(a.notDone) || a.notDone.some((n) => typeof n !== 'string' || !n || n.length > 100))) return 'notDone is a list of names, such as ["problem"] for /account?problem=full.';
  return a.outcome !== undefined && !a.done && a.notDone === undefined ? 'its outcome is counted only when it was done, so say how your website answers when it was not: notDone: [\'problem\'] for /account?problem=full, [] where such an answer is always 400 or more, or done(response).' : null;
}

/** The pages of your areas. Throws when they are declared, never when they are asked for. */
export function pagePatterns(areas: Record<string, Pick<WebsiteArea, 'risk' | 'pages'>>): Pattern[] {
  const out: Pattern[] = []; const seen = new Set<string>();
  for (const [area, d] of Object.entries(areas)) {
    if (!Array.isArray(d.pages) || !d.pages.length) throw new Error(`website.${area}: name its pages, such as '/account/orders'.`);
    for (const p of d.pages) {
      const m = /^(?:(GET|POST|PUT|PATCH|DELETE)\s+)?(\/[^\s?#]*)$/.exec(p);
      if (!m) throw new Error(`website.${area}: "${p}" is not a page. Write '/account/orders' or 'POST /account/orders/*/cancel'.`);
      const method = m[1] ?? 'GET';
      if (d.risk === 'read' && method !== 'GET') throw new Error(`website.${area} only reads, so ${p} cannot belong to it: give what changes something an area of its own.`);
      const path = m[2]!.replace(/(?<=.)\/+$/, '');
      const rest = path.endsWith('/**');
      const parts = (rest ? path.slice(0, -3) : path).split('/').slice(1);
      if (parts.some((x) => x.includes('*') && x !== '*')) throw new Error(`website.${area}: in "${p}", * stands for one whole part of an address, and /** only at its end.`);
      const id = `${method} ${parts.join('/')}${rest ? '/**' : ''}`;
      if (seen.has(id)) throw new Error(`website: ${p} belongs to two areas. A page has one.`);
      seen.add(id);
      out.push({ area, method, parts, rest, weight: parts.reduce((n, x) => n * 3 + (x === '*' ? 1 : 2), 0) * 2 + (rest ? 0 : 1) });
    }
    if (d.risk !== 'read' && !d.pages.some((p) => !/^(GET\s+)?\//.test(p))) throw new Error(`website.${area} changes something, so name the request that does it, such as 'POST /account/orders/*/cancel'.`);
  }
  return out;
}
/** The one area an address belongs to: the most exact page wins, so that a wide area never opens what a narrow one keeps apart. */
export function areaAt(patterns: readonly Pattern[], method: string, pathname: string): { area: string; params: string[] } | null {
  // It may mean another page to your framework than it does here: then it is no page of any area.
  if (!onePage(pathname)) return null;
  const parts = pathname.replace(/(?<=.)\/$/, '').split('/').slice(1);
  const best = bestOf(patterns, method, parts, (x, y) => x === y);
  // Some frameworks take /PAY for /pay. Where capitals would make it a page of another area, it is a page of none.
  if (best && bestOf(patterns, method, parts, (x, y) => x.toLowerCase() === y.toLowerCase())?.area !== best.area) return null;
  return best && { area: best.area, params: best.parts.flatMap((x, i) => (x === '*' ? [parts[i]!] : [])) };
}
function bestOf(patterns: readonly Pattern[], method: string, parts: string[], same: (x: string, y: string) => boolean): Pattern | null {
  let best: Pattern | null = null;
  for (const p of patterns) {
    if (p.method !== (method === 'HEAD' ? 'GET' : method) || (p.rest ? parts.length < p.parts.length : parts.length !== p.parts.length)) continue;
    if (!p.parts.every((x, i) => x === '*' ? parts[i] !== '' : same(x, parts[i]!))) continue;
    if (!best || p.parts.length > best.parts.length || (p.parts.length === best.parts.length && p.weight > best.weight)) best = p;
  }
  return best;
}

/**
 * What your route answers, kept while it is sent, for done() and reference(). null once it is longer than is read here, or packed in a way that was not asked for.
 */
function keepBody(a: ServerResponse): () => Uint8Array | null {
  const parts: Buffer[] = []; let size = 0, ending = false;
  const take = (c: unknown, enc: unknown) => { if (c === undefined || c === null || typeof c === 'function') return; const b = typeof c === 'string' ? Buffer.from(c, typeof enc === 'string' ? enc as BufferEncoding : 'utf8') : Buffer.from(c as Uint8Array); size += b.byteLength; if (size <= MOST) parts.push(b); };
  const to = a as unknown as { write(...x: unknown[]): boolean; end(...x: unknown[]): unknown }, write = to.write, end = to.end;
  to.write = function (...x) { if (!ending) take(x[0], x[1]); return write.apply(a, x); };
  to.end = function (...x) { if (!ending) take(x[0], x[1]); ending = true; return end.apply(a, x); };
  return () => (size > MOST || !/^(?:identity)?$/i.test(String(a.getHeader('content-encoding') ?? '')) ? null : new Uint8Array(Buffer.concat(parts)));
}
/** A short page for an assistant's browser, or JSON where the page's own script asked. */
function answerWith(said: string, r: Request, status: number, title: string, text: string, more: { needs?: string; reference?: string | null; to?: string | null; headers?: Record<string, string>; reason?: string; earlier?: { reference: string | null; at?: string } | undefined } = {}): Response {
  if (r.headers.get(ASKS_JSON) === 'json') return new Response(JSON.stringify({ status: status === 202 ? 'waiting' : status < 300 ? 'done' : status === 503 ? 'unavailable' : status === 422 ? 'invalid' : 'refused', message: text, ...(more.reason ? { reason: more.reason } : {}), ...(more.earlier ? { earlier: more.earlier } : {}), ...(more.needs ? { scope: more.needs } : {}), ...(more.reference ? { reference: more.reference } : {}), ...(more.to ? { to: more.to } : {}) }), { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json', [SAID]: said } });
  const h = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...more.headers };
  const accept = r.headers.get('accept') ?? '';
  if (!/text\/html/i.test(accept) && (/json/i.test(accept) || /json/i.test(r.headers.get('content-type') ?? ''))) return new Response(JSON.stringify({ status: status === 202 ? 'waiting' : status < 300 ? 'done' : status === 503 ? 'unavailable' : 'refused', message: text, ...(more.needs ? { scope: more.needs } : {}), ...(more.reference ? { reference: more.reference } : {}), ...(more.to ? { page: more.to } : {}) }), { status, headers: { ...h, 'content-type': 'application/json' } });
  return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title></head><body><main><h1>${esc(title)}</h1><p role="alert">${esc(text)}</p>${more.needs ? `<p>Missing permission: <code>${esc(more.needs)}</code></p>` : ''}${more.reference ? `<p>Reference: ${esc(more.reference)}</p>` : ''}${more.to ? `<p><a href="${esc(more.to)}">The page it led to</a></p>` : ''}</main></body></html>`, { status, headers: { ...h, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" } });
}

/** The documents HereWide answers below /.well-known. Everything else there is the site's own. */
const OURS = /^\/\.well-known\/(?:poppy\.json$|ucp(?:\/|$)|oauth-(?:authorization-server|protected-resource)(?:\/|$))/;

export function websiteRuntime<U>(d: WebsiteDeps<U>): WebsiteRuntime<U> {
  const patterns = pagePatterns(d.areas as Record<string, WebsiteArea>);
  const secure = !/^http:/i.test(d.grants.audience);
  // The addresses of the actions themselves, where an assistant signs in, decide for themselves who may send what.
  const ownAt = (d.grants.audience ? new URL(d.grants.audience).pathname : d.places?.actions ?? null);
  const own = ownAt === null ? null : noEndSlash(ownAt);
  const signInPage = d.places?.signIn?.split(/[?#]/)[0]?.replace(/(?<=.)\/+$/, '');
  /** Your own check said "not signed in": 401, or on to the sign-in page. Any other answer of yours is kept, for assistants too. */
  const turnedAway = (a: Response, url: string): boolean => {
    if (a.status === 401) return true;
    const to = a.status >= 300 && a.status < 400 ? a.headers.get('location') : null;
    if (!to || !URL.canParse(to, url)) return false;
    const path = new URL(to, url).pathname.replace(/(?<=.)\/+$/, '');
    return path === signInPage || /(?:^|[/_-])(?:log|sign)[-_]?in(?:$|[/_-])/i.test(path);
  };
  const isOwn = (path: string) => path.startsWith('/.well-known/') || (own !== null && own !== '' && (path === own || path.startsWith(`${own}/`)));
  const cookieName = secure ? '__Host-herewide-agent' : 'herewide-agent';
  const key = d.grants.sealKey;
  const person = key ? personSeal(key) : null;
  // Checked before your store is asked, so that made-up cookies cost it nothing.
  const mac = (id: string) => createHmac('sha256', key!).update(`browser|${d.scope}|${id}`).digest('base64url').slice(0, 32);
  const pageMac = (id: string, page: string) => createHmac('sha256', key!).update(`page|${d.scope}|${id}|${page}`).digest('base64url').slice(0, 32);
  const recordKey = (id: string) => `web|${sha(`${d.scope}|${id}`)}`;
  const verdictKey = (id: string) => `web-verdict|${sha(`${d.scope}|${id}`)}`;
  const valueOf = (cookies: string | null): string | null => { for (const part of (cookies ?? '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === cookieName) return part.slice(i + 1).trim(); } return null; };
  const saidFor = (value: string | null) => (key && value ? createHmac('sha256', key).update(`said|${d.scope}|${value}`).digest('base64url') : '');
  const say = (r: Request, ...rest: Rest<typeof answerWith>): Response => answerWith(r.headers.has(ASKS_JSON) ? saidFor(valueOf(r.headers.get('cookie'))) : '', r, ...rest);
  const inside = new AsyncLocalStorage<{ user: unknown }>();
  /** Areas the owner's rules let this browser look at a moment ago. The grant itself is checked every time. */
  const looked = new Map<string, number>();

  type Found = { is: 'nobody' } | { is: 'ended' } | { is: 'away' } | { is: 'agent'; id: string; raw: string; s: BrowserSession };
  async function find(source: WebsiteSource): Promise<Found> {
    if (!key) return { is: 'nobody' };
    const value = valueOf(headersOf(source).get('cookie'));
    if (value === null) return { is: 'nobody' };
    const m = /^([so])\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{32})$/.exec(value);
    const id = m ? `${m[1]}.${m[2]}` : '';
    if (!m || !timingSafeEqual(Buffer.from(m[3]!), Buffer.from(mac(id)))) return { is: 'ended' };
    try {
      const probe = `probe:${randomBytes(9).toString('base64url')}`;
      const v = await d.store.claim(recordKey(id), probe, 60);
      if (v === null) await d.store.swap(recordKey(id), probe, null, 0);
      const s = v === null || v.startsWith('probe:') ? null : JSON.parse(v) as BrowserSession;
      if (!s || s.e * 1000 <= Date.now()) return m[1] === 'o' ? { is: 'nobody' } : { is: 'ended' };
      return { is: 'agent', id, raw: v!, s };
    } catch (e) { d.note(e); return { is: 'away' }; }
  }
  /** A grant token of this moment for one area, or why there is none: the grant is asked for each request, so revoking it ends the browser's sign-in at once. */
  async function tokenFor(s: BrowserSession, area: string): Promise<{ token: string } | Outcome> {
    const who = s.u && person ? person.open(s.u) : null;
    if (!who || !s.g) return { status: 'refused', reason: 'sign_in', message: 'Sign in first.' };
    if (!s.a.includes(area)) return { status: 'refused', reason: 'grant_scope', message: NOT_IN_GRANT.ask };
    try {
      const t = await d.grants.mint(s.g, who, { actions: [area], tokenSeconds: 60 });
      return typeof t === 'string' ? { status: 'refused', reason: t, message: t === 'grant_scope' ? NOT_IN_GRANT.ask : 'The person\'s permission for this assistant has ended. Nothing new was done by this call. If this was a second try, the first may have been carried out: the person\'s own pages say.' } : t;
    } catch (e) { d.note(e); return { status: 'unavailable', message: 'The permission could not be checked just now, so nothing new was done by this call. Send the same request again in a moment.' }; }
  }
  async function enter(f: Extract<Found, { is: 'agent' }>, area: string, input: Record<string, unknown>, once: string | null, view: boolean, page: PageCall): Promise<Outcome> {
    const t = await tokenFor(f.s, area);
    if ('status' in t) return t;
    const m = f.s.m;
    return d.enter(area, input, { name: f.s.h, trusted: !m && d.trusted(f.s.h), session: f.s.s, ...(m ? { mcp: { proven: m.v, keyHost: m.kh, another: m.n === true && !d.areas[area]?.same } } : {}) }, t.token, once, view, page); // where `same` says what is one request, it cannot be made twice
  }
  /**
   * A change that was asked for over MCP: that it was begun, and then what became of it, is kept for page-tool.ts. It hears it from here, because a page's own
   * answer can say anything. For a browser, nothing is kept.
   */
  async function decided(f: Extract<Found, { is: 'agent' }>, decide: () => Promise<Outcome>): Promise<Outcome> {
    if (!f.s.m) return decide();
    const at = verdictKey(f.id);
    let first: boolean;
    try { first = (await d.store.claim(at, BEGUN, VERDICT_SECONDS)) === null; } catch (e) { d.note(e); return { status: 'unavailable', message: 'This could not be taken in just now, so nothing new was done by this call. Send the same request again in a moment.' }; }
    const o = await decide();
    if (first) await d.store.swap(at, BEGUN, JSON.stringify(o.status === 'done' ? { ...o, result: null } : o), VERDICT_SECONDS).catch((e: unknown) => d.note(e));
    return o;
  }
  /** Looking at an area: the grant every time, the owner's rules at most every ten seconds. `path`: the page, where it is known. */
  async function look(f: Extract<Found, { is: 'agent' }>, area: string, path: string | null): Promise<{ user: unknown } | Outcome> {
    const id = `${f.id}|${area}`;
    const fresh = f.s.m ? f.s.m.l === area && (path === null || path === f.s.m.p) : (looked.get(id) ?? 0) > Date.now();
    const page: PageCall = { call: { method: 'GET', path: '', params: [], query: {}, form: {}, json: null }, run: async () => ({}), fresh };
    const o = await enter(f, area, { view: true }, null, true, page);
    if (o.status !== 'done') { looked.delete(id); return o; }
    if (!fresh && !f.s.m) { if (looked.size > 5000) looked.clear(); looked.set(id, Date.now() + 10_000); }
    return { user: page.user };
  }
  const scopeOf = (area: string) => `web:${area}`;
  const titleOf = (area: string) => d.areas[area]?.title ?? area;
  function refusal(r: Request, area: string | null, o: Outcome): Response {
    if (o.status === 'waiting') return say(r, 202, 'Waiting for the business', `${o.message}${o.total ? ` The total is ${o.total.text}.` : ''}`);
    if (o.status === 'unavailable') return say(r, 503, 'Not available just now', o.message, { headers: { 'retry-after': '5' } });
    if (o.status === 'done') {
      const to = isObj(o.result) && typeof o.result.to === 'string' ? o.result.to : null;
      return o.reference || (area && d.areas[area]?.done) ? say(r, 200, 'This was already done', 'This was carried out before, so it was not done again.', { reference: o.reference, to })
        : say(r, 200, 'This was sent before', 'The website answered this before, so it was not sent again. Its page says what became of it.', { to });
    }
    if (o.status === 'refused' && o.reason === 'grant_scope' && area) return say(r, 403, 'Not allowed for this assistant', `The customer has not allowed this assistant to use “${titleOf(area)}”. Ask them, and connect again.`, { needs: scopeOf(area), reason: o.reason });
    if (o.status === 'refused' && /^(sign_in|grants_off|grant_(invalid|expired|not_yet_valid|revoked))$/.test(o.reason)) return say(r, 401, 'This assistant\'s sign-in has ended', 'The customer\'s permission has ended or was withdrawn. Nothing new was done by this call. If this was a second try, the first may have been carried out: the person\'s own pages say.', { reason: o.reason });
    if (o.status === 'refused' && o.reason === 'asked_before') return say(r, 409, 'This was asked before', o.message, { reason: o.reason, earlier: o.earlier, reference: o.earlier?.reference ?? null });
    return say(r, o.status === 'refused' ? 403 : o.status === 'invalid' ? 422 : 409, 'Not done', o.message, { reason: o.status === 'refused' ? o.reason : o.status });
  }
  const ended = (r: Request, f: { is: 'ended' } | { is: 'away' }) => refusal(r, null, f.is === 'away' ? { status: 'unavailable', message: 'It could not be checked just now who this assistant acts for, so nothing new was done by this call. Send the same request again in a moment.' } : { status: 'refused', reason: 'sign_in', message: '' });

  const add = (to: Record<string, string | string[]>, k: string, v: string) => { const had = Object.hasOwn(to, k) ? to[k] : undefined; to[k] = had === undefined ? v : [...(Array.isArray(had) ? had : [had]), v]; };
  const callFor = (r: Request, params: string[]): WebsiteCall => { const u = new URL(r.url); const query: WebsiteCall['query'] = {}; for (const [k, v] of u.searchParams) add(query, k, v); return { method: r.method, path: u.pathname, params, query, form: {}, json: null }; };
  /**
   * Whether a request could be read in two ways: one here and by your `terms`, another by your handler. Then nothing is done, and it says why. `null`: it cannot.
   * A page asks for nothing of the kind by itself; an assistant that sends its own requests could, to get past what its customer allowed.
   */
  function twoWays(h: Headers, call: WebsiteCall | null, body: unknown, area: WebsiteArea<U> | null, name: string): string | null {
    if (OTHER_METHOD.some((x) => h.has(x)) || (call && (Object.hasOwn(call.query, '_method') || Object.hasOwn(call.form, '_method')))) return 'It asks for another method than the one it was sent with.';
    if (!call || !area) return null;
    if (!/^(?:identity)?$/i.test(h.get('content-encoding') ?? '')) return 'It was sent compressed.';
    if (body !== null) return 'What it sends is not a form or JSON by its own content type.';
    const only = Object.keys(call.form).length === 1 ? Object.entries(call.form)[0]! : null;
    if (only && /^\s*[{[]/.test(only[0])) return 'It sends JSON and calls it a form.';
    const more = area.risk === 'purchase' ? Object.keys(call.query).find((k) => !area.query?.includes(k)) : undefined;
    if (more === undefined) return null;
    d.note(new Error(`website.${name}: a purchase came with "${more.slice(0, 60)}" in its address and was refused, because your terms may not look at it. If they do, or if it changes nothing about what is bought, name it in the area's query.`));
    return 'Its address says more than this business expects for a purchase.';
  }
  async function callOf(r: Request, params: string[]): Promise<{ call: WebsiteCall; body: unknown } | null> {
    const call = callFor(r, params);
    if (Number(r.headers.get('content-length') ?? 0) > MOST) return null;
    const type = r.headers.get('content-type') ?? '';
    const chunks: Uint8Array[] = []; let size = 0;
    const reader = r.clone().body?.getReader();
    for (;;) { const x = await reader?.read(); if (!x || x.done) break; size += x.value.byteLength; if (size > MOST) { void reader!.cancel().catch(() => undefined); return null; } chunks.push(x.value); }
    const raw = Buffer.concat(chunks);
    const put = (k: string, v: string) => add(call.form, k, v);
    try {
      if (/^application\/x-www-form-urlencoded\b/i.test(type)) for (const [k, v] of new URLSearchParams(raw.toString('utf8'))) put(k, v);
      else if (/^multipart\/form-data\b/i.test(type)) { for (const [k, v] of await new Response(new Uint8Array(raw), { headers: { 'content-type': type } }).formData()) put(k, typeof v === 'string' ? v : `file:${sha(new Uint8Array(await v.arrayBuffer()))}`); }
      else if (/\bjson\b/i.test(type) && raw.byteLength) call.json = JSON.parse(raw.toString('utf8'));
      else if (raw.byteLength) return { call, body: sha(raw) };
    } catch { return null; }
    return { call, body: null };
  }
  /** The same for a Node request, before or after a body parser: what is read here is left where Express's own parsers put it. */
  async function nodeBody(q: IncomingMessage & { body?: unknown; _body?: boolean }, r: Request, params: string[]): Promise<{ call: WebsiteCall; body: unknown; files?: boolean } | null> {
    const type = String(q.headers['content-type'] ?? '');
    const call = callFor(r, params);
    if (/^multipart\/form-data\b/i.test(type)) return { call, body: null, files: true };
    const form = /^application\/x-www-form-urlencoded\b/i.test(type);
    if (q.body === undefined || !q.readableEnded) {
      if (q.readableEnded) return { call, body: null };
      const chunks: Buffer[] = []; let size = 0;
      for await (const c of q) { size += (c as Buffer).byteLength; if (size > MOST) return null; chunks.push(c as Buffer); }
      const raw = Buffer.concat(chunks);
      const read = await callOf(new Request(r.url, { method: r.method, headers: { 'content-type': type }, ...(raw.byteLength ? { body: new Uint8Array(raw) } : {}) }), params);
      if (read) { q.body = form ? read.call.form : read.call.json ?? (raw.byteLength ? raw : {}); q._body = true; }
      return read;
    }
    const b = q.body;
    if (form && isObj(b)) for (const [k, v] of Object.entries(b)) call.form[k] = Array.isArray(v) ? v.map(String) : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
    else if (isObj(b) || Array.isArray(b)) call.json = b;
    else if (typeof b === 'string' || b instanceof Uint8Array) return { call, body: sha(b) };
    return { call, body: null };
  }
  /** What is asked, for telling the same request again and for the owner's approval: the page and its fields, as hashes. */
  const inputOf = (c: WebsiteCall, body: unknown, area: WebsiteArea<U>): Record<string, unknown> => {
    if (area.same) return { same: area.same(c) ?? null };
    const fields = Object.fromEntries(Object.entries(c.form).filter(([k]) => !ONE_TIME.test(k)));
    return { method: c.method, path: c.path, ...(Object.keys(c.query).length ? { query: sha(JSON.stringify(Object.entries(c.query).sort(([a], [b]) => (a < b ? -1 : 1)))) } : {}), fields: sha(JSON.stringify(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)))), json: isObj(c.json) || Array.isArray(c.json) ? sha(JSON.stringify(c.json)) : c.json ?? null, body };
  };
  /** An assistant that calls tools numbers its requests itself; for a browser, each sending of a form is a request of its own, but for a purchase. */
  const onceOf = (area: WebsiteArea<U>, s: BrowserSession): string | null => (area.same ? null : s.m?.k ? s.m.k : area.risk === 'purchase' ? null : randomBytes(18).toString('base64url'));

  /**
   * What your handler's answer means. It was done when `done` says so. Without that nobody can know: 400 and above, and an address with one of your `notDone` names, are
   * a no; anything else is kept as sent and answered, so it is never sent twice, and page-tool.ts does not call it done.
   * unsure: it may as well be a no. Your names say how a no looks in an address, and there is none (a page like any other), it leads to another website or to your
   * sign-in, or the address says both. It is not sent again, and not counted as an outcome either.
   */
  async function judged(area: WebsiteArea<U>, answer: () => Response, url: string): Promise<Judged> {
    const a = answer(), on = onwardTo(a, url), to = on && on.host === new URL(url).host ? on : null;
    const said = on ? saidBy(on) : [], no = said.some((n) => area.notDone?.includes(n)), both = no && said.some((n) => SAYS_DONE.test(n));
    if ((no && !both) || !(area.done ? await area.done(answer()) : a.status < 400)) throw d.notDone('The website did not accept this.');
    const reference = await area.reference?.(answer());
    const unsure = !area.done && !reference && (both || (on ? to === null || TO_SIGN_IN.test(on.pathname) : !!area.notDone?.length));
    return { ...(reference ? { reference } : {}), ...(to ? { result: { to: `${to.pathname}${to.search}` } } : {}), ...(unsure ? { unsure } : {}) };
  }
  /** The same for what your own function gave back, without an address: done() reads it as JSON, and a `notDone` name is a field of it, such as { problem: 'full' }. */
  async function judgedValue(area: WebsiteArea<U>, v: unknown): Promise<Judged> {
    if (v instanceof Response) return judged(area, () => v.clone(), 'http://site.invalid/');
    const o = isObj(v) ? v : {};
    if (area.notDone?.some((n) => Object.hasOwn(o, n) && !!o[n]) || (area.done && !(await area.done(Response.json(v ?? null))))) throw d.notDone('The website did not accept this.');
    return !area.done && (sounds(o) || !!area.notDone?.length) ? { unsure: true } : {};
  }

  const api: Website<U> = {
    async user(source, own, area) {
      const now = inside.getStore();
      if (now) return now.user as U;
      const f = await find(source);
      if (f.is === 'nobody' || (f.is === 'agent' && !f.s.g)) return own ? (await own()) ?? null : null;
      if (f.is !== 'agent') return null;
      const h = headersOf(source);
      // Said by headers() in your own middleware, for this browser: a header from outside does not hold.
      const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{32})$/.exec(h.get(PAGE) ?? '');
      const page = m && timingSafeEqual(Buffer.from(m[2]!), Buffer.from(pageMac(f.id, m[1]!))) ? Buffer.from(m[1]!, 'base64url').toString('utf8').split(' ') : null;
      const method = page?.[0] ?? (source instanceof Headers ? 'GET' : source.method ?? 'GET');
      // Anything that sends something goes through protect() or act(), where the owner's rules and the customer's limits are: until then nobody is signed in.
      if (!reading(method) || h.has('content-type') || h.has('next-action')) return null;
      const url = page?.[1] ?? (source instanceof Headers ? undefined : (source as { originalUrl?: string }).originalUrl ?? source.url);
      const path = url ? new URL(url, 'http://site.invalid').pathname : null;
      const name = area ?? (path !== null ? areaAt(patterns, method, path)?.area : undefined);
      if (!name || !Object.hasOwn(d.areas, name)) return null;
      const o = await look(f, name, path);
      return 'status' in o ? null : o.user as U;
    },
    headers(r) {
      const h = new Headers(r.headers);
      h.delete(PAGE);
      const v = (h.get('cookie') ?? '').split(';').map((x) => x.trim()).find((x) => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      if (!key || !v || v.length !== 78) return h;
      const page = Buffer.from(`${r.method} ${new URL(r.url).pathname}`).toString('base64url');
      h.set(PAGE, `${page}.${pageMac(v.slice(0, 45), page)}`);
      return h;
    },
    async agent(source) { const f = await find(source); return f.is === 'agent' ? { name: f.s.m ? f.s.m.kh ?? (f.s.m.v ? f.s.h : null) : f.s.h, signedIn: !!f.s.g, session: f.s.s } : null; },
    own(r) { const path = new URL(r.url).pathname; return OURS.test(path) || (!path.startsWith('/.well-known/') && isOwn(path)); },
    async guard(r) {
      const f0 = headersOf(r).get('cookie')?.includes(`${cookieName}=`);
      if (!f0) return null;
      const path = new URL(r.url).pathname;
      const at = areaAt(patterns, r.method, path);
      if ((!at && reading(r.method)) || isOwn(path)) return null;
      const f = await find(r);
      if (f.is === 'nobody' || (f.is === 'agent' && !f.s.g)) return null;
      if (f.is !== 'agent') return ended(r, f);
      if (!at) return say(r, 403, 'Not something an assistant may do here', 'This website does not let assistants do this. Nothing new was done by this call.');
      if (reading(r.method)) { const o = await look(f, at.area, path); return 'status' in o ? refusal(r, at.area, o) : null; }
      // A change is decided once, in protect(): here only whether the customer allowed it at all.
      const t = await tokenFor(f.s, at.area);
      return 'status' in t ? refusal(r, at.area, t) : null;
    },
    protect(handler) {
      return async (r, ...rest) => {
        const path = new URL(r.url).pathname;
        if (isOwn(path)) return handler(r, ...rest);
        const f = await find(r);
        if (f.is === 'nobody' || (f.is === 'agent' && !f.s.g)) return handler(r, ...rest);
        const at = areaAt(patterns, r.method, path);
        const odd = twoWays(r.headers, callFor(r, []), null, null, '');
        if (odd) return say(r, 400, 'Not done', `${odd} Nothing new was done by this call.`);
        // A page for everybody stays one, whatever became of the sign-in: nobody is signed in on it.
        if (reading(r.method) && !at) return inside.run({ user: null }, () => handler(r, ...rest));
        if (f.is !== 'agent') return ended(r, f);
        if (reading(r.method)) {
          const o = await look(f, at!.area, path);
          return 'status' in o ? refusal(r, at!.area, o) : inside.run({ user: o.user }, () => handler(r, ...rest));
        }
        if (!at) return say(r, 403, 'Not something an assistant may do here', 'This website does not let assistants do this. Nothing new was done by this call.');
        const area = d.areas[at.area]!;
        const got = await callOf(r, at.params);
        if (!got) return say(r, 413, 'Not done', 'The form could not be read, or is too large for an assistant. Nothing new was done by this call.');
        const two = twoWays(r.headers, got.call, got.body, area, at.area);
        if (two) return say(r, 422, 'Not done', `${two} Nothing new was done by this call.`);
        let answer: Response | null = null; let broke: { e: unknown } | null = null;
        const page: PageCall = { call: got.call, run: async () => {
          let given: Response;
          try { given = answer = await inside.run({ user: page.user }, () => handler(r, ...rest)); } catch (e) { broke = { e }; const thrown = thrownAnswer(e); if (!thrown) throw e; given = thrown; }
          if (given.status >= 500) throw new Error(`${at.area}: your handler answered ${given.status}`);
          return judged(area, () => given.clone(), r.url);
        } };
        const o = await decided(f, () => enter(f, at.area, inputOf(got.call, got.body, area), onceOf(area, f.s), false, page));
        // Your own error handling sees your own error, as it does for people; and Next.js its redirect.
        if (broke) throw (broke as { e: unknown }).e;
        return answer ?? refusal(r, at.area, o);
      };
    },
    front(next, yours) {
      if (typeof next?.next !== 'function' || (yours !== undefined && typeof yours !== 'function')) throw new Error('website.front needs NextResponse, then the function that runs in front of your site today, when there is one: website.front(NextResponse, yours).');
      const mine = yours as ((r: Request, ...rest: unknown[]) => unknown) | undefined;
      return async (r, ...rest) => {
        const ours = api.own(r);
        const stop = ours ? null : await api.guard(r);
        if (stop) return stop;
        const headers = api.headers(r);
        const on = () => next.next({ request: { headers } });
        if (!mine) return on();
        // Past guard(), an area here means that the customer allowed it. Everywhere else yours decides alone.
        const area = !ours && (headersOf(r).get('cookie') ?? '').includes(`${cookieName}=`) ? areaAt(patterns, r.method, new URL(r.url).pathname) : null;
        const f = area ? await find(r) : null;
        if (!ours && (f?.is !== 'agent' || !f.s.g)) return await mine(r, ...rest) as Response;
        // Which page this is, also where yours hands the request on itself.
        const page = headers.get(PAGE); if (page) r.headers.set(PAGE, page);
        const answer = await mine(r, ...rest) as Response | null | undefined;
        if (!answer) return on();
        if (!turnedAway(answer, r.url)) return answer;
        for (const k of [...headers.keys()]) if (!PLAIN.test(k)) headers.delete(k);
        return on();
      };
    },
    connect(o) {
      if (typeof o?.become !== 'function' || !Array.isArray(o.loginCookies)) throw new Error('website.connect needs become(request, user) and loginCookies: how your own code sees who is signed in, and the cookies of your own sign-in.');
      const login = new Set(o.loginCookies);
      return async (q, a, next) => {
        const x = q as IncomingMessage & { originalUrl?: string; body?: unknown; _body?: boolean } & Record<string, unknown>;
        if (!(q.headers.cookie ?? '').includes(`${cookieName}=`)) { next(); return; }
        const method = q.method ?? 'GET';
        const say_ = async (r: Response) => { a.writeHead(r.status, Object.fromEntries(r.headers)); a.end(method === 'HEAD' ? undefined : Buffer.from(await r.arrayBuffer())); };
        let went = false;
        const go = (user: U | null) => inside.run({ user }, async () => { await o.become(x, user); went = true; next(); });
        try {
          const host = q.headers.host ?? 'localhost';
          const headers = headersOf({ headers: q.headers });
          // Some proxies write the whole address in the first line. It is never an area here, whatever it says: an assistant's browser sends the path.
          const target = x.originalUrl ?? q.url ?? '/';
          const r = new Request(`http://${/^[\w.:[\]-]+$/.test(host) ? host : 'localhost'}${target.startsWith('/') ? target : '/'}`, { method: reading(method) ? 'GET' : method, headers });
          // As your server's routes read it: an address with dots in it is another page there than it is here.
          const asked = target.split(/[?#]/)[0]!, path = new URL(r.url).pathname, plain = asked === path && onePage(path);
          if (plain && isOwn(path)) { next(); return; }
          const f = await find(r);
          if (f.is === 'nobody' || (f.is === 'agent' && !f.s.g)) { next(); return; }
          const kept = q.headers.cookie!.split(';').filter((c) => !login.has(c.split('=')[0]!.trim())).join(';');
          q.headers.cookie = kept;
          if (x.cookies && typeof x.cookies === 'object') for (const c of login) delete (x.cookies as Record<string, unknown>)[c];
          const at = plain ? areaAt(patterns, method, path) : null;
          const odd = twoWays(headers, callFor(r, []), null, null, '');
          if (odd) { await say_(say(r, 400, 'Not done', `${odd} Nothing new was done by this call.`)); return; }
          if (reading(method) && !at) { await go(null); return; }
          if (f.is !== 'agent') { await say_(ended(r, f)); return; }
          if (reading(method)) { const seen = await look(f, at!.area, path); if ('status' in seen) await say_(refusal(r, at!.area, seen)); else await go(seen.user as U); return; }
          if (!at) { await say_(say(r, 403, 'Not something an assistant may do here', 'This website does not let assistants do this. Nothing new was done by this call.')); return; }
          const area = d.areas[at.area]!;
          const got = await nodeBody(x, r, at.params);
          // A form with files is left for your own code to read, so two of them cannot be told apart here: that is not enough for something that costs money.
          if (!got || (got.files && area.risk === 'purchase')) { await say_(say(r, 413, 'Not done', 'The form could not be read, or is too large for an assistant. Nothing new was done by this call.')); return; }
          const two = twoWays(headers, got.call, got.body, area, at.area);
          if (two) { await say_(say(r, 422, 'Not done', `${two} Nothing new was done by this call.`)); return; }
          // Where done() or reference() read your route's answer, it is kept as it is sent, and nothing packs it on the way.
          const reads = !!(area.done ?? area.reference), body = reads ? keepBody(a) : () => new Uint8Array();
          if (reads) delete q.headers['accept-encoding'];
          const page: PageCall = { call: got.call, run: async () => {
            const sent = new Promise<void>((resolve) => { a.once('close', resolve); a.once('finish', resolve); });
            await go((page.user ?? null) as U | null);
            await sent;
            if (!a.writableFinished || a.statusCode >= 500) throw new Error(`${at.area}: your route ${a.writableFinished ? `answered ${a.statusCode}` : 'did not finish its answer'}`);
            const h = new Headers(); for (const [k, v] of Object.entries(a.getHeaders())) if (v !== undefined && k !== 'set-cookie') h.set(k, String(v));
            const kept_ = body(), status = a.statusCode < 200 ? 200 : a.statusCode;
            if (kept_ === null) throw new Error(`${at.area}: your route's answer is too long, or packed by the route itself, so done() and reference() could not read it.`);
            return judged(area, () => new Response(kept_.byteLength && ![204, 205, 304].includes(status) ? kept_ as Uint8Array<ArrayBuffer> : null, { status, headers: h }), r.url);
          } };
          const o2 = await decided(f, () => enter(f, at.area, inputOf(got.call, got.body, area), onceOf(area, f.s), false, page));
          if (!went) await say_(refusal(r, at.area, o2));
        } catch (e) { if (went) d.note(e); else next(e); }
      };
    },
    async act<R>(name: string, source: WebsiteSource, input: unknown, work: () => R | Promise<R>): Promise<Outcome<R>> {
      const area = Object.hasOwn(d.areas, name) ? d.areas[name] : undefined;
      if (!area) throw new Error(`website.act: there is no area ${name}.`);
      const f = await find(source);
      if (f.is === 'nobody' || (f.is === 'agent' && !f.s.g)) return { status: 'done', reference: null, result: await work(), again: false };
      if (f.is === 'away') return { status: 'unavailable', message: 'It could not be checked just now who this assistant acts for, so nothing new was done by this call. Send the same request again in a moment.' };
      if (f.is === 'ended') return { status: 'refused', reason: 'sign_in', message: 'This assistant\'s sign-in has ended. Nothing new was done by this call. If this was a second try, the first may have been carried out: the person\'s own pages say.' };
      const call: WebsiteCall = { method: 'POST', path: '', params: [], query: {}, form: {}, json: input ?? null };
      let result: R | null = null, thrown: { e: unknown } | null = null;
      // A server action ends with redirect() or notFound(), which Next.js has to see: it is an answer, and is thrown on once it has been written down.
      const page: PageCall = { call, run: async () => { try { result = await inside.run({ user: page.user }, async () => work()); } catch (e) { const a = thrownAnswer(e); if (!a) throw e; thrown = { e }; return judged(area, () => a.clone(), 'http://site.invalid/'); } return area.risk === 'read' ? {} : judgedValue(area, result); } };
      const go = () => enter(f, name, area.same ? { same: area.same(call) ?? null } : { act: name, input: sha(JSON.stringify(input ?? null)) }, area.risk === 'read' ? null : onceOf(area, f.s), false, page);
      const o = area.risk === 'read' ? await go() : await decided(f, go);
      if (thrown) throw (thrown as { e: unknown }).e;
      return o.status === 'done' ? { ...o, result: result as R } : o;
    },
    async end(source) {
      const f = await find(source);
      if (f.is === 'agent') await d.store.swap(recordKey(f.id), f.raw, null, 0).catch((e: unknown) => d.note(e));
      return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
    },
  };
  return {
    api, cookieName, secure,
    tools: {
      areas: d.areas, patterns, isOwn, turnedAway, sealPerson: (user) => person?.hide(user) ?? null,
      async look(s, area) { const o = await look({ is: 'agent', id: '', raw: '', s }, area, null); return 'status' in o ? o : { status: 'done', reference: null, result: null, again: false }; },
      said: (cookie) => saidFor(valueOf(cookie)),
      async verdict(cookie) {
        const at = verdictKey(valueOf(cookie)?.slice(0, 45) ?? '');
        try {
          for (let i = 0; ; i += 1) {
            const v = await d.store.claim(at, 'asked', 5);
            if (v === null || v === 'asked') { await d.store.swap(at, 'asked', null, 0); return null; }
            if (v !== BEGUN) { await d.store.swap(at, v, null, 0); return JSON.parse(v) as Outcome; }
            // The page has answered, and what became of it is being written down.
            if (i === 9) return { status: 'unknown', message: '' };
            await new Promise((ok) => { setTimeout(ok, Math.min(10 * 2 ** i, 1000)); });
          }
        } catch (e) { d.note(e); return { status: 'unknown', message: '' }; }
      },
      async wired(page, is) {
        const at = `web-wired|${sha(`${d.scope}|${page}`)}`;
        try {
          const v = await d.store.claim(at, is ?? 'asked', is === 'yes' ? 30 * 86_400 : is ? 600 : 5);
          if (is === undefined && (v === null || v === 'asked')) { await d.store.swap(at, 'asked', null, 0); return null; }
          if (is === 'yes' && v !== null && v !== 'yes') await d.store.swap(at, v, 'yes', 30 * 86_400);
          if (is === 'no' && v === 'asked') await d.store.swap(at, v, 'no', 600);
          return is === 'yes' || v === 'yes' ? 'yes' : v === 'no' || is === 'no' ? 'no' : null;
        } catch (e) { d.note(e); return null; }
      },
      async close(cookie) { const f = await find(new Headers({ cookie })); if (f.is === 'agent') await d.store.swap(recordKey(f.id), f.raw, null, 0).catch((e: unknown) => d.note(e)); },
    },
    async open(s) {
      if (!key) throw new Error('website: an assistant signs in with a grant of yours, so give grants.signingKey.');
      const id = `${s.g ? 's' : 'o'}.${randomBytes(32).toString('base64url')}`;
      const seconds = Math.floor(s.e - Date.now() / 1000);
      if (seconds < 1 || (await d.store.claim(recordKey(id), JSON.stringify(s), seconds)) !== null) throw new Error('website: the sign-in could not be kept.');
      return `${cookieName}=${id}.${mac(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
    },
  };
}
