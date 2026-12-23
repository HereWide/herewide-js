/** Sign-in, account and admin pages are left alone on a site that has no privacy list of its own (packages/cli/src/privacy.ts). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { privatePages } from '../../src/privacy';
import { run } from '../../src/main';

const made: string[] = [];
const site = (...files: string[]) => { const dir = mkdtempSync(join(tmpdir(), 'hw-private-')); made.push(dir); for (const f of files) { const [p, c = 'export default () => null;\n'] = f.split('|') as [string, string?]; mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), c); } return dir; };
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const LAYOUT = 'app/layout.tsx|export default function L({ children }) {\n  return (\n    <html>\n      <body>\n        {children}\n      </body>\n    </html>\n  );\n}\n';
const NEXT = ['package.json|{"dependencies":{"next":"16.0.0","react":"19.0.0"}}', LAYOUT, 'app/page.tsx'];
const cli = async (dir: string, ...more: string[]) => { const lines: string[] = []; const code = await run(['install', '--dir', dir, '--project-key', `pk_${'a'.repeat(24)}`, '--no-verify', ...more], (l) => lines.push(l)); return { code, text: lines.join('\n') }; };

describe('pages that belong to one person', () => {
  it('are found by the address the files give them, through groups and languages, and nothing else is', () => {
    expect(privatePages(site('app/(shop)/lamps/page.tsx', 'app/(me)/account/page.tsx', 'app/[locale]/login/page.tsx', 'app/admin/users/page.tsx', 'app/api/auth/route.ts', 'app/about/page.tsx', 'app/ordering-guide/page.tsx'))).toEqual(['/account', '/admin', '/login']);
    expect(privatePages(site('src/pages/sign-in.tsx', 'src/pages/index.tsx', 'src/pages/pricing.tsx', 'src/pages/my-account.astro'))).toEqual(['/my-account', '/sign-in']);
    expect(privatePages(site('index.html', 'login.html', 'prices.html', 'account/index.html'))).toEqual(['/account', '/login.html']);
    expect(privatePages(site('index.html', 'contact.html'))).toEqual([]);
  });
  it('are left out by install, which says so; the owner can have them measured; remove gives the file back', async () => {
    const dir = site(...NEXT, 'app/account/page.tsx', 'app/login/page.tsx');
    const before = readFileSync(join(dir, 'app/layout.tsx'), 'utf8');
    const r = await cli(dir);
    expect(r.text).toContain('Kept off sign-in, account and admin pages: /account, /login.');
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toContain('data-exclude="/account,/account/*,/login,/login/*"');
    await run(['remove', '--dir', dir], () => undefined);
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toBe(before);
    const all = site(...NEXT, 'app/account/page.tsx');
    expect((await cli(all, '--include-private-pages')).text).not.toContain('Kept off');
    expect(readFileSync(join(all, 'app/layout.tsx'), 'utf8')).not.toContain('data-exclude');
  });
  it('a site with none is installed exactly as before', async () => { const dir = site(...NEXT); await cli(dir); expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).not.toContain('data-exclude'); });
});
