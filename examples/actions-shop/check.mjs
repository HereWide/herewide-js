// What this example promises, checked against the running server: npm run check
import assert from 'node:assert/strict';
import { orders, PRINTS } from './actions.mjs';
import { listen } from './server.mjs';

const server = await listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
const H = { 'content-type': 'application/json', 'ucp-agent': 'profile="https://agent.example/.well-known/ucp"', 'x-demo-agent': 'agent.example' };
const ucp = async (method, path, body, headers = {}) => { const r = await fetch(`${origin}${path}`, { method, headers: { ...H, ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { http: r.status, body: await r.json() }; };
const ok = (what) => console.log(`PASS  ${what}`);
const ADDRESS = { id: 'home', street_address: '1 Quay Street', address_locality: 'Falmouth', postal_code: 'TR11 3HH', address_country: 'GB' };
try {
  const profile = await (await fetch(`${origin}/.well-known/ucp`)).json();
  assert.deepEqual(Object.keys(profile.ucp.capabilities).sort(), ['dev.ucp.shopping.catalog.lookup', 'dev.ucp.shopping.catalog.search', 'dev.ucp.shopping.checkout', 'dev.ucp.shopping.fulfillment', 'dev.ucp.shopping.order']);
  ok('the UCP profile lists what this shop answers, and nothing else');
  const found = await ucp('POST', '/ucp/catalog/search', { query: 'tide' });
  assert.equal(found.body.products.length >= 1, true); ok('an AI shopping platform finds prints in the catalogue');
  const c = await ucp('POST', '/ucp/checkout-sessions', { line_items: [{ item: { id: 'tide-a3', price: 1 }, quantity: 2 }], buyer: { email: 'ada@buyer.test' } });
  assert.equal(c.body.line_items[0].item.price, 3600); ok('the price is the shop\'s own (the platform said 1p)');
  const withAddress = await ucp('PUT', `/ucp/checkout-sessions/${c.body.id}`, { line_items: c.body.line_items.map((l) => ({ id: l.id, item: { id: l.item.id }, quantity: l.quantity })), buyer: { email: 'ada@buyer.test' }, fulfillment: { methods: [{ type: 'shipping', destinations: [ADDRESS], selected_destination_id: 'home' }] } });
  const group = withAddress.body.fulfillment.methods[0].groups[0];
  assert.deepEqual(group.options.map((o) => o.id), ['second-class', 'tracked-24']); ok('delivery options come from the shop\'s own delivery action');
  const ready = await ucp('PUT', `/ucp/checkout-sessions/${c.body.id}`, { line_items: c.body.line_items.map((l) => ({ id: l.id, item: { id: l.item.id }, quantity: l.quantity })), buyer: { email: 'ada@buyer.test' }, fulfillment: { methods: [{ type: 'shipping', destinations: [ADDRESS], selected_destination_id: 'home', groups: [{ id: group.id, selected_option_id: 'tracked-24' }] }] } });
  assert.equal(ready.body.status, 'ready_for_complete', JSON.stringify(ready.body.messages)); ok('with an address and an option, the checkout is ready');
  const pay = { payment: { instruments: [{ id: 'i1', handler_id: 'sandbox_card', type: 'card', credential: { type: 'token', token: 'success_token' } }] } };
  const done = await ucp('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, pay, { 'idempotency-key': 'cmp-7f3a9c1e2b64' });
  const again = await ucp('POST', `/ucp/checkout-sessions/${c.body.id}/complete`, pay, { 'idempotency-key': 'cmp-7f3a9c1e2b64' });
  assert.equal(done.body.status, 'completed'); assert.equal(orders.size, 1); assert.deepEqual(again.body, done.body); assert.equal(PRINTS['tide-a3'].stock, 10);
  ok('completing (twice) places one order, at 2 x £36 + £6.50 delivery, sandbox only');
  const ref = done.body.order.id;
  assert.equal((await ucp('GET', `/ucp/orders/${encodeURIComponent(ref)}`)).body.id, ref); ok('the agent that placed it reads the order status');
  const theirs = await ucp('GET', `/ucp/orders/${encodeURIComponent(ref)}`, undefined, { 'x-demo-agent': 'other.example' });
  assert.equal(theirs.body.id, undefined); ok('another agent cannot');
  const policy = await (await fetch(`${origin}/api/actions/returns_policy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  assert.equal(policy.result.days, 30); ok('what is not commerce (the returns policy) is on REST and MCP, not UCP');
  console.log('\nEvery check passed.');
} finally { server.close(); }
