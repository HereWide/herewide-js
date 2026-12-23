// What this example promises, checked against the running server: npm run check
import assert from 'node:assert/strict';
import { enquiries, listings, orders } from './actions.mjs';
import { listen } from './server.mjs';

const server = await listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/actions`;
const rest = async (name, body, headers = {}) => { const r = await fetch(`${base}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };
const mcp = async (method, params, headers = {}) => (await (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
const ok = (what) => console.log(`PASS  ${what}`);
const buyer = { 'x-demo-user': 'b_ada' };
try {
  const found = JSON.parse((await mcp('tools/call', { name: 'search_listings', arguments: { words: 'drill' } })).content[0].text);
  assert.equal(found.result[0].id, 'L-102'); ok('anyone\'s assistant finds a live listing over MCP');
  assert.equal((await rest('search_listings', { words: 'anvil' })).result.length, 0); ok('a sold listing is not offered');
  assert.equal((await rest('ask_seller', { listing: 'L-102', question: 'Single phase?' })).http, 401); ok('asking a seller needs a signed-in buyer');
  await rest('ask_seller', { listing: 'L-102', question: 'Single phase?' }, { ...buyer, 'idempotency-key': 'ask-ada-7f3a9c1e2b64' });
  await rest('ask_seller', { listing: 'L-102', question: 'Single phase?' }, { ...buyer, 'idempotency-key': 'ask-ada-7f3a9c1e2b64' });
  assert.equal(enquiries.length, 1); ok('the same question sent twice reaches the seller once');
  const tries = await Promise.all(Array.from({ length: 10 }, () => rest('request_to_buy', { listing: 'L-101', quantity: 1 }, { ...buyer, 'idempotency-key': 'buy-ada-5f1c9e7a2b64' })));
  assert.equal(orders.length, 1); assert.equal(listings.get('L-101').stock, 0); assert.ok(tries.every((t) => t.status === 'done' && t.reference === 'O-501')); ok('ten simultaneous tries of one request make one order');
  const other = await rest('request_to_buy', { listing: 'L-101', quantity: 1 }, { 'x-demo-user': 'b_bo', 'idempotency-key': 'buy-bo-9e8d7c6b5a41' });
  assert.equal(other.status, 'failed'); ok('a second buyer is told it is gone; nothing was taken');
  const own = await rest('request_to_buy', { listing: 'L-102', quantity: 1 }, { 'x-demo-user': 's_mill', 'idempotency-key': 'buy-mill-1a2b3c4d5e6f' });
  assert.equal(own.status, 'failed'); ok('a seller cannot buy their own listing');
  const big = await rest('request_to_buy', { listing: 'L-102', quantity: 3 }, { ...buyer, 'idempotency-key': 'buy-ada-big-0a1b2c3d4e' });
  assert.equal(big.status, 'invalid'); ok('more than the marketplace allows an assistant at once is refused');
  console.log('\nEvery check passed.');
} finally { server.close(); }
