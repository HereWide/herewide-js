/**
 * `npm run smoke [-- path/to/herewide-x.y.z.tgz]`
 *
 * Runs the packed tarball the way a user runs the published package: `npx --package=<tarball> herewide …` on Linux and macOS.
 * On Windows it installs the tarball into a temporary folder (`npm install --prefix`) and runs it with node, because a
 * shell there may hand a .tgz path to the program that opens archives. Then, against three small sites made here:
 * static HTML, a Next.js App Router project and a Vite project. For each one it checks:
 *
 *   1. `install --dry-run` exits 0, names the site's kind, shows the production script address and changes no file;
 *   2. `install --project-key pk_… --no-verify` changes the expected file and records the change in .herewide/install.json;
 *   3. a second `install` changes nothing;
 *   4. `remove` puts every file back byte for byte and leaves no file behind.
 *
 * Nothing is sent anywhere: the real install points at an address that cannot be reached (HEREWIDE_ORIGIN), so any
 * unexpected network use fails the run instead of reaching a real service. No account and no key are needed.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const given = process.argv[2];
const tarball = resolve(given ?? join(root, `herewide-${version}.tgz`));
try { statSync(tarball); } catch { console.error(`No tarball at ${tarball}. Run \`npm pack\` (or \`npm run pack:check\`) first, or pass its path.`); process.exit(1); }

const work = mkdtempSync(join(tmpdir(), 'herewide-smoke-'));
const KEY = `pk_${'a'.repeat(24)}`;
const UNREACHABLE = 'http://127.0.0.1:9';

const SITES = {
  'static-html': {
    kind: 'Static HTML',
    changes: ['about.html', 'index.html'],
    files: {
      'index.html': '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>A static site</title>\n</head>\n<body>\n<h1>Hello</h1>\n</body>\n</html>\n',
      'about.html': '<!doctype html>\n<html lang="en">\n<head><title>About</title></head>\n<body><p>About us</p></body>\n</html>\n',
    },
  },
  'next-app-router': {
    kind: 'Next.js (App Router)',
    changes: ['app/layout.tsx'],
    files: {
      'package.json': `${JSON.stringify({ name: 'next-fixture', private: true, scripts: { dev: 'next dev', build: 'next build' }, dependencies: { next: '16.0.0', react: '19.2.0', 'react-dom': '19.2.0' } }, null, 2)}\n`,
      'app/layout.tsx': "export const metadata = { title: 'Fixture' };\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang=\"en\">\n      <body>{children}</body>\n    </html>\n  );\n}\n",
      'app/page.tsx': 'export default function Page() {\n  return <h1>Hello</h1>;\n}\n',
    },
  },
  vite: {
    kind: 'Vite',
    changes: ['index.html'],
    files: {
      'package.json': `${JSON.stringify({ name: 'vite-fixture', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '7.0.0' } }, null, 2)}\n`,
      'index.html': '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>Vite fixture</title>\n  </head>\n  <body>\n    <div id="app"></div>\n    <script type="module" src="/src/main.js"></script>\n  </body>\n</html>\n',
      'src/main.js': "document.querySelector('#app').textContent = 'Hello';\n",
    },
  },
};

/** Every file under `dir` with the SHA-256 of its bytes. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p).split('\\').join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const changed = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort();

const win = process.platform === 'win32';
const quote = (x) => (/[\s"&|<>^]/.test(x) ? `"${x}"` : x);
const env = (extra) => ({ ...process.env, HEREWIDE_NO_BROWSER: '1', NO_COLOR: '1', npm_config_update_notifier: 'false', ...extra });
/** Windows: the tarball installed once into a folder of its own, then run with node. */
let toolMain = null;
function installOnce(work) {
  if (toolMain) return toolMain;
  const prefix = join(work, '.tool');
  const r = spawnSync(['npm', 'install', '--no-save', '--no-audit', '--no-fund', '--prefix', prefix, tarball].map(quote).join(' '), { encoding: 'utf8', shell: true, env: env({}), timeout: 180_000 });
  if (r.status !== 0) { console.error(r.stdout + r.stderr); throw new Error('npm install of the tarball failed'); }
  toolMain = join(prefix, 'node_modules', 'herewide', 'dist', 'main.js');
  return toolMain;
}

/** Runs the packed command in `cwd` as a user would. */
function herewide(cwd, args, extra = {}) {
  const r = win
    ? spawnSync(process.execPath, [installOnce(work), ...args], { cwd, encoding: 'utf8', env: env(extra), timeout: 180_000 })
    : spawnSync('npx', ['--yes', `--package=${tarball}`, 'herewide', ...args], { cwd, encoding: 'utf8', env: env(extra), timeout: 180_000 });
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}`, error: r.error };
}

const failures = [];
function check(site, what, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) { failures.push(`${site}: ${what}`); if (detail) console.log(detail.replace(/^/gm, '        ')); }
}

try {
  console.log(`Tarball: ${tarball}`);
  const v = herewide(work, ['--version']);
  check('all', `--version prints ${version}`, v.code === 0 && v.text.includes(version), v.text || String(v.error));
  const help = herewide(work, ['--help']);
  check('all', '--help exits 0 and names install, doctor and remove', help.code === 0 && ['install', 'doctor', 'remove'].every((c) => help.text.includes(`npx herewide ${c}`)), help.text);

  for (const [name, site] of Object.entries(SITES)) {
    console.log(`\n${name}`);
    const dir = join(work, name);
    for (const [file, text] of Object.entries(site.files)) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    const before = snapshot(dir);

    const dry = herewide(dir, ['install', '--dry-run'], { HEREWIDE_ORIGIN: '' });
    check(name, 'install --dry-run exits 0', dry.code === 0, dry.text);
    check(name, `install --dry-run recognises ${site.kind}`, dry.text.includes(`HereWide ${version}: ${site.kind}`), dry.text);
    check(name, 'install --dry-run shows the production script address', dry.text.includes('https://herewide.com/herewide.js'), dry.text);
    check(name, 'install --dry-run changes no file', same(snapshot(dir), before), changed(before, snapshot(dir)).join('\n'));

    const first = herewide(dir, ['install', '--project-key', KEY, '--no-verify'], { HEREWIDE_ORIGIN: UNREACHABLE });
    const installed = snapshot(dir);
    check(name, 'install exits 0', first.code === 0, first.text);
    check(name, `install changes ${site.changes.join(' and ')} and records it`, same(changed(before, installed), [...site.changes, '.herewide/install.json'].sort()), changed(before, installed).join('\n'));

    const second = herewide(dir, ['install', '--project-key', KEY, '--no-verify'], { HEREWIDE_ORIGIN: UNREACHABLE });
    check(name, 'a second install exits 0 and changes nothing', second.code === 0 && same(snapshot(dir), installed), `${second.text}\n${changed(installed, snapshot(dir)).join('\n')}`);

    const removed = herewide(dir, ['remove'], { HEREWIDE_ORIGIN: UNREACHABLE });
    check(name, 'remove exits 0', removed.code === 0, removed.text);
    check(name, 'remove restores every file byte for byte and leaves nothing behind', same(snapshot(dir), before), changed(before, snapshot(dir)).join('\n'));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\nSmoke test FAILED (${failures.length}):\n${failures.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('\nSmoke test passed: install, a second install and remove on static HTML, Next.js App Router and Vite.');
