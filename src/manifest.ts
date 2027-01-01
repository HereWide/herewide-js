import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { bytesOf, readFileSync, textOf, writeFileSync } from './your-bytes';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * The record of what `herewide install` changed in a site, kept in `.herewide/install.json`, so that `herewide remove` reverses exactly
 * that and nothing else:
 *
 *   created   a file HereWide wrote: deleted on removal only while it is byte-for-byte what HereWide wrote; otherwise kept, and said so;
 *   edited    a file HereWide changed: its earlier bytes are kept here and put back exactly while the file is still as HereWide left it;
 *             if the person changed it since, only HereWide's marked lines come out and their own changes stay;
 *   folders   created only for those files: removed when empty.
 *
 * Every change is found by comparing the site's files before and after each step (so a step that delegates to another command is recorded
 * just as precisely). Secret files (.env, .env.local and the like) are never read into the record: no secret can reach it, and the
 * commands that write a secret remove it themselves.
 */
export const MANIFEST_DIR = '.herewide';
export const MANIFEST_FILE = '.herewide/install.json';

export interface Change {
  product: string;
  path: string;
  action: 'created' | 'edited';
  /** edited: the file's bytes before HereWide changed it (base64); null when the person changed it between two installs (then only the markers come out). */
  before?: string | null;
  /** SHA-256 of the file as HereWide left it. */
  after: string;
  /** SHA-256 of the same with line endings read as \n (git on Windows may rewrite them, which is not a change by the person). Absent in records from 0.1.0. */
  afterLf?: string;
}
export interface InstallManifest {
  generatedBy: 'herewide install';
  version: 1;
  architecture: string | null;
  origin: string;
  projectKey: string | null;
  products: string[];
  changes: Change[];
  folders: Array<{ product: string; path: string }>;
  /** The actions were set up only for your customers' assistants: they go when those go, unless you offer some of them. */
  actionsFor?: 'assistants';
  /** The version of this command that last wrote or confirmed each product here, by product. Absent in records made before 0.3.0. */
  versions?: Record<string, string>;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.next', '.nuxt', '.output', '.svelte-kit', '.astro', '.vercel', '.netlify', '.turbo', '.cache', '.parcel-cache', '.herewide', 'dist', 'build', 'out', 'coverage', 'vendor', 'wp-admin', 'wp-includes', 'uploads', '.venv', 'venv', '__pycache__', 'target']);
const TEXT = /\.(html?|php|phtml|liquid|erb|ejs|hbs|handlebars|njk|twig|jinja2?|j2|mustache|tpl|cshtml|gohtml|tmpl|astro|vue|svelte|[cm]?[jt]sx?|json|ya?ml|toml|md|mdc|txt|css|scss|py|example|sample)$/i;
/** Secret files are never read into the record. .env.example and .env.sample hold placeholders only and are recorded. */
export const isSecretFile = (name: string): boolean => /^\.env(\..+)?$/i.test(name) && !/^\.env\.(example|sample|template|dist)$/i.test(name);
const MAX_BYTES = 4_000_000;
const MAX_FILES = 30_000;

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
/** The bytes with every line ending read as \n: so a file git has re-ended (autocrlf) is still the file HereWide wrote. */
export const lf = (b: Buffer): Buffer => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
/** Is this file, as it is now, what HereWide left (exactly, or apart from its line endings)? Also reads records written by 0.1.0. */
export const isAsLeft = (now: Buffer, c: { after: string; afterLf?: string }): boolean => sha256(now) === c.after || sha256(lf(now)) === c.after || (c.afterLf !== undefined && sha256(lf(now)) === c.afterLf);
const sameText = (a: Buffer, b: Buffer): boolean => a.equals(b) || lf(a).equals(lf(b));

export interface Snapshot { files: Map<string, Buffer>; folders: Set<string> }

/** Whether the record can hold a new file at this path: nothing below a folder that a build or a tool writes is ever recorded. */
export const canRecord = (path: string): boolean => { const parts = path.split('/'); return parts.length <= 13 && !parts.slice(0, -1).some((p) => SKIP_DIRS.has(p)); };
/** The text files and folders of a site that an install step could change. Pure reading. */
export function snapshot(dir: string): Snapshot {
  const root = resolve(dir);
  const files = new Map<string, Buffer>();
  const folders = new Set<string>();
  const go = (at: string, depth: number) => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.size >= MAX_FILES) return;
      const abs = join(at, e.name);
      const rel = relative(root, abs).split('\\').join('/');
      if (e.isDirectory()) {
        if (depth < 12 && !SKIP_DIRS.has(e.name)) { folders.add(rel); go(abs, depth + 1); }
        continue;
      }
      if (!e.isFile() || isSecretFile(e.name) || !(TEXT.test(e.name) || /^[A-Z_]+(\.md)?$/.test(e.name))) continue;
      try { if (statSync(abs).size <= MAX_BYTES) files.set(rel, readFileSync(abs)); } catch { /* unreadable: not ours to record */ }
    }
  };
  go(root, 0);
  return { files, folders };
}

/** What one step changed: compared before and after. Files a step deletes are not expected; they are reported, never recorded as ours. */
export function diff(product: string, before: Snapshot, after: Snapshot): { changes: Change[]; folders: Array<{ product: string; path: string }>; deleted: string[] } {
  const changes: Change[] = [];
  for (const [path, now] of after.files) {
    const was = before.files.get(path);
    if (!was) changes.push({ product, path, action: 'created', after: sha256(now), afterLf: sha256(lf(now)) });
    else if (!was.equals(now)) changes.push({ product, path, action: 'edited', before: was.toString('base64'), after: sha256(now), afterLf: sha256(lf(now)) });
  }
  const deleted = [...before.files.keys()].filter((p) => !after.files.has(p));
  const folders = [...after.folders].filter((p) => !before.folders.has(p)).sort().map((path) => ({ product, path }));
  return { changes, folders, deleted };
}

/** Adds one step's changes to the record. A file already recorded keeps its first "before"; if the person had changed it in between, the
 * exact restore is given up for it (only the markers will come out), so a removal never throws their work away. */
export function merge(m: InstallManifest, step: { changes: Change[]; folders: Array<{ product: string; path: string }> }, currentBefore: Snapshot): void {
  for (const c of step.changes) {
    const earlier = m.changes.find((x) => x.path === c.path && x.product === c.product);
    if (!earlier) {
      // A file another product created or edited earlier: recorded again for this product, so each can be taken out on its own.
      m.changes.push(c);
      continue;
    }
    const was = currentBefore.files.get(c.path);
    const untouched = was !== undefined && isAsLeft(was, earlier);
    if (earlier.action === 'edited' && !untouched) earlier.before = null;
    if (earlier.action === 'created' && !untouched) { earlier.action = 'edited'; earlier.before = null; }
    earlier.after = c.after;
    earlier.afterLf = c.afterLf;
  }
  for (const d of step.folders) if (!m.folders.some((x) => x.path === d.path)) m.folders.push(d);
}

/**
 * The record lives in the customer's repository, so anyone who can change the repository can change it: a path in it is trusted only when it
 * is a plain relative path inside the project, names no secret file, and (on disk) does not lead outside the project through a link.
 * `remove` writes and deletes only such paths; a record with any other path is refused whole.
 */
export function safeRecordedPath(dir: string, path: unknown): string | null {
  if (typeof path !== 'string' || !path || path.length > 500 || path.includes('\0') || isAbsolute(path) || /^[A-Za-z]:/.test(path)) return null;
  const parts = path.split(/[\\/]/);
  if (parts.some((p) => p === '..' || p === '' || p === '.') || parts.some((p) => isSecretFile(p)) || parts[0] === '.git') return null;
  const root = resolve(dir);
  const abs = resolve(root, path);
  if (abs !== root && !abs.startsWith(root + sep)) return null;
  // A link anywhere on the way may point outside the project: compare the real location of the deepest part that exists.
  let probe = abs;
  while (!existsSync(probe) && probe !== root) probe = dirname(probe);
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(probe);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) return null;
    if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) return null;
  } catch { return null; }
  return abs;
}

export function readManifest(dir: string): InstallManifest | null {
  if (!existsSync(join(resolve(dir), MANIFEST_FILE))) return null;
  try {
    const m = JSON.parse(readFileSync(join(resolve(dir), MANIFEST_FILE), 'utf8')) as InstallManifest;
    if (!m || m.generatedBy !== 'herewide install' || !Array.isArray(m.changes)) throw new UnreadableManifestError();
    const paths = [...m.changes.map((c) => c?.path), ...(Array.isArray(m.folders) ? m.folders.map((f) => f?.path) : [])];
    if (paths.some((p) => safeRecordedPath(dir, p) === null)) throw new UnsafeManifestError();
    // A run that was stopped just before it deleted the record may leave one without its lists.
    return { ...m, products: m.products ?? [], folders: m.folders ?? [] };
  } catch (e) {
    if (e instanceof UnsafeManifestError) throw e;
    throw new UnreadableManifestError(); // never taken for "no record": a new one written over it would lose what your files were before
  }
}

/** A record naming a path outside the project, a secret file or a link: nothing is changed, and the person is told. */
export class UnsafeManifestError extends Error {
  constructor() { super(`${MANIFEST_FILE} names a file outside this project, a secret file or a link, so nothing was changed. Check the file's history before removing HereWide by hand.`); this.name = 'UnsafeManifestError'; }
}

/** A record that is there and cannot be read: nothing is changed, and the person is told. */
export class UnreadableManifestError extends Error {
  constructor() { super(`${MANIFEST_FILE} is there and cannot be read, so nothing was changed. It holds what your files were before HereWide: put it back from Git or a backup. If you have neither, move it away: HereWide then no longer knows how to take itself out.`); this.name = 'UnreadableManifestError'; }
}

export const manifestText = (m: InstallManifest): string => `${JSON.stringify(m, null, 2)}\n`;

export function writeManifest(dir: string, m: InstallManifest): boolean {
  const path = join(resolve(dir), MANIFEST_FILE);
  const text = manifestText(m);
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  // Beside itself and then into place: stopped half-way, the record from before is still there.
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
  return true;
}

/** Everything the record holds, "actions" included (it is in the changes, not in products). */
export const recordedProducts = (m: InstallManifest): string[] => [...new Set([...m.products, ...m.changes.map((c) => c.product)])];

/** Notes which version of the command these products are from now. A product that is no longer recorded is forgotten. No record: nothing to note. */
export function stampVersions(dir: string, version: string, products: readonly string[]): void {
  const m = readManifest(dir);
  if (!m) return;
  const here = recordedProducts(m);
  const all = { ...(m.versions ?? {}), ...Object.fromEntries(products.map((p) => [p, version])) };
  const versions = Object.fromEntries(Object.entries(all).filter(([p]) => here.includes(p)));
  writeManifest(dir, { ...m, versions });
}

/**
 * Deletes the record of the products installed here. What other commands recorded beside them (the actions and customers' assistants, which are in
 * the changes and not in products) stays recorded: it holds the exact earlier bytes that `herewide actions remove` puts back.
 */
export function deleteManifest(dir: string): void {
  const root = resolve(dir);
  const m = readManifest(root);
  const others = (m?.changes ?? []).filter((c) => !m!.products.includes(c.product));
  if (m && others.length) {
    const names = new Set(others.map((c) => c.product));
    writeManifest(root, { ...m, projectKey: null, products: [], changes: others, folders: m.folders.filter((f) => names.has(f.product)), ...(m.versions ? { versions: Object.fromEntries(Object.entries(m.versions).filter(([p]) => names.has(p))) } : {}) });
    return;
  }
  rmSync(join(root, MANIFEST_FILE), { force: true });
  try { if (readdirSync(join(root, MANIFEST_DIR)).length === 0) rmdirSync(join(root, MANIFEST_DIR)); } catch { /* absent */ }
}

/** A file of yours, written beside itself and then put into place: a run that is stopped, at whatever moment, never leaves it cut short. */
function replaceFile(abs: string, content: string | Buffer): void {
  const beside = `${abs}.herewide.tmp`, { mode } = statSync(abs);
  // Text goes back in the encoding the file is saved in: the copy beside it is new, and would be taken for UTF-8.
  const bytes = typeof content === 'string' ? bytesOf(content, readFileSync(abs), abs) : content;
  try { writeFileSync(beside, bytes); chmodSync(beside, mode); renameSync(beside, abs); } catch (e) { rmSync(beside, { force: true }); throw e; }
}

/** Whether Node can read this text as the kind of file `path` is. null: not JavaScript, or it cannot be asked. */
function parses(root: string, path: string, content: string | Buffer): boolean | null {
  const ending = /\.[cm]?js$/.exec(path)?.[0];
  if (!ending || process.versions.bun || process.versions.deno || process.versions.electron) return null; // their own commands do not know --check, and could run the file
  // One folder below the file, so that the same package.json says what kind it is; and in this folder, so that a copy left by a run that was stopped is never read as code of yours.
  const folder = join(dirname(join(root, path)), MANIFEST_DIR), there = existsSync(folder), copy = join(folder, `check${ending}`);
  try {
    mkdirSync(folder, { recursive: true });
    const at = join(root, path);
    writeFileSync(copy, typeof content === 'string' ? bytesOf(content, existsSync(at) ? readFileSync(at) : null, at) : content);
    const { NODE_OPTIONS: _yours, ...env } = process.env;
    const r = spawnSync(process.execPath, ['--check', copy], { env, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    return r.status === 0 ? true : r.status !== null && /SyntaxError/.test(r.stderr) ? false : null;
  } catch { return null; } finally { if (there) rmSync(copy, { force: true }); else rmSync(folder, { recursive: true, force: true }); }
}
/**
 * The first of these writes that would leave a file Node can no longer read, or null. Asked before anything is written. It is here because two independent looks in
 * one day each found shapes of code that the edits around it broke, and the edits cannot know every shape. A file that Node could not read before either (JSX in a
 * .js file) says nothing. TypeScript is not checked, nor a new file: it holds HereWide's own text alone.
 */
export function wouldBreak(root: string, writes: Array<{ path: string; content: string }>): { path: string; was: string; now: string } | null {
  for (const { path, content } of writes) {
    if (!existsSync(join(root, path)) || parses(root, path, content) !== false) continue;
    const was = readFileSync(join(root, path));
    if (parses(root, path, was) === true) return { path, was: textOf(was), now: content };
  }
  return null;
}

export type Undo = { path: string; outcome: 'deleted' | 'restored' | 'markers-removed' | 'kept' | 'used' | 'already'; /** The lines of the project that use a file that stays. */ uses?: string[]; /** The file stays and still loads HereWide's website script. */ loads?: boolean };

/** What a recorded file will hold once this change is taken out: null when it is deleted. Pure. */
export function without(now: Buffer, c: Change, strip: (source: string) => string): string | null {
  if (c.action === 'created') return isAsLeft(now, c) ? null : strip(textOf(now));
  return c.before && isAsLeft(now, c) ? textOf(Buffer.from(c.before, 'base64')) : strip(textOf(now));
}

/**
 * Takes out one recorded change. `strip` removes this product's marked lines from a file the person has changed since (the fallback).
 * Never touches a file that is not in the record. `used`: files HereWide wrote that the project's own code uses (still-used.ts): they stay.
 */
export function undo(dir: string, c: Change, strip: (source: string) => string, dryRun: boolean, used: ReadonlyMap<string, string[]> = new Map(), /** In a dry run: the file as an earlier step of the same removal would leave it. */ first: (now: Buffer) => Buffer = (b) => b): Undo {
  const abs = safeRecordedPath(dir, c.path);
  if (abs === null) throw new UnsafeManifestError();
  if (!existsSync(abs)) return { path: c.path, outcome: 'already' };
  const now = first(readFileSync(abs));
  if (c.action === 'created') {
    const uses = used.get(c.path);
    if (isAsLeft(now, c) && !uses) {
      if (!dryRun) rmSync(abs);
      return { path: c.path, outcome: 'deleted' };
    }
    // It stays, with the person's own work or because their code uses it. HereWide's marked lines still come out of it.
    const text = textOf(now);
    const out = strip(text);
    if (out !== text && !dryRun) replaceFile(abs, out);
    return { path: c.path, outcome: uses ? 'used' : 'kept', ...(uses ? { uses } : {}), loads: /\/herewide\.js\b/.test(out) };
  }
  if (c.before && isAsLeft(now, c)) {
    if (!dryRun) replaceFile(abs, Buffer.from(c.before, 'base64'));
    return { path: c.path, outcome: 'restored' };
  }
  if (c.before && sameText(now, Buffer.from(c.before, 'base64'))) return { path: c.path, outcome: 'already' };
  const text = textOf(now);
  const out = strip(text);
  if (out === text) return { path: c.path, outcome: 'already' };
  if (!dryRun) replaceFile(abs, out);
  return { path: c.path, outcome: 'markers-removed' };
}

/**
 * The order in which changes are taken out, so that the website starts wherever a removal is stopped: first the files of yours, which then ask for nothing of HereWide's,
 * then the files it made, those that others are read by last.
 */
export const undoOrder = (changes: Change[]): Change[] => {
  const last = (c: Change): number => (c.action === 'edited' ? 0 : /(?:^|\/)herewide-customers\.\w+$/.test(c.path) ? 2 : /(?:^|\/)herewide-actions\.\w+$/.test(c.path) ? 3 : /(?:^|\/)herewide\.[^/]*$|(?:^|\/)lib\//.test(c.path) ? 4 : 1);
  return [...changes].reverse().sort((a, b) => last(a) - last(b));
};

/** Removes folders HereWide created, deepest first, only when empty. */
export function removeEmptyFolders(dir: string, folders: string[], dryRun: boolean): string[] {
  const removed: string[] = [];
  for (const f of [...folders].sort((a, b) => b.length - a.length)) {
    const abs = safeRecordedPath(dir, f);
    if (abs === null) continue;
    try { if (readdirSync(abs).length === 0) { if (!dryRun) rmdirSync(abs); removed.push(f); } } catch { /* gone or not a folder */ }
  }
  return removed;
}

/* ------------------------------------------------------------------------------------------------ a step that was stopped half-way */

/** What a run says about an earlier one that was stopped half-way. */
export const recoveredLines = (r: { restored: string[]; saved: string[] }): string[] => [
  `An earlier run here was stopped half-way. HereWide put ${r.restored.length === 1 ? 'its file' : `those ${r.restored.length} files`} back exactly as ${r.restored.length === 1 ? 'it was' : 'they were'} first.`,
  ...(r.saved.length ? [`Changed since then, so a copy was kept: ${r.saved.join(', ')}. Compare, then delete ${r.saved.length === 1 ? 'it' : 'them'}.`] : []),
];

/**
 * Before a step writes its files, the exact earlier bytes of each are saved here. If the command is stopped or killed before the step is
 * recorded, the next run (install or remove) puts every one of them back first, so a project is never left half-changed.
 */
export const PENDING_FILE = '.herewide/pending.json';
/** The record as it is, in short. It is written once in a step, after every file: when it is another one than at the start, that step was finished. */
/**
 * Whatever line endings it has: a version control system that turns the record's line endings (git's autocrlf) between a stopped run and the next one
 * has not finished that step. It looked as if it had, and the originals kept for putting back were thrown away (the twenty-second reader).
 */
const recordNow = (root: string): string | null => { try { return sha256(lf(readFileSync(join(root, MANIFEST_FILE)))); } catch { return null; } };
/** As a version before the eighth candidate wrote it down: the record's bytes as they were. */
const recordAsWas = (root: string): string | null => { try { return sha256(readFileSync(join(root, MANIFEST_FILE))); } catch { return null; } };

export function writePending(dir: string, writes: Array<{ path: string; content: string }>): void {
  const root = resolve(dir);
  const files: Array<{ path: string; before: string | null; wrote: string }> = [];
  const folders = new Set<string>();
  for (const { path: p, content } of writes) {
    const abs = safeRecordedPath(root, p);
    if (abs === null) continue;
    // What is about to be written, as the bytes it will be: in the file's own encoding where there is one.
    const before = existsSync(abs) ? readFileSync(abs) : null;
    let will: Buffer; try { will = bytesOf(content, before, abs); } catch { will = Buffer.from(content); }
    files.push({ path: p, before: before ? before.toString('base64') : null, wrote: sha256(lf(will)) });
    for (let d = dirname(abs); d !== root && d.startsWith(root + sep) && !existsSync(d); d = dirname(d)) folders.add(relative(root, d).split(sep).join('/'));
  }
  const path = join(root, PENDING_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ generatedBy: 'herewide install', record: recordNow(root), files, folders: [...folders] }, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

export function clearPending(dir: string): void {
  const root = resolve(dir);
  rmSync(join(root, PENDING_FILE), { force: true });
  for (const f of [`${PENDING_FILE}.tmp`, `${MANIFEST_FILE}.tmp`, ...['js', 'mjs', 'cjs'].map((x) => `${MANIFEST_DIR}/check.${x}`)]) rmSync(join(root, f), { force: true });
  try { if (readdirSync(join(root, MANIFEST_DIR)).length === 0) rmdirSync(join(root, MANIFEST_DIR)); } catch { /* absent or not empty */ }
}

/** Where the next run keeps a file that somebody changed after an install was stopped half-way. */
export const SAVED_DIR = '.herewide/saved';

/**
 * Puts back what a stopped step changed: the paths it restored, or null when nothing was pending. A file that is neither as it was nor as
 * HereWide was writing it holds work done since: a copy of it is kept first (`saved`).
 */
export function recoverPending(dir: string): { restored: string[]; saved: string[] } | null {
  const root = resolve(dir);
  let p: { /** Absent in one of an earlier version. */ record?: string | null; files?: Array<{ path: string; before: string | null; wrote?: string }>; folders?: string[] };
  try { p = JSON.parse(readFileSync(join(root, PENDING_FILE), 'utf8')); } catch { return null; }
  if (p.record !== undefined && p.record !== recordNow(root) && p.record !== recordAsWas(root)) { clearPending(root); return null; }
  const restored: string[] = [], saved: string[] = [];
  for (const f of p.files ?? []) {
    const abs = safeRecordedPath(root, f.path);
    if (abs === null) continue;
    const now = existsSync(abs) ? readFileSync(abs) : null;
    if (now && now.length && !(f.before !== null && sameText(now, Buffer.from(f.before, 'base64'))) && sha256(lf(now)) !== f.wrote) {
      let name = f.path;
      for (let n = 2; existsSync(join(root, SAVED_DIR, name)); n++) name = `${f.path}.${n}`;
      const copy = join(root, SAVED_DIR, name);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, now);
      saved.push(`${SAVED_DIR}/${name}`);
    }
    if (f.before === null) { if (existsSync(abs)) { rmSync(abs); restored.push(f.path); } }
    else { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, Buffer.from(f.before, 'base64')); restored.push(f.path); }
  }
  removeEmptyFolders(root, (p.folders ?? []).filter((x) => typeof x === 'string'), false);
  clearPending(root);
  return { restored, saved };
}
