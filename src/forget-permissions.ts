/** The key that signs permissions, and the file that keeps them: how a removal takes both away again. */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { dirname, join, resolve } from 'node:path';
import { readSmall, walk } from './discover-actions';
import { everyFile } from './still-used';

export const KEY_NOTE = '# HereWide: signs what your customers allow their assistants. Made by npx herewide, which takes it out again';
/** Over the settings that `actions connect` wrote. */
export const SETTINGS_NOTE = '# HereWide: connects this website to your account there. Made by npx herewide, which takes it out again';
/** Over what HereWide wrote, so that a removal takes exactly that away, and never what you put there yourself. now: the file before; null: there was none. No full stop: it ended without a line break. */
const WHOLE = ', with this file';
export const noteOver = (note: string, now: string | null): string => (now === null ? `${note}${WHOLE}.` : !now || now.endsWith('\n') ? `${note}.` : note);
/** The end of such a line, for a pattern. */
export const NOTE_END = `(?:${WHOLE})?\\.?`;
/** Whether something here may start with this settings file, or read it: then it stays, even empty. */
const namesFile = (root: string, f: string): boolean => everyFile(root).some(({ text }) => /\bloadEnvFile\b|\bdotenv\b/.test(text) || new RegExp(`(?<![\\w)\\]?.])${plain(f)}(?![\\w.-])`).test(text));
/** A value from a settings file as Node reads it: the last one that is set. An empty one is not set, whatever stands on the next line. */
export function setting(text: string, name: string): string | null {
  // A byte order mark before the first line (read as text, or byte for byte) is no part of that line's name: with it there, a key on line one was not
  // seen, a second was written, and Next.js took the second, which ends every permission customers gave (the twenty-fifth reader).
  const all = [...text.replace(/^(?:\uFEFF|\u00ef\u00bb\u00bf)/, '').matchAll(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*([^\\r\\n]*)`, 'gm'))].map((m) => { const v = m[1]!.trim(), q = /^(["'`])(.*?)\1/.exec(v); return (q ? q[2]! : v.replace(/(?:^|\s)#.*$/, '')).trim(); }).filter(Boolean);
  return all.at(-1) ?? null;
}
/**
 * Why a secret cannot be written to this file yet, or null. Only Git's own yes counts where there is a repository: one that Git refuses to read ("dubious
 * ownership", as in many containers), or a computer without Git, is not a file that nobody commits.
 */
export function couldBeCommitted(dir: string, file: string): string | null {
  const r = spawnSync('git', ['check-ignore', '-q', file], { cwd: dir, windowsHide: true, encoding: 'utf8' });
  if (r.status === 0) return null;
  if (r.status === 1) return `${file} is not in .gitignore, so a key written there could be committed. Add ${file} to .gitignore, then run this again.`;
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return `Git could not say whether ${file} would be committed (${r.error ? 'git is not installed here' : (r.stderr ?? '').split('\n')[0]!.trim().slice(0, 160) || `it ended with ${r.status}`}), so no key is written there. Put that right, then run this again.`;
    if (dirname(d) === d) return null; // no repository
  }
}
const plain = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Takes the key and the connection HereWide wrote out of the files with your secrets, and deletes the file that kept what customers allowed. A file with your secrets goes only where HereWide made it and nothing here names it. Says what it did, a line each. */
export function forgetPermissions(root: string): string[] {
  const L: string[] = [], files: string[] = []; walk(root, root, 0, files);
  const code = files.filter((f) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/.test(f)).map((f) => readSmall(join(root, f)) ?? '');
  // Your own code reads the key too: then it is yours. And a connection that code of yours still uses stays.
  const ours = [
    { note: KEY_NOTE, lines: 'HEREWIDE_GRANT_KEY=[^\\n]*(?:\\n|$)', yours: code.some((c) => /HEREWIDE_GRANT_KEY/.test(c)), what: 'HEREWIDE_GRANT_KEY', then: 'take it off your server too', keep: '' },
    { note: SETTINGS_NOTE, lines: '(?:HEREWIDE_(?:PROJECT_KEY|API_KEY|ORIGIN)=[^\\n]*(?:\\n|$))+', yours: code.some((c) => /HEREWIDE_(?:API|PROJECT)_KEY|['"]herewide\//.test(c)), what: 'the connection to your HereWide account', then: 'take it off your server too, and revoke the key in HereWide (Developers)', keep: 'your own code uses it' },
  ];
  for (const f of ['.env', '.env.local']) {
    const at = join(root, f); if (!existsSync(at)) continue;
    // The last one there: a key that was replaced leaves two.
    const find = (o: (typeof ours)[number], text: string) => { const re = new RegExp(`(\\n|^)${plain(o.note)}((?:${WHOLE})?\\.|)\\r?\\n${o.lines}`, 'g'); let last: RegExpExecArray | null = null; for (let m = re.exec(text); m; m = re.exec(text)) { last = m; re.lastIndex = m.index + 1; } return last; };
    // Byte for byte: a file that is not UTF-8 stays what it is.
    let text = readFileSync(at, 'latin1'); const had = text, said = new Set<string>(), made = text.includes(`${WHOLE}.`) && ours.some((o) => text.startsWith(`${o.note}${WHOLE}.`));
    // What was written last comes out first: the first one also takes the line break with it that your file did not end with.
    for (const o of ours) if (o.yours && o.keep && find(o, text)) L.push(`kept ${o.what} in ${f}: ${o.keep}`);
    for (;;) {
      const [next] = ours.filter((o) => !o.yours).flatMap((o) => { const found = find(o, text); return found ? [{ o, found }] : []; }).sort((x, y) => y.found.index - x.found.index); if (!next) break;
      const { o, found } = next;
      const after = text.slice(found.index + found[0].length);
      // The line break in front came with it only where your file ended there, and nothing of yours was written below since.
      text = text.slice(0, found.index) + (found[2] || after ? found[1]! : '') + after; said.add(`took ${o.what} out of ${f}: ${o.then}`);
    }
    if (text === had) continue;
    const goes = text === '' && made && !namesFile(root, f); if (goes) rmSync(at); else writeFileSync(at, text, 'latin1');
    L.push(...said, ...(goes ? [`${f} was made by HereWide, held nothing else and is gone: if you start your server with --env-file=${f}, leave that out now`] : text === '' ? [`kept ${f}, which is empty now: your server may be started with it (--env-file=${f}). If nothing uses it, delete it`] : []));
  }
  const kept = join(root, '.herewide/data');
  // Code that is still here keeps something in it: your own, or a file of HereWide's that you changed and kept.
  if (existsSync(join(kept, 'permissions.db')) && code.some((c) => /\bfileStore\b/.test(c))) L.push('kept .herewide/data, where permissions are kept: your own code uses fileStore');
  else if (existsSync(join(kept, 'permissions.db'))) {
    try {
      for (const f of ['permissions.db', 'permissions.db-wal', 'permissions.db-shm', '.gitignore']) rmSync(join(kept, f), { force: true });
      for (const d of [kept, join(root, '.herewide')]) if (readdirSync(d).length === 0) rmdirSync(d);
      L.push('deleted .herewide/data, where permissions were kept');
    } catch { L.push('.herewide/data, where permissions were kept, is in use: stop your website, then delete it'); }
  }
  return L;
}
