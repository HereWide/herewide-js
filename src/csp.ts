import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join } from 'node:path';

/**
 * Finds a Content-Security-Policy the site sets in its own files (Next.js config and middleware or proxy, netlify.toml, vercel.json, _headers,
 * .htaccess, a <meta http-equiv> in an HTML page) and says which directives would block HereWide's script and its reports. Nothing is changed:
 * a site's security headers are the owner's decision, so the installer names the exact file, line and source to add instead of editing them.
 * Found while preparing a pilot site (17 December 2026): its next.config.ts sends script-src 'self' and connect-src 'self'.
 */
export interface CspFinding { file: string; line: number; directive: 'script-src' | 'connect-src' | 'default-src'; missing: string }

const FILES = ['next.config.ts', 'next.config.js', 'next.config.mjs', 'src/middleware.ts', 'middleware.ts', 'src/proxy.ts', 'proxy.ts', 'netlify.toml', 'vercel.json', 'public/_headers', '_headers', '.htaccess', 'index.html', 'public/index.html'];

const COMMENT = /^\s*(?:\/\/|\/\*|\*|#|<!--(?!.*-->))/;
const NEXT_DIRECTIVE = /;|\b[a-z]+(?:-[a-z]+)*-(?:src|uri|to)\b|\b(?:frame-ancestors|form-action|sandbox|upgrade-insecure-requests|block-all-mixed-content|require-trusted-types-for|trusted-types)\b/i;

export function cspFindings(root: string, origin: string): CspFinding[] {
  const out: CspFinding[] = [];
  const host = new URL(origin).origin;
  for (const file of FILES) {
    const p = join(root, file);
    if (!existsSync(p)) continue;
    let text: string;
    try { text = readFileSync(p, 'utf8'); } catch { continue; }
    if (!/content-security-policy/i.test(text)) continue;
    const lines = text.split(/\r?\n/);
    const has = (d: string) => lines.findIndex((l) => !COMMENT.test(l) && new RegExp(`(^|[\\s"'\`;])${d}\\s`, 'i').test(l));
    for (const d of ['script-src', 'connect-src'] as const) {
      let i = has(d);
      let directive: CspFinding['directive'] = d;
      if (i < 0) { i = has('default-src'); directive = 'default-src'; }
      if (i < 0) continue;
      // The directive may continue on the next lines (template strings, arrays): look at it and the two lines after, but never at the next directive.
      const rest = lines.slice(i, i + 3).join(' ');
      const own = rest.slice(rest.search(new RegExp(`(^|[\\s"'\`;])${directive}\\s`, 'i')) + 1 + directive.length);
      const stop = own.search(NEXT_DIRECTIVE);
      const window = ` ${stop < 0 ? own : own.slice(0, stop)} `;
      if (window.includes(host) || /\s\*(\s|['"`;])/.test(window) || /https:(\s|['"`;])/.test(window)) continue;
      if (!out.some((f) => f.file === file && f.directive === directive)) out.push({ file, line: i + 1, directive, missing: host });
    }
  }
  return out;
}

/**
 * A line's directive with HereWide's address added after its last plain source, and nothing else changed; null when the line is not a plain list of
 * sources. Only what is certainly a source counts ('self', a host, a scheme): the address never goes inside an expression such as ${isDev ? … : …}
 * or an escaped quote, which would break the file.
 */
function withSource(line: string, directive: string, host: string): string | null {
  const m = new RegExp(`((?:^|[\\s"'\`;])${directive})((?:[ \\t]+(?:'[A-Za-z0-9+/=_\${}.-]+'|[A-Za-z0-9*][A-Za-z0-9.*:/_-]*)(?=[\\s;"'\`,]|$))+)`, 'i').exec(line);
  if (!m || /'none'/i.test(m[2]!)) return null;
  const end = m.index + m[0].length;
  return `${line.slice(0, end)} ${host}${line.slice(end)}`;
}

/**
 * The edits that let HereWide through a site's own policy (`--allow-csp`, only when the owner has agreed): one address added to script-src and
 * connect-src, in the files that set them. A directive the site does not have (its default-src decides) is left to the owner: adding to
 * default-src would allow more than HereWide needs. So is a _headers or .htaccess file: the record of changes (manifest.ts) does not hold those
 * files, so `herewide remove` could not put them back.
 */
export function cspEdits(root: string, origin: string): { writes: Array<{ path: string; content: string }>; left: CspFinding[] } {
  const left: CspFinding[] = [];
  const files = new Map<string, string[]>();
  for (const f of cspFindings(root, origin)) {
    const lines = files.get(f.file) ?? readFileSync(join(root, f.file), 'utf8').split('\n');
    const next = f.directive === 'default-src' || /(?:^|\/)(?:_headers|\.htaccess)$/.test(f.file) ? null : withSource(lines[f.line - 1]!, f.directive, f.missing);
    if (next === null) { left.push(f); continue; }
    lines[f.line - 1] = next;
    files.set(f.file, lines);
  }
  return { writes: [...files].map(([path, lines]) => ({ path, content: lines.join('\n') })), left };
}

/** Takes HereWide's address out of a policy it was added to, for a file the owner has changed since. Everything else in the file stays. */
export function withoutSource(text: string, origin: string): string {
  if (!/content-security-policy/i.test(text)) return text;
  const host = new URL(origin).origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.split('\n').map((l) => (/(?:script|connect)-src\s/i.test(l) ? l.replace(new RegExp(` ${host}(?=[\\s;"'\`,]|$)`, 'g'), '') : l)).join('\n');
}
