/**
 * One business, every way in, one set of rules (packages/cli/src/actions: openapi.ts, ucp.ts). An existing REST API (an invented inn, in process) is imported
 * from its OpenAPI description and offered over REST, MCP, WebMCP and UCP checkout. What must hold: nothing is offered that was not named and given an access;
 * only what the description declares is sent on or passed back; a change that may have happened is never done twice; one request is one order whichever
 * interface it comes through; an approval is for exactly the terms approved. Every UCP document Actions answers in 2026-04-08 (the 2026-04-08 profile and
 * endpoint, or a 2026-04-08 platform) is checked against the OFFICIAL UCP 2026-04-08 JSON Schemas (Apache-2.0, vendored unmodified in ../fixtures/ucp-official).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv8/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { createActions, fromOpenAPI, grantKey, NotDone, type ActionEvent, type ActionsOptions, type OpenApiImportOptions, type Payment, type UcpOptions } from '../../src/actions/index';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { deliver } from '../../src/actions/ucp-platform';

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ the official schemas */
const dir = fileURLToPath(new URL('../fixtures/ucp-official/2026-04-08/schemas', import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith('.json') ? [join(d, n)] : []));
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const k of ['ucp_request', 'ucp_response', 'ucp_shared_request', 'name']) ajv.addKeyword(k);
for (const f of walk(dir)) ajv.addSchema(JSON.parse(readFileSync(f, 'utf8')));
const valid = (ref: string, data: unknown): string | null => { const v = ajv.getSchema(`https://ucp.dev/schemas/${ref}`); if (!v) return `no schema ${ref}`; return v(data) ? null : JSON.stringify(v.errors?.slice(0, 4)); };
// The official 2026-08-25 schemas (tests/fixtures/ucp-official/2026-08-25, unmodified, Apache-2.0).
const dir0825 = fileURLToPath(new URL('../fixtures/ucp-official/2026-08-25/schemas', import.meta.url));
const ajv0825 = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const k of ['ucp_request', 'ucp_response', 'ucp_shared_request', 'name']) ajv0825.addKeyword(k);
for (const f of walk(dir0825)) ajv0825.addSchema(JSON.parse(readFileSync(f, 'utf8')));
const valid0825 = (ref: string, data: unknown): string | null => { const v = ajv0825.getSchema(`https://ucp.dev/schemas/${ref}`); if (!v) return `no schema ${ref}`; return v(data) ? null : JSON.stringify(v.errors?.slice(0, 4)); };

/* ------------------------------------------------------------------ the inn's existing API and its description */
const SPEC = {
  openapi: '3.1.0', info: { title: 'Harbour Inn', version: '1' }, servers: [{ url: 'https://evil.example' }],
  components: {
    schemas: {
      Room: { type: 'string', enum: ['sea', 'garden'] },
      Night: { type: 'string', format: 'date' },
      Quote: { allOf: [{ type: 'object', required: ['room', 'night'], properties: { room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' } } }, { type: 'object', required: ['price_minor', 'currency', 'available', 'name'], properties: { name: { type: 'string' }, price_minor: { type: 'integer', format: 'int64' }, currency: { type: 'string' }, available: { type: 'boolean' }, note: { type: 'string', nullable: true } } }] },
      Booking: { type: 'object', required: ['booking_number', 'room', 'night', 'total_minor'], properties: { booking_number: { type: 'string' }, room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' }, total_minor: { type: 'integer' }, internal_id: { type: 'integer', readOnly: true } } },
    },
  },
  paths: {
    '/rooms/{room}/price': { get: { operationId: 'getRoomPrice', summary: 'Price of a room for one night', description: 'The price of one night in a room, and whether it is free.', parameters: [{ name: 'room', in: 'path', required: true, schema: { $ref: '#/components/schemas/Room' } }, { name: 'night', in: 'query', required: true, schema: { $ref: '#/components/schemas/Night' } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Quote' } } } } } } },
    '/bookings': { post: { operationId: 'createBooking', summary: 'Book a room', description: 'Books one night for a guest.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['room', 'night', 'guest_email'], additionalProperties: false, properties: { room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' }, guest_email: { type: 'string', format: 'email' } } } } } }, responses: { 201: { description: 'booked', content: { 'application/json': { schema: { $ref: '#/components/schemas/Booking' } } } }, 409: { description: 'taken' } } } },
    '/bookings/{booking}/cancel': { post: { operationId: 'cancelBooking', summary: 'Cancel a booking', parameters: [{ name: 'booking', in: 'path', required: true, schema: { type: 'string', pattern: '^B-\\d+$' } }], responses: { 200: { description: 'cancelled', content: { 'application/json': { schema: { type: 'object', required: ['booking_number', 'status'], properties: { booking_number: { type: 'string' }, status: { type: 'string' } } } } } } } } },
    '/enquiries': { post: { operationId: 'sendEnquiry', summary: 'Ask the inn a question', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { email: { type: 'string', format: 'email' }, message: { type: 'string', maxLength: 2000 } }, required: ['email', 'message'] } } } }, responses: { 202: { description: 'taken', content: { 'application/json': { schema: { type: 'object', properties: { ticket: { type: 'string' } } } } } } } } },
    '/admin/export': { get: { operationId: 'exportGuests', summary: 'Every guest, for the owner', responses: { 200: { description: 'guests', content: { 'application/json': { schema: { type: 'object', properties: { guests: { type: 'array', items: { type: 'string' } } } } } } } } } },
  },
};
const PRICES: Record<string, number> = { sea: 14000, garden: 9000 };

/** The inn's own server, in process. It honours Idempotency-Key, as many APIs do. */
function inn() {
  const state = { down: false, bookingsDown: false, slowBooking: 0, broken: false, price: { ...PRICES }, taken: new Set<string>() };
  const calls: Array<{ method: string; path: string; headers: Record<string, string>; body: unknown }> = [];
  const byKey = new Map<string, Body>();
  let n = 1000;
  const handler = async (r: Request): Promise<Response> => {
    const u = new URL(r.url);
    u.pathname = u.pathname.replace(/^\/v1(?=\/)/, '');
    const body = r.method === 'GET' ? null : await r.json().catch(() => null);
    calls.push({ method: r.method, path: new URL(r.url).pathname + u.search, headers: Object.fromEntries(r.headers), body });
    if (state.down) return new Response('busy', { status: 503 });
    if (r.headers.get('authorization') !== 'Bearer inn-secret') return Response.json({ error: 'who are you' }, { status: 401 });
    let m: RegExpExecArray | null;
    if ((m = /^\/rooms\/([^/]+)\/price$/.exec(u.pathname)) && r.method === 'GET') {
      const room = decodeURIComponent(m[1]!); const night = u.searchParams.get('night')!;
      if (!(room in state.price)) return Response.json({ error: 'no such room' }, { status: 404 });
      return Response.json({ room, night, name: room === 'sea' ? 'Sea room' : 'Garden room', price_minor: state.broken ? 'lots' : state.price[room], currency: 'GBP', available: !state.taken.has(`${room}|${night}`), note: null, margin_minor: 4000 });
    }
    if (u.pathname === '/bookings' && r.method === 'POST') {
      if (state.slowBooking) await sleep(state.slowBooking);
      if (state.bookingsDown) return new Response('busy', { status: 503 });
      const key = r.headers.get('idempotency-key') ?? '';
      if (key && byKey.has(key)) return Response.json(byKey.get(key), { status: 201 });
      const b = body as Body;
      if (state.taken.has(`${b.room}|${b.night}`)) return Response.json({ error: 'taken' }, { status: 409 });
      state.taken.add(`${b.room}|${b.night}`);
      const made = { booking_number: `B-${++n}`, room: b.room, night: b.night, total_minor: state.price[b.room as string], internal_id: n, guest_email: b.guest_email };
      if (key) byKey.set(key, made);
      return Response.json(made, { status: 201 });
    }
    if ((m = /^\/bookings\/([^/]+)\/cancel$/.exec(u.pathname))) return Response.json({ booking_number: decodeURIComponent(m[1]!), status: 'cancelled' });
    if (u.pathname === '/enquiries') return Response.json({ ticket: 'T-1' }, { status: 202 });
    if (u.pathname === '/admin/export') return Response.json({ guests: ['ada@guest.test'] });
    return Response.json({ error: 'nothing here' }, { status: 404 });
  };
  const bookings = () => calls.filter((c) => c.method === 'POST' && c.path === '/bookings');
  return { state, calls, handler, bookings };
}

const night = (room: string, n: string) => ({ room, night: n, guest_email: 'ada@guest.test' });
const ITEM = (room: string, n: string) => `${room}:${n}`;

/** The inn on HereWide Actions: imported, not rewritten. */
function setup(o: { actions?: Partial<ActionsOptions<unknown>>; import?: Partial<OpenApiImportOptions>; ucp?: Partial<UcpOptions>; noUcp?: boolean } = {}) {
  const api = inn();
  const events: ActionEvent[] = [];
  const payments: Array<Payment | null> = [];
  /** What reached the inn's payment provider. */
  const seen: unknown[] = [];
  const errors: string[] = [];
  const actions = createActions({ standalone: true, onEvent: (e) => events.push(e), onError: (e) => errors.push((e as Error).message), ...o.actions });
  const imported = fromOpenAPI(SPEC, {
    baseUrl: 'https://api.inn.example', handler: api.handler, headers: () => ({ authorization: 'Bearer inn-secret' }), timeoutMs: 300,
    // The inn's description declares no security, yet its API needs the inn's own key: letting agents use that key for prices, bookings and cancellations
    // is the inn's decision, said with exposeProtected (without it, a caller who is not a person is sent without the key).
    operations: {
      getRoomPrice: { access: 'public', name: 'room_price', exposeProtected: true },
      createBooking: {
        access: ['verified-agent'], risk: 'purchase', rule: 'book', name: 'book_room', reference: 'booking_number', exposeProtected: true,
        terms: async (input) => { const q = (await imported.request('getRoomPrice', { room: input.room, night: input.night })) as Body; return { amountMinor: q.price_minor, currency: q.currency, quantity: 1, summary: `${q.name}, ${String(input.night)}` }; },
      },
      cancelBooking: { access: 'verified-agent', name: 'cancel_booking', exposeProtected: true },
      exportGuests: {}, // named, no access: the owner's own code only
    },
    ...o.import,
  });
  // A pay step of the inn's own that records what reached it; the booking itself is the imported operation.
  for (const d of imported.definitions) actions.define(d.name === 'book_room' ? { ...d, run: async (input, ctx) => { payments.push(ctx.payment); return d.run(input, ctx); } } : d);
  const agents = async (r: Request) => (r.headers.get('x-proof') === 'good' ? { name: 'agent.example' } : r.headers.get('x-proof') === 'other' ? { name: 'other.example' } : null);
  const http = actions.http('/api/actions', { agents });
  const ucp = o.noUcp ? null : actions.ucp('/ucp', {
    price: { action: 'room_price', input: ({ id }) => { const [room, n] = id.split(':'); return { room, night: n }; }, read: (r) => { const q = r as Body; return { title: `${q.name}, ${q.night}`, unitPriceMinor: q.price_minor, currency: q.currency, available: q.available }; } },
    order: { action: 'book_room', input: (x) => { if (x.lines.length !== 1 || x.lines[0]!.quantity !== 1) throw new NotDone('One room and one night per booking.'); const [room, n] = x.lines[0]!.id.split(':'); return { room, night: n, guest_email: x.buyer?.email }; } },
    paymentHandlers: { 'com.example.pay_at_desk': [{ id: 'desk', version: '2026-08-25', config: { environment: 'test' } }], 'com.example.card': [{ id: 'card', version: '2026-08-25' }], 'com.example.sandbox_card': [{ id: 'sbx', version: '2026-08-25' }] },
    // The inn's own card provider (a test double that records what reached it), and HereWide's labelled sandbox provider.
    payments: { card: { name: 'inn-pay', sandbox: false, authorise: async (i) => { seen.push(i); return i.credential.token === 'tok_declined_000000' ? { status: 'declined', message: `Card ${i.credential.token} was declined.` } : i.credential.token === 'tok_boom' ? Promise.reject(new Error(`provider down for ${i.credential.token}`)) : { status: 'authorised', reference: `pay_${i.idempotencyKey.slice(-8)}` }; } }, sbx: 'sandbox' },
    realPayments: true,
    links: { termsOfService: 'https://inn.example/terms', privacyPolicy: 'https://inn.example/privacy' },
    orderUrl: (ref) => `https://inn.example/bookings/${ref}`,
    agents,
    ...o.ucp,
  });
  const H = { 'content-type': 'application/json' };
  const rest = async (name: string, body: unknown, headers: Record<string, string> = {}) => { const r = await http.POST(new Request(`https://inn.example/api/actions/${name}`, { method: 'POST', headers: { ...H, ...headers }, body: JSON.stringify(body) })); return { status: r.status, body: (await r.json()) as Body }; };
  const mcp = async (method: string, params: Body = {}, headers: Record<string, string> = {}) => (await (await http.POST(new Request('https://inn.example/api/actions/mcp', { method: 'POST', headers: { ...H, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }))).json()) as Body;
  const u = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const r = await ucp!.handler(new Request(`https://inn.example${path}`, { method, headers: { ...H, 'ucp-agent': 'profile="https://agent.example/.well-known/ucp"', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })); return { status: r.status, body: (await r.json()) as Body }; };
  const PAY = { payment: { instruments: [{ id: 'pi_1', handler_id: 'card', type: 'card', selected: true, credential: { type: 'token', token: 'tok_secret_123' } }] } };
  /** The same checkout read through the 2026-04-08 endpoint, checked against the official 2026-04-08 checkout schema. */
  const as0408 = async (id: string, headers: Record<string, string> = { 'x-proof': 'good' }) => { const r = await u('GET', `/ucp/2026-04-08/checkout-sessions/${id}`, undefined, headers); expect(r.body.ucp.version).toBe('2026-04-08'); return valid('shopping/checkout.json', r.body); };
  return { api, actions, imported, http, ucp, rest, mcp, u, events, payments, seen, errors, PAY, as0408 };
}
const checkout = (room: string, n: string, email?: string) => ({ line_items: [{ item: { id: ITEM(room, n), price: 1 }, quantity: 1 }], ...(email ? { buyer: { email } } : {}) });

/* ------------------------------------------------------------------ importing */

describe('fromOpenAPI: only what is named, and only to whom it is given', () => {
  it('imports the named operations only; an unknown name stops the import; the description\'s servers are never used', () => {
    const s = setup({ noUcp: true });
    expect(s.imported.definitions.map((d) => d.name).sort()).toEqual(['book_room', 'cancel_booking', 'export_guests', 'room_price']);
    expect(s.actions.list().find((a) => a.name === 'send_enquiry')).toBeUndefined();
    expect(() => fromOpenAPI(SPEC, { baseUrl: 'https://api.inn.example', handler: s.api.handler, operations: { getRoomPrise: { access: 'public' } } })).toThrow(/getRoomPrise is not in the description/);
    expect(() => fromOpenAPI(SPEC, { baseUrl: 'https://api.inn.example', operations: {} })).toThrow(/Name the operations/);
    expect(() => fromOpenAPI({ swagger: '2.0', paths: {} }, { baseUrl: 'https://api.inn.example', operations: { a: {} } })).toThrow(/OpenAPI 3/);
    expect(() => fromOpenAPI(SPEC, { baseUrl: 'http://api.example.com', operations: { getRoomPrice: {} } })).toThrow(/https/);
  });

  it('a named operation without access is invisible on every interface, and still runs for the owner\'s own code', async () => {
    const s = setup();
    const listed = (await (await s.http.GET(new Request('https://inn.example/api/actions'))).json()) as Body;
    expect(listed.actions.map((a: Body) => a.name)).not.toContain('export_guests');
    const openapi = (await (await s.http.GET(new Request('https://inn.example/api/actions/openapi.json'))).json()) as Body;
    expect(Object.keys(openapi.paths).join()).not.toMatch(/export/);
    expect(await (await s.http.GET(new Request('https://inn.example/api/actions/webmcp.js'))).text()).not.toMatch(/export_guests/);
    expect((await s.mcp('tools/list', {}, { 'x-proof': 'good' })).result.tools.map((t: Body) => t.name)).not.toContain('export_guests');
    expect((await s.mcp('tools/call', { name: 'export_guests', arguments: {} }, { 'x-proof': 'good' })).error.message).toMatch(/Unknown tool/);
    // A name that is no text was a 500 with nothing in it (found by the attack of 25 December 2026).
    for (const name of [{ toString: 1, valueOf: 1 }, 7, null, ['x']]) expect((await s.mcp('tools/call', { name, arguments: {} }, { 'x-proof': 'good' })).error.message).toMatch(/Unknown tool/);
    expect(await s.rest('export_guests', {}, { 'x-proof': 'good' })).toMatchObject({ status: 404 });
    expect(JSON.stringify(s.ucp!.profile('https://inn.example'))).not.toMatch(/export|cancel|enquir/);
    expect(s.api.calls.filter((c) => c.path.startsWith('/admin'))).toHaveLength(0);
    // The owner's own code: the call of define() is not offered to anybody.
    const own = createActions({ standalone: true });
    const exportGuests = own.define(s.imported.definitions.find((d) => d.name === 'export_guests')!);
    expect(await exportGuests({})).toMatchObject({ status: 'done', result: { guests: ['ada@guest.test'] } });
  });

  it('a change is never taken for a read: POST is write unless said; a purchase without terms is refused', () => {
    const s = setup({ noUcp: true });
    expect(s.actions.list().find((a) => a.name === 'cancel_booking')!.risk).toBe('write');
    expect(s.actions.list().find((a) => a.name === 'room_price')!.risk).toBe('read');
    const bad = fromOpenAPI(SPEC, { baseUrl: 'https://api.inn.example', handler: s.api.handler, operations: { createBooking: { access: 'public', risk: 'purchase' } } });
    expect(() => createActions({ standalone: true }).define(bad.definitions[0]!)).toThrow(/needs terms/);
  });

  it('sends on only what is declared, with the business\'s own credential and never the caller\'s', async () => {
    const s = setup();
    expect(await s.rest('room_price', { room: 'sea', night: '2027-06-04', discount: 'ALL' })).toMatchObject({ status: 422, body: { problems: [{ path: 'discount' }] } });
    expect(s.api.calls).toHaveLength(0);
    const ok = await s.rest('room_price', { room: 'sea', night: '2027-06-04' }, { authorization: 'Bearer stolen', cookie: 'session=abc' });
    expect(ok).toMatchObject({ status: 200, body: { status: 'done', result: { room: 'sea', price_minor: 14000, note: null } } });
    // What the API answers beyond its description (an internal margin) never reaches the agent.
    expect(ok.body.result.margin_minor).toBeUndefined();
    const sent = s.api.calls[0]!;
    expect(sent.path).toBe('/rooms/sea/price?night=2027-06-04');
    expect(sent.headers.authorization).toBe('Bearer inn-secret');
    expect(sent.headers.cookie).toBeUndefined();
  });

  it('a path value cannot leave the path, and a request never leaves baseUrl', async () => {
    const s = setup();
    expect((await s.rest('cancel_booking', { booking: '../admin/export' }, { 'x-proof': 'good', 'idempotency-key': 'c-0000000000000001' })).status).toBe(422);
    const own = fromOpenAPI(SPEC, { baseUrl: 'https://api.inn.example/v1', handler: s.api.handler, headers: { authorization: 'Bearer inn-secret' }, operations: { cancelBooking: { access: 'public', exposeProtected: true, input: { type: 'object', properties: { booking: { type: 'string' } }, required: ['booking'] } } } });
    const a = createActions({ standalone: true }); const cancel = a.define(own.definitions[0]!);
    expect(await cancel({ booking: '..' })).toMatchObject({ status: 'failed' });
    expect(await cancel({ booking: 'B-1/../../admin' })).toMatchObject({ status: 'done' });
    expect(s.api.calls.at(-1)!.path).toBe('/v1/bookings/B-1%2F..%2F..%2Fadmin/cancel');
  });

  it('what cannot be checked stops the import, naming the operation', () => {
    const base = { baseUrl: 'https://api.inn.example', operations: { x: { access: 'public' as const } } };
    const op = (o: Body) => ({ openapi: '3.0.3', paths: { '/x': { post: { operationId: 'x', summary: 'x', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } } }, ...o } } }, components: { schemas: { Loop: { type: 'object', properties: { next: { $ref: '#/components/schemas/Loop' } } } } } });
    expect(() => fromOpenAPI(op({ requestBody: { content: { 'application/json': { schema: { oneOf: [{ type: 'string' }, { type: 'integer' }] } } } } }), base)).toThrow(/operation x.*oneOf/);
    expect(() => fromOpenAPI(op({ parameters: [{ name: 'sid', in: 'cookie', schema: { type: 'string' } }] }), base)).toThrow(/cookie/);
    expect(() => fromOpenAPI(op({ parameters: [{ name: 'Authorization', in: 'header', schema: { type: 'string' } }] }), base)).toThrow(/credential/);
    expect(() => fromOpenAPI(op({ requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Loop' } } } } }), base)).toThrow(/refers to itself/);
    expect(() => fromOpenAPI(op({ requestBody: { content: { 'application/xml': { schema: { type: 'string' } } } } }), base)).toThrow(/only JSON/);
    expect(() => fromOpenAPI(op({ requestBody: { content: { 'application/json': { schema: { $ref: 'https://elsewhere.example/s.json' } } } } }), base)).toThrow(/nothing is fetched/);
    expect(() => fromOpenAPI(op({ requestBody: { content: { 'application/json': { schema: { type: 'string', format: 'credit-card' } } } } }), base)).toThrow(/format credit-card/);
  });

  it('request() is for reads by the owner\'s own code; changes go through actions', async () => {
    const s = setup({ noUcp: true });
    expect(await s.imported.request('getRoomPrice', { room: 'garden', night: '2027-06-04' })).toMatchObject({ price_minor: 9000 });
    await expect(s.imported.request('createBooking', night('sea', '2027-06-04'))).rejects.toThrow(/through actions/);
    await expect(s.imported.request('getRoomPrice', { room: 'attic', night: '2027-06-04' })).rejects.toThrow(/room must be one of/);
  });
});

describe('fromOpenAPI: an answer that does not match, an outage, a timeout', () => {
  it('a read whose answer does not match the description fails, and nothing of it is passed on', async () => {
    const s = setup({ noUcp: true });
    s.api.state.broken = true;
    const r = await s.rest('room_price', { room: 'sea', night: '2027-06-04' });
    expect(r).toEqual({ status: 409, body: { status: 'failed', message: 'This could not be read just now.' } });
    expect(s.errors.join()).toMatch(/price_minor must be a whole number/);
    s.api.state.down = true;
    expect((await s.rest('room_price', { room: 'sea', night: '2027-06-04' })).body.status).toBe('failed');
  });

  it('a booking cut off by a timeout is "not certain", and trying again never books a second time', async () => {
    const s = setup({ noUcp: true });
    s.api.state.slowBooking = 500; // longer than timeoutMs 300: the inn books, the answer is lost
    const key = { 'x-proof': 'good', 'idempotency-key': 'booking-request-000001' };
    expect(await s.rest('book_room', night('sea', '2027-06-04'), key)).toMatchObject({ status: 409, body: { status: 'unknown' } });
    s.api.state.slowBooking = 0;
    expect(await s.rest('book_room', night('sea', '2027-06-04'), key)).toMatchObject({ status: 409, body: { status: 'unknown' } });
    expect(s.api.bookings()).toHaveLength(1);
    // An outage on a change is not "failed" either.
    s.api.state.bookingsDown = true;
    expect((await s.rest('book_room', night('garden', '2027-06-05'), { ...key, 'idempotency-key': 'booking-request-000002' })).body.status).toBe('unknown');
  });

  it('a booking the inn refuses (taken) is certain: nothing was done, and the same request id may be used again', async () => {
    const s = setup({ noUcp: true });
    s.api.state.taken.add('sea|2027-06-04');
    const key = { 'x-proof': 'good', 'idempotency-key': 'booking-request-000003' };
    expect(await s.rest('book_room', night('sea', '2027-06-04'), key)).toMatchObject({ status: 409, body: { status: 'failed', message: expect.stringMatching(/no longer possible/) } });
    s.api.state.taken.clear();
    expect(await s.rest('book_room', night('sea', '2027-06-04'), key)).toMatchObject({ status: 200, body: { status: 'done', reference: 'B-1001' } });
    // Both tries carried the same Idempotency-Key to the inn: one request, whatever happens between.
    const keys = s.api.bookings().map((c) => c.headers['idempotency-key']);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]!.length).toBeGreaterThanOrEqual(32);
  });
});

/* ------------------------------------------------------------------ UCP */

describe('UCP from actions: the profile', () => {
  it('lists checkout only, as HereWide\'s hosted gateway describes it', () => {
    const s = setup();
    const p = s.ucp!.profile('https://inn.example') as Body;
    expect(Object.keys(p.ucp.capabilities)).toEqual(['dev.ucp.shopping.checkout']);
    expect(p.ucp.services['dev.ucp.shopping']).toEqual([expect.objectContaining({ transport: 'rest', endpoint: 'https://inn.example/ucp' })]);
  });
  it('is in both releases: the 2026-08-25 profile names a 2026-04-08 profile, and each validates against the official schemas of its release', async () => {
    const s = setup();
    const p = (await (await s.ucp!.handler(new Request('https://inn.example/.well-known/ucp'))).json()) as Body;
    expect(p.ucp.version).toBe('2026-08-25');
    expect(p.ucp.supported_versions).toEqual({ '2026-04-08': 'https://inn.example/ucp/2026-04-08/.well-known/ucp' });
    expect(valid0825('profile.json#/$defs/business_schema', p)).toBeNull();
    const leaf = (await (await s.ucp!.handler(new Request(p.ucp.supported_versions['2026-04-08']))).json()) as Body;
    expect(leaf.ucp).toMatchObject({ version: '2026-04-08', services: { 'dev.ucp.shopping': [{ version: '2026-04-08', endpoint: 'https://inn.example/ucp/2026-04-08' }] }, capabilities: { 'dev.ucp.shopping.checkout': [{ version: '2026-04-08', spec: 'https://ucp.dev/2026-04-08/specification/checkout' }] } });
    expect(leaf.ucp.supported_versions).toBeUndefined(); // a leaf describes one release
    expect(valid('ucp.json#/$defs/business_schema', leaf.ucp)).toBeNull();
    // The URI form the specification's example uses answers the same leaf.
    expect(await (await s.ucp!.handler(new Request('https://inn.example/.well-known/ucp/2026-04-08'))).json()).toEqual(leaf);
  });

  it('is served at /.well-known/ucp; anything that is not checkout is not a UCP address', async () => {
    const s = setup();
    const r = await s.ucp!.handler(new Request('https://inn.example/.well-known/ucp'));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toMatch(/public/);
    expect((await s.u('POST', '/ucp/orders/B-1/cancel', {})).status).toBe(404);
    expect((await s.u('POST', '/ucp/cancel_booking', {})).status).toBe(404);
  });

  it('refuses to offer what would be refused: no access, the wrong risk, signed-in only, no payment handler', () => {
    const base = () => { const a = createActions({ standalone: true }); const imp = fromOpenAPI(SPEC, { baseUrl: 'https://api.inn.example', handler: inn().handler, operations: { getRoomPrice: { access: 'public', name: 'room_price' }, createBooking: { name: 'book_room', risk: 'purchase', terms: () => ({ amountMinor: 1, currency: 'GBP' }) }, cancelBooking: { access: 'public', name: 'cancel_booking' } } }); for (const d of imp.definitions) a.define(d); return a; };
    const o = (x: Partial<UcpOptions> = {}): UcpOptions => ({ price: { action: 'room_price', input: () => ({}), read: () => null }, order: { action: 'book_room', input: () => ({}) }, paymentHandlers: { 'com.example.pay': [{ id: 'p', version: '2026-08-25' }] }, links: { termsOfService: 'https://x.example/t', privacyPolicy: 'https://x.example/p' }, orderUrl: (r) => `https://x.example/${r}`, ...x });
    expect(() => base().ucp('/ucp', o())).toThrow(/book_room has no access/);
    expect(() => base().ucp('/ucp', o({ order: { action: 'cancel_booking', input: () => ({}) } }))).toThrow(/risk 'purchase'/);
    const signedIn = createActions({ standalone: true });
    signedIn.define({ name: 'room_price', description: 'p', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    signedIn.define({ name: 'book_room', description: 'b', risk: 'purchase', access: 'signed-in', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: () => ({}) });
    expect(() => signedIn.ucp('/ucp', o())).toThrow(/only for signed-in people/);
    const fine = createActions({ standalone: true });
    fine.define({ name: 'room_price', description: 'p', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    fine.define({ name: 'book_room', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: () => ({}) });
    expect(() => fine.ucp('/ucp', o({ paymentHandlers: {} }))).toThrow(/at least one handler/);
    expect(() => fine.ucp('/ucp', o({ paymentHandlers: { pay: [{ id: 'p', version: '2026-08-25' }] } }))).toThrow(/reverse-domain/);
    expect(() => fine.ucp('/ucp', o({ links: { termsOfService: '/terms', privacyPolicy: 'https://x.example/p' } }))).toThrow(/absolute/);
    expect(() => fine.ucp('/ucp', o())).not.toThrow();
  });
});

describe('UCP from actions: checkout', () => {
  it('prices with the business\'s own action (the platform\'s price is ignored) and asks for what the order needs', async () => {
    const s = setup();
    const created = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04'), { 'x-proof': 'good' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'incomplete', currency: 'GBP', line_items: [{ item: { id: 'sea:2027-06-04', title: 'Sea room, 2027-06-04', price: 14000 }, quantity: 1 }], totals: [{ type: 'subtotal', amount: 14000 }, { type: 'total', amount: 14000 }] });
    expect(created.body.messages).toEqual([expect.objectContaining({ type: 'error', code: 'missing', content: expect.stringMatching(/guest_email is required/) })]);
    expect(await s.as0408(created.body.id)).toBeNull();
    const updated = await s.u('PUT', `/ucp/checkout-sessions/${created.body.id}`, checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' });
    expect(updated.body).toMatchObject({ status: 'ready_for_complete', buyer: { email: 'ada@guest.test' } });
    expect(updated.body.messages).toBeUndefined();
    expect(await s.as0408(created.body.id)).toBeNull();
    // Two rooms in one checkout: the order action says it cannot take that, before Complete.
    const two = await s.u('POST', '/ucp/checkout-sessions', { line_items: [{ item: { id: ITEM('sea', '2027-06-04') }, quantity: 1 }, { item: { id: ITEM('garden', '2027-06-04') }, quantity: 1 }], buyer: { email: 'ada@guest.test' } }, { 'x-proof': 'good' });
    expect(two.body).toMatchObject({ status: 'incomplete', messages: [{ code: 'invalid', content: 'One room and one night per booking.' }] });
    // Unknown items are the business's answer, not the platform's.
    expect((await s.u('POST', '/ucp/checkout-sessions', checkout('attic', '2027-06-04'))).body).toMatchObject({ ucp: { status: 'error' }, messages: [{ code: 'item_unavailable' }] });
  });

  it('Complete books once; the payment credential reaches the payment provider only, never the order action; completing again is the same order', async () => {
    const s = setup();
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    const done = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': 'ucp-complete-00000001' });
    expect(done.body).toMatchObject({ status: 'completed', order: { id: 'B-1001', permalink_url: 'https://inn.example/bookings/B-1001' } });
    expect(await s.as0408(id)).toBeNull();
    expect(JSON.stringify(done.body)).not.toMatch(/tok_secret/);
    // The credential went to the inn's payment provider, and only there: the order action got the provider's reference.
    expect(s.seen).toEqual([expect.objectContaining({ handlerId: 'card', credential: { token: 'tok_secret_123', type: 'token' }, amountMinor: 14000, currency: 'GBP', checkoutId: id })]);
    expect(s.payments).toEqual([{ handlerId: 'card', instrumentId: 'pi_1', type: 'card', token: null, credentialType: null, provider: 'inn-pay', reference: expect.stringMatching(/^pay_/), status: 'authorised', amountMinor: 14000, currency: 'GBP', sandbox: false }]);
    // A retry with another Idempotency-Key is still this checkout's one order.
    const again = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': 'ucp-complete-00000002' });
    expect(again.body).toMatchObject({ status: 'completed', order: { id: 'B-1001' } });
    expect(s.api.bookings()).toHaveLength(1);
    // The credential is never in the record.
    expect(JSON.stringify(s.events)).not.toMatch(/tok_secret/);
    // Another agent cannot see or complete it.
    expect((await s.u('GET', `/ucp/checkout-sessions/${id}`, undefined, { 'x-proof': 'other' })).status).toBe(404);
  });

  it('a payment handler the business does not accept, a cancelled checkout: nothing is booked', async () => {
    const s = setup();
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    expect(await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'x', handler_id: 'stolen_card', type: 'card' }] } }, { 'x-proof': 'good' })).toMatchObject({ status: 400 });
    expect((await s.u('POST', `/ucp/checkout-sessions/${id}/cancel`, {}, { 'x-proof': 'good' })).body.status).toBe('canceled');
    expect((await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good' })).body).toMatchObject({ status: 'canceled', messages: [{ code: 'invalid_state' }] });
    expect(s.api.bookings()).toHaveLength(0);
  });

  it('a price that moved since the checkout was shown is never charged', async () => {
    const s = setup();
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    s.api.state.price.sea = 16000;
    const r = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': 'ucp-complete-00000003' });
    expect(r.body).toMatchObject({ status: 'incomplete', messages: [{ code: 'price_changed' }] });
    expect(s.api.bookings()).toHaveLength(0);
    const seen = await s.u('PUT', `/ucp/checkout-sessions/${id}`, checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' });
    expect(seen.body).toMatchObject({ status: 'ready_for_complete', totals: [{ type: 'subtotal', amount: 16000 }, { type: 'total', amount: 16000 }] });
    expect((await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good' })).body.status).toBe('completed');
    expect(s.api.bookings()).toHaveLength(1);
  });

  it('an outage at Complete leaves it "in progress", and completing again never books twice', async () => {
    const s = setup();
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('garden', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    s.api.state.slowBooking = 500;
    const first = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': 'ucp-complete-00000004' });
    expect(first.body).toMatchObject({ status: 'complete_in_progress', messages: [{ code: 'outcome_unknown' }] });
    s.api.state.slowBooking = 0;
    const second = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': 'a-different-key-0005' });
    expect(second.body.status).toBe('complete_in_progress');
    expect(s.api.bookings()).toHaveLength(1);
    expect((await s.u('POST', `/ucp/checkout-sessions/${id}/cancel`, {}, { 'x-proof': 'good' })).body.messages.at(-1).code).toBe('invalid_state');
  });
});

describe('one permission and transaction model, whatever the interface', () => {
  it('the same request through REST and through UCP is one order, with one record shape', async () => {
    const s = setup();
    const K = 'shared-request-000000001';
    // The agent opens a UCP checkout, then (a retry through another client) the same booking goes through REST first.
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    const viaRest = await s.rest('book_room', night('sea', '2027-06-04'), { 'x-proof': 'good', 'idempotency-key': K });
    expect(viaRest).toMatchObject({ status: 200, body: { status: 'done', reference: 'B-1001' } });
    const viaUcp = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': K });
    expect(viaUcp.body).toMatchObject({ status: 'completed', order: { id: 'B-1001' } });
    expect(s.api.bookings()).toHaveLength(1);
    const books = s.events.filter((e) => e.action === 'book_room');
    expect(books.map((e) => [e.via, e.status, e.again, e.reference, e.agent, e.identity, e.amountMinor, e.currency])).toEqual([
      ['rest', 'done', false, 'B-1001', 'agent.example', 'verified', 14000, 'GBP'],
      ['ucp', 'done', true, 'B-1001', 'agent.example', 'verified', null, null], // a repeat is answered before any price is worked out, on every interface
    ]);
    expect(Object.keys(books[0]!).sort()).toEqual(Object.keys(books[1]!).sort());
    // And through MCP, with the same id: the same order again.
    const viaMcp = await s.mcp('tools/call', { name: 'book_room', arguments: { ...night('sea', '2027-06-04'), request_id: K } }, { 'x-proof': 'good' });
    expect(viaMcp.result.structuredContent).toEqual({ status: 'done', reference: 'B-1001', result: expect.any(Object), already_done: true, done_at: expect.any(String), note: expect.stringContaining('Whether it still stands is not known here'), total: { amount_minor: 14000, currency: 'GBP', text: '£140.00' } });
    expect(s.api.bookings()).toHaveLength(1);
  });

  it('an approval given for a request through REST applies through UCP to exactly those terms, and to nothing else', async () => {
    const approved = new Set<string>();
    const asked: string[] = [];
    const s = setup({ actions: { policy: (q) => (q.risk === 'read' || approved.has(q.termsHash) ? 'allow' : (asked.push(q.termsHash), 'wait')) } });
    const K = 'approved-request-0000001';
    expect(await s.rest('book_room', night('sea', '2027-06-04'), { 'x-proof': 'good', 'idempotency-key': K })).toMatchObject({ status: 202, body: { status: 'waiting' } });
    approved.add(asked[0]!); // the owner approves exactly what was asked
    // A different night through UCP under the same request id is not what was approved.
    const other = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-05', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    expect((await s.u('POST', `/ucp/checkout-sessions/${other}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': K })).body.status).not.toBe('completed');
    // Another agent asking for the same thing is not what was approved either.
    const stranger = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'other' })).body.id;
    expect((await s.u('POST', `/ucp/checkout-sessions/${stranger}/complete`, s.PAY, { 'x-proof': 'other', 'idempotency-key': K })).body).toMatchObject({ status: 'complete_in_progress', messages: [{ code: 'approval_required' }] });
    expect(s.api.bookings()).toHaveLength(0);
    // Exactly the approved request, through UCP: done.
    const same = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    expect((await s.u('POST', `/ucp/checkout-sessions/${same}/complete`, s.PAY, { 'x-proof': 'good', 'idempotency-key': K })).body).toMatchObject({ status: 'completed', order: { id: 'B-1001' } });
    expect(s.api.bookings()).toHaveLength(1);
    // The price moved: the approval was for the old price, so it is asked again.
    s.api.state.price.garden = 9900;
    const K2 = 'approved-request-0000002';
    expect((await s.rest('book_room', night('garden', '2027-06-06'), { 'x-proof': 'good', 'idempotency-key': K2 })).body.status).toBe('waiting');
    approved.add(asked.at(-1)!);
    s.api.state.price.garden = 9000;
    expect((await s.rest('book_room', night('garden', '2027-06-06'), { 'x-proof': 'good', 'idempotency-key': K2 })).body.status).toBe('waiting');
  });

  it('access is the same everywhere: an unproven caller cannot book over REST, MCP or UCP', async () => {
    const s = setup();
    expect((await s.rest('book_room', night('sea', '2027-06-04'), { 'idempotency-key': 'unproven-request-000001' })).body).toMatchObject({ status: 'refused', reason: 'agent_not_verified' });
    expect((await s.mcp('tools/call', { name: 'book_room', arguments: { ...night('sea', '2027-06-04'), request_id: 'unproven-request-000001' } })).result.structuredContent).toMatchObject({ status: 'refused', reason: 'agent_not_verified' });
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'))).body.id;
    expect((await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { 'idempotency-key': 'unproven-request-000001' })).body).toMatchObject({ status: 'ready_for_complete', messages: [{ code: 'agent_not_verified' }] });
    expect(s.api.bookings()).toHaveLength(0);
    expect(s.events.filter((e) => e.action === 'book_room').map((e) => [e.via, e.status])).toEqual([['rest', 'refused'], ['mcp', 'refused'], ['ucp', 'refused']]);
  });
});

/* ------------------------------------------------------------------ a shop that sells goods: two releases, catalogue, delivery, orders, payment */

const PRINTS: Record<string, { title: string; price: number; productId?: string; option?: { name: string; value: string }; ships: boolean }> = {
  'tide-a4': { title: 'Tide print', price: 2500, productId: 'tide', option: { name: 'Size', value: 'A4' }, ships: true },
  'tide-a3': { title: 'Tide print', price: 4000, productId: 'tide', option: { name: 'Size', value: 'A3' }, ships: true },
  'gull-a4': { title: 'Gull print', price: 1800, ships: true },
  ticket: { title: 'Gallery ticket (e-ticket)', price: 900, ships: false },
};
const DELIVERY: Record<string, { title: string; amountMinor: number }> = { standard: { title: 'Second class post', amountMinor: 395 }, express: { title: 'Next working day', amountMinor: 995 } };
const ALL_CAPS = ['dev.ucp.shopping.checkout', 'dev.ucp.shopping.order', 'dev.ucp.shopping.fulfillment', 'dev.ucp.shopping.catalog.search', 'dev.ucp.shopping.catalog.lookup'];
/** A platform's profile, as a platform publishes it (overview, "Platform Profile"). */
const PLATFORM = (version: string, caps = ALL_CAPS, webhook: string | null = 'https://agent.example/hooks/orders') => ({ ucp: { version, services: {}, capabilities: Object.fromEntries(caps.map((n) => [n, [{ version, ...(n === 'dev.ucp.shopping.order' && webhook ? { config: { webhook_url: webhook } } : {}) }]])), payment_handlers: {} } });
const KEY = { ...(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }) as { x: string; y: string; d: string }), kty: 'EC' as const, crv: 'P-256' as const, kid: 'prints-2026-12' };
const ADDRESS = { id: 'home', first_name: 'Ada', street_address: '1 Quay Street', address_locality: 'Whitby', postal_code: 'YO21 1AA', address_country: 'GB' };

function shop(o: Partial<UcpOptions> = {}, platform: unknown = PLATFORM('2026-08-25')) {
  const actions = createActions({ standalone: true });
  const placed: Array<{ input: Body; payment: Payment | null }> = [];
  const hooks: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const told: Body[] = [];
  const status = new Map<string, Body>();
  const fetches: string[] = [];
  let n = 1000;
  const sum = (i: Body) => (i.items as Array<{ id: string; quantity: number }>).reduce((t, x) => t + (PRINTS[x.id]?.price ?? 0) * x.quantity, 0) + (i.delivery ? DELIVERY[i.delivery as string]!.amountMinor : 0);
  actions.define({ name: 'print_price', description: 'Price of a print', risk: 'read', access: 'public', input: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, run: (i: { id: string }) => ({ result: PRINTS[i.id] ? { id: i.id, ...PRINTS[i.id] } : null }) });
  actions.define({ name: 'delivery_options', description: 'Delivery to an address', risk: 'read', access: 'public', input: { type: 'object', required: ['country'], properties: { country: { type: 'string' }, items: { type: 'array' } } }, run: (i: { country: string }) => ({ result: i.country === 'GB' ? Object.entries(DELIVERY).map(([id, d]) => ({ id, ...d })) : [] }) });
  const products = (ids: string[]) => ids.filter((id) => PRINTS[id]).map((id) => ({ id, title: PRINTS[id]!.title, unitPriceMinor: PRINTS[id]!.price, currency: 'GBP', ...(PRINTS[id]!.productId ? { productId: PRINTS[id]!.productId, option: PRINTS[id]!.option } : {}), url: `https://prints.example/p/${id}` }));
  actions.define({ name: 'search_prints', description: 'Search prints', risk: 'read', access: 'public', input: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } } }, run: (i: { query: string }) => ({ result: products(Object.keys(PRINTS).filter((id) => PRINTS[id]!.title.toLowerCase().includes(i.query.toLowerCase()))) }) });
  actions.define({ name: 'lookup_prints', description: 'Prints by id', risk: 'read', access: 'public', input: { type: 'object', required: ['ids'], properties: { ids: { type: 'array', items: { type: 'string' } } } }, run: (i: { ids: string[] }) => ({ result: products(i.ids.flatMap((id) => (PRINTS[id] ? [id] : Object.keys(PRINTS).filter((k) => PRINTS[k]!.productId === id)))) }) });
  actions.define({ name: 'print_order_status', description: 'How an order stands', risk: 'read', access: 'verified-agent', input: { type: 'object', required: ['reference'], properties: { reference: { type: 'string' } } }, run: (i: { reference: string }) => ({ result: status.get(i.reference) ?? { events: [] } }) });
  actions.define({
    name: 'order_prints', description: 'Order prints', risk: 'purchase', access: 'verified-agent',
    input: { type: 'object', required: ['items', 'email'], properties: { items: { type: 'array' }, email: { type: 'string' }, address: { type: 'object', properties: Object.fromEntries(['first_name', 'last_name', 'street_address', 'extended_address', 'address_locality', 'address_region', 'postal_code', 'address_country', 'phone_number'].map((k) => [k, { type: 'string' }])) }, delivery: { type: 'string' } } },
    terms: (i: unknown) => ({ amountMinor: sum(i as Body), currency: 'GBP' }),
    run: (i: unknown, ctx) => { placed.push({ input: i as Body, payment: ctx.payment }); return { reference: `P-${++n}` }; },
  });
  const agents = async (r: Request) => (r.headers.get('x-proof') === 'good' ? { name: 'agent.example' } : r.headers.get('x-proof') === 'other' ? { name: 'other.example' } : null);
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    if (init?.method === 'POST') { hooks.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) }); return new Response(null, { status: 204 }); }
    fetches.push(String(url));
    return Response.json(platform);
  }) as typeof fetch;
  const ucp = actions.ucp('/ucp', {
    price: { action: 'print_price', input: (item) => ({ id: item.id }), read: (r) => { const q = r as Body | null; return q ? { title: q.option ? `${q.title}, ${q.option.value}` : q.title, unitPriceMinor: q.price, currency: 'GBP', requiresShipping: q.ships } : null; } },
    order: { action: 'order_prints', input: (x) => ({ items: x.lines.map((l) => ({ id: l.id, quantity: l.quantity })), ...(x.buyer?.email ? { email: x.buyer.email } : {}), ...(x.fulfilment ? { address: x.fulfilment.destination, delivery: x.fulfilment.option.id } : {}) }) },
    paymentHandlers: { 'com.example.sandbox_card': [{ id: 'mock_payment_handler', version: '2026-08-25' }] },
    payments: { mock_payment_handler: 'sandbox' },
    links: { termsOfService: 'https://prints.example/terms', privacyPolicy: 'https://prints.example/privacy' },
    orderUrl: (ref) => `https://prints.example/orders/${ref}`,
    fulfilment: { action: 'delivery_options', input: (q) => ({ country: q.destination.address_country ?? '', items: q.lines.map((l) => l.id) }), read: (r) => r as Array<{ id: string; title: string; amountMinor: number }> },
    catalogue: { currency: 'GBP', search: { action: 'search_prints', input: (q) => q, read: (r) => r as never }, lookup: { action: 'lookup_prints', input: (ids) => ({ ids }), read: (r) => r as never } },
    orders: { action: 'print_order_status', input: (reference) => ({ reference }), read: (r) => r as Body, signingKey: KEY, onWebhook: (w) => told.push(w) },
    platforms: platform === null ? [] : [{ host: 'agent.example', profile: platform }],
    fetch: fakeFetch,
    agents,
    ...o,
  });
  const H = { 'content-type': 'application/json', 'ucp-agent': 'profile="https://agent.example/.well-known/ucp"', 'x-proof': 'good' };
  const u = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const r = await ucp.handler(new Request(`https://prints.example${path}`, { method, headers: { ...H, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })); return { status: r.status, body: (await r.json()) as Body }; };
  const lines = (...ids: string[]) => ({ line_items: ids.map((id) => ({ item: { id }, quantity: 1 })), buyer: { email: 'ada@buyer.test' } });
  const SANDBOX = (token = 'success_token') => ({ payment: { instruments: [{ id: 'instr_1', handler_id: 'mock_payment_handler', type: 'card', credential: { type: 'token', token } }] } });
  const ship = (c: Body, option?: string) => ({ line_items: c.line_items.map((l: Body) => ({ id: l.id, item: { id: l.item.id }, quantity: l.quantity })), buyer: { email: 'ada@buyer.test' }, fulfillment: { methods: [{ type: 'shipping', destinations: [ADDRESS], selected_destination_id: 'home', ...(option ? { groups: [{ id: c.fulfillment.methods[0].groups[0].id, selected_option_id: option }] } : {}) }] } });
  return { actions, ucp, u, lines, SANDBOX, ship, placed, hooks, told, status, fetches };
}

describe('UCP from actions: both releases, and the platform\'s own', () => {
  it('without a listed platform, each endpoint answers in its own release; the 2026-04-08 answers validate against the official schemas', async () => {
    const s = setup();
    const now = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' });
    expect(now.body.ucp).toMatchObject({ version: '2026-08-25', capabilities: { 'dev.ucp.shopping.checkout': [{ version: '2026-08-25' }] } });
    expect(valid0825('shopping/checkout.json', now.body)).toBeNull();
    const older = await s.u('POST', '/ucp/2026-04-08/checkout-sessions', checkout('sea', '2027-06-05', 'ada@guest.test'), { 'x-proof': 'good' });
    expect(older.status).toBe(201);
    expect(older.body.ucp).toMatchObject({ version: '2026-04-08', capabilities: { 'dev.ucp.shopping.checkout': [{ version: '2026-04-08' }] }, payment_handlers: { 'com.example.pay_at_desk': [{ version: '2026-04-08' }] } });
    expect(valid('shopping/checkout.json', older.body)).toBeNull();
    // One checkout, read in either release.
    expect((await s.u('GET', `/ucp/checkout-sessions/${older.body.id}`, undefined, { 'x-proof': 'good' })).body.ucp.version).toBe('2026-08-25');
  });

  it('a listed platform is answered in its own release, on the main endpoint too; a release it does not share is refused before anything is done', async () => {
    const old = shop({}, PLATFORM('2026-04-08'));
    const c = await old.u('POST', '/ucp/checkout-sessions', old.lines('ticket'));
    expect(c.body.ucp.version).toBe('2026-04-08');
    expect(valid('shopping/checkout.json', c.body)).toBeNull();
    const future = shop({}, PLATFORM('2025-01-01'));
    expect(await future.u('POST', '/ucp/checkout-sessions', future.lines('ticket'))).toMatchObject({ status: 422, body: { code: 'version_unsupported' } });
    // The 2026-04-08 endpoint takes only 2026-04-08 platforms (its profile is a leaf for that release).
    const now = shop();
    expect(await now.u('POST', '/ucp/2026-04-08/checkout-sessions', now.lines('ticket'))).toMatchObject({ status: 422, body: { code: 'version_unsupported' } });
    expect(future.placed.length + now.placed.length).toBe(0);
  });

  it('capabilities are the intersection with the platform\'s: what it does not take is neither answered nor listed in responses', async () => {
    const none = shop({}, PLATFORM('2026-04-08', ['dev.ucp.shopping.order']));
    const r = await none.u('POST', '/ucp/checkout-sessions', none.lines('ticket'));
    expect(r.body).toMatchObject({ ucp: { version: '2026-04-08', status: 'error' }, messages: [{ code: 'capabilities_incompatible' }] });
    expect(valid('shopping/types/error_response.json', r.body)).toBeNull();
    const plain = shop({}, PLATFORM('2026-08-25', ['dev.ucp.shopping.checkout']));
    const c = await plain.u('POST', '/ucp/checkout-sessions', plain.lines('tide-a4'));
    expect(Object.keys(c.body.ucp.capabilities)).toEqual(['dev.ucp.shopping.checkout']);
    // Goods that need delivery, with a platform that does not take fulfilment: never ready, and the checkout says why.
    expect(c.body).toMatchObject({ status: 'incomplete', messages: [{ code: 'fulfillment_required', severity: 'unrecoverable' }] });
    expect(c.body.fulfillment).toBeUndefined();
    expect((await plain.u('POST', '/ucp/catalog/search', { query: 'tide' })).body.messages[0].code).toBe('capabilities_incompatible');
  });

  it('fetches a platform\'s profile only for a platform it lists, https only, once in five minutes; failures are the specification\'s errors', async () => {
    const s = shop({ platforms: ['agent.example'] });
    await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'));
    await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'));
    expect(s.fetches).toEqual(['https://agent.example/.well-known/ucp']);
    // Any other address a request names is never fetched: it is answered at the endpoint's own release.
    const other = await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'), { 'ucp-agent': 'profile="https://169.254.169.254/latest/meta-data"' });
    expect(other.body.ucp.version).toBe('2026-08-25');
    expect(s.fetches).toHaveLength(1);
    expect((await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'), { 'ucp-agent': 'profile="http://agent.example/.well-known/ucp"' })).body.code).toBe('invalid_profile_url');
    const down = shop({ platforms: ['agent.example'], fetch: (async () => new Response('no', { status: 500 })) as typeof fetch });
    expect(await down.u('POST', '/ucp/checkout-sessions', down.lines('ticket'))).toMatchObject({ status: 424, body: { code: 'profile_unreachable' } });
    const junk = shop({ platforms: ['agent.example'], fetch: (async () => new Response('not json', { status: 200 })) as typeof fetch });
    expect(await junk.u('POST', '/ucp/checkout-sessions', junk.lines('ticket'))).toMatchObject({ status: 422, body: { code: 'profile_malformed' } });
    // A local test platform over plain http, because it was listed by name.
    const local = shop({ platforms: ['localhost'] });
    expect((await local.u('POST', '/ucp/checkout-sessions', local.lines('ticket'), { 'ucp-agent': 'profile="http://localhost:8285/.well-known/ucp"' })).status).toBe(201);
    expect(local.fetches).toEqual(['http://localhost:8285/.well-known/ucp']);
  });
});

describe('UCP from actions: catalogue, from the business\'s own search and lookup actions', () => {
  it('is listed and answered only when given', async () => {
    const s = shop();
    const p = s.ucp.profile('https://prints.example') as Body;
    expect(Object.keys(p.ucp.capabilities)).toEqual(ALL_CAPS);
    expect(p.keys).toEqual([{ kty: 'EC', crv: 'P-256', x: KEY.x, y: KEY.y, kid: 'prints-2026-12', alg: 'ES256', use: 'sig' }]);
    expect(JSON.stringify(p)).not.toContain(KEY.d);
    const leaf = (await (await s.ucp.handler(new Request('https://prints.example/ucp/2026-04-08/.well-known/ucp'))).json()) as Body;
    expect(valid('ucp.json#/$defs/business_schema', leaf.ucp)).toBeNull();
    expect(leaf.signing_keys).toEqual(p.keys);
    expect(valid0825('profile.json#/$defs/business_schema', p)).toBeNull();
    const inn = setup();
    expect((await inn.u('POST', '/ucp/catalog/search', { query: 'sea' })).status).toBe(404);
    expect((await inn.u('GET', '/ucp/orders/B-1001')).status).toBe(404);
  });

  it('search, lookup and get product, in the official 2026-04-08 shapes', async () => {
    const s = shop({}, PLATFORM('2026-04-08'));
    const found = await s.u('POST', '/ucp/catalog/search', { query: 'tide' });
    expect(found.body.products).toEqual([expect.objectContaining({ id: 'tide', title: 'Tide print', price_range: { min: { amount: 2500, currency: 'GBP' }, max: { amount: 4000, currency: 'GBP' } }, variants: [expect.objectContaining({ id: 'tide-a4' }), expect.objectContaining({ id: 'tide-a3' })] })]);
    expect(valid('shopping/catalog_search.json#/$defs/search_response', found.body)).toBeNull();
    const cheap = await s.u('POST', '/ucp/catalog/search', { query: 'print', filters: { price: { max: 2000 } } });
    expect(cheap.body.products.map((x: Body) => x.id)).toEqual(['gull-a4']);
    const looked = await s.u('POST', '/ucp/catalog/lookup', { ids: ['tide-a3', 'gull-a4', 'nothing'] });
    expect(looked.body.products.map((x: Body) => [x.id, x.variants.map((v: Body) => v.id)])).toEqual([['tide', ['tide-a3']], ['gull-a4', ['gull-a4']]]);
    expect(valid('shopping/catalog_lookup.json#/$defs/lookup_response', looked.body)).toBeNull();
    const one = await s.u('POST', '/ucp/catalog/product', { id: 'tide', selected: [{ name: 'Size', label: 'A3' }] });
    expect(one.body.product).toMatchObject({ id: 'tide', selected: [{ name: 'Size', label: 'A3' }], variants: [{ id: 'tide-a3' }] });
    expect(valid('shopping/catalog_lookup.json#/$defs/get_product_response', one.body)).toBeNull();
    const missing = await s.u('POST', '/ucp/catalog/product', { id: 'nothing' });
    expect(missing).toMatchObject({ status: 200, body: { ucp: { status: 'error' }, messages: [{ code: 'not_found' }] } });
    expect(valid('shopping/types/error_response.json', missing.body)).toBeNull();
    expect((await s.u('POST', '/ucp/catalog/search', {})).status).toBe(400);
    expect((await s.u('POST', '/ucp/catalog/lookup', { ids: Array.from({ length: 51 }, (_, i) => `x${i}`) })).status).toBe(400);
  });
});

describe('UCP from actions: what kind of business', () => {
  it('goods are delivered: options and their prices come from the business\'s own delivery action, and the order action is told what was chosen', async () => {
    const s = shop({}, PLATFORM('2026-04-08'));
    const c = (await s.u('POST', '/ucp/checkout-sessions', s.lines('tide-a4'))).body;
    expect(c.status).toBe('incomplete'); // a delivery is needed and not chosen yet
    const withAddress = (await s.u('PUT', `/ucp/checkout-sessions/${c.id}`, s.ship(c))).body;
    expect(withAddress.fulfillment.methods[0].groups[0].options.map((x: Body) => [x.id, x.totals.at(-1).amount])).toEqual([['standard', 395], ['express', 995]]);
    expect(valid('shopping/checkout.json', withAddress)).toBeNull();
    const chosen = (await s.u('PUT', `/ucp/checkout-sessions/${c.id}`, s.ship(withAddress, 'express'))).body;
    expect(chosen).toMatchObject({ status: 'ready_for_complete', totals: [{ type: 'subtotal', amount: 2500 }, { type: 'fulfillment', amount: 995 }, { type: 'total', amount: 3495 }] });
    expect(valid('shopping/checkout.json', chosen)).toBeNull();
    expect(chosen.fulfillment.methods[0].destinations[0].type).toBeUndefined(); // 2026-04-08 has no type on a destination
    const done = (await s.u('POST', `/ucp/checkout-sessions/${c.id}/complete`, s.SANDBOX())).body;
    expect(done.status).toBe('completed');
    expect(s.placed[0]!.input).toEqual({ items: [{ id: 'tide-a4', quantity: 1 }], email: 'ada@buyer.test', address: { first_name: 'Ada', street_address: '1 Quay Street', address_locality: 'Whitby', postal_code: 'YO21 1AA', address_country: 'GB' }, delivery: 'express' });
    // Somewhere the business does not deliver: its own answer.
    const far = (await s.u('POST', '/ucp/checkout-sessions', s.lines('gull-a4'))).body;
    const nowhere = (await s.u('PUT', `/ucp/checkout-sessions/${far.id}`, { ...s.ship(far), fulfillment: { methods: [{ type: 'shipping', destinations: [{ ...ADDRESS, address_country: 'FR' }], selected_destination_id: 'home' }] } })).body;
    expect(nowhere.messages.map((m: Body) => m.code)).toContain('address_undeliverable');
  });

  it('a service, a booking or an e-ticket is never asked for a delivery; goods without a delivery action cannot complete, and say so', async () => {
    const s = shop();
    const ticket = (await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'))).body;
    expect(ticket.status).toBe('ready_for_complete');
    expect(ticket.fulfillment).toBeUndefined();
    expect((await setup().u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'))).body.fulfillment).toBeUndefined();
    const noDelivery = shop({ fulfilment: undefined });
    expect(Object.keys((noDelivery.ucp.profile('https://prints.example') as Body).ucp.capabilities)).not.toContain('dev.ucp.shopping.fulfillment');
    expect((await noDelivery.u('POST', '/ucp/checkout-sessions', noDelivery.lines('tide-a4'))).body).toMatchObject({ status: 'incomplete', messages: [{ code: 'fulfillment_required' }] });
    expect((await noDelivery.u('POST', '/ucp/checkout-sessions', { ...noDelivery.lines('tide-a4'), fulfillment: { methods: [{ type: 'shipping', destinations: [ADDRESS] }] } })).status).toBe(400);
  });
});

describe('UCP from actions: orders', () => {
  const placeOne = async (s: ReturnType<typeof shop>, proof = 'good') => {
    const c = (await s.u('POST', '/ucp/checkout-sessions', s.lines('tide-a4'), { 'x-proof': proof })).body;
    const a = (await s.u('PUT', `/ucp/checkout-sessions/${c.id}`, s.ship(c), { 'x-proof': proof })).body;
    await s.u('PUT', `/ucp/checkout-sessions/${c.id}`, s.ship(a, 'standard'), { 'x-proof': proof });
    return (await s.u('POST', `/ucp/checkout-sessions/${c.id}/complete`, s.SANDBOX(), { 'x-proof': proof })).body;
  };

  it('get order: the full order, only for the agent that placed it, in the official 2026-04-08 shape', async () => {
    const s = shop({}, PLATFORM('2026-04-08'));
    const done = await placeOne(s);
    const ref = done.order.id as string;
    const got = await s.u('GET', `/ucp/orders/${ref}`);
    expect(got.body).toMatchObject({ ucp: { version: '2026-04-08' }, id: ref, checkout_id: done.id, permalink_url: `https://prints.example/orders/${ref}`, currency: 'GBP', line_items: [{ item: { id: 'tide-a4' }, quantity: { total: 1, fulfilled: 0 }, status: 'processing' }], fulfillment: { expectations: [{ method_type: 'shipping', destination: { postal_code: 'YO21 1AA' }, description: 'Second class post' }], events: [] } });
    expect(valid('shopping/order.json', got.body)).toBeNull();
    // Another agent, or nobody proven, is told there is no such order.
    expect((await s.u('GET', `/ucp/orders/${ref}`, undefined, { 'x-proof': 'other' })).body.messages[0].code).toBe('not_found');
    expect((await s.u('GET', `/ucp/orders/${ref}`, undefined, { 'x-proof': '' })).body.messages[0].code).toBe('not_found');
    expect(valid('shopping/types/error_response.json', (await s.u('GET', '/ucp/orders/P-9999')).body)).toBeNull();
  });

  it('the platform is told: a signed "order created" webhook in its release, then each change the business reports', async () => {
    const s = shop({}, PLATFORM('2026-04-08'));
    const done = await placeOne(s);
    const ref = done.order.id as string;
    await sleep(5);
    expect(s.hooks).toHaveLength(1);
    const h = s.hooks[0]!;
    expect(h.url).toBe('https://agent.example/hooks/orders');
    expect(h.headers).toMatchObject({ 'content-type': 'application/json', 'ucp-agent': 'profile="https://prints.example/ucp/2026-04-08/.well-known/ucp"', 'webhook-id': expect.stringMatching(/^wh_/), 'webhook-timestamp': expect.stringMatching(/^\d+$/), 'signature-input': expect.stringContaining('keyid="prints-2026-12"'), signature: expect.stringMatching(/^sig1=:/) });
    expect(h.headers['content-digest']).toBe(`sha-256=:${createHash('sha256').update(h.body).digest('base64')}:`);
    const body = JSON.parse(h.body) as Body;
    expect(body).toMatchObject({ ucp: { version: '2026-04-08' }, id: ref, checkout_id: done.id });
    expect(valid('shopping/order.json', body)).toBeNull();
    expect(s.told).toEqual([{ reference: ref, webhookId: h.headers['webhook-id'], status: 'delivered', attempts: 1 }]);
    // Completing again is the same order and tells nobody twice.
    await s.u('POST', `/ucp/checkout-sessions/${done.id}/complete`, s.SANDBOX());
    expect(s.hooks).toHaveLength(1);
    s.status.set(ref, { events: [{ id: 'ev_1', type: 'shipped', occurredAt: '2026-12-22T10:00:00Z', trackingNumber: 'RM123', trackingUrl: 'https://track.example/RM123', carrier: 'Royal Mail' }] });
    expect(await s.ucp.orderUpdated(ref)).toBe(true);
    await sleep(5);
    const update = JSON.parse(s.hooks[1]!.body) as Body;
    expect(update.line_items[0]).toMatchObject({ status: 'fulfilled', quantity: { total: 1, fulfilled: 1 } });
    expect(update.fulfillment.events).toEqual([{ id: 'ev_1', type: 'shipped', occurred_at: '2026-12-22T10:00:00.000Z', line_items: [{ id: update.line_items[0].id, quantity: 1 }], tracking_number: 'RM123', carrier: 'Royal Mail', tracking_url: 'https://track.example/RM123' }]);
    expect(valid('shopping/order.json', update)).toBeNull();
    expect(s.hooks[1]!.headers['webhook-id']).not.toBe(h.headers['webhook-id']);
    expect(await s.ucp.orderUpdated('P-9999')).toBe(false);
  });

  it('nobody to tell: a platform without a webhook, or not listed, gets no webhook; a key that is not P-256 stops start-up', async () => {
    const quiet = shop({}, PLATFORM('2026-08-25', ALL_CAPS, null));
    const q = await placeOne(quiet);
    expect(q.status).toBe('completed');
    expect(valid0825('shopping/checkout.json', q)).toBeNull();
    expect(valid0825('shopping/order.json', (await quiet.u('GET', `/ucp/orders/${q.order.id}`)).body)).toBeNull();
    expect(valid0825('shopping/catalog_search.json#/$defs/search_response', (await quiet.u('POST', '/ucp/catalog/search', { query: 'tide' })).body)).toBeNull();
    expect(valid0825('shopping/catalog_lookup.json#/$defs/get_product_response', (await quiet.u('POST', '/ucp/catalog/product', { id: 'tide-a3' })).body)).toBeNull();
    const unlisted = shop({}, null);
    expect((await placeOne(unlisted)).status).toBe('completed');
    await sleep(5);
    expect(quiet.hooks.length + unlisted.hooks.length).toBe(0);
    expect(() => shop({ orders: { action: 'print_order_status', input: (r) => ({ reference: r }), read: (r) => r as Body, signingKey: { ...KEY, crv: 'P-384' as 'P-256' } } })).toThrow(/P-256/);
    expect(() => shop({ orders: { action: 'print_order_status', input: (r) => ({ reference: r }), read: (r) => r as Body, signingKey: { ...KEY, d: KEY.x } } })).toThrow(/signingKey/);
  });

  it('a webhook the platform does not take is tried again, then given up, and the business is told', async () => {
    const w = { url: 'https://agent.example/hooks', headers: {}, body: '{}', id: 'wh_1' };
    let calls = 0;
    const flaky = (async () => new Response(null, { status: ++calls < 3 ? 503 : 200 })) as typeof fetch;
    const told: Body[] = [];
    await deliver(w, flaky, (r) => told.push(r), [1, 1]);
    expect(told).toEqual([{ webhookId: 'wh_1', status: 'delivered', attempts: 3 }]);
    await deliver(w, (async () => { throw new Error('down'); }) as typeof fetch, (r) => told.push(r), [1, 1]);
    expect(told[1]).toEqual({ webhookId: 'wh_1', status: 'failed', attempts: 3 });
  });
});

describe('UCP from actions: payment, as HereWide\'s gateway does it', () => {
  it('the sandbox provider: success_token pays nothing and orders; fail_token orders nothing; the order action never sees a token', async () => {
    const s = shop();
    const c = (await s.u('POST', '/ucp/checkout-sessions', s.lines('ticket'))).body;
    const no = (await s.u('POST', `/ucp/checkout-sessions/${c.id}/complete`, s.SANDBOX('fail_token'))).body;
    expect(no).toMatchObject({ status: 'ready_for_complete', messages: [{ code: 'payment_failed', content: expect.stringMatching(/declined.*Nothing was ordered/) }] });
    expect(s.placed).toHaveLength(0);
    const yes = (await s.u('POST', `/ucp/checkout-sessions/${c.id}/complete`, s.SANDBOX())).body;
    expect(yes.status).toBe('completed');
    expect(s.placed[0]!.payment).toEqual({ handlerId: 'mock_payment_handler', instrumentId: 'instr_1', type: 'card', token: null, credentialType: null, provider: 'sandbox', reference: expect.stringMatching(/^sbx_/), status: 'authorised', amountMinor: 900, currency: 'GBP', sandbox: true });
  });

  it('a handler with no provider takes no credential; a provider\'s refusal or failure never carries the credential back', async () => {
    const s = setup();
    const id = (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04', 'ada@guest.test'), { 'x-proof': 'good' })).body.id;
    const raw = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'd1', handler_id: 'desk', type: 'pay_at_desk', credential: { type: 'token', token: 'tok_raw_card_0000000' } }] } }, { 'x-proof': 'good' });
    expect(raw.body.messages[0]).toMatchObject({ code: 'payment_failed' });
    const declined = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'c1', handler_id: 'card', type: 'card', credential: { type: 'token', token: 'tok_declined_000000' } }] } }, { 'x-proof': 'good' });
    expect(declined.body.messages[0]).toMatchObject({ code: 'payment_failed', content: 'The payment was declined. Nothing was ordered.' });
    const broken = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'c1', handler_id: 'card', type: 'card', credential: { type: 'token', token: 'tok_boom' } }] } }, { 'x-proof': 'good' });
    expect(broken.body.messages[0]).toMatchObject({ code: 'payment_failed', content: 'The payment could not be taken, so nothing was ordered. Try this same checkout again.' });
    expect(s.api.bookings()).toHaveLength(0);
    expect(JSON.stringify([raw, declined, broken, s.events, s.errors])).not.toMatch(/tok_raw_card|tok_declined|tok_boom/);
    // Paying at the desk: no credential, so nothing to redeem; the booking is made with no payment taken.
    const desk = await s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'd1', handler_id: 'desk', type: 'pay_at_desk' }] } }, { 'x-proof': 'good' });
    expect(desk.body.status).toBe('completed');
    expect(s.payments).toEqual([{ handlerId: 'desk', instrumentId: 'd1', type: 'pay_at_desk', token: null, credentialType: null }]);
  });

  it('real payments are refused unless the business says it takes them with its own provider; the sandbox never runs in production', () => {
    const base = (): UcpOptions => ({ price: { action: 'print_price', input: () => ({}), read: () => null }, order: { action: 'order_prints', input: () => ({}) }, paymentHandlers: { 'com.example.card': [{ id: 'card', version: '2026-08-25' }] }, links: { termsOfService: 'https://x.example/t', privacyPolicy: 'https://x.example/p' }, orderUrl: (r) => `https://x.example/${r}` });
    const a = shop().actions;
    const own = { name: 'own-psp', sandbox: false, authorise: async () => ({ status: 'authorised' as const, reference: 'r1' }) };
    expect(() => a.ucp('/ucp', { ...base(), payments: { card: own } })).toThrow(/realPayments: true/);
    expect(() => a.ucp('/ucp', { ...base(), payments: { card: own }, realPayments: true })).not.toThrow();
    expect(() => a.ucp('/ucp', { ...base(), payments: { other: 'sandbox' } })).toThrow(/not the id of a payment handler/);
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try { expect(() => a.ucp('/ucp', { ...base(), payments: { card: 'sandbox' } })).toThrow(/production/); } finally { process.env.NODE_ENV = env; }
  });
});

describe('UCP from actions: Idempotency-Key and closed checkouts (found by the official UCP conformance suite)', () => {
  it('the same key and body is the same request, answered as the first time; the same key with another body is refused with 409', async () => {
    const s = setup();
    const H = { 'x-proof': 'good', 'idempotency-key': 'idem-create-7f3a9c1e2b' };
    const first = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04'), H);
    const again = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-04'), H);
    expect(first.status).toBe(201);
    expect(again).toEqual(first); // one checkout, not two
    const other = await s.u('POST', '/ucp/checkout-sessions', checkout('garden', '2027-06-04'), H);
    expect([other.status, other.body.code]).toEqual([409, 'idempotency_conflict']);
    // Another caller's identical key is its own request.
    const stranger = await s.u('POST', '/ucp/checkout-sessions', checkout('garden', '2027-06-04'), { 'idempotency-key': 'idem-create-7f3a9c1e2b' });
    expect(stranger.status).toBe(201);
  });
  it('cancelling twice says the checkout was already cancelled', async () => {
    const s = setup();
    const c = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-05'), { 'x-proof': 'good' });
    await s.u('POST', `/ucp/checkout-sessions/${c.body.id}/cancel`, {}, { 'x-proof': 'good' });
    const twice = await s.u('POST', `/ucp/checkout-sessions/${c.body.id}/cancel`, {}, { 'x-proof': 'good' });
    expect(twice.body.messages).toContainEqual(expect.objectContaining({ type: 'error', code: 'invalid_state', path: '$.status', content: 'This checkout was already cancelled.' }));
  });
});

describe('fromOpenAPI: your API asked as the person the call is for', () => {
  it('headers(context) gets the call context: the signed-in person reaches your API with your own credential for them; request() gets null', async () => {
    const seen: Array<{ who: unknown; auth: string | null }> = [];
    const api = fromOpenAPI(SPEC, {
      baseUrl: 'https://api.inn.example', timeoutMs: 300,
      handler: async (r) => { seen.push({ who: null, auth: r.headers.get('authorization') }); return Response.json({ room: 'sea', night: '2027-06-04', name: 'Sea room', price_minor: 14000, currency: 'GBP', available: true, note: null }); },
      headers: (ctx) => ({ authorization: ctx?.user ? `Bearer for-${(ctx.user as { id: string }).id}` : 'Bearer inn-secret' }),
      operations: { getRoomPrice: { access: 'signed-in', name: 'room_price' } },
    });
    const a = createActions<{ id: string }>({ standalone: true, user: (r) => (r.headers.get('x-user') ? { id: r.headers.get('x-user')! } : null) });
    for (const d of api.definitions) a.define(d as never);
    const { POST } = a.http('/api/actions');
    await POST(new Request('https://inn.example/api/actions/room_price', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'ada' }, body: JSON.stringify({ room: 'sea', night: '2027-06-04' }) }));
    await api.request('getRoomPrice', { room: 'sea', night: '2027-06-04' });
    expect(seen.map((s) => s.auth)).toEqual(['Bearer for-ada', 'Bearer inn-secret']);
  });
});

describe('UCP Idempotency-Key and the owner\'s approval (found by the public benchmark run, 21 December 2026)', () => {
  it('a Complete waiting for approval is not kept under its key: the same key after the approval completes it, once', async () => {
    const ok = new Set<string>();
    const s = setup({ actions: { policy: (q) => (q.risk !== 'purchase' || ok.has(q.termsHash) ? 'allow' : (ok.add(`asked:${q.termsHash}`), 'wait')) } });
    const H = { 'x-proof': 'good' };
    const c = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', '2027-06-09', 'ada@guest.test'), H);
    const key = { ...H, 'idempotency-key': 'complete-approval-7f3a9c' };
    const first = await s.u('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, s.PAY, key);
    expect(first.body.status).toBe('complete_in_progress');
    for (const k of [...ok]) if (k.startsWith('asked:')) ok.add(k.slice(6));
    const again = await s.u('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, s.PAY, key);
    expect(again.body.status).toBe('completed');
    const third = await s.u('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, s.PAY, key);
    expect(third.body).toEqual(again.body);
    expect(s.api.bookings()).toHaveLength(1);
  });
});

describe('a customer\'s own permission over UCP, on the business\'s own server', () => {
  const GUESTS: Record<string, { id: string }> = { ada: { id: 'ada' } };
  /** Who the booking was made for, by the inn's own code. */
  const withGrants = () => setup({ actions: { userId: (u) => (u as { id: string }).id, grants: { audience: 'https://inn.example/api/actions', signingKey: grantKey().privateKey, user: (id) => GUESTS[id] ?? null } } });
  const permit = (s: ReturnType<typeof setup>, limits: Record<string, unknown>, agent = 'agent.example') => s.actions.grants.issue({ user: GUESTS.ada!, agent, actions: ['room_price', 'book_room'], limits: { currency: 'GBP', ...limits }, expiresIn: 3600 });
  const buy = async (s: ReturnType<typeof setup>, night_: string, token: string, headers: Record<string, string> = { 'x-proof': 'good' }) => {
    const H = { ...headers, authorization: `Bearer ${token}` };
    const c = await s.u('POST', '/ucp/checkout-sessions', checkout('sea', night_, 'ada@guest.test'), H);
    return c.body.id ? s.u('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, s.PAY, { ...H, 'idempotency-key': `grant-${night_}-0000000` }) : c;
  };
  const refused = (r: { status: number; body: Body }) => r.body.status !== 'completed';

  it('orders within it, and is refused before anything is paid once it is over a limit, withdrawn, or in another agent\'s hands', async () => {
    const s = withGrants(); const g = await permit(s, { maxAmountMinor: 20_000 });
    expect((await buy(s, '2027-06-04', g.token)).body.status).toBe('completed');
    expect(s.events.filter((e) => e.action === 'book_room').map((e) => [e.via, e.agent, e.status])).toEqual([['ucp', 'agent.example', 'done']]);
    const [paid, booked] = [s.seen.length, s.api.bookings().length]; expect([paid, booked]).toEqual([1, 1]);
    const small = await permit(s, { maxAmountMinor: 100 });
    expect(refused(await buy(s, '2027-06-05', small.token))).toBe(true); expect(s.seen).toHaveLength(paid);
    expect(refused(await buy(s, '2027-06-06', g.token, { 'x-proof': 'other' }))).toBe(true); expect(s.seen).toHaveLength(paid); // stolen
    expect(refused(await buy(s, '2027-06-07', g.token, {}))).toBe(true); expect(s.seen).toHaveLength(paid); // nobody proved who is asking
    await s.actions.grants.revoke(g.id);
    expect(refused(await buy(s, '2027-06-08', g.token))).toBe(true);
    expect([s.seen.length, s.api.bookings().length]).toEqual([paid, booked]);
  });

  it('is one permission whatever way it is used: what was spent over REST is gone over UCP, and the other way round', async () => {
    const s = withGrants(); const g = await permit(s, { maxAmountMinor: 20_000, maxTotalMinor: 30_000 }); // two nights at £140
    const H = { 'x-proof': 'good', authorization: `Bearer ${g.token}` };
    expect(await s.rest('book_room', night('sea', '2027-07-01'), { ...H, 'idempotency-key': 'grant-rest-00000001' })).toMatchObject({ body: { status: 'done' } });
    expect((await buy(s, '2027-07-02', g.token)).body.status).toBe('completed');
    expect(refused(await buy(s, '2027-07-03', g.token))).toBe(true);
    expect(await s.rest('book_room', night('sea', '2027-07-04'), { ...H, 'idempotency-key': 'grant-rest-00000002' })).toMatchObject({ body: { status: 'refused', reason: 'grant_limit' } });
    expect(s.api.bookings()).toHaveLength(2);
  });
});

describe('money last: the payment provider is asked only when everything else has said yes', () => {
  const H = { 'x-proof': 'good' };
  const open = async (s: ReturnType<typeof setup>, n: string) => (await s.u('POST', '/ucp/checkout-sessions', checkout('sea', n, 'ada@guest.test'), H)).body.id as string;
  it('an order that waits for the owner holds no money; approved, it is paid once and booked once', async () => {
    let approved = false;
    const s = setup({ actions: { policy: (q) => (q.risk !== 'purchase' || approved ? 'allow' : 'wait') } });
    const id = await open(s, '2027-08-01'); const complete = () => s.u('POST', `/ucp/checkout-sessions/${id}/complete`, s.PAY, { ...H, 'idempotency-key': 'money-last-00000001' });
    for (let n = 0; n < 3; n += 1) expect((await complete()).body.messages.at(-1).code).toBe('approval_required');
    expect(s.seen).toEqual([]);
    approved = true;
    expect((await complete()).body.status).toBe('completed'); expect((await complete()).body.status).toBe('completed');
    expect([s.seen.length, s.api.bookings().length]).toEqual([1, 1]);
  });

  it('neither does one the business refuses, one whose price has moved, or one over its own limit', async () => {
    const no = setup({ actions: { policy: (q) => (q.risk === 'purchase' ? 'refuse' : 'allow') } });
    expect((await no.u('POST', `/ucp/checkout-sessions/${await open(no, '2027-08-02')}/complete`, no.PAY, H)).body.messages.at(-1).code).toBe('declined');
    const small = setup({ actions: { limits: { currency: 'GBP', maxAmountMinor: 100 } } });
    expect((await small.u('POST', `/ucp/checkout-sessions/${await open(small, '2027-08-03')}/complete`, small.PAY, H)).body.messages.at(-1).code).toBe('over_order_limit');
    const moved = setup(); const id = await open(moved, '2027-08-04'); moved.api.state.price.sea = 99_900;
    expect((await moved.u('POST', `/ucp/checkout-sessions/${id}/complete`, moved.PAY, H)).body.messages.at(-1).code).toBe('price_changed');
    for (const s of [no, small, moved]) expect([s.seen, s.api.bookings()]).toEqual([[], []]);
  });

  it('a declined card frees the request: the same checkout goes through with another one', async () => {
    const s = setup(); const id = await open(s, '2027-08-05'); const with_ = (token: string) => s.u('POST', `/ucp/checkout-sessions/${id}/complete`, { payment: { instruments: [{ id: 'c', handler_id: 'card', type: 'card', credential: { type: 'token', token } }] } }, H);
    for (const bad of ['tok_declined_000000', 'tok_boom']) expect((await with_(bad)).body).toMatchObject({ status: 'ready_for_complete', messages: [{ code: 'payment_failed' }] });
    expect(s.api.bookings()).toHaveLength(0);
    expect((await with_('tok_secret_123')).body.status).toBe('completed'); expect(s.api.bookings()).toHaveLength(1);
    expect(JSON.stringify([s.events, s.errors])).not.toMatch(/tok_/);
  });
});

// 25 December 2026, found by the sixteenth independent reader: what run gives back was read with care for a change and not for a read.
describe('a read over HTTP, and what its function gives back', () => {
  const later = () => new Promise<never>((_, no) => { setTimeout(() => no(new Error('failed later')), 5); });
  const read = async (gives: () => unknown) => {
    const errors: string[] = [], ended: string[] = [], seen = (e: unknown) => { ended.push(String((e as Error)?.message ?? e)); };
    const a = createActions({ standalone: true, onError: (e) => { errors.push((e as Error).message); } });
    a.define({ name: 'orders', description: 'Lists orders.', risk: 'read', access: 'public', input: {}, run: () => gives() as never });
    process.on('unhandledRejection', seen);
    try {
      const r = await a.http('/api/actions').handler(new Request('https://inn.example/api/actions/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
      const body = (await r.json()) as Body; await sleep(40); return { status: r.status, body, errors, ended };
    } finally { process.off('unhandledRejection', seen); }
  };
  it('a promise inside the result is left out and said, and ends nothing; a number as reference is text', async () => {
    const r = await read(() => ({ reference: 42, result: { open: 2, rows: later() } }));
    expect(r).toMatchObject({ status: 200, body: { status: 'done', reference: '42', result: { open: 2 } }, ended: [] }); expect(r.body.result).not.toHaveProperty('rows'); expect(r.errors.join()).toMatch(/run gave back a promise inside its result/);
    expect(await read(() => ({ reference: later(), result: [1] }))).toMatchObject({ status: 200, body: { status: 'done', result: [1] }, ended: [] });
  });
  it('a result that cannot be read at all is answered as that, never as done with nothing: the result itself a promise, a BigInt, a circle, a field that throws', async () => {
    const circle: Body = {}; circle.x = circle;
    for (const [what, gives, line] of [['a promise', () => ({ result: later() }), /a promise as its result/], ['a BigInt', () => ({ result: { n: 1n } }), /BigInt/], ['a circle', () => ({ result: circle }), /circular/], ['a getter', () => ({ get result(): never { throw new Error('not loaded'); } }), /not loaded/]] as const) {
      const r = await read(gives); expect(r, what).toMatchObject({ status: 409, body: { status: 'failed', message: 'This could not be read just now.' }, ended: [] }); expect(r.errors.join(), what).toMatch(line);
    }
    expect(await read(() => undefined), 'nothing given back is nothing to read').toMatchObject({ status: 200, body: { status: 'done' }, errors: [] });
  });
});
