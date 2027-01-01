/** What a command would write, as a patch for reading: `install --products assistants` and `actions init` print it with --dry-run --verbose. */
import { PROPOSAL_FILE } from './discover-plan';
import { ACTIONS_MARK, CUSTOMERS_MARK } from './own-lines';

const HIDDEN = '(hidden)', OUR_MARKS = new RegExp(`(?:\\s*(?:${CUSTOMERS_MARK}|${ACTIONS_MARK}))*\\s*$`);
/** Text in a line of yours that is shown: what an import names, an address on your own site, a directive, a method. Everything else between quotes may be a secret. */
function shown(before: string, text: string): boolean {
  if (/(?:\b(?:from|import)|\b(?:require|import)\s*\()\s*$/.test(before)) return /^[\w@.~#()[\]/-]+$/.test(text);
  if (/^(?:|use (?:server|client)|GET|POST|PUT|PATCH|DELETE)$/.test(text)) return true;
  return /^\/[\w.~:*{}[\]()/-]*$/.test(text) && !/secret|passw|token|credential|key/i.test(before) && !text.split('/').some((x) => /\w{24}/.test(x) || (/\w{16}/.test(x) && /\d/.test(x)));
}
/** A line of your code without what stands between quotes or in a comment of yours. HereWide's own mark at its end stays. Rather too much hidden than too little. */
export function hideSecrets(line: string): string {
  const mark = line.length - OUR_MARKS.exec(line)![0].length, code = line.slice(0, mark), end = line.slice(mark);
  // A line that is a comment as a whole is one that HereWide keeps as it was: read as code.
  let out = /^\s*(?:\/\/ ?)?/.exec(code)![0], first = -1;
  for (let i = out.length; i < code.length; i++) {
    const c = code[i]!;
    if (c === '/' && code[i + 1] === '/') { out += `// ${HIDDEN} `; break; }
    if (c === '/' && code[i + 1] === '*') { const to = code.indexOf('*/', i + 2); out += `/* ${HIDDEN} */`; if (to < 0) break; i = to + 1; continue; }
    if (c !== '"' && c !== "'" && c !== '`') { out += c; continue; }
    if (first < 0) first = out.length;
    // Text in backticks may hold more of the same: to the last one of the line.
    let to = c === '`' ? code.lastIndexOf('`') : i + 1; if (c !== '`') while (to < code.length && code[to] !== c) to += code[to] === '\\' ? 2 : 1;
    // One that does not end here: what is text and what is code cannot be told, so nothing from the first quote on is shown.
    if (to <= i || to >= code.length) { out = `${out.slice(0, first)}${HIDDEN} `; break; }
    const text = code.slice(i + 1, to); out += `${c}${shown(out, text) ? text : HIDDEN}${c}`; i = to;
  }
  return out.replace(/((?:secret|passw(?:or)?d|token|credential|key|pin)\w*\s*[:=]\s*)\d[\d_]*/gi, `$1${HIDDEN}`) + end;
}
/**
 * One file as a patch that `git apply --unidiff-zero` takes: a new file in full, a changed one by its changed lines alone, so that nothing else of yours is shown.
 * Text in a line of yours that changes is hidden, and `hid` is told: such a patch is to be read, not applied. was: null for a new file. The plan file is HereWide's
 * own and always shown as it is.
 */
export function patchOf(rel: string, was: string | null, now: string, hid: () => void = () => {}): string[] {
  const lines = (s: string) => (s === '' ? [] : s.split(/(?<=\n)/)), a = lines(was ?? ''), b = lines(now), out = [was === null ? '--- /dev/null' : `--- a/${rel}`, `+++ b/${rel}`];
  const row = (sign: string, l: string) => { const s = l.replace(/\n$/, ''), safe = was === null || rel === PROPOSAL_FILE ? s : hideSecrets(s); if (safe !== s) hid(); out.push(sign + safe, ...(l.endsWith('\n') ? [] : ['\\ No newline at end of file'])); };
  let top = 0, end = 0; while (top < a.length && top < b.length && a[top] === b[top]) top++;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const n = a.length - top - end, m = b.length - top - end, same: Array<[number, number]> = [];
  // The longest run of lines both have; for two very long files, one block instead.
  if (n && m && n * m <= 9_000_000) {
    const w = m + 1, len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[top + i] === b[top + j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m;) if (a[top + i] === b[top + j]) same.push([top + i++, top + j++]); else if (len[(i + 1) * w + j]! >= len[i * w + j + 1]!) i++; else j++;
  }
  let i = top, j = top;
  for (const [x, y] of [...same, [a.length - end, b.length - end] as [number, number]]) {
    if (x > i || y > j) { const at = (from: number, count: number) => `${count ? from + 1 : from},${count}`; out.push(`@@ -${at(i, x - i)} +${at(j, y - j)} @@`); for (const l of a.slice(i, x)) row('-', l); for (const l of b.slice(j, y)) row('+', l); }
    i = x + 1; j = y + 1;
  }
  return out;
}

/** All of it, with what is said around it. Each file as it was (null: new) and as it would be. */
export function patchLines(files: Array<{ rel: string; was: string | null; now: string }>): string[] {
  const hides = new Set<string>(), patches = files.map((f) => patchOf(f.rel, f.was, f.now, () => hides.add(f.rel)));
  return ['', 'Every line of it, as a patch (new files in full, changed files by their changed lines; text in a line of yours is hidden, as it may be a secret):',
    ...(hides.size ? [`This patch is for reading and cannot be applied as it is: ${HIDDEN} stands for text of yours in ${[...hides].join(', ')}. The command itself keeps your text.`] : []),
    ...patches.flatMap((p) => ['', ...p]), ''];
}
