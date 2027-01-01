/** The root of a repository that holds several projects: HereWide goes into one of them, never into the root, where a server that is deployed alone would not find its files. */
import { existsSync, readdirSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { detectSite } from './architecture';
import { discover, isFileKind, serversBelow, walk } from './discover-actions';
import { oneLine, shellArg } from './verify';

const SKIP = /^(?:node_modules|dist|build|out|coverage|vendor|target|tests?|__tests__|e2e|fixtures|__mocks__|\..*)$/i;
const jsonAt = (f: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(readFileSync(f, 'utf8')); return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; } };
/** Folders below with a package.json of their own, not looking further inside one. */
function packagesBelow(root: string): string[] {
  const found: string[] = []; let seen = 0;
  const go = (rel: string, depth: number): void => {
    let entries: import('node:fs').Dirent[] = []; try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    if (rel && entries.some((e) => e.isFile() && e.name === 'package.json')) { found.push(rel); return; }
    if (depth < 4) for (const e of entries) if (e.isDirectory() && !SKIP.test(e.name) && ++seen < 2000) go(rel ? `${rel}/${e.name}` : e.name, depth + 1);
  };
  go('', 0); return found.sort();
}

/**
 * The websites and servers in the folders below, where this folder is not a project of its own; null where it is one, or nothing is below. asked: a description was
 * named with --from, so only the root of a workspace is refused.
 */
export function severalProjects(dir: string, asked = false): Array<{ dir: string; name: string }> | null {
  const root = resolve(dir), below = packagesBelow(root); if (!below.length) return null;
  const inside = (f: string) => below.some((b) => f.startsWith(`${b}/`)), pkg = jsonAt(join(root, 'package.json'));
  const workspace = pkg.workspaces !== undefined || ['pnpm-workspace.yaml', 'nx.json', 'turbo.json', 'lerna.json', 'rush.json'].some((f) => existsSync(join(root, f)));
  if (asked && !workspace) return null;
  const d = discover(root), { site, stop } = detectSite(root);
  const own = isFileKind(d.server?.kind) ? site !== null || d.nextAppDir !== null : d.mount ? !inside(d.mount.file) : d.routes.some((r) => !inside(r.file)) || d.openapi.some((f) => !f.error && !inside(f.file));
  // A server this command does not know may be the root's own: only a workspace, or a server found below, says that it is not.
  if (own || !(workspace || (d.mount && inside(d.mount.file)) || d.routes.some((r) => inside(r.file)))) return null;
  const found = new Map((stop?.kind === 'projects' ? stop.folders : site?.others ?? []).map((f) => [f.dir, f.name]));
  for (const b of below.slice(0, 80)) if (!found.has(b)) { const server = discover(join(root, b)).server, name = detectSite(join(root, b)).site?.name ?? server?.name; if (name) found.set(b, name); }
  return found.size ? [...found].map(([f, name]) => ({ dir: f, name })).sort((a, b) => (a.dir < b.dir ? -1 : 1)) : null;
}
/** One line on the other servers below, where this folder has a server of its own and HereWide goes on with that. null: there are none. command: without its --dir. */
export function besideLine(base: string, command: string): string | null {
  const root = resolve(base), files: string[] = []; walk(root, root, 0, files); const others = serversBelow(root, files);
  return others.length ? `${others.map((b) => `${oneLine(b)}/`).join(', ')} ${others.length === 1 ? 'has a server of its own, whose' : 'have servers of their own, whose'} routes are not looked at here: this is for the one in this folder. For ${others.length === 1 ? 'that one' : 'one of those'} by itself: ${others.slice(0, 4).map((b) => `npx herewide ${command} --dir ${shellArg(!base || base === '.' ? b : `${base.replace(/[\\/]+$/, '')}/${b}`)}`).join('   ')}` : null;
}
/** What is said then: every folder, and the command for each. command: without its --dir. */
export function severalLines(base: string, projects: Array<{ dir: string; name: string }>, command: string): { lines: string[]; commands: string[] } {
  const at = (f: string) => (!base || base === '.' ? f : `${base.replace(/[\\/]+$/, '')}/${f}`), commands = projects.map((p) => `npx herewide ${command} --dir ${shellArg(at(p.dir))}`);
  return { commands, lines: ['This folder holds more than one project, and HereWide goes into one at a time. Nothing was written. Projects found:', ...projects.map((p) => `  ${oneLine(p.dir)} (${p.name})`), 'Run the command for the one you want, website or server:', ...commands.map((c) => `  ${c}`), 'If you mean a server in this folder itself: HereWide did not recognise one here from its code, and does not set it up by itself.'] };
}
