// Recovery from an outage: the booking system is unreachable for 10 seconds while eight customers keep ordering (one request, tried again every quarter of a second with the SAME
// request id for up to 12 seconds, then given up). Two kinds of outage, 'all' (price and booking both fail) and 'write' (the price is known, the booking fails: the request
// has been taken when the booking fails). Counted: requests that failed; orders given up; bookings the booking system holds more than once for one order; bookings it holds for an
// order the customer was never told was made; seconds from the end of the outage to the first booking made. Three rounds each, in turning order.
// node outage.ts [rounds=3] [--only=1,5]
import { writeFileSync } from 'node:fs';
import { unlinkSync, writeFileSync as put } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { impls, ROOT, Site } from './lib.ts';

const rounds = Number(process.argv[2] ?? 3), CLIENTS = 8, BEFORE = 4000, DOWN = 10_000, AFTER = 10_000, GIVE_UP = 12_000;
interface Result { failed: number; ordersTried: number; ordersDone: number; gaveUp: number; duplicates: number; bookedNotTold: number; recoverSeconds: number | null; newOrderSeconds: number | null; requests: number }
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const list = impls.filter((i) => !only || only.includes(i.id));
const results: Record<string, Record<string, Result[]>> = {};
let day = 0;

for (let round = 0; round < rounds; round += 1) {
  for (const mode of ['all', 'write'] as const) {
    for (let k = 0; k < list.length; k += 1) {
      const impl = list[(k + round) % list.length]!;
      const flag = join(ROOT, 'run', `${impl.id}-outage`, 'outage.flag');
      const site = new Site(impl, [7380 + Number(impl.id)], { tag: '-outage', env: { OUTAGE_FILE: flag } });
      await site.start(0);
      const t0 = Date.now(), tDown = t0 + BEFORE, tUp = tDown + DOWN, end = tUp + AFTER;
      let failed = 0, requests = 0, tried = 0, done = 0, gaveUp = 0, firstOk: number | null = null, firstNew: number | null = null;
      const told = new Set<string>();
      const nights: string[] = [];
      const toggler = (async () => {
        await sleep(tDown - Date.now()); put(flag, mode);
        await sleep(tUp - Date.now()); unlinkSync(flag);
      })();
      // A ninth customer who never retries: from the moment the outage starts it makes a NEW order (new request id, one try) every 200 ms.
      const probe = (async () => {
        await sleep(tDown - Date.now());
        for (let seq = 0; Date.now() < end; seq += 1) {
          const d = new Date(Date.UTC(2028, 0, 1 + day)); day += 1; const night = d.toISOString().slice(0, 10); nights.push(night);
          const r = await site.call(0, 'rest', 'book_cabin', { cabin: 'glen', night, guest: 'Ann Guest', request_id: `probe-${round}-${mode}-${seq}-0123456789` });
          if (r.kind === 'done') { told.add(night); if (Date.now() >= tUp && firstNew === null) firstNew = Date.now(); }
          await sleep(200);
        }
      })();
      await Promise.all(Array.from({ length: CLIENTS }, async (_, c) => {
        for (let seq = 0; Date.now() < end; seq += 1) {
          const d = new Date(Date.UTC(2028, 0, 1 + day)); day += 1; const night = d.toISOString().slice(0, 10); nights.push(night);
          const order = { cabin: 'glen', night, guest: 'Ann Guest', request_id: `out-${round}-${mode}-${c}-${seq}-0123456789` };
          const started = Date.now(); tried += 1; let ok = false;
          while (Date.now() < end + 2000 && Date.now() - started < GIVE_UP) {
            requests += 1;
            const r = await site.call(0, 'rest', 'book_cabin', order);
            if (r.kind === 'done') { ok = true; told.add(night); if (Date.now() >= tUp && firstOk === null) firstOk = Date.now(); break; }
            failed += 1;
            await sleep(250);
          }
          if (ok) done += 1; else gaveUp += 1;
        }
      }));
      await toggler; await probe;
      const held = new Map<string, number>();
      for (const b of site.bookings()) held.set(b.night, (held.get(b.night) ?? 0) + 1);
      const r: Result = { failed, requests, ordersTried: tried, ordersDone: done, gaveUp, duplicates: [...held.values()].reduce((s, n) => s + Math.max(0, n - 1), 0), bookedNotTold: [...held.keys()].filter((n) => !told.has(n)).length, recoverSeconds: firstOk === null ? null : (firstOk - tUp) / 1000, newOrderSeconds: firstNew === null ? null : (firstNew - tUp) / 1000 };
      ((results[impl.name] ??= {})[mode] ??= []).push(r);
      console.error(`round ${round + 1} ${mode} ${impl.name}: ${JSON.stringify(r)}`);
      await site.stopAll();
    }
  }
}
const at = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const spread = (a: number[], d = 0) => `${at(a).toFixed(d)} (${Math.min(...a).toFixed(d)}-${Math.max(...a).toFixed(d)})`;
for (const mode of ['all', 'write'] as const) {
  console.log(`\nOutage '${mode}': median (lowest-highest of ${rounds} rounds)\n| | ${list.map((i) => i.name).join(' | ')} |\n|---|${list.map(() => '---|').join('')}`);
  const row = (label: string, f: (r: Result) => number | null, d = 0) => console.log(`| ${label} | ${list.map((i) => { const v = results[i.name]![mode]!.map(f); return v.some((x) => x === null) ? 'never' : spread(v as number[], d); }).join(' | ')} |`);
  row('Requests that failed', (r) => r.failed); row('Orders given up (same id tried for 12 s)', (r) => r.gaveUp); row('Orders made', (r) => r.ordersDone);
  row('Orders booked more than once', (r) => r.duplicates); row('Orders booked but never confirmed to the customer', (r) => r.bookedNotTold); row('Seconds from the end of the outage to the first booking of a customer who was retrying', (r) => r.recoverSeconds, 2); row('... to the first booking of a NEW order (a customer who never retries)', (r) => r.newOrderSeconds, 2);
}
writeFileSync(join(ROOT, 'run', 'outage.json'), JSON.stringify({ rounds, CLIENTS, BEFORE, DOWN, AFTER, GIVE_UP, results }, null, 1));
process.exit(0);
