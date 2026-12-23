/**
 * Cold-start helpers (10 December 2026): `add commerce --sample` writes a working sample catalogue that the generated handler reports as sample data,
 * and `doctor --commerce --wait-seconds` keeps trying until the site answers. Status: locally tested on fixture projects.
 */
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { addCommerce } from '../../src/commerce';
import { doctorCommerceWait } from '../../src/commerce-doctor';
import { LOCAL_ORIGIN } from '../../src/origin';

const made: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'actfor-quick-'));
  made.push(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { express: '4' } }));
  writeFileSync(join(dir, 'server.js'), "const express = require('express'); const app = express(); app.listen(3000);\n");
  return dir;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const O = LOCAL_ORIGIN;

describe('add commerce --sample', () => {
  it('writes a sample store the handler reports as sample data, and a plain run still writes TODOs', async () => {
    const dir = tmp();
    const r = addCommerce({ dir, origin: O, remove: false, dryRun: false, sample: true, adapter: 'http' });
    expect(r.code).toBe(0);
    const store = readFileSync(join(dir, 'actfor/merchant-store.js'), 'utf8');
    expect(store).toContain('sample: true');
    expect(store).toContain('Sample product (sandbox)');
    expect(r.lines.join('\n')).toContain('SAMPLE catalogue');

    const secret = 'unit-test-secret-0123456789abcdef';
    process.env.HEREWIDE_COMMERCE_MERCHANT_SECRET = secret;
    const { handleContract } = createRequire(import.meta.url)(join(dir, 'actfor/merchant-contract.js')) as { handleContract: (m: string, p: string, h: Record<string, string>, raw: Buffer) => Promise<{ status: number; body: Record<string, unknown> }> };
    const sign = (method: string, path: string, body: string) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = 'q'.repeat(22);
      const canonical = `actfor-merchant-v1\n${ts}\n${nonce}\n${method}\n${path}\n${createHash('sha256').update(body, 'utf8').digest('hex')}`;
      return { 'actfor-timestamp': ts, 'actfor-nonce': nonce, 'actfor-signature': `v1=${createHmac('sha256', secret).update(canonical).digest('hex')}`, 'actfor-merchant': 'x' };
    };
    const p = '/actfor-merchant/v1/health';
    const health = await handleContract('GET', p, sign('GET', p, ''), Buffer.alloc(0));
    expect(health.status).toBe(200);
    expect(health.body.sample).toBe(true);
    expect(health.body.mapped).toBe(true);

    const plain = tmp();
    addCommerce({ dir: plain, origin: O, remove: false, dryRun: false, adapter: 'http' });
    expect(readFileSync(join(plain, 'actfor/merchant-store.js'), 'utf8')).not.toContain('sample: true');
  });

  it('refuses --sample in a folder without a Node server instead of a verify run that can never pass', () => {
    const empty = tmp();
    const r = addCommerce({ dir: empty, origin: O, remove: false, dryRun: false, sample: true });
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/--sample needs this project's own Node server/);
    expect(r.lines.join('\n')).toMatch(/Nothing was written/);
  });
});

describe('doctor --commerce --wait-seconds', () => {
  it('retries until the site answers, prints progress, and stops at the limit', async () => {
    const dir = tmp();
    mkdirSync(dir, { recursive: true });
    const lines: string[] = [];
    let calls = 0;
    let now = Date.now();
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1500));
    const code = await doctorCommerceWait({ dir, origin: O, merchant: 'nope', fetchImpl: (async () => { calls++; return new Response('{}', { status: 404 }); }) as typeof fetch }, 10, (l) => lines.push(l), async () => { /* no real waiting */ });
    spy.mockRestore();
    expect(code).toBe(1);
    expect(lines.some((l) => l.startsWith('waiting'))).toBe(true);
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(lines.join('\n')).toContain('FAIL  Sandbox commerce is not ready');
    const once: string[] = [];
    expect(await doctorCommerceWait({ dir, origin: O, merchant: 'nope', fetchImpl: (async () => new Response('{}', { status: 404 })) as typeof fetch }, 0, (l) => once.push(l))).toBe(1);
    expect(once.some((l) => l.startsWith('waiting'))).toBe(false);
  });
});
