/**
 * What a removal must not take away or advise: the lines of the developer's own that need HereWide's files, the names its lines bring in, or its package. Found from the
 * text alone: every mention counts that is not plainly a comment. A line that is named and was no use costs a look, one that is missed stops the website.
 */
import { existsSync, readdirSync } from 'node:fs';
import { readFileSync, textOf } from './your-bytes';
import { join, posix, resolve } from 'node:path';
import { frontEdit, protectEdit, userEdit } from './assistant-access';
import { blankComments, findCodeActions } from './discover-actions';
import { PROPOSAL_FILE, stripMount } from './discover-plan';
import { KEY_NOTE, NOTE_END, SETTINGS_NOTE } from './forget-permissions';
import { stripInstall } from './install';
import { isAsLeft, safeRecordedPath, type Change } from './manifest';
import { ACTIONS_MARK, CLIENT, CUSTOMERS_MARK, flat, handsOver, imported, joined, NAMES, stripCustomers, WITH_ACTIONS } from './own-lines';
import { everyFile, target, usesOf } from './still-used';

/** One line of a file, as an editor opens it. */
export interface Line { file: string; line: number; text: string }
export const where = (l: Line): string => `${l.file}:${l.line}`;
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx)$/, SCRIPT = /\.[cm]?[jt]sx?$/;
/** Files in which words for people stand between code, with apostrophes that open no text: read as they are, but for lines that are a comment as a whole. */
const MARKUP = /\.(?:[jt]sx|vue|svelte|astro|mdx)$/;
const COMMENT = /^\s*(?:\/\/|\/?\*(?!\/)|\{\/\*|<!--)/, REMARK = /^\s*(?:#|<!--)/;
const isMarked = (l: string): boolean => [CUSTOMERS_MARK, ACTIONS_MARK].some((m) => l.trimEnd().endsWith(m));
const unmarked = (l: string): string => l.trimEnd().replace(/\s*\/\/ herewide:(?:customers|actions)$/, '');
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A file without its comments, every line and place kept. */
const uncommented = (file: string, text: string): string => (SCRIPT.test(file) && !MARKUP.test(file) ? blankComments(text) : text.split('\n').map((l) => ((CODE.test(file) ? COMMENT : REMARK).test(l) ? l.replace(/[^\r]/g, ' ') : l)).join('\n'));

/** Every import and require of a text that gives names here. */
function imports(code: string): Array<{ at: number; end: number; spec: string; names: string[] }> {
  const found: Array<{ at: number; end: number; spec: string; names: string[] }> = [];
  const names = (clause: string): string[] => [...clause.matchAll(/(?:\*\s*as\s+|[\w$]+\s+as\s+|[\w$]+\s*:\s*)?([\w$]+)/g)].map((m) => m[1]!).filter((n) => n !== 'type');
  for (const re of [/\bimport\s+([\w$*{}\s,]+?)\s*from\s*(['"])([^'"\n]+)\2/g, /\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*(?::[^=;]+)?=\s*(?:\(\s*)?(?:await\s+)?(?:require|import)\s*\(\s*(['"`])([^'"`\n]+)\2/g])
    for (const m of code.matchAll(re)) found.push({ at: m.index, end: m.index + m[0].length, spec: m[3]!, names: names(m[1]!) });
  return found;
}
/** Code in which what stands between plain quotes is blank. Texts in backticks stay, as they may hold code; where one stands inside another, everything stays. */
const spoken = (file: string, code: string): string => { if (!SCRIPT.test(file) || MARKUP.test(file) || /\$\{[^}`]*`/.test(code)) return code; return blankComments(code, true).replace(/`[^`]*`/g, (t, at: number) => code.slice(at, at + t.length)); };
/** Where a name itself is used: not as a field of something else, nor as the name of a field in { }. */
const using = (name: string): RegExp => new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.\\s*)(?<!(['"])(?=${escaped(name)}\\1))${escaped(name)}(?![\\w$])(?!(?<=[{,;]\\s*[\\w$]+)\\s*\\??:(?!:))`, 'g');
const lineOf = (text: string, at: number): number => text.slice(0, at).split('\n').length;

/** What the lines that a file holds of HereWide's bring into it, and nothing of the developer's own gives as well. */
function provided(text: string, own: string, marks: string[]): string[] {
  const lines = joined(text).split(/\r?\n/).filter((l) => marks.some((m) => l.trimEnd().endsWith(m)) && !/^\s*\/\//.test(l)).map(unmarked);
  const names = lines.flatMap((l) => [...imports(l).flatMap((i) => i.names), ...[...l.matchAll(/^\s*(?:export\s+)?(?:(?:const|let|var|(?:async\s+)?function)\s+)([\w$]+)/g)].map((m) => m[1]!)]);
  const code = blankComments(own), theirs = new Set([...imports(code).filter((i) => i.at === 0 || code[i.at - 1] === '\n').flatMap((i) => i.names), ...[...code.matchAll(/^(?:export\s+)?(?:default\s+)?(?:const|let|var|class|(?:async\s+)?function\*?)\s+([\w$]+)/gm)].map((m) => m[1]!)]);
  return [...new Set(names)].filter((n) => !theirs.has(n));
}

export interface Needed { file: string; uses: Line[]; /** Lines of other files that use this one: what it does may be used there. */ by: Line[] }
/**
 * The lines of the developer's own that need what a removal takes out: the files HereWide made, and the names its marked lines bring in. customers alone: a line that
 * uses the actions counts only where it asks for the customer an assistant acts for. going: the record of what is taken out; recorded: all of it.
 */
export function neededByYou(root: string, what: { customers: boolean; actions: boolean }, going: Change[], recorded: Change[]): Needed[] {
  const files = everyFile(root), marks = [...(what.customers ? [CUSTOMERS_MARK] : []), ...(what.actions ? [ACTIONS_MARK] : [])], found: Needed[] = [];
  const strip = (t: string) => (what.actions ? stripMount(stripCustomers(t)) : stripCustomers(t));
  const made = going.filter((c) => c.action === 'created'), goes = new Set(made.filter((c) => { const abs = safeRecordedPath(root, c.path); if (abs === null || !existsSync(abs)) return false; const now = readFileSync(abs); return isAsLeft(now, c) || isAsLeft(Buffer.from(strip(now.toString('utf8'))), c) || /(?:^|\/)herewide-(?:customers|actions)\.\w+$/.test(c.path); }).map((c) => c.path));
  // HereWide's own names, with any ending: a build writes .js for .ts. Another file is known by its whole path.
  const ours = [...goes].filter((p) => /(?:^|\/)herewide[^/]*$/.test(p)), targets = [...goes].filter((p) => !ours.includes(p)).map((p) => target(p, ''));
  const names = ours.map((p) => p.split('/').pop()!.replace(/\.[cm]?[jt]s$/, '')), named = names.length ? new RegExp(`(?<![\\w-])(?:${names.map(escaped).join('|')})(?![\\w-])`, 'g') : null;
  for (const { file, text } of files) {
    if (goes.has(file) || (file === PROPOSAL_FILE && made.some((c) => c.path === file))) continue; // a plan that you edited stays, and needs nothing
    const raw = text.split(/\r?\n/), at = new Map<number, string>(), say = (i: number) => at.set(i, raw[i - 1]!.trim());
    // HereWide's own lines are blank here, in the files its record says it wrote them into, and every other line keeps its number. The same line in another file is a use like any other.
    const wrote = (l: string) => SCRIPT.test(file) && ([['assistants', CUSTOMERS_MARK], ['actions', ACTIONS_MARK]] as const).some(([product, mark]) => l.trimEnd().endsWith(mark) && recorded.some((c) => c.path === file && c.product === product));
    const own = (SCRIPT.test(file) ? joined(text, undefined, true) : text).split(/\r?\n/).map((l) => (wrote(l) ? '' : l)).join('\n'), code = uncommented(file, own);
    if (named) for (const m of code.matchAll(named)) say(lineOf(code, m.index));
    if (CODE.test(file)) {
      const said = spoken(file, code), uses = (names: string[], not: [number, number] = [-1, -1]) => names.flatMap((n) => [...said.matchAll(using(n))].filter((m) => m.index < not[0] || m.index >= not[1]).map((m) => m.index));
      for (const i of imports(code)) {
        const which = /(?:^|\/)herewide-(customers|actions)(?:\.\w+)?$/.exec(i.spec)?.[1]; if (!which) continue;
        const used = uses(i.names, [i.at, i.end]), asks = used.some((u) => /^[\w$]+\s*\??\.\s*website\b/.test(said.slice(u)));
        if (which === 'customers' ? what.customers : what.actions || asks) { say(lineOf(code, i.end)); for (const u of used) say(lineOf(code, u)); }
      }
      // The assistants alone go: the actions brought in in another way, in a file that asks for the customer.
      if (!what.actions && /\bwebsite\b/.test(said)) for (const m of code.matchAll(/herewide-actions\b/g)) if (!imports(code).some((i) => m.index >= i.at && m.index < i.end)) say(lineOf(code, m.index));
      if (raw.some(isMarked)) for (const u of uses(provided(text, strip(text), marks))) say(lineOf(code, u));
    }
    for (const t of targets) for (const u of usesOf(t, file, own)) say(Number(/^:(\d+):/.exec(u.slice(file.length))![1]));
    if (!CODE.test(file)) for (const p of goes) if (code.includes(p)) say(lineOf(code, code.indexOf(p)));
    if (at.size) found.push({ file, uses: [...at].sort((a, b) => a[0] - b[0]).map(([line, t]) => ({ file, line, text: t })), by: [] });
  }
  const rest = files.filter((f) => !goes.has(f.file));
  for (const n of found) n.by = usersOf(n.file, rest);
  return found;
}
/** The lines of other files that use this file. */
const usersOf = (file: string, files: Array<{ file: string; text: string }>): Line[] => { const t = target(file, ''); return files.filter((f) => f.file !== file && CODE.test(f.file)).flatMap((f) => usesOf(t, f.file, f.text)).map((u) => { const m = /^(.*?):(\d+): (.*)$/.exec(u)!; return { file: m[1]!, line: Number(m[2]), text: m[3]! }; }); };
/** The same in a sentence: what a file adds may be needed where it is used. */
export const usedLine = (file: string, by: Line[]): string[] => (by.length ? [`    ${file} is used by ${by.slice(0, 8).map(where).join(', ')}${by.length > 8 ? ` and ${by.length - 8} more` : ''}: what it adds may be needed there too.`] : []);


/**
 * Whether a marked line is one that HereWide writes, or one in which only what it put is taken out again. above: the line over it. ours: whether an import from there is
 * from a file that HereWide recorded. was: the file before HereWide, where it is known: the app that a line is on stood there.
 */
function written(line: string, above: string, ours: (from: string) => boolean, was: string): boolean {
  const l = unmarked(line), f = flat(l), kept = /^\s*\/\/ (export .*)$/.exec(isMarked(above) ? unmarked(above) : '')?.[1];
  if (kept !== undefined && !/^\s*\/\/ export /.test(l)) {
    // The line that took the place of the one kept above it, made again from that one.
    const name = /^export\s+(?:default\s+)?(?:(?:async\s+)?function|const)\s+([\w$]+)/.exec(kept)?.[1] ?? '';
    return [frontEdit(kept, '.'), name && userEdit(kept, name, '.'), name && protectEdit(kept, [name], '.')].some((t) => { const all = t ? t.split('\n') : [], i = all.findIndex((x) => /^\s*\/\/ export /.test(x)); return i >= 0 && flat(unmarked(all[i + 1] ?? '')) === f; });
  }
  const imp = imported(f), app = /^([\w$]+)[\w$.]*\.(?:use|on|addHook)\(/.exec(f)?.[1];
  if (imp) return NAMES.has(imp.names) && (/^(?:headersas|headers:)/.test(imp.names) ? imp.from === 'next/headers' : /^NextResponse/.test(imp.names) ? imp.from === 'next/server' : ours(imp.from));
  if (app && was && !new RegExp(`(?<![\\w$.])${escaped(app)}(?![\\w$])`).test(was)) return false;
  return /^\s*\/\/ export /.test(l) || CLIENT.test(l) || WITH_ACTIONS.test(l) || f.includes('...access.http})') || f === '...access.options,' || handsOver(l, true)
    || /^[\w$.]+\.use\((?:herewideActions|assistantsFirst\(herewide\))\)$/.test(f) || /^export(?:constproxy=|default)herewide\.website\.front\(HereWideNext,herewideYours\)$/.test(f)
    || /^exportconst([\w$]+)=herewide\.website\.protect\(herewide\1\)$/.test(f) || /^exportconst[\w$]+=(?:cache\()?async\(\)=>herewide\.website\.user\(awaitherewideHeaders\(\),herewideOwnUser\)\)?$/.test(f);
}
/** The lines HereWide marked that somebody changed since, in the files of this record: they may hold something of yours, so none of them is deleted. */
export function changedLines(root: string, going: Change[], recorded: Change[]): Line[] {
  const bare = (p: string) => p.replace(/\.[cm]?[jt]sx?$/, ''), stems = new Set(recorded.map((c) => bare(c.path)));
  return [...new Set(going.map((c) => c.path))].flatMap((file) => {
    const c = going.filter((x) => x.path === file), abs = safeRecordedPath(root, file); if (abs === null || !SCRIPT.test(file) || !existsSync(abs)) return [];
    const now = readFileSync(abs); if (c.some((x) => isAsLeft(now, x))) return [];
    const lines = joined(textOf(now), undefined, true).split(/\r?\n/);
    const ours = (from: string) => from.startsWith('.') && stems.has(posix.normalize(posix.join(posix.dirname(file), bare(from)))), was = textOf(Buffer.from(recorded.find((x) => x.path === file && x.before)?.before ?? '', 'base64'));
    return lines.flatMap((l, i) => (isMarked(l) && !written(l, lines[i - 1] ?? '', ours, was) ? [{ file, line: i + 1, text: l.trim() }] : []));
  });
}

/** Where the project still needs the herewide package itself: imports of it, and a setting that names it as a path. */
export function packageUses(root: string): Line[] {
  return everyFile(root).flatMap(({ file, text }) => {
    if (!/herewide/.test(text)) return [];
    const raw = text.split(/\r?\n/), line = (i: number): Line => ({ file, line: i, text: raw[i - 1]!.trim() });
    if (CODE.test(file)) { const code = uncommented(file, text); return [...new Set([...code.matchAll(/(['"`])herewide(?:\/[\w./-]*)?\1/g)].map((m) => lineOf(code, m.index)))].map(line); }
    return /(?:^|\/)[tj]sconfig[\w.-]*\.json$/.test(file) ? raw.flatMap((l, i) => (/node_modules\/herewide\b|["']herewide(?:\/[\w*]+)?["']\s*:/.test(l) ? [line(i + 1)] : [])) : [];
  });
}
/** Pages that load HereWide's script by a line somebody wrote there: those of HereWide's own commands stand between its marks, and are named with the command that takes them out. */
const scripts = (root: string): Line[] => everyFile(root).filter((f) => CODE.test(f.file) || /\.\w*(?:html?|php|liquid|erb|ejs|hbs|njk|twig|pug)$/.test(f.file)).filter((f) => /<script\b[^>]*\/herewide\.js\b/.test(stripInstall(f.text))).flatMap(({ file, text }) => text.split(/\r?\n/).flatMap((l, i) => (/<script\b[^>]*\/herewide\.js\b/.test(l) ? [{ file, line: i + 1, text: l.trim() }] : [])));
/** The settings of HereWide that are still beside your secrets, by name alone. noted: also those HereWide wrote, which a removal takes out itself. */
export function settingsLeft(root: string, noted = true): Array<{ file: string; names: string[] }> {
  let files: string[] = []; try { files = readdirSync(root).filter((f) => /^\.env(?:\.[\w.]+)?$/.test(f) && !/\.(?:example|sample|template|dist)$/.test(f)); } catch { /* no folder */ }
  return files.flatMap((file) => {
    let text = ''; try { text = readFileSync(join(root, file), 'latin1'); } catch { return []; }
    if (!noted) for (const n of [KEY_NOTE, SETTINGS_NOTE]) text = text.replace(new RegExp(`${escaped(n)}${NOTE_END}\\r?\\n(?:HEREWIDE_[A-Z_]+=[^\\n]*(?:\\n|$))+`, 'g'), '');
    const names = [...new Set([...text.matchAll(/^[ \t]*(?:export[ \t]+)?(HEREWIDE_[A-Z_]+)[ \t]*=/gm)].map((m) => m[1]!))];
    return names.length ? [{ file, names }] : [];
  });
}
/** The settings, in a sentence: which, where, and what to do. */
export const settingsLines = (root: string): string[] => { const left = settingsLeft(root); return left.length ? [`${left.map((s) => `${s.names.join(', ')} ${s.names.length === 1 ? 'is' : 'are'} still in ${s.file}`).join('; ')}. Nothing uses ${left.length === 1 && left[0]!.names.length === 1 ? 'it any more: delete that line' : 'them any more: delete those lines'}, here and on your server${left.some((s) => s.names.includes('HEREWIDE_API_KEY')) ? ', and revoke the key in HereWide (Developers)' : ''}.`] : []; };

const shown = (l: Line): string => `${where(l)}  ${l.text.length > 160 ? `${l.text.slice(0, 159)}…` : l.text}`;
export const showLines = (lines: Line[], indent = '      '): string[] => [...lines.slice(0, 20).map((l) => `${indent}${shown(l)}`), ...(lines.length > 20 ? [`${indent}and ${lines.length - 20} more`] : [])];
export const notFinished = (n: number): string => `Not finished: ${n} thing${n === 1 ? '' : 's'} to do by hand (above).`;
/** What is there of HereWide that somebody wrote by hand, which no command takes out: each line, and what to take out first. Empty: nothing. pages: also the lines that load its script (not while the website line is installed). */
export function writtenByHand(root: string, pages = true): string[] {
  const dir = resolve(root), all = everyFile(dir), uses = packageUses(dir), tags = pages ? scripts(dir) : [], actions = uses.length ? findCodeActions(dir) : [];
  if (!uses.length && !tags.length) return [];
  return ['HereWide is still in code of your own, which this command does not change:',
    ...(uses.length ? ['  These lines need the herewide package, and your website does not start without it. Take them out first, with what uses them, and only then the package:', ...showLines(uses), ...[...new Set(uses.map((u) => u.file))].filter((f) => CODE.test(f)).slice(0, 12).flatMap((f) => usedLine(f, usersOf(f, all)))] : []),
    ...(actions.length ? [`  Actions your own code defines: ${actions.slice(0, 12).map((a) => `${a.name} (${a.file}:${a.line})`).join(', ')}${actions.length > 12 ? ` and ${actions.length - 12} more` : ''}`] : []),
    ...(tags.length ? ['  These lines load HereWide on your pages. Take the script tag out of each, and leave other code on the line:', ...showLines(tags)] : []),
    notFinished(uses.length + tags.length)];
}
