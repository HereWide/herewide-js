/**
 * A file of yours as text, and back, without changing a byte this program did not mean to change.
 *
 * Until the eighth candidate every file was read as UTF-8 and written as UTF-8. A page saved in another encoding (ISO-8859-1, Windows-1252: common
 * in older websites) came back from `install` with every é, à and £ turned into the replacement mark, and removal could not restore it once the page
 * had been edited again (found by the twenty-second independent reader, 27 December 2026). Now:
 *
 *  - UTF-8 is read and written as UTF-8, as before;
 *  - UTF-16 with its byte order mark (what Windows PowerShell's ">" writes) is read and written as UTF-16, where that gives the same bytes back;
 *  - anything else is read byte for byte (as Latin-1, where every byte is one character) and written the same way, so what stands between the lines
 *    HereWide adds is exactly what stood there. What HereWide adds is plain ASCII, the same bytes in every such encoding; text that is not cannot be
 *    written into such a file, and the file is then left as it is (NotYourEncoding).
 *
 * The same for line endings. A file with both kinds (\r\n and \n: an editor on Windows and one elsewhere, or git) came back with one kind throughout,
 * so lines nobody had touched were other bytes than before. Now every line that stands in the file as it was keeps the ending it had there
 * (keepEndings), whichever of the installer's steps changed the file; a line that is new takes the ending of the line above it.
 *
 * The way a text is written follows the bytes it came from: `like` below is the file as it stands, or the bytes the text was read from.
 * The installer's modules take `readFileSync` and `writeFileSync` from here instead of node:fs; nothing else about them changes.
 */
import { isUtf8 } from 'node:buffer';
import * as fs from 'node:fs';

type Kind = 'utf8' | 'utf16le' | 'latin1';
/** A file that cannot take the text that would be written into it, in the encoding it is saved in. Nothing was written. */
export class NotYourEncoding extends Error {
  constructor(readonly path: string) { super(`${path} is not saved as UTF-8, and what HereWide would add cannot be written in its own encoding, so it was not changed. Save the file as UTF-8, or add the lines by hand.`); this.name = 'NotYourEncoding'; }
}

function kindOf(b: Buffer): Kind {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe && b.length % 2 === 0 && Buffer.from(b.toString('utf16le'), 'utf16le').equals(b)) return 'utf16le';
  return isUtf8(b) ? 'utf8' : 'latin1';
}
/** A text as its lines and the line ending each has (none after the last). */
function parted(text: string): { lines: string[]; ends: string[] } {
  const parts = text.split(/(\r?\n)/), lines: string[] = [], ends: string[] = [];
  for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]!); ends.push(parts[i + 1] ?? ''); }
  return { lines, ends };
}
/**
 * `edited` with the line endings of `was` on every line that is in both, where `was` has both kinds of ending. A file with one kind is left to
 * the step that edited it, which writes that kind. Lines are matched in order: the longest run of equal lines both have, or in a large
 * file line by line, looking a little way ahead after each difference. Lines between two matched ones that are as many as stood there before are
 * those lines changed, and take their endings; any other line that is not in `was` takes the ending of the line above it. Only endings are ever
 * chosen here: no line is added, lost, moved or changed.
 */
export function keepEndings(was: string, edited: string): string {
  if (!/\r\n/.test(was) || !/(?:^|[^\r])\n/.test(was) || was === edited) return edited;
  const a = parted(was), b = parted(edited), n = a.lines.length, m = b.lines.length;
  let head = 0; while (head < n && head < m && a.lines[head] === b.lines[head]) head += 1;
  let tail = 0; while (tail < n - head && tail < m - head && a.lines[n - 1 - tail] === b.lines[m - 1 - tail]) tail += 1;
  const from = new Array<number>(m).fill(-1); // for each line of the edited text, the line of the earlier one it is
  const changed = new Map<number, number>(); // a line of the edited text that is a line of the earlier one with other words
  for (let i = 0; i < head; i += 1) from[i] = i;
  for (let i = 0; i < tail; i += 1) from[m - 1 - i] = n - 1 - i;
  const rows = n - head - tail, cols = m - head - tail;
  if (rows > 0 && cols > 0 && rows * cols <= 4_000_000) {
    // The longest run of lines both have, in order, between the equal beginning and the equal end.
    const len = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
    for (let i = rows - 1; i >= 0; i -= 1) for (let j = cols - 1; j >= 0; j -= 1) len[i]![j] = a.lines[head + i] === b.lines[head + j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
    for (let i = 0, j = 0; i < rows && j < cols;) {
      if (a.lines[head + i] === b.lines[head + j]) { from[head + j] = head + i; i += 1; j += 1; } else if (len[i + 1]![j]! >= len[i]![j + 1]!) i += 1; else j += 1;
    }
  } else if (rows > 0 && cols > 0) {
    // A large file (the first form gave up here, and the whole file took one ending): line by line, and after a difference the nearest place
    // within the next lines where the two agree again. What the installer changes is a few lines at a time.
    // No more looking than a moment's worth: two texts with little in common are left with what was matched so far.
    const AHEAD = 200; let looks = 20_000_000;
    for (let i = head, j = head; i < n - tail && j < m - tail && looks > 0;) {
      if (a.lines[i] === b.lines[j]) { from[j] = i; i += 1; j += 1; continue; }
      let step: [number, number] | null = null;
      for (let d = 1; d <= AHEAD && !step; d += 1) for (let x = 0; x <= d && !step; x += 1) { const y = d - x; looks -= 1; if (i + x < n - tail && j + y < m - tail && a.lines[i + x] === b.lines[j + y]) step = [x, y]; }
      if (!step) { i += 1; j += 1; continue; }
      i += step[0]; j += step[1];
    }
  }
  // As many lines between two matched ones as stood there: those lines, changed. Each takes the ending of the line it was.
  for (let j = 0, lastA = -1; j <= m; j += 1) {
    if (j < m && from[j]! < 0) continue;
    const nextA = j < m ? from[j]! : n, startB = (() => { let k = j - 1; while (k >= 0 && from[k]! < 0) k -= 1; return k + 1; })();
    if (j - startB > 0 && j - startB === nextA - lastA - 1) for (let k = startB; k < j; k += 1) changed.set(k, lastA + 1 + (k - startB));
    if (j < m) lastA = from[j]!;
  }
  const usual = /\r\n/.test(edited) ? '\r\n' : '\n';
  for (let j = 0; j < m - 1; j += 1) {
    // The last line of the file as it was has no ending to give: a line that now stands before others takes the one above it.
    const line = from[j]! >= 0 ? from[j]! : changed.get(j), own = line !== undefined ? a.ends[line]! : '';
    b.ends[j] = own || (j > 0 ? b.ends[j - 1]! : '') || b.ends[j] || usual;
  }
  return b.lines.map((l, j) => l + b.ends[j]!).join('');
}

/**
 * The bytes of a file of yours as text, without the byte order mark some editors put at the start (bytesOf puts it back). With the mark in the text,
 * a line put in at the top of a file went in before it, and the mark ended up in the middle (in a UTF-16 file that made the whole file unreadable;
 * the twenty-fourth reader).
 */
export const textOf = (b: Buffer): string => b.toString(kindOf(b)).replace(/^\uFEFF/, '');
/** Whether a file begins with a byte order mark: the UTF-8 one in a file that is UTF-8, or the UTF-16 one in a file that is UTF-16. In any other file those bytes are text. */
const marked = (b: Buffer): boolean => { const kind = kindOf(b); return kind === 'utf16le' || (kind === 'utf8' && b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf); };
/** Text as the bytes of a file that is, or was, `like`: in its encoding, and with its line endings where it has both kinds. Without one: UTF-8. `path` is for the message where it cannot be done. */
export function bytesOf(given: string, like: Buffer | null | undefined, path = 'A file'): Buffer {
  const kind = like && like.length ? kindOf(like) : 'utf8';
  const kept = like && like.length ? keepEndings(textOf(like), given.replace(/^\uFEFF/, '')) : given;
  const text = like && like.length && marked(like) ? `\uFEFF${kept}` : kept;
  // Characters Latin-1 does not have would lose their upper byte without a word: refused.
  // eslint-disable-next-line no-control-regex -- every character up to U+00FF is one byte here
  if (kind === 'latin1' && /[^\u0000-\u00ff]/.test(text)) throw new NotYourEncoding(path);
  return Buffer.from(text, kind);
}
/** Whether this text can be written over the file at `path` as it stands (true where there is none). */
export function canTake(path: string, text: string): boolean {
  try { bytesOf(text, fs.existsSync(path) ? fs.readFileSync(path) : null, path); return true; } catch (e) { if (e instanceof NotYourEncoding) return false; throw e; }
}

const asked = (options: unknown): string | null | undefined => (typeof options === 'string' ? options : options && typeof options === 'object' ? (options as { encoding?: string | null }).encoding : undefined);
const isUtf = (encoding: string | null | undefined): boolean => typeof encoding === 'string' && /^utf-?8$/i.test(encoding);

/** node:fs readFileSync, except that text asked for as UTF-8 is the file's own text whatever it is saved in (textOf). */
export const readFileSync = ((path: fs.PathOrFileDescriptor, options?: unknown): string | Buffer => {
  if (!isUtf(asked(options))) return fs.readFileSync(path, options as never);
  return textOf(fs.readFileSync(path));
}) as typeof fs.readFileSync;

/** node:fs writeFileSync, except that text written over a file of yours is written in that file's own encoding (bytesOf). */
export const writeFileSync = ((path: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: unknown): void => {
  const encoding = asked(options);
  if (typeof data !== 'string' || typeof path === 'number' || !(encoding === undefined || encoding === null || isUtf(encoding))) return fs.writeFileSync(path, data, options as never);
  let was: Buffer | null = null;
  try { was = fs.readFileSync(path); } catch { /* a new file: UTF-8 */ }
  const rest = options && typeof options === 'object' ? { ...(options as object), encoding: undefined } : undefined;
  return fs.writeFileSync(path, bytesOf(data, was, String(path)), rest as never);
}) as typeof fs.writeFileSync;
