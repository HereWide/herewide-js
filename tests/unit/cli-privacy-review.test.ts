/**
 * Security review of 19 December 2026 of `herewide install` on sites with their own rules. Each case was a defect: a condition that is not consent
 * taken for consent, private pages missed, a policy edit that broke the file, or a change that could not be undone.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cspEdits, cspFindings } from '../../src/csp';
import { consentPlan, detectPrivacy } from '../../src/privacy';
import { installSite, removeSite } from '../../src/site-install';

const KEY = `pk_${'b'.repeat(24)}`;
const ORIGIN = 'https://hw.example';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'hw-review-'));
  dirs.push(dir);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  return dir;
}
const read = (dir: string, p: string) => readFileSync(join(dir, p), 'utf8');
async function install(dir: string, more: Partial<Parameters<typeof installSite>[0]> = {}) {
  const lines: string[] = [];
  const code = await installSite({ dir, origin: ORIGIN, projectKey: KEY, products: ['measurement'], dryRun: false, verify: false, out: (l) => lines.push(l), ...more });
  return { code, text: lines.join('\n') };
}
async function remove(dir: string) { const lines: string[] = []; await removeSite({ dir, origin: ORIGIN, dryRun: false, offline: true, out: (l) => lines.push(l) }); return lines.join('\n'); }
const NEXT = { 'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@vercel/analytics': '2.0.0' } }) };
const layout = (element: string, head = '', top = '') => `import { Analytics } from '@vercel/analytics/next';\nimport { GoogleAnalytics } from '@next/third-parties/google';\n${top}export default function Layout({ children }) {\n${head}  return <html><body>{children}${element}</body></html>;\n}\n`;
const BANNER = { 'components/cookie-banner.tsx': `export function read() { return localStorage.getItem('cookies'); } // analytics\n` };

describe('only a condition about the visitor\'s choice counts as consent', () => {
  it.each([
    ['production only', layout(`{process.env.NODE_ENV === 'production' && <Analytics />}`)],
    ['only when an id is set', layout('{gaId && <Analytics />}', '  const gaId = process.env.NEXT_PUBLIC_GA_ID;\n')],
    ['only once mounted', layout('{mounted && <Analytics />}', '  const mounted = useMounted();\n')],
    ['a filter above it that returns null', layout('<Analytics beforeSend={clean} />', '', `function clean(e) {\n  if (e.url.includes('/cookie')) return null;\n  return e;\n}\n`)],
    ['a filter inside the component', layout('<Analytics beforeSend={clean} />', `  const clean = (e) => {\n    if (!e.allowed) return null;\n    return e;\n  };\n`)],
    ['not on some pages', layout('<Analytics />', `  if (usePathname().startsWith('/admin')) return null;\n`)],
  ])('%s: no consent is claimed, with or without a banner elsewhere', async (_n, source) => {
    const plain = site({ ...NEXT, 'app/layout.tsx': source });
    expect(consentPlan(detectPrivacy(plain))).toBe('none');
    const banner = site({ ...NEXT, ...BANNER, 'app/layout.tsx': source });
    expect(consentPlan(detectPrivacy(banner))).toBe('external');
    const { text } = await install(banner);
    expect(read(banner, 'app/layout.tsx')).toContain('data-consent="external"');
    expect(existsSync(join(banner, 'app/herewide-analytics.tsx'))).toBe(false);
    expect(text).not.toContain('behind the same rule');
  });
  it.each([
    ['&& with a choice read from a cookie', layout('{ok && <Analytics />}', `  const ok = document.cookie.includes('stats=yes');\n`)],
    ['an early return on a choice from a hook', layout('<Analytics />', `  const status = useStatus();\n  if (status !== 'yes') return null;\n`, `import { useStatus } from '@/lib/consent-store';\n`)],
    ['an early return in braces', layout('<Analytics />', `  const { analytics } = useConsent();\n  if (!analytics) {\n    return null;\n  }\n`)],
    ['production and consent together', layout(`{process.env.NODE_ENV === 'production' && cookiesAccepted ? <Analytics /> : null}`)],
  ])('%s: recognised', (_n, source) => {
    expect(consentPlan(detectPrivacy(site({ ...NEXT, 'app/layout.tsx': source })))).toBe('beside');
  });
  it('a Vue site never gets a React component', async () => {
    const dir = site({ 'package.json': JSON.stringify({ dependencies: { vue: '3', vite: '7' } }), 'index.html': '<html><head></head></html>', ...BANNER,
      'src/App.vue': `<script setup>\nimport { Analytics } from '@vercel/analytics/vue';\nconst consent = read();\nfunction x() { if (!consent) return null; }\n</script>\n<template><Analytics /></template>\n` });
    const before = read(dir, 'src/App.vue');
    await install(dir);
    expect(read(dir, 'src/App.vue')).toBe(before);
    expect(read(dir, 'index.html')).toContain('data-consent="external"');
  });
});

describe('private pages', () => {
  const gated = (list: string) => ({ ...NEXT, 'app/layout.tsx': layout('<Analytics beforeSend={f} />', '  if (!useConsent()) return null;\n', `import { f } from './rules';\n`), 'app/rules.ts': list });
  it('a list with /* in it is read, whatever comments follow', () => {
    const p = detectPrivacy(site(gated(`const PRIVATE = ['/account/*', '/admin/*'];\n/** Drops private pages. */\nexport const f = (e) => (PRIVATE.some((x) => e.url.includes(x)) ? null : e);\n`)));
    expect(p.excluded?.paths).toEqual(['/account/*', '/admin/*']);
  });
  it('what cannot be carried over is named, and the rest still counts', async () => {
    const dir = site(gated(`const PRIVATE_PATHS = ['/account', '/order/[id]', ...MORE];\nexport const f = (e) => e;\n`));
    expect(detectPrivacy(dir).excluded).toMatchObject({ paths: ['/account'], missed: ['/order/[id]', '...MORE'] });
    expect((await install(dir)).text).toContain('/order/[id]');
  });
  it('a filter HereWide cannot read is said, not passed over', async () => {
    const dir = site(gated(`export const f = (e) => (/admin/.test(e.url) ? null : e);\n`));
    expect((await install(dir)).text).toMatch(/beforeSend.*private pages/);
  });
  it('--consent none is about consent only: private pages stay excluded', async () => {
    const dir = site(gated(`const PRIVATE = ['/account'];\nexport const f = (e) => e;\n`));
    await install(dir, { consent: 'none' });
    expect(read(dir, 'app/layout.tsx')).toContain('data-exclude="/account,/account/*"');
  });
  it('private pages: the install says honestly that a plain tag is still downloaded there, and what avoids it', async () => {
    const dir = site(gated(`const PRIVATE = ['/account'];\nexport const f = (e) => e;\n`));
    const r = await install(dir, { consent: 'none' });
    expect(r.text).toContain('a plain script tag is still downloaded');
  });
  it('a consent control after thousands of other files is still found', () => {
    const files: Record<string, string> = { 'index.html': '<html><head></head></html>', 'src/cookie-banner.js': "document.cookie = 'cookies=1'; // analytics" };
    for (let i = 0; i < 8100; i++) files[`public/img/${i}.txt`] = '';
    expect(consentPlan(detectPrivacy(site(files)))).toBe('external');
  }, 60_000);
});

describe('the policy edit never breaks the file it edits', () => {
  const edit = (text: string, file = 'next.config.js') => { const r = cspEdits(site({ [file]: text }), ORIGIN); return { text: r.writes[0]?.content ?? text, left: r.left }; };
  it('an expression in the policy is stepped over (the example in the Next.js documentation)', () => {
    const { text } = edit("// Content-Security-Policy\nconst csp = `\n  script-src 'self' 'nonce-${nonce}' ${isDev ? \"'unsafe-eval'\" : ''};\n  connect-src 'self';\n`;\n");
    expect(text).toContain("script-src 'self' 'nonce-${nonce}' https://hw.example ${isDev ? \"'unsafe-eval'\" : ''};");
    expect(text).toContain("connect-src 'self' https://hw.example;");
  });
  it('escaped quotes are left to the owner', () => {
    const source = "const v = { 'Content-Security-Policy': 'script-src \\'self\\'; connect-src \\'self\\'' };\n";
    const r = edit(source);
    expect(r.text).toBe(source);
    expect(r.left).toHaveLength(2);
  });
  it('a comment is not the policy', () => {
    const { text } = edit("// Content-Security-Policy: script-src is strict here\nconst v = \"script-src 'self'; connect-src 'self'\";\n");
    expect(text.split('\n')[0]).toBe('// Content-Security-Policy: script-src is strict here');
    expect(text).toContain("\"script-src 'self' https://hw.example; connect-src 'self' https://hw.example\"");
  });
  it('what the next directive allows does not count for this one', () => {
    const d = site({ 'next.config.js': `const csp = [ // Content-Security-Policy\n  "script-src 'self'",\n  "img-src 'self' data: https:",\n  "connect-src *",\n];\n` });
    expect(cspFindings(d, ORIGIN).map((f) => f.directive)).toEqual(['script-src']);
  });
  it('removal takes the address out even when the owner has changed the file since, and nothing else', async () => {
    const policy = `[[headers]]\n  for = "/*"\n  [headers.values]\n    Content-Security-Policy = "script-src 'self'; connect-src 'self'"\n`;
    const dir = site({ 'index.html': '<html><head></head></html>', 'netlify.toml': policy });
    await install(dir, { allowCsp: true });
    expect(read(dir, 'netlify.toml')).toContain(`script-src 'self' ${ORIGIN}; connect-src 'self' ${ORIGIN}`);
    writeFileSync(join(dir, 'netlify.toml'), `${read(dir, 'netlify.toml')}    X-Frame-Options = "DENY"\n`);
    await remove(dir);
    expect(read(dir, 'netlify.toml')).toBe(`${policy}    X-Frame-Options = "DENY"\n`);
  });
  it('a file whose change could not be undone is left to the owner', async () => {
    const policy = "/*\n  Content-Security-Policy: script-src 'self'; connect-src 'self'\n";
    const dir = site({ 'index.html': '<html><head></head></html>', _headers: policy });
    const { text } = await install(dir, { allowCsp: true });
    expect(read(dir, '_headers')).toBe(policy);
    expect(text).toContain('_headers:2  add https://hw.example to script-src');
  });
});

describe('what it writes, and where', () => {
  it('nothing is written through a link that leads outside the project', async () => {
    const outside = site({ 'layout.tsx': layout('') });
    const dir = site(NEXT);
    symlinkSync(outside, join(dir, 'app'), 'junction');
    const before = read(outside, 'layout.tsx');
    const { text } = await install(dir);
    expect(read(outside, 'layout.tsx')).toBe(before);
    expect(text).toContain('outside this folder');
  });
  it('an address that is more than an address is refused before it reaches a file', async () => {
    const dir = site({ 'index.html': '<html><head></head></html>' });
    const { code } = await install(dir, { origin: `https://hw.example/"onload="alert(1)` });
    expect(code).toBe(2);
    expect(read(dir, 'index.html')).toBe('<html><head></head></html>');
  });
  it('hostile files do not hold the command up', () => {
    const dir = site({ ...NEXT, 'app/a.js': '/*'.repeat(150_000), 'app/b.js': 'import{'.repeat(50_000), 'app/c.js': '`'.repeat(99_999), 'app/layout.tsx': layout('{consent && <Analytics />}', '', `import './d';\nimport { f } from './d';\n`), 'app/d.js': 'var a '.repeat(60_000) });
    const t = performance.now();
    detectPrivacy(dir);
    expect(performance.now() - t).toBeLessThan(3_000);
  }, 120_000);
});

describe('WebMCP measurement on a site with a consent control', () => {
  it('its line waits too', async () => {
    const dir = site({ 'index.html': '<html><head><script src="https://consent.cookiebot.com/uc.js"></script></head><body><script>navigator.modelContext.registerTool({});</script></body></html>' });
    await install(dir, { products: ['measurement', 'mcp'] });
    expect(read(dir, 'index.html')).toMatch(/actfor-webmcp\.js" data-project="pk_b+" data-consent="external"/);
  });
});
