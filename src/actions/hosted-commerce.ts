/**
 * HereWide's hosted gateway, reaching your own actions (SANDBOX ONLY, off by default). HereWide's hosted UCP and ACP gateways already hold everything a library
 * should not: each agent platform's credential, rotation and revocation, the platform's payment token, the business's rules for AI agents and the idempotency
 * store. With this, they price and place orders through YOUR price and order actions, over the HereWide merchant contract (version actfor-merchant-v1),
 * the contract HereWide's "Your own website" connector already speaks. Nothing here holds a platform credential or a payment token.
 *
 *   const hosted = hostedCommerce(actions, {
 *     sandbox: true,                                            // required: only HereWide's sandbox handler is accepted; nothing is ever charged
 *     secret: process.env.HEREWIDE_MERCHANT_SECRET!,            // amc_..., shown once by HereWide for this business
 *     store,                                                     // the store you gave createActions: nonces and order records
 *     price: { action: 'room_price', input: (item) => ({ room: item.id }), read: (r) => ({ title: r.name, unitPriceMinor: r.price, currency: 'GBP' }) },
 *     order: { action: 'book_room', input: (o) => ({ room: o.lines[0].id, guest_email: o.buyer?.email }) },
 *   });
 *   // Mount hosted.handler at the base URL registered with HereWide, such as https://inn.example/herewide/v1
 *
 * Every request must carry HereWide's signature (HMAC-SHA-256, 300 seconds, a nonce never seen in 10 minutes) before anything is read or done.
 * Payment: HereWide's payment provider decides before an order reaches you, and you get its reference, never the platform's credential (the contract's
 * payment: provider, reference, status, amount, currency). Only provider 'sandbox' with HereWide's labelled sandbox handler (actfor_sandbox) and status
 * 'authorised', for exactly the order's total, is accepted; anything else (a real provider, another handler, another amount) is refused. Your order action
 * gets context.payment with token null, provider 'sandbox' and HereWide's reference, so an order placed this way is UNPAID: treat it as a test order.
 * Refused at start-up: without sandbox: true, in NODE_ENV=production, without a secret of HereWide's shape, or with price and order actions of the wrong risk.
 *
 * A customer's own permission: when an AI assistant brings a token your customer gave it on YOUR website (http's authorizationServer), HereWide forwards it as it
 * came and you decide, here, with the same grants, limits, list and revocation as everywhere else on your website. It is asked before the payment step, and
 * enforced again in the same step that places the order, so a permission withdrawn in between places nothing. HereWide never accepts or counts one itself.
 * Say `customers` when the order action is for signed-in customers only, so that an assistant without a permission is told where to ask for one.
 *
 * Status: implemented, locally tested (unit tests, and an integration test through the hosted ACP gateway on a test database). Not provider-tested. Real payments are
 * NOT supported: they need a payment taken by HereWide on the business's own payment account first, and a provider's approval.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NotDone, type Actions, type Caller, type Outcome, type Payment } from './index';
import { INVALID_TOKEN } from './grants';
import type { Store } from './store';
import { noEndSlash } from './paths';
import { quiet } from './quiet';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
type Handler = (request: Request) => Promise<Response>;

/** The version of the contract HereWide's hosted connector speaks to a business's own server. */
export const MERCHANT_CONTRACT_VERSION = 'actfor-merchant-v1';
const TOLERANCE_SECONDS = 300;
const NONCE_SECONDS = 600;
const ORDER_SECONDS = 30 * 86_400;
const MOST_BYTES = 512 * 1024;
const MOST_LINES = 20;
const SANDBOX_HANDLER = 'actfor_sandbox';

export interface HostedPrice { title: string; unitPriceMinor: number; currency: string; available?: boolean }
export interface HostedOrder { checkoutId: string; currency: string; totalMinor: number; lines: Array<{ id: string; quantity: number; title: string; unitPriceMinor: number }>; buyer: { email?: string; first_name?: string; last_name?: string; phone_number?: string } | null }
export interface HostedCommerceOptions {
  /** Must be true. Only HereWide's sandbox handler is accepted and nothing is charged; real payments are not supported. */
  sandbox: true;
  /** The merchant contract secret HereWide showed once for this business (amc_ and 43 characters). */
  secret: string;
  /** Where nonces and order records are kept. Share it between all your server instances, or a replay could reach another instance. */
  store: Store;
  /** Optional: refuse requests that name another HereWide merchant (the ActFor-Merchant header). */
  merchant?: string;
  price: { action: string; input: (item: { id: string; quantity: number }) => unknown; read: (result: unknown) => HostedPrice | null };
  order: { action: string; input: (order: HostedOrder) => unknown };
  /** Your own authorisation server, as grants name it (its issuer, such as https://inn.example), for assistants that need a customer's permission first. */
  customers?: { issuer: string; /** Where your protected resource metadata is (RFC 9728). Default: <issuer>/.well-known/oauth-protected-resource */ metadataUrl?: string };
  /** Where the buyer sees an order, on your own website. */
  orderUrl?: (reference: string) => string;
  /** Prefix of the scope in the store. Default 'herewide'. */
  scope?: string;
}

const canonical = (ts: string, nonce: string, method: string, pathAndQuery: string, raw: Uint8Array) =>
  `${MERCHANT_CONTRACT_VERSION}\n${ts}\n${nonce}\n${method.toUpperCase()}\n${pathAndQuery}\n${createHash('sha256').update(raw).digest('hex')}`;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const refuse = (status: number, code: string, message: string, more: Json = {}) => reply(status, { error: { code, message }, ...more });

async function readRaw(r: Request): Promise<Uint8Array | null> {
  if (Number(r.headers.get('content-length') ?? 0) > MOST_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = r.body?.getReader();
  if (!reader) return new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MOST_BYTES) { void reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function hostedCommerce(actions: Actions<unknown>, o: HostedCommerceOptions): { handler: Handler } {
  if (o?.sandbox !== true) throw new Error('hostedCommerce: only HereWide\'s sandbox handler is supported; pass sandbox: true. Real payments are not supported.');
  if (process.env.NODE_ENV === 'production') throw new Error('hostedCommerce: sandbox only, so it does not start with NODE_ENV=production.');
  if (typeof o.secret !== 'string' || !/^amc_[A-Za-z0-9_-]{43}$/.test(o.secret)) throw new Error('hostedCommerce: secret must be the merchant contract secret HereWide showed (amc_...).');
  if (!o.store || typeof o.store.claim !== 'function' || typeof o.store.swap !== 'function') throw new Error('hostedCommerce: a store is required (nonces and orders).');
  const listed = actions.list();
  const price = listed.find((a) => a.name === o.price?.action);
  const order = listed.find((a) => a.name === o.order?.action);
  for (const [what, a, risk] of [['price', price, 'read'], ['order', order, 'purchase']] as const) {
    if (!a) throw new Error(`hostedCommerce: ${what}.action is not a defined action.`);
    if (a.risk !== risk) throw new Error(`hostedCommerce: ${what}.action ${a.name} must have risk '${risk}'.`);
    if (a.access === 'nobody') throw new Error(`hostedCommerce: ${a.name} has no access, so it is offered to nobody.`);
    if (a.access === 'signed-in' && (what === 'price' || !o.customers)) throw new Error(`hostedCommerce: ${a.name} is only for signed-in people; nobody is signed in on a gateway call${what === 'order' ? ', unless assistants bring your customers\' permission: say customers: { issuer }' : ''}.`);
  }
  if (typeof o.price.input !== 'function' || typeof o.price.read !== 'function' || typeof o.order.input !== 'function') throw new Error('hostedCommerce: price.input, price.read and order.input are functions.');
  for (const u of o.customers ? [o.customers.issuer, o.customers.metadataUrl ?? o.customers.issuer] : []) {
    if (typeof u !== 'string' || !URL.canParse(u) || !/^https:$|^http:$/.test(new URL(u).protocol) || (new URL(u).protocol === 'http:' && !/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/.test(new URL(u).hostname))) throw new Error('hostedCommerce: customers.issuer and customers.metadataUrl are https addresses on your own website.');
  }
  const where = o.customers ? { issuer: o.customers.issuer, resource_metadata: o.customers.metadataUrl ?? `${o.customers.issuer.replace(/\/+$/, '')}/.well-known/oauth-protected-resource` } : {};
  const key = Buffer.from(o.secret, 'utf8');
  const scope = `${o.scope ?? 'herewide'}|hosted`;
  // HereWide's gateway, proven by the signature. The agent platform behind it was checked (and its rules applied) by HereWide; the contract does not carry it.
  const caller = { via: 'rest' as const, agent: 'herewide-gateway', identity: 'verified' as const, user: null };

  /**
   * The customer's permission in a request, and the platform that brought it. HereWide says how the platform proved itself, and only HereWide can have said it: the
   * whole request is signed. Null: none came. 'bad': something came that is not one, which is never taken for none.
   */
  function broughtBy(b: Json): { grantToken: string; caller: Omit<Caller<unknown>, 'grant'>; keyHost: string | null } | null | 'bad' {
    if (b.customer_grant === undefined || b.customer_grant === null) return null;
    const a = b.agent;
    if (typeof b.customer_grant !== 'string' || b.customer_grant.length > 8192 || !isObj(a) || typeof a.name !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,99}$/.test(a.name) || !(a.proof === 'key' || a.proof === 'credential' || a.proof === null)) return 'bad';
    return { grantToken: b.customer_grant, caller: { via: 'ucp', agent: a.name, identity: a.proof ? 'verified' : 'declared', user: null }, keyHost: a.proof === 'key' ? a.name : null };
  }
  /** OAuth's two answers: this token is no good (ask the customer again), or it is not for this. */
  const refusalCode = (reason: string): 'identity_required' | 'insufficient_scope' | null => (reason === 'sign_in' || INVALID_TOKEN.has(reason) ? 'identity_required' : reason.startsWith('grant') ? 'insufficient_scope' : null);

  async function authority(b: Json): Promise<Response> {
    const by = broughtBy(b);
    if (by === null || by === 'bad') return refuse(400, 'bad_request', 'customer_grant and agent are required.');
    const total = Number.isSafeInteger(b.amount_minor) && (b.amount_minor as number) >= 0 && typeof b.currency === 'string' ? { amountMinor: b.amount_minor as number, currency: b.currency } : null;
    const said = await actions.mayCall(order!.name, { ...by.caller, grantToken: by.grantToken, keyHost: by.keyHost }, total);
    if (said.ok) return reply(200, { allowed: true });
    if (said.status === 'unavailable') return refuse(503, 'unavailable', 'The permission cannot be checked now; nothing was done.');
    return reply(200, { allowed: false, error: refusalCode(said.reason) === 'identity_required' ? 'invalid_token' : 'insufficient_scope', message: said.message.slice(0, 300), scope: `action:${order!.name}`, ...where });
  }

  async function verify(r: Request, raw: Uint8Array, pathAndQuery: string): Promise<Response | null> {
    const ts = r.headers.get('actfor-timestamp') ?? '';
    const nonce = r.headers.get('actfor-nonce') ?? '';
    const sig = r.headers.get('actfor-signature') ?? '';
    if (!/^\d{9,11}$/.test(ts) || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce) || !/^v1=[0-9a-f]{64}$/.test(sig)) return refuse(401, 'signature_invalid', 'Signature missing or malformed.');
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > TOLERANCE_SECONDS) return refuse(401, 'stale', 'Timestamp outside 300 seconds.');
    const expected = createHmac('sha256', key).update(canonical(ts, nonce, r.method, pathAndQuery, raw), 'utf8').digest();
    if (!timingSafeEqual(Buffer.from(sig.slice(3), 'hex'), expected)) return refuse(401, 'signature_invalid', 'Signature does not hold.');
    if (o.merchant !== undefined && r.headers.get('actfor-merchant') !== o.merchant) return refuse(401, 'signature_invalid', 'This request names another merchant.');
    // Only after the signature holds, so nobody can fill the store with nonces.
    let fresh: string | null;
    try { fresh = await o.store.claim(`${scope}|nonce|${nonce}`, '1', NONCE_SECONDS); } catch { return refuse(503, 'unavailable', 'The nonce store is unavailable. Nothing new was done by this call; if this was an order, send it again with the same key.'); }
    if (fresh !== null) return refuse(401, 'replayed', 'This nonce was already used.');
    return null;
  }

  type Line = { line_id: string; item_id: string; quantity: number };
  function linesOf(b: Json): Line[] | null {
    if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > MOST_LINES) return null;
    const out: Line[] = [];
    for (const l of b.lines) {
      if (!isObj(l) || typeof l.line_id !== 'string' || l.line_id.length > 120 || typeof l.item_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(l.item_id) || !Number.isSafeInteger(l.quantity) || (l.quantity as number) < 1 || (l.quantity as number) > 10_000) return null;
      out.push({ line_id: l.line_id, item_id: l.item_id, quantity: l.quantity as number });
    }
    return out;
  }

  /** Prices each line with the price action. 'unavailable': the action could not be asked now. */
  async function priced(lines: Line[], currency: string | null): Promise<{ currency: string; lines: Array<Line & HostedPrice>; unknown: string[] } | 'unavailable'> {
    const got: Array<Line & HostedPrice> = [];
    const unknown: string[] = [];
    let cur = currency ? currency.toUpperCase() : null;
    for (const l of lines) {
      let asked: unknown;
      try { asked = await o.price.input({ id: l.item_id, quantity: l.quantity }); } catch { unknown.push(l.item_id); continue; }
      const out: Outcome = await actions.call(price!.name, asked, caller);
      if (out.status === 'unavailable') return 'unavailable';
      if (out.status !== 'done') { unknown.push(l.item_id); continue; }
      let p: HostedPrice | null = null;
      try { p = await o.price.read(out.result); } catch { p = null; }
      if (!p || typeof p.title !== 'string' || !p.title || !Number.isSafeInteger(p.unitPriceMinor) || p.unitPriceMinor < 0 || typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency) || (cur !== null && p.currency !== cur)) { unknown.push(l.item_id); continue; }
      cur = p.currency;
      got.push({ ...l, title: p.title.slice(0, 200), unitPriceMinor: p.unitPriceMinor, currency: p.currency, available: p.available !== false });
    }
    return { currency: cur ?? 'XXX', lines: got, unknown };
  }

  async function quote(b: Json): Promise<Response> {
    const lines = linesOf(b);
    if (!lines) return refuse(400, 'bad_request', `lines: 1 to ${MOST_LINES}, each with line_id, item_id and quantity.`);
    const p = await priced(lines, typeof b.currency === 'string' ? b.currency : null);
    if (p === 'unavailable') return refuse(503, 'unavailable', 'Prices cannot be read now.');
    const codes = Array.isArray(b.discount_codes) ? b.discount_codes.filter((c): c is string => typeof c === 'string').slice(0, 10) : [];
    return reply(200, {
      currency: p.currency,
      lines: p.lines.map((l) => ({ line_id: l.line_id, item_id: l.item_id, title: l.title, unit_price_minor: l.unitPriceMinor, quantity: l.quantity, available: l.available, requires_shipping: false })),
      unknown_items: p.unknown, fulfilment: null, discounts: codes.map((code) => ({ code: code.slice(0, 60), applied: false, reason: 'not_applicable' })), tax_minor: 0,
    });
  }

  async function search(b: Json): Promise<Response> {
    // Lookup by id only: a price action prices an item it is told about; it cannot search.
    const ids = Array.isArray(b.ids) ? b.ids.filter((i): i is string => typeof i === 'string').slice(0, 50) : [];
    const p = await priced(ids.map((id, n) => ({ line_id: String(n), item_id: id, quantity: 1 })), null);
    if (p === 'unavailable') return refuse(503, 'unavailable', 'Prices cannot be read now.');
    return reply(200, { items: p.lines.map((l) => ({ id: l.item_id, title: l.title, price_minor: l.unitPriceMinor, currency: l.currency, available: l.available, requires_shipping: false })) });
  }

  /** Who an order is asked for: the customer's permission (its issuer and id, whichever of its tokens came), or 'gateway' for none. */
  const askedFor = (grantToken: string | null): string => {
    if (grantToken === null) return 'gateway';
    let of: unknown[];
    try { const p = JSON.parse(Buffer.from(grantToken.split('.')[1]!, 'base64url').toString('utf8')) as Json; of = [p.iss, p.jti]; } catch { of = [grantToken]; }
    return createHash('sha256').update(JSON.stringify(of)).digest('base64url');
  };
  type Quoted = { by: string; currency: string; lines: Array<Pick<Line & HostedPrice, 'item_id' | 'quantity' | 'title' | 'unitPriceMinor'>> };
  /**
   * What an order was asked with the first time its key came (the lines, their prices and who it was for, as a hash; nothing about the buyer), kept before the
   * order action is asked. The same key asks for the same thing with it, whatever the prices say by then. Null: this key never reached the order action.
   */
  async function asked(idem: string, first: Quoted | null): Promise<Quoted | null> {
    const at = `${scope}|asked|${createHash('sha256').update(idem).digest('hex')}`, probe = '{"probe":true}', mine = first && JSON.stringify(first);
    for (let i = 0; i < 20; i += 1) {
      const was = await o.store.claim(at, mine ?? probe, mine ? ORDER_SECONDS : 1);
      if (was !== null && was !== probe) return JSON.parse(was) as Quoted;
      if (!mine) { if (was === null) await o.store.swap(at, probe, null, 0).catch(() => false); return null; }
      if (was === null || (await o.store.swap(at, probe, mine, ORDER_SECONDS))) return first;
    }
    throw new Error('The order could not be kept.');
  }

  const turnedAway = (reason: string, message: string): Response => refuse(409, reason === 'price_changed' ? 'price_changed' : refusalCode(reason) ?? 'rejected', message.slice(0, 300), refusalCode(reason) ? { scope: `action:${order!.name}`, ...where } : {});

  async function place(b: Json): Promise<Response> {
    const lines = linesOf(b);
    const idem = typeof b.idempotency_key === 'string' && /^[\x21-\x7e]{8,255}$/.test(b.idempotency_key) ? b.idempotency_key : null;
    const checkoutId = typeof b.checkout_id === 'string' && b.checkout_id.length >= 1 && b.checkout_id.length <= 120 ? b.checkout_id : null;
    const pay = isObj(b.payment) ? b.payment : null;
    const by = broughtBy(b);
    // HereWide's gateway has asked the owner's rules about this order already. Its number goes back to HereWide, which confirms it: one order is one decision.
    const gatewayDecisionId = typeof b.decision_id === 'string' && /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(b.decision_id) ? b.decision_id : null;
    if (by === 'bad') return refuse(400, 'bad_request', 'customer_grant and agent are not what HereWide sends. Nothing new was placed by this call.');
    if (!lines || !idem || !checkoutId || !pay || !Number.isSafeInteger(b.expected_total_minor)) return refuse(400, 'bad_request', 'lines, checkout_id, idempotency_key, payment and expected_total_minor are required.');
    // Payment: HereWide's provider has decided already. Only its sandbox provider, authorised for exactly this total, is taken; no credential is read here.
    if (pay.handler_id !== SANDBOX_HANDLER || pay.provider !== 'sandbox') return refuse(402, 'payment_failed', 'This business accepts HereWide\'s sandbox handler only: real payments are not supported. Nothing new was placed by this call.');
    if (pay.status !== 'authorised') return refuse(402, 'payment_failed', 'The payment was not authorised by HereWide. Nothing new was placed by this call.');
    if (typeof pay.reference !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(pay.reference) || pay.amount_minor !== b.expected_total_minor || (typeof b.currency === 'string' && pay.currency !== b.currency)) return refuse(402, 'payment_failed', 'The payment does not match this order. Nothing new was placed by this call.');
    const p = await priced(lines, typeof b.currency === 'string' ? b.currency : null);
    const total = b.expected_total_minor as number;
    const no: [status: number, code: string, first: string, again: string] | null = p === 'unavailable' ? [503, 'unavailable', 'Prices cannot be read now; nothing was placed.', 'Prices cannot be read now.']
      : p.unknown.length || p.lines.some((l) => !l.available) ? [409, 'out_of_stock', 'An item is no longer available.', 'An item is no longer available.']
        : p.lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0) !== total ? [409, 'price_changed', 'The price has changed; nothing was placed.', 'The price has changed.'] : null;
    // The prices say no, and this key came before: its order may stand, so what it led to is looked up first. Until 25 December 2026 the repeat of an order
    // that had been placed was told "nothing was placed" (found by an independent reader).
    const forWhom = askedFor(by ? by.grantToken : null);
    const now: Quoted | null = no || p === 'unavailable' ? null : { by: forWhom, currency: p.currency, lines: p.lines.map((l) => ({ item_id: l.item_id, quantity: l.quantity, title: l.title, unitPriceMinor: l.unitPriceMinor })) };
    // A caller the order action would not take (no permission where one is needed, or one that is no good) is not written down: HereWide sends the same key
    // again once the customer has given a good one.
    const as = by ? { ...by.caller, grantToken: by.grantToken, keyHost: by.keyHost } : caller;
    const may = now ? await actions.mayCall(order!.name, as, { amountMinor: total, currency: now.currency }) : null;
    const barred = may && !may.ok && may.status === 'refused' ? may : null;
    const before = await asked(idem, barred ? null : now);
    if (!before) return barred ? turnedAway(barred.reason, barred.message) : refuse(no![0], no![1], no![2]);
    // The order action takes the same key from another caller for another request. Until 25 December 2026 that was a second booking (found by the reader of the
    // first corrections).
    if (before.by !== forWhom) return refuse(409, 'rejected', 'This key was sent before for another caller, and that may have placed an order. Nothing new was placed by this call. A new order needs a new key.');
    const sum = (q: Quoted) => q.lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0);
    const same = JSON.stringify(before.lines.map((l) => [l.item_id, l.quantity])) === JSON.stringify(lines.map((l) => [l.item_id, l.quantity]));
    if (no && !same) return refuse(no[0], no[1], `${no[3]} Nothing new was placed by this call.`);
    const quoted = now && !(same && sum(before) === total) ? now : before;
    const buyer = isObj(b.buyer) ? Object.fromEntries(['email', 'first_name', 'last_name', 'phone_number'].filter((k) => typeof (b.buyer as Json)[k] === 'string').map((k) => [k, String((b.buyer as Json)[k]).slice(0, 200)])) as HostedOrder['buyer'] : null;
    let input: unknown;
    try { input = await o.order.input({ checkoutId, currency: quoted.currency, totalMinor: sum(quoted), lines: quoted.lines.map((l) => ({ id: l.item_id, quantity: l.quantity, title: l.title, unitPriceMinor: l.unitPriceMinor })), buyer }); } catch (e) {
      return refuse(409, 'rejected', e instanceof NotDone ? e.message.slice(0, 300) : 'This business cannot take this order.');
    }
    const payment: Payment & { provider: 'sandbox'; reference: string; status: 'authorised'; amountMinor: number; currency: string; sandbox: true } = { handlerId: SANDBOX_HANDLER, instrumentId: 'sandbox', type: 'sandbox', token: null, credentialType: null, provider: 'sandbox', reference: pay.reference as string, status: 'authorised', amountMinor: total, currency: quoted.currency, sandbox: true };
    // HereWide's key is the same for every try of one checkout version, so a retry after a timeout is this same order, never a second one.
    // Where the prices say no it is only looked up: an earlier try is answered before any total is compared, and no order can cost less than nothing.
    const out = await actions.call(order!.name, input, { ...as, idempotencyKey: `herewide:${idem}`, expect: { amountMinor: no ? -1 : total, currency: quoted.currency }, payment, gatewayDecisionId });
    if (no && (out.status === 'failed' || (out.status === 'refused' && out.reason === 'price_changed'))) return refuse(no[0], no[1], `${no[3]} Nothing new was placed by this call.`);
    switch (out.status) {
      case 'done': {
        const id = (out.reference ?? `hw_${createHash('sha256').update(idem).digest('hex').slice(0, 24)}`).slice(0, 120);
        await o.store.claim(`${scope}|order|${id}`, JSON.stringify({ status: 'confirmed' }), ORDER_SECONDS).catch(() => null);
        let url: string | undefined;
        // The order stands: a page address that is not there at once (async) is left out, never waited for.
        try { const page: unknown = o.orderUrl?.(id); quiet(page); url = page ? new URL(page as string).href : undefined; } catch { url = undefined; }
        return reply(201, { order_id: id, ...(url ? { permalink_url: url } : {}) });
      }
      case 'refused': return turnedAway(out.reason, out.message);
      case 'waiting': return refuse(409, 'rejected', 'The business must approve this order first. Nothing was placed yet.');
      case 'invalid': case 'failed': return refuse(409, 'rejected', out.message.slice(0, 300));
      // Not certain either way: HereWide counts it as unknown and may only try this same order again (same key).
      case 'unknown': case 'unavailable': return refuse(503, 'unavailable', 'Not certain whether the order was placed; retry with the same key.');
    }
  }

  async function status(id: string): Promise<Response> {
    let was: string | null = null;
    try { was = await o.store.claim(`${scope}|order|${id}`, '{"probe":true}', 1); } catch { return refuse(503, 'unavailable', 'Orders cannot be read now.'); }
    if (was === null || was === '{"probe":true}') { if (was === null) await o.store.swap(`${scope}|order|${id}`, '{"probe":true}', null, 0).catch(() => false); return refuse(404, 'not_found', 'No such order.'); }
    return reply(200, { order_id: id, status: 'confirmed', events: [] });
  }

  const handler: Handler = async (r) => {
    let url: URL;
    try { url = new URL(r.url); } catch { return refuse(400, 'bad_request', 'Bad address.'); }
    // Awaited in here, so that nothing your own code throws (a schema, for one), and no body that breaks off, leaves this handler as a rejection.
    try {
      const raw = r.method === 'GET' ? new Uint8Array(0) : await readRaw(r);
      if (raw === null) return refuse(413, 'too_large', 'The request is too large.');
      const denied = await verify(r, raw, url.pathname + url.search);
      if (denied) return denied;
      const tail = noEndSlash(url.pathname);
      if (r.method === 'GET' && tail.endsWith('/health')) return reply(200, { ok: true, contract: MERCHANT_CONTRACT_VERSION });
      const orderId = /\/orders\/([^/]{1,120})$/.exec(tail)?.[1];
      if (r.method === 'GET' && orderId) return await status(decodeURIComponent(orderId));
      if (r.method !== 'POST') return refuse(404, 'not_found', 'Unknown operation.');
      let b: unknown;
      try { b = JSON.parse(Buffer.from(raw).toString('utf8')); } catch { return refuse(400, 'bad_request', 'Send JSON.'); }
      if (!isObj(b)) return refuse(400, 'bad_request', 'Send a JSON object.');
      if (tail.endsWith('/catalogue/search')) return await search(b);
      if (tail.endsWith('/quote')) return await quote(b);
      if (tail.endsWith('/orders')) return await place(b);
      if (tail.endsWith('/authority')) return await authority(b);
      return refuse(404, 'not_found', 'Unknown operation.');
    } catch {
      return refuse(503, 'unavailable', 'Something failed here; if this was an order, retry with the same key.');
    }
  };
  return { handler };
}
