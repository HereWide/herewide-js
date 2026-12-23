/**
 * HereWide Actions: define what your business can do once, and offer it to your website, your API, MCP clients and browser agents (WebMCP). Your code, your
 * database and your prices stay yours: this is the part around them that is the same for everybody and easy to get wrong.
 *
 *   import { createActions } from 'herewide/actions';
 *   export const actions = createActions({ standalone: true });     // on its own: no account, nothing leaves your server
 *   export const actions = createActions();                         // with HereWide: HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY (scope activity.write)
 *
 *   actions.define({
 *     name: 'book_cabin', title: 'Book a cabin', description: 'Books one night in a cabin and returns the booking number.', risk: 'purchase',
 *     access: 'signed-in',                                                                              // who may call it. Not said: nobody
 *     input: { cabin: { type: 'string', enum: ['loch', 'glen'] }, night: { type: 'string', format: 'date' } },
 *     terms: async ({ cabin }) => ({ amountMinor: await priceOf(cabin), currency: 'GBP', quantity: 1 }),   // your price, never the agent's
 *     run: async ({ cabin, night }, { idempotencyKey }) => ({ reference: await book(cabin, night, idempotencyKey), result: { night } }),
 *   });
 *
 *   export const { GET, POST } = actions.http('/api/actions');   // app/api/actions/[[...path]]/route.ts
 *
 * That one route serves: POST /api/actions/book_cabin (REST), POST /api/actions/mcp (an MCP server), GET /api/actions/webmcp.js (registers the actions with a
 * browser that has WebMCP) and GET /api/actions/openapi.json. Standard protocols only; nothing of HereWide's own is spoken to the agent.
 *
 * On its own: one definition for every way in, input checked, who may call, limits and a policy of your own, the same request carried out once (across restarts
 * and servers, with a store they share), and an event for your log. With HereWide, on top and without changing an action: rules an owner changes without a
 * deployment, approvals by a person, limits counted over every server, agents blocked or paused, a record that shows tampering, and what it all brought in.
 *
 * If HereWide cannot be reached, nothing that changes something runs, and nothing that is not public is read. What HereWide gets: the action's name, the agent's
 * name and whether you proved it, a hash of the terms, the amount, the outcome with your reference and, if you write one, a short summary for the owner.
 * With `outcome: 'enquiry_submitted'` (or booking_confirmed, order_completed...) on a definition, each request is also a business outcome: attempted,
 * confirmed or failed, once per request id, tied to the agent action and the way it came in, never with the input or the person.
 *
 * An API you already have needs no rewriting: fromOpenAPI(description, { baseUrl, operations }) makes these definitions from it (openapi.ts). And where two
 * actions form a checkout (one prices, one orders), actions.ucp() adds a UCP business profile and UCP checkout on top, under the same rules (ucp.ts).
 *
 * Status: implemented and locally tested with the official MCP TypeScript client and with Chrome's WebMCP. No dependencies.
 */
import * as nodeCrypto from 'node:crypto';
import { createHash, randomUUID } from 'node:crypto';
import { httpHandlers, type HttpHandlers, type HttpOptions } from './http';
import { ucpHandlers, type UcpHandlers, type UcpOptions } from './ucp';
import { memoryStore, type Store } from './store';
import { grantRuntime, type GrantContext, type GrantIssuer, type GrantOptions, type Grants } from './grants';
import { inputShape, type InputShape, type JsonSchema, type Problem, type StandardSchema } from './schema';

export type { HttpHandlers, HttpOptions } from './http';
export type { AuthorizationServerOptions } from './oauth';
export type { UcpHandlers, UcpOptions, UcpOrder, UcpPrice } from './ucp';
export { hostedCommerce, type HostedCommerceOptions, type HostedOrder, type HostedPrice } from './hosted-commerce';
export { fromOpenAPI, type ImportedApi, type OpenApiImportOptions, type OpenApiOperation } from './openapi';
export type { JsonSchema, Problem, StandardSchema } from './schema';
export { memoryStore, redisStore, sqliteStore, sqlStore, sqlStoreSchema, type RedisCommand, type SqliteDatabase, type SqlQuery, type Store } from './store';
export { signAgentRequest, verifySignatures, type AgentSigning, type AgentVerifier, type SignatureOptions } from './identity';
export { reportOutcome, type OutcomeAnswer, type OutcomeReport } from './report-outcome';
export { visitorFrom, VISITOR_COOKIE, type VisitorSource } from './visitor';
export { GRANT_TYPE, grantKey, grantToken, protectedResourceMetadata, type ResourceMetadataOptions, type GrantContext, type GrantLimits, type GrantOptions, type Grants, type GrantSummary, type GrantTrust, type IssuedGrant, type IssueRequest } from './grants';

/** read: nothing changes. write: something changes. purchase: money or a booking. */
export type Risk = 'read' | 'write' | 'purchase';
export type Via = 'rest' | 'mcp' | 'webmcp' | 'ucp' | 'website';
/** A payment credential the caller handed over for one request (a UCP Complete). Pass it to your payment provider. It is never kept, logged, hashed or sent to HereWide. */
export interface Payment { handlerId: string; instrumentId: string; type: string; token: string | null; credentialType: string | null }
/** What an action would do, worked out by your own server. The amount here is the one the business's limits apply to. */
export interface Terms { amountMinor?: number; currency?: string; /** The most of any one item. */ quantity?: number; /** Anything else that makes this a different order, such as the delivery address's id. Hashed, never sent. */ also?: unknown; /** What the owner reads when asked to approve, such as "Loch cabin, 4 June 2027". This is sent: never put a person in it. */ summary?: string }
/** verified: you proved who the agent is (its signature, a credential of yours). declared: it says so, and anybody can. unknown: it gave no name. */
export type Identity = 'verified' | 'declared' | 'unknown';
export interface Caller<U = unknown> { via: Via; /** The program that is calling, never a person. Rely on it only when identity is 'verified'. */ agent: string | null; identity: Identity; /** Whoever your own authentication found, or the person who gave the agent a grant. */ user: U | null; /** Set when the agent acts for that person under a grant of theirs (see grants). */ grant?: GrantContext }
/** Who may call an action from outside your own code: everybody; somebody signed in; an agent that proved who it is; either of them; or whatever your function says. */
export type Access<U = unknown> = 'public' | 'signed-in' | 'verified-agent' | ReadonlyArray<'signed-in' | 'verified-agent'> | ((caller: Caller<U>) => boolean | Promise<boolean>);
export interface RunContext<U = unknown> extends Caller<U> { /** The same for every try of one request, also when the price has moved since: pass it to your payment provider. */ idempotencyKey: string; terms: Terms; /** Set when the business approved exactly this. */ approvalId: string | null; /** Set only when the caller paid with this request (UCP Complete). */ payment: Payment | null }
/** What was sold, for HereWide's exact checks (wrong totals, wrong prices, overselling). Identifiers only, never a name. */
export interface SaleReport { kind?: 'purchase' | 'booking' | 'subscription' | 'other'; lines?: Array<{ item: string; quantity?: number; unitAmountMinor?: number; listAmountMinor?: number; available?: number; slot?: string }>; taxMinor?: number; deliveryMinor?: number; discountMinor?: number; /** Charged on top, for nothing that is an item: a booking fee, payment handling. */ feesMinor?: number; chargedMinor?: number; customerRef?: string; visitorId?: string | null }
export interface Done<R = unknown> { /** Your own order or booking number. */ reference?: string; result?: R; /** Also report it as a confirmed sale (the API key then needs analytics.write too). Needs a reference and an amount. */ sale?: SaleReport; /** With `outcome` on the definition: where this one came from, as far as your server knows. */ attribution?: OutcomeHints }

export interface ActionDefinition<I, R, U> {
  /** Letters, digits and _ only, such as book_cabin. `buy`, `book`, `cancel`, `browse`, `basket` and `read_order` follow the business's rule of that name. */
  name: string;
  title?: string;
  description: string;
  risk: Risk;
  /**
   * Who may call it over REST, MCP and WebMCP. Not said: nobody. It is then not listed, described or served, and only the function that define() returns can run it.
   * Anything but 'public' is treated as confidential: when HereWide's rules cannot be checked, it is not read either.
   */
  access?: Access<U>;
  /**
   * Must give the same for the same input: a default of "now" or a random number belongs in `run`. Otherwise every try of a signed-in person is a new request.
   * A schema (Zod 4.2 or later, or any Standard Schema with JSON Schema output), JSON Schema, or just the properties.
   */
  input: StandardSchema<unknown, I> | JsonSchema;
  /** Needed for a purchase. Runs before anything else of yours, and must change nothing. */
  terms?: (input: I, caller: Caller<U>) => Terms | Promise<Terms>;
  run: (input: I, context: RunContext<U>) => Done<R> | Promise<Done<R>>;
  /**
   * Looks a request up in your own records by its idempotencyKey: what it did, or null when it did nothing. It settles a request that was cut off (a crash, a
   * lost connection), which nobody but your records can.
   */
  find?: (idempotencyKey: string, input: I, caller: Caller<U>) => Done<R> | null | Promise<Done<R> | null>;
  /** True when the result holds text other people wrote, such as reviews. Browser agents are told not to take it for instructions. */
  untrusted?: boolean;
  /** Which rule of the business applies, when its name is not the action's own. */
  rule?: 'browse' | 'basket' | 'buy' | 'book' | 'cancel' | 'read_order';
  /** In which ways it is offered to those who may call it. Default: all. */
  offer?: { rest?: boolean; mcp?: boolean; webmcp?: boolean };
  /**
   * With HereWide: also report each request as a business outcome of this type (the API key then needs analytics.write too). Confirmed when it is done,
   * failed when you throw NotDone, attempted when nobody can tell. Keyed by the request id, so a retry is never a second outcome. Tied to the agent action
   * and the channel it came in through; the amount is the one in the terms. Nothing of the input or the person is sent.
   */
  outcome?: ActionOutcome;
}
/** The business outcome an action produces. */
export type ActionOutcome = 'enquiry_submitted' | 'enquiry_qualified' | 'quote_accepted' | 'booking_confirmed' | 'order_placed' | 'order_completed' | 'payment_confirmed' | 'subscription_started' | 'refund_recorded' | 'revenue';
const OUTCOMES: readonly string[] = ['enquiry_submitted', 'enquiry_qualified', 'quote_accepted', 'booking_confirmed', 'order_placed', 'order_completed', 'payment_confirmed', 'subscription_started', 'refund_recorded', 'revenue'];
/** Types that need an amount from the terms. */
const OUTCOME_NEEDS_AMOUNT = new Set(['payment_confirmed', 'refund_recorded', 'revenue']);
/** What your server knows about where the person came from, for an action's outcome. Leave out what it does not know: it is shown as unknown. */
export interface OutcomeHints { /** herewide.visitor(), read from your own cookie; used only while that visitor's consent allows analytics. */ visitorId?: string | null; utmSource?: string; utmMedium?: string; utmCampaign?: string; referrerHost?: string; /** The version of your website that served it. */ release?: string }
export interface Action { name: string; title: string; description: string; risk: Risk; /** 'nobody' until the definition says otherwise. */ access: 'nobody' | 'public' | 'signed-in' | 'verified-agent' | 'signed-in or verified-agent' | 'your function'; rule: string; untrusted: boolean; shape: InputShape; offer: { rest: boolean; mcp: boolean; webmcp: boolean } }

/** What your `terms` said it costs, with the text to show a person. An assistant that is not told the price makes one up: a real one said "£0". */
export interface Total { amountMinor: number; currency: string; text: string }
export function totalOf(t: Terms | undefined): Total | undefined {
  if (t?.amountMinor === undefined || !t.currency) return undefined;
  try {
    const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency: t.currency });
    return { amountMinor: t.amountMinor, currency: t.currency, text: f.format(t.amountMinor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2)) };
  } catch { return undefined; }
}
export type Outcome<R = unknown> =
  | { status: 'done'; reference: string | null; result: R | null; /** The answer to an earlier try of this same request. */ again: boolean; /** What it cost, where your terms say. */ total?: Total }
  | { status: 'waiting'; message: string; approvalId: string | null; /** What it will cost once approved. */ total?: Total }
  | { status: 'refused'; reason: string; message: string }
  | { status: 'invalid'; message: string; problems: Problem[] }
  | { status: 'failed'; message: string }
  | { status: 'unknown'; message: string }
  | { status: 'unavailable'; message: string };

/** Throw this from `run` when you are certain nothing happened (sold out, card declined). The request can then be tried again. */
export class NotDone extends Error {
  constructor(message: string) { super(message); this.name = 'NotDone'; }
}

/** One request, asked of your own policy before HereWide and before your code. */
export interface PolicyRequest<U = unknown> extends Caller<U> { action: string; risk: Risk; terms: Terms; /** The same for exactly this order: keep an approval of your own under it. */ termsHash: string }
export type PolicyAnswer = 'allow' | 'wait' | 'refuse' | { refuse: string };
/** What happened, for your own log. Never the input, the result or the person. */
export interface ActionEvent { at: string; action: string; risk: Risk; via: Via; agent: string | null; identity: Identity; status: Outcome['status']; reason: string | null; again: boolean; reference: string | null; amountMinor: number | null; currency: string | null; ms: number; /** Only under a grant: its id, a hash of the person's id (never the id), the agent it was given to, and whether that agent has to prove who it is. */ grant?: { id: string; user: string; agent: string; verified: boolean } }
export type Step = 'access' | 'policy' | 'decide' | 'terms' | 'run' | 'find' | 'report' | 'store' | 'sale' | 'outcome';

export interface Business { name: string; /** One sentence: what it sells or does, and where. */ about?: string; /** Your website. */ url?: string }
export interface ActionsOptions<U> {
  /** True: without HereWide. Nothing is sent anywhere; limits, policy, store and onEvent are yours. Said on purpose, so that a missing key never switches the rules off. */
  standalone?: boolean;
  /** Your project key (pk_…). Default: HEREWIDE_PROJECT_KEY. */
  projectKey?: string;
  /** A server API key with the scope activity.write. Default: HEREWIDE_API_KEY. Never in a browser. */
  apiKey?: string;
  /** Default: HEREWIDE_API_URL, then https://herewide.com. */
  baseUrl?: string;
  /**
   * Whose tools these are, in the words your customers use: { name: 'Two Cabins', about: 'Two holiday cabins by the loch', url: 'https://cabins.example' }. AI
   * assistants are told this when they connect. Without it they see only your host name, and a real assistant asked to book at a business it was already
   * connected to searched the web instead (22 December 2026).
   */
  business?: Business;
  /** Who is signed in, by your own authentication. Given to your actions as context.user. Throw to refuse the request. */
  user?: (request: Request) => U | null | Promise<U | null>;
  /** What makes a user the same person next time. Default: the user itself when it is text or a number, else its id, sub, userId or user_id. Never the whole session: anything in it that changes would make every try a new order. */
  userId?: (user: U) => string | number;
  /** Keeps your requests apart from those of others in the same store, when several businesses or environments share one. Default: your project key, or nothing on its own. */
  namespace?: string;
  /**
   * How many requests a minute one server takes from callers nobody can tell apart, so that one of them cannot use up what the others need. Default: 300 changes, and
   * as many reads of public actions as come. Callers who are signed in or proved are not counted. Limits for each address belong in front of your server.
   */
  perMinute?: { publicReads?: number; unknownChanges?: number };
  /** Where requests are kept so that each is carried out once. Default: in this process. With several servers, or to survive a restart: sqlStore, redisStore or sqliteStore. */
  store?: Store;
  /** For how many days a request id is remembered by your store. Default 1. */
  rememberDays?: number;
  /** The most an agent may ever buy at once, whatever else is set: refused on your server, before anybody is asked. */
  limits?: { currency: string; maxAmountMinor?: number; maxQuantity?: number };
  /** Your own last word on a request by an agent: 'wait' until you have approved it, 'refuse', or 'allow'. If it fails, nothing happens. */
  policy?: (request: PolicyRequest<U>) => PolicyAnswer | Promise<PolicyAnswer>;
  /** Told about every call once it has been answered. */
  onEvent?: (event: ActionEvent) => void;
  /** How long to wait for HereWide's decision. Default 4000 ms. After that, nothing that changes something runs. */
  timeoutMs?: number;
  /** Told about problems with HereWide or your own code, for your log. Never shown to the caller. Default: one line on console.error. */
  onError?: (error: unknown, about: { action: string; step: Step }) => void;
  fetch?: typeof fetch;
  /** Let a person allow one agent to do some actions for them, within limits, until they withdraw it (OAuth access tokens: RFC 9068, 9396, 8693). Not given: no grant is accepted. */
  grants?: GrantOptions<U>;
}
export interface Actions<U = unknown> {
  define<I = Record<string, unknown>, R = unknown>(d: ActionDefinition<I, R, U>): (input: I, caller?: { user?: U | null; idempotencyKey?: string }) => Promise<Outcome<R>>;
  list(): Action[];
  /** One call, as every interface makes it. */
  call(name: string, input: unknown, caller: Omit<Caller<U>, 'identity'> & { identity?: Identity; idempotencyKey?: string | null; /** The total the caller was shown: refused, and nothing done, when your own terms now say otherwise. */ expect?: { amountMinor: number; currency: string }; /** Or how to take it: asked once, after everything else has said yes and right before your code runs. It throws NotDone when it is declined. */ payment?: Payment | (() => Promise<Payment>) | null; /** A grant the agent sent (the bearer token): checked here, on every call. */ grantToken?: string | null }): Promise<Outcome>;
  /** Whether this caller may call that action, by its access. */
  allows(name: string, caller: Caller<U> & { grantToken?: string | null }): Promise<boolean>;
  /** Grants: issue one after your consent page, list, revoke, or turn delegation off. */
  grants: Grants<U>;
  /** Asks HereWide whether the keys are right, so that a wrong one is found when your server starts and not with the first order. */
  check(): Promise<{ ok: boolean; message: string }>;
  http(basePath: string, options?: HttpOptions): HttpHandlers;
  /** A UCP business profile (/.well-known/ucp) and UCP checkout, mapped onto two of your actions: one that prices an item, one that places the order. */
  ucp(basePath: string, options: UcpOptions): UcpHandlers;
}

/** One text for one value. Anything that has no such text (a Map, a class of yours) is refused: two different orders must never look the same. */
function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (typeof v === 'bigint') return `${v}n`;
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return JSON.stringify(v);
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `date(${v.toISOString()})`;
  if (Array.isArray(v)) { let out = '['; for (let i = 0; i < v.length; i += 1) out += (i ? ',' : '') + canonical(v[i]); return `${out}]`; }
  const proto: unknown = typeof v === 'object' ? Object.getPrototypeOf(v) : undefined;
  if (proto === null || proto === Object.prototype) {
    // The same text as before (keys in code unit order, nothing for undefined), built without the intermediate lists: this runs for every request, twice.
    const o = v as Record<string, unknown>;
    let out = '{', first = true;
    for (const k of Object.keys(o).sort()) { const x = o[k]; if (x === undefined) continue; out += `${first ? '' : ','}${JSON.stringify(k)}:${canonical(x)}`; first = false; }
    return `${out}}`;
  }
  throw new Error('A value in the input or the terms cannot be told apart from others of its kind. Use text, numbers, lists, plain objects or dates.');
}
// crypto.hash (Node 21.7 and later) is one call where createHash is three, and about 40 % faster for short texts; the same digest.
const oneShot = (nodeCrypto as { hash?: (algorithm: string, data: string, encoding: 'base64url') => string }).hash;
const sha = (s: string): string => (oneShot ? oneShot('sha256', s, 'base64url') : createHash('sha256').update(s).digest('base64url'));
/** The hash of a person's id, remembered: it is the same every time, and every request asks twice (who may, then whose request). Bounded, so many people cannot grow it without end. */
const people = new Map<string, string>();
const personHash = (id: string): string => {
  let h = people.get(id);
  if (h === undefined) { h = sha(`user|${id}`); if (people.size >= 5000) people.clear(); people.set(id, h); }
  return h;
};
const RULES = new Set(['browse', 'basket', 'buy', 'book', 'cancel', 'read_order']);
const DAY = 86_400;
/** How long a request may be without a decision before another try takes it over, and how long after it began your records can be trusted to show what it did. */
const ASKING = 60, SETTLED_MS = 600_000;
/** A try that is still being asked about says so this often, and one that has not for this long is a server that died: the next try takes its place, not a minute later. */
const RENEW_MS = 3000, STALE_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const UNSURE = 'It is not certain whether this was carried out. Do not send it as a new request: ask the business.';
const BUSY = 'An earlier try of this request may still be being carried out. Send exactly the same request again in a minute, with the same id.';
const LAPSED = 'The earlier try did not go through and nothing was done. Send it again.';
const CLOSED = 'The rules of this business could not be checked just now, so nothing was done. Try again in a moment.';
/** What a request may go on with; `before`: the same request was already let through once. */
interface Go { decisionId: string | null; approvalId: string | null; before?: { reason: string; reference: string | null; heldSeconds: number | null } }

/** What an agent is told. Short, true, and what to do next. */
const SAYS: Record<string, string> = {
  agent_blocked: 'This business does not accept requests from this assistant.', agent_paused: 'This business has paused requests from this assistant for now.',
  action_off: 'This business does not let assistants do this.', agent_unknown: 'This business accepts only assistants it knows and that prove who they are.', agent_not_verified: 'This is only for assistants that prove who they are with a signed request.', sign_in: 'Sign in first.', not_allowed: 'You may not do this here.', over_quantity: 'That is more of one item than this business sells to an assistant in one order.',
  over_order_limit: 'That is more than this business accepts from an assistant in one order.', daily_limit: 'This assistant has reached the number of orders this business accepts in a day.',
  declined: 'The business looked at this and said no. Do not send it again.', too_many_waiting: 'The business already has many requests from this assistant to answer. Try again later.',
  idempotency_conflict: 'This request id was already used for something else. Use a new one.', price_changed: 'The price or currency is not the one shown any more. Nothing was done. Look at it again before ordering.', same_order: 'The same order was placed a moment ago, so this one was stopped. Tell the person before ordering it again.',
  currency_not_covered: 'This business accepts orders from assistants in another currency only.',
};

export function createActions<U = unknown>(options: ActionsOptions<U> = {}): Actions<U> {
  const env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env;
  const projectKey = options.projectKey ?? env.HEREWIDE_PROJECT_KEY ?? '';
  const apiKey = options.apiKey ?? env.HEREWIDE_API_KEY ?? '';
  const baseUrl = (options.baseUrl ?? env.HEREWIDE_API_URL ?? 'https://herewide.com').replace(/\/+$/, '');
  const hosted = options.standalone !== true;
  if (hosted) {
    const or = ' Or say createActions({ standalone: true }) to use it without HereWide.';
    if (!/^pk_[A-Za-z0-9]{24}$/.test(projectKey)) throw new Error(`HereWide Actions needs your project key: set HEREWIDE_PROJECT_KEY (pk_…).${or}`);
    if (!apiKey) throw new Error(`HereWide Actions needs a server API key with the scope activity.write: set HEREWIDE_API_KEY.${or}`);
    const u = new URL(baseUrl);
    if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(u.hostname)) throw new Error('HEREWIDE_API_URL must be https: your API key is sent there.');
  }
  const b = options.business;
  if (b !== undefined && (typeof b !== 'object' || b === null || typeof b.name !== 'string' || !b.name.trim() || (b.about !== undefined && typeof b.about !== 'string') || (b.url !== undefined && !/^https?:\/\//.test(b.url)))) throw new Error("business is { name, about?, url? }: your business's name in text, one sentence about it, and your website's address.");
  const l = options.limits;
  if (l && (!/^[A-Z]{3}$/.test(l.currency) || (l.maxAmountMinor !== undefined && !(Number.isSafeInteger(l.maxAmountMinor) && l.maxAmountMinor >= 0)) || (l.maxQuantity !== undefined && !(Number.isSafeInteger(l.maxQuantity) && l.maxQuantity >= 1)))) throw new Error('limits: currency is three letters such as GBP, maxAmountMinor a whole number of pence or cents, maxQuantity a whole number from 1.');
  for (const n of [options.perMinute?.publicReads, options.perMinute?.unknownChanges, options.rememberDays, options.timeoutMs]) if (n !== undefined && !(typeof n === 'number' && n > 0)) throw new Error('perMinute, rememberDays and timeoutMs are numbers above 0.');
  const store = options.store ?? memoryStore();
  const scope = `${options.namespace ?? ''}|${hosted ? projectKey : ''}`;
  const REMEMBER = Math.max(1, options.rememberDays ?? 1) * DAY;
  const send = options.fetch ?? fetch;
  const timeout = options.timeoutMs ?? 4000;
  const log = options.onError ?? ((e: unknown, about: { action: string; step: Step }) => console.error(`[herewide] ${about.action}, ${about.step}: ${e instanceof Error ? e.message : String(e)}`));
  const note = (error: unknown, action: string, step: Step) => { try { log(error, { action, step }); } catch { /* a log that fails changes nothing */ } };
  const said = new Set<string>();
  const once = (text: string, action: string, step: Step) => { if (!said.has(text)) { said.add(text); note(new Error(text), action, step); } };

  const minute = { at: 0, reads: 0, changes: 0 };
  /** False when callers nobody can tell apart have already sent this server as much as it takes from them in a minute. */
  function room(a: Action, c: Caller<U>, person: string | null): boolean {
    if (person !== null || c.identity === 'verified' || c.via === 'website') return true;
    const now = Math.floor(Date.now() / 60_000);
    if (minute.at !== now) Object.assign(minute, { at: now, reads: 0, changes: 0 });
    return a.risk === 'read' ? (minute.reads += 1) <= (options.perMinute?.publicReads ?? Infinity) : (minute.changes += 1) <= (options.perMinute?.unknownChanges ?? 300);
  }

  const actions = new Map<string, Action & { def: ActionDefinition<never, unknown, U> }>();
  if (options.grants && options.userId && !options.grants.user) throw new Error('grants: you say who a user is with userId, so give grants.user too: your user from the id a grant was issued for.');
  const grants = grantRuntime<U>(options.grants, {
    store, scope,
    action: (n) => { const a = actions.get(n); return a ? { risk: a.risk, offered: a.access !== 'nobody' } : undefined; },
    userKey: (u) => { const id = typeof u === 'string' ? u : userIdOf(u); return { id, hash: personHash(id) }; },
    note: (e, action) => note(e, action, 'access'),
  });
  const running = new Map<string, Promise<Outcome>>();

  async function post(path: string, body: object | null, ms: number): Promise<{ status: number; body: Record<string, unknown>; retryAfter: number | null }> {
    const r = await send(`${baseUrl}${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(ms), headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: ((await r.json().catch(() => null)) ?? {}) as Record<string, unknown>, retryAfter: /^\d{1,4}$/.test(r.headers.get('retry-after') ?? '') ? Number(r.headers.get('retry-after')) : null };
  }
  interface Decision { decision: 'allow' | 'ask' | 'refuse' | 'duplicate'; reason: string; decisionId: string; approvalId: string | null; reference: string | null; heldSeconds: number | null }
  // Reading what is public never waits long for an answer, nor asks again for ten seconds after none came.
  let quietUntil = 0, slowUntil = 0;
  /** Asked again while there is time, when HereWide is busy or the line was cut. `attempt` makes that safe: a yes that was lost on the way is given again to this try, and to no other. */
  async function decide(a: Action, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string): Promise<Decision | 'no' | null> {
    const open = a.risk === 'read' && a.access === 'public';
    if (open && Date.now() < slowUntil) return 'no';
    if (open && Date.now() < quietUntil) return null;
    const until = Date.now() + (a.risk === 'read' ? Math.min(timeout, 1000) : timeout);
    let last: unknown;
    let silent = true;
    for (let i = 0; ; i += 1) {
      let pause = 100 * 2 ** i * (0.5 + Math.random());
      try {
        const { status, body, retryAfter } = await post('/v1/agent-actions/decide', {
          project_key: projectKey, action: a.rule, risk: a.risk, protocol: c.via === 'website' || c.via === 'ucp' ? 'other' : c.via, ...(c.agent ? { agent: c.agent } : {}), ...(c.agent && c.identity === 'verified' ? { agent_verified: true } : {}), terms_hash: hash, request_hash: request, idempotency_key: key, attempt, ...(c.user ? { person_known: true } : {}),
          ...(terms.amountMinor !== undefined ? { amount_minor: terms.amountMinor, currency: terms.currency } : {}), ...(terms.quantity !== undefined ? { quantity: terms.quantity } : {}), ...(terms.summary && a.risk !== 'read' ? { summary: terms.summary } : {}),
        }, Math.max(until - Date.now(), 50));
        const d = body.decision;
        const text = (v: unknown) => (typeof v === 'string' ? v : null);
        if (status === 200 && (d === 'allow' || d === 'ask' || d === 'refuse' || d === 'duplicate') && typeof body.decision_id === 'string') return { decision: d, reason: String(body.reason ?? ''), decisionId: body.decision_id, approvalId: text(body.approval_id), reference: text(body.reference), heldSeconds: typeof body.held_seconds === 'number' ? body.held_seconds : null };
        silent = status >= 500;
        if (open && status === 429) slowUntil = Date.now() + 10_000;
        last = new Error(`HereWide answered ${status}: ${String((body.error as Record<string, unknown> | undefined)?.message ?? 'no decision')}`);
        if (status < 500 && status !== 429) break; // a wrong key or a wrong question stays wrong
        if (retryAfter !== null) pause = Math.max(pause, retryAfter * 1000 * (0.5 + Math.random() / 2));
      } catch (e) { last = e; silent = true; }
      if (open || Date.now() + pause + 50 >= until) break;
      await sleep(pause);
    }
    if (silent) quietUntil = Date.now() + 10_000;
    note(last, a.name, 'decide');
    return silent ? null : 'no';
  }
  /** Tried three times: until it is reported, the order counts as made, so a lost report never lets a second one through. */
  async function report(a: Action, decisionId: string, outcome: 'done' | 'failed' | 'unknown', reference: string | null): Promise<void> {
    for (let i = 0; i < 3; i += 1) {
      try {
        const { status } = await post('/v1/agent-actions/report', { decision_id: decisionId, outcome, ...(reference ? { reference } : {}) }, 5000);
        if (status < 500 && status !== 429) { if (status >= 400 && status !== 409) note(new Error(`HereWide answered ${status} to a report`), a.name, 'report'); return; }
      } catch (e) { if (i === 2) note(e, a.name, 'report'); }
      if (i < 2) await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }

  /** The order as a confirmed sale. A problem here is for your log only: the order is made. */
  async function sale(a: Action, reference: string, t: Terms, s: SaleReport): Promise<void> {
    try {
      const { status, body } = await post('/v1/analytics/conversions', {
        project_key: projectKey, reference: reference.replace(/\//g, '_'), kind: s.kind ?? (a.rule === 'book' ? 'booking' : 'purchase'), amount_minor: t.amountMinor, currency: t.currency, customer_ref: s.customerRef, visitor_id: s.visitorId ?? undefined,
        lines: s.lines?.map((l) => ({ item: l.item, quantity: l.quantity, unit_amount_minor: l.unitAmountMinor, list_amount_minor: l.listAmountMinor, available: l.available, slot: l.slot })),
        tax_minor: s.taxMinor, delivery_minor: s.deliveryMinor, discount_minor: s.discountMinor, fees_minor: s.feesMinor, charged_minor: s.chargedMinor,
      }, 5000);
      const problems = Array.isArray(body.problems) ? (body.problems as Array<{ message?: string }>).map((p) => p.message).join(' ') : '';
      if (status >= 400) note(new Error(`HereWide answered ${status} to the sale ${reference}`), a.name, 'sale');
      else if (problems) note(new Error(`${reference}: ${problems}`), a.name, 'sale');
    } catch (e) { note(e, a.name, 'sale'); }
  }

  /**
  // Sent after the answer, never before it: a slow or unreachable HereWide must not delay the caller (a real integration waited up to 10 s). Errors go to onError.
   * The request as a business outcome, when the definition asks for one. Its key comes from the request id, so every try of one request is one outcome and a
   * later state moves it on (attempted, then confirmed). Tried twice; a problem here is for your log only: what was done is done.
   */
  async function outcome(a: Known, state: 'attempted' | 'confirmed' | 'failed', o: { key: string; caller: Caller<U>; decisionId: string | null; terms: Terms | undefined; reference: string | null; hints?: OutcomeHints }): Promise<void> {
    const type = a.def.outcome;
    if (!hosted || !type) return;
    const money = o.terms?.amountMinor !== undefined && o.terms.currency ? { amount_minor: o.terms.amountMinor, currency: o.terms.currency } : null;
    if (!money && OUTCOME_NEEDS_AMOUNT.has(type)) { once(`${a.name}: a ${type} outcome needs an amount, so give the action terms with amountMinor and currency.`, a.name, 'outcome'); return; }
    const agent = o.caller.agent === null ? null : o.caller.agent.replace(/^[^A-Za-z0-9]+/, '').replace(/[^\w.:/ -]+/g, '-').slice(0, 100) || null;
    const h = o.hints ?? {};
    const hint = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : undefined);
    const attribution = Object.fromEntries(Object.entries({
      agent_action_id: o.decisionId ?? undefined, via: o.caller.via, agent: agent ?? undefined, agent_verified: agent ? o.caller.identity === 'verified' : undefined,
      visitor_id: hint(h.visitorId, /^[A-Za-z0-9_-]{16,128}$/), utm_source: hint(h.utmSource, /^[A-Za-z0-9_.:+% -]{1,80}$/), utm_medium: hint(h.utmMedium, /^[A-Za-z0-9_.:+% -]{1,80}$/), utm_campaign: hint(h.utmCampaign, /^[A-Za-z0-9_.:+% -]{1,80}$/),
      referrer_host: hint(h.referrerHost, /^[A-Za-z0-9.-]{1,253}$/), release: hint(h.release, /^[A-Za-z0-9_.:+-]{1,64}$/),
    }).filter(([, v]) => v !== undefined));
    const body = {
      project_key: projectKey, type, state, idempotency_key: `act:${sha(`${scope}|${a.name}|${o.key}`)}`, ...(o.reference ? { reference: o.reference.slice(0, 100) } : {}), ...(money ?? {}), attribution,
    };
    for (let i = 0; i < 2; i += 1) {
      try {
        const { status } = await post('/v1/analytics/outcomes', body, 5000);
        if (status < 500 && status !== 429) { if (status >= 400) note(new Error(`HereWide answered ${status} to the ${state} outcome of ${a.name}`), a.name, 'outcome'); return; }
      } catch (e) { if (i === 1) note(e, a.name, 'outcome'); }
      if (i === 0) await new Promise((r) => setTimeout(r, 300));
    }
  }

  type Known = Action & { def: ActionDefinition<never, unknown, U> };
  /** What is kept about a request: never its input. */
  interface Kept { s: 'asking' | 'running' | 'unknown' | 'done'; h: string; t: string; at: number; d?: string | null; r?: string | null; v?: unknown; m?: Total; /** While asking: the attempt HereWide was asked with. */ a?: string; /** The try that holds it. */ o?: string }
  const keep = (k: Omit<Kept, 't'>): string => { const t = randomUUID(); const full = JSON.stringify({ ...k, t }); return full.length > 65_536 ? JSON.stringify({ ...k, v: null, t }) : full; };
  const referenceOf = (d: Done): string | null => (d.reference !== undefined && /^[A-Za-z0-9_.:/-]{1,100}$/.test(d.reference) ? d.reference : null);

  /** The same for the same person every time; null when nobody is signed in. Throws when it cannot tell: then nothing that changes something runs. */
  function personOf(user: U | null): string | null {
    if (!user) return null; // also false, 0 and '': what JavaScript code often answers for nobody
    return personHash(userIdOf(user));
  }
  /** The person's own id, as text. */
  function userIdOf(user: U): string {
    const own = (o: Record<string, unknown>) => ['id', 'sub', 'userId', 'user_id'].map((k) => (Object.hasOwn(o, k) ? o[k] : undefined)).find((v) => v !== undefined && v !== null);
    const id: unknown = options.userId ? options.userId(user) : typeof user === 'object' ? own(user as Record<string, unknown>) : user;
    if ((typeof id === 'string' && id !== '') || Number.isSafeInteger(id) || typeof id === 'bigint') return String(id);
    throw new Error('It is not clear who the user is: give createActions userId: (user) => user.accountNumber, for example.');
  }

  async function accessOf(a: Known, c: Caller<U>): Promise<boolean> {
    const w = a.def.access;
    if (w === undefined) return false;
    if (typeof w === 'function') { try { return (await w(c)) === true; } catch (e) { note(e, a.name, 'access'); return false; } }
    if (w === 'public') return true;
    const any = typeof w === 'string' ? [w] : w;
    const somebody = () => { try { return personOf(c.user) !== null; } catch (e) { note(e, a.name, 'access'); return false; } };
    return (any.includes('signed-in') && somebody()) || (any.includes('verified-agent') && c.identity === 'verified');
  }

  /** Under a grant, the call is counted against it first, and given back when it does not go on: a grant never skips your policy, approvals or limits. */
  async function ask(a: Known, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string = randomUUID()): Promise<Outcome | Go> {
    if (!c.grant) return rules(a, c, terms, hash, request, key, attempt);
    const no = await grants.reserve(c.grant, a.risk, terms);
    if (no) return no.status === 'unavailable' ? { status: 'unavailable', message: no.message } : { status: 'refused', reason: no.reason!, message: no.message };
    const out = await rules(a, c, terms, hash, request, key, attempt);
    if ('status' in out || out.before) await grants.release(c.grant, terms);
    return out;
  }
  /** Your limits, your policy, then the owner's rules: what stops a request by an agent, or the decision that lets it go on. */
  async function rules(a: Known, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string): Promise<Outcome | Go> {
    const refuse = (reason: string, message?: string): Outcome => ({ status: 'refused', reason, message: message ?? SAYS[reason] ?? 'This business does not accept this request.' });
    const l = options.limits;
    if (l && a.risk === 'purchase') {
      if (terms.currency !== l.currency) return refuse('currency_not_covered');
      if (l.maxAmountMinor !== undefined && terms.amountMinor! > l.maxAmountMinor) return refuse('over_order_limit');
      if (l.maxQuantity !== undefined && (terms.quantity === undefined || terms.quantity > l.maxQuantity)) return refuse('over_quantity');
    }
    if (options.policy) {
      let w: PolicyAnswer;
      try { w = await options.policy({ ...c, action: a.name, risk: a.risk, terms, termsHash: hash }); } catch (e) { note(e, a.name, 'policy'); return { status: 'unavailable', message: CLOSED }; }
      if (w === 'wait') return { status: 'waiting', approvalId: null, message: 'The business has to approve this first. Nothing was done yet. Send exactly the same request again later; tell the person it is waiting.' };
      if (w !== 'allow') return refuse('declined', typeof w === 'object' && w !== null && typeof w.refuse === 'string' ? w.refuse : 'This business does not accept this request.');
    }
    if (!hosted) return { decisionId: null, approvalId: null };
    for (let i = 0; ; i += 1) {
      const d = await decide(a, c, terms, hash, request, key, attempt);
      // Reading what everybody may see goes on without an answer. Everything else stops: what changes something, and what is not for everybody.
      if (d === 'no') return { status: 'unavailable', message: CLOSED };
      if (!d) return a.risk === 'read' && a.access === 'public' ? { decisionId: null, approvalId: null } : { status: 'unavailable', message: CLOSED };
      if (d.decision === 'refuse') return refuse(d.reason);
      if (d.decision === 'ask') return { status: 'waiting', approvalId: d.approvalId, message: 'The business has been asked to approve this. Nothing was done yet. Send exactly the same request again later; tell the person it is waiting.' };
      if (d.decision === 'allow') return { decisionId: d.decisionId, approvalId: d.approvalId };
      if (d.reason === 'same_order') return refuse('same_order');
      // Another of your servers is at it right now: its answer may come in a moment. After this long it will not, and your own records are asked instead.
      if (d.reason === 'in_progress' && i < 3 && (d.heldSeconds ?? 0) * 1000 < STALE_MS) { await sleep(700); continue; }
      return { decisionId: d.decisionId, approvalId: d.approvalId, before: { reason: d.reason, reference: d.reference, heldSeconds: d.heldSeconds } };
    }
  }

  /** What it would cost now, or what to answer when that cannot be said. */
  async function termsOf(a: Known, input: Record<string, unknown>, c: Caller<U>, request: string, stranger: string | null, seen: { terms?: Terms }): Promise<Outcome | { terms: Terms; hash: string }> {
    let terms: Terms;
    try { terms = a.def.terms ? await a.def.terms(input as never, c) : {}; } catch (e) {
      if (e instanceof NotDone) return { status: 'failed', message: e.message };
      note(e, a.name, 'terms');
      return { status: 'failed', message: 'This could not be prepared. Nothing was done.' };
    }
    if ((terms.quantity !== undefined && (!Number.isInteger(terms.quantity) || terms.quantity < 1)) || (terms.amountMinor === undefined) !== (terms.currency === undefined) || (terms.amountMinor !== undefined && (!Number.isInteger(terms.amountMinor) || terms.amountMinor < 0)) || (a.risk === 'purchase' && terms.amountMinor === undefined)) {
      note(new Error(`${a.name}: terms need amountMinor (a whole number of pence or cents) and currency together${a.risk === 'purchase' ? ', and a purchase needs both' : ''}; quantity is a whole number from 1.`), a.name, 'terms');
      return { status: 'failed', message: 'This could not be prepared. Nothing was done.' };
    }
    seen.terms = terms;
    const { summary: _told, ...exact } = terms;
    try { return { terms, hash: sha(canonical([request, exact, stranger])) }; } catch (e) { note(e, a.name, 'terms'); return { status: 'failed', message: 'This could not be prepared. Nothing was done.' }; }
  }

  /** What only a call from an interface brings: the total it was shown, and a payment credential. Neither is part of what makes a request the same. */
  interface Extra { expect?: { amountMinor: number; currency: string } | undefined; payment?: Payment | (() => Promise<Payment>) | null | undefined; grantToken?: string | null | undefined }
  async function perform(a: Known, input: Record<string, unknown>, c: Caller<U>, givenKey: string | null, seen: { terms?: Terms }, extra: Extra = {}): Promise<Outcome> {
    let person: string | null = null;
    let request: string;
    // Who asks for what. The price is not part of it: the same request is still the same when the price has moved since, and an approval is for the price (below).
    // Taken from what your code will be given, after the schema: an approval is for exactly that (a "today" that has become another day is another order), and a
    // remark the schema drops does not make a second order. canonical() keeps two dates two dates.
    try { person = personOf(c.user); request = sha(canonical([a.name, input, person])); } catch (e) { note(e, a.name, 'access'); return { status: 'failed', message: 'This could not be prepared. Nothing was done.' }; }
    // Without a request id, a signed-in person's request is known by what it asks for: the same thing asked again is the same request, never a second order.
    // Where nobody is known, two customers may well want the same thing: only an id of their own can tell them apart, so it is asked for.
    if (a.risk !== 'read' && givenKey === null && person === null) return { status: 'invalid', message: 'Send request_id (or the Idempotency-Key header): your own id for this request, the same one when you try again and a new one for a new order. Nothing was done.', problems: [{ path: 'request_id', message: 'is required' }] };
    // The business's rules are for agents. A person on its own website meets the website's own checks, and the same code below.
    const ruled = c.via !== 'website';
    // Nobody signed in: only the id keeps two customers of one assistant apart, so it has to be one that nobody else comes up with.
    if (a.risk !== 'read' && ruled && person === null && givenKey !== null && givenKey.length < 16) return { status: 'invalid', message: 'request_id must be a random value of at least 16 characters, such as a UUID. Nothing was done.', problems: [{ path: 'request_id', message: 'must have at least 16 characters' }] };
    if (!room(a, c, person)) { once('More requests from unknown callers than perMinute allows: the rest are sent back.', a.name, 'access'); return { status: 'unavailable', message: 'Too many requests just now. Nothing was done. Try again in a minute.' }; }
    // An assistant may number the requests of all its people alike, and two assistants may use the same numbers: an id belongs to one action and one caller.
    const whose = person !== null ? ['person', person, ...(c.grant ? ['grant', c.grant.id] : [])] : ruled ? ['agent', c.identity, c.agent ?? ''] : ['site'];
    // Reading is done each time it is asked, and approved each time where the owner wants to be asked.
    const key = a.risk === 'read' ? randomUUID() : sha(canonical([scope, a.name, whose, givenKey === null ? ['auto', request] : ['id', givenKey]]));
    if (a.risk === 'read') {
      const t = await termsOf(a, input, c, request, null, seen);
      if ('status' in t) return t;
      const { terms } = t;
      const may = ruled ? await ask(a, c, terms, t.hash, request, key) : null;
      if (may && 'status' in may) return may;
      if (may?.before) return { status: 'unavailable', message: CLOSED };
      try { const d = (await a.def.run(input as never, { ...c, idempotencyKey: key, terms, approvalId: may?.approvalId ?? null, payment: null })) ?? {}; if (may?.approvalId && may.decisionId) await report(a, may.decisionId, 'done', null); return { status: 'done', reference: d.reference ?? null, result: d.result ?? null, again: false }; } catch (e) {
        if (e instanceof NotDone) { if (c.grant && may) await grants.release(c.grant, terms); return { status: 'failed', message: e.message }; }
        note(e, a.name, 'run');
        return { status: 'failed', message: 'This could not be read just now.' };
      }
    }
    const slot = key;
    // Two copies of one request at the same moment in this process share one run.
    const same = running.get(`${slot}|${request}`);
    if (same) { const r = await same; return r.status === 'done' ? { ...r, again: true } : r; }
    const p = change(a, input, c, request, key, slot, ruled, seen, extra).finally(() => running.delete(`${slot}|${request}`));
    running.set(`${slot}|${request}`, p);
    return p;
  }

  async function change(a: Known, input: Record<string, unknown>, c: Caller<U>, request: string, key: string, slot: string, ruled: boolean, seen: { terms?: Terms }, extra: Extra): Promise<Outcome> {
    // HereWide lets one request id through once, for all of your servers. Without it, only your store can: then nothing runs without the store.
    const guarded = hosted && ruled;
    if (!options.store && !guarded && env.NODE_ENV === 'production') once('Requests are kept in this process only, so after a restart, or on a second server, the same request could be carried out twice. Give createActions a store: sqlStore, redisStore or sqliteStore.', a.name, 'store');
    const again = (reference: string | null, result: unknown, total?: Total): Outcome => ({ status: 'done', reference, result: result ?? null, again: true, ...(total ? { total } : {}) });
    /** A request that was cut off: only your own records can say what became of it. 'nothing': they say that it never happened, long enough after it began. */
    const settle = async (decisionId: string | null, began: number | null): Promise<Outcome | 'nothing'> => {
      if (!a.def.find) return { status: 'unknown', message: UNSURE };
      try {
        const d = await a.def.find(key, input as never, c);
        if (d) {
          if (decisionId) await report(a, decisionId, 'done', referenceOf(d));
          // Your records say it was done: the outcome of a request that was cut off is confirmed now (the same key, so never twice).
          void outcome(a, 'confirmed', { key, caller: c, decisionId, terms: seen.terms, reference: referenceOf(d), hints: d.attribution });
          return again(d.reference ?? null, d.result);
        }
      } catch (e) { note(e, a.name, 'find'); return { status: 'unknown', message: UNSURE }; }
      return began !== null && Date.now() - began > SETTLED_MS ? 'nothing' : { status: 'unknown', message: BUSY };
    };

    /**
     * What this try keeps in the store. Every change names what was there before, so a try that was overtaken cannot go on.
     *
     * The place holds the attempt HereWide was asked with. A yes that was lost on the way, or whose server died, is given again to that attempt and to no other
     * (0950), so whoever takes the place over goes on with it at once. That is safe because of begin(): of all tries that ever held one place, only the one that
     * turns it from 'asking' into 'running' may carry the request out.
     */
    let mine: string | null = null;
    let attempt: string = randomUUID();
    let inherited = false;
    const me = randomUUID();
    let pulse: ReturnType<typeof setInterval> | undefined;
    let beat: Promise<void> = Promise.resolve();
    /** While HereWide and your own prices are being asked, the place in the store is kept by saying so again: never for longer than a minute in all. */
    const alive = () => {
      const since = Date.now();
      pulse = setInterval(() => {
        if (Date.now() - since > ASKING * 1000) { clearInterval(pulse); return; }
        beat = beat.then(async () => {
          if (mine === null) return;
          const next = keep({ s: 'asking', h: request, at: Date.now(), a: attempt, o: me });
          if (await store.swap(slot, mine, next, ASKING)) mine = next;
        }).catch(() => undefined); // not renewed: at worst another try takes over, and this one then stops
      }, RENEW_MS);
      pulse.unref?.();
    };
    const put = async (k: Omit<Kept, 't' | 'h'> | null, seconds: number): Promise<boolean> => {
      clearInterval(pulse);
      await beat; // a renewal on its way changes what the store holds: the next change starts from that
      if (mine === null) return false;
      const next: string | null = k && keep({ ...k, h: request });
      const ok = await store.swap(slot, mine, next, seconds);
      if (ok) mine = next;
      return ok;
    };
    const letGo = async () => { try { await put(null, 0); } catch (e) { note(e, a.name, 'store'); } };
    /** No answer came, which is not a no: HereWide may have said yes. The place is left open for the next try, with the attempt that yes would belong to. */
    const leave = async () => {
      try {
        if (mine !== null) { await put({ s: 'asking', at: 0, a: attempt }, SETTLED_MS / 1000); return; }
        // This try had no place: it takes one now if there is one, or the one it wrote without hearing so. Somebody else's is left alone.
        const next = keep({ s: 'asking', h: request, at: 0, a: attempt, o: me });
        const was = await store.claim(slot, next, SETTLED_MS / 1000);
        if (was !== null && was !== next && (JSON.parse(was) as Kept).o === me) await store.swap(slot, was, next, SETTLED_MS / 1000);
      } catch (e) { note(e, a.name, 'store'); }
    };
    /** It may stand there as begun, and this try knows that it was not: put right as soon as the store answers, so that nobody has to wait for your records. */
    const giveBack = async (wrote: string) => {
      for (let i = 1; i <= 10; i += 1) {
        await new Promise<void>((r) => { setTimeout(r, 500 * i).unref?.(); });
        try { await store.swap(slot, wrote, keep({ s: 'asking', h: request, at: 0, a: attempt }), SETTLED_MS / 1000); return; } catch { /* once more */ }
      }
    };
    /** Turns this try's place into 'running'. False: another try has taken it. Null: the store cannot say, so nothing may be begun. */
    const begin = async (k: Omit<Kept, 't' | 'h'>): Promise<boolean | null> => {
      clearInterval(pulse);
      await beat;
      if (mine === null) return true; // no place was to be had: HereWide alone lets this try through, under an attempt nobody else has
      const next = keep({ ...k, h: request, o: me });
      for (let i = 0; ; i += 1) {
        try {
          if (await store.swap(slot, mine, next, REMEMBER)) { mine = next; return true; }
          const now = await store.claim(slot, next, REMEMBER);
          if (now === next) { mine = next; return true; } // the answer to an earlier try of this very change was lost
          if (now === null) { await store.swap(slot, next, null, 0); return false; } // taken over and finished since, or run out long ago: not this try's any more
          const it = JSON.parse(now) as Kept;
          if (it.o !== me || it.s !== 'asking') return false;
          mine = now; // our own renewal, whose answer was lost
        } catch (e) {
          if (i === 4) { note(e, a.name, 'store'); void giveBack(next); return null; }
          await sleep(150 * (i + 1));
        }
      }
    };

    let cuts = 0;
    for (const until = Date.now() + 5000; ;) {
      const v = keep({ s: 'asking', h: request, at: Date.now(), a: attempt, o: me });
      let was: string | null;
      try { was = await store.claim(slot, v, ASKING); } catch (e) {
        note(e, a.name, 'store');
        if ((cuts += 1) < 3) { await sleep(150 * cuts); continue; } // one connection that was cut is not a store that is down
        // The place may have been written all the same, for somebody to take over: this try goes on without it, so not under its attempt.
        if (guarded) { attempt = randomUUID(); break; }
        return { status: 'unavailable', message: 'This could not be taken in just now, so nothing was done. Try again in a moment.' };
      }
      if (was === null) { mine = v; alive(); break; }
      const k = JSON.parse(was) as Kept;
      if (k.o === me && k.s === 'asking') { mine = was; alive(); break; } // written by this very try, whose answer was lost
      if (k.h !== request) return { status: 'refused', reason: 'idempotency_conflict', message: SAYS.idempotency_conflict! };
      // The server that was asking has stopped saying that it still is. Nothing was begun, and if it is only slow, it finds its place taken and stops.
      if (k.s === 'asking' && Date.now() - k.at > STALE_MS) {
        let taken = false;
        const over = keep({ s: 'asking', h: request, at: Date.now(), a: k.a ?? attempt, o: me });
        try { taken = await store.swap(slot, was, over, ASKING); } catch (e) { note(e, a.name, 'store'); return { status: 'unavailable', message: 'This could not be taken in just now, so nothing was done. Try again in a moment.' }; }
        if (taken) { mine = over; attempt = k.a ?? attempt; inherited = k.a !== undefined; alive(); break; }
        if (Date.now() < until) continue;
      }
      if (k.s === 'done') return again(k.r ?? null, k.v, k.m);
      if (k.s !== 'unknown' && Date.now() < until && Date.now() - k.at < STALE_MS) { await sleep(150); continue; }
      if (k.s === 'asking') return { status: 'unknown', message: BUSY };
      const r = await settle(k.d ?? null, k.at);
      if (r === 'nothing') {
        if (!(await store.swap(slot, was, null, 0).catch(() => false))) return { status: 'unknown', message: BUSY };
        if (k.d) await report(a, k.d, 'failed', null);
        return { status: 'failed', message: LAPSED };
      }
      if (r.status === 'done') await store.swap(slot, was, keep({ s: 'done', h: request, at: k.at, r: r.reference, v: r.result }), REMEMBER).catch((e: unknown) => note(e, a.name, 'store'));
      return r;
    }

    // Only now what it costs: somebody who already has the last one must hear that, not "sold out" or another price.
    // Nobody signed in: what is approved is this one request. Another stranger who asks for the same under the same name does not get its approval.
    const t = await termsOf(a, input, c, request, personOf(c.user) === null ? key : null, seen);
    if ('status' in t) {
      await (inherited ? leave() : letGo());
      const r = t.status === 'failed' && a.def.find && personOf(c.user) !== null ? await settle(null, null) : null;
      return r && r !== 'nothing' && r.status === 'done' ? r : t;
    }
    const { terms, hash } = t;
    const total = totalOf(terms);
    // What the caller was shown is what it gets, or nothing: a total that has moved since is never charged.
    if (extra.expect && (terms.amountMinor !== extra.expect.amountMinor || terms.currency !== extra.expect.currency)) { await (inherited ? leave() : letGo()); return { status: 'refused', reason: 'price_changed', message: SAYS.price_changed! }; }
    const may: Outcome | Go = ruled ? await ask(a, c, terms, hash, request, key, attempt) : { decisionId: null, approvalId: null };
    if ('status' in may) { await (guarded && may.status === 'unavailable' ? leave() : letGo()); return may.status === 'waiting' && total ? { ...may, total } : may; }
    const { decisionId, approvalId, before } = may;
    if (before) {
      await letGo();
      // Carried out or begun by a server that remembers more than this one: your records have the whole answer, HereWide has the number.
      const finished = before.reason === 'already_done';
      const r = a.def.find ? await settle(finished ? null : decisionId, finished || before.heldSeconds === null ? null : Date.now() - before.heldSeconds * 1000) : null;
      if (r === 'nothing') { if (decisionId) await report(a, decisionId, 'failed', null); return { status: 'failed', message: LAPSED }; }
      if (r?.status === 'done') return r;
      if (!finished) return { status: 'unknown', message: before.reason === 'in_progress' ? BUSY : UNSURE };
      return before.reference ? again(before.reference, null) : { status: 'refused', reason: 'already_done', message: 'This request was already carried out. It was not done again. For a new one, send a new request id.' };
    }
    const began = Date.now();
    const held = await begin({ s: 'running', at: began, d: decisionId });
    if (held !== true) {
      if (c.grant) await grants.release(c.grant, terms);
      return held === false ? { status: 'unknown', message: BUSY } : { status: 'unavailable', message: 'This could not be taken in just now, so nothing was done. Try again in a moment.' };
    }

    let done: Done;
    try {
      // Money last: nothing is held on anybody's card for a request that is refused, waits for the owner, or was carried out before.
      const payment = typeof extra.payment === 'function' ? await extra.payment() : extra.payment ?? null;
      done = (await a.def.run(input as never, { ...c, idempotencyKey: key, terms, approvalId, payment })) ?? {};
    } catch (e) {
      const certain = e instanceof NotDone;
      if (certain) { await letGo(); if (c.grant) await grants.release(c.grant, terms); }
      else { note(e, a.name, 'run'); await put({ s: 'unknown', at: began, d: decisionId }, REMEMBER).catch((x: unknown) => note(x, a.name, 'store')); }
      if (decisionId) await report(a, decisionId, certain ? 'failed' : 'unknown', null);
      void outcome(a, certain ? 'failed' : 'attempted', { key, caller: c, decisionId, terms, reference: null });
      return certain ? { status: 'failed', message: e.message } : { status: 'unknown', message: UNSURE };
    }
    const reference = referenceOf(done);
    const result = done.result ?? null;
    await put({ s: 'done', at: began, r: done.reference ?? null, v: result, ...(total ? { m: total } : {}) }, REMEMBER).catch((e: unknown) => note(e, a.name, 'store'));
    if (decisionId) await report(a, decisionId, 'done', reference);
    if (hosted && done.sale && reference && terms.amountMinor !== undefined) await sale(a, reference, terms, done.sale);
    void outcome(a, 'confirmed', { key, caller: c, decisionId, terms, reference, hints: done.attribution });
    return { status: 'done', reference: done.reference ?? null, result, again: false, ...(total ? { total } : {}) };
  }

  /** Every call comes through here. `inside`: your own code called the function define() gave it, so nobody's access is in question. */
  async function enter(name: string, input: unknown, given: Caller<U>, key: string | null, inside: boolean, extra: Extra = {}): Promise<Outcome> {
    const proven = given.identity === 'verified';
    // A name somebody says is tidied up. A proven one is taken as it is or not at all: two partners must never become one.
    const agent = given.agent === null || given.agent === undefined ? null : proven ? String(given.agent) : String(given.agent).replace(/[^\w.:/ -]+/g, '-').trim().slice(0, 100) || null;
    if (proven && !/^[a-z0-9][a-z0-9_.:/-]{0,99}$/.test(agent ?? '')) { note(new Error(`"${String(agent).slice(0, 40)}" cannot be the name of a proven agent: use small letters, digits and _ . : / -, at most 100.`), name, 'access'); return { status: 'refused', reason: 'agent_not_verified', message: SAYS.agent_not_verified! }; }
    let c: Caller<U> = { via: given.via, agent, identity: agent === null ? 'unknown' : given.identity, user: given.user };
    let person: string | null = null;
    const a = actions.get(name);
    if (!a) return { status: 'invalid', message: 'There is no such action.', problems: [] };
    const start = performance.now();
    const seen: { terms?: Terms } = {};
    const answer = async (): Promise<Outcome> => {
      if (!inside && a.access === 'nobody') {
        once(`${name} was called, but its definition does not say who may call it, so it is not offered. Add access: 'signed-in', 'verified-agent' or, if everybody may, 'public'.`, name, 'access');
        return { status: 'invalid', message: 'There is no such action.', problems: [] };
      }
      // A grant: the person who gave it, for this agent and this action only. Everything after this is as for that person signed in.
      if (!inside && typeof extra.grantToken === 'string') {
        const g = await grants.admit(extra.grantToken, name, c);
        if ('status' in g) return g.status === 'unavailable' ? { status: 'unavailable', message: g.message } : { status: 'refused', reason: g.reason!, message: g.message };
        c = { ...c, user: g.user, grant: g.grant };
        person = g.hash;
      }
      if (!inside && !(await accessOf(a, c))) { const reason = a.access.startsWith('signed-in') ? 'sign_in' : a.access === 'verified-agent' ? 'agent_not_verified' : 'not_allowed'; return { status: 'refused', reason, message: SAYS[reason]! }; }
      if (key !== null && !/^[\x21-\x7e]{1,200}$/.test(key)) return { status: 'invalid', message: 'The request id is 1 to 200 visible characters.', problems: [{ path: 'request_id', message: 'is not valid' }] };
      const checked = await a.shape.check(input);
      if (!checked.ok) return { status: 'invalid', message: `Not accepted: ${checked.problems.map((p) => `${p.path} ${p.message}`).join('; ')}.`, problems: checked.problems };
      return perform(a, checked.value, c, key, seen, extra);
    };
    const o = await answer();
    try {
      options.onEvent?.({ at: new Date().toISOString(), action: name, risk: a.risk, via: c.via, agent: c.agent, identity: c.identity, status: o.status, reason: 'reason' in o ? o.reason : null, again: o.status === 'done' && o.again, reference: o.status === 'done' ? o.reference : null,
        amountMinor: seen.terms?.amountMinor ?? null, currency: seen.terms?.currency ?? null, ms: Math.round((performance.now() - start) * 10) / 10,
        ...(c.grant && person ? { grant: { id: c.grant.id, user: person, agent: c.grant.agent, verified: c.grant.verified } } : {}) });
    } catch { /* a log that fails changes nothing */ }
    return o;
  }

  const api: Actions<U> = {
    define: (<I, R>(d: ActionDefinition<I, R, U>) => {
      if (!/^[a-z][a-z0-9_]{0,59}$/.test(d.name)) throw new Error(`"${d.name}" is not an action name: use letters, digits and _, such as book_cabin.`);
      if (actions.has(d.name)) throw new Error(`The action ${d.name} is defined twice.`);
      if (d.name === 'mcp' || d.name === 'openapi' || d.name === 'webmcp') throw new Error(`${d.name} is an address of its own. Choose another name.`);
      if (!d.description || d.description.length > 1000) throw new Error(`${d.name} needs a description (at most 1,000 characters): it is how an assistant knows when to use it.`);
      if (!['read', 'write', 'purchase'].includes(d.risk)) throw new Error(`${d.name} needs a risk: read, write or purchase.`);
      if (d.risk === 'purchase' && !d.terms) throw new Error(`${d.name} is a purchase, so it needs terms: the price your own server works out.`);
      if (d.outcome !== undefined && !OUTCOMES.includes(d.outcome)) throw new Error(`${d.name}: outcome is one of ${OUTCOMES.join(', ')}.`);
      if (d.outcome !== undefined && d.risk === 'read') throw new Error(`${d.name} only reads, so it cannot produce an outcome.`);
      const listed = Array.isArray(d.access) ? (d.access as string[]) : null;
      if (d.access !== undefined && typeof d.access !== 'function' && !(listed ? listed.length > 0 && listed.every((x) => x === 'signed-in' || x === 'verified-agent') : ['public', 'signed-in', 'verified-agent'].includes(d.access as string))) throw new Error(`${d.name}: access is 'public', 'signed-in', 'verified-agent', a list of the last two, or a function.`);
      const access: Action['access'] = d.access === undefined ? 'nobody' : typeof d.access === 'function' ? 'your function' : !listed ? (d.access as 'public') : new Set(listed).size === 2 ? 'signed-in or verified-agent' : (listed[0] as 'signed-in');
      const rule = d.rule ?? d.name;
      if (d.risk !== 'read' && (rule === 'browse' || rule === 'read_order')) throw new Error(`${d.name} changes something, so it cannot follow the rule for reading.`);
      actions.set(d.name, { name: d.name, title: d.title ?? d.name.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase()), description: d.description, risk: d.risk, access, untrusted: d.untrusted === true, rule: RULES.has(rule) ? rule : d.name, shape: inputShape(d.input as JsonSchema),
        offer: { rest: d.offer?.rest ?? true, mcp: d.offer?.mcp ?? true, webmcp: d.offer?.webmcp ?? true }, def: d as unknown as ActionDefinition<never, unknown, U> });
      return async (input: I, caller?: { user?: U | null; idempotencyKey?: string }) => (await enter(d.name, input, { via: 'website', agent: null, identity: 'unknown', user: caller?.user ?? null }, caller?.idempotencyKey ?? randomUUID(), true)) as Outcome<R>;
    }) as Actions<U>['define'],
    list: () => [...actions.values()].map(({ def: _d, ...a }) => a),
    call: (name, input, caller) => enter(name, input, { via: caller.via, agent: caller.agent, identity: caller.identity ?? (caller.agent ? 'declared' : 'unknown'), user: caller.user ?? null }, caller.idempotencyKey ?? null, false, { expect: caller.expect, payment: caller.payment, grantToken: caller.grantToken }),
    async allows(name, caller) {
      const a = actions.get(name);
      if (!a) return false;
      if (typeof caller.grantToken !== 'string') return accessOf(a, caller);
      const g = await grants.admit(caller.grantToken, name, { via: caller.via, agent: caller.agent, identity: caller.identity, user: caller.user });
      return !('status' in g) && accessOf(a, { via: caller.via, agent: caller.agent, identity: caller.identity, user: g.user, grant: g.grant });
    },
    grants: grants.api,
    async check() {
      if (!hosted) return { ok: true, message: 'Standalone: HereWide is not used.' };
      try {
        const { status } = await post(`/v1/agent-actions/rules?project_key=${projectKey}`, null, timeout);
        if (status === 200) return { ok: true, message: 'HereWide accepts these keys.' };
        return { ok: false, message: status === 401 ? 'HereWide does not know this API key.' : status === 403 ? 'This API key does not have the scope activity.write.' : status === 404 ? 'This API key is not for this project.' : `HereWide answered ${status}.` };
      } catch (e) { return { ok: false, message: `HereWide could not be reached: ${(e as Error).message}` }; }
    },

    http: (basePath, o) => httpHandlers(api as Actions<unknown>, basePath, { ...o, user: o?.user ?? (options.user as HttpOptions['user']) }, {
      store, scope, grants: grants.oauth as GrantIssuer<unknown>, revoke: (id) => grants.api.revoke(id), note: (e) => note(e, 'oauth', 'access'),
      business: options.business,
      userKey: (u) => { const id = typeof u === 'string' ? u : userIdOf(u as U); return { id, hash: personHash(id) }; },
    }),
    // Checkouts are kept in the same store as requests, apart from them and from other businesses by the same namespace.
    ucp: (basePath, o) => ucpHandlers(api as Actions<unknown>, { store, scope }, basePath, o),
  };
  return api;
}
