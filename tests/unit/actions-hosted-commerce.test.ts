/**
 * hostedCommerce: a business's own price and order actions, reached by HereWide over the merchant contract (actfor-merchant-v1), signed as the contract
 * describes. Sandbox only: the platform's token never reaches the order action.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createActions, hostedCommerce, memoryStore, NotDone, type HostedCommerceOptions, type Payment } from '../../src/actions/index';
import { createHash, createHmac, randomBytes } from 'node:crypto';

/** The merchant contract's signature (actfor-merchant-v1), written out from its description in docs/actions.md, so this test needs nothing private. */
const newContractSecret = () => `amc_${randomBytes(32).toString('base64url')}`;
function signContractRequest(secret: string, merchant: string, method: string, pathAndQuery: string, raw: string, now = Math.floor(Date.now() / 1000)): Record<string, string> {
  const nonce = randomBytes(18).toString('base64url');
  const canonical = ['actfor-merchant-v1', now, nonce, method.toUpperCase(), pathAndQuery, createHash('sha256').update(raw, 'utf8').digest('hex')].join('\n');
  return { 'ActFor-Merchant': merchant, 'ActFor-Timestamp': String(now), 'ActFor-Nonce': nonce, 'ActFor-Signature': `v1=${createHmac('sha256', secret).update(canonical, 'utf8').digest('hex')}` };
}

const BASE = 'https://inn.example/herewide/v1';
const PRICES: Record<string, number> = { sea: 14_000, garden: 9_000 };

function setup(o: Partial<HostedCommerceOptions> = {}) {
  const secret = newContractSecret();
  const store = memoryStore();
  const actions = createActions({ standalone: true });
  const runs: Array<{ input: unknown; payment: Payment | null; key: string }> = [];
  let sold = 0;
  actions.define({ name: 'room_price', description: 'Price of a room', risk: 'read', access: 'public', input: { type: 'object', required: ['room'], properties: { room: { type: 'string' } } }, run: (i: { room: string }) => (PRICES[i.room] === undefined ? { result: null } : { result: { name: `${i.room} room`, price: PRICES[i.room] } }) });
  actions.define({
    name: 'book_room', description: 'Book rooms', risk: 'purchase', access: 'verified-agent',
    input: { type: 'object', required: ['rooms'], properties: { rooms: { type: 'array', items: { type: 'string' } }, email: { type: 'string' } } },
    terms: (i: unknown) => ({ amountMinor: (i as { rooms: string[] }).rooms.reduce((s, r) => s + (PRICES[r] ?? 0), 0), currency: 'GBP' }),
    run: (i: unknown, ctx) => { runs.push({ input: i, payment: ctx.payment, key: ctx.idempotencyKey }); sold += 1; return { reference: `B-${1000 + sold}` }; },
  });
  const hosted = hostedCommerce(actions, {
    sandbox: true, secret, store, merchant: 'harbour-inn',
    price: { action: 'room_price', input: (item) => ({ room: item.id }), read: (r) => (r ? { title: (r as { name: string }).name, unitPriceMinor: (r as { price: number }).price, currency: 'GBP' } : null) },
    order: { action: 'book_room', input: (ord) => { if (ord.lines.some((l) => l.quantity !== 1)) throw new NotDone('One night per room.'); return { rooms: ord.lines.map((l) => l.id), ...(ord.buyer?.email ? { email: ord.buyer.email } : {}) }; } },
    orderUrl: (ref) => `https://inn.example/bookings/${ref}`,
    ...o,
  });
  async function send(method: 'GET' | 'POST', path: string, body?: unknown, opts: { secret?: string; merchant?: string; now?: number; headers?: Record<string, string> } = {}) {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const url = new URL(BASE + path);
    const headers = opts.headers ?? signContractRequest(opts.secret ?? secret, opts.merchant ?? 'harbour-inn', method, url.pathname + url.search, raw, opts.now);
    const res = await hosted.handler(new Request(url, { method, headers: { ...headers, ...(raw ? { 'content-type': 'application/json' } : {}) }, ...(raw ? { body: raw } : {}) }));
    return { status: res.status, json: JSON.parse(await res.text()) };
  }
  return { secret, store, actions, hosted, runs, send };
}
/** The payment as HereWide's gateway now sends it (merchant contract v1, ContractPayment): already decided by HereWide's sandbox provider, a reference and no credential. */
const PAID = { handler_id: 'actfor_sandbox', type: 'card', token: 'success_token', provider: 'sandbox', reference: 'hwpay_sbx_AbCdEfGhIjKlMnOpQrStUvWx', status: 'authorised', amount_minor: 23_000, currency: 'GBP' };
const lines = (...rooms: string[]) => rooms.map((r, n) => ({ line_id: `l${n}`, item_id: r, quantity: 1 }));
const orderBody = (o: Record<string, unknown> = {}) => ({ currency: 'GBP', lines: lines('sea', 'garden'), destination: null, selected_option_id: null, discount_codes: [], checkout_id: 'cs_test', idempotency_key: 'cs_test:3', buyer: { email: 'guest@example.test' }, payment: PAID, expected_total_minor: 23_000, ...o });

const env = process.env.NODE_ENV;
afterEach(() => { process.env.NODE_ENV = env; });

describe('hostedCommerce: off by default', () => {
  it('refuses to start without sandbox: true, in production, without HereWide\'s secret, or with actions of the wrong risk', () => {
    const s = setup();
    const base = { secret: s.secret, store: s.store, price: { action: 'room_price', input: () => ({}), read: () => null }, order: { action: 'book_room', input: () => ({}) } };
    expect(() => hostedCommerce(s.actions, { ...base } as never)).toThrow(/sandbox: true/);
    expect(() => hostedCommerce(s.actions, { ...base, sandbox: 'yes' } as never)).toThrow(/sandbox: true/);
    expect(() => hostedCommerce(s.actions, { ...base, sandbox: true, secret: 'short' })).toThrow(/secret/);
    expect(() => hostedCommerce(s.actions, { ...base, sandbox: true, order: { action: 'room_price', input: () => ({}) } })).toThrow(/risk 'purchase'/);
    process.env.NODE_ENV = 'production';
    expect(() => hostedCommerce(s.actions, { ...base, sandbox: true })).toThrow(/production/);
  });
});

describe('hostedCommerce: only HereWide, only once', () => {
  it('answers a request signed as the contract describes', async () => {
    const s = setup();
    expect(await s.send('GET', '/health')).toEqual({ status: 200, json: { ok: true, contract: 'actfor-merchant-v1' } });
  });
  it('refuses a wrong secret, a stale timestamp, a replayed nonce, another merchant and an unsigned request, before doing anything', async () => {
    const s = setup();
    expect((await s.send('POST', '/orders', orderBody(), { secret: newContractSecret() })).json.error.code).toBe('signature_invalid');
    expect((await s.send('POST', '/orders', orderBody(), { now: Math.floor(Date.now() / 1000) - 301 })).json.error.code).toBe('stale');
    expect((await s.send('POST', '/orders', orderBody(), { merchant: 'other-inn' })).json.error.code).toBe('signature_invalid');
    expect((await s.send('POST', '/orders', orderBody(), { headers: {} })).status).toBe(401);
    const raw = JSON.stringify({ lines: lines('sea') });
    const h = signContractRequest(s.secret, 'harbour-inn', 'POST', '/herewide/v1/quote', raw);
    const once = await s.hosted.handler(new Request(`${BASE}/quote`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: raw }));
    expect(once.status).toBe(200);
    const again = await s.hosted.handler(new Request(`${BASE}/quote`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: raw }));
    expect(again.status).toBe(401);
    expect((await again.json()).error.code).toBe('replayed');
    // A body changed under a good signature.
    const tampered = await s.hosted.handler(new Request(`${BASE}/quote`, { method: 'POST', headers: { ...signContractRequest(s.secret, 'harbour-inn', 'POST', '/herewide/v1/quote', raw), 'content-type': 'application/json' }, body: JSON.stringify({ lines: lines('garden') }) }));
    expect(tampered.status).toBe(401);
    expect(s.runs).toHaveLength(0);
  });
});

describe('hostedCommerce: price and order through the business\'s own actions', () => {
  it('quotes with the price action and looks items up by id', async () => {
    const s = setup();
    const q = await s.send('POST', '/quote', { currency: 'GBP', lines: [...lines('sea'), { line_id: 'x', item_id: 'attic', quantity: 1 }], discount_codes: ['TEN'] });
    expect(q.status).toBe(200);
    expect(q.json).toMatchObject({ currency: 'GBP', lines: [{ line_id: 'l0', item_id: 'sea', unit_price_minor: 14_000, quantity: 1, available: true }], unknown_items: ['attic'], fulfilment: null, discounts: [{ code: 'TEN', applied: false }], tax_minor: 0 });
    const found = await s.send('POST', '/catalogue/search', { ids: ['garden', 'attic'], limit: 2 });
    expect(found.json.items).toEqual([{ id: 'garden', title: 'garden room', price_minor: 9_000, currency: 'GBP', available: true, requires_shipping: false }]);
  });
  it('places one order per HereWide key; the order action gets HereWide\'s payment reference, never a token', async () => {
    const s = setup();
    const first = await s.send('POST', '/orders', orderBody());
    expect(first).toEqual({ status: 201, json: { order_id: 'B-1001', permalink_url: 'https://inn.example/bookings/B-1001' } });
    const retry = await s.send('POST', '/orders', orderBody());
    expect(retry.json.order_id).toBe('B-1001');
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.payment).toEqual({ handlerId: 'actfor_sandbox', instrumentId: 'sandbox', type: 'sandbox', token: null, credentialType: null, provider: 'sandbox', reference: PAID.reference, status: 'authorised', amountMinor: 23_000, currency: 'GBP', sandbox: true });
    expect(JSON.stringify(s.runs)).not.toContain('success_token');
    expect(s.runs[0]!.input).toEqual({ rooms: ['sea', 'garden'], email: 'guest@example.test' });
    expect((await s.send('GET', '/orders/B-1001')).json).toEqual({ order_id: 'B-1001', status: 'confirmed', events: [] });
    expect((await s.send('GET', '/orders/B-9999')).status).toBe(404);
  });
  it('refuses, and places nothing, for a real provider, another handler, a payment not authorised or not for this order, a changed total, an unknown item or an order the business cannot take', async () => {
    const s = setup();
    const err = async (b: unknown) => { const r = await s.send('POST', '/orders', b); return [r.status, r.json.error?.code, r.json.error?.message ?? ''] as const; };
    expect(await err(orderBody({ payment: { ...PAID, handler_id: 'com.stripe.spt', provider: 'stripe', token: null } }))).toEqual([402, 'payment_failed', expect.stringMatching(/real payments are not supported/)]);
    expect(await err(orderBody({ payment: { ...PAID, provider: 'stripe' } }))).toEqual([402, 'payment_failed', expect.stringMatching(/sandbox handler only/)]);
    expect(await err(orderBody({ payment: { ...PAID, status: 'declined' } }))).toEqual([402, 'payment_failed', expect.stringMatching(/not authorised/)]);
    // The old shape (a token and nothing decided) is no longer enough: the sandbox constant alone never places an order.
    expect(await err(orderBody({ payment: { handler_id: 'actfor_sandbox', type: 'card', token: 'success_token' } }))).toEqual([402, 'payment_failed', expect.any(String)]);
    expect(await err(orderBody({ payment: { ...PAID, amount_minor: 1 } }))).toEqual([402, 'payment_failed', expect.stringMatching(/does not match/)]);
    expect(await err(orderBody({ payment: { ...PAID, currency: 'EUR' } }))).toEqual([402, 'payment_failed', expect.stringMatching(/does not match/)]);
    expect(await err(orderBody({ payment: { ...PAID, reference: '' } }))).toEqual([402, 'payment_failed', expect.stringMatching(/does not match/)]);
    expect(await err(orderBody({ expected_total_minor: 1, payment: { ...PAID, amount_minor: 1 } }))).toEqual([409, 'price_changed', expect.any(String)]);
    expect((await err(orderBody({ lines: lines('sea', 'attic') })))[1]).toBe('out_of_stock');
    expect(await err(orderBody({ lines: [{ line_id: 'a', item_id: 'sea', quantity: 2 }], expected_total_minor: 28_000, payment: { ...PAID, amount_minor: 28_000 } }))).toEqual([409, 'rejected', 'One night per room.']);
    expect((await err({ lines: lines('sea') }))[0]).toBe(400);
    expect(s.runs).toHaveLength(0);
  });
});
