// One command for everything in this folder: build HereWide Actions from this repository, install every implementation, then run the checks and measurements in order
// (one implementation at a time; about 45 minutes with 3 rounds, about 10 with --quick). Run from anywhere:  node <this folder>/all.mjs [--quick]
// --quick: one round of everything, for a smoke test. Results land in <FAIR_DIR>/run/*.json and *.log, and the tables of every step in <FAIR_DIR>/run/SUMMARY.txt.
// FAIR_DIR (optional): where the work folder goes; default is a folder under the operating system's temporary folder.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// This folder is benchmarks/actions-fair/harness of the repository; FAIR_REPO and FAIR_SKIP_BUILD let a wrapper point it at another checkout it has built itself.
const repo = resolve(process.env.FAIR_REPO ?? join(here, '../../..'));
const to = resolve(process.env.FAIR_DIR ?? join(tmpdir(), 'herewide-actions-fair'));
process.env.FAIR_DIR = to;
const rounds = process.argv.includes('--quick') ? '1' : '3';
const summary = [];
const started = Date.now();
const run = (cwd, cmd, args, log) => {
  console.log(`\n== ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd, shell: true, encoding: 'utf8', maxBuffer: 1 << 28, env: process.env });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (log) { mkdirSync(join(to, 'run'), { recursive: true }); writeFileSync(join(to, 'run', log), text); summary.push(`== ${args.join(' ')}\n${r.stdout ?? ''}`); }
  console.log(r.stdout ?? '');
  if (r.status !== 0 && !log?.startsWith('suite')) throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stderr ?? ''}`);
};
console.log(`Repository ${repo}; work folder ${to}`);
if (!process.env.FAIR_SKIP_BUILD) {
  if (!existsSync(join(repo, 'node_modules'))) run(repo, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
  run(repo, 'npm', ['run', 'build']);
}
run(repo, 'node', [`"${join(here, 'setup.mjs')}"`]);
const h = join(to, 'harness');
run(h, 'node', ['suite.ts'], 'suite.log'); // task 1, 35 checks (the exit code is not the verdict: read the table)
run(h, 'node', ['suite2.ts'], 'suite2.log'); // task 2, 38 checks
run(h, 'node', ['count.ts'], 'count.log');
run(h, 'node', ['count.ts', '--task=2'], 'count2.log');
run(h, 'node', ['config.ts'], 'config.log');
run(h, 'node', ['load.ts', rounds, '5'], 'load.log'); // memory, sustained throughput, p50, p95 and p99, errors
run(h, 'node', ['outage.ts', rounds], 'outage.log');
const header = `HereWide Actions comparison, ${rounds === '1' ? 'quick run (1 round)' : '3 rounds'}, node ${process.version}, ${process.platform} ${process.arch}, ${Math.round((Date.now() - started) / 60000)} minutes\n`;
writeFileSync(join(to, 'run', 'SUMMARY.txt'), `${header}\n${summary.join('\n')}\n`);
console.log(`\nDone. Tables in ${join(to, 'run', 'SUMMARY.txt')}; raw results in ${join(to, 'run')}`);
