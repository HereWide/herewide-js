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
 *
 * One thing differs by system, and is put right here. On Linux and macOS npm marks the command's file (package.json
 * "bin") as executable in the archive; on Windows it does not. The files are the same, the archives were not: the first
 * run on all three systems showed it (1 January 2027). Releases are published from Linux, so on Windows the copy that
 * is left here gets the same mark, and is then the archive Linux makes, byte for byte. Nothing is published from here.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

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

/** The archive with the command's files marked executable, as npm marks them on Linux and macOS. Unchanged where they are already. */
function asPublished(tgz) {
  const bin = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).bin ?? {};
  const commands = new Set((typeof bin === 'string' ? [bin] : Object.values(bin)).map((p) => `package/${String(p).replace(/^\.\//, '')}`));
  const tar = Buffer.from(gunzipSync(tgz));
  let changed = 0;
  for (let o = 0; o + 512 <= tar.length;) {
    const h = tar.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const text = (a, n) => h.subarray(a, a + n).toString('latin1').replace(/\0.*$/s, '');
    const size = parseInt(text(124, 12).trim() || '0', 8), name = text(345, 155) ? `${text(345, 155)}/${text(0, 100)}` : text(0, 100), mode = parseInt(text(100, 8).trim(), 8);
    if (commands.has(name) && (mode & 0o111) !== 0o111) {
      const was = h.subarray(148, 156).toString('latin1'), digits = was.replace(/[^0-7].*$/s, '').length;
      h.write(`${(mode | 0o111).toString(8).padStart(6, '0')} \0`, 100, 8, 'latin1');
      h.fill(0x20, 148, 156);
      let sum = 0; for (const b of h) sum += b;
      h.write(sum.toString(8).padStart(digits, '0') + was.slice(digits), 148, 8, 'latin1'); // the header's checksum, in the shape it had
      changed += 1;
    }
    o += 512 + Math.ceil(size / 512) * 512;
  }
  if (!changed) return { tgz, changed };
  const again = gzipSync(tar, { level: 9 });
  again[8] = tgz[8]; again[9] = tgz[9]; // the two bytes of the gzip header that say how and where it was made, as npm wrote them
  // Only the mark may differ: compressed again without it, the archive must be the one npm made.
  const back = gzipSync(gunzipSync(tgz), { level: 9 }); back[8] = tgz[8]; back[9] = tgz[9];
  if (!back.equals(tgz)) throw new Error('This npm compresses differently from what this script expects: the archive cannot be compared with the one Linux makes. Pack on Linux.');
  return { tgz: again, changed };
}

const npmVersion = (win ? execFileSync('npm --version', { encoding: 'utf8', shell: true }) : execFileSync('npm', ['--version'], { encoding: 'utf8' })).trim();
const a = packOnce();
const b = packOnce();
try {
  console.log(`npm ${npmVersion}, Node ${process.versions.node}, SOURCE_DATE_EPOCH=${env.SOURCE_DATE_EPOCH}`);
  console.log(`first:  ${a.sha256}  ${a.name} (${a.files} files)`);
  console.log(`second: ${b.sha256}  ${b.name} (${b.files} files)`);
  if (a.sha256 !== b.sha256) { console.error('NOT reproducible: the two tarballs differ.'); process.exit(1); }
  const out = asPublished(readFileSync(a.file)), sha256 = createHash('sha256').update(out.tgz).digest('hex');
  if (out.changed) console.log(`as published: ${sha256}  (the command's file marked executable, as npm marks it on Linux and macOS: ${out.changed} entry)`);
  writeFileSync(join(root, a.name), out.tgz);
  writeFileSync(join(root, `${a.name}.sha256`), `${sha256}  ${a.name}\n`);
  console.log(`Reproducible. Wrote ${a.name} and ${a.name}.sha256.`);
} finally {
  rmSync(a.dest, { recursive: true, force: true });
  rmSync(b.dest, { recursive: true, force: true });
}
