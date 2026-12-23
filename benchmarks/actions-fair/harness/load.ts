// Sustained load: 16 requests in flight for a fixed time, per operation, REST and MCP, with the latency of each request and the memory of the server process, three rounds in
// turning order (nobody is always first). The machine's own busy share is sampled before each run (what else is going on) and during it (this load, harness included).
// node load.ts [rounds=3] [seconds=5] [--impl=1,5] [--out=load]   (--impl: only those implementations, still one at a time; --out: result file name in run/)
// Each cell reports requests a second, p50/p95/p99 ms, and errors split into non-2xx answers, transport failures and wrong answers (a 200 whose body lacks the expected result).
import { writeFileSync } from 'node:fs';
import { cpus, freemem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { httpFetch, impls, mcpClient, request, ROOT, Site } from './lib.ts';

const pos = process.argv.slice(2).filter((a) => !a.startsWith('--')), opt = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const rounds = Number(pos[0] ?? 3), SECONDS = Number(pos[1] ?? 5), AT_ONCE = 16, WARM = 150, OUT = opt('out') ?? 'load';
const only = opt('impl')?.split(',');
const chosen = impls.filter((i) => !only || only.includes(i.id));
type Op = 'REST read' | 'REST booking' | 'MCP read' | 'MCP booking';
const ops: Op[] = ['REST read', 'REST booking', 'MCP read', 'MCP booking'];
const busyNow = () => { const t = cpus().flatMap((c) => Object.values(c.times)).reduce((a, b) => a + b, 0), idle = cpus().reduce((a, c) => a + c.times.idle, 0); return { t, idle }; };
const busyBetween = (a: ReturnType<typeof busyNow>, b: ReturnType<typeof busyNow>) => Math.round((1 - (b.idle - a.idle) / (b.t - a.t)) * 100);
const at = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!;
interface Cell { rps: number; p50: number; p95: number; p99: number; errors: number; non2xx: number; transport: number; wrong: number; busy: number }
const runs: Record<string, Array<{ cells: Record<Op, Cell>; idleMb: number; peakMb: number; afterMb: number; othersBusy: number; freeMb: number }>> = {};
for (const i of chosen) runs[i.name] = [];
class Non2xx extends Error {}
class Wrong extends Error {}
let id = 0;

for (let round = 0; round < rounds; round += 1) {
  for (let k = 0; k < chosen.length; k += 1) {
    const impl = chosen[(k + round) % chosen.length]!;
    const a = busyNow(); await sleep(1000); const othersBusy = busyBetween(a, busyNow()); const freeMb = Math.round(freemem() / 1048576);
    const site = new Site(impl, [7350 + Number(impl.id)], { peak: true, tag: '-load' });
    await site.start(0);
    const port = site.ports[0]!;
    const client = await mcpClient(impl, port, 'ann-token', { fetch: httpFetch });
    const read = { cabin: 'loch', month: '2027-06' };
    const booking = () => ({ cabin: 'glen', night: '2027-07-04', guest: 'Ann Guest', request_id: `load-${round}-${(id += 1)}-0123456789` });
    const rest = async (tool: string, body: object) => { const r = await request(port, 'POST', `/api/${tool}`, body, 'ann-token'); if (r.status !== 200) throw new Non2xx(`${r.status}`); if (!(tool === 'free_nights' ? /"free"/ : /B-\d+/).test(r.text)) throw new Wrong(r.text.slice(0, 80)); };
    const mcp = async (name: string, args: object) => { const r = await client.callTool({ name, arguments: args as Record<string, unknown> }); if (r.isError) throw new Non2xx('isError'); if (!(name === 'free_nights' ? /"free"/ : /B-\d+/).test(JSON.stringify(r.structuredContent ?? r.content))) throw new Wrong('mcp'); };
    const run: Record<Op, () => Promise<void>> = { 'REST read': () => rest('free_nights', read), 'REST booking': () => rest('book_cabin', booking()), 'MCP read': () => mcp('free_nights', read), 'MCP booking': () => mcp('book_cabin', booking()) };
    const cells = {} as Record<Op, Cell>;
    for (const op of ops) for (let i = 0; i < WARM; i += 1) await run[op]().catch(() => undefined);
    await sleep(700);
    const idleMb = site.memory(0).rssMb;
    for (const op of ops) {
      const lat: number[] = []; let non2xx = 0, transport = 0, wrong = 0; const c0 = busyNow(); const start = performance.now();
      await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (performance.now() - start < SECONDS * 1000) { const t = performance.now(); try { await run[op](); lat.push(performance.now() - t); } catch (e) { if (e instanceof Non2xx) non2xx += 1; else if (e instanceof Wrong) wrong += 1; else transport += 1; } } }));
      const elapsed = (performance.now() - start) / 1000;
      cells[op] = { rps: lat.length / elapsed, p50: at(lat, 0.5), p95: at(lat, 0.95), p99: at(lat, 0.99), errors: non2xx + transport + wrong, non2xx, transport, wrong, busy: busyBetween(c0, busyNow()) };
    }
    await sleep(700);
    const m = site.memory(0);
    runs[impl.name]!.push({ cells, idleMb, peakMb: m.peakMb, afterMb: m.rssMb, othersBusy, freeMb });
    await client.close();
    await site.stopAll();
    console.error(`round ${round + 1}, ${impl.name}: peak ${m.peakMb.toFixed(0)} MB, REST booking ${cells['REST booking'].rps.toFixed(0)}/s, others busy ${othersBusy}%`);
  }
}
const mid = (a: number[]) => at(a, 0.5);
const spread = (a: number[], d = 0) => `${mid(a).toFixed(d)} (${Math.min(...a).toFixed(d)}-${Math.max(...a).toFixed(d)})`;
const col = (f: (r: (typeof runs)[string]) => string) => chosen.map((i) => f(runs[i.name]!)).join(' | ');
console.log(`| | ${chosen.map((i) => i.name).join(' | ')} |\n|---|${chosen.map(() => '---|').join('')}`);
console.log(`| Memory at rest, MB: median (range) | ${col((r) => spread(r.map((x) => x.idleMb)))} |`);
console.log(`| Peak memory under load, MB | ${col((r) => spread(r.map((x) => x.peakMb)))} |`);
for (const op of ops) {
  console.log(`| ${op}: requests a second | ${col((r) => spread(r.map((x) => x.cells[op].rps)))} |`);
  console.log(`| ${op}: p50 / p95 / p99 ms | ${col((r) => `${spread(r.map((x) => x.cells[op].p50), 1)} / ${spread(r.map((x) => x.cells[op].p95), 1)} / ${spread(r.map((x) => x.cells[op].p99), 1)}`)} |`);
}
console.log(`\nErrors in all runs: ${Object.entries(runs).map(([n, r]) => `${n} ${r.reduce((s, x) => s + ops.reduce((t, o) => t + x.cells[o].errors, 0), 0)}`).join(', ')}`);
console.log(`Other work on the machine before each run (busy %, 1 s): ${Object.values(runs).flat().map((x) => x.othersBusy).join(' ')}; free memory MB before: ${Math.min(...Object.values(runs).flat().map((x) => x.freeMb))} to ${Math.max(...Object.values(runs).flat().map((x) => x.freeMb))}`);
console.log(`Machine busy during the runs (%, harness included): ${Object.values(runs).flat().flatMap((x) => ops.map((o) => x.cells[o].busy)).sort((a, b) => a - b).filter((_, i, all) => i === 0 || i === Math.floor(all.length / 2) || i === all.length - 1).join(' / ')} (lowest / median / highest)`);
writeFileSync(join(ROOT, 'run', `${OUT}.json`), JSON.stringify({ rounds, SECONDS, AT_ONCE, WARM, node: process.version, runs }, null, 1));
process.exit(0);
