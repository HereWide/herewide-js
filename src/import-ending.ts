/** How a TypeScript project's files name each other: './shop', './shop.js' (what Node itself needs) or './shop.ts'. Read from the code as text; nothing is run. */
import { existsSync, readdirSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { dirname, join } from 'node:path';

const RELATIVE = /(?:from|import)\s*\(?\s*['"]\.{1,2}\/[^'"]*?(\.[jt]s)?['"]/g;
/** The ending a file's own relative imports have. undefined: it has none. */
const endingOf = (text: string): string | undefined => { const all = [...text.matchAll(RELATIVE)].filter((m) => !/\.(?:json|s?css|less|svg|png|jpe?g|webp|wasm|node|[cm][jt]s|[jt]sx)['"]$/.test(m[0])).map((m) => m[1] ?? ''); return all.find((x) => x) ?? all[0]; };
/** The ending this project's imports need: as the files beside it have, else as its TypeScript settings say (Node itself finds nothing without one). */
export function endingFor(root: string, from: string): string {
  const at = dirname(join(root, from));
  const own = existsSync(join(root, from)) ? endingOf(readFileSync(join(root, from), 'utf8')) : undefined;
  if (own !== undefined) return own;
  let names: string[] = []; try { names = readdirSync(at); } catch { /* a new folder */ }
  const beside = names.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts') && !f.startsWith('herewide-')).slice(0, 40).map((f) => { try { return endingOf(readFileSync(join(at, f), 'utf8')); } catch { return undefined; } }).filter((x) => x !== undefined);
  if (beside.length) return beside.find((x) => x) ?? '';
  let settings = ''; try { settings = readFileSync(join(root, 'tsconfig.json'), 'utf8').replace(/^\s*\/\/.*$/gm, ''); } catch { /* none */ }
  return /"allowImportingTsExtensions"\s*:\s*true/.test(settings) ? '.ts' : /"module(?:Resolution)?"\s*:\s*"node(?:16|18|20|next)"|"@tsconfig\/node\d/i.test(settings) ? '.js' : '';
}
