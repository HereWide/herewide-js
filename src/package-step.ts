/** The herewide package in a website: whether its server finds it there, the project's own command to put it in or take it out, and the Node.js it needs. Files are read only. */
import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { dirname, join, relative, resolve } from 'node:path';
import { PACKAGE, VERSION } from './origin';

/** Whether version `a` comes before `b`, with a preview before the version it is a preview of, and preview.9 before preview.10. */
export function olderVersion(a: string, b: string): boolean {
  const parts = (v: string) => { const [n, pre] = v.replace(/^v|\+.*$/g, '').split(/-(.*)/s) as [string, string?]; return { n: n.split('.').map(Number), pre: pre ? pre.split('.') : null }; };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] ?? 0) !== (y.n[i] ?? 0)) return (x.n[i] ?? 0) < (y.n[i] ?? 0);
  if (!x.pre || !y.pre) return !!x.pre && !y.pre;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]; if (p === q) continue; if (p === undefined) return true; if (q === undefined) return false;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q); return pn && qn ? Number(p) < Number(q) : pn !== qn ? pn : p < q;
  }
  return false;
}
/** The project as a command names it, quoted where it has to be: '' where the command is typed in it already. */
export const placeOf = (dir: string): string => { if (resolve(dir) === process.cwd()) return ''; const p = resolve(dir).split('\\').join('/'); return /^[\w./:~-]+$/.test(p) ? p : `"${p}"`; };
/** The project's folder and those above it, up to its workspace or its repository. Only itself where it is in neither. */
function upTo(dir: string): string[] {
  const all: string[] = [];
  for (let d = resolve(dir); ; d = dirname(d)) {
    all.push(d);
    if (existsSync(join(d, '.git')) || existsSync(join(d, 'pnpm-workspace.yaml')) || jsonAt(join(d, 'package.json')).workspaces) return all;
    if (dirname(d) === d) return all.slice(0, 1);
  }
}
const jsonAt = (f: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(readFileSync(f, 'utf8')); return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; } };
/** Whether npm sees `dir` as a package of the workspace at `root`: then it is installed from there. */
function inWorkspace(root: string, dir: string): boolean {
  const w = jsonAt(join(root, 'package.json')).workspaces, list = Array.isArray(w) ? w : (w as { packages?: unknown } | undefined)?.packages, at = relative(root, resolve(dir)).split('\\').join('/');
  return Array.isArray(list) && list.some((x) => typeof x === 'string' && new RegExp(`^${x.replace(/^\.\/|\/$/g, '').split(/(\*\*?)/).map((s) => (s === '**' ? '.*' : s === '*' ? '[^/]*' : s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`).test(at));
}
/** The oldest version a range allows, or null where it names none ("latest", "*", "<1"). */
export function oldestOf(range: string): string | null {
  const each = range.replace(/^npm:herewide@/, '').split('||').map((r) => {
    const m = r.trim().replace(/([<>=~^])\s+/g, '$1').split(/\s+/).map((c) => /^(?:>=?|[\^~=])?v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(c)).find(Boolean);
    const n = (x: string | undefined) => (x && /^\d+$/.test(x) ? x : '0');
    return m ? `${m[1]}.${n(m[2])}.${n(m[3])}${m[4] ?? ''}` : null;
  });
  return each.includes(null) ? null : (each as string[]).reduce((a, b) => (olderVersion(b, a) ? b : a));
}
/** The project's own package manager, and the commands that put a package in and take herewide out. place: the project as a command names it, where that is another folder. */
function manager(dir: string, place: string): { pm: string; run: (what: string) => string; out: string } {
  const above = upTo(dir);
  // The project's own word first, then its workspace's.
  const LOCKS: Array<[string, string]> = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm'], ['pnpm-workspace.yaml', 'pnpm']];
  const pm = above.map((d) => { const said = jsonAt(join(d, 'package.json')).packageManager; return (typeof said === 'string' ? /^(npm|pnpm|yarn|bun)@/.exec(said)?.[1] : undefined) ?? LOCKS.find(([f]) => existsSync(join(d, f)))?.[1]; }).find(Boolean) ?? 'npm';
  const root = above.at(-1)!, npmAt = !place ? '' : root !== resolve(dir) && inWorkspace(root, dir) ? ` --prefix ${placeOf(root) || '.'} --workspace ${place}` : ` --prefix ${place}`;
  // yarn takes the folder before its command, the others after it.
  const run = (what: string) => (pm === 'npm' ? `npm install${what && ` ${what}`}${npmAt}` : pm === 'yarn' ? `yarn${place && ` --cwd ${place}`} ${what ? `add ${what}` : 'install'}` : `${pm} ${what ? `add ${what}` : 'install'}${place && ` ${pm === 'pnpm' ? '--dir' : '--cwd'} ${place}`}`);
  return { pm, run, out: pm === 'npm' ? `npm uninstall herewide${npmAt}` : pm === 'yarn' ? `yarn${place && ` --cwd ${place}`} remove herewide` : `${pm} remove herewide${place && ` ${pm === 'pnpm' ? '--dir' : '--cwd'} ${place}`}` };
}
/** The command that takes the package out of this project again. */
export const uninstallLine = (dir: string): string => manager(dir, placeOf(dir)).out;
/** What has to be run before the website can start: its code imports herewide/actions now. place: the project as a command names it, where that is another folder. null: a version that is new enough is there. */
export function packageStep(dir: string, place = ''): { why: string; run: string } | null {
  const above = upTo(dir), lists = jsonAt(join(dir, 'package.json')) as Record<string, Record<string, string> | undefined>, { pm, run } = manager(dir, place);
  const served = lists.dependencies?.herewide ?? lists.optionalDependencies?.herewide, asked = served ?? lists.devDependencies?.herewide;
  if (typeof asked !== 'string') return { why: 'Your website\'s code needs the herewide package, which is not in package.json. Without it your website does not start', run: run(PACKAGE) };
  // The version that is there, in the project or above it as Node looks for it; else the oldest that package.json allows. A file, a folder or an address is your own choice.
  const there = above.map((d) => jsonAt(join(d, 'node_modules/herewide/package.json')).version).find((v): v is string => typeof v === 'string'), chosen = /^(?!npm:)[\w+.-]*:|^[\w.-]+\/|^[./~]*\//.test(asked.trim());
  const version = there ?? (chosen ? null : oldestOf(asked)), old = version ? olderVersion(version, VERSION) : !chosen;
  if (served === undefined) {
    const why = 'The herewide package is only in devDependencies, and a server that is installed without those would not start';
    return !chosen && (pm === 'npm' || pm === 'pnpm') ? { why, run: run(`--save-prod herewide@${old || !version ? VERSION : version}`) }
      : { why: `${why}. Move its line to dependencies in package.json${old ? `, as "herewide": "${VERSION}"` : ''}, then install`, run: run('') };
  }
  if (old) return { why: version && (there || /^[\^~=v]*\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(asked.trim())) ? `Your website has herewide ${version}, which is older than the code written here needs` : `Your package.json asks for herewide ${asked}, which allows a version older than the code written here needs`, run: run(`herewide@${VERSION}`) };
  return !there && above.some((d) => existsSync(join(d, 'node_modules'))) ? { why: 'The herewide package is in package.json and not installed yet', run: run('') } : null;
}
/** The same, only where a server would not find the package at all: it is not in package.json's dependencies, or not installed yet. */
export function packageMissing(dir: string): { why: string; run: string } | null {
  const lists = jsonAt(join(dir, 'package.json')) as Record<string, Record<string, string> | undefined>, step = packageStep(dir, placeOf(dir));
  return step && (!(lists.dependencies?.herewide ?? lists.optionalDependencies?.herewide) || / not installed yet$/.test(step.why)) ? step : null;
}
/** The first Node.js 22 that loads an ES module with require(), as a CommonJS server loads HereWide. */
const REQUIRES = '22.12.0';
/** Said where a CommonJS server loads HereWide, unless package.json allows only a Node.js that can. file: the server's own. */
export function nodeNeeded(dir: string, file: string): string | null {
  const said = (jsonAt(join(dir, 'package.json')).engines as { node?: unknown } | undefined)?.node, oldest = typeof said === 'string' ? oldestOf(said) : null;
  return oldest && !olderVersion(oldest, REQUIRES) ? null : `${file} loads HereWide with require(), so your server needs Node.js 22.12 or later: with an older one your website does not start. ${typeof said === 'string' ? `package.json allows older ones ("engines": { "node": "${said.replace(/[^\w.<>=^~|* -]/g, '')}" })` : 'package.json does not say which one it runs on ("engines")'}: check it on your server before you release this.`;
}
