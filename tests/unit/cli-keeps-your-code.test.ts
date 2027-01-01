/**
 * What HereWide takes out, and what it leaves. A file goes only when it is exactly as HereWide wrote it and nothing in the project uses it.
 * Every case here failed in the published versions 0.1.0, 0.1.1 and 0.2.0 (reproduced with npm's own files on 23 December 2026).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/main';
import { recoverPending, writePending } from '../../src/manifest';
import { stillUsed } from '../../src/still-used';

const KEY = `pk_${'a1b2c3d4'.repeat(3)}`;
const made: string[] = [];
const site = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-keeps-')); made.push(dir);
  for (const [p, t] of Object.entries(files)) write(dir, p, t);
  return dir;
};
const write = (dir: string, p: string, t: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
const read = (dir: string, p: string) => readFileSync(join(dir, p), 'utf8');
const has = (dir: string, p: string) => existsSync(join(dir, p));
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
async function cli(...args: string[]): Promise<{ code: number; text: string }> { const lines: string[] = []; const code = await run(args, (l) => lines.push(l)); return { code, text: lines.join('\n') }; }

const LAYOUT = 'export default function L({ children }: { children: React.ReactNode }) {\n  return <html><head></head><body>{children}</body></html>;\n}\n';
const NEXT = { 'package.json': JSON.stringify({ name: 'shop', private: true, dependencies: { next: '16.0.0', react: '19.0.0', 'react-dom': '19.0.0' } }), 'tsconfig.json': '{}', 'app/layout.tsx': LAYOUT };
const install = (dir: string, products = 'measurement,errors') => cli('install', '--project-key', KEY, '--products', products, '--no-verify', '--consent', 'none', '--origin', 'http://127.0.0.1:9', '--dir', dir);
const remove = (dir: string, ...more: string[]) => cli('remove', '--offline', '--dir', dir, ...more);
const setup = (dir: string) => cli('setup', '--project-key', KEY, '--products', 'analytics,flags,monitoring', '--origin', 'http://127.0.0.1:9', '--dir', dir);
const unsetup = (dir: string, ...more: string[]) => cli('setup', '--remove', '--dir', dir, ...more);
const MINE = '\nexport function myOwnPriceRule(n: number) { return n * 1.2; }\n';

describe('a file your code uses is never deleted', () => {
  for (const [name, on, off] of [['install / remove', install, remove], ['setup / setup --remove', setup, unsetup]] as const) {
    it(`${name}: lib/herewide.ts stays while a page imports it, the lines are named, and it goes once they are out`, async () => {
      const dir = site(NEXT);
      expect((await on(dir)).code).toBe(0);
      const generated = read(dir, 'lib/herewide.ts');
      write(dir, 'app/orders.ts', "import { herewide } from '@/lib/herewide';\nexport const x = herewide;\n");
      const dry = await off(dir, '--dry-run');
      expect(dry.text).toContain('app/orders.ts:1');
      const r = await off(dir);
      expect(r.code).toBe(0);
      expect(read(dir, 'lib/herewide.ts')).toBe(generated);
      expect(r.text).toContain("app/orders.ts:1: import { herewide } from '@/lib/herewide';");
      expect(has(dir, 'instrumentation.ts')).toBe(false); // nothing of the project uses it
      expect(read(dir, 'app/layout.tsx')).toBe(LAYOUT);
      rmSync(join(dir, 'app/orders.ts'));
      expect((await unsetup(dir)).text).toContain('removed lib/herewide.ts');
      expect(has(dir, 'lib/herewide.ts')).toBe(false);
    });
    it(`${name}: a file of HereWide's that stays keeps the one it uses`, async () => {
      const dir = site(NEXT); await on(dir);
      write(dir, 'instrumentation.ts', read(dir, 'instrumentation.ts') + MINE); // it says await import('./lib/herewide')
      const r = await off(dir);
      expect(read(dir, 'instrumentation.ts')).toContain('myOwnPriceRule');
      expect(has(dir, 'lib/herewide.ts')).toBe(true);
      expect(r.text).toMatch(/instrumentation\.ts:\d+: const \{ herewide/);
    });
    it(`${name}: with nothing of yours in the way, every file goes`, async () => {
      const dir = site(NEXT); await on(dir); const r = await off(dir);
      expect(r.text).not.toContain('kept');
      for (const p of ['lib/herewide.ts', 'instrumentation.ts', '.herewide']) expect(has(dir, p), p).toBe(false);
      expect(read(dir, 'app/layout.tsx')).toBe(LAYOUT);
    });
  }
  it('the sample shop: the file that keeps orders stays while your code reads it', async () => {
    const dir = site({ 'package.json': JSON.stringify({ name: 'shop', type: 'module', dependencies: { express: '5.0.0' } }), 'server.js': "import express from 'express';\nconst app = express();\napp.listen(3000);\n" });
    const r = await cli('add', 'commerce', '--adapter', 'http', '--offline', '--no-browser', '--origin', 'http://127.0.0.1:9', '--dir', dir);
    expect(r.code, r.text).toBe(0);
    const store = ['actfor/merchant-store.js', 'herewide/merchant-store.js'].find((p) => has(dir, p))!;
    write(dir, 'orders.js', `import * as store from './${store}';\nexport const n = Object.keys(store).length;\n`);
    const off = await cli('add', 'commerce', '--remove', '--keep-shop', '--dir', dir);
    expect(has(dir, store), off.text).toBe(true);
    expect(off.text).toContain('orders.js:1');
    expect(has(dir, store.replace('store', 'contract'))).toBe(false); // nothing used that one
  });
  it('Python: the helper stays while the server imports it', async () => {
    const dir = site({ 'requirements.txt': 'mcp>=1.2\n', 'server.py': 'from mcp.server.fastmcp import FastMCP\nmcp = FastMCP("shop")\n' });
    await cli('add', 'mcp', '--project-key', KEY, '--origin', 'http://127.0.0.1:9', '--dir', dir);
    write(dir, 'server.py', `from actfor_mcp import ActForAnalytics\n${read(dir, 'server.py')}`);
    const r = await cli('add', 'mcp', '--remove', '--dir', dir);
    expect(has(dir, 'actfor_mcp.py')).toBe(true);
    expect(r.text).toContain('server.py:1');
    write(dir, 'server.py', '# from actfor_mcp import ActForAnalytics\n');
    await cli('add', 'mcp', '--remove', '--dir', dir);
    expect(has(dir, 'actfor_mcp.py')).toBe(false);
  });
});

describe('what you wrote in a file of HereWide’s is never lost', () => {
  it('setup --remove keeps it, and says so', async () => {
    const dir = site(NEXT); await setup(dir);
    for (const p of ['lib/herewide.ts', 'instrumentation.ts']) write(dir, p, read(dir, p) + MINE);
    const r = await unsetup(dir);
    for (const p of ['lib/herewide.ts', 'instrumentation.ts']) { expect(read(dir, p)).toContain('myOwnPriceRule'); expect(r.text).toContain(`kept ${p} (you changed it`); }
    // and it shows which lines are yours, so that nobody deletes the file to find out
    expect(r.text).toContain('What differs from what HereWide wrote');
    expect(r.text).toMatch(/\+ \d+: .*myOwnPriceRule/);
    expect(r.text).not.toMatch(/^ {4}- /m); // nothing of HereWide's was taken out
  });
  it('herewide remove shows them too, and lists nothing for a file that is not HereWide\u2019s text any more', async () => {
    const dir = site(NEXT); await install(dir);
    write(dir, 'lib/herewide.ts', read(dir, 'lib/herewide.ts') + MINE);
    const r = await cli('remove', '--dir', dir);
    expect(read(dir, 'lib/herewide.ts')).toContain('myOwnPriceRule');
    expect(r.text).toMatch(/kept lib\/herewide\.ts \(changed after HereWide wrote it[^\n]*\n {2}What differs from what HereWide wrote[^\n]*\n {4}\+ \d+: export function myOwnPriceRule/);
    const { yourChanges } = await import('../../src/setup');
    expect(yourChanges('// Generated by herewide setup\nexport const all = "mine";\n')).toBe('');
  });
  it('a line of HereWide\u2019s that you took out is shown too, and an untouched file shows nothing', async () => {
    const dir = site(NEXT); await setup(dir);
    const lib = read(dir, 'lib/herewide.ts'), gone = lib.split('\n').find((l) => /export/.test(l))!;
    write(dir, 'lib/herewide.ts', lib.replace(gone, '// mine now'));
    const r = await unsetup(dir);
    expect(r.text).toContain(`    - ${gone.trim().slice(0, 160)}`);
    expect(r.text).toMatch(/\+ \d+: \/\/ mine now/);
    expect(r.text).not.toContain('instrumentation.ts (you changed it');
  });
  for (const [name, on] of [['install', install], ['setup', setup]] as const) {
    it(`${name} run again leaves it as it is`, async () => {
      const dir = site(NEXT); await on(dir);
      write(dir, 'lib/herewide.ts', read(dir, 'lib/herewide.ts') + MINE);
      const r = await on(dir);
      expect(r.code).toBe(0);
      expect(read(dir, 'lib/herewide.ts')).toContain('myOwnPriceRule');
      expect(r.text + (await cli('install', '--project-key', KEY, '--products', 'errors', '--no-verify', '--verbose', '--origin', 'http://127.0.0.1:9', '--dir', dir)).text).toContain('kept lib/herewide.ts (you changed it');
    });
  }
  it('Python: neither removing nor adding again touches a helper you changed', async () => {
    const dir = site({ 'requirements.txt': 'mcp>=1.2\n', 'server.py': 'x = 1\n' });
    const add = () => cli('add', 'mcp', '--project-key', KEY, '--origin', 'http://127.0.0.1:9', '--dir', dir);
    await add(); write(dir, 'actfor_mcp.py', `${read(dir, 'actfor_mcp.py')}\ndef mine():\n    return 2\n`);
    await add(); expect(read(dir, 'actfor_mcp.py')).toContain('def mine()');
    await cli('add', 'mcp', '--remove', '--dir', dir); expect(read(dir, 'actfor_mcp.py')).toContain('def mine()');
  });
  it('a document you changed: HereWide’s script comes out of it, your part stays', async () => {
    const dir = site({ 'package.json': NEXT['package.json'], 'pages/index.js': 'export default function P() { return <p>Shop</p>; }\n' });
    await install(dir, 'measurement');
    const p = 'pages/_document.js'; expect(read(dir, p)).toContain('/herewide.js');
    write(dir, p, read(dir, p).replace('<Html lang="en">', '<Html lang="en-GB" className="shop">'));
    const r = await remove(dir);
    expect(read(dir, p)).toContain('className="shop"');
    expect(read(dir, p)).not.toContain('/herewide.js');
    expect(r.code).toBe(0);
  });
  const NUXT = { 'package.json': JSON.stringify({ name: 'shop', dependencies: { nuxt: '4.0.0' } }), 'nuxt.config.ts': 'export default defineNuxtConfig({});\n', 'app/app.vue': '<template><p>Shop</p></template>\n' };
  it('Nuxt: a plugin you changed is not written again and not deleted, and the removal says that it still loads HereWide', async () => {
    const dir = site(NUXT); await install(dir, 'measurement');
    const p = ['app/plugins/herewide.client.ts', 'plugins/herewide.client.ts'].find((x) => has(dir, x))!;
    write(dir, p, `${read(dir, p)}// my own note\n`);
    await install(dir, 'measurement'); expect(read(dir, p)).toContain('my own note');
    const r = await remove(dir); expect(read(dir, p)).toContain('my own note');
    expect(r.code).toBe(1); expect(r.text).toContain('still loads HereWide');
    expect((await remove(dir)).code).toBe(1); expect(has(dir, p)).toBe(true); // no record any more
  });
  it('Nuxt: setup works in a new project and comes out whole', async () => {
    const dir = site(NUXT); const r = await setup(dir); expect(r.code, r.text).toBe(0);
    const p = ['app/plugins/herewide.client.ts', 'plugins/herewide.client.ts'].find((x) => has(dir, x))!; expect(p).toBeTruthy();
    expect((await unsetup(dir)).code).toBe(0); expect(has(dir, p)).toBe(false); expect(has(dir, 'server/utils/herewide.ts')).toBe(false);
  });
  it('WordPress and the Pages Router document: installing again keeps what you changed', async () => {
    const wp = site({ 'wp-config.php': '<?php', 'wp-content/themes/shop/style.css': '/* Theme Name: Shop */', 'wp-content/themes/shop/header.php': '<head><?php wp_head(); ?></head>' }); await install(wp, 'measurement');
    const plugin = 'wp-content/mu-plugins/herewide.php'; if (has(wp, plugin)) { write(wp, plugin, `${read(wp, plugin)}\n// mine\n`); await install(wp, 'measurement'); expect(read(wp, plugin)).toContain('// mine'); } else expect(plugin).toBe('written');
    const dir = site({ 'package.json': NEXT['package.json'], 'pages/index.js': 'export default function P() { return <p>Shop</p>; }\n' }); await install(dir, 'measurement');
    write(dir, 'pages/_document.js', read(dir, 'pages/_document.js').replace('lang="en"', 'lang="cy"')); await install(dir, 'measurement');
    expect(read(dir, 'pages/_document.js')).toContain('lang="cy"');
  });
  it('an install stopped half-way: what was changed since is copied before the file is put back', () => {
    const dir = site({ 'index.html': '<p>before</p>', 'other.html': 'a' });
    writePending(dir, [{ path: 'index.html', content: '<p>HereWide</p>' }, { path: 'other.html', content: 'b' }, { path: 'new.js', content: 'x' }]);
    write(dir, 'index.html', '<p>before, and a day of my work</p>'); write(dir, 'other.html', 'b'); write(dir, 'new.js', 'x');
    const r = recoverPending(dir)!;
    expect(read(dir, 'index.html')).toBe('<p>before</p>');
    expect(r.saved).toEqual(['.herewide/saved/index.html']);
    expect(read(dir, r.saved[0]!)).toBe('<p>before, and a day of my work</p>');
    expect(has(dir, 'new.js')).toBe(false); expect(read(dir, 'other.html')).toBe('a');
  });
});

describe('what counts as a use', () => {
  const uses = (file: string, text: string, path = 'lib/herewide.ts', source = 'export const herewide = 1;\n') => { const dir = site({ [path]: source, [file]: text }); return stillUsed(dir, new Map([[path, null]])).has(path); };
  it.each([
    ['app/a.ts', "import { herewide } from '../lib/herewide';"],
    ['app/a.ts', "import {\n  herewide,\n} from '../lib/herewide.js';"],
    ['app/a.js', "const { herewide } = require('../lib/herewide');"],
    ['app/a.ts', "const m = await import(`../lib/herewide.ts`);"],
    ['lib/index.ts', "export * from './herewide';"],
    ['src/a.ts', "import h from '~/lib/herewide'"],
    ['src/a.ts', "import h from '@lib/herewide'"],
    ['src/a.ts', "import h from 'lib/herewide'"],
    ['src/a.ts', "import h from '#lib/herewide'"],
    ['tests/a.test.ts', "vi.mock('@/lib/herewide', () => ({}));"],
    ['tsconfig.json', '{ "compilerOptions": { "paths": { "hw": ["./lib/herewide.ts"] } } }'],
    ['src/App.vue', "<script setup>\nimport { herewide } from '../lib/herewide'\n</script>"],
  ])('%s: %s', (file, text) => { expect(uses(file, text)).toBe(true); });
  it('Nuxt’s own import of server/utils needs no line', () => {
    expect(uses('server/api/a.ts', 'export default defineEventHandler(() => herewide.flags.all());', 'server/utils/herewide.ts')).toBe(true);
    expect(uses('pages/a.vue', '<template><p>herewide</p></template>', 'server/utils/herewide.ts')).toBe(false);
  });
  it.each([
    ['app/a.ts', "import { createActions } from 'herewide/actions';"],
    ['app/a.ts', "// import { herewide } from '../lib/herewide';"],
    ['app/a.ts', "import x from './herewide';"],
    ['app/a.ts', "const url = 'https://shop.example/lib/herewide';"],
    ['app/a.ts', "window.herewide('track');"],
    ['node_modules/x/a.js', "require('../../lib/herewide')"],
    ['actfor.commerce.json', '{ "generatedBy": "herewide", "files": { "lib/herewide.ts": "abc" } }'],
  ])('not a use: %s: %s', (file, text) => { expect(uses(file, text)).toBe(false); });
  it('a package with the same last word is not the file', () => {
    expect(uses('app/a.ts', "import { registerInstrumentations } from '@opentelemetry/instrumentation';", 'instrumentation.ts')).toBe(false);
    expect(uses('package.json', '{ "dependencies": { "@opentelemetry/instrumentation": "1" } }', 'instrumentation.ts')).toBe(false);
    expect(uses('package.json', '{ "scripts": { "start": "node --import ./instrumentation.ts server.js" } }', 'instrumentation.ts')).toBe(true);
  });
});
