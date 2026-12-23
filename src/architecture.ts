import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
}

const SKIP = /^(node_modules|dist|build|out|coverage|vendor|storybook-static|playwright-report|test|tests|__tests__|e2e|\..*)$/i;
const exts = ['tsx', 'jsx', 'js', 'ts'];

/** Next.js (App and Pages Router): the version from HEREWIDE_RELEASE, or the commit on Vercel, Render or Netlify. Read on the server. */
export const NEXT_RELEASE = ' data-release={process.env.HEREWIDE_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || process.env.RENDER_GIT_COMMIT || process.env.COMMIT_REF || undefined} data-environment={process.env.HEREWIDE_ENVIRONMENT || process.env.VERCEL_ENV || undefined}';
/** Vite replaces %VITE_…% in index.html at build time. Left unreplaced (not set), the server ignores it: a version must start with a letter or digit. */
export const VITE_RELEASE = ' data-release="%VITE_HEREWIDE_RELEASE%"';
export const VITE_JSX_RELEASE = ' data-release={import.meta.env.VITE_HEREWIDE_RELEASE}';
export const ASTRO_RELEASE = ' is:inline data-release={import.meta.env.PUBLIC_HEREWIDE_RELEASE}';
export const PHP_RELEASE = ` data-release="<?php echo htmlspecialchars((string) getenv('HEREWIDE_RELEASE'), ENT_QUOTES); ?>"`;

function walk(root: string, test: (rel: string, abs: string) => boolean, max = 4000): string[] {
  const found: string[] = [];
  let seen = 0;
  const go = (at: string, depth: number) => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > max) return;
      const abs = join(at, e.name);
      if (e.isDirectory()) { if (depth < 8 && !SKIP.test(e.name)) go(abs, depth + 1); continue; }
      const rel = relative(root, abs).split('\\').join('/');
      if (e.isFile() && test(rel, abs)) found.push(rel);
    }
  };
  go(root, 0);
  return found.sort();
}
const hasHead = (abs: string): boolean => { try { return statSync(abs).size < 2_000_000 && /<\/head>/i.test(readFileSync(abs, 'utf8')); } catch { return false; } };

const TEMPLATE = /\.(html?|erb|ejs|hbs|handlebars|njk|twig|jinja2?|j2|liquid|mustache|tpl|cshtml|gohtml|tmpl)$/i;
const TEMPLATE_DIRS = /^(templates|views|layouts|_layouts|_includes|includes|partials|resources\/views|app\/views|src\/templates|themes\/[^/]+\/layouts)\//;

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

export function detectArchitecture(dir: string): Architecture | null {
  const root = resolve(dir);
  const f = (p: string) => existsSync(join(root, p));
  const first = (bases: string[]): string | null => {
    for (const b of bases) for (const e of exts) if (f(`${b}.${e}`)) return `${b}.${e}`;
    return null;
  };
  let deps = new Set<string>();
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  } catch { /* no package.json: a static, template, WordPress or Shopify theme folder */ }
  const ts = f('tsconfig.json');
  const make = (id: ArchitectureId, name: string, support: Support, placement: Placement, files: string[], releaseAttr: string, release: string): Architecture =>
    ({ id, name, support, placement, files, releaseAttr, release, typescript: ts });
  const NONE = 'No build step reads the version here: connect deployments (GitHub, Vercel or Render) in the dashboard, or add data-release yourself when you publish.';

  if (f('wp-config.php') || f('wp-content') || f('wp-includes')) {
    return make('wordpress', 'WordPress', 'run-tested', 'wordpress-plugin', ['wp-content/mu-plugins/herewide.php'], '', 'HEREWIDE_RELEASE from the server environment, otherwise the active theme version.');
  }
  if (f('layout/theme.liquid')) {
    const files = walk(root, (rel, abs) => /^layout\/[^/]+\.liquid$/.test(rel) && hasHead(abs));
    return make('shopify-theme', 'Shopify theme', 'file-tested', 'html', files.length ? files : ['layout/theme.liquid'], '', NONE);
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
    const files = walk(join(root, 'src'), (_rel, abs) => abs.endsWith('.astro') && hasHead(abs)).map((p) => `src/${p}`);
    return make('astro', 'Astro', 'run-tested', 'html', files, ASTRO_RELEASE, 'PUBLIC_HEREWIDE_RELEASE, read when the site is built.');
  }
  const rootRoute = first(['app/root']);
  const viteConfig = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts'].some(f);
  if (rootRoute && (deps.has('@react-router/dev') || [...deps].some((d) => d.startsWith('@remix-run/')))) {
    const rr = deps.has('@react-router/dev');
    return make(rr ? 'react-router' : 'remix', rr ? 'React Router (framework mode)' : 'Remix', rr ? 'run-tested' : 'file-tested', 'jsx-head', [rootRoute], viteConfig ? VITE_JSX_RELEASE : '', viteConfig ? 'VITE_HEREWIDE_RELEASE, read when the site is built.' : NONE);
  }
  if (deps.has('vite') && f('index.html')) {
    const [id, name]: [ArchitectureId, string] = deps.has('react') ? ['vite-react', 'Vite with React'] : deps.has('vue') ? ['vite-vue', 'Vite with Vue'] : deps.has('svelte') ? ['vite-svelte', 'Vite with Svelte'] : ['vite', 'Vite'];
    const support: Support = id === 'vite-react' || id === 'vite' || id === 'vite-vue' ? 'run-tested' : 'file-tested';
    return make(id, name, support, 'html', htmlPages(root, 'index.html'), VITE_RELEASE, 'VITE_HEREWIDE_RELEASE, read when the site is built (for example the commit: VITE_HEREWIDE_RELEASE=$(git rev-parse --short HEAD)).');
  }
  for (const entry of ['index.html', 'public/index.html', 'src/index.html']) {
    if (f(entry)) return make('static-html', deps.has('react-scripts') ? 'Create React App' : deps.has('@vue/cli-service') ? 'Vue CLI' : 'Static HTML', 'run-tested', 'html', htmlPages(root, entry), '', NONE);
  }
  const php = walk(root, (rel, abs) => rel.endsWith('.php') && hasHead(abs));
  if (php.length) return make('php', 'PHP templates', 'file-tested', 'html', php, PHP_RELEASE, 'HEREWIDE_RELEASE from the server environment, read on every page.');
  const templates = walk(root, (rel, abs) => TEMPLATE.test(rel) && TEMPLATE_DIRS.test(rel) && hasHead(abs));
  if (templates.length) return make('templates', 'Server-rendered templates', 'file-tested', 'html', templates, '', NONE);
  const pages = walk(root, (rel, abs) => /\.html?$/i.test(rel) && hasHead(abs));
  if (pages.length) return make('static-html', 'Static HTML', 'run-tested', 'html', pages, '', NONE);
  return null;
}

/** An HTML entry file and the other complete pages beside it (a site made of separate pages needs the line on each). */
function htmlPages(root: string, entry: string): string[] {
  const base = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : '';
  const others = walk(join(root, base), (_rel, abs) => /\.html?$/i.test(abs) && hasHead(abs)).map((p) => (base ? `${base}/${p}` : p)).filter((p) => p !== entry);
  return [entry, ...others];
}

export function supportText(s: Support): string {
  return s === 'run-tested' ? 'tested by building and running a real site' : s === 'file-tested' ? 'tested on example files; not yet on a real build' : 'instructions only';
}
