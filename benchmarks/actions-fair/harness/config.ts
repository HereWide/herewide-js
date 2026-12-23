// Configuration complexity: what a developer has to set before the implementation runs, counted from the source, not estimated. Environment values are the distinct
// process.env names the implementation's own files read (NODE_ENV excluded). Files are the files that must exist for it to start (source files, package.json and any
// tsconfig). Options are the keys of the setting objects passed to the library's setup calls, read by hand and listed in the write-up.
// node config.ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { impls, ROOT } from './lib.ts';

const rows: Record<string, Record<string, unknown>> = {};
for (const task of [1, 2]) {
  const files = task === 1 ? ['server.ts', 'guard.ts'] : ['inn.ts', 'guard.ts', 'inn-core.ts', 'upstream.ts', 'ucp-by-hand.ts'];
  for (const i of impls) {
    const present = files.filter((f) => existsSync(join(ROOT, i.dir, f)));
    const env = new Set(present.flatMap((f) => [...readFileSync(join(ROOT, i.dir, f), 'utf8').matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]!)));
    env.delete('NODE_ENV');
    const config = ['package.json', 'tsconfig.json'].filter((f) => existsSync(join(ROOT, i.dir, f)));
    rows[`${task}:${i.name}`] = { task, envValues: env.size, env: [...env].sort().join(' '), files: present.length + config.length, sourceFiles: present.length, configFiles: config.length };
  }
}
console.table(rows);
writeFileSync(join(ROOT, 'run', 'config.json'), JSON.stringify(rows, null, 1));
