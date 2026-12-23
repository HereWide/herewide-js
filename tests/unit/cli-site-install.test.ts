/**
 * `herewide install` / `herewide remove`: one installation system for every architecture. For each kind of site (example files): the right
 * architecture is detected, the smallest change is made with the version wired from the build, every change is recorded, a second run changes
 * nothing, and removal leaves every file byte-identical. Also: one product at a time, files the person changed since, secrets never recorded.
 * Real builds of real sites, with events stored, are tested separately.
 */
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectArchitecture } from '../../src/architecture';
import { run } from '../../src/main';
import { readManifest } from '../../src/manifest';
import { stripInstall } from '../../src/install';
import { LOCAL_ORIGIN } from '../../src/origin';

const made: string[] = [];
const tmp = (files: Record<string, string | Buffer>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'herewide-site-install-'));
  made.push(dir);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const cli = async (args: string[]) => {
  const lines: string[] = [];
  const code = await run(args, (l) => lines.push(l));
  return { code, text: lines.join('\n') };
};
/** Every file and folder of a site, with its exact bytes. */
const tree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const go = (at: string) => {
    for (const e of readdirSync(at)) {
      const p = join(at, e);
      const rel = relative(dir, p).split('\\').join('/');
      if (statSync(p).isDirectory()) { out[`${rel}/`] = ''; go(p); } else out[rel] = readFileSync(p).toString('base64');
    }
  };
  go(dir);
  return out;
};
const KEY = 'pk_' + 'a'.repeat(24);
const ORIGIN = LOCAL_ORIGIN;
const install = (dir: string, ...extra: string[]) => cli(['install', '--project-key', KEY, '--dir', dir, '--no-verify', ...extra]);

const HTML = '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8">\n    <title>Shop</title>\n  </head>\n  <body><div id="root"></div></body>\n</html>\n';
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'site', private: true, dependencies: deps }, null, 2);
const LAYOUT = "import type { ReactNode } from 'react';\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang=\"en\">\n      <body>{children}</body>\n    </html>\n  );\n}\n";
const DOC = "import { Html, Head, Main, NextScript } from 'next/document';\n\nexport default function Document() {\n  return (\n    <Html lang=\"en\">\n      <Head>\n      </Head>\n      <body>\n        <Main />\n        <NextScript />\n      </body>\n    </Html>\n  );\n}\n";
const ROOT = "import { Links, Meta, Outlet, Scripts } from 'react-router';\n\nexport default function App() {\n  return (\n    <html lang=\"en\">\n      <head>\n        <Meta />\n        <Links />\n      </head>\n      <body>\n        <Outlet />\n        <Scripts />\n      </body>\n    </html>\n  );\n}\n";

const SITES: Record<string, { files: Record<string, string>; id: string; changed: string[]; release?: string }> = {
  'next-app': { files: { 'package.json': pkg({ next: '16.0.0', react: '19.0.0' }), 'tsconfig.json': '{}', 'app/layout.tsx': LAYOUT, 'app/page.tsx': 'export default function P() { return <h1>Hi</h1>; }\n' }, id: 'next-app', changed: ['app/layout.tsx'], release: 'data-release={process.env.HEREWIDE_RELEASE' },
  'next-src-app': { files: { 'package.json': pkg({ next: '16.0.0' }), 'src/app/layout.jsx': LAYOUT.replace("import type { ReactNode } from 'react';\n\n", '').replace(': { children: ReactNode }', '') }, id: 'next-app', changed: ['src/app/layout.jsx'] },
  'next-pages': { files: { 'package.json': pkg({ next: '16.0.0' }), 'pages/_document.tsx': DOC, 'pages/index.tsx': 'export default function P() { return null; }\n' }, id: 'next-pages', changed: ['pages/_document.tsx'], release: 'data-release={process.env.HEREWIDE_RELEASE' },
  'next-pages-no-document': { files: { 'package.json': pkg({ next: '16.0.0' }), 'tsconfig.json': '{}', 'pages/index.tsx': 'export default function P() { return null; }\n' }, id: 'next-pages', changed: ['pages/_document.tsx'], release: 'data-release={process.env.HEREWIDE_RELEASE' },
  'vite-react': { files: { 'package.json': pkg({ vite: '8.0.0', react: '19.0.0' }), 'index.html': HTML, 'src/main.jsx': "import React from 'react';\n" }, id: 'vite-react', changed: ['index.html'], release: 'data-release="%VITE_HEREWIDE_RELEASE%"' },
  'vite-vue': { files: { 'package.json': pkg({ vite: '8.0.0', vue: '3.5.0' }), 'index.html': HTML }, id: 'vite-vue', changed: ['index.html'], release: '%VITE_HEREWIDE_RELEASE%' },
  'vite-svelte': { files: { 'package.json': pkg({ vite: '8.0.0', svelte: '5.0.0' }), 'index.html': HTML }, id: 'vite-svelte', changed: ['index.html'], release: '%VITE_HEREWIDE_RELEASE%' },
  astro: { files: { 'package.json': pkg({ astro: '5.0.0' }), 'src/layouts/Base.astro': `---\nconst { title } = Astro.props;\n---\n${HTML.replace('Shop', '{title}')}`, 'src/pages/index.astro': '---\nimport Base from "../layouts/Base.astro";\n---\n<Base title="Home"><h1>Hi</h1></Base>\n' }, id: 'astro', changed: ['src/layouts/Base.astro'], release: 'is:inline data-release={import.meta.env.PUBLIC_HEREWIDE_RELEASE}' },
  'react-router': { files: { 'package.json': pkg({ '@react-router/dev': '7.0.0', 'react-router': '7.0.0' }), 'vite.config.ts': 'export default {};\n', 'app/root.tsx': ROOT }, id: 'react-router', changed: ['app/root.tsx'], release: 'data-release={import.meta.env.VITE_HEREWIDE_RELEASE}' },
  remix: { files: { 'package.json': pkg({ '@remix-run/react': '2.0.0' }), 'app/root.tsx': ROOT }, id: 'remix', changed: ['app/root.tsx'] },
  nuxt: { files: { 'package.json': pkg({ nuxt: '4.0.0' }), 'nuxt.config.ts': 'export default defineNuxtConfig({});\n', 'app.vue': '<template><NuxtPage /></template>\n' }, id: 'nuxt', changed: ['plugins/herewide.client.ts'] },
  sveltekit: { files: { 'package.json': pkg({ '@sveltejs/kit': '2.0.0' }), 'src/app.html': HTML.replace('  </head>', '    %sveltekit.head%\n  </head>') }, id: 'sveltekit', changed: ['src/app.html'] },
  'static-pages': { files: { 'index.html': HTML, 'about.html': HTML.replace('Shop', 'About'), 'shop/lamp.html': HTML.replace('Shop', 'Lamp'), 'parts/nav.html': '<nav>no head</nav>\n', 'style.css': 'body{}\n' }, id: 'static-html', changed: ['index.html', 'about.html', 'shop/lamp.html'] },
  php: { files: { 'includes/header.php': `<?php $title = $title ?? 'Shop'; ?>\n${HTML.split('  <body>')[0]}`, 'index.php': "<?php include __DIR__ . '/includes/header.php'; ?>\n  <body><h1>Shop</h1></body>\n</html>\n" }, id: 'php', changed: ['includes/header.php'], release: "data-release=\"<?php echo htmlspecialchars((string) getenv('HEREWIDE_RELEASE'), ENT_QUOTES); ?>\"" },
  django: { files: { 'manage.py': 'print(1)\n', 'templates/base.html': HTML.replace('Shop', '{% block title %}Shop{% endblock %}'), 'templates/home.html': '{% extends "base.html" %}\n' }, id: 'templates', changed: ['templates/base.html'] },
  wordpress: { files: { 'wp-config.php': "<?php define( 'DB_NAME', 'wp' );\n", 'wp-content/themes/twentyfive/style.css': '/* Theme Name: X */\n', 'wp-content/mu-plugins/other.php': '<?php // someone else\n' }, id: 'wordpress', changed: ['wp-content/mu-plugins/herewide.php'] },
  'shopify-theme': { files: { 'layout/theme.liquid': HTML.replace('<title>Shop</title>', '<title>{{ page_title }}</title>\n    {{ content_for_header }}'), 'layout/password.liquid': HTML, 'config/settings_schema.json': '[]\n', 'sections/header.liquid': '<header></header>\n' }, id: 'shopify-theme', changed: ['layout/password.liquid', 'layout/theme.liquid'] },
};

describe('herewide install and remove on every architecture', () => {
  for (const [name, s] of Object.entries(SITES)) {
    it(`${name}: detects it, installs, changes nothing the second time, and removes to the exact bytes`, async () => {
      const dir = tmp(s.files);
      const a = detectArchitecture(dir);
      expect(a?.id, name).toBe(s.id);
      const before = tree(dir);
      const dry = await install(dir, '--dry-run');
      expect(dry.code, dry.text).toBe(0);
      expect(tree(dir)).toEqual(before);
      const first = await install(dir);
      expect(first.code, first.text).toBe(0);
      expect(first.text).toContain('Recorded in .herewide/install.json');
      const m = readManifest(dir)!;
      expect(m.changes.map((c) => c.path).sort()).toEqual([...s.changed].sort());
      for (const f of s.changed) {
        const text = readFileSync(join(dir, f), 'utf8');
        expect(text, f).toMatch(new RegExp(`${KEY}`));
        if (s.release) expect(text, f).toContain(s.release);
        // Only the marked line (or a file of HereWide's own) is added: without it, the file is exactly the original.
        if (s.files[f]) expect(stripInstall(text), f).toBe(s.files[f]);
      }
      const once = tree(dir);
      const second = await install(dir);
      expect(second.text).toContain('none: already installed with this key (unchanged).');
      expect(tree(dir)).toEqual(once);
      const removed = await cli(['remove', '--dir', dir]);
      expect(removed.code, removed.text).toBe(0);
      expect(tree(dir)).toEqual(before);
    });
  }

  it('wires the version where the build has one: Next.js reads it on the server, WordPress from the environment or the theme', async () => {
    const wp = tmp(SITES.wordpress!.files);
    await install(wp, '--consent', 'external');
    const plugin = readFileSync(join(wp, 'wp-content/mu-plugins/herewide.php'), 'utf8');
    expect(plugin).toContain("getenv( 'HEREWIDE_RELEASE' )");
    expect(plugin).toContain("wp_get_theme()->get( 'Version' )");
    expect(plugin).toContain(`esc_attr( '${KEY}' )`);
    expect(plugin).toContain('data-consent="external"');
    expect(plugin).toMatch(/^<\?php\n\/\*\*\n \* Plugin Name: HereWide website line/);
    expect(readFileSync(join(wp, 'wp-content/mu-plugins/other.php'), 'utf8')).toBe('<?php // someone else\n');
  });
});

describe('one product at a time, and the person\'s own changes', () => {
  it('Next.js with error monitoring: removing errors keeps the website line; removing the rest restores everything', async () => {
    const dir = tmp({ ...SITES['next-app']!.files, '.env.example': 'DATABASE_URL=\n' });
    const before = tree(dir);
    const r = await install(dir, '--products', 'measurement,errors');
    expect(r.code, r.text).toBe(0);
    for (const f of ['lib/herewide.ts', 'instrumentation.ts']) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toMatch(/^DATABASE_URL=\n# herewide:start\nNEXT_PUBLIC_HEREWIDE_PROJECT_KEY=pk_a+\nHEREWIDE_API_URL=.*\nHEREWIDE_API_KEY= {3}#/);
    const off = await cli(['remove', '--products', 'errors', '--dir', dir]);
    expect(off.text).toContain('Still installed: measurement.');
    expect(existsSync(join(dir, 'instrumentation.ts'))).toBe(false);
    expect(existsSync(join(dir, 'lib'))).toBe(false);
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toBe('DATABASE_URL=\n');
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toContain(KEY);
    expect(readManifest(dir)!.products).toEqual(['measurement']);
    await cli(['remove', '--dir', dir]);
    expect(tree(dir)).toEqual(before);
  });

  it('keeps what the person changed after the install: their edit stays, only HereWide\'s lines come out; a changed added file is kept', async () => {
    const dir = tmp(SITES['next-app']!.files);
    await install(dir, '--products', 'measurement,errors');
    const layout = join(dir, 'app/layout.tsx');
    writeFileSync(layout, readFileSync(layout, 'utf8').replace('<html lang="en">', '<html lang="en-GB">'));
    writeFileSync(join(dir, 'instrumentation.ts'), `${readFileSync(join(dir, 'instrumentation.ts'), 'utf8')}// my note\n`);
    const r = await cli(['remove', '--dir', dir]);
    expect(r.text).toContain('removed the HereWide lines from app/layout.tsx (you changed it after the install: your own changes are kept)');
    expect(r.text).toContain('kept instrumentation.ts (changed after HereWide wrote it');
    expect(readFileSync(layout, 'utf8')).toBe(LAYOUT.replace('<html lang="en">', '<html lang="en-GB">'));
    expect(readFileSync(join(dir, 'instrumentation.ts'), 'utf8')).toContain('// my note');
  });

  it('a page added later gets the line on the next run, and is restored too; CRLF files come back byte for byte', async () => {
    const crlf = HTML.replace(/\n/g, '\r\n');
    const dir = tmp({ 'index.html': crlf });
    const before = tree(dir);
    await install(dir);
    writeFileSync(join(dir, 'new.html'), HTML);
    expect((await install(dir)).text).toContain('updated 1 more page: new.html');
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('\r\n    <!-- herewide:start -->\r\n');
    await cli(['remove', '--dir', dir]);
    expect(readFileSync(join(dir, 'new.html'), 'utf8')).toBe(HTML);
    rmSync(join(dir, 'new.html'));
    expect(tree(dir)).toEqual(before);
  });

  it('never reads a secret file into the record, and leaves .env alone', async () => {
    const secret = 'sk_live_' + 'x'.repeat(30);
    const dir = tmp({ ...SITES['next-app']!.files, '.env': `HEREWIDE_API_KEY=${secret}\n`, '.env.local': `STRIPE=${secret}\n` });
    await install(dir, '--products', 'measurement,errors');
    expect(readFileSync(join(dir, '.herewide/install.json'), 'utf8')).not.toContain(Buffer.from(secret).toString('base64').slice(0, 20));
    expect(readFileSync(join(dir, '.herewide/install.json'), 'utf8')).not.toContain(secret);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(`HEREWIDE_API_KEY=${secret}\n`);
    await cli(['remove', '--dir', dir]);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(`HEREWIDE_API_KEY=${secret}\n`);
  });

  it('WebMCP: a page that registers tools gets the WebMCP line; it comes out on its own', async () => {
    const page = HTML.replace('<div id="root"></div>', "<script>navigator.modelContext?.registerTool({ name: 'quote' });</script>");
    const dir = tmp({ 'index.html': page });
    const before = tree(dir);
    const r = await install(dir, '--products', 'measurement,mcp');
    expect(r.code, r.text).toBe(0);
    const text = readFileSync(join(dir, 'index.html'), 'utf8');
    expect(text).toContain(`<script async src="${ORIGIN}/actfor-webmcp.js" data-project="${KEY}"></script>`);
    expect(text).toContain('<!-- herewide-webmcp:start -->');
    await cli(['remove', '--products', 'mcp', '--dir', dir]);
    const left = readFileSync(join(dir, 'index.html'), 'utf8');
    expect(left).not.toContain('actfor-webmcp.js');
    expect(left).toContain('/herewide.js');
    await cli(['remove', '--dir', dir]);
    expect(tree(dir)).toEqual(before);
  });

  it('says what it needs and refuses what it cannot do safely', async () => {
    const site = tmp({ 'index.html': HTML });
    // Without a key it signs in through the browser (tested separately); offline it says what it needs.
    expect((await cli(['install', '--dir', site, '--no-verify', '--offline'])).text).toContain('Never paste an API key');
    expect((await cli(['install', '--project-key', KEY, '--products', 'everything', '--dir', site])).code).toBe(2);
    expect((await cli(['remove', '--dir', site])).text).toContain('No record of a HereWide install here');
    const list = await cli(['install', '--list', '--dir', site]);
    expect(list.text).toContain('Site: Static HTML');
    for (const p of ['measurement', 'forms', 'errors', 'commerce', 'mcp']) expect(list.text).toContain(`] ${p}`);
    expect(tree(site)).toEqual({ 'index.html': Buffer.from(HTML).toString('base64') });
    // A Nuxt plugin of the person's own under HereWide's name is never overwritten.
    const nuxt = tmp({ ...SITES.nuxt!.files, 'plugins/herewide.client.ts': '// mine\n' });
    const r = await install(nuxt);
    expect(r.text).toContain('exists and was not written by HereWide');
    expect(readFileSync(join(nuxt, 'plugins/herewide.client.ts'), 'utf8')).toBe('// mine\n');
  });
});
