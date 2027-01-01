import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';

/**
 * What a website already does about its visitors' privacy, read from its files only: the analytics it loads, the consent control that decides
 * whether it may, and the pages it keeps analytics away from. `herewide install` follows what it finds instead of adding a second set of rules:
 *
 *   - an analytics component the site renders only when the visitor's own choice allows: HereWide is added right beside it, behind the same rule.
 *     Any other condition (production only, an id that is set, some pages) is not consent and is never taken for it;
 *   - a consent control, but no such place: the line is added with data-consent="external", which sends and stores nothing until the site's
 *     own control calls herewide.consent.set(...). It is never added in a way that would measure somebody before that;
 *   - a list of pages the site's analytics must not see: the same pages are excluded from HereWide (data-exclude).
 *
 * Found on a real site (18 December 2026): it had a home-made cookie notice, Vercel Analytics mounted only after "Allow cookies" and a list of
 * private pages, and none of it was recognised, because only well-known consent products were looked for.
 */
export interface Found { name: string; file: string; line: number }
export interface AnalyticsMount extends Found { /** The element as written, for example <Analytics beforeSend={filter} />. */ element: string; at: number; /** Rendered only after the visitor's own choice, as far as the code shows. */ conditional: boolean; /** Rendered on some condition, whatever it is. */ guarded: boolean }
export interface SitePrivacy {
  analytics: Found[];
  consent: Found[];
  /** Where the site's own analytics component is rendered, when there is exactly one such place. */
  mount: AnalyticsMount | null;
  /** missed: entries that could not be carried over (an address with a variable part, another list), to be named to the owner. */
  excluded: { paths: string[]; missed: string[]; file: string; line: number } | null;
  /** The site is too large to have been read whole: a consent control may have been missed. */
  incomplete: boolean;
}

const SKIP = /^(node_modules|dist|build|out|coverage|vendor|storybook-static|playwright-report|test|tests|__tests__|__mocks__|e2e|docs|\..*)$/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|php|liquid|erb|ejs|njk|twig)$/i;
const TEST_FILE = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/i;

/** Packages that give a site an analytics component, and the component's name in them. */
const COMPONENTS: Array<{ from: RegExp; names: string[]; name: string }> = [
  { from: /^@vercel\/analytics(\/|$)/, names: ['Analytics'], name: 'Vercel Analytics' },
  { from: /^@next\/third-parties\/google$/, names: ['GoogleAnalytics', 'GoogleTagManager'], name: 'Google Analytics' },
  { from: /^@vercel\/speed-insights(\/|$)/, names: ['SpeedInsights'], name: 'Vercel Speed Insights' },
];
const SCRIPTS: Array<{ name: string; test: RegExp }> = [
  { name: 'Google Analytics', test: /googletagmanager\.com|\bgtag\(\s*['"]config/ },
  { name: 'PostHog', test: /\bposthog\.init\(/ },
  { name: 'Plausible', test: /plausible\.io\/js/ },
  { name: 'Fathom', test: /cdn\.usefathom\.com/ },
  { name: 'Matomo', test: /\b_paq\.push\(/ },
  { name: 'Umami', test: /data-website-id=/ },
  { name: 'Hotjar', test: /static\.hotjar\.com/ },
  { name: 'Microsoft Clarity', test: /clarity\.ms\/tag/ },
  { name: 'Meta Pixel', test: /\bfbq\(\s*['"]init/ },
];
const CONSENT_PRODUCTS = /(react-cookie-consent|vanilla-cookieconsent|cookiebot|onetrust|cookieyes|iubenda|usercentrics|\bklaro\b|\bosano\b|termly|didomi|axeptio|cookiehub)/i;

const lineOf = (s: string, at: number) => s.slice(0, at).split('\n').length;

function sources(root: string): { files: Array<{ path: string; text: string }>; incomplete: boolean } {
  const out: Array<{ path: string; text: string }> = [];
  let seen = 0;
  let incomplete = false;
  const go = (at: string, depth: number) => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      // Pictures and other files are passed over, not counted as read.
      if (++seen > 200_000 || out.length >= 12_000) { incomplete = true; return; }
      const abs = join(at, e.name);
      if (e.isDirectory()) { if (depth < 10 && !SKIP.test(e.name)) go(abs, depth + 1); continue; }
      if (!e.isFile() || !SOURCE.test(e.name) || TEST_FILE.test(e.name) || /\.min\.js$/.test(e.name)) continue;
      try { if (statSync(abs).size > 400_000) continue; out.push({ path: relative(root, abs).split('\\').join('/'), text: readFileSync(abs, 'utf8') }); } catch { /* unreadable */ }
    }
  };
  go(root, 0);
  return { files: out.sort((a, b) => a.path.localeCompare(b.path)), incomplete };
}

/** Comments blanked out (same length, so positions still match): a component named in a comment is not a place where it is rendered. */
function code(s: string): string {
  const out: string[] = [];
  const mark = /['"`/]/g;
  let from = 0;
  let noBlock = false, noTemplate = false;
  const blank = (at: number, end: number) => { out.push(s.slice(from, at), s.slice(at, end).replace(/[^\n]/g, ' ')); from = end; mark.lastIndex = end; };
  for (let m = mark.exec(s); m; m = mark.exec(s)) {
    const at = m.index, c = m[0];
    if (c === '/') {
      if (s[at + 1] === '*' && !noBlock) { const end = s.indexOf('*/', at + 2); if (end < 0) noBlock = true; else blank(at, end + 2); }
      else if (s[at + 1] === '/' && !/[:'"`\\]/.test(s[at - 1] ?? ' ')) { const end = s.indexOf('\n', at); blank(at, end < 0 ? s.length : end); }
      continue;
    }
    // A string is stepped over, so that '/account/*' in it does not start a comment. A quote with no partner on its line is an apostrophe in text.
    if (c === '`' && noTemplate) continue;
    let i = at + 1;
    while (i < s.length && s[i] !== c && (c === '`' || s[i] !== '\n')) i += s[i] === '\\' ? 2 : 1;
    if (s[i] === c) mark.lastIndex = i + 1; else if (c === '`') noTemplate = true;
  }
  out.push(s.slice(from));
  return out.join('');
}

/* ------------------------------------------------------------------------------------------------ is it the visitor's choice? */

const CHOICE = /consent|cookie|choice|allow|accept|agree|grant|permi(?:t|ssion)|opt(?:ed)?[-_]?(?:in|out)(?![a-z])|gdpr/i;
const noEnv = (s: string) => s.replace(/\b(?:process\.env|import\.meta(?:\.env)?)(?:\.\w+)?/g, ' ');
const CONTROL = /\b(?:if|for|while|switch|catch)\s*\((?:[^()]|\([^()]*\))*\)\s*$/;
const opensFunction = (before: string) => /=>\s*$/.test(before) || (/\)\s*(?::[^{}()]{1,80})?$/.test(before) && !CONTROL.test(before));

/** The statements of the component around a place in the code, without the functions written inside it: their early returns are not the component's. */
function around(c: string, at: number): string {
  let depth = 0;
  let start = -1;
  for (let i = at - 1; i >= 0 && at - i < 60_000; i--) {
    if (c[i] === '}') depth++;
    else if (c[i] === '{') { if (depth) depth--; else if (opensFunction(c.slice(Math.max(0, i - 300), i))) { start = i + 1; break; } }
  }
  if (start < 0) return '';
  let out = '';
  for (let i = start; i < at; i++) {
    if (c[i] === '{' && opensFunction(c.slice(Math.max(start, i - 300), i))) {
      let d = 0;
      for (; i < at; i++) { if (c[i] === '{') d++; else if (c[i] === '}' && --d === 0) break; }
      out += ' ';
    } else out += c[i];
  }
  return out;
}

/** Whether a condition speaks of the visitor's choice: in its own words, or where the names in it come from in the same file (two steps at most). */
function aboutChoice(condition: string, c: string): boolean {
  const imported = new Map<string, string>();
  for (const m of c.matchAll(/\bimport\s+([^;'"]{1,500}?)\s+from\s*['"]([^'"\n]{1,200})['"]/g)) for (const n of m[1]!.match(/[A-Za-z_$][\w$]*/g) ?? []) imported.set(n, m[2]!);
  let texts = [condition];
  const seen = new Set<string>();
  for (let step = 0; step < 3; step++) {
    if (texts.some((t) => CHOICE.test(noEnv(t)))) return true;
    const next: string[] = [];
    for (const name of texts.flatMap((t) => noEnv(t).replace(/(['"`])[^'"`\n]*\1/g, ' ').match(/[A-Za-z_$][\w$]*/g) ?? []).slice(0, 30)) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (imported.has(name)) next.push(imported.get(name)!.replace(/[A-Za-z_$][\w$]*/g, (w) => (CHOICE.test(w) ? w : ' ')));
      const d = new RegExp(Q_OPEN + name.replace(/\$/g, '\\$&') + Q_CLOSE).exec(c);
      if (d) next.push(d[1]!);
    }
    texts = next;
  }
  return false;
}
/** const name = …, and const { name } = …: what the name is made from. */
const Q_OPEN = '\\b(?:const|let|var)\\s+[^=;\\n]{0,200}?(?<![\\w$])';
const Q_CLOSE = '(?![\\w$])[^=;\\n]{0,200}=\\s*([^;\\n]{1,300})';

/** The conditions an element at a place in the code is rendered on: before && or ?, and the early returns of the component it is in. */
function conditionsAt(c: string, at: number): string[] {
  const out: string[] = [];
  const tail = c.slice(Math.max(0, at - 400), at);
  const inline = /(?:&&|\?)\s*\(?\s*(?:<>\s*)?$/.exec(tail);
  if (inline) { const before = tail.slice(0, inline.index); out.push(before.slice(Math.max(before.lastIndexOf('{'), before.lastIndexOf('return '), before.lastIndexOf('=>'), before.lastIndexOf(';')) + 1)); }
  const body = around(c, at).slice(-20_000);
  for (const m of body.matchAll(/\bif\s*\(((?:[^()]|\((?:[^()]|\([^()]*\))*\)){1,400})\)\s*\{?\s*return\b\s*(?:(?:null|undefined|false|<>\s*<\/>)\s*)?(?:;|\}|\n|$)/g)) out.push(m[1]!);
  return out;
}

/** The end of a self-closing JSX element that starts at `at`, braces and strings respected; -1 when it is not self-closing. */
function elementEnd(s: string, at: number): number {
  let depth = 0;
  let quote = '';
  for (let i = at; i < Math.min(s.length, at + 4000); i++) {
    const c = s[i]!;
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && c === '>') return s[i - 1] === '/' ? i + 1 : -1;
  }
  return -1;
}

/** Local files a file imports: './x', '../x' and '@/x' (the usual alias for src/ or the root). */
function localImports(root: string, file: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1]!;
    const bases = spec.startsWith('.') ? [posix.normalize(posix.join(posix.dirname(file), spec))] : spec.startsWith('@/') || spec.startsWith('~/') ? [`src/${spec.slice(2)}`, spec.slice(2)] : [];
    for (const b of bases) for (const c of [b, `${b}.ts`, `${b}.tsx`, `${b}.js`, `${b}.jsx`, `${b}/index.ts`, `${b}/index.js`]) {
      if (extname(c) && existsSync(join(root, c))) { if (!out.includes(c)) out.push(c); break; }
    }
  }
  return out;
}

/** A list of page addresses the site keeps its analytics away from: a constant named for it, holding addresses. What cannot be carried over is named. */
function exclusionList(root: string, start: string): SitePrivacy['excluded'] {
  const seen = new Set<string>();
  let level = [start];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next: string[] = [];
    for (const file of level) {
      if (seen.has(file)) continue;
      seen.add(file);
      let raw: string;
      try { raw = readFileSync(join(root, file), 'utf8'); } catch { continue; }
      const text = code(raw);
      for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z0-9_$]{1,80})(?![\w$])[^=\n]{0,200}=\s*(?:new Set\(\s*)?\[((?:[^\][]|\[[^\][]{0,200}\]){0,8000})\]/g)) {
        if (!/exclu|private|ignor|skip|deny|denied|block|disallow|untracked/i.test(m[1]!)) continue;
        const items = [...m[2]!.matchAll(/(['"`])([^'"`]*)\1/g)].map((x) => x[2]!);
        const plain = items.filter((x) => /^\/[A-Za-z0-9/_.~-]*\*?$/.test(x) && x !== '/' && x !== '/*');
        if (!plain.length || items.length > 60 || !items.every((x) => x.startsWith('/'))) continue;
        const other = m[2]!.replace(/(['"`])([^'"`]*)\1/g, ' ').split(',').map((x) => x.trim()).filter(Boolean);
        return { paths: plain, missed: [...items.filter((x) => !plain.includes(x)), ...other].map((x) => x.replace(/[^\x20-\x7e]/g, ' ').slice(0, 80)).slice(0, 20), file, line: lineOf(raw, m.index!) };
      }
      next.push(...localImports(root, file, raw));
    }
    level = next;
  }
  return null;
}

export function detectPrivacy(dir: string): SitePrivacy {
  const root = resolve(dir);
  const analytics: Found[] = [];
  const consent: Found[] = [];
  const mounts: AnalyticsMount[] = [];
  const add = (list: Found[], f: Found) => { if (!list.some((x) => x.name === f.name && x.file === f.file)) list.push(f); };
  const { files, incomplete } = sources(root);
  for (const { path, text } of files) {
    const c = code(text);
    for (const m of c.matchAll(/import\s*\{([^{}]{0,2000})\}\s*from\s*['"]([^'"\n]{1,200})['"]/g)) {
      const kind = COMPONENTS.find((k) => k.from.test(m[2]!));
      if (!kind) continue;
      for (const part of m[1]!.split(',')) {
        const [was, as] = part.trim().split(/\s+as\s+/);
        if (!was || !kind.names.includes(was.trim())) continue;
        const tag = (as ?? was).trim();
        if (!/^[A-Za-z_]\w*$/.test(tag)) continue;
        add(analytics, { name: kind.name, file: path, line: lineOf(text, m.index!) });
        if (kind.name === 'Vercel Speed Insights') continue; // speed only: not the rule that decides about visitors
        const at = c.search(new RegExp(`<${tag}(?=[\\s/>])`));
        const end = at < 0 ? -1 : elementEnd(text, at);
        if (end < 0) continue;
        const on = conditionsAt(c, at);
        // Only React files can take HereWide's component beside it.
        const react = /\.[cm]?[jt]sx?$/.test(path) && !/\/(vue|nuxt|svelte|sveltekit|astro)$/.test(m[2]!);
        mounts.push({ name: kind.name, file: path, line: lineOf(text, at), element: text.slice(at, end), at, conditional: react && on.some((x) => aboutChoice(x, c)), guarded: on.length > 0 });
      }
    }
    for (const s of SCRIPTS) { const at = c.search(s.test); if (at >= 0) add(analytics, { name: s.name, file: path, line: lineOf(text, at) }); }
    const product = CONSENT_PRODUCTS.exec(c);
    if (product) add(consent, { name: product[1]!, file: path, line: lineOf(text, product.index) });
    // A home-made control: a file named for cookies or consent that keeps the choice in the browser, and speaks of cookies or analytics.
    else if (/(cookie|consent)[^/]*$/i.test(path) && /\bdocument\.cookie\b|\blocalStorage\b|\bcookieStore\b/.test(c) && /analytics|cookie/i.test(c)) {
      add(consent, { name: 'your own consent control', file: path, line: lineOf(text, c.search(/\bdocument\.cookie\b|\blocalStorage\b|\bcookieStore\b/)) });
    } else if (/\bgtag\(\s*['"]consent['"]/.test(c)) add(consent, { name: 'Google consent mode', file: path, line: lineOf(text, c.search(/\bgtag\(\s*['"]consent['"]/)) });
  }
  const mount = mounts.length === 1 ? mounts[0]! : null;
  return { analytics, consent, mount, excluded: mount ? exclusionList(root, mount.file) : null, incomplete };
}

/**
 * The pages of this site where people sign in, or see what is theirs, by the addresses its own files give them: looked for only where the site has no list
 * of private pages of its own. Found on a pilot site (20 December 2026): with no analytics before HereWide there was no list to follow, and the line went on the
 * sign-in, account and admin pages without a word. First parts of an address only, and only those that exist.
 */
const PRIVATE_PART = /^(?:(?:my|your)[-_]?)?(?:accounts?|admin|administration|dashboard|profile|settings|orders|billing|portal|members?|log-?in|log-?out|sign-?in|sign-?up|sign-?out|register|registration|auth|password|(?:forgot|reset|change)-?password|verify|verification|onboarding|impersonate)$/i;
export function privatePages(dir: string): string[] {
  const root = resolve(dir);
  const found = new Set<string>();
  const list = (at: string) => { try { return readdirSync(at, { withFileTypes: true }); } catch { return []; } };
  const note = (name: string) => { if (PRIVATE_PART.test(name)) found.add(`/${name}`); };
  /** Folders that are no part of the address: (groups), @slots, _private and a language or other variable first part. */
  const through = (name: string) => /^\(.*\)$/.test(name) || /^\[.*\]$/.test(name) || /^[a-z]{2}(?:-[a-z]{2})?$/i.test(name);
  const walk = (at: string, depth: number) => {
    for (const e of list(at)) {
      if (e.name === 'api' || e.name.startsWith('.') || e.name.startsWith('_') || e.name.startsWith('@')) continue;
      if (e.isDirectory()) { if (through(e.name)) { if (depth < 3) walk(join(at, e.name), depth + 1); } else note(e.name); }
      else if (SOURCE.test(e.name)) note(e.name.replace(/\.[^.]+$/, '').split('.')[0]!);
    }
  };
  for (const base of ['app', 'src/app', 'pages', 'src/pages', 'src/routes', 'app/routes', 'public']) if (existsSync(join(root, base))) walk(join(root, base), 0);
  // Plain HTML and PHP: the pages beside the home page.
  if (list(root).some((e) => /^index\.(html?|php)$/i.test(e.name))) {
    for (const e of list(root)) { if (e.isFile() && /\.(html?|php)$/i.test(e.name) && PRIVATE_PART.test(e.name.replace(/\.[^.]+$/, ''))) found.add(`/${e.name}`); else if (e.isDirectory() && !SKIP.test(e.name)) note(e.name); }
  }
  return [...found].sort().slice(0, 30);
}

/** data-exclude for a list of addresses: each page and everything below it. */
export const excludeValue = (paths: string[]): string => [...new Set(paths.flatMap((p) => (p.endsWith('*') ? [p] : [p.replace(/(.)\/$/, '$1'), `${p.replace(/\/$/, '')}/*`])))].join(',');

/** What to do about consent. 'beside': add HereWide where the site's own analytics is rendered. 'external': the line stays silent until told. 'none': no control found. */
export function consentPlan(p: SitePrivacy): 'beside' | 'external' | 'none' {
  if (p.mount?.conditional) return 'beside';
  return p.consent.length ? 'external' : 'none';
}

export function describePrivacy(p: SitePrivacy): string[] {
  const out: string[] = [];
  for (const a of p.analytics) out.push(`  ${a.name} (${a.file}:${a.line})`);
  for (const c of p.consent.slice(0, 4)) out.push(`  Consent: ${c.name} (${c.file}:${c.line})`);
  if (p.mount?.conditional) out.push(`  ${p.mount.name} is only loaded when your own rule allows it (${p.mount.file}:${p.mount.line})`);
  else if (p.mount?.guarded) out.push(`  ${p.mount.name} is only loaded on a condition (${p.mount.file}:${p.mount.line}) that does not read as a visitor's choice, so it is not taken for consent. If it is one, use --consent external.`);
  if (p.excluded?.missed.length) out.push(`  NOT carried over from that list of private pages (${p.excluded.file}:${p.excluded.line}), add them to data-exclude yourself: ${p.excluded.missed.join(', ')}`);
  if (!p.excluded && p.mount && /\bbeforeSend\b/.test(p.mount.element)) out.push(`  ${p.mount.name} filters what it sends (beforeSend, ${p.mount.file}:${p.mount.line}) and no list of private pages was found in it: check which pages it leaves out and add them to data-exclude.`);
  if (p.incomplete) out.push('  This folder is too large to read whole: a consent control or analytics may have been missed. Check, and use --consent external if visitors are asked.');
  if (p.excluded) out.push(`  ${p.excluded.paths.length} page groups kept out of analytics (${p.excluded.file}:${p.excluded.line}): ${p.excluded.paths.join(', ')}`);
  return out;
}

const GATE_NAME = 'herewide-analytics';
export const gateFile = (mountFile: string): string => posix.join(dirname(mountFile).split('\\').join('/'), `${GATE_NAME}${/\.tsx?$/.test(mountFile) ? '.tsx' : '.jsx'}`);

/** The component added beside the site's own analytics: there while the site allows analytics, gone when it does not. */
export function gateComponent(o: { origin: string; projectKey: string; exclude?: string; typescript: boolean; release?: string; mark: string }): string {
  const ts = o.typescript;
  return `'use client';

// ${o.mark}. Rendered beside your own analytics, so the same rule decides about both:
// nothing is loaded before your visitor allows analytics, and nothing more is sent once they change their mind.
// Remove with: npx herewide remove
import { useEffect } from 'react';

export function HereWideAnalytics() {
  useEffect(() => {
    const consent = () => ${ts ? '(window as { herewide?: { consent?: { set(choice: { analytics: boolean }): void; pause?(): void } } })' : 'window'}.herewide?.consent;
    let page = location.pathname;
    ${o.exclude ? `// The pages you keep private: HereWide is not even fetched while one is shown, and is added when the visitor reaches an ordinary page.
    const excluded = () => ${JSON.stringify(o.exclude.split(','))}.some((x) => (x.endsWith('*') ? location.pathname.startsWith(x.slice(0, -1)) : location.pathname === x));` : 'const excluded = () => false;'}
    let line${ts ? ': HTMLScriptElement | null' : ''} = document.querySelector${ts ? '<HTMLScriptElement>' : ''}('script[data-project="${o.projectKey}"]');
    const found = line;
    const start = () => {
      if (!line) {
        line = document.createElement('script');
        line.defer = true;
        line.src = '${o.origin}/herewide.js';
        line.dataset.project = '${o.projectKey}';
${o.exclude ? `        line.dataset.exclude = '${o.exclude}';\n` : ''}${o.release ? `        const release = ${o.release};\n        if (release) line.dataset.release = release;\n` : ''}        document.head.appendChild(line);
      }
      line.dataset.consent = 'granted';
      consent()?.set({ analytics: true });
    };
    if (found || !excluded()) start();
    const watch = setInterval(() => { page = location.pathname; if (!line && !excluded()) start(); }, 500);
    return () => {
      clearInterval(watch);
      if (!line) return; // never added: nothing to stop
      line.dataset.consent = 'external'; // if it has not started yet, it stays silent
      consent()?.pause?.(); // nothing more is sent from this moment
      // Still on the same page and not back: the visitor has said no. On another page, this part of the site simply is not there.
      const was = line;
      setTimeout(() => { if (was.dataset.consent === 'external' && location.pathname === page) consent()?.set({ analytics: false }); }, 400);
    };
  }, []);
  return null;
}
`;
}

/** The site's own file with the component beside its analytics. Pure; unchanged when it is already there. */
export function addBeside(source: string, mount: AnalyticsMount, importMark: string): string {
  if (source.includes('<HereWideAnalytics')) return source;
  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const beside = `<>{/* herewide:start */}<HereWideAnalytics />{/* herewide:end */}${mount.element}</>`;
  const body = source.slice(0, mount.at) + beside + source.slice(mount.at + mount.element.length);
  const lines = body.split(/\r?\n/);
  let last = -1;
  lines.forEach((l, i) => { if (/^\s*(?:import\s.+|\}\s*)from\s+['"].+['"];?\s*$/.test(l) || /^\s*import\s+['"].+['"];?\s*$/.test(l)) last = i; });
  lines.splice(last + 1, 0, `import { HereWideAnalytics } from "./${GATE_NAME}"; ${importMark}`);
  return lines.join(nl);
}
