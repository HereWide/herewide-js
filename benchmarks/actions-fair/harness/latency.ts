// Time per call and calls per second, on loopback, warm, one server process, several rounds; the order turns by one each round so that nobody is always first.
// node latency.ts [rounds=5]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { httpFetch, impls, mcpClient, request, ROOT, Site } from './lib.ts';

const rounds = Number(process.argv[2] ?? 5);
const CALLS = 500, WARM = 300, AT_ONCE = 16, SECONDS = 2;
type Op = 'REST read' | 'REST booking' | 'MCP read' | 'MCP booking';
const ops: Op[] = ['REST read', 'REST booking', 'MCP read', 'MCP booking'];
const times: Record<string, Record<Op, number[]>> = {};
const speed: Record<string, Record<Op, number[]>> = {};
for (const i of impls) { times[i.name] = { 'REST read': [], 'REST booking': [], 'MCP read': [], 'MCP booking': [] }; speed[i.name] = { 'REST read': [], 'REST booking': [], 'MCP read': [], 'MCP booking': [] }; }
let id = 0;

for (let round = 0; round < rounds; round += 1) {
  for (let k = 0; k < impls.length; k += 1) {
    const impl = impls[(k + round) % impls.length]!;
    const site = new Site(impl, [7150 + Number(impl.id)]);
    await site.start(0);
    const port = site.ports[0]!;
    const client = await mcpClient(impl, port, 'ann-token', { fetch: httpFetch });
    const read = { cabin: 'loch', month: '2027-06' };
    const booking = () => ({ cabin: 'glen', night: '2027-07-04', guest: 'Ann Guest', request_id: `l-${(id += 1)}` });
    const rest = async (tool: string, body: object) => { const r = await request(port, 'POST', `/api/${tool}`, body, 'ann-token'); if (r.status !== 200) throw new Error(`${impl.name}: ${r.status} ${r.text}`); };
    const mcp = async (name: string, args: object) => { const r = await client.callTool({ name, arguments: args as Record<string, unknown> }); if (r.isError) throw new Error(`${impl.name}: ${JSON.stringify(r)}`); };
    const run: Record<Op, () => Promise<void>> = { 'REST read': () => rest('free_nights', read), 'REST booking': () => rest('book_cabin', booking()), 'MCP read': () => mcp('free_nights', read), 'MCP booking': () => mcp('book_cabin', booking()) };
    for (const op of ops) {
      for (let i = 0; i < WARM; i += 1) await run[op]();
      for (let i = 0; i < CALLS; i += 1) { const t = performance.now(); await run[op](); times[impl.name]![op].push(performance.now() - t); }
      let done = 0; const start = performance.now();
      await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (performance.now() - start < SECONDS * 1000) { await run[op](); done += 1; } }));
      speed[impl.name]![op].push(done / ((performance.now() - start) / 1000));
    }
    await client.close();
    await site.stopAll();
    console.error(`round ${round + 1}, ${impl.name}`);
  }
}
const at = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]!;
const mid = (a: number[]) => at(a, 0.5);
console.log(`| | ${impls.map((i) => i.name).join(' | ')} |\n|---|${impls.map(() => '---|').join('')}`);
for (const op of ops) {
  console.log(`| ${op}, p50 / p95 / p99 ms | ${impls.map((i) => [0.5, 0.95, 0.99].map((p) => at(times[i.name]![op], p).toFixed(2)).join(' / ')).join(' | ')} |`);
  console.log(`| ${op}, calls a second: median (lowest-highest round) | ${impls.map((i) => { const s = speed[i.name]![op]; return `${Math.round(mid(s))} (${Math.round(Math.min(...s))}-${Math.round(Math.max(...s))})`; }).join(' | ')} |`);
}
writeFileSync(join(ROOT, 'run', 'latency.json'), JSON.stringify({ rounds, CALLS, WARM, AT_ONCE, SECONDS, speed, medians: Object.fromEntries(impls.map((i) => [i.name, Object.fromEntries(ops.map((op) => [op, mid(times[i.name]![op])]))])) }, null, 1));
process.exit(0);
