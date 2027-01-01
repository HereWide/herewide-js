/**
 * UCP from your actions: a business profile at /.well-known/ucp and the UCP REST binding, in both ratified releases (2026-08-25 and 2026-04-08),
 * worked out from actions you already have. Nothing new to keep in step: prices are your price action's, the order is your order action's, and every
 * call goes through the same Actions.call as REST, MCP and WebMCP: the same access, limits, policy, owner's rules and approvals, the same request
 * carried out once, the same event.
 *
 *   const ucp = actions.ucp('/ucp', {
 *     price: { action: 'room_price', input: (item) => ({ room: item.id }), read: (r) => ({ title: r.name, unitPriceMinor: r.price, currency: 'GBP' }) },
 *     order: { action: 'book_room', input: (o) => ({ room: o.lines[0].id, guest_email: o.buyer?.email }) },
 *     paymentHandlers: { 'com.example.sandbox_card': [{ id: 'sandbox', version: '2026-08-25' }] },
 *     payments: { sandbox: 'sandbox' },                    // HereWide's labelled sandbox provider: nothing is ever charged
 *     links: { termsOfService: 'https://inn.example/terms', privacyPolicy: 'https://inn.example/privacy' },
 *     orderUrl: (reference) => `https://inn.example/bookings/${reference}`,
 *   });
 *   // GET /.well-known/ucp and everything below /ucp: ucp.handler
 *
 * What is offered, each only when you give what it needs (the profile lists only what is answered here):
 *   - dev.ucp.shopping.checkout (always): create, get, update, complete and cancel. Priced line by line by your price action; Complete places the
 *     order with your order action, once, and only at the total the platform was shown.
 *   - dev.ucp.shopping.fulfillment (with `fulfilment`): for goods that need delivery (your price action says requiresShipping). Delivery options
 *     and their prices come from your fulfilment action for the address the buyer chose; nothing is priced here. A service or a booking needs no
 *     delivery and is never asked for one. Goods that need delivery, without `fulfilment` (or with a platform that does not take fulfilment),
 *     cannot complete through UCP, and the checkout says so.
 *   - dev.ucp.shopping.catalog.search and dev.ucp.shopping.catalog.lookup (with `catalogue.search` / `catalogue.lookup`): POST /catalog/search,
 *     /catalog/lookup and /catalog/product, from your own search and lookup actions.
 *   - dev.ucp.shopping.order (with `orders`): GET /orders/{id} from your order-status action, readable only by the verified agent that placed the
 *     order, and order webhooks signed with your key (RFC 9421, ES256; your public key is in the profile) to the platform that placed it, when that
 *     platform is one of your `platforms` and gives a webhook URL. "Order created" is sent at Complete; call ucp.orderUpdated(reference) when an
 *     order changes. Retried in this process only (1, 5 and 30 seconds): a delivery still being retried when the process stops is not sent again.
 *   - Versions: /.well-known/ucp is the 2026-08-25 profile, with supported_versions pointing at a 2026-04-08 profile whose endpoint is
 *     <base>/2026-04-08. Each request is answered in one release: the platform's own, read from its profile (UCP-Agent) when it is one of your
 *     `platforms` (an unsupported release is refused, version_unsupported, and capabilities are intersected with the platform's); otherwise the
 *     release of the endpoint it came to. A platform's profile is fetched only for platforms you list, never from any address a request names.
 *   - Who is calling: an agent proven by `agents` (RFC 9421) is "verified", one that names its profile in UCP-Agent is "declared". Nobody is signed
 *     in: an order action only for signed-in people cannot be offered over UCP. A checkout or order a verified agent opened is that agent's alone.
 *   - Payment: the platform's credential is read only by the payment provider you give for that handler (`payments`), the principle of HereWide's
 *     hosted gateway. Your order action never receives it: it gets context.payment with token null and the provider's reference and status. The
 *     credential is never kept, logged, hashed or sent to HereWide. It is asked last: after the price, the grant, your policy, the owner's rules and
 *     any approval, so that a refused or waiting order never holds money. 'sandbox' is HereWide's labelled sandbox provider (success_token authorises,
 *     fail_token declines; nothing is charged; refused with NODE_ENV=production). A provider of your own that takes real payments must be allowed
 *     with realPayments: true: HereWide provides none and has tested none. A handler without a provider takes no credential (pay at the desk).
 *   - Not done: discounts, carts, buyer consent, AP2 mandates, identity linking, signed responses, the MCP and A2A bindings, embedded checkout.
 *
 * Status: implemented and locally tested; responses checked against the official UCP 2026-04-08 JSON Schemas in tests. Not tested with any real
 * UCP platform. The sandbox payment provider is simulated: nothing is charged.
 */
import { createHash } from 'node:crypto';
import { detailProduct, groupProducts, lookupProducts, parseSearch, searchProducts, withinPrice } from '../vendor/core/ucp/catalogue';
import { buildCheckout, completionPayment, deliveryChosen, InvalidRequest, parseCheckoutInput, quoteInputFrom, randomId, renderDoc, selectedDestination, statusOf, totalOf, type CheckoutStatus, type ParsedInput, type StoredCheckout, type UcpMessage } from '../vendor/core/ucp/checkout';
import type { CatalogueItem, FulfilmentOptionQuote, UcpPostalAddress } from '../vendor/core/ucp/quote-types';
import { capabilityAvailableAt, profileAt, responseTo, splitVersionPath, UCP_V0408, UCP_V0825, versionProfileUrl, WIRE_VERSIONS, type WireVersion } from '../vendor/core/ucp/versions';
import { json, readJson, type Handler } from './http';
import { grantToken } from './grants';
import type { AgentVerifier } from './identity';
import { NotDone, type Actions, type Caller, type Outcome, type Payment } from './index';
import type { Store } from './store';
import { deliver, intersect, NegotiationFailure, platformReader, signingKeyFrom, signWebhook, type PlatformProfile, type UcpPlatform, type UcpSigningKey } from './ucp-platform';
import { noEndSlash } from './paths';
import { quiet } from './quiet';

export type { UcpPlatform, UcpSigningKey } from './ucp-platform';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The current UCP release. 2026-04-08 is answered too (see the header). */
export const UCP_VERSION = UCP_V0825;
const UCP_BASE = `https://ucp.dev/${UCP_VERSION}`;
export const UCP_CHECKOUT = 'dev.ucp.shopping.checkout';
const ORDER = 'dev.ucp.shopping.order';
const FULFILMENT = 'dev.ucp.shopping.fulfillment';
const SEARCH = 'dev.ucp.shopping.catalog.search';
const LOOKUP = 'dev.ucp.shopping.catalog.lookup';
/** Extensions and their parents (an extension whose parent is not active is dropped). */
const PARENTS: Record<string, readonly string[]> = { [FULFILMENT]: [UCP_CHECKOUT] };
/** How long an Idempotency-Key and its answer are kept. */
const IDEMPOTENCY_SECONDS = 86_400;
const MOST_LINES = 20;
const MOST_LOOKUP = 50;
const ORDER_SECONDS = 90 * 86_400;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
/** A try of Complete older than this is no longer on its way to the order action: it is being carried out there, or its server stopped. */
const TRY_MS = 120_000;
/** Within this time the order action still knows an earlier try of the same request (it remembers them for a day or longer). */
const KNOWN_MS = 23 * 3_600_000;
const SANDBOX = { success: 'success_token', decline: 'fail_token' } as const;

export type UcpAddress = UcpPostalAddress;
/** What your price action's answer says about one item. null: this business does not sell it. */
export interface UcpPrice { title: string; unitPriceMinor: number; currency: string; /** False: not available in that quantity now. Default true. */ available?: boolean; /** True for goods that must be delivered. Default false (a service, a booking, something digital). */ requiresShipping?: boolean }
/** What your order action is given to work out its own input from. */
export interface UcpOrder {
  checkoutId: string; currency: string; totalMinor: number;
  lines: Array<{ id: string; quantity: number; title: string; unitPriceMinor: number }>;
  buyer: { email?: string; first_name?: string; last_name?: string; phone_number?: string } | null;
  /** The delivery the buyer chose, for goods that need it; null otherwise. Its price is in totalMinor. */
  fulfilment: { destination: UcpAddress; option: { id: string; title: string; amountMinor: number } } | null;
}
/** One product, or one variant of it (items with the same productId are its variants, the first listed being featured). */
export interface UcpProduct { id: string; title: string; description?: string; unitPriceMinor: number; currency: string; available?: boolean; url?: string; imageUrl?: string; requiresShipping?: boolean; productId?: string; option?: { name: string; value: string } }
/** What your order-status action says about an order. Events name your own item ids; without lines an event covers every line. */
export interface UcpOrderUpdate { events?: Array<{ id: string; type: string; occurredAt: string; lines?: Array<{ id: string; quantity: number }>; trackingNumber?: string; trackingUrl?: string; carrier?: string; description?: string }> }
/** What a payment provider is given: the only code that ever reads the platform's credential. */
export interface UcpAuthorise { handlerId: string; instrumentType: string; credential: { token: string | null; type: string | null }; amountMinor: number; currency: string; /** The same on every try of one checkout's Complete: authorise at most once per key. */ idempotencyKey: string; checkoutId: string }
export interface UcpPaymentProvider {
  name: string;
  /** True only for a provider that never charges anyone. */
  sandbox: boolean;
  /** Decides the payment, once everything else has said yes to the order. Never put the credential in the message, a log or an error. */
  authorise(i: UcpAuthorise): Promise<{ status: 'authorised'; reference: string } | { status: 'declined'; message: string }>;
}
/** context.payment for an order placed through UCP. token and credentialType are always null: the credential stopped at the provider. */
export type UcpPayment = Payment & { provider: string; reference: string; status: 'authorised'; amountMinor: number; currency: string; sandbox: boolean };
export interface UcpOptions {
  /** A read action that prices one item. `input` turns a UCP line (item id and quantity) into its input; `read` turns its result into a price. */
  price: { action: string; input: (item: { id: string; quantity: number }) => unknown; read: (result: unknown) => UcpPrice | null };
  /** A purchase action that places the order. `input` turns the checkout into its input. Throw NotDone with a message to say it cannot be ordered so. */
  order: { action: string; input: (order: UcpOrder) => unknown };
  /** The payment handlers you accept, keyed by their reverse-domain name, as UCP declares them. At least one: UCP's Complete always carries a payment. */
  paymentHandlers: Record<string, Array<{ id: string; version: string } & Json>>;
  /** The provider that decides each handler's payments, by handler instance id: 'sandbox' (nothing is charged) or your own. */
  payments?: Record<string, UcpPaymentProvider | 'sandbox'>;
  /** Required for a provider of your own that is not a sandbox: you take real payments with your own provider; HereWide provides and has tested none. */
  realPayments?: true;
  /** Shown by the platform with every checkout, as UCP requires. */
  links: { termsOfService: string; privacyPolicy: string };
  /** Where the buyer sees an order: your own page. */
  orderUrl: (reference: string) => string;
  /** For goods that need delivery: a read action that gives the delivery options, with their prices, for an address. */
  fulfilment?: { action: string; input: (q: { destination: UcpAddress; lines: Array<{ id: string; quantity: number }>; currency: string }) => unknown; read: (result: unknown) => Array<{ id: string; title: string; amountMinor: number; carrier?: string }> | null };
  /** Catalogue: read actions that search your products, and look them up by id. `currency`: the currency your prices are in. */
  catalogue?: { currency: string; search?: { action: string; input: (q: { query: string; limit: number }) => unknown; read: (result: unknown) => UcpProduct[] }; lookup?: { action: string; input: (ids: string[]) => unknown; read: (result: unknown) => UcpProduct[] } };
  /** Orders: a read action that says how an order stands, and your key for signing order webhooks (an EC P-256 private JWK with a kid). */
  orders?: { action: string; input: (reference: string) => unknown; read: (result: unknown) => UcpOrderUpdate | null; signingKey: UcpSigningKey; onWebhook?: (r: { reference: string; webhookId: string; status: 'delivered' | 'failed'; attempts: number }) => void };
  /** The platforms whose profiles are read to negotiate (host names, or { host, profile } with the profile given here). Nothing else is fetched. */
  platforms?: UcpPlatform[];
  /** Used for platform profiles and order webhooks. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Proves who a platform is (verifySignatures). Without it a platform only has the name of the profile it gives. */
  agents?: AgentVerifier;
  /** Your public origin, such as https://inn.example, for the profile. Default: the request's own. */
  origin?: string;
  /** Your own host names: a request for any other host is refused. */
  hosts?: string[];
  /** How long a checkout is kept open. Default 6 hours, as UCP's default. */
  ttlHours?: number;
}
export interface UcpHandlers {
  GET: Handler; POST: Handler; PUT: Handler; handler: Handler;
  /** The 2026-08-25 business profile, for an origin. */ profile(origin: string): Json;
  /** Tells the platform that placed an order how it stands now (a signed order webhook). False when there is nobody to tell. */ orderUpdated(reference: string): Promise<boolean>;
}

interface Session { v: 1; id: string; owner: string | null; status: CheckoutStatus; currency: string; doc: StoredCheckout; key?: string;
  /** While it is being completed: who the Complete was for (a hash of the caller, or of the customer's permission). The order is that caller's: a Complete by
   *  anybody else is answered from this record and never reaches the order action. */ by?: string;
  /** The tries of Complete that may have placed the order, or still may: one that is under way or was cut off, and '?' for those that ended without anybody
   *  being able to say. The checkout is changed or cancelled again only when none is left. */ tries?: Array<[id: string, at: number]> }
interface OrderRecord { v: 1; checkout: string; owner: string | null; webhookUrl: string | null; version: WireVersion; origin: string }
interface Ctx { version: WireVersion; active: string[]; platform: PlatformProfile | null; origin: string }

/** HereWide's labelled sandbox provider: success_token authorises, fail_token declines, anything else is declined. Nothing is ever charged. */
function sandboxProvider(): UcpPaymentProvider {
  return {
    name: 'sandbox', sandbox: true,
    async authorise(i) {
      if (i.credential.token === SANDBOX.decline) return { status: 'declined', message: 'The sandbox card was declined (fail_token).' };
      if (i.credential.token !== SANDBOX.success) return { status: 'declined', message: 'Unknown sandbox payment token: use success_token or fail_token.' };
      return { status: 'authorised', reference: `sbx_${createHash('sha256').update(`${i.handlerId}\n${i.idempotencyKey}`).digest('base64url').slice(0, 24)}` };
    },
  };
}

export function ucpHandlers(actions: Actions<unknown>, kept: { store: Store; scope: string }, basePath: string, o: UcpOptions): UcpHandlers {
  const base = `/${basePath.replace(/^\/+|\/+$/g, '')}`;
  const ttlHours = o.ttlHours ?? 6;
  if (!(ttlHours > 0 && ttlHours <= 24 * 30)) throw new Error('ucp: ttlHours is a number of hours above 0, at most 720.');
  // Checked now, so that a profile never lists what would be refused.
  const listed = actions.list();
  const usable = (what: string, name: string | undefined, risk: 'read' | 'purchase') => {
    const a = listed.find((x) => x.name === name);
    if (!a) throw new Error(`ucp: ${what}.action is not a defined action. Define your actions before actions.ucp().`);
    if (a.risk !== risk) throw new Error(`ucp: ${what}.action ${a.name} must have risk '${risk}'.`);
    if (a.access === 'nobody') throw new Error(`ucp: ${a.name} has no access, so it is offered to nobody, over UCP too. Give it one first.`);
    if (a.access === 'signed-in') throw new Error(`ucp: ${a.name} is only for signed-in people, and nobody is signed in over UCP here. Use 'public', 'verified-agent' or a function.`);
    return a;
  };
  const fn = (what: string, ...f: unknown[]) => { if (f.some((x) => typeof x !== 'function')) throw new Error(`ucp: ${what} are functions.`); };
  const price = usable('price', o.price?.action, 'read');
  const order = usable('order', o.order?.action, 'purchase');
  fn('price.input, price.read, order.input and orderUrl', o.price.input, o.price.read, o.order.input, o.orderUrl);
  const fulfil = o.fulfilment ? usable('fulfilment', o.fulfilment.action, 'read') : null;
  if (o.fulfilment) fn('fulfilment.input and fulfilment.read', o.fulfilment.input, o.fulfilment.read);
  const cat = o.catalogue;
  if (cat && (typeof cat.currency !== 'string' || !/^[A-Z]{3}$/.test(cat.currency))) throw new Error('ucp: catalogue.currency is the ISO 4217 code your prices are in, such as GBP.');
  const search = cat?.search ? usable('catalogue.search', cat.search.action, 'read') : null;
  const lookup = cat?.lookup ? usable('catalogue.lookup', cat.lookup.action, 'read') : null;
  if (cat?.search) fn('catalogue.search.input and read', cat.search.input, cat.search.read);
  if (cat?.lookup) fn('catalogue.lookup.input and read', cat.lookup.input, cat.lookup.read);
  const status = o.orders ? usable('orders', o.orders.action, 'read') : null;
  if (o.orders) fn('orders.input and orders.read', o.orders.input, o.orders.read);
  const signing = o.orders ? signingKeyFrom(o.orders.signingKey) : null;
  const handlerIds = new Set<string>();
  if (!isObj(o.paymentHandlers) || Object.keys(o.paymentHandlers).length === 0) throw new Error('ucp: paymentHandlers needs at least one handler: UCP\'s Complete always carries a payment.');
  for (const [name, list] of Object.entries(o.paymentHandlers)) {
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(name)) throw new Error(`ucp: payment handler ${name} needs a reverse-domain name, such as com.example.pay_at_desk.`);
    if (!Array.isArray(list) || list.length === 0) throw new Error(`ucp: payment handler ${name} needs a list of at least one instance.`);
    for (const h of list) {
      if (!isObj(h) || typeof h.id !== 'string' || !h.id || typeof h.version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(h.version)) throw new Error(`ucp: each instance of ${name} needs an id and a version (YYYY-MM-DD).`);
      if (handlerIds.has(h.id)) throw new Error(`ucp: payment handler id ${h.id} is used twice.`);
      handlerIds.add(h.id);
    }
  }
  const providers = new Map<string, UcpPaymentProvider>();
  for (const [id, p] of Object.entries(o.payments ?? {})) {
    if (!handlerIds.has(id)) throw new Error(`ucp: payments.${id} is not the id of a payment handler you declared.`);
    if (p === 'sandbox') {
      if (process.env.NODE_ENV === 'production') throw new Error('ucp: the sandbox payment provider charges nothing, so it does not start with NODE_ENV=production.');
      providers.set(id, sandboxProvider());
      continue;
    }
    if (!isObj(p) || typeof p.authorise !== 'function' || typeof p.name !== 'string' || !p.name) throw new Error(`ucp: payments.${id} is 'sandbox' or a provider with a name and authorise().`);
    if (p.sandbox !== true && o.realPayments !== true) throw new Error(`ucp: payments.${id} (${p.name}) would take real payments: set realPayments: true to allow your own provider. HereWide provides and has tested none.`);
    providers.set(id, p);
  }
  for (const u of [o.links?.termsOfService, o.links?.privacyPolicy, ...(o.origin ? [o.origin] : [])]) { let ok = false; try { ok = /^https?:$/.test(new URL(String(u)).protocol); } catch { ok = false; } if (!ok) throw new Error(`ucp: ${String(u)} is not an absolute http(s) address.`); }
  const readPlatform = platformReader(o.platforms ?? [], o.fetch);
  const get = o.fetch ?? fetch;

  /** What this business offers, in the order the profile lists it. */
  const offered = [UCP_CHECKOUT, ...(status ? [ORDER] : []), ...(fulfil ? [FULFILMENT] : []), ...(search ? [SEARCH] : []), ...(lookup ? [LOOKUP] : [])];

  const { store, scope } = kept;
  const slot = (kind: 'c' | 'o' | 'i', id: string) => (kind === 'c' ? `${scope}|ucp|${id}` : kind === 'o' ? `${scope}|ucp-order|${id}` : `${scope}|ucp-idem|${id}`);
  const PROBE = '{"probe":true}';
  /** Reads a record with the store's two operations: a claim that finds something changes nothing. */
  async function read<T>(key: string): Promise<{ raw: string; s: T } | null> {
    const was = await store.claim(key, PROBE, 1);
    if (was === null) { await store.swap(key, PROBE, null, 0).catch(() => false); return null; }
    if (was === PROBE) return null;
    return { raw: was, s: JSON.parse(was) as T };
  }
  const load = (id: string) => (/^chk_[A-Za-z0-9]{26}$/.test(id) ? read<Session>(slot('c', id)) : Promise.resolve(null));
  const seconds = (s: Session) => (s.status === 'completed' || s.status === 'complete_in_progress' ? Math.max(ttlHours * 3600, ORDER_SECONDS) : ttlHours * 3600);
  async function save(from: string, s: Session): Promise<string | null> { const to = JSON.stringify(s); return (await store.swap(slot('c', s.id), from, to, seconds(s))) ? to : null; }

  const rootOf = (origin: string) => `${origin.replace(/\/+$/, '')}${base}`;
  const profileUrlFor = (origin: string, v: WireVersion) => (v === UCP_VERSION ? `${origin.replace(/\/+$/, '')}/.well-known/ucp` : versionProfileUrl(rootOf(origin), v));
  const envelope = (c: Ctx, kind: 'checkout' | 'other' = 'other') => ({ version: UCP_VERSION, status: 'success', capabilities: Object.fromEntries(c.active.map((n) => [n, [{ version: UCP_VERSION }]])), ...(kind === 'checkout' ? { payment_handlers: o.paymentHandlers } : {}) });
  /** Every UCP body leaves in the release this request is answered in. */
  const send = (c: Ctx, st: number, body: Json, headers: Record<string, string> = {}) => json(st, responseTo(c.version, body), headers);
  const links = () => [{ type: 'terms_of_service', url: o.links.termsOfService }, { type: 'privacy_policy', url: o.links.privacyPolicy }];
  const fulfilmentOn = (c: Ctx) => c.active.includes(FULFILMENT);
  const render = (c: Ctx, s: Session, extra: UcpMessage[] = []): Json => {
    const doc = renderDoc({ ...s.doc, messages: [...s.doc.messages, ...extra] }, { fulfillment: fulfilmentOn(c), discount: false, authority: false });
    return { ucp: envelope(c, 'checkout'), id: s.id, status: s.status, currency: s.currency, ...doc, links: links() };
  };
  const failure = (st: number, code: string, content: string, headers: Record<string, string> = {}) => json(st, { code, content }, headers);
  const refusedAll = (c: Ctx, m: UcpMessage) => send(c, 200, { ucp: { version: UCP_VERSION, status: 'error' }, messages: [m] });
  const notFound = (c: Ctx, content: string) => send(c, 200, { ucp: { ...envelope(c), status: 'error' }, messages: [{ type: 'error', code: 'not_found', severity: 'unrecoverable', content }] });
  /** The buyer's page of an order. The order stands: an address that is not there at once (async) or not one is never waited for, and the terms are named instead. */
  const pageOf = (ref: string): string => { try { const page: unknown = o.orderUrl(ref); quiet(page); return new URL(page as string).href; } catch { return o.links.termsOfService; } };
  const chosen = (doc: StoredCheckout): UcpOrder['fulfilment'] => {
    const d = selectedDestination(doc);
    const g = doc.fulfillment?.methods[0]?.groups?.[0];
    const opt = g?.options?.find((x) => x.id === g.selected_option_id);
    if (!d || !opt) return null;
    const { id: _i, type: _t, ...address } = d;
    return { destination: address, option: { id: opt.id, title: opt.title, amountMinor: opt.totals.find((t) => t.type === 'total')?.amount ?? 0 } };
  };
  const orderOf = (id: string, currency: string, doc: StoredCheckout): UcpOrder => ({
    checkoutId: id, currency, totalMinor: totalOf(doc),
    lines: doc.line_items.map((l) => ({ id: l.item.id, quantity: l.quantity, title: l.item.title, unitPriceMinor: l.item.price })),
    buyer: isObj(doc.buyer) ? (doc.buyer as UcpOrder['buyer']) : null, fulfilment: chosen(doc),
  });

  /** Who is calling. A signature that does not hold is never taken for no signature. */
  /** A grant a person gave this agent (an OAuth bearer token) travels with every call it makes here, and is checked on each. */
  async function who(r: Request): Promise<(Caller & { grantToken?: string }) | Response> {
    const g = grantToken(r);
    const granted = g ? { grantToken: g } : {};
    let proven: { name: string } | null = null;
    try { proven = (await o.agents?.(r)) ?? null; } catch (e) {
      return (e as Error | null)?.name === 'BadSignature' ? failure(401, 'signature_invalid', 'The signature on this request does not hold. Nothing new was done by this call.') : failure(503, 'unavailable', 'It could not be checked who is calling. Nothing new was done by this call.', { 'retry-after': '5' });
    }
    if (proven?.name) return { via: 'ucp', agent: proven.name, identity: 'verified', user: null, ...granted };
    const profile = /profile="([^"]{1,500})"/.exec(r.headers.get('ucp-agent') ?? '')?.[1];
    let named: string | null = null;
    try { named = profile ? new URL(profile).hostname : null; } catch { named = null; }
    return { via: 'ucp', agent: named, identity: named ? 'declared' : 'unknown', user: null, ...granted };
  }
  /** One caller to the order action, as it tells them apart: the customer's permission (whichever of its tokens came), or else the agent. */
  const sentBy = (c: Caller & { grantToken?: string }): string => {
    const p = c.grantToken ? (JSON.parse(Buffer.from(c.grantToken.split('.')[1]!, 'base64url').toString('utf8')) as Json) : null; // read by grantToken() before
    return createHash('sha256').update(JSON.stringify(p ? ['grant', p.iss, p.jti] : ['agent', c.identity, c.agent])).digest('base64url');
  };
  const mine = (owner: string | null, c: Caller) => owner === null || (c.identity === 'verified' && c.agent === owner);

  /** The release and capabilities of this request (overview: Request-Time Validation, then the intersection). */
  async function negotiate(r: Request, pinned: WireVersion | null, origin: string): Promise<Ctx | Response> {
    let platform: PlatformProfile | null;
    try { platform = await readPlatform(r.headers.get('ucp-agent')); } catch (e) {
      if (e instanceof NegotiationFailure) return failure(e.status, e.code, e.message);
      throw e;
    }
    if (!platform) { const version = pinned ?? UCP_VERSION; return { version, active: offered.filter((n) => capabilityAvailableAt(n, version)), platform: null, origin }; }
    const allowed: readonly string[] = pinned ? [pinned] : WIRE_VERSIONS;
    if (!allowed.includes(platform.version)) return failure(422, 'version_unsupported', `Protocol version ${platform.version.slice(0, 10)} is not supported here. This endpoint implements ${allowed.join(' and ')}.`);
    const version = platform.version as WireVersion;
    return { version, active: intersect(offered.filter((n) => capabilityAvailableAt(n, version)), platform, version, PARENTS), platform, origin };
  }

  /** Prices every line with the price action (and delivery with the fulfilment action), then the shared checkout engine works out totals, messages and status. */
  async function priced(c: Ctx, who_: Caller, parsed: ParsedInput, prev: StoredCheckout | null, currency: string | null): Promise<{ doc: StoredCheckout; currency: string; status: CheckoutStatus } | Response> {
    if (parsed.lines.length > MOST_LINES) throw new InvalidRequest(`At most ${MOST_LINES} line items.`, '$.line_items');
    const delivering = fulfilmentOn(c);
    if (parsed.fulfillment?.method && !delivering) throw new InvalidRequest('This business does not offer fulfilment through UCP here.', '$.fulfillment');
    if (parsed.discountCodes?.length) throw new InvalidRequest('This business does not offer discount codes through UCP.', '$.discounts');
    const { input, lineIds } = quoteInputFrom(parsed, prev, currency, {});
    const lines = [];
    const unknownItems: string[] = [];
    const notes: UcpMessage[] = [];
    let cur = currency;
    for (const l of input.lines) {
      let asked: unknown;
      try { asked = await o.price.input({ id: l.itemId, quantity: l.quantity }); } catch { unknownItems.push(l.itemId); continue; }
      const out: Outcome = await actions.call(price.name, asked, who_);
      if (out.status === 'unavailable') return failure(503, 'unavailable', out.message, { 'retry-after': '5' });
      if (out.status === 'refused' && out.reason !== 'declined') return failure(403, out.reason, out.message);
      if (out.status !== 'done') { unknownItems.push(l.itemId); continue; }
      let p: UcpPrice | null = null;
      try { p = await o.price.read(out.result); } catch { p = null; }
      if (!p || typeof p.title !== 'string' || !p.title || !Number.isSafeInteger(p.unitPriceMinor) || p.unitPriceMinor < 0 || typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency)) { unknownItems.push(l.itemId); continue; }
      if (cur !== null && p.currency !== cur) { unknownItems.push(l.itemId); notes.push({ type: 'warning', code: 'currency_mismatch', content: `${l.itemId} is sold in ${p.currency}, not ${cur}.` }); continue; }
      cur = p.currency;
      lines.push({ lineId: l.lineId, itemId: l.itemId, title: p.title.slice(0, 200), unitPriceMinor: p.unitPriceMinor, quantity: l.quantity, available: p.available !== false, requiresShipping: p.requiresShipping === true });
    }
    // Delivery options come only from the business's fulfilment action, for the address the buyer chose.
    let options: FulfilmentOptionQuote[] | null = null;
    const shipping = lines.filter((l) => l.requiresShipping);
    if (delivering && input.destination && shipping.length && cur !== null) {
      let asked: unknown;
      let ok = true;
      try { asked = await o.fulfilment!.input({ destination: input.destination, lines: shipping.map((l) => ({ id: l.itemId, quantity: l.quantity })), currency: cur }); } catch { ok = false; }
      const out: Outcome | null = ok ? await actions.call(fulfil!.name, asked, who_) : null;
      if (out?.status === 'unavailable') return failure(503, 'unavailable', out.message, { 'retry-after': '5' });
      let got: ReturnType<NonNullable<UcpOptions['fulfilment']>['read']> = null;
      if (out?.status === 'done') { try { got = await o.fulfilment!.read(out.result); } catch { got = null; } }
      options = (Array.isArray(got) ? got : []).filter((x) => isObj(x) && typeof x.id === 'string' && ID.test(x.id) && typeof x.title === 'string' && x.title.length > 0 && Number.isSafeInteger(x.amountMinor) && x.amountMinor >= 0).slice(0, 10)
        .map((x) => ({ id: x.id, title: x.title.slice(0, 200), amountMinor: x.amountMinor, ...(typeof x.carrier === 'string' ? { carrier: x.carrier.slice(0, 100) } : {}) }));
    }
    const built = buildCheckout(parsed, lineIds, { currency: cur ?? 'XXX', lines, unknownItems, fulfilment: options ? { options } : null, discounts: [], taxMinor: 0 }, { prev, fulfilmentActive: delivering, discountActive: false, ttlHours }, '');
    if (built.wholeRefusal || cur === null) return refusedAll(c, built.wholeRefusal ?? { type: 'error', code: 'item_unavailable', severity: 'unrecoverable', path: '$.line_items', content: 'None of the items was found.' });
    const doc = built.doc;
    delete doc.continue_url;
    doc.messages.push(...notes);
    if (doc.needs_delivery && !delivering) {
      doc.messages.push({ type: 'error', code: 'fulfillment_required', severity: 'unrecoverable', path: '$.line_items', content: fulfil ? 'These items must be delivered, and delivery details can only be given through UCP\'s fulfilment extension, which this platform did not take.' : 'These items must be delivered, and this business does not take delivery details through UCP.' });
    }
    // Ready only when the order action would take it: its own input schema is asked now, not at Complete (for goods, once a delivery is chosen).
    if (!doc.messages.some((m) => m.type === 'error') && (!doc.needs_delivery || deliveryChosen(doc))) {
      let asked: unknown;
      let problem: string | null = null;
      try { asked = await o.order.input(orderOf('', cur, doc)); } catch (e) { problem = e instanceof NotDone ? e.message : 'This business cannot take this order through UCP.'; }
      if (problem === null) {
        const checked = await order.shape.check(asked);
        if (!checked.ok) problem = `Needed before this can be ordered: ${checked.problems.map((x) => `${x.path} ${x.message}`).join('; ')}.`;
      }
      if (problem) doc.messages.push({ type: 'error', code: problem.startsWith('Needed') && /is required/.test(problem) ? 'missing' : 'invalid', severity: 'recoverable', content: problem });
    }
    return { doc, currency: cur, status: statusOf(doc, delivering, deliveryChosen(doc)) };
  }

  const capabilityEntry = (name: string): Json => {
    switch (name) {
      case UCP_CHECKOUT: return { version: UCP_VERSION, spec: `${UCP_BASE}/specification/shopping/checkout`, schema: `${UCP_BASE}/schemas/shopping/checkout.json` };
      case ORDER: return { version: UCP_VERSION, spec: `${UCP_BASE}/specification/shopping/order`, schema: `${UCP_BASE}/schemas/shopping/order.json` };
      case FULFILMENT: return { version: UCP_VERSION, spec: `${UCP_BASE}/specification/shopping/extensions/fulfillment`, schema: `${UCP_BASE}/schemas/shopping/fulfillment.json`, extends: UCP_CHECKOUT };
      case SEARCH: return { version: UCP_VERSION, spec: `${UCP_BASE}/specification/shopping/catalog/search`, schema: `${UCP_BASE}/schemas/shopping/catalog_search.json` };
      default: return { version: UCP_VERSION, spec: `${UCP_BASE}/specification/shopping/catalog/lookup`, schema: `${UCP_BASE}/schemas/shopping/catalog_lookup.json` };
    }
  };
  /** The profile for a release: 2026-08-25 at /.well-known/ucp (with supported_versions), 2026-04-08 as its leaf. */
  function profileAtVersion(origin: string, v: WireVersion): Json {
    const root = rootOf(origin);
    const p: Json = {
      ucp: {
        version: UCP_VERSION,
        services: { 'dev.ucp.shopping': [{ version: UCP_VERSION, spec: `${UCP_BASE}/specification/overview/`, transport: 'rest', endpoint: v === UCP_VERSION ? root : `${root}/${v}`, schema: `${UCP_BASE}/services/shopping/rest.openapi.json` }] },
        capabilities: Object.fromEntries(offered.map((n) => [n, [capabilityEntry(n)]])),
        payment_handlers: o.paymentHandlers,
      },
      ...(signing ? { keys: [signing.publicJwk] } : {}),
    };
    return profileAt(p, v, root);
  }
  const profile = (origin: string): Json => profileAtVersion(origin, UCP_VERSION);

  /* ------------------------------------------------------------------ orders */

  async function orderUpdate(ref: string, c: Caller): Promise<UcpOrderUpdate | null | 'unavailable'> {
    let asked: unknown;
    try { asked = await o.orders!.input(ref); } catch { return null; }
    const out = await actions.call(status!.name, asked, c);
    if (out.status === 'unavailable') return 'unavailable';
    if (out.status !== 'done') return null;
    try { return await o.orders!.read(out.result); } catch { return null; }
  }

  /** The full order entity (order capability): the checkout as completed, and what the business's order-status action says now. */
  function orderEntity(ref: string, s: Session, update: UcpOrderUpdate | null): Json {
    const doc = s.doc;
    const lineOf = new Map(doc.line_items.map((l) => [l.item.id, l]));
    const fulfilled = new Map<string, number>();
    const events: Json[] = [];
    for (const e of (isObj(update) && Array.isArray(update.events) ? update.events : []).slice(0, 100)) {
      if (!isObj(e) || typeof e.id !== 'string' || !ID.test(e.id) || typeof e.type !== 'string' || !/^[a-z_]{1,60}$/.test(e.type) || typeof e.occurredAt !== 'string' || Number.isNaN(Date.parse(e.occurredAt))) continue;
      const covered = Array.isArray(e.lines) && e.lines.length
        ? (e.lines as unknown[]).filter((x): x is { id: string; quantity: number } => isObj(x) && typeof x.id === 'string' && lineOf.has(x.id) && Number.isSafeInteger(x.quantity) && (x.quantity as number) > 0).map((x) => ({ id: lineOf.get(x.id)!.id, quantity: x.quantity }))
        : doc.line_items.map((l) => ({ id: l.id, quantity: l.quantity }));
      const text = (v: unknown, n: number) => (typeof v === 'string' && v ? { v: v.slice(0, n) } : null);
      events.push({ id: e.id, occurred_at: new Date(e.occurredAt).toISOString(), type: e.type, line_items: covered,
        ...(text(e.trackingNumber, 100) ? { tracking_number: text(e.trackingNumber, 100)!.v } : {}), ...(text(e.carrier, 100) ? { carrier: text(e.carrier, 100)!.v } : {}),
        ...(typeof e.trackingUrl === 'string' && /^https:\/\//.test(e.trackingUrl) ? { tracking_url: e.trackingUrl.slice(0, 500) } : {}), ...(text(e.description, 300) ? { description: text(e.description, 300)!.v } : {}) });
      if (e.type === 'shipped' || e.type === 'fulfilled') for (const x of covered) fulfilled.set(x.id, (fulfilled.get(x.id) ?? 0) + x.quantity);
    }
    const ship = chosen(doc);
    const shippable = doc.fulfillment?.methods[0]?.line_item_ids ?? [];
    const url = pageOf(ref);
    return {
      id: ref, checkout_id: s.id, permalink_url: url,
      line_items: doc.line_items.map((l) => {
        const done = Math.min(l.quantity, fulfilled.get(l.id) ?? 0);
        return { id: l.id, item: l.item, quantity: { original: l.quantity, total: l.quantity, fulfilled: done }, totals: l.totals, status: done >= l.quantity ? 'fulfilled' : done > 0 ? 'partial' : 'processing' };
      }),
      fulfillment: {
        expectations: ship && shippable.length ? [{ id: 'exp_1', line_items: doc.line_items.filter((l) => shippable.includes(l.id)).map((l) => ({ id: l.id, quantity: l.quantity })), method_type: 'shipping', destination: ship.destination, description: ship.option.title }] : [],
        events,
      },
      adjustments: [], currency: s.currency, totals: doc.totals,
    };
  }

  /** Signs and sends the order to the platform that placed it, in that platform's release. */
  function notify(ref: string, rec: OrderRecord, entity: Json): boolean {
    if (!signing || !rec.webhookUrl) return false;
    const body = responseTo(rec.version, { ucp: { version: UCP_VERSION, status: 'success', capabilities: { [ORDER]: [{ version: UCP_VERSION }] } }, ...entity });
    const w = signWebhook(rec.webhookUrl, body, profileUrlFor(rec.origin, rec.version), signing);
    void deliver(w, get, (r) => { try { quiet(o.orders?.onWebhook?.({ reference: ref, ...r })); } catch { /* a log that fails changes nothing */ } });
    return true;
  }

  async function orderUpdated(ref: string): Promise<boolean> {
    if (!status || typeof ref !== 'string' || !ID.test(ref)) return false;
    const rec = await read<OrderRecord>(slot('o', ref));
    const s = rec ? await load(rec.s.checkout) : null;
    if (!rec || !s || !rec.s.webhookUrl) return false;
    const update = await orderUpdate(ref, { via: 'ucp', agent: rec.s.owner, identity: rec.s.owner ? 'verified' : 'unknown', user: null });
    if (update === 'unavailable') throw new Error('ucp: the order-status action is unavailable; nothing was sent. Try again.');
    return notify(ref, rec.s, orderEntity(ref, s.s, update));
  }

  async function getOrder(c: Ctx, who_: Caller, ref: string): Promise<Response> {
    const rec = ID.test(ref) ? await read<OrderRecord>(slot('o', ref)) : null;
    // Order data only for the verified agent that placed the order (order capability: the business MUST authenticate), with no difference from "not found".
    if (!rec || rec.s.owner === null || !(who_.identity === 'verified' && who_.agent === rec.s.owner)) return notFound(c, 'Order not found.');
    const s = await load(rec.s.checkout);
    if (!s) return notFound(c, 'Order not found.');
    const update = await orderUpdate(ref, who_);
    if (update === 'unavailable') return failure(503, 'unavailable', 'How this order stands cannot be read just now. Try again in a moment.', { 'retry-after': '5' });
    return send(c, 200, { ucp: envelope(c), ...orderEntity(ref, s.s, update) });
  }

  /* ------------------------------------------------------------------ catalogue */

  function items(list: unknown): CatalogueItem[] {
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is UcpProduct => isObj(p) && typeof p.id === 'string' && ID.test(p.id) && typeof p.title === 'string' && p.title.length > 0 && Number.isSafeInteger(p.unitPriceMinor) && (p.unitPriceMinor as number) >= 0 && p.currency === cat!.currency)
      .slice(0, 200).map((p) => ({
        id: p.id, title: p.title.slice(0, 200), ...(typeof p.description === 'string' ? { description: p.description.slice(0, 2000) } : {}), priceMinor: p.unitPriceMinor, currency: p.currency, available: p.available !== false, requiresShipping: p.requiresShipping === true,
        ...(typeof p.url === 'string' && /^https?:\/\//.test(p.url) ? { url: p.url } : {}), ...(typeof p.imageUrl === 'string' && /^https?:\/\//.test(p.imageUrl) ? { imageUrl: p.imageUrl } : {}),
        ...(typeof p.productId === 'string' && ID.test(p.productId) ? { productId: p.productId } : {}), ...(isObj(p.option) && typeof p.option.name === 'string' && typeof p.option.value === 'string' ? { option: { name: p.option.name.slice(0, 60), value: p.option.value.slice(0, 120) } } : {}),
      }));
  }
  async function ask(name: string, input: () => unknown, readIt: (r: unknown) => unknown, who_: Caller): Promise<CatalogueItem[] | Response> {
    let asked: unknown;
    try { asked = await input(); } catch { return []; }
    const out = await actions.call(name, asked, who_);
    if (out.status === 'unavailable') return failure(503, 'unavailable', out.message, { 'retry-after': '5' });
    if (out.status === 'refused' && out.reason !== 'declined') return failure(403, out.reason, out.message);
    if (out.status !== 'done') return [];
    try { return items(await readIt(out.result)); } catch { return []; }
  }
  async function catalogue(c: Ctx, who_: Caller, op: string, body: Json): Promise<Response> {
    if (op === 'search') {
      const q = parseSearch(body, cat!.currency);
      const pag = isObj(body.pagination) ? body.pagination : {};
      const limit = typeof pag.limit === 'number' && Number.isInteger(pag.limit) && pag.limit >= 1 ? Math.min(pag.limit, 50) : 20;
      const offset = typeof pag.cursor === 'string' && /^o[0-9]{1,3}$/.test(pag.cursor) ? Number(pag.cursor.slice(1)) : 0;
      const found = await ask(search!.name, () => cat!.search!.input({ query: q.query, limit: Math.min(offset + limit + 1, 200) }), cat!.search!.read, who_);
      if (found instanceof Response) return found;
      const groups = withinPrice(groupProducts(found), q.price);
      const more = groups.length > offset + limit;
      return send(c, 200, { ucp: envelope(c), products: searchProducts(groups.slice(offset, offset + limit)), pagination: more ? { has_next_page: true, cursor: `o${offset + limit}` } : { has_next_page: false }, ...(q.messages.length ? { messages: q.messages } : {}) });
    }
    if (op === 'lookup') {
      if (!Array.isArray(body.ids) || body.ids.length < 1 || !body.ids.every((x) => typeof x === 'string' && x.length <= 128)) throw new InvalidRequest('ids must be a non-empty list of identifiers.', '$.ids');
      const ids = [...new Set(body.ids as string[])];
      if (ids.length > MOST_LOOKUP) return failure(400, 'request_too_large', `Look up at most ${MOST_LOOKUP} identifiers at once.`);
      const found = await ask(lookup!.name, () => cat!.lookup!.input(ids), cat!.lookup!.read, who_);
      if (found instanceof Response) return found;
      return send(c, 200, { ucp: envelope(c), products: lookupProducts(groupProducts(found), ids) });
    }
    if (typeof body.id !== 'string' || !body.id || body.id.length > 128) throw new InvalidRequest('id is required.', '$.id');
    const id = body.id;
    const found = await ask(lookup!.name, () => cat!.lookup!.input([id]), cat!.lookup!.read, who_);
    if (found instanceof Response) return found;
    const product = detailProduct(groupProducts(found), id, body.selected);
    return product ? send(c, 200, { ucp: envelope(c), product }) : notFound(c, 'Product not found.');
  }

  /* ------------------------------------------------------------------ complete */

  async function complete(c: Ctx, r: Request, who_: Caller, found: { raw: string; s: Session }): Promise<Response> {
    let { raw, s } = found;
    if (s.status === 'completed') return send(c, 200, render(c, s));
    // Goods to be delivered with no address or option chosen: say what is missing, not only that it is not ready.
    const noDelivery = s.status === 'incomplete' && Boolean(s.doc.needs_delivery) && !deliveryChosen(s.doc)
      ? [{ type: 'error' as const, code: 'missing', severity: 'recoverable' as const, path: '$.fulfillment', content: 'Choose a delivery address and a delivery option before completing.' }] : [];
    if (s.status !== 'ready_for_complete' && s.status !== 'complete_in_progress') return send(c, 200, render(c, s, [...noDelivery, { type: 'error', code: 'invalid_state', severity: s.status === 'canceled' ? 'unrecoverable' : 'recoverable', path: '$.status', content: s.status === 'canceled' ? 'This checkout was cancelled.' : 'This checkout is not ready to complete: read its messages.' }]));
    const got = await readJson(r);
    if (!got.ok) return failure(got.status, 'invalid', got.message);
    let pay: ReturnType<typeof completionPayment>;
    try { pay = completionPayment(got.value); } catch (e) { return failure(400, 'invalid', (e as Error).message); }
    if (!pay) return failure(400, 'invalid', 'payment.instruments with the chosen instrument is required to complete.');
    if (!handlerIds.has(pay.instrument.handler_id)) return failure(400, 'invalid', `handler_id ${pay.instrument.handler_id.slice(0, 60)} is not a payment handler this business accepts.`);
    // One checkout, one request id and one caller, whatever the platform sends next time: a retry with a new Idempotency-Key, another UCP-Agent or without the
    // customer's token never becomes a second order. Written on the checkout before the order action is asked, with this try. Until 25 December 2026 only the
    // id was, and the order action takes the same id from another caller for another request (found by an independent reader: two bookings).
    const by = sentBy(who_);
    const me = randomId('try_');
    const began = Date.now();
    for (let i = 0; ; i += 1) {
      if (s.status === 'complete_in_progress' && s.by !== undefined && s.by !== by) return send(c, 200, render(c, s, [{ type: 'error', code: 'invalid_state', severity: 'recoverable', path: '$.status', content: 'This checkout was sent to be completed before, by another caller or under another permission, and that may have placed the order. Nothing new was done by this call. Send it as it was sent the first time to hear what came of it.' }]));
      const next: Session = { ...s, status: 'complete_in_progress', key: s.key ?? r.headers.get('idempotency-key') ?? s.id, by, tries: [...(s.tries ?? []), [me, began]] };
      const to = await save(raw, next);
      if (to) { raw = to; s = next; break; }
      const now = await load(s.id);
      if (now?.s.status === 'completed') return send(c, 200, render(c, now.s));
      if (now?.s.status !== 'complete_in_progress' || i >= 20) return failure(409, 'conflict', 'The checkout changed while this request ran. Read it again and retry.');
      ({ raw, s } = now); // another Complete of it at the same moment
    }
    const key = s.key!;
    const ordered = s.doc;
    /**
     * This try is over. 'over': it placed nothing. 'looked': the same, and the order action has no earlier try of this request either. 'unsure': nobody can
     * say. 'stands': it was carried out before, and its number is not known here.
     * The checkout goes to `st` only when no other try may have placed the order; until then it stays in progress, and no message says more than is known.
     */
    const back = async (st: CheckoutStatus, messages: UcpMessage[], keep: UcpMessage[] = [], how: 'over' | 'looked' | 'unsure' | 'stands' = 'over', placed: Partial<StoredCheckout> | null = null): Promise<Response> => {
      for (let i = 0; ; i += 1) {
        const others = (s.tries ?? []).filter(([id, at]) => id !== me && !(how === 'looked' && Date.now() - at < KNOWN_MS && (id === '?' || Date.now() - at > TRY_MS)));
        const settled = s.doc.messages.filter((m) => m.code !== 'outcome_unknown');
        let final: Session;
        let said = messages;
        if (placed) final = { ...s, status: st, tries: undefined, doc: { ...ordered, ...placed, messages: ordered.messages.filter((m) => m.code !== 'outcome_unknown') } };
        else if (how === 'unsure' || how === 'stands') final = { ...s, status: st, tries: [...others.filter(([id]) => id !== '?'), ['?', how === 'stands' ? 0 : others.find(([id]) => id === '?')?.[1] ?? began]], doc: { ...s.doc, messages: [...settled, ...keep] } };
        else if (others.length) {
          final = { ...s, status: 'complete_in_progress', tries: others };
          said = [...messages, ...keep].map((m) => ({ ...m, content: m.content.replace(/nothing was (charged and nothing was )?ordered/i, '$& by this call').replace(' Update the checkout to see the price now.', '') }));
          if (settled.length === s.doc.messages.length) said.push({ type: 'error', code: 'outcome_unknown', severity: 'recoverable', content: 'An earlier try to complete this checkout may have placed the order. Send exactly the same request again in a moment.' });
        } else final = { ...s, status: st, tries: undefined, ...(st === 'complete_in_progress' ? {} : { by: undefined }), doc: { ...s.doc, messages: [...settled, ...keep] } };
        if (await save(raw, final).catch(() => null)) return send(c, 200, render(c, final, said));
        const now = await load(s.id);
        if (!now) return send(c, 200, render(c, final, said));
        if (now.s.status === 'completed' || i >= 20 || (!placed && !now.s.tries?.some(([id]) => id === me))) return send(c, 200, placed ? render(c, now.s.status === 'completed' ? now.s : final) : render(c, now.s));
        ({ raw, s } = now);
      }
    };
    // The payment step: the credential goes to the provider for this handler and nowhere else (not the order action, the store, an event or a log).
    const provider = providers.get(pay.instrument.handler_id);
    const total = totalOf(s.doc);
    const unread: Payment = { handlerId: pay.instrument.handler_id, instrumentId: pay.instrument.id, type: pay.instrument.type, token: null, credentialType: null };
    if (!provider && pay.token) return back('ready_for_complete', [{ type: 'error', code: 'payment_failed', severity: 'recoverable', path: '$.payment.instruments[0].credential', content: 'This business takes no payment credential for this handler here. Nothing was charged and nothing was ordered.' }]);
    // Taken only when the price, the customer's permission, your limits and policy, the owner's rules and any approval have said yes: a refusal, or an order that
    // waits, never leaves money held on somebody's card. The same key on every try, so that a repeat is not a second payment.
    let unpaid: string | null = null;
    const no = (content: string) => { unpaid = content; return new NotDone(content); };
    const take = async (): Promise<UcpPayment> => {
      const redact = (t: string) => (pay.token && pay.token.length >= 8 && (t.includes(pay.token) || t.includes(pay.token.slice(0, 16))) ? 'The payment was declined.' : t.slice(0, 300));
      let decided: Awaited<ReturnType<UcpPaymentProvider['authorise']>>;
      try { decided = await provider!.authorise({ handlerId: pay.instrument.handler_id, instrumentType: pay.instrument.type, credential: { token: pay.token, type: pay.credentialType }, amountMinor: total, currency: s.currency, idempotencyKey: key, checkoutId: s.id }); } catch {
        throw no('The payment could not be taken, so nothing was ordered. Try this same checkout again.'); // whether anything is held, only the provider knows
      }
      if (!isObj(decided) || decided.status !== 'authorised' || typeof decided.reference !== 'string' || !decided.reference) {
        throw no(`${redact(isObj(decided) && decided.status === 'declined' && typeof decided.message === 'string' ? decided.message : 'The payment was declined.')} Nothing was ordered.`);
      }
      return { ...unread, provider: provider!.name, reference: redact(decided.reference.slice(0, 120)), status: 'authorised', amountMinor: total, currency: s.currency, sandbox: provider!.sandbox };
    };
    let asked: unknown;
    try { asked = await o.order.input(orderOf(s.id, s.currency, s.doc)); } catch (e) { return back('incomplete', [], [{ type: 'error', code: 'invalid', severity: 'recoverable', content: e instanceof NotDone ? e.message : 'This business cannot take this order through UCP.' }]); }
    const out = await actions.call(order.name, asked, { ...who_, idempotencyKey: key, expect: { amountMinor: total, currency: s.currency }, payment: provider ? take : unread });
    switch (out.status) {
      case 'done': {
        const id = (out.reference ?? `ord_${s.id.slice(4)}`).slice(0, 120);
        const placed = { order: { id, permalink_url: pageOf(id) }, payment: { instruments: [{ ...pay.instrument, selected: true }] } };
        const res = await back('completed', [], [], 'over', placed);
        if (status && ID.test(id)) {
          const rec: OrderRecord = { v: 1, checkout: s.id, owner: who_.identity === 'verified' ? who_.agent : null, webhookUrl: c.active.includes(ORDER) ? c.platform?.webhookUrl ?? null : null, version: c.version, origin: c.origin };
          // The first record of an order stays: a repeat of the same Complete never changes who may read it.
          const first = await store.claim(slot('o', id), JSON.stringify(rec), ORDER_SECONDS).catch(() => 'kept');
          if (first === null && rec.webhookUrl) notify(id, rec, orderEntity(id, { ...s, status: 'completed', doc: { ...ordered, ...placed } }, (await orderUpdate(id, who_).catch(() => null)) as UcpOrderUpdate | null));
        }
        return res;
      }
      case 'waiting': return back('complete_in_progress', [{ type: 'info', code: 'approval_required', content: out.message }]);
      case 'unknown': return back('complete_in_progress', [], [{ type: 'error', code: 'outcome_unknown', severity: 'recoverable', content: out.message }], 'unsure');
      case 'unavailable': { await back('ready_for_complete', []).catch(() => null); return failure(503, 'unavailable', out.message, { 'retry-after': '5' }); }
      case 'refused': return out.reason === 'already_done' ? back('complete_in_progress', [], [{ type: 'error', code: 'outcome_unknown', severity: 'recoverable', content: out.message }], 'stands') : out.reason === 'price_changed'
        ? back('incomplete', [], [{ type: 'error', code: 'price_changed', severity: 'recoverable', content: `${out.message} Update the checkout to see the price now.` }], 'looked')
        : back('ready_for_complete', [{ type: 'error', code: out.reason, severity: out.reason === 'declined' || out.reason === 'agent_blocked' ? 'unrecoverable' : 'recoverable', content: out.message }]);
      case 'failed': return unpaid !== null ? back('ready_for_complete', [{ type: 'error', code: 'payment_failed', severity: 'recoverable', content: unpaid }], [], 'looked') : back('incomplete', [], [{ type: 'error', code: 'not_done', severity: 'recoverable', content: out.message }], 'looked');
      case 'invalid': return back('ready_for_complete', [{ type: 'error', code: 'invalid', severity: 'recoverable', content: out.message }]);
    }
  }

  /* ------------------------------------------------------------------ routing */

  const route = async (r: Request): Promise<Response> => {
    const url = new URL(r.url);
    if (o.hosts && !o.hosts.some((h) => h.toLowerCase() === (r.headers.get('host') ?? url.host).toLowerCase())) return failure(421, 'misdirected', 'This host is not served here.');
    const method = r.method.toUpperCase();
    const origin = o.origin ?? url.origin;
    const p = noEndSlash(url.pathname);
    const leaf = p === `/.well-known/ucp/${UCP_V0408}` || p === `${base}/${UCP_V0408}/.well-known/ucp`;
    if (p === '/.well-known/ucp' || leaf) return method === 'GET' ? json(200, profileAtVersion(origin, leaf ? UCP_V0408 : UCP_VERSION), { 'cache-control': 'public, max-age=300' }) : failure(405, 'method_not_allowed', 'Use GET.');
    if (!p.startsWith(`${base}/`)) return failure(404, 'not_found', 'There is nothing at this address.');
    const { pinned, path } = splitVersionPath(p.slice(base.length));
    const segs = path.replace(/^\/+/, '').split('/');
    const cap = segs[0] === 'checkout-sessions' && segs.length <= 3 ? UCP_CHECKOUT
      : segs[0] === 'orders' && segs.length === 2 && method === 'GET' && status ? ORDER
      : segs[0] === 'catalog' && segs.length === 2 && method === 'POST' && ((segs[1] === 'search' && search) || ((segs[1] === 'lookup' || segs[1] === 'product') && lookup)) ? (segs[1] === 'search' ? SEARCH : LOOKUP)
      : null;
    if (!cap) return failure(404, 'not_found', 'This business does not offer that through UCP.');
    const who_ = await who(r);
    if (who_ instanceof Response) return who_;
    const c = await negotiate(r, pinned, origin);
    if (c instanceof Response) return c;
    if (!c.active.includes(cap)) return send(c, 200, { ucp: { version: UCP_VERSION, status: 'error', capabilities: {} }, messages: [{ type: 'error', code: 'capabilities_incompatible', severity: 'unrecoverable', content: `No compatible version of ${cap} in the intersection with your profile.` }] });
    try {
      if (cap === ORDER) return await getOrder(c, who_, decodeURIComponent(segs[1]!));
      if (cap === SEARCH || cap === LOOKUP) {
        const got = await readJson(r);
        if (!got.ok) return failure(got.status, 'invalid', got.message);
        if (!isObj(got.value)) throw new InvalidRequest('The request body must be a JSON object.');
        return await catalogue(c, who_, segs[1]!, got.value);
      }
      const op = async (): Promise<Response> => {
        if (segs.length === 1 && method === 'POST') {
          const got = await readJson(r);
          if (!got.ok) return failure(got.status, 'invalid', got.message);
          const parsed = parseCheckoutInput(got.value, 'create');
          const p2 = await priced(c, who_, parsed, null, null);
          if (p2 instanceof Response) return p2;
          const s: Session = { v: 1, id: randomId('chk_'), owner: who_.identity === 'verified' ? who_.agent : null, status: p2.status, currency: p2.currency, doc: p2.doc };
          if ((await store.claim(slot('c', s.id), JSON.stringify(s), seconds(s))) !== null) return failure(503, 'unavailable', 'Try again.', { 'retry-after': '1' });
          return send(c, 201, render(c, s));
        }
        const found = segs[1] ? await load(segs[1]) : null;
        if (!found || !mine(found.s.owner, who_)) return failure(404, 'not_found', 'There is no such checkout.');
        if (segs.length === 2 && method === 'GET') return send(c, 200, render(c, found.s));
        if (segs.length === 2 && method === 'PUT') {
          const s = found.s;
          if (s.status !== 'incomplete' && s.status !== 'ready_for_complete') return send(c, 200, render(c, s, [{ type: 'error', code: 'invalid_state', severity: 'recoverable', path: '$.status', content: 'This checkout can no longer be changed.' }]));
          const got = await readJson(r);
          if (!got.ok) return failure(got.status, 'invalid', got.message);
          const p2 = await priced(c, who_, parseCheckoutInput(got.value, 'update'), s.doc, s.currency);
          if (p2 instanceof Response) return p2;
          const next: Session = { ...s, status: p2.status, doc: p2.doc };
          if (!(await save(found.raw, next))) return failure(409, 'conflict', 'The checkout changed while this request ran. Read it again and retry.');
          return send(c, 200, render(c, next));
        }
        if (segs.length === 3 && segs[2] === 'complete' && method === 'POST') return await complete(c, r, who_, found);
        if (segs.length === 3 && segs[2] === 'cancel' && method === 'POST') {
          const s = found.s;
          if (s.status === 'completed' || s.status === 'complete_in_progress' || s.status === 'canceled') return send(c, 200, render(c, s, [{ type: 'error', code: 'invalid_state', severity: 'unrecoverable', path: '$.status', content: s.status === 'canceled' ? 'This checkout was already cancelled.' : 'This checkout is being completed or was completed, so it cannot be cancelled here.' }]));
          const next: Session = { ...s, status: 'canceled' };
          if (!(await save(found.raw, next))) return failure(409, 'conflict', 'The checkout changed while this request ran. Read it again and retry.');
          return send(c, 200, render(c, next));
        }
        return failure(405, 'method_not_allowed', 'This operation is not offered.');
      };
      // UCP's Idempotency-Key on a change to a checkout: the same key with the same body is the same request, answered exactly as the first time;
      // the same key with another body is refused. Kept per caller (a verified agent by name; everybody else together) for a day.
      const idem = method === 'GET' ? null : r.headers.get('idempotency-key');
      if (!idem) return await op();
      if (idem.length > 255) return failure(400, 'invalid', 'Idempotency-Key is at most 255 characters.');
      const h = (x: string) => createHash('sha256').update(x).digest('base64url');
      const bodyHash = h(await r.clone().text());
      const k = slot('i', h(`${who_.identity === 'verified' ? who_.agent : '*'}\n${method}\n${path}\n${idem}`));
      const was = await store.claim(k, JSON.stringify({ b: bodyHash, pending: true }), 120); // a try cut off by a crash frees the key in two minutes
      if (was !== null) {
        const prev = JSON.parse(was) as { b: string; pending?: boolean; status?: number; headers?: Record<string, string>; body?: string };
        if (prev.b !== bodyHash) return failure(409, 'idempotency_conflict', 'This Idempotency-Key was already used for a different request. Use a new key.');
        if (prev.pending) return failure(409, 'conflict', 'The first request with this Idempotency-Key is still being carried out. Send it again in a moment.', { 'retry-after': '2' });
        return new Response(prev.body ?? '', { status: prev.status ?? 200, headers: prev.headers ?? {} });
      }
      const mark = JSON.stringify({ b: bodyHash, pending: true });
      let res: Response;
      try { res = await op(); } catch (e) { await store.swap(k, mark, null, 1).catch(() => false); throw e; }
      // Only a final answer is kept: after an outage or a conflict the same key may be tried again, and a checkout still being completed (waiting for the
      // owner's approval, or an outcome not yet known) is asked again with the same key until it settles; its own request id makes that one order.
      const text = await res.clone().text();
      const settling = (() => { try { return (JSON.parse(text) as { status?: string }).status === 'complete_in_progress'; } catch { return false; } })();
      if (res.status >= 500 || res.status === 409 || settling) await store.swap(k, mark, null, 1).catch(() => false);
      else await store.swap(k, mark, JSON.stringify({ b: bodyHash, status: res.status, headers: Object.fromEntries(res.headers), body: text }), IDEMPOTENCY_SECONDS).catch(() => false);
      return res;
    } catch (e) {
      if (e instanceof InvalidRequest) return json(400, { code: 'invalid', content: e.message, ...(e.path ? { path: e.path } : {}) });
      throw e;
    }
  };
  const handler: Handler = async (r) => {
    try { return await route(r); } catch {
      // What failed may be the store straight after the order was placed, or on the repeat of one that stands: nobody is told that nothing was ordered.
      const completing = /\/complete\/*(\?|$)/.test(r.url);
      return failure(503, 'unavailable', completing ? 'This could not be answered just now. Whether this or an earlier try placed the order is not known here. Send exactly the same request again in a moment.' : 'This could not be done just now. Nothing was ordered by this call. Try again in a moment.', { 'retry-after': '5' });
    }
  };
  return { GET: handler, POST: handler, PUT: handler, handler, profile, orderUpdated };
}
