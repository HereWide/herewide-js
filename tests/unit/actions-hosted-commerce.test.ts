/**
 * hostedCommerce: a business's own price and order actions, reached by HereWide over the merchant contract (actfor-merchant-v1), signed as the contract
 * describes. Sandbox only: the platform's token never reaches the order action.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createActions, grantKey, hostedCommerce, memoryStore, NotDone, type HostedCommerceOptions, type Payment } from '../../src/actions/index';
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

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

/** What the prices say now never hides an order that stands. */
describe('hostedCommerce: the repeat of an order', () => {
  function inn(o: { input?: unknown } = {}) {
    const secret = newContractSecret(); const store = memoryStore(); const now = { price: 5_000, sold: false, title: 'Sea room', closed: false, cut: false, no: false }; const booked: unknown[] = [];
    const actions = createActions({ standalone: true, store, onError: () => undefined, policy: (q) => { if (now.closed) throw new Error('rules away'); return now.no && q.risk === 'purchase' ? { refuse: 'Not today.' } : 'allow'; } });
    actions.define({ name: 'price', description: 'Price', risk: 'read', access: 'public', input: { type: 'object', properties: {} }, run: () => ({ result: { ...now } }) });
    actions.define({ name: 'book', description: 'Book', risk: 'purchase', access: 'public', input: (o.input ?? { type: 'object', properties: { title: { type: 'string' }, each: { type: 'integer' } } }) as never, terms: () => ({ amountMinor: now.price, currency: 'GBP' }), run: (i: unknown) => { booked.push(i); if (now.cut) throw new Error('timeout'); return { reference: `B-${booked.length}` }; } });
    const hosted = hostedCommerce(actions, { sandbox: true, secret, store, price: { action: 'price', input: () => ({}), read: (r) => { const q = r as typeof now; return { title: q.title, unitPriceMinor: q.price, currency: 'GBP', available: !q.sold }; } }, order: { action: 'book', input: (x) => ({ title: x.lines[0]!.title, each: x.lines[0]!.unitPriceMinor }) } });
    const place = async (key = 'cs_test:1', total = 5_000) => {
      const raw = JSON.stringify(orderBody({ lines: lines('sea'), idempotency_key: key, expected_total_minor: total, payment: { ...PAID, amount_minor: total } }));
      const res = await hosted.handler(new Request(`${BASE}/orders`, { method: 'POST', headers: { ...signContractRequest(secret, 'harbour-inn', 'POST', '/herewide/v1/orders', raw), 'content-type': 'application/json' }, body: raw }));
      return { status: res.status, json: JSON.parse(await res.text()) };
    };
    return { now, booked, place };
  }

  // Found by an independent reader on 25 December 2026: the repeat of an order that stood was told "nothing was placed" once the price had moved, the item had
  // gone or the prices could not be read, and never its number.
  it('gets the first order\'s answer, whatever the price is now', async () => {
    for (const change of [{ price: 6_000 }, { price: 4_000 }, { sold: true }, { closed: true }, { title: 'Sea room, renamed' }]) {
      const s = inn();
      expect(await s.place()).toEqual({ status: 201, json: { order_id: 'B-1' } });
      Object.assign(s.now, change);
      expect(await s.place(), JSON.stringify(change)).toEqual({ status: 201, json: { order_id: 'B-1' } });
      expect(s.booked).toHaveLength(1);
    }
  });
  it('is told that it is not certain where the first try was not, and nothing is placed by the look', async () => {
    const s = inn(); s.now.cut = true;
    expect((await s.place()).status).toBe(503);
    s.now.cut = false; s.now.price = 6_000;
    expect(await s.place()).toMatchObject({ status: 503, json: { error: { message: expect.stringMatching(/Not certain/) } } });
    expect(s.booked).toHaveLength(1);
  });
  it('a key that never got as far, or came to nothing, is still refused for its price, and orders at the price now', async () => {
    const s = inn(); s.now.price = 6_000;
    expect(await s.place()).toMatchObject({ status: 409, json: { error: { code: 'price_changed', message: 'The price has changed; nothing was placed.' } } });
    Object.assign(s.now, { price: 5_000, no: true });
    expect((await s.place()).json.error).toEqual({ code: 'rejected', message: 'Not today.' });
    Object.assign(s.now, { sold: true, no: false });
    expect((await s.place()).json.error).toEqual({ code: 'out_of_stock', message: 'An item is no longer available. Nothing new was placed by this call.' });
    expect(s.booked).toHaveLength(0);
    Object.assign(s.now, { sold: false, price: 6_000 });
    expect((await s.place('cs_test:1', 6_000)).status).toBe(201);
    expect(s.booked).toEqual([{ title: 'Sea room', each: 6_000 }]);
  });
  // Found by an independent reader on 25 December 2026: an order action whose own schema throws made the handler reject instead of answering.
  it('a schema of yours that throws is answered, never thrown', async () => {
    const s = inn({ input: { '~standard': { version: 1, vendor: 'x', validate: () => { throw new Error('schema broke'); }, jsonSchema: { input: () => ({ type: 'object', properties: {} }), output: () => ({ type: 'object' }) } } } });
    expect(await s.place()).toMatchObject({ status: 503, json: { error: { code: 'unavailable', message: expect.stringContaining('retry with the same key') } } });
  });
});

/** Runs a program in a Node process of its own, with nobody listening for unhandled rejections: as in an ordinary server, one of them ends it. */
let bundled: Promise<string> | null = null;
/** The package as one plain file, made once: the process then needs nothing but Node (the public repository has no tsx). Its source is in one of two
 *  places, by the repository the tests run in. */
const packageFile = (): Promise<string> => (bundled ??= (async () => {
  const entry = [resolve('packages/cli/src/actions/index.ts'), resolve('src/actions/index.ts')].find((p) => existsSync(p));
  if (!entry) throw new Error('The package\'s source was not found from here.');
  const outfile = join(mkdtempSync(join(tmpdir(), 'herewide-alone-')), 'lib.mjs');
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
  return pathToFileURL(outfile).href;
})());
const alone = async (program: string, which: string): Promise<{ code: number | null; out: string; err: string }> => {
  const lib = await packageFile();
  return new Promise((done) => {
    execFile(process.execPath, ['--input-type=module', '-e', `const lib = ${JSON.stringify(lib)}, which = ${JSON.stringify(which)};\n${program}`], { cwd: resolve('.'), encoding: 'utf8' }, (e, out, err) => done({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out, err }));
  });
};

describe('hostedCommerce: what fails is answered, and no more is said than is known', () => {
  // Found by the reader of the first corrections, 25 December 2026: the repeat of an order that stood was told "nothing was done" when the store was down.
  it('a store that is down does not say that nothing was done', async () => {
    const store = memoryStore(); let down = false;
    const s = setup({ store: { claim: async (...a) => { if (down) throw new Error('down'); return store.claim(...a); }, swap: async (...a) => { if (down) throw new Error('down'); return store.swap(...a); } } });
    expect((await s.send('POST', '/orders', orderBody())).status).toBe(201);
    down = true;
    expect(await s.send('POST', '/orders', orderBody())).toEqual({ status: 503, json: { error: { code: 'unavailable', message: 'The nonce store is unavailable. Nothing new was done by this call; if this was an order, send it again with the same key.' } } });
    down = false;
    expect((await s.send('POST', '/orders', orderBody())).json.order_id).toBe('B-1001');
    expect(s.runs).toHaveLength(1);
  });

  // Found by the reader of the first corrections, 25 December 2026: a body that broke off was a rejection of the handler, not an answer.
  it('a body that breaks off is answered', async () => {
    const s = setup(); const body = new ReadableStream({ pull(c) { c.error(new Error('client went away')); } });
    const res = await s.hosted.handler(new Request(`${BASE}/orders`, { method: 'POST', body, duplex: 'half' } as RequestInit));
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toContain('retry with the same key');
  });

  const program = `
    const { createActions, hostedCommerce, memoryStore } = await import(lib);
    const { createHash, createHmac, randomBytes } = await import('node:crypto');
    const fail = async () => { throw new Error('async failure of yours'); };
    const at = (name, fine) => (which === name ? fail : fine);
    const booked = [], secret = 'amc_' + randomBytes(32).toString('base64url'), actions = createActions({ standalone: true });
    const room = { type: 'object', required: ['room'], properties: { room: { type: 'string' } } };
    actions.define({ name: 'price', description: 'Price', risk: 'read', access: 'public', input: room, run: (i) => ({ result: { name: i.room } }) });
    actions.define({ name: 'book', description: 'Books', risk: 'purchase', access: 'public', input: room, terms: () => ({ amountMinor: 5000, currency: 'GBP' }), run: () => { booked.push(1); return { reference: 'B-1' }; } });
    const hosted = hostedCommerce(actions, { sandbox: true, secret, store: memoryStore(), price: { action: 'price', input: at('price.input', (i) => ({ room: i.id })), read: at('price.read', (r) => ({ title: r.name, unitPriceMinor: 5000, currency: 'GBP' })) },
      order: { action: 'book', input: at('order.input', (x) => ({ room: x.lines[0].id })) }, orderUrl: at('orderUrl', (r) => 'https://inn.example/b/' + r) });
    const raw = JSON.stringify({ lines: [{ line_id: '1', item_id: 'sea', quantity: 1 }], checkout_id: 'c1', idempotency_key: 'cs_test:1', currency: 'GBP', expected_total_minor: 5000, payment: { handler_id: 'actfor_sandbox', provider: 'sandbox', status: 'authorised', reference: 'sbx_12345678', amount_minor: 5000, currency: 'GBP' } });
    const ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(18).toString('base64url');
    const sig = createHmac('sha256', secret).update(['actfor-merchant-v1', ts, nonce, 'POST', '/hw/orders', createHash('sha256').update(raw).digest('hex')].join(String.fromCharCode(10))).digest('hex');
    const res = await hosted.handler(new Request('https://inn.example/hw/orders', { method: 'POST', body: raw, headers: { 'actfor-timestamp': ts, 'actfor-nonce': nonce, 'actfor-signature': 'v1=' + sig } }));
    const r = await res.json();
    await new Promise((f) => setTimeout(f, 50));
    console.log(JSON.stringify({ up: true, booked: booked.length, status: res.status, code: r.error?.code ?? null, order: r.order_id ?? null, page: r.permalink_url ?? null }));
  `;
  // Found by the reader of the first corrections, 25 December 2026: each of these ended the whole server process, orderUrl after the booking was made.
  it.each([
    ['nothing', { booked: 1, status: 201, order: 'B-1', page: 'https://inn.example/b/B-1' }],
    ['price.input', { booked: 0, status: 409, code: 'out_of_stock' }],
    ['price.read', { booked: 0, status: 409, code: 'out_of_stock' }],
    ['order.input', { booked: 0, status: 409, code: 'rejected' }],
    ['orderUrl', { booked: 1, status: 201, order: 'B-1', page: null }],
  ])('a function of yours that is async and fails is answered, and the server stays up: %s', async (which, answer) => {
    const r = await alone(program, which);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ up: true, ...answer });
  }, 60_000);
});

/** A customer's own permission, forwarded by HereWide: this business's own grants decide. */
describe('hostedCommerce: a customer\'s permission', () => {
  type Guest = { id: string };
  const SHOPPER = { name: 'shopper.example', proof: 'key' as const };
  function inn(o: Partial<HostedCommerceOptions> = {}, more: { access?: 'signed-in' | Array<'signed-in' | 'verified-agent'> } = {}) {
    const secret = newContractSecret(); const store = memoryStore(); const now = { cut: false, up: 0 };
    const actions = createActions<Guest>({ standalone: true, store, onError: () => undefined, userId: (u) => u.id, grants: { audience: 'https://inn.example/api/actions', signingKey: grantKey().privateKey, user: (id) => (id === 'ada' ? { id } : null) } });
    const booked: Array<{ user: string | null; via: string; agent: string | null }> = [];
    actions.define({ name: 'room_price', description: 'Price', risk: 'read', access: 'public', input: { type: 'object', required: ['room'], properties: { room: { type: 'string' } } }, run: (i: { room: string }) => ({ result: PRICES[i.room] === undefined ? null : { name: i.room, price: PRICES[i.room]! + now.up } }) });
    actions.define({ name: 'book_room', description: 'Book', risk: 'purchase', access: more.access ?? 'signed-in', input: { type: 'object', required: ['rooms'], properties: { rooms: { type: 'array', items: { type: 'string' } } } },
      terms: (i: unknown) => ({ amountMinor: (i as { rooms: string[] }).rooms.reduce((t, r) => t + (PRICES[r] ?? 0), 0), currency: 'GBP' }), run: (_i, c) => { booked.push({ user: c.user?.id ?? null, via: c.via, agent: c.agent }); if (now.cut) throw new Error('timeout'); return { reference: `B-${booked.length}` }; } });
    const make = () => hostedCommerce(actions as never, { sandbox: true, secret, store, merchant: 'harbour-inn', customers: { issuer: 'https://inn.example/' },
      price: { action: 'room_price', input: (item) => ({ room: item.id }), read: (r) => (r ? { title: (r as { name: string }).name, unitPriceMinor: (r as { price: number }).price, currency: 'GBP' } : null) },
      order: { action: 'book_room', input: (ord) => ({ rooms: ord.lines.map((l) => l.id) }) }, ...o });
    const send = async (path: string, body: unknown, over: Record<string, string> = {}) => {
      const raw = JSON.stringify(body); const url = new URL(BASE + path);
      const res = await make().handler(new Request(url, { method: 'POST', headers: { ...signContractRequest(secret, 'harbour-inn', 'POST', url.pathname, raw), 'content-type': 'application/json', ...over }, body: raw }));
      return { status: res.status, json: JSON.parse(await res.text()) };
    };
    const permit = (more: Record<string, unknown> = {}) => actions.grants.issue({ user: { id: 'ada' }, agent: 'shopper.example', verified: true, actions: ['book_room'], limits: { currency: 'GBP', maxAmountMinor: 25_000 }, expiresIn: 3600, ...more } as never);
    return { make, send, permit, actions, booked, now };
  }
  const WHERE = { scope: 'action:book_room', issuer: 'https://inn.example/', resource_metadata: 'https://inn.example/.well-known/oauth-protected-resource' };

  it('says whether it covers an order, and counts nothing by saying so', async () => {
    const s = inn(); const g = await s.permit({ limits: { currency: 'GBP', maxAmountMinor: 25_000, maxCalls: 1 } });
    const ask = (more: Record<string, unknown> = {}) => s.send('/authority', { customer_grant: g.token, agent: SHOPPER, ...more });
    for (let n = 0; n < 3; n += 1) expect(await ask({ amount_minor: 23_000, currency: 'GBP' })).toEqual({ status: 200, json: { allowed: true } });
    expect(await ask({ amount_minor: 25_001, currency: 'GBP' })).toMatchObject({ json: { allowed: false, error: 'insufficient_scope', ...WHERE } });
    expect(await ask({ amount_minor: 100, currency: 'EUR' })).toMatchObject({ json: { allowed: false, error: 'insufficient_scope' } });
    expect(await ask({ agent: { name: 'other.example', proof: 'key' } })).toMatchObject({ json: { allowed: false, error: 'insufficient_scope' } });
    expect(await ask({ agent: { name: 'shopper.example', proof: null } })).toMatchObject({ json: { allowed: false, error: 'insufficient_scope' } });
    expect((await s.send('/orders', { ...orderBody(), customer_grant: g.token, agent: SHOPPER })).status).toBe(201); // the one call it allows
    await s.actions.grants.revoke(g.id);
    expect(await ask()).toMatchObject({ json: { allowed: false, error: 'invalid_token', ...WHERE } });
  });

  it('places the order for that customer, once, and refuses it when the permission has been used up or withdrawn since', async () => {
    const s = inn(); const g = await s.permit({ limits: { currency: 'GBP', maxAmountMinor: 25_000, maxTotalMinor: 30_000 } });
    const order = (n: number, token = g.token) => s.send('/orders', { ...orderBody({ checkout_id: `cs_${n}`, idempotency_key: `cs_test:${n}` }), customer_grant: token, agent: SHOPPER });
    expect((await order(1)).status).toBe(201); expect((await order(1)).status).toBe(201);
    expect(s.booked).toEqual([{ user: 'ada', via: 'ucp', agent: 'shopper.example' }]);
    expect(await order(2)).toMatchObject({ status: 409, json: { error: { code: 'insufficient_scope' }, ...WHERE } });
    const h = await s.permit(); await s.actions.grants.revoke(h.id);
    expect(await order(3, h.token)).toMatchObject({ status: 409, json: { error: { code: 'identity_required' }, ...WHERE } });
    expect(s.booked).toHaveLength(1);
  });

  it('an order for customers only, without a permission, is refused with where to ask for one', async () => {
    const s = inn();
    expect(await s.send('/orders', orderBody())).toMatchObject({ status: 409, json: { error: { code: 'identity_required' }, ...WHERE } });
    expect(s.booked).toEqual([]);
  });

  // Found by the reader of the first corrections, 25 December 2026: one key, with the customer's permission and without it, was two bookings.
  it('one key is one caller\'s order: for another it is refused, whatever came of the first try and whatever the price is now', async () => {
    const other = { status: 409, json: { error: { code: 'rejected', message: 'This key was sent before for another caller, and that may have placed an order. Nothing new was placed by this call. A new order needs a new key.' } } };
    const open = { access: ['signed-in', 'verified-agent'] as Array<'signed-in' | 'verified-agent'> };
    const own = (g: { token: string }) => ({ ...orderBody(), customer_grant: g.token, agent: SHOPPER });
    // With it, then without it; the order's own caller still gets its number.
    const a = inn({}, open); const g = await a.permit();
    expect((await a.send('/orders', own(g))).json).toEqual({ order_id: 'B-1' });
    expect(await a.send('/orders', orderBody())).toEqual(other);
    expect((await a.send('/orders', own(g))).json).toEqual({ order_id: 'B-1' });
    // The other way round, and under a second permission.
    const b = inn({}, open); const h = await b.permit();
    expect((await b.send('/orders', orderBody())).json).toEqual({ order_id: 'B-1' });
    expect(await b.send('/orders', own(h))).toEqual(other);
    const c = inn({}, open); const one = await c.permit(), two = await c.permit();
    expect((await c.send('/orders', own(one))).status).toBe(201);
    expect(await c.send('/orders', own(two))).toEqual(other);
    // Not certain, then the customer stops the permission, then without it.
    const d = inn({}, open); const k = await d.permit(); d.now.cut = true;
    expect((await d.send('/orders', own(k))).status).toBe(503);
    d.now.cut = false; await d.actions.grants.revoke(k.id);
    expect((await d.send('/orders', own(k))).json.error.code).toBe('identity_required');
    expect(await d.send('/orders', orderBody())).toEqual(other);
    // The price has moved since.
    d.now.up = 100;
    expect(await d.send('/orders', orderBody())).toEqual(other);
    for (const s of [a, b, c, d]) expect(s.booked).toHaveLength(1);
    // Both at one moment.
    const e = inn({}, open); const m = await e.permit();
    const r = await Promise.all([e.send('/orders', own(m)), e.send('/orders', orderBody())]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]); expect(e.booked).toHaveLength(1);
  });

  // HereWide sends the same key again once the customer has given a permission (or a better one): a try that was turned away for want of one keeps no key.
  it('a try without a permission, or with one that is no good, leaves the key to the one the customer then gives', async () => {
    const s = inn(); const stopped = await s.permit(), small = await s.permit({ limits: { currency: 'GBP', maxAmountMinor: 100 } }), good = await s.permit();
    await s.actions.grants.revoke(stopped.id);
    expect(await s.send('/orders', orderBody())).toMatchObject({ status: 409, json: { error: { code: 'identity_required' }, ...WHERE } });
    expect(await s.send('/orders', { ...orderBody(), customer_grant: stopped.token, agent: SHOPPER })).toMatchObject({ status: 409, json: { error: { code: 'identity_required' }, ...WHERE } });
    expect(await s.send('/orders', { ...orderBody(), customer_grant: 'not a token', agent: SHOPPER })).toMatchObject({ status: 409, json: { error: { code: 'identity_required' }, ...WHERE } });
    expect(await s.send('/orders', { ...orderBody(), customer_grant: small.token, agent: SHOPPER })).toMatchObject({ status: 409, json: { error: { code: 'insufficient_scope' }, ...WHERE } });
    expect(s.booked).toHaveLength(0);
    expect((await s.send('/orders', { ...orderBody(), customer_grant: good.token, agent: SHOPPER })).json).toEqual({ order_id: 'B-1' });
  });

  it('something that is not a permission is never taken for none, and an unsigned request is not read at all', async () => {
    const s = inn(); const g = await s.permit();
    for (const bad of [{ customer_grant: 7, agent: SHOPPER }, { customer_grant: g.token }, { customer_grant: g.token, agent: { name: 'Shopper Example', proof: 'key' } }, { customer_grant: g.token, agent: { name: 'shopper.example', proof: 'yes' } }]) {
      expect((await s.send('/orders', { ...orderBody(), ...bad })).status).toBe(400); expect((await s.send('/authority', bad)).status).toBe(400);
    }
    expect((await s.send('/authority', { agent: SHOPPER })).status).toBe(400);
    expect((await s.send('/authority', { customer_grant: g.token, agent: SHOPPER }, { 'actfor-signature': `v1=${'0'.repeat(64)}` })).status).toBe(401);
    expect(s.booked).toEqual([]);
  });

  it('starts with an order for signed-in customers only when it says where they are asked', () => {
    expect(() => inn({ customers: undefined }).make()).toThrow(/customers: \{ issuer \}/);
    expect(() => inn({ customers: { issuer: 'http://inn.example' } }).make()).toThrow(/https/);
    expect(() => inn({ customers: { issuer: 'https://inn.example', metadataUrl: 'javascript:alert(1)' } }).make()).toThrow(/https/);
    expect(() => inn().make()).not.toThrow();
  });
});
