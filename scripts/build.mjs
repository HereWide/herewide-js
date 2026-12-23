/**
 * Builds dist/: one ES module per entry (esbuild) and the declarations of `herewide/actions` (tsc).
 * Everything it bundles is inside this folder.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dir = resolve(fileURLToPath(import.meta.url), '..', '..');

/** Adds .js to relative specifiers in declaration files, so Node16/NodeNext consumers resolve them. */
export function addJsExtensions(source) {
  return source.replace(/(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+?)\2/g, (m, pre, q, spec) =>
    /\.(js|json|css)$/.test(spec) ? m : `${pre}${q}${spec}.js${q}`,
  );
}
function walk(d, out = []) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

rmSync(join(dir, 'dist'), { recursive: true, force: true });
await build({
  absWorkingDir: dir,
  entryPoints: { main: 'src/main.ts', actions: 'src/actions/index.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  legalComments: 'none',
  define: { __HEREWIDE_CHANNEL__: JSON.stringify(process.env.HEREWIDE_CHANNEL === 'local' ? 'local' : 'published') },
  logLevel: 'warning',
});
// No chmod: Windows cannot set the bit, so the tarball would differ by system. npm makes the bin executable when it installs it.
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const r = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.build.json')], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('Type declarations failed');
for (const file of walk(join(dir, 'dist'))) if (file.endsWith('.d.ts')) writeFileSync(file, addJsExtensions(readFileSync(file, 'utf8')));
console.log('built herewide');
