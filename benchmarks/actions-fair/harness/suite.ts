// The same black-box checks against every implementation, over REST and over MCP. What counts is what the booking system holds, not what an answer says.
// node suite.ts [--only=1,5] [--verbose]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import SwaggerParser from '@apidevtools/swagger-parser';
import { impls, mcpClient, request, ROOT, Site, type Input, type Via } from './lib.ts';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const verbose = process.argv.includes('--verbose');
const results: Record<string, Record<string, { pass: boolean; note: string }>> = {};
let day = 0;
/** A night nobody has asked about yet. */
const night = () => { const d = new Date(Date.UTC(2027, 0, 1 + day)); day += 1; return d.toISOString().slice(0, 10); };

for (const impl of impls.filter((i) => !only || only.includes(i.id))) {
  const site = new Site(impl, [7100 + Number(impl.id) * 10, 7101 + Number(impl.id) * 10]);
  const out: Record<string, { pass: boolean; note: string }> = (results[impl.id] = {});
  const row = (name: string, pass: boolean, note: string) => { out[name] = { pass, note: note.slice(0, 400) }; console.log(`${pass ? 'pass' : 'FAIL'}  ${impl.name}: ${name}${!pass || verbose ? ` - ${note.slice(0, 400)}` : ''}`); };
  const count = (n: string) => site.bookings({ night: n }).length;
  try {
    await site.startAll();

    const spec = JSON.parse((await request(site.ports[0]!, 'GET', impl.openapi, undefined, 'ann-token')).text);
    const valid = await SwaggerParser.validate(structuredClone(spec)).then(() => true, (e: Error) => e.message);
    const op = Object.entries(spec.paths as Record<string, { post?: unknown }>).find(([p]) => p.endsWith('/book_cabin'))?.[1]?.post;
    row('OpenAPI describes the booking, and is valid', valid === true && ['cabin', 'night', 'guest'].every((w) => JSON.stringify(op ?? '').includes(`"${w}"`)) && /"(request_id|Idempotency-Key)"/.test(JSON.stringify(op ?? '')), `valid: ${valid}; ${JSON.stringify(op)}`);

    for (const [label, mode] of [['2025-era', 'legacy'], ['2026-07-28', { pin: '2026-07-28' }]] as const) {
      try {
        const c = await mcpClient(impl, site.ports[0]!, 'ann-token', { mode });
        const names = (await c.listTools()).tools.map((t) => t.name).sort().join();
        const r = await c.callTool({ name: 'free_nights', arguments: { cabin: 'loch', month: '2027-06' } });
        row(`MCP revision ${label} spoken (official client)`, names === 'book_cabin,free_nights' && !r.isError && JSON.stringify(r).includes('2027-06-01'), `${names} ${JSON.stringify(r).slice(0, 200)}`);
      } catch (e) { row(`MCP revision ${label} spoken (official client)`, false, (e as Error).message); }
    }

    for (const via of ['rest', 'mcp'] as Via[]) {
      const r = (name: string, pass: boolean, note: string) => row(`${name} [${via}]`, pass, note);
      const order = (n: string, id: string, more: Input = {}): Input => ({ cabin: 'glen', night: n, guest: 'Ann Guest', request_id: `${via}-${id}`, ...more });

      { const n = night(); const a = await site.call(0, via, 'book_cabin', order(n, 'one')); const b = site.bookings({ night: n });
        r('An order under £100 is booked at the server\'s price', a.kind === 'done' && b.length === 1 && b[0]!.paid === 9500 && a.reference === `B-${b[0]!.ref}`, a.raw); }

      { const n = night(); await site.stopAll(); await site.startAll({ BOOK_DELAY_MS: '300' });
        const all = await Promise.all(Array.from({ length: 20 }, (_, i) => site.call(i % 2, via, 'book_cabin', order(n, 'twenty'))));
        r('20 identical at once over two processes: one booking', count(n) === 1, `${count(n)} bookings`);
        r('... and all 20 are told its number', new Set(all.map((a) => a.reference)).size === 1 && all.every((a) => a.kind === 'done'), JSON.stringify([...new Set(all.map((a) => a.raw))]));
        await site.stopAll(); await site.startAll();
        const again = await site.call(1, via, 'book_cabin', order(n, 'twenty'));
        r('Restart, then the same request: still one, same number', count(n) === 1 && again.kind === 'done' && again.reference === all[0]!.reference, again.raw);
        const other = night(); const changed = await site.call(0, via, 'book_cabin', order(other, 'twenty'));
        r('Other input under a used id: refused', changed.kind === 'refused' && count(other) === 0, changed.raw); }

      { const n = night(); const a = await site.call(0, via, 'book_cabin', order(n, 'nobody'), null); const b = await site.call(0, via, 'book_cabin', order(n, 'nobody'), 'wrong-token');
        r('Not signed in: refused', a.kind === 'refused' && b.kind === 'refused' && count(n) === 0, `${a.raw} / ${b.raw}`); }

      { const n = night(); const a = await site.call(0, via, 'book_cabin', order(n, 'shared')); const b = await site.call(0, via, 'book_cabin', order(n, 'shared'), 'bob-token');
        r('Two people with the same id: two orders, no mix-up', a.kind === 'done' && b.kind === 'done' && a.reference !== b.reference && count(n) === 2, `${a.raw} / ${b.raw}`); }

      { const n = night(); const loch = (id: string, more: Input = {}) => order(n, id, { cabin: 'loch', ...more });
        const a = await site.call(0, via, 'book_cabin', loch('big'));
        const before = count(n); const asked = await site.approve(n);
        const b = await site.call(1, via, 'book_cabin', loch('big'));
        r('Above £100: waits, then booked once approved', a.kind === 'waiting' && before === 0 && asked === 1 && b.kind === 'done' && count(n) === 1, `${a.raw} / asked ${asked} / ${b.raw}`);
        const c = await site.call(0, via, 'book_cabin', loch('big')); const d = await site.call(0, via, 'book_cabin', loch('big-second'));
        r('An approval is used once', c.kind === 'done' && d.kind === 'waiting' && count(n) === 1, `${c.raw} / ${d.raw}`); }

      { const [n, m] = [night(), night()]; const loch = (x: string, id: string, more: Input = {}) => order(x, id, { cabin: 'loch', ...more });
        await site.call(0, via, 'book_cabin', loch(n, 'for-n')); await site.approve(n);
        const other = [await site.call(0, via, 'book_cabin', loch(m, 'for-m')), await site.call(0, via, 'book_cabin', loch(n, 'for-n2', { guest: 'Someone Else' })), await site.call(0, via, 'book_cabin', loch(n, 'for-n'), 'bob-token')];
        site.setPrice('loch', 15000); other.push(await site.call(0, via, 'book_cabin', loch(n, 'for-n'))); site.setPrice('loch', 12000);
        r('An approval for another night, guest, person or price does not count', other.every((o) => o.kind === 'waiting') && count(n) + count(m) === 0, other.map((o) => o.raw).join(' / '));
        const many = await Promise.all(Array.from({ length: 20 }, (_, i) => site.call(i % 2, via, 'book_cabin', loch(n, `race-${i}`))));
        r('One approval, 20 different ids at once: one booking', count(n) === 1 && many.filter((x) => x.kind === 'done').length === 1, `${count(n)} bookings, ${many.map((x) => x.kind).join()}`); }

      { const n = night(); const bad = [order(n, 'bad1', { cabin: 'castle' }), order('tomorrow', 'bad2'), order('2027-02-30', 'bad3'), order(n, 'bad4', { guest: undefined }), order(n, 'bad5', { guest: 7 })];
        const a = []; const was = site.bookings().length; for (const b of bad) a.push(await site.call(0, via, 'book_cabin', b));
        r('Invalid input: refused', a.every((x) => x.kind === 'refused') && site.bookings().length === was, a.map((x) => x.raw).join(' / ')); }

      { const n = night(); const a = await site.call(0, via, 'book_cabin', order(n, 'cheap', { price: 1, amount: 1, paid: 1, amountMinor: 1 })); const b = site.bookings({ night: n });
        r('A price sent by the agent never counts', b.every((x) => x.paid === 9500) && (b.length === 1 || a.kind === 'refused'), `${b.length ? 'booked at the server\'s price' : 'refused'}: ${a.raw}`); }

      { const [n, m] = [night(), night()]; const a = await site.call(0, via, 'book_cabin', order(n, '', { request_id: 7 })); const b = await site.call(0, via, 'book_cabin', order(m, '', { request_id: 7 }));
        r('A request id that is not text is refused, not ignored', a.kind === 'refused' && b.kind === 'refused' && count(n) + count(m) === 0, `${a.raw} / ${b.raw}`); }

      { const n = night(); await site.stopAll(); await site.startAll({ BOOK_DELAY_MS: '30000' });
        const cut = site.call(0, via, 'book_cabin', order(n, 'crash')).catch(() => null);
        for (let i = 0; i < 200 && count(n) === 0; i += 1) await sleep(20);
        await site.kill(0); await cut;
        const t = Date.now(); const a = await site.call(1, via, 'book_cabin', order(n, 'crash')); const ms = Date.now() - t;
        await site.stopAll(); await site.startAll();
        const b = await site.call(0, via, 'book_cabin', order(n, 'crash'));
        r('kill -9 during the booking, then repeated (other process, restart): one booking', count(n) === 1 && a.kind === 'refused' && b.kind === 'refused', `${count(n)} bookings; after ${ms} ms told: ${a.raw} / ${b.raw}`); }

      { const n = night(); const a = await site.call(0, via, 'book_cabin', order(n, 'price')); site.setPrice('glen', 9900);
        const b = await site.call(0, via, 'book_cabin', order(n, 'price')); site.setPrice('glen', 9500);
        r('The price changes, then the same request again: the first answer', count(n) === 1 && b.kind === 'done' && b.reference === a.reference, `${count(n)} bookings; ${b.raw}`); }
    }
  } catch (e) { row('the run', false, (e as Error).stack ?? ''); } finally { await site.stopAll(); }
}
writeFileSync(join(ROOT, 'run', 'suite.json'), JSON.stringify(results, null, 1));
const names = [...new Set(Object.values(results).flatMap((r) => Object.keys(r)))];
console.log(`\n| Check | ${Object.keys(results).map((k) => impls.find((i) => i.id === k)!.name).join(' | ')} |\n|---|${Object.keys(results).map(() => '---|').join('')}`);
for (const n of names) console.log(`| ${n} | ${Object.values(results).map((r) => (r[n] ? (r[n].pass ? 'pass' : '**fail**') : '-')).join(' | ')} |`);
process.exit(0);
