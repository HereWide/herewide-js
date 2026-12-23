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
 * Status: implemented, locally tested (unit tests, and an integration test through the hosted ACP gateway on a test database). Not provider-tested. Real payments are
 * NOT supported: they need a payment taken by HereWide on the business's own payment account first, and a provider's approval.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NotDone, type Actions, type Outcome, type Payment } from './index';
import type { Store } from './store';
import { noEndSlash } from './paths';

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
  /** Where the buyer sees an order, on your own website. */
  orderUrl?: (reference: string) => string;
  /** Prefix of the scope in the store. Default 'herewide'. */
  scope?: string;
}

const canonical = (ts: string, nonce: string, method: string, pathAndQuery: string, raw: Uint8Array) =>
  `${MERCHANT_CONTRACT_VERSION}\n${ts}\n${nonce}\n${method.toUpperCase()}\n${pathAndQuery}\n${createHash('sha256').update(raw).digest('hex')}`;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const refuse = (status: number, code: string, message: string) => reply(status, { error: { code, message } });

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
    if (a.access === 'signed-in') throw new Error(`hostedCommerce: ${a.name} is only for signed-in people; nobody is signed in on a gateway call.`);
  }
  if (typeof o.price.input !== 'function' || typeof o.price.read !== 'function' || typeof o.order.input !== 'function') throw new Error('hostedCommerce: price.input, price.read and order.input are functions.');
  const key = Buffer.from(o.secret, 'utf8');
  const scope = `${o.scope ?? 'herewide'}|hosted`;
  // HereWide's gateway, proven by the signature. The agent platform behind it was checked (and its rules applied) by HereWide; the contract does not carry it.
  const caller = { via: 'rest' as const, agent: 'herewide-gateway', identity: 'verified' as const, user: null };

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
    try { fresh = await o.store.claim(`${scope}|nonce|${nonce}`, '1', NONCE_SECONDS); } catch { return refuse(503, 'unavailable', 'The nonce store is unavailable; nothing was done.'); }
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
      try { asked = o.price.input({ id: l.item_id, quantity: l.quantity }); } catch { unknown.push(l.item_id); continue; }
      const out: Outcome = await actions.call(price!.name, asked, caller);
      if (out.status === 'unavailable') return 'unavailable';
      if (out.status !== 'done') { unknown.push(l.item_id); continue; }
      let p: HostedPrice | null = null;
      try { p = o.price.read(out.result); } catch { p = null; }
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

  async function place(b: Json): Promise<Response> {
    const lines = linesOf(b);
    const idem = typeof b.idempotency_key === 'string' && /^[\x21-\x7e]{8,255}$/.test(b.idempotency_key) ? b.idempotency_key : null;
    const checkoutId = typeof b.checkout_id === 'string' && b.checkout_id.length >= 1 && b.checkout_id.length <= 120 ? b.checkout_id : null;
    const pay = isObj(b.payment) ? b.payment : null;
    if (!lines || !idem || !checkoutId || !pay || !Number.isSafeInteger(b.expected_total_minor)) return refuse(400, 'bad_request', 'lines, checkout_id, idempotency_key, payment and expected_total_minor are required.');
    // Payment: HereWide's provider has decided already. Only its sandbox provider, authorised for exactly this total, is taken; no credential is read here.
    if (pay.handler_id !== SANDBOX_HANDLER || pay.provider !== 'sandbox') return refuse(402, 'payment_failed', 'This business accepts HereWide\'s sandbox handler only: real payments are not supported. Nothing was placed.');
    if (pay.status !== 'authorised') return refuse(402, 'payment_failed', 'The payment was not authorised by HereWide. Nothing was placed.');
    if (typeof pay.reference !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(pay.reference) || pay.amount_minor !== b.expected_total_minor || (typeof b.currency === 'string' && pay.currency !== b.currency)) return refuse(402, 'payment_failed', 'The payment does not match this order. Nothing was placed.');
    const p = await priced(lines, typeof b.currency === 'string' ? b.currency : null);
    if (p === 'unavailable') return refuse(503, 'unavailable', 'Prices cannot be read now; nothing was placed.');
    if (p.unknown.length || p.lines.some((l) => !l.available)) return refuse(409, 'out_of_stock', 'An item is no longer available.');
    const total = p.lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0);
    if (total !== b.expected_total_minor) return refuse(409, 'price_changed', 'The price has changed; nothing was placed.');
    const buyer = isObj(b.buyer) ? Object.fromEntries(['email', 'first_name', 'last_name', 'phone_number'].filter((k) => typeof (b.buyer as Json)[k] === 'string').map((k) => [k, String((b.buyer as Json)[k]).slice(0, 200)])) as HostedOrder['buyer'] : null;
    let asked: unknown;
    try { asked = o.order.input({ checkoutId, currency: p.currency, totalMinor: total, lines: p.lines.map((l) => ({ id: l.item_id, quantity: l.quantity, title: l.title, unitPriceMinor: l.unitPriceMinor })), buyer }); } catch (e) {
      return refuse(409, 'rejected', e instanceof NotDone ? e.message.slice(0, 300) : 'This business cannot take this order.');
    }
    const payment: Payment & { provider: 'sandbox'; reference: string; status: 'authorised'; amountMinor: number; currency: string; sandbox: true } = { handlerId: SANDBOX_HANDLER, instrumentId: 'sandbox', type: 'sandbox', token: null, credentialType: null, provider: 'sandbox', reference: pay.reference as string, status: 'authorised', amountMinor: total, currency: p.currency, sandbox: true };
    // HereWide's key is the same for every try of one checkout version, so a retry after a timeout is this same order, never a second one.
    const out = await actions.call(order!.name, asked, { ...caller, idempotencyKey: `herewide:${idem}`, expect: { amountMinor: total, currency: p.currency }, payment });
    switch (out.status) {
      case 'done': {
        const id = (out.reference ?? `hw_${createHash('sha256').update(idem).digest('hex').slice(0, 24)}`).slice(0, 120);
        await o.store.claim(`${scope}|order|${id}`, JSON.stringify({ status: 'confirmed' }), ORDER_SECONDS).catch(() => null);
        let url: string | undefined;
        try { url = o.orderUrl ? new URL(o.orderUrl(id)).href : undefined; } catch { url = undefined; }
        return reply(201, { order_id: id, ...(url ? { permalink_url: url } : {}) });
      }
      case 'refused': return refuse(409, out.reason === 'price_changed' ? 'price_changed' : 'rejected', out.message.slice(0, 300));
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
    const raw = r.method === 'GET' ? new Uint8Array(0) : await readRaw(r);
    if (raw === null) return refuse(413, 'too_large', 'The request is too large.');
    const denied = await verify(r, raw, url.pathname + url.search);
    if (denied) return denied;
    const tail = noEndSlash(url.pathname);
    try {
      if (r.method === 'GET' && tail.endsWith('/health')) return reply(200, { ok: true, contract: MERCHANT_CONTRACT_VERSION });
      const orderId = /\/orders\/([^/]{1,120})$/.exec(tail)?.[1];
      if (r.method === 'GET' && orderId) return status(decodeURIComponent(orderId));
      if (r.method !== 'POST') return refuse(404, 'not_found', 'Unknown operation.');
      let b: unknown;
      try { b = JSON.parse(Buffer.from(raw).toString('utf8')); } catch { return refuse(400, 'bad_request', 'Send JSON.'); }
      if (!isObj(b)) return refuse(400, 'bad_request', 'Send a JSON object.');
      if (tail.endsWith('/catalogue/search')) return search(b);
      if (tail.endsWith('/quote')) return quote(b);
      if (tail.endsWith('/orders')) return place(b);
      return refuse(404, 'not_found', 'Unknown operation.');
    } catch {
      return refuse(503, 'unavailable', 'Something failed here; if this was an order, retry with the same key.');
    }
  };
  return { handler };
}
