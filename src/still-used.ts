import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, posix } from 'node:path';

/**
 * Which files HereWide is about to delete are still used by the rest of the project. HereWide deletes a file only when it is exactly as
 * HereWide wrote it AND nothing here uses it: `lib/herewide.ts` exists to be imported by your code, so taking it away can stop your website from
 * building. When in doubt a file counts as used: one left too many does no harm, one deleted too many does.
 *
 * `after`: what each file will hold once HereWide's own lines are out, or null for a file that would be deleted. Reads only.
 * Returns the files that must stay, each with the lines that use it (`app/orders.ts:1: import …`).
 */
export function stillUsed(root: string, after: ReadonlyMap<string, string | null>): Map<string, string[]> {
  const going = new Map([...after].filter(([, text]) => text === null).map(([path]) => [path, target(path, read(join(root, path)) ?? '')]));
  const used = new Map<string, string[]>();
  if (!going.size) return used;
  const look = (file: string, text: string): string[] => {
    const found: string[] = [];
    for (const [path, t] of going) {
      if (path === file) continue;
      const lines = usesOf(t, file, text);
      if (!lines.length) continue;
      if (!used.has(path)) found.push(path);
      used.set(path, [...(used.get(path) ?? []), ...lines].slice(0, 20));
    }
    return found;
  };
  let kept: string[] = [];
  for (const file of filesOf(root)) {
    const text = after.has(file) ? after.get(file)! : read(join(root, file));
    if (text) kept.push(...look(file, text));
  }
  // A file that stays may itself use another that was to go (instrumentation.ts uses lib/herewide.ts).
  while (kept.length) kept = kept.flatMap((file) => look(file, read(join(root, file)) ?? ''));
  return used;
}

const EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py)$/;
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx|html?|py)$/;
/** Files that can point at a source file by its path: an alias in tsconfig.json, an entry in package.json, a line in a Dockerfile. */
const SETTINGS = /(?:^|\/)(?:(?:[tj]sconfig[\w.-]*|package|project|nx|turbo|vercel|nodemon|deno)\.json|deno\.jsonc|pyproject\.toml|Dockerfile[\w.-]*|Procfile|[\w.-]*\.config\.[cm]?[jt]s)$/;
/** What a path alias usually starts with: @/lib/x, ~/lib/x, $lib/x, #lib/x. A scope with a name (@opentelemetry/instrumentation) is a package. */
const ALIAS_ROOT = /^(?:@|~|~~|@@|#|\$|src|app)$/;

interface Target { stem: string; segments: string[]; python: string | null; auto: string[]; mention: RegExp }

export function target(path: string, source: string): Target {
  const stem = path.replace(EXT, '');
  // Nuxt gives everything server/utils exports to every server file, with no import line.
  const auto = /(?:^|\/)server\/utils\/[^/]+$/.test(path) ? [...source.matchAll(/^export\s+(?:async\s+)?(?:const|let|function|class)\s+(\w+)/gm)].map((m) => m[1]!) : [];
  // A path of one part ("instrumentation") is also the name of packages: it counts in settings only with its ending.
  const named = stem.includes('/') ? stem : path;
  return { stem, segments: stem.split('/'), python: path.endsWith('.py') ? stem.split('/').pop()! : null, auto, mention: new RegExp(`(?:^|[^\\w-])${named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`) };
}

export function usesOf(t: Target, file: string, text: string): string[] {
  const base = t.segments.at(-1)!;
  if (!text.includes(base) && !t.auto.some((n) => text.includes(n))) return [];
  const python = file.endsWith('.py'), settings = SETTINGS.test(file), server = /(?:^|\/)server\//.test(file);
  return text.split(/\r?\n/).flatMap((line, i) => {
    if (python ? /^\s*#/.test(line) : /^\s*(?:\/\/|\*(?!\/))/.test(line)) return [];
    const uses = (t.python !== null && python && new RegExp(`\\b${t.python}\\b`).test(line))
      || (settings && t.mention.test(line))
      || (!python && [...line.matchAll(/(['"`])([^'"`\s]{1,300})\1/g)].some((m) => pointsAt(t, file, m[2]!)))
      || (server && t.auto.some((n) => new RegExp(`(?<![\\w.$'"])${n}\\b`).test(line)));
    return uses ? [`${file}:${i + 1}: ${line.trim().slice(0, 160)}`] : [];
  });
}

function pointsAt(t: Target, file: string, spec: string): boolean {
  const path = spec.replace(/\?.*$/, '').replace(EXT, '');
  if (/^\.\.?\//.test(path)) return posix.normalize(posix.join(posix.dirname(file), path)) === t.stem;
  if (path.includes('://')) return false;
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2 && !path.startsWith('/')) return false;
  if (parts.at(-1) !== t.segments.at(-1)) return false;
  if (path.startsWith('/')) return parts.join('/') === t.stem || t.stem.endsWith(`/${parts.join('/')}`);
  if (parts.length === 2 && ALIAS_ROOT.test(parts[0]!)) return true;
  return t.segments.length > 1 && parts.at(-2)!.replace(/^[@~$#]+/, '') === t.segments.at(-2);
}

/** What a tool keeps for itself, and files that need nothing: pictures and the like, words for people, locks and lists of what to leave out. */
const TOOLS = /^(?:node_modules|__pycache__|\.(?:git|hg|svn|next|nuxt|output|svelte-kit|astro|vercel|netlify|turbo|cache|parcel-cache|herewide|venv|yarn|pnpm-store|idea|claude|agents|cursor))$/;
const NEEDS_NOTHING = /\.(?:png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|eot|mp[34]|webm|mov|wav|pdf|zip|gz|tgz|br|wasm|node|exe|dll|db|sqlite3?|herewide\.tmp|map|log|lock|mdc?|txt|patch|diff)$|^(?:package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json|bun\.lockb?|\.\w+ignore|\.env(?!\.\w*(?:example|sample)).*|LICENSE|CHANGELOG)$/i;
/** Whether a folder holds what a build wrote: it has such a name, stands beside a package.json, and Git leaves it out or TypeScript writes there. One like it among your sources is your own. */
function builtHere(root: string, rel: string): boolean {
  const [, above, name] = /^(.*?)([^/]+)$/.exec(rel)!; if (!/^(?:dist|build|out|coverage)$/.test(name!) || (above && !existsSync(join(root, above, 'package.json')))) return false;
  if (spawnSync('git', ['check-ignore', '-q', rel], { cwd: root, windowsHide: true }).status === 0) return true;
  return new RegExp(String.raw`^\s*/?${name}/?\s*$`, 'm').test(read(join(root, above!, '.gitignore')) ?? '') || new RegExp(String.raw`"outDir"\s*:\s*"(?:\./)?${name}/?"`).test(read(join(root, above!, 'tsconfig.json')) ?? '');
}
/** Every file of the project's own that could need something, whatever its kind: scripts, workflows and settings too. */
export function everyFile(root: string): Array<{ file: string; text: string }> {
  const found: Array<{ file: string; text: string }> = [];
  const go = (rel: string, depth: number): void => {
    let entries: import('node:fs').Dirent[] = []; try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < 24 && !TOOLS.test(e.name) && !builtHere(root, at)) go(at, depth + 1); continue; }
      const text = e.isFile() && !NEEDS_NOTHING.test(e.name) ? read(join(root, at)) : null; if (text && !text.slice(0, 1000).includes('\0')) found.push({ file: at, text });
    }
  };
  go('', 0); return found;
}
export function filesOf(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) { if (depth < 24 && e.name !== 'node_modules' && !e.name.startsWith('.') && e.name !== '__pycache__') walk(join(dir, e.name), `${rel}${e.name}/`, depth + 1); }
      else if (e.isFile() && (CODE.test(e.name) || SETTINGS.test(e.name))) files.push(rel + e.name);
    }
  };
  walk(root, '', 0);
  return files;
}

export const read = (path: string): string | null => { try { return statSync(path).size > 2_000_000 ? null : readFileSync(path, 'utf8'); } catch { return null; } };

/** The lines printed under a file that stays because the project uses it. */
export const usedLines = (path: string, uses: string[], indent = '  '): string[] => [`${indent}kept ${path}: your code uses it, and would stop working without it`, ...uses.slice(0, 5).map((u) => `${indent}    ${u}`), ...(uses.length > 5 ? [`${indent}    and ${uses.length - 5} more`] : [])];
