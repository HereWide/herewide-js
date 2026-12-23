import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cspFindings } from '../../src/csp';

const site = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-csp-')); for (const [f, t] of Object.entries(files)) { mkdirSync(join(d, f, '..'), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const ORIGIN = 'https://hw.example';

describe('a Content-Security-Policy the site sets itself is named exactly, never edited', () => {
  it('finds script-src and connect-src in next.config.ts that would block HereWide (as on a pilot site)', () => {
    const d = site({ 'next.config.ts': 'const csp = [\n  "default-src \'self\'",\n  `script-src \'self\' \'unsafe-inline\'`,\n  "connect-src \'self\'",\n].join("; ");\nheaders: [{ key: "Content-Security-Policy", value: csp }]\n' });
    expect(cspFindings(d, ORIGIN)).toEqual([
      { file: 'next.config.ts', line: 3, directive: 'script-src', missing: ORIGIN },
      { file: 'next.config.ts', line: 4, directive: 'connect-src', missing: ORIGIN },
    ]);
  });
  it('says nothing when the origin, a wildcard or https: is already allowed, or there is no policy', () => {
    expect(cspFindings(site({ 'next.config.js': `// Content-Security-Policy\nconst p = "script-src 'self' ${ORIGIN}; connect-src 'self' ${ORIGIN}"` }), ORIGIN)).toEqual([]);
    expect(cspFindings(site({ 'vercel.json': `{"headers":[{"key":"Content-Security-Policy","value":"default-src 'self' https:; "}]}` }), ORIGIN)).toEqual([]);
    expect(cspFindings(site({ 'next.config.js': 'module.exports = {}' }), ORIGIN)).toEqual([]);
  });
  it('falls back to default-src when script-src is not set, and reads an HTML meta policy', () => {
    const d = site({ 'index.html': `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">` });
    expect(cspFindings(d, ORIGIN).map((f) => f.directive)).toEqual(['default-src']);
  });
});
