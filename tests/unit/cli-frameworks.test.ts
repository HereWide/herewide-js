/**
 * Universal installation on fixture projects (file-tested): framework and existing-infrastructure detection, the files HereWide writes for
 * each framework, and clean removal. Fixtures live in the system temp folder, outside the repository.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectArchitecture } from '../../src/architecture';
import { detectProject } from '../../src/detect';
import { detectTarget, install } from '../../src/install';
import { setup } from '../../src/setup';

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'actfor-fw-'));
  made.push(dir);
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), c); }
  return dir;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'x', dependencies: deps });
const KEY = 'pk_' + 'd'.repeat(24);
const O = { projectKey: KEY, origin: 'https://actfor.example' };
const HTML = '<!doctype html><html><head><title>x</title></head><body></body></html>';

/** Support levels are earned: these kinds were built, served, visited and removed on real starters on 19 December 2026 (the written record is kept with the release papers). */
describe('support levels of the kinds proven on real starters', () => {
  it.each([
    [{ 'package.json': pkg({ astro: '7' }), 'src/pages/index.astro': '<html><head></head></html>' }, 'astro', 'run-tested'],
    [{ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': 'x', 'app/app.vue': 'x' }, 'nuxt', 'run-tested'],
    [{ 'package.json': pkg({ '@sveltejs/kit': '3', svelte: '5' }), 'src/app.html': HTML }, 'sveltekit', 'run-tested'],
    [{ 'package.json': pkg({ '@react-router/dev': '8', react: '19' }), 'app/root.tsx': 'x' }, 'react-router', 'run-tested'],
    [{ 'package.json': pkg({ '@remix-run/react': '2', react: '19' }), 'app/root.tsx': 'x' }, 'remix', 'file-tested'],
    [{ 'package.json': pkg({ vite: '8', vue: '3' }), 'index.html': HTML }, 'vite-vue', 'run-tested'],
    [{ 'package.json': pkg({ vite: '8', svelte: '5' }), 'index.html': HTML }, 'vite-svelte', 'file-tested'],
    [{ 'wp-config.php': '<?php' }, 'wordpress', 'run-tested'],
  ])('%#', (files, id, support) => {
    expect(detectArchitecture(project(files))).toMatchObject({ id, support });
  });
});

describe('framework detection', () => {
  it.each([
    [{ 'package.json': pkg({ next: '16' }), 'app/layout.tsx': 'x' }, 'next', 'run-tested'],
    [{ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': 'export default {}' }, 'nuxt', 'run-tested'],
    [{ 'package.json': pkg({ '@sveltejs/kit': '2', svelte: '5', vite: '6' }), 'src/app.html': HTML }, 'sveltekit', 'run-tested'],
    [{ 'package.json': pkg({ '@react-router/dev': '7', react: '19' }), 'app/root.tsx': 'x' }, 'react-router', 'file-tested'],
    [{ 'package.json': pkg({ vite: '6', vue: '3' }), 'index.html': HTML }, 'vite', 'run-tested'],
    [{ 'package.json': pkg({ express: '5' }) }, 'node', 'file-tested'],
    [{ 'wp-config.php': '<?php' }, 'wordpress', 'run-tested'],
    [{ 'index.html': HTML }, 'html', 'run-tested'],
  ])('detects %#', (files, id, support) => {
    expect(detectProject(project(files)).framework).toMatchObject({ id, support });
  });

  it('finds existing services and gives advice without changing anything', () => {
    const dir = project({ 'package.json': pkg({ next: '16', '@supabase/supabase-js': '2', stripe: '17', '@sentry/nextjs': '9' }), 'vercel.json': '{}', 'app/layout.tsx': '<html><head><script src="https://consent.cookiebot.com/uc.js"></script></head></html>', 'pnpm-lock.yaml': '' });
    const d = detectProject(dir);
    expect(d.existing.map((e) => e.id)).toEqual(['supabase', 'stripe', 'vercel', 'sentry', 'cookie-banner']);
    expect(d.packageManager).toBe('pnpm');
    expect(d.existing.find((e) => e.id === 'cookie-banner')!.advice).toContain('--consent external');
  });
});

describe('installing per framework', () => {
  it('SvelteKit: the script goes into src/app.html and comes out again', () => {
    const dir = project({ 'package.json': pkg({ '@sveltejs/kit': '2' }), 'src/app.html': '<!doctype html>\n<html>\n  <head>\n    %sveltekit.head%\n  </head>\n  <body>%sveltekit.body%</body>\n</html>\n' });
    expect(detectTarget(dir)).toEqual({ kind: 'html', path: 'src/app.html' });
    install(dir, O, false);
    const html = readFileSync(join(dir, 'src/app.html'), 'utf8');
    expect(html).toContain(`data-project="${KEY}"`);
    expect(html).toContain('%sveltekit.head%');
    install(dir, null, true);
    expect(readFileSync(join(dir, 'src/app.html'), 'utf8')).not.toContain('actfor');
  });

  it('Nuxt: writes a client plugin, never overwrites a file it did not write, and removes its own', () => {
    const dir = project({ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': 'export default defineNuxtConfig({})' });
    expect(install(dir, O, false).code).toBe(0);
    const plugin = readFileSync(join(dir, 'plugins/herewide.client.ts'), 'utf8');
    expect(plugin).toContain('defineNuxtPlugin');
    expect(plugin).toContain(`s.dataset.project = '${KEY}'`);
    expect(install(dir, O, false).lines[0]).toContain('unchanged');
    install(dir, null, true);
    expect(existsSync(join(dir, 'plugins/herewide.client.ts'))).toBe(false);
    writeFileSync(join(dir, 'plugins/herewide.client.ts'), '// mine');
    expect(install(dir, O, false).code).toBe(1);
    expect(readFileSync(join(dir, 'plugins/herewide.client.ts'), 'utf8')).toBe('// mine');
  });

  it('Nuxt 4 (source folder app/): the plugin goes in app/plugins, where Nuxt looks; a srcDir in the config is followed; an earlier plugin stays where it is', () => {
    const dir = project({ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': 'export default defineNuxtConfig({})', 'app/app.vue': '<template><NuxtPage /></template>' });
    expect(install(dir, O, false).code).toBe(0);
    expect(existsSync(join(dir, 'app/plugins/herewide.client.ts'))).toBe(true);
    expect(existsSync(join(dir, 'plugins/herewide.client.ts'))).toBe(false);
    expect(install(dir, O, false).lines[0]).toContain('unchanged');
    install(dir, null, true);
    expect(existsSync(join(dir, 'app/plugins/herewide.client.ts'))).toBe(false);
    const custom = project({ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': "export default defineNuxtConfig({ srcDir: 'client/' })" });
    install(custom, O, false);
    expect(existsSync(join(custom, 'client/plugins/herewide.client.ts'))).toBe(true);
    const older = project({ 'package.json': pkg({ nuxt: '4' }), 'nuxt.config.ts': 'export default defineNuxtConfig({})', 'app/app.vue': '<template />', 'plugins/herewide.client.ts': '// Generated by herewide install\n' });
    install(older, O, false);
    expect(existsSync(join(older, 'app/plugins/herewide.client.ts'))).toBe(false);
  });

  it('React Router / Remix: the script goes before </head> in app/root.tsx', () => {
    const root = "export function Layout({ children }) {\n  return (\n    <html lang=\"en\">\n      <head>\n        <Meta />\n        <Links />\n      </head>\n      <body>{children}</body>\n    </html>\n  );\n}\n";
    const dir = project({ 'package.json': pkg({ '@react-router/dev': '7' }), 'app/root.tsx': root });
    expect(detectTarget(dir)).toEqual({ kind: 'jsx-head', path: 'app/root.tsx' });
    install(dir, O, false);
    const out = readFileSync(join(dir, 'app/root.tsx'), 'utf8');
    expect(out.indexOf(KEY)).toBeLessThan(out.indexOf('</head>'));
    install(dir, null, true);
    expect(readFileSync(join(dir, 'app/root.tsx'), 'utf8')).toBe(root);
  });

  it('Node.js (Express): writes the server client and prints error-handler guidance; nothing secret', () => {
    // The server SDK is installed (setup writes the full client only then; see cli-install-fixes.test.ts for the other case).
    const dir = project({ 'package.json': pkg({ express: '5' }), 'node_modules/@herewide/sdk-server/package.json': '{}' });
    const r = setup(dir, { projectKey: KEY, origin: O.origin, products: ['monitoring', 'customers'], remove: false });
    expect(r.lines.join('\n')).toContain('Detected Node.js server');
    expect(readFileSync(join(dir, 'lib/herewide.js'), 'utf8')).toContain('createHerewideClient');
    expect(r.lines.join('\n')).toContain('app.use((err, req, res, next)');
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toMatch(/HEREWIDE_API_KEY= +#/);
    setup(dir, { origin: O.origin, products: [], remove: true });
    expect(existsSync(join(dir, 'lib/herewide.js'))).toBe(false);
  });
});
