// What the developer writes and installs. Every file is formatted by the same Prettier first, so nobody's line length helps. A line belongs to the last marker above it
// (//@business, //@wiring, //@protection); blank lines and comments are not counted. guard.ts is counted for each of the four that need it.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prettier from 'prettier';
import { impls, ROOT } from './lib.ts';

// node count.ts          the first task (server.ts, guard.ts)
// node count.ts --task=2 the second task (inn.ts and what the four share: guard.ts, inn-core.ts, upstream.ts, ucp-by-hand.ts)
const second = process.argv.includes('--task=2');
const files = second ? ['inn.ts', 'guard.ts', 'inn-core.ts', 'upstream.ts', 'ucp-by-hand.ts'] : ['server.ts', 'guard.ts'];
const rows: Record<string, Record<string, number>> = {};
const perFile: Record<string, string> = {};
const size = (p: string): number => readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(join(p, e.name)) : e.isFile() ? statSync(join(p, e.name)).size : 0), 0);
const packages = (modules: string): string[] => (existsSync(modules) ? readdirSync(modules).filter((n) => !n.startsWith('.')).flatMap((n) => (n.startsWith('@') ? readdirSync(join(modules, n)).map((m) => join(modules, n, m)) : [join(modules, n)])).flatMap((p) => [p, ...packages(join(p, 'node_modules'))]) : []);

for (const i of impls) {
  const r: Record<string, number> = { business: 0, wiring: 0, protection: 0, characters: 0, files: 0 };
  for (const f of files.map((n) => join(ROOT, i.dir, n)).filter(existsSync)) {
    r.files! += 1;
    const before = r.business! + r.wiring! + r.protection!;
    let part = 'wiring', block = false;
    for (const raw of (await prettier.format(readFileSync(f, 'utf8'), { parser: 'typescript', singleQuote: true, printWidth: 100 })).split('\n')) {
      const line = raw.trim();
      const marker = /^\/\/@(\w+)$/.exec(line)?.[1];
      if (marker) { part = marker; continue; }
      if (line.startsWith('/*')) block = true;
      if (!block && line && !line.startsWith('//')) { r[part]! += 1; r.characters! += line.length; }
      if (line.endsWith('*/')) block = false;
    }
    perFile[i.name] = `${perFile[i.name] ?? ''}${perFile[i.name] ? ', ' : ''}${f.split(/[\\/]/).pop()} ${r.business! + r.wiring! + r.protection! - before}`;
  }
  r.total = r.business! + r.wiring! + r.protection!;
  const all = packages(join(ROOT, i.dir, 'node_modules'));
  r.packages = all.length;
  r.megabytes = Math.round(size(join(ROOT, i.dir, 'node_modules')) / 1e4) / 100;
  r.direct = Object.keys(JSON.parse(readFileSync(join(ROOT, i.dir, 'package.json'), 'utf8')).dependencies).length;
  const common = new Set(['hono', '@hono/node-server', 'zod'].map((n) => join(ROOT, i.dir, 'node_modules', n)));
  const extra = all.filter((p) => ![...common].some((c) => p === c));
  r.packagesBeyondSite = extra.length;
  r.megabytesBeyondSite = Math.round((r.megabytes - [...common].filter(existsSync).reduce((n, p) => n + size(p), 0) / 1e6) * 100) / 100;
  rows[i.name] = r;
}
console.table(rows);
console.log(Object.entries(perFile).map(([n, f]) => `${n}: ${f}`).join('\n'));
writeFileSync(join(ROOT, 'run', second ? 'count2.json' : 'count.json'), JSON.stringify(rows, null, 1));
