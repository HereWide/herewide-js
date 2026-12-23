// Copies this folder outside the repository, packs HereWide Actions from this repository's own build, and installs every implementation at the versions its package.json names.
// Normally run by all.mjs. By hand, after building the repository: node <this folder>/setup.mjs [--copy-only]
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const to = resolve(process.env.FAIR_DIR ?? join(tmpdir(), 'herewide-actions-fair'));
const repo = resolve(process.env.FAIR_REPO ?? join(from, '../..')); // the repository root: this folder is benchmarks/actions-fair of it
const pkg = resolve(process.env.FAIR_PACKAGE_DIR ?? repo); // the folder that holds the HereWide package (the repository root itself)
const npm = (cwd, ...args) => {
  const r = spawnSync('npm', args, { cwd, shell: true, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed in ${cwd}`);
};
mkdirSync(to, { recursive: true });
const folders = readdirSync(from, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
for (const d of folders) cpSync(join(from, d), join(to, d), { recursive: true, filter: (p) => !p.includes('node_modules') });
writeFileSync(join(to, 'package.json'), '{ "private": true, "type": "module" }\n');
// Shared by the four that have none of it built in, copied into each so that each is counted for it.
for (const d of folders.filter((n) => /^[1-4]-/.test(n))) for (const f of readdirSync(join(from, 'shared'))) cpSync(join(from, 'shared', f), join(to, d, f));
// Second task: the business's existing API, and the official UCP schemas the checkout is validated against (both are in the repository).
const existingApi = join(repo, 'examples/actions-existing-api/existing-api.mjs');
if (!existsSync(existingApi)) throw new Error(`${existingApi} not found`);
mkdirSync(join(to, 'given'), { recursive: true });
cpSync(existingApi, join(to, 'given/inn-api.mjs'));
cpSync(join(repo, 'tests/fixtures/ucp-official/2026-04-08/schemas'), join(to, 'ucp-schemas'), { recursive: true });
if (!process.argv.includes('--copy-only')) {
  rmSync(join(to, 'tgz'), { recursive: true, force: true });
  mkdirSync(join(to, 'tgz'), { recursive: true });
  // The package is packed from this repository's own build; prepack rebuilds it, so the tarball is always the current source.
  npm(pkg, 'pack', '--ignore-scripts', '--pack-destination', `"${resolve(to, 'tgz')}"`);
  const tgz = readdirSync(join(to, 'tgz')).find((n) => /^herewide-.*\.tgz$/.test(n));
  const pj = JSON.parse(readFileSync(join(to, '5-herewide/package.json'), 'utf8'));
  pj.dependencies.herewide = `file:../tgz/${tgz}`;
  writeFileSync(join(to, '5-herewide/package.json'), `${JSON.stringify(pj, null, 2)}\n`);
  // npm keeps an installed file: package of the same version, even when its contents have changed.
  for (const p of ['node_modules', 'package-lock.json']) rmSync(join(to, '5-herewide', p), { recursive: true, force: true });
  // The four competitors come from npm at the exact versions their package.json files name.
  for (const d of folders.filter((n) => /^[1-9]-|^harness$/.test(n))) npm(join(to, d), 'install', '--ignore-scripts', '--no-audit', '--no-fund');
}
console.log(`ready in ${to}`);
