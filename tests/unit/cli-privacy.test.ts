/**
 * `herewide install` on sites that already have analytics, a consent control, private pages or a Content-Security-Policy: it follows what is there.
 * The fixtures are deliberately unlike each other (names, frameworks, ways of gating), because the rules must hold for any site.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { consentPlan, detectPrivacy } from '../../src/privacy';
import { installSite, removeSite } from '../../src/site-install';

const KEY = `pk_${'b'.repeat(24)}`;
const ORIGIN = 'https://hw.example';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'hw-privacy-'));
  dirs.push(dir);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  return dir;
}
function all(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const go = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) go(p); else out[relative(dir, p).split('\\').join('/')] = readFileSync(p, 'latin1'); } };
  go(dir);
  return out;
}
async function install(dir: string, more: Partial<Parameters<typeof installSite>[0]> = {}) {
  const lines: string[] = [];
  const code = await installSite({ dir, origin: ORIGIN, projectKey: KEY, products: ['measurement'], dryRun: false, verify: false, out: (l) => lines.push(l), ...more });
  return { code, text: lines.join('\n') };
}
const remove = (dir: string) => removeSite({ dir, origin: ORIGIN, dryRun: false, offline: true, out: () => {} });

const NEXT_LAYOUT = `import type { ReactNode } from 'react';\nimport { Tracking } from '@/widgets/tracking';\n\nexport default function Layout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}<Tracking /></body>\n    </html>\n  );\n}\n`;
/** Next.js: a gate with unfamiliar names, an early return, a list of private areas two imports away, and a policy in the config. */
const gatedNext = (nl = '\n'): Record<string, string> => Object.fromEntries(Object.entries({
  'package.json': JSON.stringify({ dependencies: { next: '16.0.0', '@vercel/analytics': '2.0.0' } }),
  'tsconfig.json': '{}',
  'app/layout.tsx': NEXT_LAYOUT,
  'src/widgets/tracking.tsx': `'use client';\nimport { Analytics as VA } from '@vercel/analytics/react';\nimport {\n  useChoice,\n} from '@/state/cookie-choice';\nimport { scrub } from '../rules/scrub';\n\n// <VA /> is only here when the visitor said yes\nexport function Tracking() {\n  const choice = useChoice();\n  if (choice !== 'yes') return null;\n  return <VA beforeSend={(e) => (e.url.includes('>') ? null : scrub(e))} debug={false} />;\n}\n`,
  'src/state/cookie-choice.ts': `export function useChoice() { return document.cookie.includes('ck=1') ? 'yes' : 'no'; } // cookie banner\n`,
  'src/rules/scrub.ts': `import { PRIVATE_AREAS } from './areas';\nexport const scrub = (e: { url: string }) => (PRIVATE_AREAS.some((p) => e.url.includes(p)) ? null : e);\n`,
  'src/rules/areas.ts': `/* pages */\nexport const PRIVATE_AREAS: readonly string[] = [\n  '/my', // signed in\n  '/pay/*',\n];\nexport const LINKS = ['/about', '/help'];\n`,
  'next.config.ts': `const csp = [\n  "default-src 'self'",\n  "script-src 'self' 'nonce-abc' https://js.stripe.com",\n  "connect-src 'self' https://*.supabase.co",\n].join('; ');\nexport default { async headers() { return [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }]; } };\n`,
}).map(([k, v]) => [k, v.replace(/\n/g, nl)]));

describe('a site whose analytics waits for consent', () => {
  it('HereWide goes beside it, behind the same rule, off the same pages; nothing goes into the layout', async () => {
    const dir = site(gatedNext());
    const before = all(dir);
    const { code, text } = await install(dir);
    expect(code).toBe(0);
    const after = all(dir);
    expect(after['app/layout.tsx']).toBe(before['app/layout.tsx']);
    const gate = after['src/widgets/tracking.tsx']!;
    expect(gate).toContain('return <>{/* herewide:start */}<HereWideAnalytics />{/* herewide:end */}<VA beforeSend={(e) => (e.url.includes(\'>\') ? null : scrub(e))} debug={false} /></>;');
    expect(gate.indexOf("import { HereWideAnalytics }")).toBeGreaterThan(gate.indexOf("'../rules/scrub'"));
    const own = after['src/widgets/herewide-analytics.tsx']!;
    expect(own).toContain("line.dataset.exclude = '/my,/my/*,/pay/*'");
    expect(own).toContain("line.dataset.consent = 'granted'");
    expect(text).toContain('src/widgets/tracking.tsx');
    expect(text).toContain('nothing loads before a visitor allows analytics');
    // The policy is the owner's: named, not touched.
    expect(after['next.config.ts']).toBe(before['next.config.ts']);
    expect(text).toContain('next.config.ts:3  add https://hw.example to script-src');
    expect(text).toContain('--allow-csp');
  });
  it('installing again changes nothing; a new key changes only HereWide\'s own file', async () => {
    const dir = site(gatedNext());
    await install(dir);
    const once = all(dir);
    expect((await install(dir)).text).toContain('none: already installed');
    expect(all(dir)).toEqual(once);
    await install(dir, { projectKey: `pk_${'c'.repeat(24)}` });
    const changed = Object.entries(all(dir)).filter(([k, v]) => once[k] !== v).map(([k]) => k).sort();
    expect(changed).toEqual(['.herewide/install.json', 'src/widgets/herewide-analytics.tsx']);
  });
  it.each([['\n', 'LF'], ['\r\n', 'CRLF']])('removal restores every file byte for byte, the policy included (%#: %s)', async (nl) => {
    const dir = site(gatedNext(nl));
    const before = all(dir);
    const { text } = await install(dir, { allowCsp: true });
    const csp = all(dir)['next.config.ts']!;
    expect(csp).toContain(`"script-src 'self' 'nonce-abc' https://js.stripe.com https://hw.example"`);
    expect(csp).toContain(`"connect-src 'self' https://*.supabase.co https://hw.example"`);
    expect(csp).toContain(`"default-src 'self'"`);
    expect(text).not.toContain('IMPORTANT');
    await remove(dir);
    expect(all(dir)).toEqual(before);
  });
  it('a dry run writes nothing and shows the exact lines', async () => {
    const dir = site(gatedNext());
    const before = all(dir);
    const { text } = await install(dir, { dryRun: true, allowCsp: true });
    expect(all(dir)).toEqual(before);
    expect(text).toContain('- return <VA');
    expect(text).toContain('+ return <>{/* herewide:start */}');
    expect(text).toContain("+       line.dataset.consent = 'granted';"); // a file it would add is shown in full: nobody agrees to what they cannot see
  });
  it('an earlier line that did not wait for consent is taken out of the layout', async () => {
    const dir = site(gatedNext());
    await install(dir, { consent: 'none' });
    expect(all(dir)['app/layout.tsx']).toContain('herewide.js');
    await install(dir);
    expect(all(dir)['app/layout.tsx']).not.toContain('herewide.js');
  });
  it('recognises a gate written with && in plain JavaScript', () => {
    const dir = site({ 'package.json': JSON.stringify({ dependencies: { vite: '7', react: '19' } }), 'index.html': '<html><head></head></html>',
      'src/App.jsx': `import { GoogleAnalytics } from '@next/third-parties/google';\n// The choice is read from a cookie: since 19 December 2026 a condition counts as consent only when the code shows it is the visitor's choice.\nconst ok = document.cookie.includes('stats=yes');\nexport default function App() { return <main>{ok && <GoogleAnalytics gaId="G-1" />}</main>; }\n` });
    expect(consentPlan(detectPrivacy(dir))).toBe('beside');
  });
});

describe('a consent control with no such place', () => {
  it.each([
    ['a consent product', { 'index.html': '<html><head><script src="https://consent.cookiebot.com/uc.js"></script></head><body></body></html>' }],
    ['a home-made banner', { 'index.html': '<html><head></head><body></body></html>', 'js/cookie-banner.js': "document.cookie = 'cookies=accepted'; // analytics\n" }],
  ])('%s: the line is silent until told, and the person is told how', async (_n, files) => {
    const dir = site(files);
    const { text } = await install(dir);
    expect(all(dir)['index.html']).toContain('data-consent="external"');
    expect(text).toContain("q.push(['consent', { analytics: true }])");
    expect(text).toContain('HereWide measures nobody');
    expect(text).toContain('on every page that opens with a choice already made');
    expect(text).toContain('(window as any).herewide');
  });
  it('analytics that loads for everybody beside a banner is not taken as a rule to follow', () => {
    const dir = site({ 'package.json': JSON.stringify({ dependencies: { next: '16' } }), 'app/layout.tsx': `import { Analytics } from '@vercel/analytics/next';\nexport default function L({ children }) { return <html><body>{children}<Analytics /></body></html>; }\n`, 'lib/cookie-store.ts': `export const read = () => document.cookie; // cookie choice\n` });
    expect(consentPlan(detectPrivacy(dir))).toBe('external');
  });
});

describe('a site without a consent control', () => {
  it.each([
    ['nothing at all', { 'index.html': '<html><head></head><body></body></html>' }],
    ['a sign-up form that asks for consent to its terms', { 'index.html': '<html><head></head><body></body></html>', 'src/account-creation-consent.ts': 'export const consent = { terms: true };\n' }],
    ['ordinary cookies', { 'index.html': '<html><head></head><body></body></html>', 'src/session.js': "document.cookie = 'theme=dark';\n" }],
    ['a list of links named nothing like an exclusion', { 'index.html': '<html><head></head><body></body></html>', 'src/nav.js': "const LINKS = ['/a', '/b'];\n" }],
  ])('%s: the ordinary line, as before', async (_n, files) => {
    const dir = site(files);
    await install(dir);
    const html = all(dir)['index.html']!;
    expect(html).toContain(`<script defer src="${ORIGIN}/herewide.js" data-project="${KEY}"></script>`);
  });
  it('--consent external and none are the owner\'s own decision', async () => {
    const a = site({ 'index.html': '<html><head></head></html>' });
    await install(a, { consent: 'external' });
    expect(all(a)['index.html']).toContain('data-consent="external"');
    const b = site({ 'index.html': '<html><head><script src="https://consent.cookiebot.com/uc.js"></script></head></html>' });
    await install(b, { consent: 'none' });
    expect(all(b)['index.html']).not.toContain('data-consent');
  });
});

describe('the policy edit', () => {
  it('leaves a policy without its own script-src, or with none, to the owner', async () => {
    const dir = site({ 'index.html': '<html><head></head></html>', '_headers': "/*\n  Content-Security-Policy: default-src 'self'; connect-src 'none'\n" });
    const before = all(dir)['_headers'];
    const { text } = await install(dir, { allowCsp: true });
    expect(all(dir)['_headers']).toBe(before);
    expect(text).toContain('IMPORTANT');
  });
  it('never offers --allow-csp for a policy it cannot change (a _headers file): it says to edit that file by hand', async () => {
    const dir = site({ 'index.html': '<html><head></head></html>', '_headers': "/*\n  Content-Security-Policy: default-src 'self'; script-src 'self'; connect-src 'self'\n" });
    const { text } = await install(dir, {});
    expect(text).toContain('IMPORTANT');
    expect(text).not.toContain('run the same command again with --allow-csp');
    expect(text).toContain('_headers: add it there yourself; --allow-csp does not change that file.');
  });
});
