import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { relined } from './own-lines';
import { dirname, relative, resolve } from 'node:path';
import { detectProject } from './detect';
import { originArg } from './origin';
import { detectSite, headAt, nuxtPluginFile, supportText } from './architecture';
import type { Check } from './verify';

/**
 * `herewide install --project-key pk_…`: adds the HereWide script (Web Analytics, Speed Insights, Consent: whichever products are on
 * for the project, decided on the server) to an existing site. `--remove` takes it out again. Idempotent; the change sits between
 * marker comments so it can be found, updated and removed safely; no other line of the file is touched.
 *
 * Detected, in this order: Next.js App Router (app/layout or src/app/layout), Next.js Pages Router (pages/_document), Nuxt (a generated
 * client plugin, plugins/actfor.client.ts), React Router framework mode / Remix (app/root: before </head>), and HTML entry files
 * (index.html, public/index.html, src/index.html, SvelteKit's src/app.html: Vite, Vue CLI, Create React App, SvelteKit, static sites).
 * Anything else: the snippet is printed. See detect.ts for which of these are run-tested and which are file-tested.
 */

export const PROJECT_KEY = /^pk_[A-Za-z0-9]{24}$/;
const START = 'herewide:start';
const END = 'herewide:end';
const IMPORT = '// herewide:import';

export type Target = { kind: 'next-app' | 'next-pages' | 'html' | 'nuxt' | 'jsx-head'; path: string };
export interface InstallOptions { projectKey: string; origin: string; consent?: 'external'; /** Page addresses HereWide must stay off (data-exclude), already in that form. */ exclude?: string; /** Raw attribute text added to the tag, such as the version from the build environment (architecture.ts). */ extra?: string }

const exts = ['tsx', 'jsx', 'js', 'ts'];
export function detectTarget(dir: string): Target | null {
  const root = resolve(dir);
  const find = (bases: string[]): string | null => {
    for (const b of bases) for (const e of exts) if (existsSync(resolve(root, `${b}.${e}`))) return `${b}.${e}`;
    return null;
  };
  const app = find(['app/layout', 'src/app/layout']);
  if (app) return { kind: 'next-app', path: app };
  const doc = find(['pages/_document', 'src/pages/_document']);
  if (doc) return { kind: 'next-pages', path: doc };
  for (const c of ['nuxt.config.ts', 'nuxt.config.js', 'nuxt.config.mjs']) if (existsSync(resolve(root, c))) {
    const ext = c.endsWith('.ts') ? 'ts' : 'js';
    // A plugin written under the earlier name is updated where it is, so there are never two.
    return { kind: 'nuxt', path: nuxtPluginFile(root, ext) };
  }
  const rootRoute = find(['app/root']);
  if (rootRoute && /<\/head>/.test(readFileSync(resolve(root, rootRoute), 'utf8'))) return { kind: 'jsx-head', path: rootRoute };
  const entries = ['index.html', 'public/index.html', 'src/index.html', 'src/app.html'].filter((h) => existsSync(resolve(root, h)));
  // One that holds the line already is the one to update or to clean, whatever would be chosen today.
  const has = entries.find((h) => { const s = readFileSync(resolve(root, h), 'utf8'); return stripInstall(s) !== s; });
  if (has) return { kind: 'html', path: has };
  if (!entries.length) return null;
  // Otherwise the same choice as the whole installer's: never what a build wrote.
  const { site, stop } = detectSite(root);
  if (stop) return null;
  const path = site?.placement === 'html' && site.files.length && !site.files.includes(entries[0]!) ? site.files[0]! : entries[0]!;
  return { kind: 'html', path };
}

/**
 * A folder as it is typed in a command, for people (and assistants) to copy. A name comes from the project, which may be somebody else's: one that holds
 * what a terminal acts on inside double quotes ($(...), a backtick, a quote) is never put into a command.
 */
export const folderArg = (dir: string): string => (/^[\w./][\w./-]*$/.test(dir) ? dir : /[$`"\u201c-\u201f!]|\p{C}|\p{Zl}|\p{Zp}/u.test(dir) ? '<folder>' : `"${dir}"`);
/** " --dir <folder>" for a command about this folder, or nothing where the command is run inside it. */
export const dirArg = (dir: string): string => (dir && dir !== '.' ? ` --dir ${folderArg(dir)}` : '');
/** The same name to read: nothing in it can move or hide what a terminal shows. */
export const shown = (path: string): string => path.replace(/\p{C}|\p{Zl}|\p{Zp}/gu, '?');

const NOT_PAGES = /^(node_modules|dist|build|out|coverage|vendor|storybook-static|playwright-report|test|tests|__tests__|e2e)$/i;
/**
 * The other pages of a site made of separate HTML files: each is loaded on its own, so each needs the line. The same choice as the whole installer's
 * (architecture.ts). `all`, for taking the line out: every complete page, emails and other projects too, because an earlier version may have put it there.
 */
export function otherPages(dir: string, target: Target, all = false): string[] {
  if (target.kind !== 'html' || !/(^|\/)index\.html$/.test(target.path)) return [];
  const root = resolve(dir);
  if (!all) {
    const { site } = detectSite(root);
    return site?.placement === 'html' && site.files.includes(target.path) ? site.files.filter((p) => p !== target.path && /\.html?$/i.test(p)) : [];
  }
  const found: string[] = [];
  const walk = (at: string, depth: number): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (found.length >= 5000) return;
      const path = resolve(at, e.name);
      if (e.isDirectory()) { if (depth < 8 && !e.name.startsWith('.') && !NOT_PAGES.test(e.name)) walk(path, depth + 1); continue; }
      const name = relative(root, path).split('\\').join('/');
      if (!e.isFile() || !/\.html?$/i.test(e.name) || name === target.path) continue;
      if (/<\/head>/i.test(readFileSync(path, 'utf8'))) found.push(name);
    }
  };
  walk(dirname(resolve(root, target.path)), 0);
  return found.sort();
}

const attrs = (o: InstallOptions) => `src="${o.origin}/herewide.js" data-project="${o.projectKey}"${o.consent ? ` data-consent="${o.consent}"` : ''}${o.exclude ? ` data-exclude="${o.exclude}"` : ''}${o.extra ?? ''}`;
export const htmlSnippet = (o: InstallOptions) => `<script defer ${attrs(o)}></script>`;
const jsxScript = (o: InstallOptions) => `<Script ${attrs(o)} strategy="afterInteractive" />`;
const NUXT_MARK = 'Generated by herewide install';
/** Ownership markers, today's and the earlier name's, so every install stays updatable and removable. */
const isOurs = (source: string) => source.includes(NUXT_MARK) || source.includes('Generated by actfor install');
/** Nuxt registers every file in plugins/ by itself; a .client plugin runs only in the browser. */
export const nuxtPlugin = (o: InstallOptions) => `// ${NUXT_MARK}. Adds the HereWide website script. Remove with: herewide install --remove
export default defineNuxtPlugin(() => {
  if (document.querySelector('script[data-project="${o.projectKey}"]')) return;
${o.exclude ? `  // The pages you keep private: HereWide is not even fetched while one is shown, and is added when the visitor reaches an ordinary page.
  const excluded = () => ${JSON.stringify(o.exclude.split(','))}.some((x) => (x.endsWith('*') ? location.pathname.startsWith(x.slice(0, -1)) : location.pathname === x));
` : ''}  let added = false;
  const add = () => {
    if (added${o.exclude ? ' || excluded()' : ''}) return;
    added = true;
    const s = document.createElement('script');
    s.defer = true;
    s.src = '${o.origin}/herewide.js';
    s.dataset.project = '${o.projectKey}';
${o.consent ? `    s.dataset.consent = '${o.consent}';
` : ''}${o.exclude ? `    s.dataset.exclude = '${o.exclude}';
` : ''}    document.head.appendChild(s);
  };
  add();
${o.exclude ? '  useRouter().afterEach(add);\n' : ''}});
`;

/** True when a Nuxt plugin is exactly what HereWide writes, whatever the key, the address and the options. */
function plainNuxtPlugin(source: string): boolean {
  const of = (re: RegExp) => re.exec(source)?.[1];
  const projectKey = of(/s\.dataset\.project = '([^']*)'/), origin = of(/s\.src = '([^']*)\/herewide\.js'/);
  if (!projectKey || !origin) return false;
  return source.replace(/\r\n/g, '\n') === nuxtPlugin({ projectKey, origin, consent: of(/s\.dataset\.consent = '([^']*)'/) as 'external' | undefined, exclude: of(/s\.dataset\.exclude = '([^']*)'/) });
}

/** Remove a previous install (markers and the marked import). Pure. */
export function stripInstall(source: string): string {
  const block = new RegExp(`[ \\t]*(?:\\{/\\*\\s*(?:herewide|actfor):start\\s*\\*/\\}|<!--\\s*(?:herewide|actfor):start\\s*-->)[\\s\\S]*?(?:\\{/\\*\\s*(?:herewide|actfor):end\\s*\\*/\\}|<!--\\s*(?:herewide|actfor):end\\s*-->)[ \\t]*\\r?\\n?`, 'g');
  return relined(source.replace(block, ''), (l) => (/\/\/ (?:herewide|actfor):import/.test(l) ? null : l));
}

/** The file with the script added (any older install replaced). Pure; null when the file has no place to put it. */
export function applyInstall(source: string, kind: Target['kind'], o: InstallOptions): string | null {
  const clean = stripInstall(source);
  const nl = clean.includes('\r\n') ? '\r\n' : '\n';
  const indentBefore = (s: string, at: number) => /([ \t]*)$/.exec(s.slice(0, at))![1]!;
  /** The marked lines put in at `at`: on lines of their own, or, where the tag shares its line with other code, on that line. Removing them gives the file back exactly. */
  const put = (at: number, open: string, what: string, close: string): string => {
    const ind = indentBefore(clean, at);
    const alone = at - ind.length === 0 || clean[at - ind.length - 1] === '\n';
    return alone ? `${clean.slice(0, at)}  ${open}${nl}${ind}  ${what}${nl}${ind}  ${close}${nl}${ind}${clean.slice(at)}` : `${clean.slice(0, at)}${open}${what}${close}${clean.slice(at)}`;
  };
  if (kind === 'html') {
    const at = headAt(clean);
    if (at < 0) return null;
    return put(at, `<!-- ${START} -->`, htmlSnippet(o), `<!-- ${END} -->`);
  }
  if (kind === 'jsx-head') {
    const at = clean.search(/<\/head>/);
    if (at < 0) return null;
    return put(at, `{/* ${START} */}`, htmlSnippet(o), `{/* ${END} */}`);
  }
  if (kind === 'next-pages') {
    const at = clean.search(/<\/Head>/);
    if (at < 0) return null;
    return put(at, `{/* ${START} */}`, htmlSnippet(o), `{/* ${END} */}`);
  }
  const at = clean.search(/<\/body>/);
  if (at < 0) return null;
  const body = put(at, `{/* ${START} */}`, jsxScript(o), `{/* ${END} */}`);
  if (/import\s+Script\s+from\s+['"]next\/script['"]/.test(body)) return body;
  // After the last import (or the 'use client'/'use server' directive), before anything else.
  const lines = body.split(/\r?\n/);
  let last = -1;
  lines.forEach((l, i) => { if (/^\s*import\s.+from\s+['"].+['"];?\s*$/.test(l) || /^\s*import\s+['"].+['"];?\s*$/.test(l)) last = i; });
  lines.splice(last + 1, 0, `import Script from 'next/script'; ${IMPORT}`);
  return lines.join(nl);
}

export interface InstallResult { code: number; lines: string[] }

export function install(dir: string, o: InstallOptions | null, remove: boolean, dryRun = false): InstallResult {
  const lines: string[] = [];
  const target = detectTarget(dir);
  if (!remove && (!o || !PROJECT_KEY.test(o.projectKey))) return { code: 2, lines: ['--project-key is the project key from the HereWide dashboard (Install page), for example pk_ followed by 24 letters and digits.'] };
  if (!target) {
    if (remove) return { code: 0, lines: ['No Next.js layout or HTML entry file found: nothing to remove.'] };
    return { code: 1, lines: ['No Next.js layout or HTML entry file found. Add this to the <head> of every page yourself:', '', `  ${htmlSnippet(o!)}`] };
  }
  const file = resolve(dir, target.path);
  if (target.kind === 'nuxt') {
    const exists = existsSync(file);
    const current = exists ? readFileSync(file, 'utf8') : '';
    if (exists && !isOurs(current)) return { code: 1, lines: [`${target.path} exists and was not written by HereWide: nothing changed. Add the script yourself:`, '', `  ${htmlSnippet(o!)}`] };
    if (remove) {
      if (!exists) return { code: 0, lines: [`${target.path}: HereWide is not installed here (nothing to remove).`] };
      if (!plainNuxtPlugin(current)) return { code: 1, lines: [`kept ${target.path} (you changed it). IMPORTANT: it still loads HereWide on your website. Take that part out by hand, or delete the file.`] };
      if (!dryRun) rmSync(file);
      return { code: 0, lines: [`${dryRun ? 'would remove' : 'removed'} ${target.path} (Nuxt)`] };
    }
    const content = nuxtPlugin(o!);
    if (current === content) return { code: 0, lines: [`${target.path}: already installed with this key (unchanged).`] };
    if (exists && !plainNuxtPlugin(current)) return { code: 1, lines: [`kept ${target.path} (you changed it: left as it is). If the project key is new, put it there by hand.`] };
    if (!dryRun) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); }
    return { code: 0, lines: [`${dryRun ? 'would write' : 'wrote'} ${target.path} (Nuxt client plugin)`, '', 'Next:', `  1. Add your site's domain to the project in the HereWide dashboard (Settings).`, `  2. Run your dev server and check it: herewide doctor --project-key ${o!.projectKey} --site-url <your site>`] };
  }
  const before = readFileSync(file, 'utf8');
  const after = remove ? stripInstall(before) : applyInstall(before, target.kind, o!);
  if (after === null) return { code: 1, lines: [`${target.path}: no ${target.kind === 'html' ? '</head>' : target.kind === 'next-pages' ? '</Head>' : '</body>'} found, so nothing was changed. Add this yourself:`, '', `  ${htmlSnippet(o!)}`] };
  const name = relative(resolve(dir), file).split('\\').join('/');
  // Every page of a site made of separate HTML files. Done before the summary, so that the summary is true.
  const others = otherPages(dir, target, remove).flatMap((p) => {
    const at = resolve(dir, p);
    const was = readFileSync(at, 'utf8');
    const is = remove ? stripInstall(was) : applyInstall(was, 'html', o!);
    return is === null || is === was ? [] : [{ p, at, is }];
  });
  if (!dryRun) for (const x of others) writeFileSync(x.at, x.is);
  if (others.length) lines.push(`${dryRun ? 'would update' : 'updated'} ${others.length} more ${others.length === 1 ? 'page' : 'pages'}: ${others.slice(0, 10).map((x) => x.p).join(', ')}${others.length > 10 ? ' and others' : ''}`);
  if (after === before) {
    if (others.length) return { code: 0, lines };
    lines.push(remove ? `${name}: HereWide is not installed here (nothing to remove).` : `${name}: already installed with this key (unchanged).`);
    return { code: 0, lines };
  }
  if (!dryRun) writeFileSync(file, after);
  lines.push(`${dryRun ? 'would update' : 'updated'} ${name} (${target.kind === 'next-app' ? 'Next.js App Router' : target.kind === 'next-pages' ? 'Next.js Pages Router' : target.kind === 'jsx-head' ? 'React Router / Remix root' : 'HTML'})${remove ? ': HereWide removed' : ''}`);
  if (!remove) {
    lines.push('', 'Next:');
    lines.push(`  1. Add your site's domain to the project in the HereWide dashboard (Settings), or events are refused, and switch on the products you want there (analytics, consent, session replay, surveys, error tracking): the script runs whichever are on.`);
    lines.push(`  2. If your site sends a Content-Security-Policy, allow ${o!.origin} in script-src and connect-src.`);
    lines.push(`  3. Deploy (or run your dev server), open a page, and check it: herewide doctor --project-key ${o!.projectKey} --site-url <your site>${dirArg(dir)}${originArg(o!.origin)} (with HEREWIDE_API_KEY set, doctor also confirms the page view arrived)`);
    lines.push(`  To take it out again: herewide install --remove${dirArg(dir)}${originArg(o!.origin)}`);
  }
  return { code: 0, lines };
}

export const NO_KEY = 'No project key: pass --project-key';
/** `herewide doctor`: a read-only check of an install. Changes nothing anywhere. */
export async function doctor(input: { dir: string; projectKey?: string; origin: string; siteUrl?: string; /** An address the website accepts, when the command knows one (from the owner's approval). */ allowedHost?: string; apiKey?: string; fetcher?: typeof fetch; /** Files `herewide install` recorded: checked first, so every architecture it supports is found. */ files?: string[]; /** Straight after installing: the site itself is not published with the line yet, which is the next step and not a fault. */ justInstalled?: boolean }): Promise<Check[]> {
  const f = input.fetcher ?? fetch;
  const checks: Check[] = [];
  const add = (level: Check['level'], message: string) => void checks.push({ id: `doctor-${checks.length}`, level, message });
  const target = detectTarget(input.dir);
  const d = detectProject(input.dir);
  let scriptInstalled = false;
  let byCode = false; // added by the site's own code after the page loads (behind its consent, or a Nuxt plugin), so it is not in the page's HTML
  let external = false;
  const { site: arch, stop } = detectSite(input.dir);
  if (arch) add('info', `Site: ${arch.name} (${supportText(arch.support)})`);
  else if (stop?.kind === 'projects' && stop.folders.length) add('info', `This folder holds several projects: ${stop.folders.map((p) => p.dir).join(', ')}. Check one with --dir <folder>`);
  else if (d.framework) add('info', `Project: ${d.framework.name} (${d.framework.support === 'run-tested' ? 'tested by running a real build' : d.framework.support === 'file-tested' ? 'tested on example projects' : 'manual set-up'})`);
  for (const e of d.existing) add('info', `${e.name}: ${e.advice}`);
  let key = input.projectKey;
  const bare = target ? otherPages(input.dir, target).filter((p) => !/data-project="pk_/.test(readFileSync(resolve(input.dir, p), 'utf8'))) : [];
  if (bare.length) add('warn', `${bare.length} ${bare.length === 1 ? 'page does' : 'pages do'} not have the line: ${bare.slice(0, 5).join(', ')}${bare.length > 5 ? ' and others' : ''}. Run herewide install again`);
  const holdsKey = (p: string): boolean => { try { return /data-project="pk_|dataset\.project = 'pk_|esc_attr\( 'pk_/.test(readFileSync(resolve(input.dir, p), 'utf8')); } catch { return false; } };
  const recorded = (input.files ?? []).find(holdsKey);
  const at = recorded ? { path: recorded } : target;
  if (at && existsSync(resolve(input.dir, at.path))) {
    const src = readFileSync(resolve(input.dir, at.path), 'utf8');
    const m = /data-project="(pk_[A-Za-z0-9]{24})"/.exec(src) ?? /dataset\.project = '(pk_[A-Za-z0-9]{24})'/.exec(src) ?? /esc_attr\( '(pk_[A-Za-z0-9]{24})' \)/.exec(src);
    if (m) {
      add('pass', `${at.path}: the HereWide script is installed`);
      scriptInstalled = true;
      byCode = /dataset\.project = '/.test(src);
      external = /data-consent="external"|dataset\.consent = 'external';\n\s*document/.test(src);
      if (external) add('info', "HereWide stays silent until your consent tool calls herewide.consent.set({ analytics: true }): nothing is measured before that");
      if (key && key !== m[1]) add('fail', `${at.path} uses ${m[1]}, not ${key}`);
      key = key ?? m[1];
    } else add('warn', `${at.path}: no HereWide script found (run herewide install, or ignore if you add it another way)`);
  } else add('info', 'No Next.js layout or HTML entry file in this folder');
  if (!key) {
    add('fail', NO_KEY);
    return checks;
  }
  try {
    const r = await f(`${input.origin}/herewide.js`, { signal: AbortSignal.timeout(8000) });
    add(r.ok && /javascript/.test(r.headers.get('content-type') ?? '') ? 'pass' : 'fail', r.ok ? `${input.origin}/herewide.js is reachable` : `${input.origin}/herewide.js answered ${r.status}`);
  } catch {
    add('fail', `${input.origin} is not reachable`);
    return checks;
  }
  const site = input.siteUrl ? new URL(input.siteUrl).origin : input.allowedHost ? `${/localhost(:|$)|^127\./.test(input.allowedHost) ? 'http' : 'https'}://${input.allowedHost}` : null;
  try {
    const r = await f(`${input.origin}/v1/collect/config?key=${encodeURIComponent(key)}`, { headers: site ? { origin: site } : {}, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const cfg = (await r.json()) as { analytics?: boolean; speed?: { enabled?: boolean }; consent?: { enabled?: boolean } };
      const on = [cfg.analytics ? 'Web Analytics' : '', cfg.speed?.enabled ? 'Speed Insights' : '', cfg.consent?.enabled ? 'Consent' : ''].filter(Boolean);
      add('pass', `The project accepts ${site ? site : 'this origin'}; products on: ${on.length ? on.join(', ') : 'none'}`);
      if (!on.length) add('warn', 'No product is on for this project: turn one on in the dashboard (Products)');
    } else if (r.status === 404 && !site && scriptInstalled) add('info', 'Not checked which addresses may send data: pass --site-url <your site>');
    else if (r.status === 404 && !site) add('info', 'No website check: this folder has no HereWide script and no --site-url was given (fine for server-only products such as MCP Analytics)');
    else add('fail', r.status === 404 ? `The project does not exist, or does not allow ${site ?? 'this origin'}: check the key, and add ${site ? new URL(site).host.replace(/^www./, '') : 'your domain'} to the project's domains (Settings)` : `Configuration answered ${r.status}`);
  } catch {
    add('fail', 'Could not read the project configuration');
  }
  if (input.siteUrl) {
    try {
      const r = await f(input.siteUrl, { signal: AbortSignal.timeout(8000) });
      const html = await r.text();
      if (input.justInstalled && !byCode && !html.includes(key)) add('info', `${input.siteUrl} does not have the line yet: publish your site, then open any page`);
      else if (byCode && !html.includes(key)) add('info', 'The HereWide line is added by your site after the page loads (and, behind a consent tool, only after a yes), so it is not in the page itself: open the site, allow analytics and look at the Install page');
      else add(html.includes(key) ? 'pass' : 'fail', html.includes(key) ? `${input.siteUrl} serves the script` : `${input.siteUrl} does not include the script yet (deployed? rendered on this page?)`);
      // No version reaches HereWide: changes cannot be compared. On Vercel the commit is public to the browser only when the system variables are exposed.
      const tag = new RegExp(`<script[^>]*data-project="${key}"[^>]*>`).exec(html)?.[0];
      if (tag && !/data-release="[A-Za-z0-9]/.test(tag)) add('warn', `No version reaches HereWide from ${input.siteUrl}, so one version of your site cannot be compared with the next. Set HEREWIDE_RELEASE when you build${d.existing.some((e) => e.id === 'vercel') ? '; on Vercel the commit is available as NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA only while "Automatically expose System Environment Variables" is on (Project Settings, Environment Variables)' : ''}.`);
      const csp = r.headers.get('content-security-policy');
      if (csp) {
        const allows = (dir: string) => { const d = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${dir} `) || s === dir) ?? csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('default-src')); return !d || d.includes(input.origin) || d.includes('*'); };
        add(allows('script-src') ? 'pass' : 'fail', allows('script-src') ? 'Content-Security-Policy allows the script' : `Content-Security-Policy blocks the script: add ${input.origin} to script-src`);
        add(allows('connect-src') ? 'pass' : 'fail', allows('connect-src') ? 'Content-Security-Policy allows sending events' : `Content-Security-Policy blocks events: add ${input.origin} to connect-src`);
      }
    } catch {
      if (input.justInstalled) add('info', `${input.siteUrl} is not running yet: start or publish it, then open any page`);
      else add('fail', `${input.siteUrl} is not reachable from here`);
    }
  } else add('info', 'Pass --site-url <your site> to check the live page and its Content-Security-Policy');
  // End to end: did events actually arrive? Needs the project's own ingest key (HEREWIDE_API_KEY); counts only, never contents.
  if (input.apiKey) {
    try {
      const r = await f(`${input.origin}/v1/status/events?project_key=${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${input.apiKey}` }, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const s = (await r.json()) as { data?: EventStatusBody } & EventStatusBody;
        const v = s.data ?? s;
        // "newest Ns ago" lets someone who has just opened a page or called a tool see that THEIR event arrived, not only a project total.
        const ago = (at: string | null | undefined): string => {
          const t = at ? Date.parse(at) : NaN;
          if (!Number.isFinite(t)) return '';
          const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
          return sec < 120 ? `, newest ${sec}s ago` : `, newest ${Math.round(sec / 60)} min ago`;
        };
        const parts = [v.web_analytics?.last_hour ? `Web Analytics ${v.web_analytics.last_hour}${ago(v.web_analytics.last_at)}` : '', ...Object.entries(v.activity ?? {}).map(([k, a]) => `${k} ${a.last_hour}${ago(a.last_at)}`)].filter(Boolean);
        add(parts.length ? 'pass' : 'warn', parts.length ? `Events received in the last hour: ${parts.join('; ')}` : 'No events received in the last hour: open your site or run your server once, then check again');
      } else add('warn', r.status === 401 || r.status === 403 ? 'HEREWIDE_API_KEY cannot read this project (it needs analytics.write, activity.write or monitoring.write, for this project)' : `Event check answered ${r.status}`);
    } catch {
      add('warn', 'Could not check for received events');
    }
    // What works and what is wrong, as the Install page says it.
    try {
      const r = await f(`${input.origin}/v1/status/project?project_key=${encodeURIComponent(key)}`, { headers: { authorization: `Bearer ${input.apiKey}` }, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const s = (await r.json()) as ProjectStatusBody;
        for (const p of s.problems) add(p.severity === 'fix' ? 'fail' : 'warn', `${p.what} ${p.todo}`);
        const named = (states: string[]) => s.capabilities.filter((c) => states.includes(c.state)).map((c) => c.name);
        if (named(['working']).length) add('pass', `Working: ${named(['working']).join('; ')}`);
        for (const c of s.capabilities.filter((x) => x.state === 'needs' || x.state === 'waiting' || x.state === 'stopped')) add(c.state === 'stopped' ? 'warn' : 'info', `${c.name}: ${c.next ?? ''}`);
      }
    } catch { /* an older server: the checks above still stand */ }
  } else add('info', "To confirm a visit arrives: open a page of the site, then the website's Install page in HereWide, which says \"Your website is connected\" by itself. (On a server or in CI, doctor --wait checks it with HEREWIDE_API_KEY from the environment.)");
  return checks;
}
interface ProjectStatusBody { capabilities: Array<{ name: string; state: string; next: string | null }>; problems: Array<{ severity: string; what: string; todo: string }> }
interface EventStatusBody { web_analytics?: { last_hour: number; last_at: string | null }; activity?: Record<string, { last_hour: number; last_at: string | null }> }

/**
 * `herewide doctor --wait`: watch the read-back until an event NEWER than the moment the command started arrives (so it proves the visit or
 * tool call you make now got through, not an older one), or the time runs out. Counts and times only, never contents.
 */
export async function waitForNewEvent(input: { origin: string; projectKey: string; apiKey: string; seconds?: number; intervalMs?: number; fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<{ arrived: boolean; product?: string; afterSeconds: number; error?: string }> {
  const f = input.fetcher ?? fetch;
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  const until = started + Math.min(Math.max(input.seconds ?? 120, 5), 600) * 1000;
  const url = `${input.origin}/v1/status/events?project_key=${encodeURIComponent(input.projectKey)}`;
  // Times from the server are compared with the start time less a small allowance for clocks that differ by a few seconds.
  const since = started - 5000;
  for (;;) {
    try {
      const r = await f(url, { headers: { authorization: `Bearer ${input.apiKey}` }, signal: AbortSignal.timeout(8000) });
      if (r.status === 401 || r.status === 403) return { arrived: false, afterSeconds: Math.round((now() - started) / 1000), error: 'HEREWIDE_API_KEY cannot read this project (it needs analytics.write, activity.write or monitoring.write, for this project)' };
      if (r.ok) {
        const s = (await r.json()) as { data?: EventStatusBody } & EventStatusBody;
        const v = s.data ?? s;
        const candidates: Array<[string, string | null | undefined]> = [['Web Analytics', v.web_analytics?.last_at], ...Object.entries(v.activity ?? {}).map(([k, a]): [string, string | null] => [k, a.last_at])];
        const hit = candidates.find(([, at]) => at && Date.parse(at) >= since);
        if (hit) return { arrived: true, product: hit[0], afterSeconds: Math.round((now() - started) / 1000) };
      }
    } catch {
      /* a failed poll is retried until the time runs out */
    }
    if (now() + (input.intervalMs ?? 3000) > until) return { arrived: false, afterSeconds: Math.round((now() - started) / 1000) };
    await sleep(input.intervalMs ?? 3000);
  }
}
