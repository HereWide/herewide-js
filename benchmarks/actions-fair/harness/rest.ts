// REST throughput of one implementation at a time (16 in flight), nothing else running: the investigation of 21 December.
// node rest.ts <impl id 1-5> [rounds=3] [seconds=5] [read|booking|both=both] [--agent] [--prof]
//   --agent : every request names its agent (User-Agent), as a real agent would, for every implementation alike
//   --prof  : the server runs with a CPU profile and event-loop delay recorded (harness/prof.mjs), written to run/<id>-rest/
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { impls, request, ROOT, Site } from './lib.ts';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--')), flag = (f: string) => process.argv.includes(f);
const impl = impls.find((i) => i.id === args[0])!;
const rounds = Number(args[1] ?? 3), SECONDS = Number(args[2] ?? 5), which = args[3] ?? 'both', AT_ONCE = 16, WARM = 300;
const more: Record<string, string> = flag('--agent') ? { 'user-agent': 'fair-agent/1.0' } : {};
const at = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!;
const out: Array<Record<string, { rps: number; p50: number; p95: number; errors: number }>> = [];
let id = 0;
for (let round = 0; round < rounds; round += 1) {
  const site = new Site(impl, [7350 + Number(impl.id)], { peak: !flag('--prof'), tag: '-rest', ...(flag('--prof') ? { env: { PROF_DIR: join(ROOT, 'run', `${impl.id}-rest`), NODE_OPTIONS: `--import ${new URL('./prof.mjs', import.meta.url).href}` } } : {}) });
  await site.start(0);
  const port = site.ports[0]!;
  const rest = async (tool: string, body: object) => { const r = await request(port, 'POST', `/api/${tool}`, body, 'ann-token', more); if (r.status !== 200) throw new Error(`${r.status} ${r.text}`); };
  const ops: Record<string, () => Promise<void>> = { read: () => rest('free_nights', { cabin: 'loch', month: '2027-06' }), booking: () => rest('book_cabin', { cabin: 'glen', night: '2027-07-04', guest: 'Ann Guest', request_id: `rest-${round}-${(id += 1)}-0123456789` }) };
  const cells: (typeof out)[number] = {};
  for (const [op, run] of Object.entries(ops)) {
    if (which !== 'both' && which !== op) continue;
    for (let i = 0; i < WARM; i += 1) await run();
    await sleep(500);
    const lat: number[] = []; let errors = 0; const start = performance.now();
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (performance.now() - start < SECONDS * 1000) { const t = performance.now(); try { await run(); lat.push(performance.now() - t); } catch { errors += 1; } } }));
    cells[op] = { rps: lat.length / ((performance.now() - start) / 1000), p50: at(lat, 0.5), p95: at(lat, 0.95), errors };
  }
  if (flag('--prof')) { writeFileSync(join(ROOT, 'run', `${impl.id}-rest`, 'stop'), ''); await sleep(2500); }
  await site.stopAll();
  out.push(cells);
  console.log(`round ${round + 1} ${impl.name}: ${Object.entries(cells).map(([k, c]) => `${k} ${c.rps.toFixed(0)}/s p50 ${c.p50.toFixed(1)} p95 ${c.p95.toFixed(1)} err ${c.errors}`).join('; ')}`);
}
for (const op of Object.keys(out[0]!)) { const r = out.map((o) => o[op]!.rps); console.log(`${impl.name} ${op}: median ${at(r, 0.5).toFixed(0)} (${Math.min(...r).toFixed(0)}-${Math.max(...r).toFixed(0)}) p50 ${at(out.map((o) => o[op]!.p50), 0.5).toFixed(1)} ms`); }
process.exit(0);
