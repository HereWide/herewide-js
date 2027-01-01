import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, relative, resolve } from 'node:path';

/**
 * Which kind of website a folder holds, read from its files only (nothing is run, nothing is sent). `herewide install` uses it to pick the
 * smallest correct change; `herewide install --list` shows it before anything is written.
 *
 * Support levels are exact and come from our own tests:
 *   run-tested   installed into a freshly made site of that kind (Astro, Nuxt, SvelteKit, React Router, Vite with Vue and WordPress with the real starters), built and served, a real browser's page view stored, then removed
 *                with the files byte-identical and the site building again;
 *   file-tested  the change is tested on example files of that kind, but no real build of it was run here (not available offline);
 *   manual       detected, but only instructions are printed.
 */
export type ArchitectureId =
  | 'next-app' | 'next-pages' | 'vite-react' | 'vite-vue' | 'vite-svelte' | 'vite' | 'astro' | 'react-router' | 'remix' | 'nuxt' | 'sveltekit'
  | 'static-html' | 'php' | 'templates' | 'wordpress' | 'shopify-theme';
export type Support = 'run-tested' | 'file-tested' | 'manual';
/** How the website line is placed: in an HTML-like head, in JSX, as a file HereWide writes. */
export type Placement = 'html' | 'next-app' | 'next-pages' | 'jsx-head' | 'create-next-document' | 'nuxt-plugin' | 'wordpress-plugin';

export interface Architecture {
  id: ArchitectureId;
  name: string;
  support: Support;
  placement: Placement;
  /** The files the line goes into (relative, forward slashes), or the one file HereWide writes. */
  files: string[];
  /** The attribute text that carries the version from the build environment, or '' where the architecture has none. */
  releaseAttr: string;
  /** One line for people: where the version comes from. */
  release: string;
  typescript: boolean;
  /** Complete documents nobody visits (an email, a PDF, an invoice to print): never changed, and named to the person. */
  leftOut: string[];
  /** PHP files whose only </head> is inside PHP code (a string that is mailed or printed): never changed, and named to the person. */
  inCode: string[];
  /** Websites of their own in folders below, found while looking for this one's pages: never changed, and named to the person. */
  others: Array<{ dir: string; name: string }>;
  /** The folder holds more than was looked at (MOST), so a page may have been missed. */
  partly: boolean;
}

/** A website is here, or several, and the right file is not certain: nothing is changed, and the person is told what was found and what to do. */
export interface Stop {
  /** projects: the websites are in folders below. generator: the pages are built from sources the line cannot be put into for you. not-pages: only emails and the like. built: only what a build made. in-code: the <head> is written by PHP code. */
  kind: 'projects' | 'generator' | 'not-pages' | 'built' | 'in-code';
  name: string;
  /** projects: each folder with a website. */
  folders: Array<{ dir: string; name: string }>;
  /** generator: the file to change, and how. */
  generator?: Generator;
  /** What was found and left alone. */
  files: string[];
}
export interface Generator { id: string; name: string; /** The source file to put the line into. */ file: string; /** What to write there; the attributes are those of the script tag. */ how: (attrs: Array<[string, string]>) => string[] }

/** Never a source of the site: installed, built, uploaded or test folders. What manifest.ts does not record must be here too, or a change there could not be undone. */
const SKIP = /^(node_modules|bower_components|site-packages|venv|dist|build|out|_site|_build|_book|coverage|htmlcov|vendor|target|uploads|wp-admin|wp-includes|storybook-static|playwright-report|test|tests|__tests__|__pycache__|e2e|\..*)$/i;
const exts = ['tsx', 'jsx', 'js', 'ts'];

/** Next.js (App and Pages Router): the version from HEREWIDE_RELEASE, or the commit on Vercel, Render or Netlify. Read on the server. */
export const NEXT_RELEASE = ' data-release={process.env.HEREWIDE_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || process.env.RENDER_GIT_COMMIT || process.env.COMMIT_REF || undefined} data-environment={process.env.HEREWIDE_ENVIRONMENT || process.env.VERCEL_ENV || undefined}';
/** Vite replaces %VITE_…% in index.html at build time. Left unreplaced (not set), the server ignores it: a version must start with a letter or digit. */
export const VITE_RELEASE = ' data-release="%VITE_HEREWIDE_RELEASE%"';
export const VITE_JSX_RELEASE = ' data-release={import.meta.env.VITE_HEREWIDE_RELEASE}';
export const ASTRO_RELEASE = ' is:inline data-release={import.meta.env.PUBLIC_HEREWIDE_RELEASE}';
export const PHP_RELEASE = ` data-release="<?php echo htmlspecialchars((string) getenv('HEREWIDE_RELEASE'), ENT_QUOTES); ?>"`;

const spaces = (s: string): string => ' '.repeat(s.length);
/** The source with everything inside <?php ... ?> as spaces, same length. A ?> in a string, a text block or a slash-star comment does not end the code. */
function withoutPhp(source: string): string {
  const open = /<\?(?:php\b|=|(?=\s))/gi;
  let out = '', from = 0;
  for (let m = open.exec(source); m; m = open.exec(source)) {
    let at = open.lastIndex;
    while (at < source.length && !source.startsWith('?>', at)) {
      const c = source[at]!;
      if (c === '#' ? source[at + 1] !== '[' : source.startsWith('//', at)) while (at < source.length && source[at] !== '\n' && !source.startsWith('?>', at)) at++;
      else if (source.startsWith('/*', at)) { const end = source.indexOf('*/', at + 2); at = end < 0 ? source.length : end + 2; }
      else if (c === '"' || c === "'" || c === '`') { at++; while (at < source.length && source[at] !== c) at += source[at] === '\\' ? 2 : 1; at++; }
      else if (source.startsWith('<<<', at)) {
        const text = /^<<<[ \t]*(["']?)(\w+)\1\r?\n/.exec(source.slice(at, at + 200));
        const end = text ? new RegExp(`^[ \\t]*${text[2]}\\b`, 'm').exec(source.slice(at + text[0].length)) : null;
        at = !text ? at + 3 : end ? at + text[0].length + end.index + end[0].length : source.length;
      } else at++;
    }
    at = Math.min(at + 2, source.length);
    out += source.slice(from, m.index) + spaces(source.slice(m.index, at));
    from = open.lastIndex = at;
  }
  return out + source.slice(from);
}
/** Where the page's own </head> starts, or -1. One inside PHP code, a script or a comment belongs to something else, often an email: a line put there breaks that code. */
export function headAt(source: string): number {
  if (!/<\/head>/i.test(source)) return -1;
  return withoutPhp(source).replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<%[\s\S]*?%>/gi, spaces).search(/<\/head>/i);
}

const readText = (abs: string): string => { try { return statSync(abs).size < 2_000_000 ? readFileSync(abs, 'utf8') : ''; } catch { return ''; } };

/**
 * True for a folder or file that a tool writes (given from the site's folder): what the site's own .gitignore names, where its generator or Vite
 * writes, a folder that ignores all it holds, and what PHP frameworks compile templates into. Plain names, and "<folder>/*": no other pattern is guessed at.
 */
function generatedFolders(root: string): (rel: string) => boolean {
  const anywhere = new Set<string>();
  const here = new Set<string>(['storage/framework', 'bootstrap/cache', 'var/cache']);
  /** "/public/*" leaves the folder itself, so a later "!/public/about.html" brings that file back. */
  const contents = new Set<string>();
  const back = new Set<string>();
  const under = (rel: string, folder: string): boolean => rel === folder || rel.startsWith(`${folder}/`);
  for (const raw of readText(join(root, '.gitignore')).split(/\r?\n/)) {
    const line = raw.trim().replace(/^\*\*\/(?=[^/]+\/?$)/, '');
    const name = line.replace(/^!/, '').replace(/^\/+/, '').replace(/\/\*{0,2}$/, '').replace(/\/+$/, '');
    if (!name || line.startsWith('#') || /[*?[\]\\]/.test(name)) continue;
    // A placeholder that keeps the empty folder in git (.gitkeep) brings no page back.
    if (line.startsWith('!')) { if (!name.split('/').pop()!.startsWith('.')) back.add(name); }
    else if (/\/\*{1,2}$/.test(line)) { contents.add(name); for (const b of back) if (under(b, name)) back.delete(b); }
    else if (line.replace(/\/+$/, '').includes('/')) here.add(name);
    else anywhere.add(name);
  }
  const setting = (files: string[], re: RegExp): string | null => {
    for (const f of files) { const m = re.exec(readText(join(root, f)).replace(/^\s*\/\/.*$/gm, '')); if (m) return m[1]!.replace(/^(?:\.{0,2}\/+)+|\/+$/g, '') || null; }
    return null;
  };
  const generator = rootGenerator(root);
  if (generator === 'hugo') here.add('public').add(setting(HUGO, /^\s*["']?publishDir["']?\s*[:=]\s*["']?([^"'\s,]+)/mi) ?? 'public');
  if (generator === 'jekyll') here.add('public').add(setting(['_config.yml', '_config.yaml'], /^destination:\s*["']?([^"'\s#]+)/m) ?? '_site');
  if (generator === 'eleventy') here.add('public').add(setting(ELEVENTY, /(?:\boutput\s*:|\bsetOutputDirectory\()\s*["'`]([^"'`]+)["'`]/) ?? setting(['package.json'], /\beleventy\b[^"&|]*--output[= ]([\w./-]+)/) ?? '_site');
  if (generator === 'gatsby') here.add('public');
  if (MKDOCS.some((f) => existsSync(join(root, f)))) here.add(setting(MKDOCS, /^site_dir:\s*["']?([^"'\s#]+)/m) ?? 'site');
  // As a name, or put together from folders: outDir: 'docs', outDir: resolve(__dirname, 'docs').
  const vite = setting(CONFIG.map((e) => `vite.config.${e}`), /\boutDir\s*:\s*(?:[\w.]+\([^"'`)]*)?["'`]([^"'`]+)["'`]/) ?? setting(['package.json'], /\bvite\b[^"&|]*--outDir[= ]([\w./-]+)/);
  if (vite) here.add(vite);
  const ignoresAll = new Map<string, boolean>();
  const empty = (folder: string): boolean => {
    let is = ignoresAll.get(folder);
    if (is === undefined) {
      const lines = readText(join(root, folder, '.gitignore')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
      ignoresAll.set(folder, is = lines.includes('*') && lines.every((l) => l === '*' || /^!\/?\.[\w.-]+$/.test(l)));
    }
    return is;
  };
  return (rel) => {
    const parts = rel.split('/');
    const at = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    if (parts.some((part) => anywhere.has(part)) || at.some((p) => here.has(p) || empty(p))) return true;
    return at.some((p) => contents.has(p)) && ![...back].some((b) => under(rel, b) || under(b, rel));
  };
}

/** The most folders and pages looked at in one project. Other files (pictures, scripts) are not counted. */
const MOST = 20_000;
interface Look { ending: RegExp; test: (rel: string, abs: string) => boolean; skip?: (rel: string) => boolean; /** Called when the folder holds more than MOST. */ cut?: () => void }
function walk(root: string, { ending, test, skip = () => false, cut }: Look): string[] {
  const found: string[] = [];
  let seen = 0;
  const go = (at: string, depth: number) => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory() ? SKIP.test(e.name) : !e.isFile() || !ending.test(e.name)) continue;
      if (seen >= MOST) { cut?.(); return; }
      seen++;
      const abs = join(at, e.name);
      const rel = relative(root, abs).split('\\').join('/');
      if (skip(rel)) continue;
      if (e.isDirectory()) { if (depth < 8 && !existsSync(join(abs, 'pyvenv.cfg'))) go(abs, depth + 1); }
      else if (test(rel, abs)) found.push(rel);
    }
  };
  go(root, 0);
  return found.sort();
}
const hasHead = (abs: string): boolean => headAt(readText(abs)) >= 0;

const HTML = /\.html?$/i;
const TEMPLATE = /\.(html?|erb|ejs|hbs|handlebars|njk|twig|jinja2?|j2|liquid|mustache|tpl|cshtml|gohtml|tmpl)$/i;
/** At any depth: a Django app keeps its own (shop/templates/shop/base.html). */
const TEMPLATE_DIRS = /(^|\/)(templates|views|layouts|_layouts|_includes|includes|partials)\//;

/** Where templates are compiled to (Smarty, Twig, CodeIgniter, Yii): written again from their sources. Compiled templates are PHP; a Django app may well be called "cache". */
const COMPILED_PHP = /(^|\/)(templates_c|cache|tmp|temp|runtime)$/i;
const COMPILED = /(^|\/)(templates_c|tmp)$/i;

const MAIL_FOLDER = /^(e?-?mails?|mailers?|.+[-_]mailer|e?-?mail[-_]?templates?|pdfs?)$/i;
const MAYBE = 'newsletters?|invoices?|receipts?|prints?|printing|printable|packing[-_ ]?(?:slips?|lists?)|delivery[-_ ]?notes?|(?:shipping|address|postage|mailing)[-_ ]?labels?';
const MAYBE_FOLDER = new RegExp(`^(?:${MAYBE}|notifications?|(?:e?-?mail|mailer)[-_].+)$`, 'i');
const MAYBE_NAME = new RegExp(`(?:^|[-_.])(?:e-?mails?|mailers?|${MAYBE})(?:[-_.]|$)`);
/**
 * A complete document that no visitor opens in a browser: an email, a PDF, an invoice to print. A script there does nothing, breaks the look of the
 * email or gets it refused as spam. The folder, "pdf" in the name, and Outlook's own markup decide by themselves. Any other name (newsletter.html may
 * be where people sign up) decides only when nothing in the file belongs to a page: a menu, a form, a script (one that only opens the print window is not a sign of a page).
 */
export function notAPage(rel: string, source: string): boolean {
  const parts = rel.split('/');
  const name = parts.pop()!.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  if (parts.some((d) => MAIL_FOLDER.test(d)) || /(^|[-_.])pdfs?([-_.]|$)/.test(name)) return true;
  if (/<!--\[if [^\]]*\bmso\b|urn:schemas-microsoft-com:office:office/i.test(source)) return true;
  if (!MAYBE_NAME.test(name) && !parts.some((d) => MAYBE_FOLDER.test(d))) return false;
  const own = source.replace(/<script\b[^>]*>([^<]{0,200})<\/script\s*>/gi, (all, code: string) => (/\bprint\(\)/.test(code) ? '' : all));
  return !/<nav\b|<form\b|<script\b(?![^>]*ld\+json)|@vite\b|javascript_(?:include_tag|importmap_tags)|encore_entry_script_tags|\bimportmap\(/i.test(own);
}

const CONFIG = ['js', 'ts', 'mjs', 'cjs', 'mts'];
const HUGO = ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json', 'config/_default/hugo.toml', 'config/_default/hugo.yaml', 'config/_default/config.toml', 'config/_default/config.yaml', 'config.toml', 'config.yaml', 'config.yml', 'config.json'];
const ELEVENTY = ['.eleventy.js', ...CONFIG.map((e) => `eleventy.config.${e}`)];
const MKDOCS = ['mkdocs.yml', 'mkdocs.yaml'];
type GeneratorId = 'gatsby' | 'docusaurus' | 'hugo' | 'jekyll' | 'eleventy';
const dependencies = (root: string): Set<string> => {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  } catch { return new Set(); /* no package.json: a static, template, WordPress or Shopify theme folder */ }
};

/** The project's own code runs a web server (a dependency, not only a tool for development). */
const serves = (root: string): boolean => {
  try { return ['express', 'fastify', 'koa', 'hono', '@nestjs/core'].some((d) => d in ((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {})); } catch { return false; }
};

/** The site generator whose own configuration is in this folder: what it writes is never the place for the line. */
export function rootGenerator(root: string): GeneratorId | null {
  const f = (p: string) => existsSync(join(root, p));
  const deps = dependencies(root);
  if (deps.has('gatsby') || CONFIG.some((e) => f(`gatsby-config.${e}`))) return 'gatsby';
  if (deps.has('@docusaurus/core') || CONFIG.some((e) => f(`docusaurus.config.${e}`))) return 'docusaurus';
  if (deps.has('@11ty/eleventy') || ELEVENTY.some(f)) return 'eleventy';
  if (HUGO.slice(0, 6).some(f) || (HUGO.slice(6).some(f) && f('content') && (f('layouts') || f('themes') || f('archetypes')))) return 'hugo';
  if ((f('_config.yml') || f('_config.yaml')) && !deps.has('hexo') && (['_layouts', '_includes', '_posts', '_site'].some(f) || /\bjekyll\b/.test(readText(join(root, 'Gemfile'))) || /^(theme|remote_theme):/m.test(readText(join(root, '_config.yml'))))) return 'jekyll';
  return null;
}

const tagOf = (attrs: Array<[string, string]>): string => `<script defer ${attrs.map(([k, v]) => `${k}="${v}"`).join(' ')}></script>`;
const objectOf = (attrs: Array<[string, string]>): string => attrs.map(([k, v]) => `${/^\w+$/.test(k) ? k : `'${k}'`}: '${v}'`).join(', ');
/** Where a person puts the line in a site made by one of these generators, in that generator's own words. */
function byHand(root: string, id: GeneratorId | 'vitepress' | 'vuepress' | 'mkdocs' | 'hexo'): Generator {
  const existing = (names: string[]): string => names.find((n) => existsSync(join(root, n))) ?? names[0]!;
  const beforeHead = (attrs: Array<[string, string]>) => ['Before </head>:', `  ${tagOf(attrs)}`];
  const head = (attrs: Array<[string, string]>) => ['In the site\'s settings (add to "head" if it is already there):', `  head: [['script', { defer: '', ${objectOf(attrs)} }]],`];
  switch (id) {
    case 'gatsby': return { id, name: 'Gatsby', file: existing(['gatsby-ssr.js', 'gatsby-ssr.jsx', 'gatsby-ssr.tsx', 'gatsby-ssr.ts']), how: (attrs) => ['Make the file if it is not there (if it already has onRenderBody, add only the <script> to it):', "  import * as React from 'react';", `  export const onRenderBody = ({ setHeadComponents }) => setHeadComponents([<script key="herewide" defer ${attrs.map(([k, v]) => `${k}="${v}"`).join(' ')} />]);`] };
    case 'docusaurus': return { id, name: 'Docusaurus', file: existing(CONFIG.map((e) => `docusaurus.config.${e}`)), how: (attrs) => ['In the site\'s settings (add to "scripts" if it is already there):', `  scripts: [{ defer: true, ${objectOf(attrs)} }],`] };
    case 'vitepress': case 'vuepress': return { id, name: id === 'vitepress' ? 'VitePress' : 'VuePress', file: existing(['', 'docs/'].flatMap((d) => CONFIG.flatMap((e) => [`${d}.${id}/config.${e}`, `${d}.${id}/config/index.${e}`]))), how: head };
    case 'mkdocs': return { id, name: 'MkDocs', file: 'overrides/main.html', how: (attrs) => ['Make the file if it is not there, and name its folder in mkdocs.yml (theme: custom_dir: overrides):', '  {% extends "base.html" %}', `  {% block extrahead %}{{ super() }}${tagOf(attrs)}{% endblock %}`] };
    case 'hugo': return { id, name: 'Hugo', file: 'layouts/_default/baseof.html', how: (attrs) => ['Copy your theme\'s file with </head> to the same place under layouts/ first (Hugo then uses yours, and a theme update does not undo it). Then, before </head>:', `  ${tagOf(attrs)}`] };
    case 'jekyll': return { id, name: 'Jekyll', file: '_layouts/default.html', how: (attrs) => ['Copy your theme\'s file of that name to there first (Jekyll then uses yours). Then, before </head>:', `  ${tagOf(attrs)}`] };
    case 'eleventy': return { id, name: 'Eleventy', file: 'your base layout (the source file with </head>, usually in _includes)', how: beforeHead };
    case 'hexo': return { id, name: 'Hexo', file: 'your theme\'s layout (the file with </head> in themes/<your theme>/layout)', how: beforeHead };
  }
}

/** A sign that this folder is a project of its own, in another language than JavaScript. */
const PROJECT = ['manage.py', 'artisan', 'composer.json', 'Gemfile', 'pyproject.toml', 'requirements.txt', 'go.mod', 'pom.xml', 'build.gradle'];
/** The same for an app in a workspace that keeps one package.json for all of them (Nx). */
const APP = [...['vite', 'next', 'nuxt', 'astro', 'svelte', 'angular'].flatMap((n) => CONFIG.map((e) => `${n}.config.${e}`)), 'project.json'];
const WORKSPACE = ['pnpm-workspace.yaml', 'nx.json', 'turbo.json', 'lerna.json', 'rush.json'];

/** Any of these names in a folder: it may be a project of its own, and is looked at. */
const SIGNS = new Set(['package.json', 'wp-config.php', 'wp-content', '.vitepress', '.vuepress', ...PROJECT, ...APP]);
const GENERATOR_SIGNS = /^(config|(gatsby-config|docusaurus\.config|eleventy\.config|\.eleventy|hugo|config|_config)\..+)$/;

/**
 * The folders below that hold a website of their own (a shop under apps, frontend, a WordPress in blog), with what each is. `plain`: also the folders that only
 * have an index page. Those are named where several projects are found; inside a site of separate pages they are its own sections.
 */
function projectsBelow(root: string, skip: (rel: string) => boolean, plain = false): Array<{ dir: string; name: string }> {
  const found: Array<{ dir: string; name: string }> = [];
  let seen = 0;
  const go = (at: string, rel: string, depth: number): void => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    const names = entries.map((e) => e.name);
    const index = (): boolean => ['index.html', 'index.php'].some((n) => names.includes(n) && hasHead(join(at, n)));
    if (rel && (names.some((n) => SIGNS.has(n)) || (names.includes('layout') && existsSync(join(at, 'layout/theme.liquid'))) || (names.some((n) => GENERATOR_SIGNS.test(n)) && rootGenerator(at)) || (plain && index()))) {
      const { site, stop } = detect(at, true);
      if (site || stop?.kind === 'generator') { found.push({ dir: rel, name: site?.name ?? stop!.name }); return; }
    }
    if (depth > 3) return;
    for (const e of entries) {
      const below = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !SKIP.test(e.name) && ++seen <= MOST && !skip(below)) go(join(at, e.name), below, depth + 1);
    }
  };
  go(root, '', 0);
  return found.sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

/**
 * Where Nuxt looks for plugins/: its source folder. Nuxt 4 made that app/ (nuxt.config can set srcDir); Nuxt 3 used the project root.
 * A plugin in the wrong folder is never loaded, and the install would look finished (found building a fresh Nuxt 4 site, 19 December 2026).
 * A plugin HereWide already wrote stays where it is, so there are never two.
 */
export function nuxtPluginFile(root: string, ext: string): string {
  const has = (p: string): boolean => existsSync(join(root, p));
  let dir = '';
  for (const c of ['nuxt.config.ts', 'nuxt.config.js', 'nuxt.config.mjs']) {
    try {
      const m = /\bsrcDir\s*:\s*['"`]([^'"`]+)['"`]/.exec(readFileSync(join(root, c), 'utf8'));
      if (m) { dir = m[1]!.replace(/^\.?\/+/, '').replace(/\/+$/, ''); break; }
    } catch { /* no such config */ }
  }
  const isDir = (p: string): boolean => { try { return statSync(join(root, p)).isDirectory(); } catch { return false; } };
  if (!dir && isDir('app') && !['app.vue', 'pages', 'layouts', 'plugins', 'components'].some(has)) dir = 'app';
  const base = dir ? `${dir}/plugins` : 'plugins';
  for (const b of [base, 'plugins']) for (const n of ['actfor', 'herewide']) if (has(`${b}/${n}.client.${ext}`)) return `${b}/${n}.client.${ext}`;
  return `${base}/herewide.client.${ext}`;
}

export const detectArchitecture = (dir: string): Architecture | null => detect(dir).site;

/** What is here: a website whose files are certain, or the reason to stop, or neither (no website at all). */
export function detectSite(dir: string): { site: Architecture | null; stop: Stop | null } {
  return detect(dir);
}

function detect(dir: string, /** Looked at from a folder above: only what is certainly this folder's own. */ inside = false): { site: Architecture | null; stop: Stop | null } {
  const root = resolve(dir);
  const f = (p: string) => existsSync(join(root, p));
  const first = (bases: string[]): string | null => {
    for (const b of bases) for (const e of exts) if (f(`${b}.${e}`)) return `${b}.${e}`;
    return null;
  };
  const deps = dependencies(root);
  const ts = f('tsconfig.json');
  const generated = generatedFolders(root);
  const leftOut = new Set<string>();
  const inCode = new Set<string>();
  let partly = false;
  const cut = (): void => { partly = true; };
  /** Looked for once, and only where the pages are searched for in every folder: what is in them is not this website's. */
  let below: Array<{ dir: string; name: string }> | null = null;
  const others = () => (below ??= inside ? [] : projectsBelow(root, generated));
  const skip = (rel: string): boolean => generated(rel) || others().some((p) => p.dir === rel);
  const several = () => stopped('projects', 'Several projects in one folder', { folders: projectsBelow(root, generated, true) });
  /** Only the documents a visitor opens; the others are named, not changed. */
  const visited = (files: string[]): string[] => files.filter((p) => { const no = notAPage(p, readText(join(root, p))); if (no) leftOut.add(p); return !no; });
  const stopped = (kind: Stop['kind'], name: string, more: Partial<Stop> = {}) => ({ site: null, stop: { kind, name, folders: [], files: [], ...more } });
  const manual = (id: Parameters<typeof byHand>[1]) => { const generator = byHand(root, id); return stopped('generator', generator.name, { generator }); };
  const make = (id: ArchitectureId, name: string, support: Support, placement: Placement, files: string[], releaseAttr: string, release: string): { site: Architecture; stop: null } =>
    ({ site: { id, name, support, placement, files, releaseAttr, release, typescript: ts, leftOut: [...leftOut].sort(), inCode: [...inCode].sort(), others: below ?? [], partly }, stop: null });
  const NONE = 'No build step reads the version here: connect deployments (GitHub, Vercel or Render) in the dashboard, or add data-release yourself when you publish.';

  if (f('wp-config.php') || f('wp-content') || f('wp-includes')) {
    return make('wordpress', 'WordPress', 'run-tested', 'wordpress-plugin', ['wp-content/mu-plugins/herewide.php'], '', 'HEREWIDE_RELEASE from the server environment, otherwise the active theme version.');
  }
  if (f('layout/theme.liquid')) {
    const files = walk(root, { ending: /\.liquid$/, test: (rel, abs) => /^layout\/[^/]+$/.test(rel) && hasHead(abs), cut });
    return make('shopify-theme', 'Shopify theme', 'file-tested', 'html', files.length ? files : ['layout/theme.liquid'], '', NONE);
  }
  const generator = rootGenerator(root);
  const entries = ['index.html', 'public/index.html', 'src/index.html'];
  const vitepress = (['vitepress', 'vuepress'] as const).find((n) => f(`.${n}`) || f(`docs/.${n}`));
  // The root of a workspace often lists its apps' packages without being an app: it counts as a site only by files of its own.
  const workspace = !inside && (WORKSPACE.some(f) || /"workspaces"\s*:/.test(readText(join(root, 'package.json'))));
  if (workspace) {
    const own = first(['app/layout', 'src/app/layout', 'pages/_document', 'src/pages/_document', 'app/root']) || (deps.has('next') && (f('pages') || f('src/pages')))
      || CONFIG.some((e) => f(`nuxt.config.${e}`) || f(`astro.config.${e}`)) || f('src/app.html') || (deps.has('vite') && f('index.html'))
      || (['react-scripts', '@vue/cli-service', '@angular/core'].some((d) => deps.has(d)) && entries.some(f)) || generator;
    if (!own && others().length) return several();
  }
  // A Next.js layout or document identifies Next.js even before package.json names it (a folder copied out of a monorepo).
  if (deps.has('next') || first(['app/layout', 'src/app/layout', 'pages/_document', 'src/pages/_document'])) {
    const app = first(['app/layout', 'src/app/layout']);
    if (app) return make('next-app', 'Next.js (App Router)', 'run-tested', 'next-app', [app], NEXT_RELEASE, 'HEREWIDE_RELEASE, or the commit on Vercel, Render or Netlify, read when the page is built.');
    const doc = first(['pages/_document', 'src/pages/_document']);
    const release = 'HEREWIDE_RELEASE, or the commit on Vercel, Render or Netlify, read when the page is built.';
    if (doc) return make('next-pages', 'Next.js (Pages Router)', 'run-tested', 'next-pages', [doc], NEXT_RELEASE, release);
    const pagesDir = f('src/pages') ? 'src/pages' : f('pages') ? 'pages' : null;
    if (pagesDir && deps.has('next')) return make('next-pages', 'Next.js (Pages Router)', 'run-tested', 'create-next-document', [`${pagesDir}/_document.${ts ? 'tsx' : 'js'}`], NEXT_RELEASE, release);
  }
  if (deps.has('nuxt') || f('nuxt.config.ts') || f('nuxt.config.js')) {
    const ext = f('nuxt.config.ts') || ts ? 'ts' : 'js';
    return make('nuxt', 'Nuxt', 'run-tested', 'nuxt-plugin', [nuxtPluginFile(root, ext)], '', NONE);
  }
  if (deps.has('@sveltejs/kit') && f('src/app.html')) return make('sveltekit', 'SvelteKit', 'run-tested', 'html', ['src/app.html'], '', NONE);
  if (deps.has('astro')) {
    const files = visited(walk(join(root, 'src'), { ending: /\.astro$/, test: (_rel, abs) => hasHead(abs), cut }).map((p) => `src/${p}`));
    return make('astro', 'Astro', 'run-tested', 'html', files, ASTRO_RELEASE, 'PUBLIC_HEREWIDE_RELEASE, read when the site is built.');
  }
  const rootRoute = first(['app/root']);
  const viteConfig = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts'].some(f);
  if (rootRoute && (deps.has('@react-router/dev') || [...deps].some((d) => d.startsWith('@remix-run/')))) {
    const rr = deps.has('@react-router/dev');
    return make(rr ? 'react-router' : 'remix', rr ? 'React Router (framework mode)' : 'Remix', rr ? 'run-tested' : 'file-tested', 'jsx-head', [rootRoute], viteConfig ? VITE_JSX_RELEASE : '', viteConfig ? 'VITE_HEREWIDE_RELEASE, read when the site is built.' : NONE);
  }
  if (generator) {
    // Its own layouts are where the line belongs. A theme is somebody else's, and what the generator wrote is written again by the next build.
    const own = generator === 'gatsby' || generator === 'docusaurus' ? [] : visited(walk(root, { ending: TEMPLATE, test: (rel, abs) => (generator !== 'hugo' || rel.startsWith('layouts/')) && hasHead(abs), skip, cut }));
    return own.length ? make('templates', byHand(root, generator).name, 'file-tested', 'html', own, '', NONE) : manual(generator);
  }
  const htmlPages = (entry: string): string[] => {
    // An HTML entry file and the other complete pages beside it (a site made of separate pages needs the line on each).
    const base = entry.includes('/') ? `${entry.slice(0, entry.lastIndexOf('/'))}/` : '';
    const more = walk(join(root, base), { ending: HTML, test: (_rel, abs) => hasHead(abs), skip: (rel) => skip(base + rel), cut }).map((p) => base + p).filter((p) => p !== entry);
    return [entry, ...visited(more)];
  };
  if (deps.has('vite') && f('index.html')) {
    const [id, name]: [ArchitectureId, string] = deps.has('react') ? ['vite-react', 'Vite with React'] : deps.has('vue') ? ['vite-vue', 'Vite with Vue'] : deps.has('svelte') ? ['vite-svelte', 'Vite with Svelte'] : ['vite', 'Vite'];
    const support: Support = id === 'vite-react' || id === 'vite' || id === 'vite-vue' ? 'run-tested' : 'file-tested';
    return make(id, name, support, 'html', htmlPages('index.html'), VITE_RELEASE, 'VITE_HEREWIDE_RELEASE, read when the site is built (for example the commit: VITE_HEREWIDE_RELEASE=$(git rev-parse --short HEAD)).');
  }
  if (deps.has('hexo')) return manual('hexo');
  // An index.html beside a manual in VitePress is often what its last build wrote.
  for (const entry of vitepress ? [] : entries) {
    if (f(entry) && !generated(entry)) return make('static-html', deps.has('react-scripts') ? 'Create React App' : deps.has('@vue/cli-service') ? 'Vue CLI' : 'Static HTML', 'run-tested', 'html', htmlPages(entry), '', NONE);
  }
  // Below here the files are looked for in every folder. One that holds a website of its own is not searched for this one's.
  const folders = others().filter((p) => !(vitepress && p.dir === 'docs'));
  // Dependencies, a project file or a PHP page here: what is outside those folders is this project's own. Without any, whose it is is a guess.
  const ownPhp = (): boolean => { try { return readdirSync(root).some((n) => n.endsWith('.php') && hasHead(join(root, n))); } catch { return false; } };
  if (folders.length && !deps.size && !PROJECT.some(f) && !ownPhp()) return several();
  const php = visited(walk(root, { ending: /\.php$/, skip: (rel) => COMPILED_PHP.test(rel) || skip(rel), cut, test: (rel, abs) => {
    const source = readText(abs);
    if (headAt(source) >= 0) return true;
    if (/<\/head>/i.test(source) && !/<\/head>/i.test(withoutPhp(source))) inCode.add(rel);
    return false;
  } }));
  if (php.length) return make('php', 'PHP templates', 'file-tested', 'html', php, PHP_RELEASE, 'HEREWIDE_RELEASE from the server environment, read on every page.');
  const templates = visited(walk(root, { ending: TEMPLATE, test: (rel, abs) => TEMPLATE_DIRS.test(rel) && hasHead(abs), skip: (rel) => COMPILED.test(rel) || skip(rel), cut }));
  if (templates.length) return make('templates', 'Server-rendered templates', 'file-tested', 'html', templates, '', NONE);
  if (folders.length) return several();
  // A manual beside a server's code is the manual, not the website.
  const server = serves(root);
  if (vitepress && !server) return manual(vitepress);
  if (!server && MKDOCS.some(f)) return manual('mkdocs');
  if (inside) return { site: null, stop: null };
  const pages = visited(walk(root, { ending: HTML, test: (_rel, abs) => hasHead(abs), skip, cut }));
  if (pages.length && workspace) return stopped('projects', 'Several projects in one folder', { files: pages });
  if (pages.length) return make('static-html', 'Static HTML', 'run-tested', 'html', pages, '', NONE);
  if (inCode.size) return stopped('in-code', 'Pages written by PHP code', { files: [...inCode].sort() });
  const built = entries.filter(f);
  if (built.length) return stopped('built', 'Built pages', { files: built });
  if (leftOut.size) return stopped('not-pages', 'Emails and printed documents only', { files: [...leftOut].sort() });
  return { site: null, stop: null };
}

export function supportText(s: Support): string {
  return s === 'run-tested' ? 'tested by building and running a real site' : s === 'file-tested' ? 'tested on example files; not yet on a real build' : 'instructions only';
}
