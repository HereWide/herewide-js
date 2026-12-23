// One business, every way in, one set of rules. Runs offline on 127.0.0.1 and prints what happens.
//
//   npx tsx examples/unified-operations/run.mjs      (from the repository root)
//
// 1. Harbour Inn's existing REST API starts, unchanged (existing-api.mjs).
// 2. Its OpenAPI description is imported into HereWide Actions: three operations named and offered, one named for the owner only, one not named.
// 3. The same operations are used over REST, by an MCP client (the official TypeScript SDK) and through a UCP checkout.
// 4. The same booking asked again through another interface is the same booking.
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createActions, fromOpenAPI, NotDone } from 'herewide/actions';
import { API_KEY, description, startExistingApi } from './existing-api.mjs';

const say = (title, value) => console.log(`\n${title}\n  ${typeof value === 'string' ? value : JSON.stringify(value)}`);
const api = await startExistingApi();

// ------------------------------------------------------------------ the business's HereWide Actions file

const actions = createActions({
  business: { name: 'Harbour Inn', about: 'Rooms by the night (an invented inn)' },
  standalone: true, // nothing is sent to HereWide in this demonstration
  onEvent: (e) => events.push(`${e.via.padEnd(4)} ${e.action.padEnd(14)} ${e.status}${e.again ? ' (again)' : ''}${e.reference ? ` ${e.reference}` : ''}`),
});
const events = [];

const inn = fromOpenAPI(description, {
  baseUrl: api.url,
  headers: () => ({ authorization: `Bearer ${API_KEY}` }), // the inn's own key: sent to its API only, never shown to an agent
  // The inn's description declares no security, but its API needs the inn's key. Letting agents use that key for prices, bookings and cancellations is
  // the inn's own decision, said with exposeProtected: without it, a caller who is not a signed-in person is sent without the key.
  operations: {
    getRoomPrice: { access: 'public', name: 'room_price', exposeProtected: true },
    createBooking: {
      access: 'verified-agent', risk: 'purchase', rule: 'book', name: 'book_room', reference: 'booking_number', exposeProtected: true,
      // The price is the inn's own, looked up on its own API: never the agent's.
      terms: async ({ room, night }) => { const q = await inn.request('getRoomPrice', { room, night }); return { amountMinor: q.price_minor, currency: q.currency, quantity: 1, summary: `${q.name}, ${night}` }; },
    },
    cancelBooking: { access: 'verified-agent', name: 'cancel_booking', exposeProtected: true },
    exportGuests: {}, // named without access: for the owner's own code, offered to nobody
    // sendEnquiry is not named: not imported at all
  },
});
for (const d of inn.definitions) actions.define(d);

// Who an agent is. DEMONSTRATION ONLY: a shared header. A real site proves agents with verifySignatures (RFC 9421).
const agents = async (r) => (r.headers.get('x-demo-agent') === 'trusted-demo-agent' ? { name: 'demo-agent.example' } : null);
const AGENT = { 'x-demo-agent': 'trusted-demo-agent' };

const http = actions.http('/api/actions', { agents, server: { name: 'Harbour Inn' } });
const ucp = actions.ucp('/ucp', {
  price: { action: 'room_price', input: ({ id }) => { const [room, night] = id.split(':'); return { room, night }; }, read: (q) => ({ title: `${q.name}, ${q.night}`, unitPriceMinor: q.price_minor, currency: q.currency, available: q.available }) },
  order: { action: 'book_room', input: (o) => { if (o.lines.length !== 1 || o.lines[0].quantity !== 1) throw new NotDone('One room and one night per booking.'); const [room, night] = o.lines[0].id.split(':'); return { room, night, guest_email: o.buyer?.email }; } },
  paymentHandlers: { 'com.example.pay_at_desk': [{ id: 'desk', version: '2026-08-25', config: { note: 'Paid at the desk on arrival (demonstration)' } }] },
  links: { termsOfService: 'https://harbour-inn.example/terms', privacyPolicy: 'https://harbour-inn.example/privacy' },
  orderUrl: (n) => `https://harbour-inn.example/bookings/${n}`,
  agents,
});

// ------------------------------------------------------------------ the business's server (plain Node)

const site = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, ...(raw ? { body: raw } : {}) });
  const path = new URL(request.url).pathname;
  const answer = path === '/.well-known/ucp' || path.startsWith('/ucp/') ? await ucp.handler(request) : await http.handler(request);
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(Buffer.from(await answer.arrayBuffer()));
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;
const call = async (method, path, body, headers = {}) => { const r = await fetch(`${SITE}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: r.status, body: await r.json() }; };

try {
  console.log(`Harbour Inn's existing API: ${api.url} (${Object.keys(description.paths).length} paths). Its site with HereWide Actions: ${SITE}`);

  say('What is offered (GET /api/actions): named and given an access, nothing else', (await call('GET', '/api/actions', undefined, AGENT)).body.actions.map((a) => `${a.name} (${a.risk})`).join(', '));

  say('REST: POST /api/actions/room_price', (await call('POST', '/api/actions/room_price', { room: 'sea', night: '2027-06-04' })).body);

  const mcp = new Client({ name: 'demo-agent', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${SITE}/api/actions/mcp`), { requestInit: { headers: AGENT } }));
  say('MCP (official SDK): tools/list', (await mcp.listTools()).tools.map((t) => t.name).join(', '));
  say('MCP: tools/call room_price', (await mcp.callTool({ name: 'room_price', arguments: { room: 'garden', night: '2027-06-04' } })).structuredContent);

  const profile = (await call('GET', '/.well-known/ucp')).body;
  say('UCP: GET /.well-known/ucp, capabilities (checkout only: cancelling and enquiries are not UCP capabilities)', Object.keys(profile.ucp.capabilities));
  const ucpAgent = { ...AGENT, 'ucp-agent': 'profile="https://demo-agent.example/.well-known/ucp"' };
  const created = (await call('POST', '/ucp/checkout-sessions', { line_items: [{ item: { id: 'sea:2027-06-04', price: 1 }, quantity: 1 }], buyer: { email: 'ada@guest.example' } }, ucpAgent)).body;
  say('UCP: create checkout (the agent said the price was 1p; the inn says otherwise)', { status: created.status, total: created.totals.at(-1), line: created.line_items[0].item });
  const REQUEST_ID = 'demo-booking-0000000001';
  const pay = { payment: { instruments: [{ id: 'pi_1', handler_id: 'desk', type: 'pay_at_desk', selected: true }] } };
  const done = (await call('POST', `/ucp/checkout-sessions/${created.id}/complete`, pay, { ...ucpAgent, 'idempotency-key': REQUEST_ID })).body;
  say('UCP: complete', { status: done.status, order: done.order });

  say('REST: the same booking with the same request id (a retry by another client of the same agent)', (await call('POST', '/api/actions/book_room', { room: 'sea', night: '2027-06-04', guest_email: 'ada@guest.example' }, { ...AGENT, 'idempotency-key': REQUEST_ID })).body);
  say('MCP: and again', (await mcp.callTool({ name: 'book_room', arguments: { room: 'sea', night: '2027-06-04', guest_email: 'ada@guest.example', request_id: REQUEST_ID } })).structuredContent);

  say('REST without proof of who is calling', (await call('POST', '/api/actions/book_room', { room: 'garden', night: '2027-06-05', guest_email: 'bo@guest.example' }, { 'idempotency-key': 'demo-booking-0000000002' })).body);
  say('REST: the owner\'s export, named without access', (await call('POST', '/api/actions/export_guests', {}, AGENT)));
  say('MCP: cancel the booking (not a UCP capability: it stays on REST, MCP and WebMCP)', (await mcp.callTool({ name: 'cancel_booking', arguments: { booking: done.order.id, request_id: 'demo-cancel-000000001' } })).structuredContent);

  await mcp.close();
  const posted = api.log.filter((l) => l === 'POST /bookings');
  say('What reached the inn\'s own API', api.log.join(' | '));
  say('Bookings the inn made', `${posted.length} request, ${api.bookings.size} booking (one order, three interfaces)`);
  say('One record shape for every interface (onEvent)', events.join('\n  '));
  if (api.bookings.size !== 1 || done.status !== 'completed') { console.error('\nUNEXPECTED: see above.'); process.exitCode = 1; } else console.log('\nOK');
} finally {
  await new Promise((r) => site.close(r));
  await api.close();
}
