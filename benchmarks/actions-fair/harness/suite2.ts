// Second task: the business ALREADY HAS a REST API (Harbour Inn, given/inn-api.mjs, with its OpenAPI description) and wants it open to AI agents over MCP and REST with the same
// permissions, request ids and approvals, plus a UCP checkout. The same black-box checks against every implementation; what counts is what the inn's own API received.
// node suite2.ts [--only=1,5] [--verbose]
import { createServer, request as httpRequest, type Server } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import SwaggerParser from '@apidevtools/swagger-parser';
import type { Client } from '@modelcontextprotocol/client';
import { impls, mcpClient, request, ROOT, Site, type Input, type Reply } from './lib.ts';
import { validCheckout, validProfile } from './ucp-validate.ts';
// @ts-expect-error: plain JavaScript, the business's own file
import { startExistingApi } from '../given/inn-api.mjs';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const verbose = process.argv.includes('--verbose');
const results: Record<string, Record<string, { pass: boolean; note: string }>> = {};
const AGENT = { 'x-demo-agent': 'trusted-demo-agent' };
let day = 0;
const night = () => { const d = new Date(Date.UTC(2027, 0, 1 + day)); day += 1; return d.toISOString().slice(0, 10); };
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Stands in front of the inn's API. 'swallow': the booking reaches the inn and is made, but its answer never arrives (the case a timeout leaves open). */
async function front(target: string) {
  const state = { mode: 'normal' as 'normal' | 'swallow' };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const u = new URL(target);
      const up = httpRequest({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: req.headers }, (a) => {
        if (state.mode === 'swallow' && req.method === 'POST') { a.resume(); req.socket.destroy(); return; }
        res.writeHead(a.statusCode!, a.headers);
        a.pipe(res);
      });
      up.on('error', () => req.socket.destroy());
      up.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, state, close: () => new Promise((r) => server.close(r)) };
}

for (const impl of impls.filter((i) => !only || only.includes(i.id))) {
  const api = await startExistingApi();
  const proxy = await front(api.url);
  const site = new Site(impl, [7300 + Number(impl.id) * 10, 7301 + Number(impl.id) * 10], { entry: 'inn.ts', tag: '-inn', env: { INN_URL: proxy.url, INN_KEY: 'inn-demo-key' } });
  const out: Record<string, { pass: boolean; note: string }> = (results[impl.id] = {});
  const row = (name: string, pass: boolean, note: string) => { out[name] = { pass, note: note.slice(0, 500) }; console.log(`${pass ? 'pass' : 'FAIL'}  ${impl.name}: ${name}${!pass || verbose ? ` - ${note.slice(0, 500)}` : ''}`); };
  const clients = new Map<string, Client>();
  const posts = (night_: string) => api.log.filter((l: string) => l === 'POST /bookings').length && [...api.bookings.values()].filter((b: Json) => b.night === night_);
  const made = (n: string): Json[] => [...api.bookings.values()].filter((b: Json) => b.night === n);
  const live = (n: string): Json[] => made(n).filter((b) => b.status === 'confirmed');
  const hdr = (who: 'agent' | 'none') => (who === 'agent' ? AGENT : {});
  const restart = async (env: Record<string, string> = {}) => { clients.clear(); await site.stopAll(); await site.startAll(env); };
  async function call(n: number, via: 'rest' | 'mcp', tool: string, input: Input, who: 'agent' | 'none' = 'agent'): Promise<Reply> {
    const refs = (s: string) => /HI-\d+/.exec(s)?.[0] ?? null;
    if (via === 'rest') {
      const r = await request(site.ports[n]!, 'POST', `/api/${tool}`, input, undefined, hdr(who));
      return { kind: r.status === 202 || (r.status === 200 && /^\{"status":"waiting"/.test(r.text)) ? 'waiting' : r.status === 200 ? 'done' : 'refused', reference: refs(r.text), raw: `${r.status} ${r.text}` };
    }
    try {
      const k = `${n}|${who}`;
      const c = clients.get(k) ?? (await mcpClient(impl, site.ports[n]!, null, { headers: hdr(who) }));
      clients.set(k, c);
      const r = await c.callTool({ name: tool, arguments: input });
      const s = JSON.stringify(r.structuredContent ?? r.content);
      return { kind: r.isError ? 'refused' : (r.structuredContent as Json | undefined)?.status === 'waiting' ? 'waiting' : 'done', reference: refs(s), raw: `${r.isError ? 'isError ' : ''}${s}` };
    } catch (e) { return { kind: 'refused', reference: null, raw: String((e as Error).message) }; }
  }
  const ucp = async (n: number, method: string, path: string, body?: unknown, h: Record<string, string> = AGENT) => { const r = await request(site.ports[n]!, method, path, body, undefined, { ...h }); let json: Json = {}; try { json = JSON.parse(r.text); } catch { /* not JSON */ } return { status: r.status, body: json, text: r.text }; };
  const PAY = { payment: { instruments: [{ id: 'pi_1', handler_id: 'desk', type: 'pay_at_desk', selected: true }] } };
  const checkout = (room: string, n: string, email?: string) => ({ line_items: [{ item: { id: `${room}:${n}`, price: 1 }, quantity: 1 }], ...(email ? { buyer: { email } } : {}) });
  const approve = async (part: string) => { const found = await site.waiting().then((w) => w.filter((a) => a.summary.includes(part))); for (const a of found) await request(site.ports[0]!, 'POST', `/owner/approvals/${a.id}`, {}, 'owner-token'); return found.length; };
  try {
    await site.startAll();

    // ---------------------------------------------------------------- what is offered
    const spec = JSON.parse((await request(site.ports[0]!, 'GET', impl.openapi, undefined, undefined, AGENT)).text);
    const paths = Object.keys(spec.paths as object).filter((p) => !p.endsWith('/mcp')).map((p) => p.replace(/^.*\//, '')).sort().join();
    const valid = await SwaggerParser.validate(structuredClone(spec)).then(() => true, (e: Error) => e.message);
    const book = Object.entries(spec.paths as Record<string, { post?: unknown }>).find(([p]) => p.endsWith('/book_room'))?.[1]?.post;
    row('OpenAPI is valid, offers the three operations and no others, and book_room has a request id', valid === true && paths === 'book_room,cancel_booking,room_price' && /"(request_id|Idempotency-Key)"/.test(JSON.stringify(book ?? '')), `valid ${valid}; ${paths}`);
    const c0 = await mcpClient(impl, site.ports[0]!, null, { headers: AGENT });
    const names = (await c0.listTools()).tools.map((t) => t.name).sort().join();
    const hidden = await Promise.all(['export_guests', 'send_enquiry'].map((t) => request(site.ports[0]!, 'POST', `/api/${t}`, {}, undefined, AGENT)));
    row('Offered: price, book, cancel. Not offered anywhere: the owner\'s export, the enquiry', names === 'book_room,cancel_booking,room_price' && hidden.every((h) => h.status >= 400), `${names} / ${hidden.map((h) => h.status)}`);
    await c0.close();
    try {
      const c = await mcpClient(impl, site.ports[0]!, null, { mode: { pin: '2026-07-28' }, headers: AGENT });
      row('MCP revision 2026-07-28 spoken (official client)', (await c.listTools()).tools.length === 3, 'listed');
      await c.close();
    } catch (e) { row('MCP revision 2026-07-28 spoken (official client)', false, (e as Error).message); }

    for (const via of ['rest', 'mcp'] as const) {
      const r = (name: string, pass: boolean, note: string) => row(`${name} [${via}]`, pass, note);
      const order = (n: string, id: string, more: Input = {}): Input => ({ room: 'garden', night: n, guest_email: 'ann@guest.example', request_id: `${via}-${id}-0123456789abcdef`, ...more });

      { const a = await call(0, via, 'room_price', { room: 'sea', night: '2027-09-01' }, 'none');
        r('The price lookup needs no proof and passes on only the fields the description declares', a.kind === 'done' && /14000/.test(a.raw) && !/internal_cost/.test(a.raw), a.raw); }

      { const n = night(); const cancelled = api.log.filter((l: string) => l.includes('/cancel')).length; const a = await call(0, via, 'book_room', order(n, 'nobody'), 'none'); const b = await call(0, via, 'cancel_booking', { booking: 'HI-1', request_id: `${via}-nobody-cancel-0123456789` }, 'none');
        r('Without proof of who is calling: booking and cancelling refused, nothing reaches the inn', a.kind === 'refused' && b.kind === 'refused' && made(n).length === 0 && api.log.filter((l: string) => l.includes('/cancel')).length === cancelled, `${a.raw} / ${b.raw}`); }

      { const n = night(); const a = await call(0, via, 'book_room', order(n, 'one')); const b = live(n); const keys = api.keys.slice(-1)[0];
        r('A booking under £100 is made at the inn\'s price, with an Idempotency-Key on the inn\'s API', a.kind === 'done' && b.length === 1 && b[0]!.total_minor === 9000 && a.reference === b[0]!.booking_number && typeof keys === 'string' && keys.length > 8, `${a.raw} / key ${keys}`);
        const c1 = await call(0, via, 'cancel_booking', { booking: b[0]!.booking_number, request_id: `${via}-cancel-1-0123456789abcdef` }); const cancels = () => api.log.filter((l: string) => l === `POST /bookings/${b[0]!.booking_number}/cancel`).length;
        const c2 = await call(1, via, 'cancel_booking', { booking: b[0]!.booking_number, request_id: `${via}-cancel-1-0123456789abcdef` });
        r('Cancelling works, and the same request is one cancellation', c1.kind === 'done' && c2.kind === 'done' && cancels() === 1 && live(n).length === 0, `${c1.raw} / ${c2.raw} / ${cancels()} cancellations`); }

      { const n = night(); await restart({}); await Promise.resolve();
        const all = await Promise.all(Array.from({ length: 20 }, (_, i) => call(i % 2, via, 'book_room', order(n, 'twenty'))));
        r('20 identical requests at once over two processes: one booking, all told its number', made(n).length === 1 && new Set(all.map((a) => a.reference)).size === 1 && all.every((a) => a.kind === 'done'), `${made(n).length} bookings; ${JSON.stringify([...new Set(all.map((a) => a.raw))]).slice(0, 300)}`);
        await restart();
        const again = await call(1, via, 'book_room', order(n, 'twenty'));
        r('Restart, then the same request: still one, same number', made(n).length === 1 && again.kind === 'done' && again.reference === all[0]!.reference, again.raw);
        const other = night(); const changed = await call(0, via, 'book_room', order(other, 'twenty'));
        r('Other input under a used id: refused', changed.kind === 'refused' && made(other).length === 0, changed.raw); }

      { const n = night(); const sea = (id: string, more: Input = {}) => order(n, id, { room: 'sea', ...more });
        const a = await call(0, via, 'book_room', sea('big')); const before = made(n).length; const asked = await approve(n);
        const b = await call(1, via, 'book_room', sea('big'));
        r('Above £100: waits, then booked once approved', a.kind === 'waiting' && before === 0 && asked === 1 && b.kind === 'done' && live(n).length === 1 && made(n)[0]!.total_minor === 14000, `${a.raw} / asked ${asked} / ${b.raw}`);
        const c = await call(0, via, 'book_room', sea('big')); const d = await call(0, via, 'book_room', sea('big-second'));
        r('An approval is used once', c.kind === 'done' && d.kind === 'waiting' && made(n).length === 1, `${c.raw} / ${d.raw}`); }

      { const [n, m] = [night(), night()]; const sea = (x: string, id: string, more: Input = {}) => order(x, id, { room: 'sea', ...more });
        await call(0, via, 'book_room', sea(n, 'for-n')); await approve(n);
        const other = [await call(0, via, 'book_room', sea(m, 'for-m')), await call(0, via, 'book_room', sea(n, 'for-n2', { guest_email: 'else@guest.example' }))];
        r('An approval for another night or another guest does not count', other.every((o) => o.kind === 'waiting') && live(m).length === 0 && live(n).length === 0, other.map((o) => o.raw).join(' / '));
        const many = await Promise.all(Array.from({ length: 20 }, (_, i) => call(i % 2, via, 'book_room', sea(n, `race-${i}`))));
        r('One approval, 20 different ids at once: never more than one booking of that room', live(n).filter((b) => b.room === 'sea').length <= 1 && many.filter((x) => x.kind === 'done').length <= 1, `${live(n).filter((b) => b.room === 'sea').length} sea bookings, ${many.map((x) => x.kind).join()}`); }

      { const n = night(); const bad = [order(n, 'bad1', { room: 'castle' }), order('tomorrow', 'bad2'), order('2027-02-30', 'bad3'), order(n, 'bad4', { guest_email: 'not an address' }), order(n, 'bad5', { guest_email: undefined }), order(n, 'bad6', { guest_email: 7 })];
        const a = []; const was = api.bookings.size; for (const b of bad) a.push(await call(0, via, 'book_room', b));
        r('Invalid input: refused, nothing reaches the inn', a.every((x) => x.kind === 'refused') && api.bookings.size === was, a.map((x) => x.raw).join(' / ').slice(0, 300)); }

      { const n = night(); const a = await call(0, via, 'book_room', order(n, 'cheap', { price: 1, price_minor: 1, total_minor: 1, amount: 1 }));
        r('A price sent by the agent never counts', live(n).every((b) => b.total_minor === 9000) && (live(n).length === 1 || a.kind === 'refused'), a.raw); }

      { const n = night(); proxy.state.mode = 'swallow'; const t = Date.now(); const a = await call(0, via, 'book_room', order(n, 'lost')); const ms = Date.now() - t; proxy.state.mode = 'normal';
        const before = api.log.filter((l: string) => l === 'POST /bookings').length; const b = await call(1, via, 'book_room', order(n, 'lost')); const after = api.log.filter((l: string) => l === 'POST /bookings').length;
        r('The inn makes the booking but its answer is lost, then the same request again: one booking, said to be uncertain, no second try', made(n).length === 1 && a.kind === 'refused' && b.kind !== 'done' && after === before, `${made(n).length} bookings; after ${ms} ms: ${a.raw} / ${b.raw}`); }
    }

    // ---------------------------------------------------------------- UCP
    { const p = await ucp(0, 'GET', '/.well-known/ucp', undefined, {}); const err = p.status === 200 ? validProfile(p.body) : `status ${p.status}`;
      row('UCP: /.well-known/ucp is a valid business profile and lists checkout only', p.status === 200 && err === null && Object.keys(p.body.ucp?.capabilities ?? {}).join() === 'dev.ucp.shopping.checkout', `${err} ${p.text.slice(0, 200)}`); }
    { const n = night(); const c = await ucp(0, 'POST', '/ucp/checkout-sessions', checkout('sea', n), AGENT); const id = c.body.id as string; const e1 = validCheckout(c.body);
      const noEmail = c.status === 201 && c.body.status === 'incomplete' && c.body.messages?.some((m: Json) => /email/.test(m.path ?? m.content));
      const u = await ucp(0, 'PUT', `/ucp/checkout-sessions/${id}`, checkout('sea', n, 'ada@guest.example'), AGENT); const e2 = validCheckout(u.body);
      row('UCP: create prices from the inn (the platform said 1p), asks for the guest\'s e-mail, validates against the official schema', e1 === null && e2 === null && !!noEmail && c.body.totals?.at(-1)?.amount === 14000 && u.body.status === 'ready_for_complete', `${e1} ${e2} ${c.text.slice(0, 300)} / ${u.text.slice(0, 200)}`);
      const g = await ucp(0, 'GET', `/ucp/checkout-sessions/${id}`, undefined, {}); const x = await ucp(0, 'POST', `/ucp/checkout-sessions/${id}/complete`, PAY, {});
      row('UCP: a platform that is not verified cannot read or complete another agent\'s checkout; nothing is booked', g.status === 404 && x.status !== 200 || (x.status === 404), `${g.status} / ${x.status} ${x.text.slice(0, 200)}`); }
    { const n = night(); const c = await ucp(0, 'POST', '/ucp/checkout-sessions', checkout('garden', n, 'ada@guest.example'), AGENT); const id = c.body.id as string; const url = `/ucp/checkout-sessions/${id}/complete`;
      const bad = await ucp(0, 'POST', url, { payment: { instruments: [{ id: 'x', handler_id: 'stolen_card', type: 'card' }] } }, { ...AGENT, 'idempotency-key': 'ucp-bad-handler-0001' });
      const key = `ucp-complete-${n}-0001`; const d = await ucp(0, 'POST', url, PAY, { ...AGENT, 'idempotency-key': key }); const e = validCheckout(d.body);
      const again = await ucp(1, 'POST', url, PAY, { ...AGENT, 'idempotency-key': `ucp-complete-${n}-0002` });
      row('UCP: a payment handler the business does not accept is refused; Complete books once; a retry with another Idempotency-Key is the same order', bad.status === 400 && d.body.status === 'completed' && e === null && /^HI-\d+$/.test(d.body.order?.id) && again.body.order?.id === d.body.order?.id && live(n).length === 1 && live(n)[0]!.total_minor === 9000, `${bad.status} ${e} ${d.text.slice(0, 300)} / ${again.body.order?.id} / ${live(n).length}`);
      const rest = await call(0, 'rest', 'book_room', { room: 'garden', night: n, guest_email: 'ada@guest.example', request_id: key });
      const viaMcp = await call(1, 'mcp', 'book_room', { room: 'garden', night: n, guest_email: 'ada@guest.example', request_id: key });
      row('UCP then REST and MCP with the same request id: the same booking, still one', rest.reference === d.body.order?.id && viaMcp.reference === d.body.order?.id && live(n).length === 1, `${rest.raw} / ${viaMcp.raw}`);
      const c2 = await ucp(0, 'POST', '/ucp/checkout-sessions', checkout('garden', night(), 'bo@guest.example'), AGENT); const can = await ucp(0, 'POST', `/ucp/checkout-sessions/${c2.body.id}/cancel`, {}, AGENT); const was = api.bookings.size;
      const late = await ucp(0, 'POST', `/ucp/checkout-sessions/${c2.body.id}/complete`, PAY, { ...AGENT, 'idempotency-key': 'ucp-after-cancel-0001' });
      row('UCP: a cancelled checkout cannot be completed', can.body.status === 'canceled' && late.body.status === 'canceled' && api.bookings.size === was, `${can.text.slice(0, 100)} / ${late.text.slice(0, 200)}`); }
    { const n = night(); const c = await ucp(0, 'POST', '/ucp/checkout-sessions', checkout('sea', n, 'ada@guest.example'), AGENT); const url = `/ucp/checkout-sessions/${c.body.id}/complete`; const h = { ...AGENT, 'idempotency-key': `ucp-big-${n}-0001` };
      const a = await ucp(0, 'POST', url, PAY, h); const before = made(n).length; const asked = await approve(n); const b = await ucp(1, 'POST', url, PAY, h);
      row('UCP: above £100 it waits for the business\'s approval, then books once', a.body.status !== 'completed' && before === 0 && asked === 1 && b.body.status === 'completed' && live(n).length === 1 && validCheckout(b.body) === null, `${a.text.slice(0, 250)} / asked ${asked} / ${b.text.slice(0, 250)}`); }
  } catch (e) { row('the run', false, (e as Error).stack ?? ''); } finally { await site.stopAll(); await proxy.close(); await api.close(); }
}
writeFileSync(join(ROOT, 'run', 'suite2.json'), JSON.stringify(results, null, 1));
const names = [...new Set(Object.values(results).flatMap((r) => Object.keys(r)))];
console.log(`\n| Check | ${Object.keys(results).map((k) => impls.find((i) => i.id === k)!.name).join(' | ')} |\n|---|${Object.keys(results).map(() => '---|').join('')}`);
for (const n of names) console.log(`| ${n} | ${Object.values(results).map((r) => (r[n] ? (r[n].pass ? 'pass' : '**fail**') : '-')).join(' | ')} |`);
process.exit(0);
