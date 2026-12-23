/**
 * `actfor install` / `actfor doctor`: the script goes into the right file for Next.js App Router, Pages Router and plain HTML, between
 * markers; running it again is a no-op; a new key replaces the old one; --remove restores the file exactly; nothing else is touched;
 * the doctor reports reachability, the project's domain rule and a site's Content-Security-Policy without changing anything.
 */
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { applyInstall, doctor, stripInstall, waitForNewEvent } from '../../src/install';
import { run } from '../../src/main';
import { LOCAL_ORIGIN } from '../../src/origin';

const made: string[] = [];
const tmp = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'actfor-cli-install-'));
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
const KEY = 'pk_' + 'a'.repeat(24);
const KEY2 = 'pk_' + 'b'.repeat(24);
const ORIGIN = LOCAL_ORIGIN;

const LAYOUT = `import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Hire' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
`;
const HTML = '<!doctype html>\n<html>\n  <head>\n    <title>Shop</title>\n  </head>\n  <body></body>\n</html>\n';

describe('a tag that shares its line', () => {
  const o = { origin: ORIGIN, projectKey: KEY };
  it.each([['next-app', 'export default function L({ children }) {\n  return <html><body>{children}</body></html>;\n}\n'], ['html', '<!doctype html><html><head><title>x</title></head><body></body></html>\n']] as const)('%s: the script goes in on that line, once, and comes out exactly', (kind, source) => {
    const put = applyInstall(source, kind, o)!;
    expect(put.split('\n').find((l) => l.includes('herewide:start'))).toContain('herewide:end');
    expect(put).not.toMatch(/^(<!--|\{\/\*)/m); // nothing at the start of a line where the code is indented
    expect(applyInstall(put, kind, o)).toBe(put);
    expect(stripInstall(put)).toBe(source);
  });
});

describe('actfor install', () => {
  it('adds next/script to an App Router layout, is idempotent, swaps keys and removes cleanly', async () => {
    const dir = tmp({ 'app/layout.tsx': LAYOUT });
    const first = await cli(['install', '--project-key', KEY, '--dir', dir]);
    expect(first.code).toBe(0);
    expect(first.text).toContain('updated app/layout.tsx (Next.js (App Router))');
    const once = readFileSync(join(dir, 'app/layout.tsx'), 'utf8');
    expect(once).toContain(`import Script from 'next/script'; // herewide:import`);
    // The version comes from the build environment (HEREWIDE_RELEASE, or the commit on Vercel, Render or Netlify), read on the server.
    expect(once).toContain(`<Script src="${ORIGIN}/herewide.js" data-project="${KEY}" data-release={process.env.HEREWIDE_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || process.env.RENDER_GIT_COMMIT || process.env.COMMIT_REF || undefined}`);
    expect(once).toContain('strategy="afterInteractive" />');
    expect(once.indexOf('herewide:start')).toBeLessThan(once.indexOf('</body>'));
    expect((await cli(['install', '--project-key', KEY, '--dir', dir])).text).toContain('already installed');
    await cli(['install', '--project-key', KEY2, '--dir', dir]);
    const swapped = readFileSync(join(dir, 'app/layout.tsx'), 'utf8');
    expect(swapped).toContain(KEY2);
    expect(swapped).not.toContain(KEY);
    expect(swapped.match(/herewide:start/g)).toHaveLength(1);
    expect((await cli(['install', '--remove', '--dir', dir])).code).toBe(0);
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toBe(LAYOUT);
  });

  it('handles plain HTML (Vite, static sites) and the Pages Router, and keeps an existing next/script import', () => {
    const html = applyInstall(HTML, 'html', { projectKey: KEY, origin: ORIGIN, consent: 'external' })!;
    expect(html).toContain(`<script defer src="${ORIGIN}/herewide.js" data-project="${KEY}" data-consent="external"></script>`);
    expect(html.indexOf('herewide.js')).toBeLessThan(html.indexOf('</head>'));
    expect(stripInstall(html)).toBe(HTML);
    const doc = `import { Html, Head, Main, NextScript } from 'next/document';\nexport default function D() {\n  return (<Html><Head>\n  </Head><body><Main /><NextScript /></body></Html>);\n}\n`;
    const pages = applyInstall(doc, 'next-pages', { projectKey: KEY, origin: ORIGIN })!;
    expect(pages).toContain('{/* herewide:start */}');
    expect(stripInstall(pages)).toBe(doc);
    const withImport = `import Script from 'next/script';\n${LAYOUT}`;
    expect(applyInstall(withImport, 'next-app', { projectKey: KEY, origin: ORIGIN })!.match(/from 'next\/script'/g)).toHaveLength(1);
    expect(applyInstall('<div/>', 'html', { projectKey: KEY, origin: ORIGIN })).toBeNull();
  });

  it('refuses a bad key or origin, and prints the snippet when it cannot find the file', async () => {
    expect((await cli(['install', '--project-key', 'sk_live_x', '--dir', tmp({ 'index.html': HTML })])).code).toBe(2);
    expect((await cli(['install', '--project-key', KEY, '--origin', 'javascript:alert(1)', '--dir', tmp({})])).code).toBe(2);
    const none = await cli(['install', '--project-key', KEY, '--dir', tmp({ 'README.md': '#' })]);
    expect(none.code).toBe(1);
    expect(none.text).toContain(`data-project="${KEY}"`);
  });
});

describe('actfor doctor', () => {
  const fake = (routes: Record<string, { status?: number; type?: string; body?: string; headers?: Record<string, string> }>): typeof fetch =>
    (async (url: string | URL) => {
      const r = routes[String(url)];
      if (!r) throw new Error('unreachable');
      return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/html', ...(r.headers ?? {}) } });
    }) as typeof fetch;

  it('reports a working install, a domain the project refuses, and a CSP that blocks the script', async () => {
    const dir = tmp({ 'index.html': applyInstall(HTML, 'html', { projectKey: KEY, origin: ORIGIN })! });
    const ok = await doctor({ dir, origin: ORIGIN, siteUrl: 'https://shop.example/', fetcher: fake({
      [`${ORIGIN}/herewide.js`]: { type: 'application/javascript' },
      [`${ORIGIN}/v1/collect/config?key=${KEY}`]: { type: 'application/json', body: JSON.stringify({ analytics: true, speed: { enabled: false }, consent: { enabled: true } }) },
      'https://shop.example/': { body: `<script data-project="${KEY}"></script>`, headers: { 'content-security-policy': "default-src 'self'; script-src 'self'" } },
    }) });
    expect(ok.filter((c) => c.level === 'fail').map((c) => c.message)).toEqual([
      `Content-Security-Policy blocks the script: add ${ORIGIN} to script-src`,
      `Content-Security-Policy blocks events: add ${ORIGIN} to connect-src`,
    ]);
    expect(ok.find((c) => c.message.includes('products on'))?.message).toContain('Web Analytics, Consent');

    const refused = await doctor({ dir, origin: ORIGIN, siteUrl: 'https://other.example/', fetcher: fake({
      [`${ORIGIN}/herewide.js`]: { type: 'application/javascript' },
      [`${ORIGIN}/v1/collect/config?key=${KEY}`]: { status: 404 },
      'https://other.example/': { body: 'no script' },
    }) });
    expect(refused.filter((c) => c.level === 'fail').map((c) => c.message)).toEqual([
      "The project does not exist, or does not allow https://other.example: check the key, and add other.example to the project's domains (Settings)",
      'https://other.example/ does not include the script yet (deployed? rendered on this page?)',
    ]);

    // Straight after installing nobody has published yet: the next step in words, not a failure.
    const pages = { [`${ORIGIN}/herewide.js`]: { type: 'application/javascript' }, [`${ORIGIN}/v1/collect/config?key=${KEY}`]: { type: 'application/json', body: JSON.stringify({ analytics: true }) } };
    const published = await doctor({ dir, origin: ORIGIN, siteUrl: 'https://shop.example/', justInstalled: true, fetcher: fake({ ...pages, 'https://shop.example/': { body: 'the site as it was' } }) });
    expect(published.filter((c) => c.level === 'fail')).toEqual([]);
    expect(published.map((c) => c.message)).toContain('https://shop.example/ does not have the line yet: publish your site, then open any page');
    const away = await doctor({ dir, origin: ORIGIN, siteUrl: 'https://shop.example/', justInstalled: true, fetcher: (async (u: string) => { if (u.startsWith('https://shop.example')) throw new TypeError('fetch failed'); return fake(pages)(u); }) as typeof fetch });
    expect(away.filter((c) => c.level === 'fail')).toEqual([]);
    expect(away.map((c) => c.message)).toContain('https://shop.example/ is not running yet: start or publish it, then open any page');
  });
});

describe('actfor doctor --wait', () => {
  const clock = () => { let t = Date.parse('2026-12-10T12:00:00Z'); return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('waits for an event newer than the start, ignoring older ones', async () => {
    const c = clock();
    let polls = 0;
    const fetcher = (async () => {
      polls += 1;
      // First two polls: only an event from an hour ago. Third: a page view that arrived just now.
      const at = polls < 3 ? '2026-12-10T11:00:00Z' : new Date(c.now()).toISOString();
      return reply({ data: { web_analytics: { last_hour: polls, last_at: at }, activity: {} } });
    }) as typeof fetch;
    const r = await waitForNewEvent({ origin: 'http://x', projectKey: 'pk_' + 'a'.repeat(24), apiKey: 'k', fetcher, now: c.now, sleep: c.sleep });
    expect(r).toMatchObject({ arrived: true, product: 'Web Analytics', afterSeconds: 6 });
    expect(polls).toBe(3);
  });

  it('reports an MCP tool call, gives up at the time limit, and names a key without permission', async () => {
    const c = clock();
    const mcp = (async () => reply({ data: { web_analytics: { last_hour: 0, last_at: null }, activity: { mcp: { last_hour: 1, last_at: new Date(c.now()).toISOString() } } } })) as typeof fetch;
    expect(await waitForNewEvent({ origin: 'http://x', projectKey: 'pk_x', apiKey: 'k', fetcher: mcp, now: c.now, sleep: c.sleep })).toMatchObject({ arrived: true, product: 'mcp' });
    const c2 = clock();
    const none = (async () => reply({ data: { web_analytics: { last_hour: 0, last_at: null }, activity: {} } })) as typeof fetch;
    const r = await waitForNewEvent({ origin: 'http://x', projectKey: 'pk_x', apiKey: 'k', seconds: 30, fetcher: none, now: c2.now, sleep: c2.sleep });
    expect(r.arrived).toBe(false);
    expect(r.afterSeconds).toBeLessThanOrEqual(30);
    const denied = (async () => reply({}, 403)) as typeof fetch;
    expect((await waitForNewEvent({ origin: 'http://x', projectKey: 'pk_x', apiKey: 'k', fetcher: denied, now: c.now, sleep: c.sleep })).error).toContain('cannot read this project');
  });
});

describe('a site made of separate pages', () => {
  it('every complete page gets the line once, new pages are noticed, and all of it comes out', async () => {
    const page = (t: string) => HTML.replace('Shop', t);
    const files = { 'index.html': page('Home'), 'about.html': page('About'), 'shop/lamp.html': page('Lamp'), 'parts/header.html': '<nav>No head here</nav>\n', 'node_modules/x/index.html': page('Not ours'), 'dist/index.html': page('Built') };
    const dir = tmp(files);
    const read = (p: string) => readFileSync(join(dir, p), 'utf8');
    const dry = await cli(['install', '--project-key', KEY, '--dir', dir, '--dry-run']);
    expect(dry.text).toContain('would update 2 more pages: about.html, shop/lamp.html');
    expect(read('about.html')).toBe(files['about.html']);
    await cli(['install', '--project-key', KEY, '--dir', dir]);
    for (const p of ['index.html', 'about.html', 'shop/lamp.html']) expect(read(p).match(/data-project=/g), p).toHaveLength(1);
    for (const p of ['parts/header.html', 'node_modules/x/index.html', 'dist/index.html'] as const) expect(read(p), p).toBe(files[p]);
    writeFileSync(join(dir, 'new.html'), page('New'));
    expect((await cli(['install', '--project-key', KEY, '--dir', dir])).text).toContain('updated 1 more page: new.html');
    expect((await cli(['install', '--project-key', KEY, '--dir', dir])).text).toContain('already installed');
    await cli(['install', '--remove', '--dir', dir]);
    for (const p of ['index.html', 'about.html', 'shop/lamp.html'] as const) expect(read(p), p).toBe(files[p]);
  });
});
