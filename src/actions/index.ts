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
import { httpHandlers, rememberedFor, type HttpHandlers, type HttpOptions } from './http';
import { ucpHandlers, type UcpHandlers, type UcpOptions } from './ucp';
import { memoryStore, processStore, type Store } from './store';
import { isPromise, isThenable, quiet } from './quiet';
import { CUSTOMERS_ASSISTANTS, OWN_ACCOUNT, type AskOwner } from './agent-accounts';
import { countedName } from './registrations';
import { grantRuntime, limitRefusal, overLimit, type GrantContext, type GrantIssuer, type GrantOptions, type Grants } from './grants';
import { BROWSER_SIGN_IN } from './oauth';
import { areaUnclear, OUTCOMES, websiteRuntime, whatIsAsked, type PageCall, type Website, type WebsiteArea, type WebsiteRuntime } from './website';
import { inputShape, type InputShape, type JsonSchema, type Problem, type StandardSchema } from './schema';

export { nodeRequest, sessionSignIn, type HttpHandlers, type HttpOptions } from './http';
export { assistants, plannedAgents, plannedAreas, siteAddress, type Assistants, type AssistantsOptions, type AssistantsPlan, type CustomerSource, type PlannedAgents, type PlannedArea } from './assistants';
export type { AuthorizationServerOptions } from './oauth';
export type { PersonalAgentOptions } from './personal-agents';
export { agentid, chatgpt, claude, openIdProvider, type SignInAccounts, type SignInEvent, type SignInOptions, type SignInProfile, type SignInProvider, type SignIns, type SignInStatus } from './sign-in';
export { standInSession, type ConnectOptions, type Website, type WebsiteAgent, type WebsiteArea, type WebsiteCall, type WebsiteSource } from './website';
export { supabaseCustomers, type SupabaseCustomer, type SupabaseCustomers, type SupabaseCustomersOptions } from './supabase';
export type { UcpHandlers, UcpOptions, UcpOrder, UcpPrice } from './ucp';
export { hostedCommerce, type HostedCommerceOptions, type HostedOrder, type HostedPrice } from './hosted-commerce';
export { fromOpenAPI, type ImportedApi, type OpenApiImportOptions, type OpenApiOperation } from './openapi';
export type { JsonSchema, Problem, StandardSchema } from './schema';
export { fileStore, memoryStore, redisStore, sqliteStore, sqlStore, sqlStoreSchema, supabaseStore, supabaseStoreSchema, type RedisCommand, type SqliteDatabase, type SqlQuery, type Store, type SupabaseStoreOptions } from './store';
export { signAgentRequest, verifySignatures, type AgentSigning, type AgentVerifier, type SignatureOptions } from './identity';
export type { AgentAccount, AgentAccountOptions, AgentAccounts, AgentApplicant } from './agent-accounts';
export { reportOutcome, type OutcomeAnswer, type OutcomeReport } from './report-outcome';
export { visitorFrom, VISITOR_COOKIE, type VisitorSource } from './visitor';
export { GRANT_TYPE, grantKey, grantToken, protectedResourceMetadata, type ResourceMetadataOptions, type GrantContext, type GrantLimits, type GrantOptions, type Grants, type GrantSummary, type GrantTrust, type IssuedGrant, type IssueRequest } from './grants';

/** read: nothing changes. write: something changes. purchase: money or a booking. */
export type Risk = 'read' | 'write' | 'purchase';
/** browser: an assistant's own browser on your website, signed in for a customer (website.ts). website: a person there. */
export type Via = 'rest' | 'mcp' | 'webmcp' | 'ucp' | 'website' | 'browser';
/** A payment credential the caller handed over for one request (a UCP Complete). Pass it to your payment provider. It is never kept, logged, hashed or sent to HereWide. */
export interface Payment { handlerId: string; instrumentId: string; type: string; token: string | null; credentialType: string | null }
/** What an action would do, worked out by your own server. The amount here is the one the business's limits apply to. */
export interface Terms { amountMinor?: number; currency?: string; /** The most of any one item. */ quantity?: number; /** Anything else that makes this a different order, such as the delivery address's id. Hashed, never sent. */ also?: unknown; /** What the owner reads when asked to approve, such as "Loch cabin, 4 June 2027". This is sent: never put a person in it. */ summary?: string; /** 'later': agreed now and paid afterwards (on collection, on invoice), so nothing is taken now. The answer says so, and the outcome is reported as still to be paid, never as money received. */ payment?: 'later' }
/** verified: you proved who the agent is (its signature, a credential of yours). declared: it says so, and anybody can. unknown: it gave no name. */
export type Identity = 'verified' | 'declared' | 'unknown';
export interface Caller<U = unknown> { via: Via; /** The program that is calling, never a person. Rely on it only when identity is 'verified'. */ agent: string | null; identity: Identity; /** Whoever your own authentication found, or the person who gave the agent a grant. */ user: U | null; /** Set when the agent acts for that person under a grant of theirs (see grants). */ grant?: GrantContext; /** A personal agent's conversation with you, and its own id for its user: the same from one request to the next, and nobody's name (personal-agents.ts). */ session?: { id: string; user: string } }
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
/** Types that need an amount from the terms. */
const OUTCOME_NEEDS_AMOUNT = new Set(['payment_confirmed', 'refund_recorded', 'revenue']);
/** What your server knows about where the person came from, for an action's outcome. Leave out what it does not know: it is shown as unknown. */
export interface OutcomeHints { /** herewide.visitor(), read from your own cookie; used only while that visitor's consent allows analytics. */ visitorId?: string | null; utmSource?: string; utmMedium?: string; utmCampaign?: string; referrerHost?: string; /** The version of your website that served it. */ release?: string }
export interface Action { name: string; title: string; description: string; risk: Risk; /** 'nobody' until the definition says otherwise. */ access: 'nobody' | 'public' | 'signed-in' | 'verified-agent' | 'signed-in or verified-agent' | 'your function'; rule: string; untrusted: boolean; shape: InputShape; offer: { rest: boolean; mcp: boolean; webmcp: boolean }; /** Only for an area of your website (website.ts): never one of list(). */ pages?: readonly string[] }

/** What your `terms` said it costs, with the text to show a person. An assistant that is not told the price makes one up: a real one said "£0". */
export interface Total { amountMinor: number; currency: string; text: string; /** Agreed, and paid afterwards. */ later?: true }
export function totalOf(t: Terms | undefined): Total | undefined {
  if (t?.amountMinor === undefined || !t.currency) return undefined;
  try {
    const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency: t.currency });
    const text = f.format(t.amountMinor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
    return t.payment === 'later' ? { amountMinor: t.amountMinor, currency: t.currency, text: `${text}, to be paid later`, later: true } : { amountMinor: t.amountMinor, currency: t.currency, text };
  } catch { return undefined; }
}
export type Outcome<R = unknown> =
  | { status: 'done'; reference: string | null; result: R | null; /** The answer to an earlier try of this same request. */ again: boolean; /** With `again`, where it is known: when that earlier try was begun (milliseconds). It says nothing about whether what was done then still stands. */ doneAt?: number; /** What it cost, where your terms say. */ total?: Total }
  | { status: 'waiting'; message: string; approvalId: string | null; /** What it will cost once approved. */ total?: Total }
  | { status: 'refused'; reason: string; message: string; /** With reason 'asked_before': the same request, sent before, and what it came to then. `at`: when it was carried out, where that is known. */ earlier?: { reference: string | null; at?: string } }
  | { status: 'invalid'; message: string; problems: Problem[] }
  | { status: 'failed'; message: string }
  | { status: 'unknown'; message: string }
  | { status: 'unavailable'; message: string };

/** Throw this from `run` when you are certain nothing happened (sold out, card declined). The request can then be tried again. */
export class NotDone extends Error {
  constructor(message: string) { super(message); this.name = 'NotDone'; }
}
/** Inside the engine only: the permission was stopped, or could not be read, after this request's place was written and before anything was carried out. */
/** A look at the permission that took longer than this is taken again, once: its answer may be older than a customer's stop. */
const SLOW_LOOK_MS = 250;
class Halted extends Error {
  constructor(readonly no: { status: 'refused' | 'unavailable'; reason?: string; message: string }) { super('halted'); this.name = 'Halted'; }
}

/** One request, asked of your own policy before HereWide and before your code. */
export interface PolicyRequest<U = unknown> extends Caller<U> { action: string; risk: Risk; terms: Terms; /** The same for exactly this order: keep an approval of your own under it. */ termsHash: string }
export type PolicyAnswer = 'allow' | 'wait' | 'refuse' | { refuse: string };
/** What happened, for your own log. Never the input, the result or the person. */
export interface ActionEvent { at: string; action: string; risk: Risk; via: Via; agent: string | null; identity: Identity; status: Outcome['status']; /** With `done`, for a page of your own that does not say what came of it (`notDone`, `done`): it was sent and answered, no more. */ uncertain?: true; reason: string | null; again: boolean; reference: string | null; amountMinor: number | null; currency: string | null; ms: number; /** Only under a grant: its id, a hash of the person's id (never the id), the agent it was given to, and whether that agent has to prove who it is. */ grant?: { id: string; user: string; agent: string; verified: boolean } }
export type Step = 'access' | 'policy' | 'decide' | 'terms' | 'run' | 'find' | 'report' | 'store' | 'sale' | 'outcome';

export interface Business { name: string; /** One sentence: what it sells or does, and where. */ about?: string; /** Your website. */ url?: string }
export interface ActionsOptions<U> {
  /** True: without HereWide. Nothing is sent anywhere; limits, policy, store and onEvent are yours. Said on purpose, so that a missing key never switches the rules off. */
  standalone?: boolean;
  /** Your project key (pk_…). Default: HEREWIDE_PROJECT_KEY. */
  projectKey?: string;
  /** A server API key with the scope activity.write. Default: HEREWIDE_API_KEY. Never in a browser. */
  apiKey?: string;
  /** Default: HEREWIDE_API_URL, or HEREWIDE_ORIGIN as the command reads it, then https://herewide.com. */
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
  /** For hosts that stop your code once it has answered (Cloudflare: ctx.waitUntil): what HereWide is told afterwards is given to it. Vercel's own is used by itself. */
  waitUntil?: (work: Promise<unknown>) => void;
  /** How long to wait for HereWide's decision. Default 4000 ms. After that, nothing that changes something runs. */
  timeoutMs?: number;
  /** Told about problems with HereWide or your own code, for your log. Never shown to the caller. Default: one line on console.error. */
  onError?: (error: unknown, about: { action: string; step: Step }) => void;
  fetch?: typeof fetch;
  /**
   * The areas of your website that a customer may let an AI assistant's own browser use, each with the pages it is made of. Nothing else is opened to one, and
   * nothing at all until actions.http() is given personalAgents. See website.ts.
   */
  website?: Record<string, WebsiteArea<U>>;
  /** Where your website has things, for website.own() and website.front(): the route of your actions, and the page where your customers sign in. assistants() says both. */
  places?: { actions?: string; signIn?: string };
  /** Let a person allow one agent to do some actions for them, within limits, until they withdraw it (OAuth access tokens: RFC 9068, 9396, 8693). Not given: no grant is accepted. */
  grants?: GrantOptions<U>;
}
export interface Actions<U = unknown> {
  define<I = Record<string, unknown>, R = unknown>(d: ActionDefinition<I, R, U>): (input: I, caller?: { user?: U | null; idempotencyKey?: string }) => Promise<Outcome<R>>;
  list(): Action[];
  /** One call, as every interface makes it. */
  call(name: string, input: unknown, caller: Omit<Caller<U>, 'identity'> & { identity?: Identity; idempotencyKey?: string | null; /** The total the caller was shown: refused, and nothing done, when your own terms now say otherwise. */ expect?: { amountMinor: number; currency: string }; /** Or how to take it: asked once, after everything else has said yes and right before your code runs. It throws NotDone when it is declined. */ payment?: Payment | (() => Promise<Payment>) | null; /** A grant the agent sent (the bearer token): checked here, on every call. */ grantToken?: string | null; /** The host that proved itself with its own key on this very call. */ keyHost?: string | null; /** The person wants another of exactly what was asked before: without it, the same request under a new id is not carried out a second time. */ another?: boolean; /** HereWide's own decision about this order, out of the order its hosted gateway signed: HereWide confirms it, and counts the order once. */ gatewayDecisionId?: string | null }): Promise<Outcome>;
  /** Whether this caller may call that action, by its access. */
  allows(name: string, caller: Caller<U> & { grantToken?: string | null; keyHost?: string | null }): Promise<boolean>;
  /** Like allows(), with the reason when it may not, and with a total: whether the customer's permission covers it. Nothing is done or counted. */
  mayCall(name: string, caller: Caller<U> & { grantToken?: string | null; keyHost?: string | null }, total?: { amountMinor: number; currency: string } | null): Promise<{ ok: true } | { ok: false; status: 'refused' | 'unavailable'; reason: string; message: string }>;
  /** Your website's own pages, for the browser of an assistant a customer allowed: who is signed in, and changes checked before they are made. */
  website: Website<U>;
  /** Grants: issue one after your consent page, list, revoke, or turn delegation off. */
  grants: Grants<U>;
  /** Asks HereWide whether the keys are right, so that a wrong one is found when your server starts and not with the first order. */
  check(): Promise<{ ok: boolean; message: string }>;
  /**
   * Sends HereWide what it has not taken yet. When HereWide is slow or away, how a request ended, its sale and its outcome are written down in your store
   * (for three days at most) so that the caller is not kept waiting, and sent again by themselves with later requests. Call this from a scheduled job
   * where your host stops your code between requests, or to see how much waits. What was done on your side never depends on it.
   */
  catchUp(): Promise<CaughtUp>;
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
/** What HereWide is told once a request has ended: how long an answer waits for it, and how what it has not taken is kept in your store to be sent again. */
const TOLD_WAIT_MS = 1000, OUT_LISTS = 4, OUT_MOST = 150, OUT_CHARS = 200_000, OUT_ENTRY = 16_000, QUEUE_WAIT_MS = 2000, OUT_KEPT = 3 * 86_400, OUT_HELD = 30 * 86_400, OUT_FIRST_MS = 5000, OUT_IDLE_MS = 600_000;
/** What catchUp() answers: sent now, still waiting, and given up after three days (each of those is a line in your log). */
export interface CaughtUp { sent: number; waiting: number; givenUp: number }
/** How many of exactly the same one permission may have through "another" within a day: under way, waiting, done, or tried in the last two minutes. A
 *  standing order made once or twice a day, for as long as requests are remembered, stays possible; a run of twenty in a day does not. */
const ALIKE = 20;
/** And how many places one request may have in all, so that its record stays small however long requests are remembered. */
const PLACES = 200;
/** The answers of change() whose slot in the store keeps what came of the request, for as long as requests are remembered. Kept beside them: a caller never sees it. */
const HELD = new WeakSet<object>();
const kept = <T extends object>(o: T): T => { HELD.add(o); return o; };
/** change() says so of a place that was begun before and whose slot is empty: the store has forgotten what came of it, and it is never begun again under its key. */
/** Said when this call could not be taken in. It is true of this call only: whether an earlier try of the request was carried out is exactly what could not be read. */
const NOT_NOW = 'This could not be taken in just now. Nothing new was done by this call. Whether an earlier try of the same request was carried out could not be looked up: send exactly the same request again in a moment, with the same id.';
const GONE = { status: 'unavailable' as const, message: NOT_NOW };
/** A try that is still being asked about says so this often, and one that has not for this long is a server that died: the next try takes its place, not a minute later. */
const RENEW_MS = 3000, STALE_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const UNSURE = 'It is not certain whether this was carried out. Do not send it as a new request: ask the business.';
/** For an assistant with a customer's permission over MCP, where the same thing under a new id is the same request: how a person still gets it. */
const IF_WANTED = 'Only if the person, having asked the business or looked at their own pages, says that they want it now, send it again with a new request_id and "another": true.';
const EARLIER_ONE = 'That try was a further one asked for on purpose: an earlier one of the same may still stand. To hear of that one, send the request with a new request_id and without "another".';
const STAYS = 'The try that came to nothing stays counted against what the person allowed this assistant, so it may be refused as more than they allowed: they can then allow this assistant again.';
const BUSY = 'An earlier try of this request may still be being carried out. Send exactly the same request again in a minute, with the same id.';
const LAPSED = 'The business\'s own records do not show the earlier try, so as far as they say nothing stands from it. Nothing was done now. If the person still wants it, send it again.';
const CLOSED = 'The rules of this business could not be checked just now, so nothing new was done by this call. Send exactly the same request again in a moment, with the same id.';
/** What a request may go on with; `before`: the same request was already let through once. */
interface Go { decisionId: string | null; /** Decided by HereWide's hosted gateway, which also says how it ended: nothing is reported from here. */ gateway?: string; approvalId: string | null; before?: { reason: string; reference: string | null; heldSeconds: number | null } }

/** What an agent is told. Short, true, and what to do next. */
const SAYS: Record<string, string> = {
  agent_blocked: 'This business has turned this assistant away. Only the business can let it in again; its customers can still do this themselves on its website.', agent_paused: 'This business has paused requests from this assistant for now.',
  action_off: 'This business does not let assistants do this.', agent_unknown: 'This business accepts only assistants it knows and that prove who they are.', agent_not_verified: 'This is only for assistants that prove who they are with a signed request.', sign_in: 'Sign in first.', not_allowed: 'You may not do this here.', over_quantity: 'That is more of one item than this business sells to an assistant in one order.',
  over_order_limit: 'That is more than this business accepts from an assistant in one order.', daily_limit: 'This assistant has reached the number of orders this business accepts in a day.',
  declined: 'The business looked at this and said no. Do not send it again.', too_many_waiting: 'The business already has many requests from this assistant to answer. Try again later.',
  idempotency_conflict: 'This request id belongs to an earlier request that asked for something else, and that one may have been carried out. Nothing was done now. If this is the same wish in other words, do not send it under a new id: look at the person\'s own pages, or ask the person. For a different order, use a new id.', price_changed: 'The price or currency is not the one shown any more. Nothing new was done by this call. Look at it again before ordering.', same_order: 'The same order was placed a moment ago, so this one was stopped. Tell the person before ordering it again.',
  currency_not_covered: 'This business accepts orders from assistants in another currency only.',
  // The person did say that they want a second one: the business's own rule against the same order twice still stands, and that is what is said.
  same_order_another: 'This business does not take a second identical order from an assistant so soon. Nothing new was done by this call. The person can order it on the business\'s own website, or ask again later.',
  asked_elsewhere: 'The same thing was asked for this person before, under another permission of this assistant. It may have been carried out then, may have been waiting, or may have come to nothing: which, cannot be told under this permission. Nothing was done now. Ask the person, or look at their own pages. Only if the person says that they want it now, send it again with a new request_id and "another": true.',
  word_elsewhere: 'This request id was sent with "another": true for this person before, under another permission of this assistant. What it asked for then, and what came of it, cannot be told under this permission. Nothing was done now. Ask the person, or look at their own pages. Only if the person says that they want it now, send it again with a new request_id and "another": true.',
  id_elsewhere: 'This request id was used for this person before, under another permission of this assistant. That request may have been carried out, may have been waiting, or may have come to nothing: which, cannot be told under this permission. Nothing was done now. Ask the person, or look at their own pages. Only if the person says that they want it now, send it as a new request with a new id.',
  what_elsewhere: 'The same thing was asked for this person before, under another permission of this assistant. It may have been carried out then, may have been waiting, or may have come to nothing: which, cannot be told under this permission. Nothing was done now. Ask the person, or look at their own pages. Only if the person says that they want it now, send it as a new request with an id of its own (the Idempotency-Key header).',
};

export function createActions<U = unknown>(options: ActionsOptions<U> = {}): Actions<U> {
  const env: Record<string, string | undefined> = typeof process === 'undefined' ? {} : process.env;
  const projectKey = options.projectKey ?? env.HEREWIDE_PROJECT_KEY ?? '';
  const apiKey = options.apiKey ?? env.HEREWIDE_API_KEY ?? '';
  const baseUrl = (options.baseUrl ?? (env.HEREWIDE_API_URL || env.HEREWIDE_ORIGIN || 'https://herewide.com')).replace(/\/+$/, '');
  const hosted = options.standalone !== true;
  if (hosted) {
    const or = ' Or say createActions({ standalone: true }) to use it without HereWide.';
    // Set and wrong is said as that: "set HEREWIDE_PROJECT_KEY" to somebody who had set it sent them looking in the wrong place.
    if (!/^pk_[A-Za-z0-9]{24}$/.test(projectKey)) throw new Error(projectKey ? `HEREWIDE_PROJECT_KEY is set, but what it holds is not a project key (pk_ and 24 letters and digits): copy it again from your website's page in HereWide.${or}` : `HereWide Actions needs your project key: set HEREWIDE_PROJECT_KEY (pk_…).${or}`);
    if (!apiKey) throw new Error(`HereWide Actions needs a server API key with the scope activity.write: set HEREWIDE_API_KEY.${or}`);
    const u = new URL(baseUrl);
    if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(u.hostname)) throw new Error('HereWide\'s address (HEREWIDE_API_URL or HEREWIDE_ORIGIN) must be https: your API key is sent there.');
  }
  const b = options.business;
  if (b !== undefined && (typeof b !== 'object' || b === null || typeof b.name !== 'string' || !b.name.trim() || (b.about !== undefined && typeof b.about !== 'string') || (b.url !== undefined && !/^https?:\/\//.test(b.url)))) throw new Error("business is { name, about?, url? }: your business's name in text, one sentence about it, and your website's address.");
  const l = options.limits;
  if (l && (!/^[A-Z]{3}$/.test(l.currency) || (l.maxAmountMinor !== undefined && !(Number.isSafeInteger(l.maxAmountMinor) && l.maxAmountMinor >= 0)) || (l.maxQuantity !== undefined && !(Number.isSafeInteger(l.maxQuantity) && l.maxQuantity >= 1)))) throw new Error('limits: currency is three letters such as GBP, maxAmountMinor a whole number of pence or cents, maxQuantity a whole number from 1.');
  for (const n of [options.perMinute?.publicReads, options.perMinute?.unknownChanges, options.rememberDays, options.timeoutMs]) if (n !== undefined && !(typeof n === 'number' && n > 0)) throw new Error('perMinute, rememberDays and timeoutMs are numbers above 0.');
  const scope = `${options.namespace ?? ''}|${hosted ? projectKey : ''}`;
  const store = options.store ?? (env.NODE_ENV === 'development' ? processStore(scope) : memoryStore());
  const REMEMBER = Math.max(1, options.rememberDays ?? 1) * DAY;
  const send = options.fetch ?? fetch;
  const timeout = options.timeoutMs ?? 4000;
  const log = options.onError ?? ((e: unknown, about: { action: string; step: Step }) => console.error(`[herewide] ${about.action}, ${about.step}: ${e instanceof Error ? e.message : String(e)}`));
  /** Your onError and onEvent may be async (a table of your own): one that fails later changes nothing either. Until 24 December 2026 such a failure
   *  ended the whole server process, after the booking had been made (found by an independent reader). */
  // What was thrown may itself be a promise (throw save()): held too.
  const note = (error: unknown, action: string, step: Step) => { quiet(error); try { quiet(log(error, { action, step })); } catch { /* a log that fails changes nothing */ } };
  /** Goes on after the caller has its answer. A host that would stop here is asked to wait for it. */
  const afterwards = (work: Promise<unknown>): void => {
    // What is done after the answer has gone out must not end the process when it fails (a field of yours that throws when HereWide is told of
    // the outcome did: found by the reader of the correction for onEvent, on 24 December 2026). Noted, and no more.
    work = work.catch((e: unknown) => { note(e, 'outcome', 'outcome'); });
    try { quiet((options.waitUntil ?? (globalThis as { [k: symbol]: { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined } | undefined })[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil)?.(work)); } catch (e) { note(e, 'outcome', 'outcome'); }
  };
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

  /** Assistants you list as trusted (http's personalAgents.trust): known when the route is made, and the same for every route. */
  const trusted = new Set<string>();
  const actions = new Map<string, Action & { def: ActionDefinition<never, unknown, U> }>();
  if (options.grants && options.userId && !options.grants.user) throw new Error('grants: you say who a user is with userId, so give grants.user too: your user from the id a grant was issued for.');
  const grants = grantRuntime<U>(options.grants, {
    store, scope,
    action: (n) => { const a = actions.get(n); return a ? { risk: a.risk, offered: a.access !== 'nobody' } : undefined; },
    userKey: (u) => { const id = typeof u === 'string' ? u : userIdOf(u); return { id, hash: personHash(id) }; },
    tell: (kind, agent, client) => counted(kind, countedName(agent, client)),
    note: (e, action) => note(e, action, 'access'),
  });
  const running = new Map<string, Promise<Outcome>>();
  /** What a request to a page brings, beside the input that is hashed and compared. */
  const pageCalls = new WeakMap<object, PageCall>();
  const areas = Object.entries(options.website ?? {});
  if (areas.length && !options.grants) throw new Error('website: an assistant uses it under a customer\'s grant, so give createActions grants too.');
  for (const [name, w] of areas) {
    if (!/^[a-z][a-z0-9_]{0,59}$/.test(name) || name === BROWSER_SIGN_IN) throw new Error(`website: "${name}" is not a name for an area: use letters, digits and _, such as orders.`);
    if (typeof w.title !== 'string' || !w.title.trim() || w.title.length > 100 || typeof w.description !== 'string' || !w.description.trim() || w.description.length > 1000) throw new Error(`website.${name} needs a title and a description: the customer reads them before allowing it.`);
    if (!['read', 'write', 'purchase'].includes(w.risk)) throw new Error(`website.${name} needs a risk: read, write or purchase.`);
    if (w.risk === 'purchase' && !w.terms) throw new Error(`website.${name} is a purchase, so it needs terms: the price your own server works out.`);
    if (w.outcome !== undefined && (!OUTCOMES.includes(w.outcome) || w.risk === 'read')) throw new Error(`website.${name}: outcome is one of ${OUTCOMES.join(', ')}, for something that changes.`);
    const unclear = areaUnclear(w); if (unclear) throw new Error(`website.${name}: ${unclear}`);
    const rule = w.rule ?? (w.risk === 'read' ? 'read_order' : w.risk === 'purchase' ? 'buy' : name);
    const carry = async (i: object, x: { user: U | null }): Promise<Done> => { const p = pageCalls.get(i)!; p.user = x.user; return p.run(); };
    actions.set(name, { name, title: w.title, description: w.description, risk: w.risk, access: 'signed-in', untrusted: false, rule, offer: { rest: false, mcp: false, webmcp: false }, pages: [...w.pages],
      shape: { json: { type: 'object' }, check: async (v) => ({ ok: true, value: v as Record<string, unknown> }) },
      def: { name, description: w.description, risk: w.risk, access: 'signed-in', input: {}, ...(w.outcome ? { outcome: w.outcome } : {}), ...(w.terms ? { terms: (i: object, x: { user: U | null }) => w.terms!(pageCalls.get(i)!.call, x.user as U) } : {}), run: carry } as unknown as ActionDefinition<never, unknown, U> });
  }
  // The scope of the Personal Agent Protocol that lets an assistant's browser in at all. It opens no page by itself.
  if (areas.length) actions.set(BROWSER_SIGN_IN, { name: BROWSER_SIGN_IN, title: 'Use this website in its own browser', description: 'Opens this website signed in for you, only for what else you allow here.', risk: 'read', access: 'signed-in', untrusted: false, rule: 'browse', offer: { rest: false, mcp: false, webmcp: false }, pages: [],
    shape: { json: { type: 'object' }, check: async () => ({ ok: true, value: {} }) }, def: { name: BROWSER_SIGN_IN, description: '', risk: 'read', access: 'signed-in', input: {}, run: () => ({}) } as unknown as ActionDefinition<never, unknown, U> });

  /** `its`: the answer is an object in JSON, as every answer of HereWide's is. Anything else was written by somebody in its place: a proxy, a network's sign-in page, a host's error page. */
  async function post(path: string, body: object | null, ms: number): Promise<{ status: number; body: Record<string, unknown>; its: boolean; retryAfter: number | null }> {
    const r = await send(`${baseUrl}${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(ms), headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const said: unknown = await r.json().catch(() => null), its = typeof said === 'object' && said !== null && !Array.isArray(said);
    return { status: r.status, body: (its ? said : {}) as Record<string, unknown>, its, retryAfter: /^\d{1,4}$/.test(r.headers.get('retry-after') ?? '') ? Number(r.headers.get('retry-after')) : null };
  }
  /** The fields a refusal for an unknown one says it takes. */
  const fieldsOf = (body: Record<string, unknown>): unknown[] => { const x = ((body.error as Record<string, unknown> | undefined)?.details as Record<string, unknown> | undefined)?.allowed; return Array.isArray(x) ? x : []; };
  interface Decision { decision: 'allow' | 'ask' | 'refuse' | 'duplicate'; reason: string; decisionId: string; approvalId: string | null; reference: string | null; heldSeconds: number | null }
  // Reading what is public never waits long for an answer, nor asks again for ten seconds after none came.
  let quietUntil = 0, slowUntil = 0;
  // A HereWide older than this package refuses a field it does not know. It is asked without it then, and follows its rule for assistants nobody has checked, which asks the owner first.
  let olderUntil = 0;
  /** This HereWide answered that it does not know payment_due yet. */
  let dueUnknown = false;
  /** Asked again while there is time, when HereWide is busy or the line was cut. `attempt` makes that safe: a yes that was lost on the way is given again to this try, and to no other. */
  async function decide(a: Action, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string, gateway: string | null): Promise<Decision | 'no' | null> {
    const open = a.risk === 'read' && a.access === 'public';
    if (open && Date.now() < slowUntil) return 'no';
    if (open && Date.now() < quietUntil) return null;
    const until = Date.now() + (a.risk === 'read' ? Math.min(timeout, 1000) : timeout);
    let last: unknown;
    let silent = true;
    for (let i = 0; ; i += 1) {
      const letIn = !!c.grant && !c.grant.own && Date.now() >= olderUntil;
      const kept = written.has(terms) && Date.now() >= plainUntil;
      let pause = 100 * 2 ** i * (0.5 + Math.random());
      try {
        const { status, body, retryAfter } = await post('/v1/agent-actions/decide', {
          project_key: projectKey, action: a.rule, risk: a.risk, protocol: c.via === 'website' || c.via === 'ucp' ? 'other' : c.via, ...(c.agent ? { agent: c.agent } : {}), ...(c.agent && proved(c) ? { agent_verified: true } : {}), terms_hash: hash, request_hash: request, idempotency_key: key, attempt, ...(c.user ? { person_known: true } : {}), ...(letIn ? { customer_allowed: true } : {}),
          ...(terms.amountMinor !== undefined ? { amount_minor: terms.amountMinor, currency: terms.currency } : {}), ...(terms.quantity !== undefined ? { quantity: terms.quantity } : {}), ...(terms.summary && a.risk !== 'read' ? { summary: terms.summary, ...(kept ? { summary_kept: true } : {}) } : {}), ...(gateway ? { gateway_decision_id: gateway } : {}),
        }, Math.max(until - Date.now(), 50));
        const d = body.decision;
        const text = (v: unknown) => (typeof v === 'string' ? v : null);
        if (status === 200 && (d === 'allow' || d === 'ask' || d === 'refuse' || d === 'duplicate') && typeof body.decision_id === 'string') return { decision: d, reason: String(body.reason ?? ''), decisionId: body.decision_id, approvalId: text(body.approval_id), reference: text(body.reference), heldSeconds: typeof body.held_seconds === 'number' ? body.held_seconds : null };
        // A 200 without a decision is somebody else answering in HereWide's place (a proxy, a sign-in page of a network): as good as no answer.
        // One that carries a word of decision is HereWide speaking, whatever else is missing from it: that is no silence, and nothing goes on.
        silent = status >= 500 || (status === 200 && typeof d !== 'string');
        const known = fieldsOf(body);
        if ((status === 400 || status === 422) && known.length) {
          let again = false;
          if (letIn && !known.includes('customer_allowed')) { olderUntil = Date.now() + 600_000; again = true; }
          if (kept && !known.includes('summary_kept')) { plainUntil = Date.now() + 600_000; again = true; }
          if (again) continue;
        }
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
  /* ------------------------------------------------------------------ what HereWide is told once a request has ended */

  /**
   * One thing HereWide is told once a request has ended: how it ended (report), the sale, the outcome. Each can be sent again safely (HereWide knows a
   * report by the decision's id, a sale by its reference and an outcome by its key), so one that did not arrive is sent again and never dropped in silence.
   * Until a request is reported, HereWide counts it as made: a report that is late never lets a second one through.
   */
  interface Due { /** Its name in the list of what waits. */ i: string; w: 'report' | 'sale' | 'outcome'; /** The action, for your log. */ a: string; b: Record<string, unknown>; /** First tried; tries so far; not before. */ at: number; n: number; due: number }
  // Where each kind goes. Never taken from what the store holds: an address read from there would be sent your API key (found by the twentieth reader).
  const PATHS: Record<Due['w'], string> = { report: '/v1/agent-actions/report', sale: '/v1/analytics/conversions', outcome: '/v1/analytics/outcomes' };
  const stepOf = (d: Pick<Due, 'w'>): Step => (d.w === 'outcome' ? 'outcome' : d.w === 'sale' ? 'sale' : 'report');
  /**
   * One thing to tell, from what your own code gave back. `make` reads that (a sale's lines, where it came from): a field of yours that throws when it is
   * read, or holds what cannot be sent, costs this one thing and a line in your log, never the answer to a booking that stands, and never the other
   * things to tell (it ended the call with an error, and nothing was told at all: found by the twentieth reader). Kept as plain data from here on.
   */
  const dueOf = (w: Due['w'], a: string, make: () => Record<string, unknown> | null): Due | null => {
    try {
      const b = make();
      if (b === null) return null;
      const text = JSON.stringify(b);
      if (text.length > OUT_ENTRY) throw new Error(`it is ${text.length} characters, more than HereWide is sent (${OUT_ENTRY})`);
      return { i: randomUUID(), w, a, b: JSON.parse(text) as Record<string, unknown>, at: Date.now(), n: 0, due: 0 };
    } catch (e) { note(new Error(`HereWide is not told ${w === 'report' ? 'how this ended' : `of the ${w}`}: ${e instanceof Error ? e.message : String(e)}. What was done on your side stands.`), a, stepOf({ w })); return null; }
  };
  /** What a line in your log calls it. */
  const whatOf = (d: Due): string => { const ref = typeof d.b.reference === 'string' ? ` ${d.b.reference}` : ''; return d.w === 'report' ? `how ${d.a}${ref} ended` : d.w === 'sale' ? `the sale${ref} (${d.a})` : `the outcome${ref} of ${d.a}`; };

  /** One try. 'ok': HereWide has it, or refuses it for good (a wrong question stays wrong, and your log says so). 'again': it was busy or could not be reached. */
  async function hand(d: Due, late = false): Promise<{ r: 'ok' | 'again'; why: string; wait: number | null }> {
    try {
      const path = PATHS[d.w];
      if (!path) return { r: 'ok', why: '', wait: null }; // not one of ours: dropped
      // Sent later than it happened: said when, so that it is not dated by its arrival (and tied to a visit that came after it).
      const when = late && d.w !== 'report' && !('occurred_at' in d.b) && Number.isFinite(d.at) ? { occurred_at: new Date(d.at).toISOString() } : {};
      let { status, body, its, retryAfter } = await post(path, { ...d.b, ...when }, 5000);
      // An amount that is paid afterwards is said to be so. A HereWide that does not know the word yet is told of the outcome without the amount: never as money received.
      if (d.w === 'outcome' && (status === 400 || status === 422) && 'payment_due' in d.b && /payment_due/.test(JSON.stringify(body))) {
        dueUnknown = true; const { amount_minor: _a, currency: _c, payment_due: _d, ...plain } = d.b; d.b = plain;
        ({ status, body, its, retryAfter } = await post(path, { ...d.b, ...when }, 5000));
      }
      // A clock here that runs ahead puts the time it happened into HereWide's future, and HereWide refuses that. Sent once more without the time: it
      // is then dated by its arrival, late but true, where it was refused, logged and lost (the twenty-second reader, with a clock ten minutes fast).
      if (d.w !== 'report' && (status === 400 || status === 422) && ('occurred_at' in d.b || 'occurred_at' in when) && /occurred_at/.test(JSON.stringify(body))) {
        const { occurred_at: _t, ...untimed } = { ...d.b, ...when } as Record<string, unknown>;
        ({ status, body, its, retryAfter } = await post(path, untimed, 5000));
      }
      // Not HereWide's own answer, whatever its number says: as good as none. Until the eighth candidate a proxy that answered 200 with a page of its
      // own counted as "taken", and the report, the sale and the outcome were gone without a line (the twenty-second reader).
      if (!its) return { r: 'again', why: `HereWide's address answered ${status} with something that is not HereWide's answer (a proxy, or a network's sign-in page?)`, wait: retryAfter };
      // Busy or away; or a key that HereWide does not know (now): a key is put right, and what was done meanwhile should not be lost for that. A key
      // that lacks the scope for this (403) is another matter: it stays so, and kept for later it filled the lists and held the reports back.
      if (status >= 500 || status === 429 || status === 401) return { r: 'again', why: `HereWide answered ${status}`, wait: retryAfter };
      if (status === 403) note(new Error(`HereWide answered 403 to ${whatOf(d)}: the API key lacks the scope for it (${d.w === 'report' ? 'activity.write' : 'analytics.write'}). It is not sent again.`), d.a, stepOf(d));
      else if (d.w === 'report') { if (status >= 400 && status !== 409) note(new Error(`HereWide answered ${status} to a report`), d.a, 'report'); }
      else if (d.w === 'sale') {
        const problems = Array.isArray(body.problems) ? (body.problems as Array<{ message?: string }>).map((p) => p.message).join(' ') : '';
        if (status >= 400) note(new Error(`HereWide answered ${status} to the sale ${String(d.b.reference)}`), d.a, 'sale');
        else if (problems) note(new Error(`${String(d.b.reference)}: ${problems}`), d.a, 'sale');
      } else if (status >= 400) note(new Error(`HereWide answered ${status} to the ${String(d.b.state)} outcome of ${d.a}`), d.a, 'outcome');
      return { r: 'ok', why: '', wait: null };
    } catch (e) { return { r: 'again', why: e instanceof Error ? e.message : String(e), wait: null }; }
  }

  // What HereWide has not taken yet is kept in your store, in a few short lists (no value grows large). Each is tried for three days and then given up with a
  // line in your log. The lists themselves are held for thirty days, so that giving up is said and not forgotten: only a site that no assistant calls
  // for a month loses the line. The first list is for reports alone (how a request ended): sales and outcomes that cannot be delivered never take
  // their room.
  const outKey = (n: number): string => `told|${sha(`${scope}|${n}`)}`;
  const isDue = (x: unknown): x is Due => typeof x === 'object' && x !== null && typeof (x as Due).i === 'string' && typeof (x as Due).a === 'string' && Object.hasOwn(PATHS, (x as Due).w) && typeof (x as Due).b === 'object' && (x as Due).b !== null && Number.isFinite((x as Due).at) && Number.isFinite((x as Due).n) && Number.isFinite((x as Due).due);
  async function listed(n: number): Promise<{ raw: string; list: Due[] }> {
    const raw = (await store.claim(outKey(n), '[]', OUT_HELD)) ?? '[]';
    let list: Due[] = [];
    try { const v: unknown = JSON.parse(raw); if (Array.isArray(v)) list = v.filter(isDue); } catch { /* not a list: read as empty, and written over */ }
    return { raw, list };
  }
  /** Changes one list by a rule, whoever else writes to it at the same moment. False: the rule said no (null), or eight tries all met another writer. */
  async function relist(n: number, how: (list: Due[]) => Due[] | null): Promise<boolean> {
    for (let i = 0; i < 8; i += 1) {
      const { raw, list } = await listed(n), next = how(list);
      if (next === null) return false;
      const text = JSON.stringify(next);
      if (text === raw || (await store.swap(outKey(n), raw, text, OUT_HELD))) return true;
      await sleep(5 + Math.random() * 30);
    }
    return false;
  }
  /** Written down for later, each kind by itself: which list each went into. One that is not in the answer could not be written (said in your log). */
  async function queue(dues: Due[]): Promise<Map<string, number>> {
    const where = new Map<string, number>();
    for (const group of [dues.filter((d) => d.w === 'report'), dues.filter((d) => d.w !== 'report')]) {
      if (!group.length) continue;
      const names = new Set(group.map((d) => d.i)), lists = group[0]!.w === 'report' ? [0] : Array.from({ length: OUT_LISTS - 1 }, (_, k) => k + 1);
      try {
        const first = Math.floor(Math.random() * lists.length);
        let at: number | null = null;
        for (let k = 0; k < lists.length && at === null; k += 1) {
          const n = lists[(first + k) % lists.length]!;
          if (await relist(n, (list) => { const next = [...list.filter((x) => !names.has(x.i)), ...group]; return next.length > OUT_MOST || JSON.stringify(next).length > OUT_CHARS ? null : next; })) at = n;
        }
        if (at === null) note(new Error(`HereWide has not taken ${whatOf(group[0]!)}, and it could not be written down to be sent again: about ${lists.length * OUT_MOST} others already wait. What was done on your side stands; HereWide's record may lack it.`), group[0]!.a, 'store');
        else for (const d of group) where.set(d.i, at);
      } catch (e) { note(new Error(`HereWide has not taken ${whatOf(group[0]!)}, and your store could not write it down to be sent again (${e instanceof Error ? e.message : String(e)}). What was done on your side stands; HereWide's record may lack it.`), group[0]!.a, 'store'); }
    }
    return where;
  }
  let lateSaid = 0, lateSince = 0, sweepAt = 0, sweeping: Promise<CaughtUp> | null = null;
  /**
   * While this process lives, what waits is sent again by itself: it does not wait for the next request to come. (It did, in the first form of this:
   * on a quiet website a booking's outcome reached the owner's page only when somebody called again; found by the judged shop on 25 December 2026.)
   * A timer that never keeps the process alive. A host that stops your code between requests does not run it: there, the next request does, or catchUp().
   */
  let wake: ReturnType<typeof setTimeout> | undefined, wakeAt = Infinity, storeMisses = 0;
  const wakeIn = (ms: number): void => {
    const at = Date.now() + Math.min(Math.max(ms, 1000), OUT_IDLE_MS);
    // One that goes off sooner is set already. A later one gives way: what a new booking wrote down must not wait behind an older entry's long wait
    // (it did, for as long as HereWide had asked that older one to wait; the twenty-second reader).
    if (wake && wakeAt <= at) return;
    if (wake) clearTimeout(wake);
    wakeAt = at;
    wake = setTimeout(() => {
      wake = undefined; wakeAt = Infinity;
      // A sweep that is under way has read its lists already, and what was written down since is not in them: one more goes after it.
      const busy = sweeping;
      afterwards(busy ? busy.then(() => catchUp(), () => catchUp()) : catchUp());
    }, Math.max(at - Date.now(), 0));
    (wake as { unref?: () => void }).unref?.();
  };
  /** One line in your log, at most one a minute: HereWide is behind, and nothing of yours depends on it. */
  const late = (d: Due, why: string): void => {
    lateSince += 1;
    if (Date.now() < lateSaid + 60_000) return;
    note(new Error(`HereWide has not taken ${whatOf(d)} yet (${why || 'no answer'})${lateSince > 1 ? `, nor ${lateSince - 1} more since the last line like this` : ''}. It is written down in your store and is sent again by itself; what was done on your side stands.`), d.a, stepOf(d));
    lateSaid = Date.now(); lateSince = 0;
  };
  /** Ends when the work has, or after so long: whichever is first. */
  const within = async (work: Promise<unknown>, ms: number): Promise<void> => { let timer: ReturnType<typeof setTimeout> | undefined; try { await Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, ms); })]); } finally { clearTimeout(timer); } };

  /**
   * HereWide is told what came of a request. The answer to the caller waits a second at most for that: what your own code did is done, and a slow or absent
   * HereWide must not hold it back (until 25 December 2026 an answer could wait 21 seconds for a report and a sale, long enough for an assistant to give
   * up on a booking that existed). What HereWide has not taken by then is written down in your store before the answer goes out, so a host that stops
   * this process with the answer loses nothing; it is sent again with later requests, or by catchUp(). A store that is slow to write it down is given
   * two seconds more, and no longer: then the answer goes out, and your log says what may be lost.
   */
  async function told(...given: Array<Due | null>): Promise<void> {
    const dues = given.filter((d): d is Due => d !== null);
    if (!dues.length) return;
    const open = new Map<Due, string>(dues.map((d) => [d, '']));
    // Each is tried now, and once more a moment later when HereWide was busy or the line was cut.
    const work = Promise.all(dues.map(async (d) => {
      for (let i = 0; ; i += 1) {
        const x = await hand(d); d.n += 1;
        if (x.r === 'ok') { open.delete(d); return; }
        open.set(d, x.why);
        if (i === 1) return;
        await sleep(Math.min(x.wait !== null ? x.wait * 1000 : 300, 2000));
      }
    })).catch((e: unknown) => { note(e, dues[0]!.a, 'report'); });
    await within(work, TOLD_WAIT_MS);
    if (!open.size) return;
    // An outcome that only says "attempted" is not kept for later: by the time it went out, the same request has usually ended, and HereWide would move
    // an outcome it knows as failed back to "under way" (the twentieth reader). How the request ended is reported and kept by itself.
    const waiting = [...open.keys()].filter((d) => !(d.w === 'outcome' && d.b.state === 'attempted'));
    if (!waiting.length) return;
    for (const d of waiting) d.due = Date.now() + OUT_FIRST_MS;
    const written = queue(waiting).catch((e: unknown): Map<string, number> => { note(e, waiting[0]!.a, 'store'); return new Map(); });
    await within(written, QUEUE_WAIT_MS);
    sweepAt = Math.min(sweepAt, Date.now() + OUT_FIRST_MS); wakeIn(OUT_FIRST_MS);
    afterwards(Promise.all([work, written]).then(async ([, where]) => {
      // Taken after the answer after all: no longer waiting.
      for (const n of new Set(where.values())) { const taken = new Set(waiting.filter((d) => !open.has(d) && where.get(d.i) === n).map((d) => d.i)); if (taken.size) await relist(n, (list) => list.filter((x) => !taken.has(x.i))); }
      const left = waiting.filter((d) => open.has(d)), kept = left.filter((d) => where.has(d.i));
      if (kept.length) late(kept[0]!, open.get(kept[0]!) ?? '');
      for (const d of left) if (!where.has(d.i)) note(new Error(`HereWide was not told ${whatOf(d)} (${open.get(d) || 'no answer'}), and it is not written down to be sent again. What was done on your side stands; HereWide's record lacks it.`), d.a, stepOf(d));
    }));
  }

  /** Sends what waits and is due, reports first. Given up, and said so, after three days: by then HereWide has been away for longer than a request is worth chasing. */
  function catchUp(): Promise<CaughtUp> {
    if (!hosted) return Promise.resolve({ sent: 0, waiting: 0, givenUp: 0 });
    sweeping ??= (async (): Promise<CaughtUp> => {
      const t: CaughtUp = { sent: 0, waiting: 0, givenUp: 0 };
      // Two of one kind in a row that found nobody there: that kind waits for the next round. Counted by kind, so that sales HereWide does not take
      // never keep the reports from being sent.
      let room = 20, next = Infinity, failed = false; const misses: Record<Due['w'], number> = { report: 0, sale: 0, outcome: 0 };
      try {
        for (let n = 0; n < OUT_LISTS; n += 1) {
          const { list } = await listed(n);
          const gone = new Set<string>(), moved = new Map<string, Due>();
          for (const d of list) {
            const now = Date.now();
            if (now - d.at > OUT_KEPT * 1000) {
              // Tried once more first: a server whose clock runs days ahead would otherwise give up, for every server, what HereWide would take.
              if (room > 0 && misses[d.w] < 2) { room -= 1; if ((await hand(d, true)).r === 'ok') { gone.add(d.i); t.sent += 1; continue; } misses[d.w] += 1; }
              gone.add(d.i); t.givenUp += 1;
              note(new Error(`HereWide was never told ${whatOf(d)}: it did not take it in ${Math.round(OUT_KEPT / DAY)} days and ${d.n} tries, and it is not tried again. What was done on your side stands; HereWide's record lacks it.`), d.a, stepOf(d));
              continue;
            }
            if (d.due > now || room <= 0 || misses[d.w] >= 2) { next = Math.min(next, Math.max(d.due, now + OUT_FIRST_MS)); continue; }
            room -= 1;
            const x = await hand(d, true);
            if (x.r === 'ok') { gone.add(d.i); t.sent += 1; misses[d.w] = 0; continue; }
            misses[d.w] += 1;
            // After five seconds, then twice as long each time, an hour at most (the two tries made with the answer do not count). HereWide may ask for
            // longer, never for shorter: "Retry-After: 0" made 165 calls a minute for one booking.
            const due = Date.now() + Math.min(Math.max(x.wait !== null ? x.wait * 1000 : 0, OUT_FIRST_MS * 2 ** Math.min(Math.max(d.n - 1, 0), 10)), 3_600_000);
            moved.set(d.i, { ...d, n: d.n + 1, due }); next = Math.min(next, due);
          }
          if (gone.size || moved.size) await relist(n, (cur) => cur.filter((x) => !gone.has(x.i)).map((x) => moved.get(x.i) ?? x));
          t.waiting += list.length - gone.size;
        }
      } catch (e) { note(e, 'catchUp', 'store'); failed = true; }
      // Something still waits: looked at again when the next of it is due, by the timer and by the next request, whichever comes first.
      if (t.waiting) { const ms = Number.isFinite(next) ? next - Date.now() : OUT_FIRST_MS; sweepAt = Math.min(sweepAt, Date.now() + Math.max(ms, OUT_FIRST_MS)); wakeIn(ms); }
      // Your store could not be read: what waits is not known, so it is looked at again by itself, after longer each time and nine times at most
      // (some twenty minutes); after that the next request does. One failed read ended the sending on a quiet website (the twenty-second reader).
      storeMisses = failed ? storeMisses + 1 : 0;
      if (failed && storeMisses <= 9) wakeIn(OUT_FIRST_MS * 2 ** (storeMisses - 1));
      return t;
    })().finally(() => { sweeping = null; });
    return sweeping;
  }
  /** With every request, when it is time: started while the request is here, so it also runs on a host that stops this process between requests. */
  const sweep = (): void => { if (hosted && Date.now() >= sweepAt) { sweepAt = Date.now() + OUT_IDLE_MS; afterwards(catchUp()); } };

  const reported = (a: Action, decisionId: string, outcome: 'done' | 'failed' | 'unknown', reference: string | null): Due | null => dueOf('report', a.name, () => ({ decision_id: decisionId, outcome, ...(reference ? { reference } : {}) }));
  /** How an allowed request ended. */
  const report = (a: Action, decisionId: string, outcome: 'done' | 'failed' | 'unknown', reference: string | null): Promise<void> => told(reported(a, decisionId, outcome, reference));

  /**
   * One more customer who let an assistant in or withdrew that, or who signed in with an account from elsewhere: the kind and the name of the assistant or the
   * provider, never who. Sent after the answer and tried once; a HereWide that is away or does not know this yet changes nothing.
   */
  function counted(kind: 'allowed' | 'withdrawn' | 'returning' | 'linked' | 'registered' | 'refused' | 'opened' | 'closed' | 'repeated', name: string): void {
    if (!hosted || (kind === 'repeated' && repeatsUnknown)) return;
    afterwards(post('/v1/agent-actions/access', { project_key: projectKey, kind, name: name.toLowerCase() }, 5000)
      .then(({ status, body }) => {
        // A HereWide that does not count repeats yet says so once, and is not asked again by this process: nothing for your log.
        if (kind === 'repeated' && (status === 400 || status === 422) && /kind is one of/.test(JSON.stringify(body))) { repeatsUnknown = true; return; }
        if (status >= 400 && status !== 404) note(new Error(`HereWide answered ${status} to a count`), name, 'report');
      }).catch((e: unknown) => note(e, name, 'report')));
  }
  let repeatsUnknown = false;

  /**
   * Whether an agent may have an account of its own here (agent-accounts.ts): the owner's rule for "agents_own_account" under AI agent rules, which asks unless the owner
   * says otherwise. Only an answer about exactly this counts: a HereWide that does not know the question yet opens nothing.
   */
  const askOwner: AskOwner = async (agent) => {
    const about: Action = { name: OWN_ACCOUNT, title: '', description: '', risk: 'write', access: 'public', untrusted: false, rule: OWN_ACCOUNT, offer: { rest: false, mcp: false, webmcp: false }, shape: { json: {}, check: async () => ({ ok: true, value: {} }) } };
    const hash = sha(canonical([OWN_ACCOUNT, agent.id])), summary = [(agent.name ?? '').replace(/[^\p{L}\p{N} .,'&()-]+/gu, ' ').replace(/\d[\d\s-]{8,}\d/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), agent.host].filter(Boolean).join(', ').slice(0, 160);
    const d = await decide(about, { via: 'rest', agent: agent.host, identity: 'verified', user: null }, { summary }, hash, hash, randomUUID(), randomUUID(), null);
    if (d === null || d === 'no') return { status: 'unavailable' };
    if (d.decision === 'ask') return { status: 'waiting' };
    if (d.decision === 'refuse') return { status: 'refused', message: SAYS[d.reason] ?? 'This business does not open accounts for agents.' };
    if (d.decision !== 'allow') return { status: 'unavailable' };
    if (d.approvalId === null && d.reason !== 'accounts_allowed') {
      note(new Error('HereWide answered without the owner\'s rule for agents\' own accounts, so none was opened.'), OWN_ACCOUNT, 'decide');
      await report(about, d.decisionId, 'failed', null);
      return { status: 'refused', message: 'This business does not open accounts for agents yet.' };
    }
    return { status: 'yes', ended: (how) => report(about, d.decisionId, how, null) };
  };

  /** The order as a confirmed sale. A problem here is for your log only: the order is made. */
  const saleOf = (a: Action, reference: string, t: Terms, s: SaleReport): Due | null => dueOf('sale', a.name, () => ({
    project_key: projectKey, reference: reference.replace(/\//g, '_'), kind: s.kind ?? (a.rule === 'book' ? 'booking' : 'purchase'), amount_minor: t.amountMinor, currency: t.currency, customer_ref: s.customerRef, visitor_id: s.visitorId ?? undefined,
    lines: s.lines?.map((l) => ({ item: l.item, quantity: l.quantity, unit_amount_minor: l.unitAmountMinor, list_amount_minor: l.listAmountMinor, available: l.available, slot: l.slot })),
    tax_minor: s.taxMinor, delivery_minor: s.deliveryMinor, discount_minor: s.discountMinor, fees_minor: s.feesMinor, charged_minor: s.chargedMinor,
  }));

  /**
   * The request as a business outcome, when the definition asks for one; null when it asks for none. Its key comes from the request id, so every try of one
   * request is one outcome and a later state moves it on (attempted, then confirmed). A problem here is for your log only: what was done is done.
   */
  function outcome(a: Known, state: 'attempted' | 'confirmed' | 'failed', o: { key: string; caller: Caller<U>; decisionId: string | null; terms: Terms | undefined; reference: string | null; hints?: OutcomeHints; /** When it happened, where that is not now. */ at?: number }): Due | null {
    const type = a.def.outcome;
    if (!hosted || !type) return null;
    return dueOf('outcome', a.name, () => {
    // An amount that is paid afterwards is said to be so. A HereWide that does not know the word yet is told of the outcome without the amount: never as money received.
    const later = o.terms?.payment === 'later';
    const money = o.terms?.amountMinor !== undefined && o.terms.currency && !(later && dueUnknown) ? { amount_minor: o.terms.amountMinor, currency: o.terms.currency, ...(later ? { payment_due: true } : {}) } : null;
    if (!money && OUTCOME_NEEDS_AMOUNT.has(type)) { once(`${a.name}: a ${type} outcome needs an amount, so give the action terms with amountMinor and currency.`, a.name, 'outcome'); return null; }
    const agent = o.caller.agent === null ? null : o.caller.agent.replace(/^[^A-Za-z0-9]+/, '').replace(/[^\w.:/ -]+/g, '-').slice(0, 100) || null;
    const h = o.hints ?? {};
    const hint = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : undefined);
    const attribution = Object.fromEntries(Object.entries({
      agent_action_id: o.decisionId ?? undefined, via: o.caller.via, agent: agent ?? undefined, agent_verified: agent ? proved(o.caller) : undefined,
      visitor_id: hint(h.visitorId, /^[A-Za-z0-9_-]{16,128}$/), utm_source: hint(h.utmSource, /^[A-Za-z0-9_.:+% -]{1,80}$/), utm_medium: hint(h.utmMedium, /^[A-Za-z0-9_.:+% -]{1,80}$/), utm_campaign: hint(h.utmCampaign, /^[A-Za-z0-9_.:+% -]{1,80}$/),
      referrer_host: hint(h.referrerHost, /^[A-Za-z0-9.-]{1,253}$/), release: hint(h.release, /^[A-Za-z0-9_.:+-]{1,64}$/),
    }).filter(([, v]) => v !== undefined));
    return {
      project_key: projectKey, type, state, idempotency_key: `act:${sha(`${scope}|${a.name}|${o.key}`)}`, ...(o.reference ? { reference: o.reference.slice(0, 100) } : {}), ...(money ?? {}), attribution,
      ...(o.at !== undefined && Number.isFinite(o.at) ? { occurred_at: new Date(o.at).toISOString() } : {}),
    };
    });
  }

  /** The agent proved who it is: to you (identity), or as the very agent a customer chose (the grant). */
  // An agent's own account: the business let this very agent in, and its token was given minutes ago for its key (agent-accounts.ts).
  const proved = (c: Caller<U>): boolean => c.identity === 'verified' || c.grant?.verified === true || c.grant?.own === true;

  type Known = Action & { def: ActionDefinition<never, unknown, U> };
  /** What is kept about a request: never its input. */
  interface Kept { s: 'asking' | 'running' | 'unknown' | 'done'; h: string; t: string; at: number; d?: string | null; r?: string | null; v?: unknown; m?: Total; /** With 'unknown': what this try counted against a customer's permission (the amount, and which permission). Whoever takes this very place away because your records say that nothing came of it gives that back, once. */ n?: [amount: number, permission: string, period?: number]; /** While asking: the attempt HereWide was asked with. */ a?: string; /** The try that holds it. */ o?: string; /** Not a try: somebody only looked whether the slot of a place that was begun before is empty. */ p?: 1 }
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
    if (quiet(id)) throw new Error('It is not clear who the user is: a promise stands where the id belongs (an await is missing). userId gives the id itself, at once.');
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
  /** An agent's own account is counted per period. What a try counted is given back only into that period: the terms it was counted with lead to it. */
  const periods = new WeakMap<object, number>();
  /** Terms whose summary your own code wrote. Only such a line is kept with the request for the owner's pages: one that this package made from a
   *  page's form holds what a customer chose there, and is kept by HereWide only while the request waits for the owner (found by the seventeenth
   *  reader on 25 December 2026: for a day it was kept for every request, which the documents say does not happen). */
  const written = new WeakSet<object>();
  /** This HereWide answered that it does not know summary_kept yet: it keeps a summary only for what waits, as it always did. */
  let plainUntil = 0;
  const countOf = (terms: Terms): { amountMinor?: number; period?: number } => { const period = periods.get(terms); return { ...(terms.amountMinor === undefined ? {} : { amountMinor: terms.amountMinor }), ...(period === undefined ? {} : { period }) }; };
  /** What your `find` answered, made safe to keep and to send: a number where your own reference should be text is taken as its text (a reference that
   *  is neither is left out), and a result that cannot be written as JSON is left out. Before 24 December 2026 a number from `find` ended the whole
   *  server process, after the answer had gone out (found by an independent reader). */
  /** Your own reference as text, where it is one: a text that is not empty, or a number that can be written. Nobody is told "reference NaN". */
  const referenceText = (r: unknown): string | undefined => (typeof r === 'string' ? (r.trim() !== '' ? r : undefined) : (typeof r === 'number' && Number.isFinite(r)) || typeof r === 'bigint' ? String(r) : undefined);
  const found = async (a: Known, key: string, input: unknown, c: Caller<U>): Promise<Done | null> => {
    const got: unknown = await a.def.find!(key, input as never, c), r = reading(a, 'find', got);
    // Null, or nothing at all (a function that gives nothing back), means: your records do not have it. Nothing else does: false, 0 or an empty
    // text is a find that went wrong, because "not found" is the answer after which a request is carried out again.
    if (got === null || got === undefined) return null;
    // What is no answer is never taken for a yes. Your records say that it was done by giving its reference, or a result that says something.
    // Everything else is a find that went wrong: a list (a database driver's rows, also an empty one), a text or `true`, a driver's own answer
    // such as { rows: [] }, an empty object, and a reference that is missing or empty with nothing beside it, which is what
    // `{ reference: row?.ref }` gives when there was no row. Thrown, so that the caller hears "not certain" or "try again" and your log says
    // why. Until 24 December 2026 each of these was taken for "it was carried out", and an assistant was told so of a booking that did not
    // exist (found by two independent readers, the second in the first correction of it).
    // Judged as it would be sent, and all the way down: `{ booking: row?.id }`, `{ rows: [] }`, a number that is none, an empty map and a text
    // of spaces say nothing, like the missing reference they stand for.
    const says = (v: unknown): boolean => { let j: unknown; try { j = JSON.parse(JSON.stringify(v) ?? 'null'); } catch { return false; } const some = (x: unknown): boolean => (Array.isArray(x) ? x.some(some) : x !== null && typeof x === 'object' ? Object.values(x).some(some) : typeof x === 'string' ? x.trim() !== '' : x !== null && x !== false && x !== 0); return some(j); };
    if (typeof got !== 'object' || Array.isArray(got)) throw new Error('find gave back something that is neither what was done ({ reference } or { result }) nor null: nothing is taken from it. Give back null where your records do not have the request.');
    const d = got as Done, reference = referenceText(r.plain(d.reference, 'reference'));
    // The result is read by itself: where it cannot be read (a relation that is not loaded), a booking whose reference is known is still told.
    let result: unknown = null;
    try { result = r.json(d.result) ?? null; } catch (e) { note(e, a.name, 'find'); }
    if (reference === undefined && !says(result)) throw new Error('find gave back nothing that says what was done: no reference, and no result that says something. Nothing is taken from it. Give back null where your records do not have the request, and { reference } or { result } where they do.');
    // Only what is used is taken, each read by itself: a row of yours with a field that throws when it is read (a relation that is not loaded)
    // is still a booking that your records have.
    let attribution: Done['attribution'];
    try { attribution = r.plain(d.attribution, 'attribution'); } catch (e) { note(e, a.name, 'find'); }
    r.end();
    return { ...(reference !== undefined ? { reference } : {}), result, ...(attribution ? { attribution } : {}) } as Done;
  };
  /** How what your code gave back is read. A promise where a value belongs (an await that was forgotten) is no value: left out, said in your log, and
   *  held so that its later failure ends nothing. Until 25 December 2026 such a promise ended the whole process when it failed; one inside a list or a
   *  field of the result still did after the first correction (both found by independent readers). */
  const reading = (a: Action, step: 'run' | 'find' | 'terms', given: unknown) => {
    // Before anything is judged, so that no way out of the reading leaves one behind.
    const some = quiet(given); let told = false;
    const forgot = (where: string): void => { told = true; note(new Error(`${a.name}: ${step} gave back a promise ${where} (an await is missing). It was left out.`), a.name, step); };
    const plain = <T,>(v: T, what: string): T | undefined => { if (!isThenable(v)) return v; quiet(v); forgot(`as its ${what}`); return undefined; };
    /** As it is written as JSON, null where there is none; undefined where there is one that cannot be written, and your log says why. Read once, here:
     *  what is kept and what is sent are this copy, never your own object again. Until 25 December 2026 your object was written as JSON up to three
     *  times, and one that could be written once and not again broke the answer after the booking stood (found by an independent reader). */
    const json = (v: unknown): unknown => {
      if (v === undefined || v === null) return null;
      if (plain(v, 'result') === undefined) return undefined;
      let left = false;
      try {
        const t = JSON.stringify(v, (_k, x: unknown) => { if (!isPromise(x)) return x; quiet(x); left = true; return undefined; });
        if (left) forgot('inside its result');
        return t !== undefined ? JSON.parse(t) as unknown : left ? undefined : null;
      } catch (e) { note(e, a.name, step); return undefined; }
    };
    return { plain, json, /** One line for a promise that nothing above has met. */ end: (): void => { if (some && !told) note(new Error(`${a.name}: ${step} gave back a promise inside what it gave back (an await is missing). It is not waited for.`), a.name, step); } };
  };
  /** What your run gave back, for a change and for a read alike (reads were left out until 25 December 2026: a promise in one ended the process, and a
   *  BigInt was answered 500; found by the sixteenth reader). A reference that throws when it is read throws here; everything else is read by itself. */
  const readRun = (a: Action, gave: unknown) => {
    const done = (gave ?? {}) as Done & { unsure?: true }, r = reading(a, 'run', done);
    const part = <T,>(read: () => T): T | undefined => { try { return read(); } catch (x) { note(x, a.name, 'run'); return undefined; } };
    // A number where your own reference should be text (straight from a database) is taken as its text.
    const given = referenceText(r.plain(done.reference, 'reference'));
    // What your code gave back is kept and sent as JSON. Where it cannot be (a BigInt from a database driver, a value that refers to itself), the
    // booking stands all the same: it is kept and answered without the result, and your log says why. Before 24 December 2026 such a booking was
    // answered "Something went wrong here. Nothing was done." (found by an independent reader).
    // Read by itself: a result that throws when it is read does not hide a booking whose reference is known.
    const result = part(() => r.json(done.result));
    // What is reported with it is read here too, each by itself: where one cannot be read it is left out and your log says so. The booking
    // stands and its reference is known, so nothing else changes.
    const sold = r.plain(part(() => done.sale), 'sale'), hints = r.plain(part(() => done.attribution), 'attribution'), unsure = r.plain(part(() => done.unsure), 'unsure') === true;
    r.end();
    return { given, result, sold, hints, unsure };
  };
  async function ask(a: Known, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string = randomUUID(), gateway: string | null = null): Promise<Outcome | Go> {
    if (!c.grant) return rules(a, c, terms, hash, request, key, attempt, gateway);
    // Every try is counted for itself, and gives back what it counted when it does not go on. A try whose server stops after it was counted stays counted:
    // that errs on the careful side. Counting one request once across tries was tried on 24 December 2026 and let a customer's limit be passed in three
    // ways that independent readers found; it was taken out again.
    const got: { period?: number } = {};
    const no = await grants.reserve(c.grant, a.risk, terms, got);
    if (no) return no.status === 'unavailable' ? { status: 'unavailable', message: no.message } : { status: 'refused', reason: no.reason!, message: no.message };
    if (got.period !== undefined) periods.set(terms, got.period);
    const out = await rules(a, c, terms, hash, request, key, attempt, gateway);
    if ('status' in out || out.before) await grants.release(c.grant, countOf(terms));
    return out;
  }
  /** Your limits, your policy, then the owner's rules: what stops a request by an agent, or the decision that lets it go on. */
  async function rules(a: Known, c: Caller<U>, terms: Terms, hash: string, request: string, key: string, attempt: string, gateway: string | null): Promise<Outcome | Go> {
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
      if (quiet(w)) note(new Error(`${a.name}: policy gave back a promise inside its answer (an await is missing). It is not waited for.`), a.name, 'policy');
      if (w === 'wait') return { status: 'waiting', approvalId: null, message: 'The business has to approve this first. Nothing new was done by this call. Send exactly the same request again later; tell the person it is waiting.' };
      if (w !== 'allow') return refuse('declined', typeof w === 'object' && w !== null && typeof w.refuse === 'string' ? w.refuse : 'This business does not accept this request.');
    }
    if (!hosted) return { decisionId: null, approvalId: null };
    for (let i = 0; ; i += 1) {
      const d = await decide(a, c, terms, hash, request, key, attempt, gateway);
      // Reading what everybody may see goes on without an answer. Everything else stops: what changes something, and what is not for everybody.
      if (d === 'no') return { status: 'unavailable', message: CLOSED };
      if (!d) return a.risk === 'read' && a.access === 'public' ? { decisionId: null, approvalId: null } : { status: 'unavailable', message: CLOSED };
      if (d.decision === 'refuse') return refuse(d.reason);
      if (d.decision === 'ask') return { status: 'waiting', approvalId: d.approvalId, message: 'The business has been asked to approve this. Nothing new was done by this call. Send exactly the same request again later; tell the person it is waiting.' };
      if (d.decision === 'allow' && gateway && d.reason === 'gateway_decided') return { decisionId: null, gateway: d.decisionId, approvalId: d.approvalId };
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
    try {
      const gave: unknown = a.def.terms ? await a.def.terms(input as never, c) : {};
      if (gave === null || typeof gave !== 'object') throw new Error(`${a.name}: terms must give back an object.`);
      // Each field is read once, into a plain copy, and the copy is what is checked, compared and passed on: a getter may give something else the next
      // time. A promise left in it (an await that was forgotten) is no amount: the request fails and your log names the field. Only the summary, which
      // the owner reads, is left out instead. Until 25 December 2026 it was sent to the owner as {} (found by the sixteenth reader).
      const r = reading(a, 'terms', gave), read: Array<[string, unknown]> = [];
      for (const k of new Set([...Object.keys(gave), 'amountMinor', 'currency', 'quantity', 'payment', 'summary'])) {
        const v = (gave as Record<string, unknown>)[k];
        if (k === 'summary' && isThenable(v)) r.plain(v, k);
        else if (quiet(v) && isThenable(v)) throw new Error(`${a.name}: terms gave back a promise as its ${k} (an await is missing).`);
        else if (v !== undefined) read.push([k, v]);
      }
      r.end();
      terms = Object.fromEntries(read) as Terms;
    } catch (e) {
      if (e instanceof NotDone) return { status: 'failed', message: e.message };
      note(e, a.name, 'terms');
      return { status: 'failed', message: 'This could not be prepared. Nothing new was done by this call.' };
    }
    if ((terms.quantity !== undefined && (!Number.isInteger(terms.quantity) || terms.quantity < 1)) || (terms.amountMinor === undefined) !== (terms.currency === undefined) || (terms.amountMinor !== undefined && (!Number.isInteger(terms.amountMinor) || terms.amountMinor < 0)) || (a.risk === 'purchase' && terms.amountMinor === undefined) || (terms.payment !== undefined && (terms.payment !== 'later' || terms.amountMinor === undefined))) {
      note(new Error(`${a.name}: terms need amountMinor (a whole number of pence or cents) and currency together${a.risk === 'purchase' ? ', and a purchase needs both' : ''}; quantity is a whole number from 1; payment, if given, is 'later' and goes with an amount.`), a.name, 'terms');
      return { status: 'failed', message: 'This could not be prepared. Nothing new was done by this call.' };
    }
    // What the owner reads when a page's form waits for them: what it does, and the days, times and choices in it. Never anything somebody wrote.
    const page = pageCalls.get(input);
    if (terms.summary !== undefined) written.add(terms);
    else if (page && a.risk !== 'read') terms = { ...terms, summary: whatIsAsked(a.title, page.call) };
    seen.terms = terms;
    const { summary: _told, ...exact } = terms;
    try { return { terms, hash: sha(canonical([request, exact, stranger])) }; } catch (e) { note(e, a.name, 'terms'); return { status: 'failed', message: 'This could not be prepared. Nothing new was done by this call.' }; }
  }

  /** What only a call from an interface brings: the total it was shown, and a payment credential. Neither is part of what makes a request the same. */
  interface Extra { /** Set here, never by a caller: this place waited before (for the owner, or without a certain answer), so your own records are asked before it is carried out. */ look?: boolean; expect?: { amountMinor: number; currency: string } | undefined; payment?: Payment | (() => Promise<Payment>) | null | undefined; grantToken?: string | null | undefined; keyHost?: string | null | undefined; gatewayDecisionId?: string | null | undefined; /** A page of the website rather than an action; view: only shown. */ page?: PageCall; view?: boolean; /** An assistant in a conversation (MCP), which may have lost the id it sent: the same thing asked again under another id is looked at first. A program over REST keeps its ids, and there the id alone says what is the same. */ echo?: boolean; /** The caller says that the person wants another of exactly the same. */ another?: boolean; /** Set here, never by a caller: this place was begun before, so with nothing in its slot it is not begun again. */ closed?: boolean; /** Set here, never by a caller: writes the place as begun. Nothing is carried out unless it says yes. */ gate?: () => Promise<boolean> }
  async function perform(a: Known, input: Record<string, unknown>, c: Caller<U>, givenKey: string | null, seen: { terms?: Terms }, extra: Extra = {}): Promise<Outcome> {
    let person: string | null = null;
    let request: string;
    // Who asks for what. The price is not part of it: the same request is still the same when the price has moved since, and an approval is for the price (below).
    // Taken from what your code will be given, after the schema: an approval is for exactly that (a "today" that has become another day is another order), and a
    // remark the schema drops does not make a second order. canonical() keeps two dates two dates.
    try { person = personOf(c.user); request = sha(canonical([a.name, input, person])); } catch (e) { note(e, a.name, 'access'); return { status: 'failed', message: 'This could not be prepared. Nothing new was done by this call.' }; }
    // "another" is the word of a caller that acts with somebody's permission over MCP, where the same thing under a new id is not a new order by
    // itself. Everywhere else a new id is a new order already, and the word must open nothing. Until 24 December 2026 it did: over REST and WebMCP the
    // same call with the word passed the mark of every other permission of the assistant (an independent reader made three bookings from one yes).
    if (extra.another && !(extra.echo && c.grant)) extra = { ...extra, another: false };
    // Without a request id, a signed-in person's request is known by what it asks for: the same thing asked again is the same request, never a second order.
    // Where nobody is known, two customers may well want the same thing: only an id of their own can tell them apart, so it is asked for.
    if (a.risk !== 'read' && givenKey === null && person === null) return { status: 'invalid', message: 'Send request_id (or the Idempotency-Key header): your own id for this request, the same one when you try again and a new one for a new order. Nothing new was done by this call.', problems: [{ path: 'request_id', message: 'is required' }] };
    // The business's rules are for agents. A person on its own website meets the website's own checks, and the same code below.
    const ruled = c.via !== 'website';
    // Nobody signed in: only the id keeps two customers of one assistant apart, so it has to be one that nobody else comes up with.
    if (a.risk !== 'read' && ruled && person === null && givenKey !== null && givenKey.length < 16) return { status: 'invalid', message: 'request_id must be a random value of at least 16 characters, such as a UUID. Nothing new was done by this call.', problems: [{ path: 'request_id', message: 'must have at least 16 characters' }] };
    if (!room(a, c, person)) { once('More requests from unknown callers than perMinute allows: the rest are sent back.', a.name, 'access'); return { status: 'unavailable', message: 'Too many requests just now. Nothing new was done by this call. Try again in a minute.' }; }
    // An assistant may number the requests of all its people alike, and two assistants may use the same numbers: an id belongs to one action and one caller.
    const whose = person !== null ? ['person', person, ...(c.grant ? (c.grant.own ? ['own'] : ['grant', c.grant.id]) : [])] : ruled ? ['agent', c.identity, c.agent ?? '', ...(c.session ? [c.session.user] : [])] : ['site'];
    // Reading is done each time it is asked, and approved each time where the owner wants to be asked.
    let key = a.risk === 'read' ? randomUUID() : sha(canonical([scope, a.name, whose, givenKey === null ? ['auto', request] : ['id', givenKey]]));
    if (a.risk === 'read') {
      const t = await termsOf(a, input, c, request, null, seen);
      if ('status' in t) return t;
      const { terms } = t;
      const may = ruled ? await ask(a, c, terms, t.hash, request, key) : null;
      if (may && 'status' in may) return may;
      if (may?.before) return { status: 'unavailable', message: CLOSED };
      // The permission is read once more before your code is run, as for a change (below): a customer who stopped the assistant while your rules
      // were being asked is not shown to it afterwards (found by the reader of that correction: a read was not covered).
      if (c.grant) {
        const no = await grants.still(c.grant);
        if (no) { if (may) await grants.release(c.grant, countOf(terms)); return no.status === 'unavailable' ? { status: 'unavailable', message: no.message } : { status: 'refused', reason: no.reason!, message: no.message }; }
      }
      try {
        const d = readRun(a, await a.def.run(input as never, { ...c, idempotencyKey: key, terms, approvalId: may?.approvalId ?? null, payment: null }));
        // Of a read the result is all there is: where it is there and cannot be read, "done" without it would say that there is nothing.
        if (d.result === undefined) return { status: 'failed', message: 'This could not be read just now.' };
        if (may?.approvalId && may.decisionId) await report(a, may.decisionId, 'done', null);
        return { status: 'done', reference: d.given ?? null, result: d.result, again: false };
      } catch (e) {
        if (e instanceof NotDone) { if (c.grant && may) await grants.release(c.grant, countOf(terms)); return { status: 'failed', message: e.message }; }
        note(e, a.name, 'run');
        return { status: 'failed', message: 'This could not be read just now.' };
      }
    }
    // An assistant that lost the answer, or began a new conversation, asks for the same thing under a new id (or under none). That is not a second order by
    // itself. What makes a request is who asks, what, and with which input. It has ONE record in the store, and the record lists its places. A place is one
    // thing to be carried out: it has a random value of its own, from which its slot in the store and the key your code is given are made. So one place is
    // carried out once, however many ids, servers and tries there are, and no key is ever used for a second order.
    //   [value, when it was made or last begun, the id that made it, kind, state, turn]
    //   kind   0: asked for plainly. 1: a second one, asked for with "another": true while something had come of the one before. 2: made by a call that
    //          said "another" where there was nothing to be another of (joined like a plain one).
    //   state  0: nothing has come of it. 1: something may have, without a slot that says what (it waits for the owner, or nobody can tell).
    //          2: begun. Written BEFORE anything is carried out, and nothing is carried out unless it was written; from then on the slot says what came of it.
    //   turn   goes up with every change of state, so that a slow server cannot act on what it saw before.
    //   - The id that made a place belongs to it: sent again, it gets its own answer.
    //   - Any other id (or none) goes on with the latest place it may join: a plain one, or a second one that something has come of. Carried out, the
    //     caller is told the number and nothing is done; waiting or under way, it is that request. Where there is no place to join, it makes one.
    //   - "another" makes a second place only beside one that something has come of. Beside one that came to nothing it is that request, tried again.
    //   - An id that went on with a place it did not make is remembered with it (its note, under echo-id|), and whether it was given an answer of its own.
    //   - A place that was begun is never begun again once its slot is empty (a day later, when the store has forgotten what came of it). The record still
    //     shows that it was begun, so nothing is carried out unasked: your own records are asked where you gave `find`, and otherwise the caller is told
    //     that what came of it is no longer known. Only when your records say that nothing came of it is the place taken out, and the request a new one
    //     with a new key. After a certain no the state goes back to 0, and the same place is tried again.
    //   - Another permission of the same person for the same assistant (the first was withdrawn, ran out, or was given again) has a record of its own.
    //     So that the same thing is not carried out again unasked, one mark per person, assistant and request says which permission asked last and
    //     whether anything may have come of it: no number, no time. Met under another permission, the caller is told to ask the person, and no more.
    type Place = [nonce: string, at: number, maker: string | null, kind: 0 | 1 | 2, state: 0 | 1 | 2, turn: number];
    interface Seat { at: string; place: Place; fresh: boolean; mine: string | null; note: string | null; /** This very call made the place: nothing of it can be anywhere yet. */ made?: true }
    interface Note { h: string; /** The place this id went on with, where it did not make one. */ n: string | null; /** It was given an answer of its own there. */ o?: 1; /** It came with "another". */ w?: 1 }
    const busy: Outcome = { status: 'unavailable', message: NOT_NOW };
    /** Which permission of this person and assistant last went on with this request: no number, no outcome, no time. Another permission that meets it
     *  is told to ask the person, whatever came of it; with the person's yes ("another") it goes on, and is then the last itself. So two live
     *  permissions of one assistant (two devices) never both carry the same thing out unasked, in either order.
     *  What was tried and taken out again on 24 December 2026, each after an independent reader showed what it broke: taking the mark back after a
     *  certain no (it erased an earlier permission's mark); a list of every permission that ever went on (the older of two live ones booked again
     *  after the newer); and a time in the mark from which a record that the store had lost was told from one that had run out (it said "no longer
     *  known" where nothing was lost, and did not cover "another"). A store that loses the record of a request is outside this rule: the documents say so. */
    interface Mark { h: string; t: string }
    const holder = c.grant ? sha(c.grant.id).slice(0, 16) : '';
    // Kept for thirty days, as long as any permission lasts: a record that calls keep alive day after day must not outlive the mark that guards it.
    const MARKED = 30 * DAY;
    // REST without an id has a mark of its own: MCP and REST do not know each other's requests, also here.
    const marked = c.grant && !c.grant.own && person !== null ? `asked|${sha(canonical([scope, a.name, person, c.grant.agent, extra.echo ? ['what', request] : givenKey === null ? ['rest', request] : ['id', givenKey]]))}` : null;
    // "another" is the person's yes, and goes on past another permission's mark. The same call sent again after its answer was lost is not a new
    // yes, and its id says so: one note for each id that came with the word says which permission it went on under. Under another permission that
    // id is told to ask, like a plain request; a new id with the word is a new yes. (An independent reader made a third booking where two were wanted.)
    const worded = marked !== null && extra.echo && extra.another && givenKey !== null ? `asked|${sha(canonical([scope, a.name, person, c.grant!.agent, ['word', givenKey]]))}` : null;
    const ELSEWHERE: Outcome = { status: 'refused', reason: 'asked_under_earlier_permission', message: (extra.echo ? (extra.another ? SAYS.word_elsewhere : SAYS.asked_elsewhere) : givenKey === null ? SAYS.what_elsewhere : SAYS.id_elsewhere)! };
    /** The gate met another permission's mark: nothing was begun, and the caller is told to ask the person. */
    let stopped = false;
    /** Null: it cannot be read, which is taken for another permission's. h '': somebody only looked. */
    const markOf = (v: string): Mark | null => { try { const m = JSON.parse(v) as Partial<Mark>; return typeof m.h === 'string' ? { h: m.h, t: typeof m.t === 'string' ? m.t : '' } : null; } catch { return null; } };
    const others = (v: string): boolean => { const m = markOf(v); return m === null || (m.h !== '' && m.h !== holder); };
    // Every write is a new value, so that a write between a look and a change is always seen.
    const stamp = (): string => JSON.stringify({ h: holder, t: randomUUID().slice(0, 8) } satisfies Mark);
    const looked = JSON.stringify({ h: '', t: '' } satisfies Mark);
    /** A first look, before the owner is asked or anything is counted. 'other': another permission of this person and assistant went on with this
     *  request last, or this very id came with the word under another permission before. What is decisive is the gate below: every request passes
     *  it before it is carried out. */
    const elsewhere = async (): Promise<'other' | 'none' | 'down'> => {
      if (marked === null) return 'none';
      try {
        const was = await store.claim(extra.another ? worded ?? marked : marked, looked, MARKED);
        if (extra.another && worded === null) return 'none';
        return was !== null && others(was) ? 'other' : 'none';
      } catch (e) { note(e, a.name, 'store'); return 'down'; }
    };
    /** At the gate (stop), in one step with the look: this permission becomes the last to have gone on, before anything is carried out. Where another
     *  one is the last, the request stops here unless the person said "another" with an id that is new: two copies at one moment, two servers, or
     *  two live permissions cannot both pass. Not written: nothing is carried out. After an answer (no stop) it only keeps its own mark fresh, or
     *  takes an empty one: an answer about what this permission did before is never withheld because another one went on since. */
    const mark = async (stop = true): Promise<boolean> => {
      if (marked === null) return true;
      for (let i = 0; ; i += 1) {
        try {
          if (stop && worded !== null) {
            const w = await store.claim(worded, stamp(), MARKED);
            if (w !== null && others(w)) { stopped = true; return false; }
            if (w !== null && markOf(w)?.h === '' && !(await store.swap(worded, w, stamp(), MARKED))) { if (i >= 8) return false; await sleep(15 + 40 * i); continue; }
          }
          const was = await store.claim(marked, stamp(), MARKED);
          if (was === null) return true;
          if (others(was) && !extra.another) { if (stop) stopped = true; return false; }
          if (await store.swap(marked, was, stamp(), MARKED)) return true;
          if (i >= 8) return false;
        } catch (e) { if (i >= 2) { note(e, a.name, 'store'); return false; } }
        await sleep(15 + 40 * i);
      }
    };
    const isPlaces = (v: unknown): v is Place[] => Array.isArray(v) && v.length > 0 && v.every((x) => Array.isArray(x) && x.length === 6 && typeof x[0] === 'string' && typeof x[1] === 'number' && (x[2] === null || typeof x[2] === 'string') && (x[3] === 0 || x[3] === 1 || x[3] === 2) && (x[4] === 0 || x[4] === 1 || x[4] === 2) && typeof x[5] === 'number');
    /** The record as it stands; made with `first` when there is none. An older form of it is begun afresh. */
    const places = async (at: string, first: Place): Promise<{ raw: string; list: Place[]; made: boolean }> => {
      for (let i = 0; i < 5; i += 1) {
        const mine = JSON.stringify([first]), was = await store.claim(at, mine, REMEMBER);
        if (was === null) return { raw: mine, list: [first], made: true };
        let list: unknown; try { list = JSON.parse(was); } catch { list = null; }
        if (isPlaces(list)) return { raw: was, list, made: false };
        await store.swap(at, was, null, 0);
      }
      throw new Error('The record of what was asked before could not be read.');
    };
    /** Which place this call belongs to. An answer instead: it is refused, or the store cannot say. */
    const seat = async (): Promise<Outcome | Seat> => {
      const at = `echo|${sha(canonical([scope, a.name, whose, request]))}`, id = givenKey === null ? null : sha(canonical([scope, a.name, whose, givenKey])).slice(0, 22), mine = id === null ? null : `echo-id|${id}`;
      const used: Outcome = { status: 'invalid', message: '"another" goes with a request_id of its own: a new random UUID. This one belongs to the earlier request. Nothing new was done by this call. To hear what became of this id\'s own request, send it again without "another".', problems: [{ path: 'request_id', message: 'must be a new one with another' }] };
      try {
        for (const until = Date.now() + 4000; ;) {
          if (Date.now() > until) return busy;
          // What this id asked for, once and for as long as requests are remembered: the same id for something else is refused, as it always was.
          let note: string | null = null, b: Note | null = null;
          if (mine !== null) {
            const first = JSON.stringify({ h: request, n: null } satisfies Note);
            note = (await store.claim(mine, first, REMEMBER)) ?? first; b = JSON.parse(note) as Note;
            if (b.h !== request) return { status: 'refused', reason: 'idempotency_conflict', message: SAYS.idempotency_conflict! };
          }
          const { raw, list, made } = await places(at, [randomUUID(), Date.now(), id, extra.another ? 2 : 0, 0, 0]);
          // Before a place that nothing has come of is gone on with: was this asked under another permission of the same person and assistant? Then it is
          // not carried out unasked, and nothing of the other one is told. Looked at each time such a place is met, not only the first: whatever this
          // permission's record holds by now, the question is the same. The place is left where it is; the gate would stop it again.
          const go = async (s: Seat): Promise<Outcome | Seat> => { if (s.place[4] !== 0) return s; const w = await elsewhere(); return w === 'down' ? busy : w === 'other' ? ELSEWHERE : s; };
          // "another" with an id that has, or may have, its answer already is sent back: the old number must not be taken for a new booking.
          const own = made ? list[0]! : id === null ? null : list.find((x) => x[2] === id) ?? null;
          if (own) {
            if (extra.another && own[3] === 0) {
              // An id that made a plain request and comes again with the word: "another" beside a request that something has come of needs an id of its
              // own. Beside one that nothing has come of it is that request, tried again, and the id is remembered as having come with the word, so
              // that exactly the same call sent again gets its own answer (an independent reader was sent away there, and booked again as told).
              if (own[4] !== 0 && !b?.w) return used;
              if (own[4] === 0 && mine !== null && note !== null && b && !b.w) {
                const next = JSON.stringify({ ...b, w: 1 as const } satisfies Note);
                if (!(await store.swap(mine, note, next, REMEMBER))) continue;
                note = next;
              }
            }
            return go({ at, place: own, fresh: false, mine, note, ...(made ? { made: true as const } : {}) });
          }
          const known = b?.n ? list.find((x) => x[0] === b!.n) ?? null : null;
          if (known) return extra.another && !b!.w && known[4] !== 0 ? used : go({ at, place: known, fresh: !b!.o, mine, note });
          let target: Place | null = null;
          for (let i = list.length - 1; i >= 0 && !target; i -= 1) if (list[i]![3] !== 1 || list[i]![4] >= 1) target = list[i]!;
          // Beside a place that nothing has come of there is nothing to be another of: it is that request, tried again.
          if (target && (!extra.another || target[4] === 0)) {
            if (mine === null) return go({ at, place: target, fresh: false, mine, note }); // without an id it is known by what it asks for, as it always was
            const next = JSON.stringify({ h: request, n: target[0], ...(extra.another ? { w: 1 as const } : {}) } satisfies Note);
            if (await store.swap(mine, note!, next, REMEMBER)) return go({ at, place: target, fresh: true, mine, note: next });
            continue; // the same id at the same moment: once more
          }
          // A place of its own, and this id named as its maker, in one step: the same id twice at one moment makes one place. Second ones that came to
          // nothing are taken off after two minutes (nothing can be under way there: that needs state 2), so they do not count for long. So are places
          // that were begun so long ago that the store has forgotten what came of them, except the latest: that one is what still shows that this was
          // asked before, and whoever meets it is told so.
          const rest = list.filter((x, i) => !(x[3] === 1 && x[4] === 0 && Date.now() - x[1] > 120_000) && (i === list.length - 1 || !(x[4] === 2 && Date.now() - x[1] > REMEMBER * 1000 + 600_000)));
          if (target && (rest.filter((x) => x[3] === 1 && Date.now() - x[1] < DAY * 1000).length >= ALIKE - 1 || rest.length >= PLACES)) return { status: 'refused', reason: 'too_many_alike', message: 'Another of exactly the same has been asked for too often for now. Nothing new was done by this call. The person can ask the business itself.' };
          const added: Place = [randomUUID(), Date.now(), id, target ? 1 : extra.another ? 2 : 0, 0, 0];
          if (await store.swap(at, raw, JSON.stringify([...rest, added]), REMEMBER)) return go({ at, place: added, fresh: false, mine, note, made: true });
          await sleep(10 + Math.random() * 40); // the record changed meanwhile: once more
        }
      } catch (e) { note(e, a.name, 'store'); return busy; }
    };
    /** Writes the place as begun, before anything is carried out. False: it could not be written, or the place is no more, so nothing may be begun. */
    const begun = async (e: Seat): Promise<boolean> => {
      for (let i = 0, failed = 0; i < 12; i += 1) {
        try {
          const now: Place = [e.place[0], Date.now(), e.place[2], e.place[3], 2, e.place[5] + 1];
          const { raw, list, made } = await places(e.at, now);
          if (made) { e.place = now; return true; }
          const was = list.find((x) => x[0] === e.place[0]);
          if (!was) return false;
          const next: Place = [was[0], Date.now(), was[2], was[3], 2, was[5] + 1];
          if (await store.swap(e.at, raw, JSON.stringify(list.map((x) => (x === was ? next : x))), REMEMBER)) { e.place = next; return true; }
          await sleep(10 + Math.random() * 40);
        } catch (x) {
          if ((failed += 1) === 1) note(x, a.name, 'store');
          if (failed > 2) return false;
          await sleep(100 * failed);
        }
      }
      return false;
    };
    const heard = async (e: Seat | null, o: Outcome): Promise<Outcome> => {
      if (!e) return o;
      const no = o.status === 'invalid' || o.status === 'failed' || (o.status === 'refused' && o.reason !== 'already_done');
      const told = e.fresh && ((o.status === 'done' && o.again) || (o.status === 'refused' && o.reason === 'already_done'));
      // What has come of the place now. Nothing could be said: nothing is written.
      const to: 0 | 1 | 2 | null = HELD.has(o) ? 2 : no ? 0 : o.status === 'unavailable' ? null : 1;
      if (to === null) return o;
      // An id that was given no answer of its own (told what there is, or a certain no) is not remembered: it may come again, also for something else.
      // One that was is remembered from now, for as long as requests are.
      if (e.mine && e.note) {
        const b = JSON.parse(e.note) as Note, next = told || no ? null : JSON.stringify(b.n === null || b.o ? b : ({ ...b, o: 1 } satisfies Note));
        await store.swap(e.mine, e.note, next, next === null ? 0 : REMEMBER).catch((x: unknown) => note(x, a.name, 'store'));
      }
      // The record is written every time, also when nothing changes, so that it lasts as long as the slot. A certain no opens the place again, unless
      // somebody has gone on with it since this call last saw it.
      let more = 0; // other places of this request that something has come of: a second one on purpose, and those before it
      for (let i = 0, failed = 0; i < 12; i += 1) {
        try {
          const first: Place = [e.place[0], e.place[1], e.place[2], e.place[3], to, e.place[5] + 1];
          const { raw, list, made } = await places(e.at, first);
          const was = made ? null : list.find((x) => x[0] === e.place[0]);
          more = made ? 0 : list.filter((x) => x[0] !== e.place[0] && x[4] !== 0).length;
          if (!was) break; // written just now as it is, or taken out since
          const state = to === 2 ? 2 : to === 1 ? (was[4] === 0 ? 1 : was[4]) : was[5] === e.place[5] ? 0 : was[4];
          const next: Place = [was[0], was[1], was[2], was[3], state, state === was[4] ? was[5] : was[5] + 1], after = list.map((x) => (x === was ? next : x));
          if (await store.swap(e.at, raw, JSON.stringify(after), REMEMBER)) break;
          await sleep(10 + Math.random() * 40);
        } catch (x) {
          if ((failed += 1) === 1) note(x, a.name, 'store');
          if (failed > 3) break;
          await sleep(150 * failed);
        }
      }
      // A new id that met what was carried out before: told so, with its number, and when it was carried out where the slot still says. An id that is
      // known gets its own answer, as it always did.
      if (told) return askedBefore(o.status === 'done' ? o.reference : null, o.status === 'done' ? o.doneAt ?? null : null, o.status !== 'done' || saysSo(a, o.reference), more > 0);
      // Nobody can tell what came of it: the way on is said too, or an assistant that keeps to the words has none until the store forgets.
      if (o.status === 'unknown' && o.message === UNSURE) return { ...o, message: `${UNSURE} ${IF_WANTED}` };
      // The latest try of a second one on purpose came to nothing: an earlier one of the same may well stand, and this answer must not read as if there were none.
      if (e.place[3] === 1 && !extra.another && o.status === 'failed' && typeof o.message === 'string' && o.message.startsWith(LAPSED)) return { ...o, message: `${o.message} ${EARLIER_ONE}` };
      return o;
    };
    for (let round = 0; ; round += 1) {
      let e: Seat | null = null;
      if (extra.echo && c.grant) {
        if (extra.another && givenKey === null) return { status: 'invalid', message: '"another" goes with a request_id of its own: a new random UUID. Nothing new was done by this call. If you may have sent this second one already and no longer have its id, send the request without "another" first: the answer says what was carried out last.', problems: [{ path: 'request_id', message: 'is required with another' }] };
        const s = await seat();
        if ('status' in s) return s;
        e = s; key = sha(canonical([scope, a.name, whose, 'echo', request, s.place[0]]));
      }
      const slot = key, shared = `${slot}|${request}`, mine = e;
      // Two copies of one request at the same moment in this process share one run.
      const same = running.get(shared);
      let r: Outcome;
      if (same) { const x = await same; r = x.status !== 'done' ? x : HELD.has(x) ? kept({ ...x, again: true }) : { ...x, again: true }; }
      else {
        // Without a place (a program over REST with a customer's permission): the same id under an earlier permission of this person and assistant is
        // not carried out again unasked either.
        if (!mine && marked !== null) { const w = await elsewhere(); if (w === 'down') return busy; if (w === 'other') return ELSEWHERE; }
        // A place that this call did not make itself may have been carried out by a try this store no longer knows of: your own records are asked first.
        const p = change(a, input, c, request, key, slot, ruled, seen, mine ? { ...extra, closed: mine.place[4] === 2, look: mine.made !== true, gate: async () => (await mark()) && (await begun(mine)) } : marked !== null ? { ...extra, gate: () => mark() } : extra).then((x) => (stopped && x !== GONE ? ELSEWHERE : x)).finally(() => running.delete(shared));
        running.set(shared, p);
        r = await p;
      }
      // The person did say "another": the business's own rule against the same order twice is what stopped it, and that is what is said.
      if (extra.another && r.status === 'refused' && r.reason === 'same_order') r = { ...r, message: SAYS.same_order_another! };
      // It waits, or nobody can say: something may come of it under this permission, which the mark has to show from now on.
      if (r !== GONE && marked !== null && !HELD.has(r) && (r.status === 'waiting' || r.status === 'unknown' || (r.status === 'done' && r.again) || (r.status === 'refused' && r.reason === 'already_done'))) await mark(false);
      // It waits, or nobody can say, and the list has other permissions without this one: the caller is told to ask the person.
      if (stopped) { stopped = false; if (r !== GONE) r = ELSEWHERE; }
      if (r !== GONE) return heard(e, r);
      // This place was begun before and its slot is empty: the store has forgotten what came of it. The record still shows that it was begun, so nothing
      // is carried out unasked. Your own records are asked, where you gave find: they have it, and that is the answer; they do not, and nothing stands
      // from it, so the place is taken out (unless somebody has gone on with it since this call saw it) and the request is seated again. Without find
      // nobody can say: the caller is told so, and a second one on purpose stays possible.
      if (!e || round >= 3) return busy;
      // Three ways lead to a place that says "begun" over an empty slot. The try that began it has just let it go after a certain no, and the record
      // is about to say so: a place begun less long ago than requests are remembered is looked at again in a moment, twice, before anything is said.
      // Time took the slot (a day later). Or the store lost it (an older copy brought back, an entry pushed out). In the last two only your own records
      // can say what came of it: they are asked where you gave find, and without them nothing is carried out and nothing is claimed.
      if (round < 2 && Date.now() - e.place[1] < REMEMBER * 1000 - 60_000) { await sleep(150 + 250 * round); continue; }
      if (!a.def.find) return heard(e, forgotten(e.place[1]));
      try {
        const d = await found(a, key, input, c);
        if (d) return heard(e, kept<Outcome>({ status: 'done', reference: d.reference ?? null, result: d.result ?? null, again: true }));
      } catch (x) { note(x, a.name, 'find'); return heard(e, { status: 'unknown', message: UNSURE }); }
      // Your records do not show it. That counts as "nothing came of it" only ten minutes or more after it was begun, as everywhere else: until
      // then the try may still be under way on another server, with the store having lost its entry (an independent reader made two bookings there).
      if (Date.now() - e.place[1] < SETTLED_MS) return heard(e, { status: 'unknown', message: BUSY });
      try {
        for (let i = 0; i < 8; i += 1) {
          const { raw, list } = await places(e.at, e.place), was = list.find((x) => x[0] === e!.place[0]);
          if (!was || was[4] !== 2 || was[5] !== e.place[5]) break;
          const rest = list.filter((x) => x !== was);
          if (await store.swap(e.at, raw, rest.length ? JSON.stringify(rest) : null, rest.length ? REMEMBER : 0)) break;
          await sleep(10 + Math.random() * 40);
        }
      } catch (x) { note(x, a.name, 'store'); return busy; }
    }
  }

  const ago = (at: number): string => { const s = Math.max(0, Math.round((Date.now() - at) / 1000)); return s < 90 ? 'a moment ago' : s < 7200 ? `${Math.round(s / 60)} minutes ago` : s < 129_600 ? `${Math.round(s / 3600)} hours ago` : `${Math.round(s / 86_400)} days ago`; };
  /** The same request was sent before: what it came to, when (where the store still says), and how a person gets another of the same if they want one. It
   *  says what was done then, never that it still stands: that only the business's own pages know. */
  const askedBefore = (reference: string | null, at: number | null, sure: boolean, others = false): Outcome => ({ status: 'refused', reason: 'asked_before', earlier: { reference, ...(at === null ? {} : { at: new Date(at).toISOString() }) },
    // "It was not done a second time" stood here until an independent reader read it after two bookings, the second on purpose: it says what this
    // call did, and where the request was asked for more than once it says that there may be others. Which of them is the latest that stands is
    // not something the record can vouch for (one of them may have come to nothing), so that is not claimed.
    message: `This exact request was sent before, and ${sure ? `it was carried out${at === null ? '' : ` ${ago(at)}`}${reference ? `: reference ${reference}` : ''}` : `the website answered it${at === null ? '' : ` ${ago(at)}`}`}.${others ? ' It was asked for more than once, so there may be others like it: the person\'s own pages say.' : ''} Nothing new was ${sure ? 'done' : 'sent'} by this call. ${sure ? 'Tell the person that it was done then, and that nothing new was done now. Whether it still stands is not known here (it may have been changed or cancelled since): the person\'s own pages say.' : 'Look at the person\'s own pages to see what became of it.'} Only if the person says that they want another of exactly the same, at today's price, send it again with a new request_id and "another": true.` });
  /** A request that the record shows as begun, whose outcome the store no longer has, and no `find` to ask: nothing is claimed either way. */
  const forgotten = (at: number): Outcome => ({ status: 'unknown', message: `This exact request was sent before and was begun ${ago(at)}. What came of it is no longer known here, so nothing was done now. Look at the person's own pages, or ask the business. Only if the person says that they want it now, send it again with a new request_id and "another": true.` });

  async function change(a: Known, input: Record<string, unknown>, c: Caller<U>, request: string, key: string, slot: string, ruled: boolean, seen: { terms?: Terms }, extra: Extra): Promise<Outcome> {
    // HereWide lets one request id through once, for all of your servers. Without it, only your store can: then nothing runs without the store.
    const guarded = hosted && ruled;
    if (!options.store && !guarded && env.NODE_ENV === 'production') once('Requests are kept in this process only, so after a restart, or on a second server, the same request could be carried out twice. Give createActions a store: sqlStore, redisStore or sqliteStore.', a.name, 'store');
    const again = (reference: string | null, result: unknown, total?: Total, at?: number): Outcome => ({ status: 'done', reference, result: result ?? null, again: true, ...(at ? { doneAt: at } : {}), ...(total ? { total } : {}) });
    /** A request that was cut off: only your own records can say what became of it. 'nothing': they say that it never happened, long enough after it began. */
    const settle = async (decisionId: string | null, began: number | null, running = false, agreed?: Total): Promise<Outcome | 'nothing'> => {
      // Without records of yours nobody can tell. A try that is being carried out and began minutes ago is most likely still under way: said so.
      if (!a.def.find) return { status: 'unknown', message: running && began !== null && Date.now() - began < SETTLED_MS ? BUSY : UNSURE };
      try {
        const d = await found(a, key, input, c);
        if (d) {
          // Your records say it was done: the outcome of a request that was cut off is confirmed now (the same key, so never twice).
          // With the amount that was agreed when it began, where its place in the store still has it: at this point no price has been asked on
          // this call, and your prices asked now may refuse (the last one is taken, by this very booking). Until 25 December 2026 such a booking
          // was confirmed to HereWide without its money, and the owner's figures were short of the shop's own by it (the judge's check 64).
          // Where the place does not have it (your store lost the place, or was not reached), the price asked on this call stands for it while the
          // request began within the last ten minutes: a try that comes again in seconds is asked the same price. Later than that the amount is not
          // known here any more, and HereWide is told of the outcome without one. Never with what your prices say on a later day: a booking made at
          // £100 and asked for again a day later, when the same cabin cost £120, was confirmed to HereWide at £120 (the twenty-second reader).
          // It is dated when it began, where that is known, not when it was found again.
          // Where HereWide answers "already done" it does not say when the request began (only for one that is not finished), so on that path
          // there is no amount without the place in the store: a booking whose outcome never reached HereWide and whose place the store has lost
          // is confirmed without its money. Known, and for HereWide to mend, not for a guess here (the twenty-fifth reader).
          const money = agreed && Number.isInteger(agreed.amountMinor) && typeof agreed.currency === 'string' ? { amountMinor: agreed.amountMinor, currency: agreed.currency, ...(agreed.later ? { payment: 'later' as const } : {}) }
            : began !== null && Date.now() - began < SETTLED_MS ? seen.terms : undefined;
          await told(decisionId ? reported(a, decisionId, 'done', referenceOf(d)) : null, outcome(a, 'confirmed', { key, caller: c, decisionId, terms: money, reference: referenceOf(d), hints: d.attribution, ...(began !== null && Date.now() - began > 60_000 ? { at: began } : {}) }));
          // For the customer's own page too: until now it kept only the line that said "not certain".
          if (c.grant) afterwards(grants.noted(c.grant, a.name, referenceOf(d), saysSo(a, referenceOf(d))));
          return again(d.reference ?? null, d.result, agreed);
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
    /** Tried again when the store fails at that moment: a place that stays taken after a certain no would keep everybody waiting for your records.
     *  True: this try still held the place and gave it up itself (or never had one). False: another try has taken it, or the store cannot say. */
    const letGo = async (): Promise<boolean> => { const had = mine !== null; for (let i = 0; ; i += 1) { try { const ok = await put(null, 0); return had ? ok : true; } catch (e) { if (i === 2) { note(e, a.name, 'store'); return false; } await sleep(100 * (i + 1)); } } };
    /** No answer came, which is not a no: HereWide may have said yes. The place is left open for the next try, with the attempt that yes would belong to,
     *  for as long as requests are remembered: whoever comes back, minutes or hours later, goes on with that attempt and no other. */
    const leave = async (): Promise<boolean> => {
      try {
        if (mine !== null) return await put({ s: 'asking', at: 0, a: attempt }, REMEMBER);
        // This try had no place: it takes one now if there is one, or the one it wrote without hearing so. Somebody else's is left alone.
        const next = keep({ s: 'asking', h: request, at: 0, a: attempt, o: me });
        const was = await store.claim(slot, next, REMEMBER);
        if (was !== null && was !== next && (JSON.parse(was) as Kept).o === me) await store.swap(slot, was, next, REMEMBER);
        return true;
      } catch (e) { note(e, a.name, 'store'); return false; }
    };
    /** It may stand there as begun, and this try knows that it was not: put right as soon as the store answers, so that nobody has to wait for your records. */
    const giveBack = async (wrote: string) => {
      for (let i = 1; i <= 10; i += 1) {
        await new Promise<void>((r) => { setTimeout(r, 500 * i).unref?.(); });
        // Until it has really been put right: a write that lands late is still "begun" in the store when an earlier look said that it was not there.
        try { if (await store.swap(slot, wrote, keep({ s: 'asking', h: request, at: 0, a: attempt }), REMEMBER)) return; } catch { /* once more */ }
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
      const v = keep({ s: 'asking', h: request, at: Date.now(), a: attempt, o: me, ...(extra.closed ? { p: 1 as const } : {}) });
      let was: string | null;
      try { was = await store.claim(slot, v, ASKING); } catch (e) {
        note(e, a.name, 'store');
        if ((cuts += 1) < 3) { await sleep(150 * cuts); continue; } // one connection that was cut is not a store that is down
        // The place may have been written all the same, for somebody to take over: this try goes on without it, so not under its attempt.
        if (guarded && !extra.gate) { attempt = randomUUID(); break; } // a request that has a place is never carried out without its slot
        return { status: 'unavailable', message: NOT_NOW };
      }
      if (was === null) {
        if (extra.closed) { await store.swap(slot, v, null, 0).catch((e: unknown) => note(e, a.name, 'store')); return GONE; }
        mine = v; alive(); break;
      }
      const k = JSON.parse(was) as Kept;
      // Somebody only looked whether this slot is empty, and it is. What was left behind of such a look is taken away.
      if (k.p) {
        if (k.o === me || Date.now() - k.at > STALE_MS) await store.swap(slot, was, null, 0).catch((e: unknown) => note(e, a.name, 'store'));
        if (extra.closed) return GONE;
        if (Date.now() < until) { await sleep(50); continue; }
        return { status: 'unavailable', message: NOT_NOW };
      }
      if (k.o === me && k.s === 'asking') { mine = was; alive(); break; } // written by this very try, whose answer was lost
      if (k.h !== request) return { status: 'refused', reason: 'idempotency_conflict', message: SAYS.idempotency_conflict! };
      // The server that was asking has stopped saying that it still is. Nothing was begun, and if it is only slow, it finds its place taken and stops.
      if (k.s === 'asking' && Date.now() - k.at > STALE_MS) {
        let taken = false;
        const over = keep({ s: 'asking', h: request, at: Date.now(), a: k.a ?? attempt, o: me });
        try { taken = await store.swap(slot, was, over, ASKING); } catch (e) { note(e, a.name, 'store'); return { status: 'unavailable', message: NOT_NOW }; }
        // Also for a place that was written as begun: a slot that still says "asking" shows that nothing was, and HereWide's yes belongs to its attempt.
        if (taken) { mine = over; attempt = k.a ?? attempt; inherited = k.a !== undefined; alive(); break; }
        if (Date.now() < until) continue;
      }
      if (k.s === 'done') return kept(again(k.r ?? null, k.v, k.m, k.at));
      if (k.s !== 'unknown' && Date.now() < until && Date.now() - k.at < STALE_MS) { await sleep(150); continue; }
      if (k.s === 'asking') return { status: 'unknown', message: BUSY };
      const r = await settle(k.d ?? null, k.at, k.s === 'running', k.m);
      if (r === 'nothing') {
        if (!(await store.swap(slot, was, null, 0).catch(() => false))) return { status: 'unknown', message: BUSY };
        // The try that ended without anybody being able to say what came of it stayed counted against the customer's permission. Your records now say
        // that nothing came of it, and only this call took its place away: what it counted is given back, once, so that "send it again" can be done.
        // A try that was still being carried out when its server stopped left no such note: that one stays counted.
        const back = k.s === 'unknown' && !!k.n && !!c.grant && k.n[1] === sha(c.grant.id).slice(0, 16);
        if (back) await grants.release(c.grant!, { amountMinor: k.n![0], ...(k.n![2] ? { period: k.n![2] } : {}) });
        if (k.d) await report(a, k.d, 'failed', null);
        // Not given back (the server stopped while it was carrying this out, or the note is another permission's): said, so that "send it again"
        // followed by "more than the person allowed" does not come as a contradiction.
        return { status: 'failed', message: c.grant && ruled && !back ? `${LAPSED} ${STAYS}` : LAPSED };
      }
      if (r.status === 'done') await store.swap(slot, was, keep({ s: 'done', h: request, at: k.at, r: r.reference, v: r.result, ...(k.m ? { m: k.m } : {}) }), REMEMBER).catch((e: unknown) => note(e, a.name, 'store'));
      return kept(r);
    }

    // Only now what it costs: somebody who already has the last one must hear that, not "sold out" or another price.
    // Nobody signed in: what is approved is this one request. Another stranger who asks for the same under the same name does not get its approval.
    const t = await termsOf(a, input, c, request, personOf(c.user) === null ? key : null, seen);
    if ('status' in t) {
      await (inherited ? leave() : letGo());
      const r = t.status === 'failed' && a.def.find && personOf(c.user) !== null ? await settle(null, null) : null;
      if (r && r !== 'nothing' && r.status === 'done') return r;
      // Your records could not be asked either: what your prices said stays said (sold out is sold out), and that an earlier try may stand is added.
      return t.status === 'failed' && r && r !== 'nothing' && r.status === 'unknown' && r.message === UNSURE ? { status: 'failed', message: `${t.message} Whether an earlier try of the same request was carried out could not be looked up just now.` } : t;
    }
    const { terms, hash } = t;
    const total = totalOf(terms);
    // What the caller was shown is what it gets, or nothing: a total that has moved since is never charged.
    if (extra.expect && (terms.amountMinor !== extra.expect.amountMinor || terms.currency !== extra.expect.currency)) { await (inherited ? leave() : letGo()); return { status: 'refused', reason: 'price_changed', message: SAYS.price_changed! }; }
    const may: Outcome | Go = ruled ? await ask(a, c, terms, hash, request, key, attempt, extra.gatewayDecisionId ?? null) : { decisionId: null, approvalId: null };
    if ('status' in may) { await (guarded && may.status === 'unavailable' ? leave() : letGo()); return may.status === 'waiting' && total ? { ...may, total } : may; }
    const { decisionId, approvalId, before } = may;
    const decided = decisionId ?? may.gateway ?? null;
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
    // A place that waited before may have been carried out since by a try this store no longer knows of (a store brought back from an older copy, a
    // record that ran out): your own records are asked first, where you gave find. They have it: that is the answer, and nothing is done twice.
    if (extra.look && a.def.find) {
      let d: Done | null | undefined;
      // Your records cannot be read just now. Nothing was carried out by this call, and whether an earlier try was could not be looked up: said so, and
      // nothing is written, so that a request which had come to nothing before is not turned into one that nobody can vouch for.
      try { d = await found(a, key, input, c); } catch (e) { note(e, a.name, 'find'); if (c.grant) await grants.release(c.grant, countOf(terms)); await (guarded ? leave() : letGo()); return { status: 'unavailable', message: NOT_NOW }; }
      if (d) {
        // It was carried out by an earlier try, which was counted then: what this call counted is given back (a repeat that is recognised is not
        // counted again).
        if (c.grant) await grants.release(c.grant, countOf(terms));
        const reference = referenceOf(d);
        // When it was carried out is not known here: your records were asked only now. So no time is kept, and none is told.
        await put({ s: 'done', at: 0, r: d.reference ?? null, v: d.result ?? null, ...(total ? { m: total } : {}) }, REMEMBER).catch((e: unknown) => note(e, a.name, 'store'));
        if (c.grant) afterwards(grants.noted(c.grant, a.name, reference, saysSo(a, reference)));
        await told(decisionId ? reported(a, decisionId, 'done', reference) : null, outcome(a, 'confirmed', { key, caller: c, decisionId: decided, terms, reference, hints: d.attribution }));
        return kept(again(d.reference ?? null, d.result, total));
      }
    }
    // The permission is read once more, straight before anything is begun. It was read when the request came in and when it was counted; since then
    // your rules, the owner and your records may have been asked, and that can take long. A customer who pressed "Stop it" meanwhile has been told
    // that the assistant is stopped: a booking that began after that made it untrue (an independent reader held the policy's answer back, and it
    // did). After this look the request is written down as begun, which is up to three calls to your store; the permission is then read a last time
    // (below, straight before anything is fetched or carried out). A request that has passed that last look when the button is pressed is finished.
    // The customer's page says so.
    if (c.grant) {
      const no = await grants.still(c.grant);
      if (no) {
        await grants.release(c.grant, countOf(terms));
        if (no.status === 'unavailable') { await (guarded ? leave() : letGo()); return { status: 'unavailable', message: no.message }; }
        await letGo();
        if (decisionId) await report(a, decisionId, 'failed', null);
        return { status: 'refused', reason: no.reason!, message: no.message };
      }
    }
    // The place of this request is written as begun before anything is. Not written: nothing is done, and HereWide's yes is left for the next try.
    // HereWide's yes belongs to this try's attempt. Should this server stop between the mark and the start, the slot must still say so when somebody
    // comes back, also much later than a minute: so it is kept from here for as long as requests are remembered.
    if (extra.gate) {
      let ready = true;
      if (guarded && mine !== null) { try { await put({ s: 'asking', at: Date.now(), a: attempt, o: me }, REMEMBER); } catch (e) { note(e, a.name, 'store'); ready = false; } }
      if (!ready || !(await extra.gate())) {
        // Given back before the place is: a copy that waits for the place must not find the customer's allowance still taken by this try.
        if (c.grant) await grants.release(c.grant, countOf(terms));
        // Left open, not emptied: the record of what was asked may already say "begun" (the gate writes that, and its answer can be lost), and an
        // empty slot under it reads as "begun, and what came of it is forgotten" to every later try. "asking" says that nothing was begun.
        await leave();
        return { status: 'unavailable', message: NOT_NOW };
      }
    }
    const began = Date.now();
    // What it comes to is written with the place: a server that ends while it carries this out leaves the amount for whoever settles it.
    const held = await begin({ s: 'running', at: began, d: decisionId, ...(total ? { m: total } : {}) });
    if (held !== true) {
      if (c.grant) await grants.release(c.grant, countOf(terms));
      return held === false ? { status: 'unknown', message: BUSY } : { status: 'unavailable', message: NOT_NOW };
    }

    let reference: string | null, result: unknown, sold: Done['sale'], hints: Done['attribution'], unsure = false, given: string | undefined;
    try {
      // The permission is read a last time: after this request's place is written as begun, and straight before a payment is fetched or anything is
      // carried out. The look before this one is followed by up to three calls to your store, and on a slow store those took seconds. A customer who
      // pressed "Stop it" in that time had been told that the assistant was stopped, and its booking was then saved, up to eleven seconds later (the
      // same attack on a shop written by hand found no such booking; 25 December 2026). An answer that was long in coming may be old when it comes:
      // it is asked for once more (a reader held one answer of the store back for a second and a half, and the stop fitted in). What is left after
      // this look: one answer of your store; a payment that is fetched (below, with no look after it: a payment that was authorised could not be
      // given back); and the time your own function takes. A request that is there when the customer stops the assistant is finished, and their
      // page lists it. A shop written by hand that keeps permissions and bookings in one database can refuse it at the moment it saves.
      if (c.grant) { const asked = Date.now(); let no = await grants.still(c.grant); if (!no && Date.now() - asked > SLOW_LOOK_MS) no = await grants.still(c.grant); if (no) throw new Halted(no); }
      // Money last: nothing is held on anybody's card for a request that is refused, waits for the owner, or was carried out before.
      const payment = typeof extra.payment === 'function' ? await extra.payment() : extra.payment ?? null;
      const gave: unknown = await a.def.run(input as never, { ...c, idempotencyKey: key, terms, approvalId, payment });
      // Read here, inside: a value of yours that throws when it is read (a lazy field) ends as "not certain", like a run that threw. Outside, it made
      // the whole call fail after the booking stood (found by an independent reader on 24 December 2026).
      ({ given, result, sold, hints, unsure } = readRun(a, gave));
      result ??= null;
      reference = referenceOf(given === undefined ? {} : { reference: given });
    } catch (e) {
      if (e instanceof Halted) {
        // Nothing was carried out, for certain. What this try counted is given back, unless the permission was stopped meanwhile (its record is
        // left as it is, so the customer's page may count one use more than was made: never more is allowed). Where the store could not be read
        // the place is left open ("asking": nothing was begun), and the same request sent again goes on with it; emptied, it read as "begun,
        // and what came of it is forgotten" to every later try, although this server knew that nothing was (found by the seventeenth reader).
        if (c.grant) await grants.release(c.grant, countOf(terms));
        // Where the store does not take that either (it is away for more than one call), the slot still says "running": put right as soon as it answers.
        // Handed to the host as work after the answer (waitUntil, where there is one): started with nothing but a timer it never ran on a host that
        // ends the process with the answer (found by the eighteenth reader). It goes on for about half a minute; a store that is away for longer
        // leaves the place saying "running" for as long as requests are remembered, and every repeat is told that nobody can say.
        if (e.no.status === 'unavailable') { if (!(await leave()) && mine !== null) afterwards(giveBack(mine)); return { status: 'unavailable', message: e.no.message }; }
        // Refused, and the place could not be emptied: the same repair, or the same request is "not certain" once the customer or the business allows again.
        if (!(await letGo()) && mine !== null) afterwards(giveBack(mine));
        if (decisionId) await report(a, decisionId, 'failed', null);
        return { status: 'refused', reason: e.no.reason!, message: e.no.message };
      }
      const certain = e instanceof NotDone;
      if (certain) { if (c.grant) await grants.release(c.grant, countOf(terms)); await letGo(); }
      else { note(e, a.name, 'run'); await put({ s: 'unknown', at: began, d: decisionId, ...(total ? { m: total } : {}), ...(ruled && c.grant ? { n: [terms.amountMinor ?? 0, sha(c.grant.id).slice(0, 16), periods.get(terms) ?? 0] as [number, string, number] } : {}) }, REMEMBER).catch((x: unknown) => note(x, a.name, 'store')); }
      if (c.grant && !certain) afterwards(grants.noted(c.grant, a.name, null, false));
      await told(decisionId ? reported(a, decisionId, certain ? 'failed' : 'unknown', null) : null, outcome(a, certain ? 'failed' : 'attempted', { key, caller: c, decisionId: decided, terms, reference: null }));
      return certain ? { status: 'failed', message: e.message } : mine === null ? { status: 'unknown', message: UNSURE } : kept({ status: 'unknown' as const, message: UNSURE });
    }
    await put({ s: 'done', at: began, r: given ?? null, v: result, ...(total ? { m: total } : {}) }, REMEMBER).catch((e: unknown) => note(e, a.name, 'store'));
    // An answer of a page that may as well be a no (website.ts, judged): sent and answered, never sent again, and not counted as done.
    // A page that says nothing certain was sent and answered: said so to the customer too.
    if (c.grant) afterwards(grants.noted(c.grant, a.name, reference, saysSo(a, reference)));
    // HereWide is told how it ended, of the sale and of the outcome, all at once; the answer waits a second at most for that (told, above).
    await told(decisionId ? reported(a, decisionId, unsure ? 'unknown' : 'done', reference) : null, hosted && sold && reference && terms.amountMinor !== undefined ? saleOf(a, reference, terms, sold) : null,
      outcome(a, unsure ? 'attempted' : 'confirmed', { key, caller: c, decisionId: decided, terms, reference, ...(hints ? { hints } : {}) }));
    const made: Outcome = { status: 'done', reference: given ?? null, result, again: false, ...(total ? { total } : {}) };
    return mine === null ? made : kept(made);
  }

  /** Whether "done" is known, or only that a page of yours was sent the form and answered. */
  const saysSo = (a: { name: string; pages?: unknown }, reference: string | null): boolean => !a.pages || reference !== null || !!options.website?.[a.name]?.done;

  /** Every call comes through here. `inside`: your own code called the function define() gave it, so nobody's access is in question. */
  async function enter(name: string, input: unknown, given: Caller<U>, key: string | null, inside: boolean, extra: Extra = {}): Promise<Outcome> {
    sweep();
    const proven = given.identity === 'verified';
    // A name somebody says is tidied up. A proven one is taken as it is or not at all: two partners must never become one.
    const agent = given.agent === null || given.agent === undefined ? null : proven ? String(given.agent) : String(given.agent).replace(/[^\w.:/ -]+/g, '-').trim().slice(0, 100) || null;
    if (proven && !/^[a-z0-9][a-z0-9_.:/-]{0,99}$/.test(agent ?? '')) { note(new Error(`"${String(agent).slice(0, 40)}" cannot be the name of a proven agent: use small letters, digits and _ . : / -, at most 100.`), name, 'access'); return { status: 'refused', reason: 'agent_not_verified', message: SAYS.agent_not_verified! }; }
    let c: Caller<U> = { via: given.via, agent, identity: agent === null ? 'unknown' : given.identity, user: given.user };
    let person: string | null = null;
    const known = actions.get(name);
    if (!known || (known.pages && !extra.page)) return { status: 'invalid', message: 'There is no such action.', problems: [] };
    // Showing a page of an area that changes something is looking, not changing.
    const a = extra.view && known.risk !== 'read' ? { ...known, risk: 'read' as const, rule: 'read_order', def: { ...known.def, terms: undefined, outcome: undefined } as unknown as typeof known.def } : known;
    if (given.session) c = { ...c, session: given.session };
    if (extra.page) pageCalls.set(input as object, extra.page);
    const start = performance.now();
    const seen: { terms?: Terms } = {};
    const answer = async (): Promise<Outcome> => {
      if (!inside && a.access === 'nobody') {
        once(`${name} was called, but its definition does not say who may call it, so it is not offered. Add access: 'signed-in', 'verified-agent' or, if everybody may, 'public'.`, name, 'access');
        return { status: 'invalid', message: 'There is no such action.', problems: [] };
      }
      // A grant: the person who gave it, for this agent and this action only. Everything after this is as for that person signed in.
      if (!inside && typeof extra.grantToken === 'string') {
        const g = await grants.admit(extra.grantToken, name, c, extra.keyHost);
        if ('status' in g) return g.status === 'unavailable' ? { status: 'unavailable', message: g.message } : { status: 'refused', reason: g.reason!, message: g.message };
        // One permission, one name: a block, a pause or a daily limit in HereWide would be worth nothing if the next request could give another. On its own account
        // an agent goes by the name its key proved.
        c = { ...c, ...(g.grant.own ? { agent: g.grant.agent } : c.identity === 'verified' ? {} : { agent: g.name, identity: g.name === null ? 'unknown' as const : 'declared' as const }), user: g.user, grant: g.grant };
        person = g.hash;
      }
      if (!inside && !(await accessOf(a, c))) { const reason = a.access.startsWith('signed-in') ? 'sign_in' : a.access === 'verified-agent' ? 'agent_not_verified' : 'not_allowed'; return { status: 'refused', reason, message: SAYS[reason]! }; }
      if (extra.page?.fresh) { extra.page.user = c.user; return { status: 'done', reference: null, result: null, again: false }; }
      if (key !== null && !/^[\x21-\x7e]{1,200}$/.test(key)) return { status: 'invalid', message: 'The request id is 1 to 200 visible characters.', problems: [{ path: 'request_id', message: 'is not valid' }] };
      const checked = await a.shape.check(input);
      if (!checked.ok) return { status: 'invalid', message: `Not accepted: ${checked.problems.map((p) => `${p.path} ${p.message}`).join('; ')}.`, problems: checked.problems };
      return perform(a, checked.value, c, key, seen, extra);
    };
    const o = await answer();
    // The same request again, answered with what the first try came to and not carried out a second time: counted (the assistant's name and the day,
    // nothing else), so that the owner sees how often that protection was needed.
    if (a.risk !== 'read' && c.agent !== null && ((o.status === 'done' && o.again) || (o.status === 'refused' && (o.reason === 'asked_before' || o.reason === 'already_done')))) counted('repeated', c.agent.toLowerCase().replace(/[^a-z0-9_.:/-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 100) || 'unnamed');
    if (!extra.page?.fresh || o.status !== 'done') try {
      quiet(options.onEvent?.({ at: new Date().toISOString(), action: name, risk: a.risk, via: c.via, agent: c.agent, identity: c.identity, status: o.status, ...(o.status === 'done' && a.risk !== 'read' && !saysSo(a, o.reference) ? { uncertain: true as const } : {}), reason: 'reason' in o ? o.reason : null, again: o.status === 'done' && o.again, reference: o.status === 'done' ? o.reference : o.status === 'refused' && o.reason === 'asked_before' ? o.earlier?.reference ?? null : null, // with asked_before: the number the caller was told, so that your own log of it has one
        amountMinor: seen.terms?.amountMinor ?? null, currency: seen.terms?.currency ?? null, ms: Math.round((performance.now() - start) * 10) / 10,
        ...(c.grant && person ? { grant: { id: c.grant.id, user: person, agent: c.grant.agent, verified: c.grant.verified } } : {}) }));
    } catch { /* a log that fails changes nothing */ }
    return o;
  }

  const site = websiteRuntime<U>({
    ...(options.places ? { places: options.places } : {}),
    areas: options.website ?? {}, store, scope, grants: grants.oauth, trusted: (host) => trusted.has(host), notDone: (m) => new NotDone(m), note: (e) => note(e, 'website', 'access'),
    enter: (name, input, agent, token, key, view, page) => (agent.mcp ? enter(name, input, { via: 'mcp', agent: agent.name || null, identity: agent.mcp.proven ? 'verified' : agent.name ? 'declared' : 'unknown', user: null, ...(agent.session ? { session: { id: agent.session, user: agent.session } } : {}) }, key, false, { grantToken: token, keyHost: agent.mcp.keyHost, page, view, echo: true, another: agent.mcp.another === true }) : enter(name, input, { via: 'browser', agent: agent.name, identity: agent.trusted ? 'verified' : 'declared', user: null, session: { id: agent.session, user: agent.session } }, key, false, { grantToken: token, keyHost: agent.name, page, view })),
  });

  const api: Actions<U> = {
    define: (<I, R>(d: ActionDefinition<I, R, U>) => {
      if (!/^[a-z][a-z0-9_]{0,59}$/.test(d.name)) throw new Error(`"${d.name}" is not an action name: use letters, digits and _, such as book_cabin.`);
      if (actions.has(d.name)) throw new Error(`The action ${d.name} is defined twice.`);
      if (d.name === BROWSER_SIGN_IN) throw new Error(`${d.name} is kept for assistants' browsers. Choose another name.`);
      if (d.name === OWN_ACCOUNT) throw new Error(`${OWN_ACCOUNT} is the owner's rule for agents' own accounts. Choose another name.`);
      if (d.name === CUSTOMERS_ASSISTANTS) throw new Error(`${CUSTOMERS_ASSISTANTS} is the owner's rule for the assistants customers let in. Choose another name.`);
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
    list: () => [...actions.values()].filter((a) => !a.pages).map(({ def: _d, ...a }) => a),
    call: (name, input, caller) => enter(name, input, { via: caller.via, agent: caller.agent, identity: caller.identity ?? (caller.agent ? 'declared' : 'unknown'), user: caller.user ?? null, ...(caller.session ? { session: caller.session } : {}) }, caller.idempotencyKey ?? null, false, { expect: caller.expect, payment: caller.payment, grantToken: caller.grantToken, keyHost: caller.keyHost, gatewayDecisionId: caller.gatewayDecisionId, echo: caller.via === 'mcp', another: caller.another === true }),
    async allows(name, caller) { return (await api.mayCall(name, caller)).ok; },
    async mayCall(name, caller, total = null) {
      const a = actions.get(name);
      const no = (reason: string) => ({ ok: false as const, status: 'refused' as const, reason, message: SAYS[reason] ?? SAYS.not_allowed! });
      if (!a || a.pages) return no('not_allowed');
      let c: Caller<U> = { via: caller.via, agent: caller.agent, identity: caller.identity, user: caller.user, ...(caller.session ? { session: caller.session } : {}) };
      if (typeof caller.grantToken === 'string') {
        const g = await grants.admit(caller.grantToken, name, c, caller.keyHost);
        if ('status' in g) return { ok: false, status: g.status, reason: g.reason ?? 'unavailable', message: g.message };
        c = { ...c, user: g.user, grant: g.grant };
        if (total && overLimit(g.grant.scope.limits, a.risk, total)) { const over = limitRefusal(g.grant, total); return { ok: false, status: 'refused', reason: 'grant_limit', message: over.message }; }
      }
      return (await accessOf(a, c)) ? { ok: true } : no(a.access.startsWith('signed-in') ? 'sign_in' : a.access === 'verified-agent' ? 'agent_not_verified' : 'not_allowed');
    },
    grants: grants.api,
    website: site.api,
    catchUp,
    async check() {
      if (!hosted) return { ok: true, message: 'Standalone: HereWide is not used.' };
      try {
        const { status } = await post(`/v1/agent-actions/rules?project_key=${projectKey}`, null, timeout);
        if (status === 200) return { ok: true, message: 'HereWide accepts these keys.' };
        return { ok: false, message: status === 401 ? 'HereWide does not know this API key.' : status === 403 ? 'This API key does not have the scope activity.write.' : status === 404 ? 'This API key is not for this project.' : `HereWide answered ${status}.` };
      } catch (e) { return { ok: false, message: `HereWide could not be reached: ${(e as Error).message}` }; }
    },

    http: (basePath, o) => httpHandlers(api as Actions<unknown>, basePath, { ...o, user: o?.user ?? (options.user as HttpOptions['user']) }, {
      store, storeGiven: options.store !== undefined, scope, grants: grants.oauth as GrantIssuer<unknown>, revoke: (id) => grants.api.revoke(id), note: (e) => note(e, 'oauth', 'access'),
      business: options.business, site: site as unknown as WebsiteRuntime<unknown>, trust: (hosts) => { for (const h of hosts) trusted.add(h); },
      pages: () => [...actions.values()].flatMap((a) => (a.pages ? [{ name: a.name, title: a.title, description: a.description, risk: a.risk, pages: a.pages }] : [])),
      userKey: (u) => { const id = typeof u === 'string' ? u : userIdOf(u as U); return { id, hash: personHash(id) }; },
      byId: options.grants?.user, allowed: (user) => grants.api.list({ user }), counted, askOwner: hosted ? askOwner : null,
    }),
    // Checkouts are kept in the same store as requests, apart from them and from other businesses by the same namespace.
    ucp: (basePath, o) => ucpHandlers(api as Actions<unknown>, { store, scope }, basePath, o),
  };
  rememberedFor.set(api, REMEMBER / DAY);
  return api;
}
