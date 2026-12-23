// What this example promises, checked against the running server: npm run check
import assert from 'node:assert/strict';
import { accounts, approved, asked } from './actions.mjs';
import { listen } from './server.mjs';

const server = await listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/actions`;
const rest = async (name, body, headers = {}) => { const r = await fetch(`${base}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { http: r.status, ...(await r.json()) }; };
const mcp = async (method, params, headers = {}) => (await (await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
const ok = (what) => console.log(`PASS  ${what}`);
try {
  const anon = (await mcp('tools/list', {})).tools.map((t) => t.name);
  assert.deepEqual(anon, ['plans']); ok('an assistant nobody signed in sees only the public plans');
  const ada = (await mcp('tools/list', {}, { 'x-demo-user': 'ada' })).tools.map((t) => t.name).sort();
  assert.deepEqual(ada, ['cancel_subscription', 'change_plan', 'my_usage', 'plans']); ok('a signed-in customer\'s assistant sees their own actions, never export_all_accounts');
  assert.equal((await rest('my_usage', {}, { 'x-demo-user': 'ada' })).result.plan, 'starter'); ok('my_usage answers for the signed-in customer only');
  assert.equal((await rest('my_usage', {})).http, 401); ok('without sign-in it is refused');
  const first = await rest('change_plan', { plan: 'team' }, { 'x-demo-user': 'ada', 'idempotency-key': 'chg-ada-7f3a9c1e2b64' });
  assert.equal(first.status, 'waiting'); assert.equal(accounts.get('acct_ada').plan, 'starter'); ok('a new price waits for the customer\'s own yes; nothing changed');
  approved.add(asked.at(-1));
  const again = await rest('change_plan', { plan: 'team' }, { 'x-demo-user': 'ada', 'idempotency-key': 'chg-ada-7f3a9c1e2b64' });
  assert.equal(again.status, 'done'); assert.equal(accounts.get('acct_ada').plan, 'team'); ok('after the yes, the same request goes through');
  const twice = await rest('change_plan', { plan: 'team' }, { 'x-demo-user': 'ada', 'idempotency-key': 'chg-ada-7f3a9c1e2b64' });
  assert.equal(twice.status, 'done'); assert.equal(twice.already_done, true); ok('sending it again changes nothing more');
  await rest('cancel_subscription', {}, { 'x-demo-user': 'bo', 'idempotency-key': 'cancel-bo-5f1c9e7a2b' });
  assert.equal(accounts.get('acct_bo').cancelled, true); assert.equal(accounts.get('acct_ada').cancelled, false); ok('each customer acts on their own account only');
  console.log('\nEvery check passed.');
} finally { server.close(); }
