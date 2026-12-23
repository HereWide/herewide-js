/**
 * `npm run pack:check`
 *
 * Builds and packs the package twice, from scratch each time, and stops unless both tarballs are byte-identical.
 * Then leaves one copy as ./herewide-<version>.tgz with its SHA-256 next to it (herewide-<version>.tgz.sha256).
 *
 * Why it is reproducible: esbuild and tsc give the same output for the same input; npm pack writes every entry with
 * the same fixed modification time and file mode and gzips without a timestamp; .gitattributes keeps line endings LF
 * on every system. SOURCE_DATE_EPOCH is set as well (to the last commit's time when git is available), so any tool
 * that reads it agrees, but nothing in this build depends on the clock.
 *
 * The tarball depends on the npm version that packs it (npm decides the archive's layout), so compare tarballs made
 * with the same major version of npm. The release workflow uses Node 24 and its npm.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const win = process.platform === 'win32';
const env = { ...process.env, npm_config_update_notifier: 'false' };
if (!env.SOURCE_DATE_EPOCH) {
  try { env.SOURCE_DATE_EPOCH = execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { env.SOURCE_DATE_EPOCH = '0'; }
}

function packOnce() {
  const dest = mkdtempSync(join(tmpdir(), 'herewide-pack-'));
  const args = ['pack', '--json', '--pack-destination', dest];
  // On Windows npm is a .cmd file, which only a shell runs: one quoted command line.
  const r = win ? spawnSync(['npm', ...args].map((a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a)).join(' '), { cwd: root, encoding: 'utf8', env, shell: true }) : spawnSync('npm', args, { cwd: root, encoding: 'utf8', env });
  if (r.status !== 0) { process.stderr.write(r.stdout + r.stderr); throw new Error('npm pack failed'); }
  const [info] = JSON.parse(r.stdout.slice(r.stdout.search(/^\[/m))); // prepack's build output comes first
  const file = join(dest, info.filename);
  return { dest, file, name: info.filename, files: info.files.length, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') };
}

const npmVersion = (win ? execFileSync('npm --version', { encoding: 'utf8', shell: true }) : execFileSync('npm', ['--version'], { encoding: 'utf8' })).trim();
const a = packOnce();
const b = packOnce();
try {
  console.log(`npm ${npmVersion}, Node ${process.versions.node}, SOURCE_DATE_EPOCH=${env.SOURCE_DATE_EPOCH}`);
  console.log(`first:  ${a.sha256}  ${a.name} (${a.files} files)`);
  console.log(`second: ${b.sha256}  ${b.name} (${b.files} files)`);
  if (a.sha256 !== b.sha256) { console.error('NOT reproducible: the two tarballs differ.'); process.exit(1); }
  copyFileSync(a.file, join(root, a.name));
  writeFileSync(join(root, `${a.name}.sha256`), `${a.sha256}  ${a.name}\n`);
  console.log(`Reproducible. Wrote ${a.name} and ${a.name}.sha256.`);
} finally {
  rmSync(a.dest, { recursive: true, force: true });
  rmSync(b.dest, { recursive: true, force: true });
}
