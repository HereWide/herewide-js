/**
 * DNS rebinding (found by the official MCP conformance suite, 21 December 2026): a page on another name, pointed at a server on this computer, must not be
 * able to call its actions. `hosts` refuses every other name; without it, in development, a browser request is answered only for this computer's names.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createActions } from '../../src/actions/index';

const env = process.env.NODE_ENV;
afterEach(() => { process.env.NODE_ENV = env; });
function route(o: { hosts?: string[] } = {}) {
  const a = createActions({ standalone: true });
  a.define({ name: 'send_enquiry', description: 'Ask a question', risk: 'write', access: 'public', input: { message: { type: 'string' } }, run: async () => ({ reference: 'Q-1' }) });
  const { handler } = a.http('/api/actions', o);
  return (host: string, origin?: string) => handler(new Request(`http://${host}/api/actions/send_enquiry`, { method: 'POST', headers: { host, 'content-type': 'application/json', 'idempotency-key': 'enq-7f3a9c1e2b64d', ...(origin ? { origin } : {}) }, body: '{"message":"hello"}' })).then((r) => r.status);
}

describe('another name pointed at this server', () => {
  it('a request turned away for its name leaves one line in the log that names it, once for each name', async () => {
    // A 421 with nothing anywhere left a developer whose proxy passed another name on with no way to find out why (25 December 2026).
    const lines: string[] = [];
    const a = createActions({ standalone: true, onError: (e: unknown) => { lines.push(e instanceof Error ? e.message : String(e)); } });
    a.define({ name: 'send_enquiry', description: 'Ask a question', risk: 'write', access: 'public', input: { message: { type: 'string' } }, run: async () => ({ reference: 'Q-1' }) });
    const { handler } = a.http('/api/actions', { hosts: ['shop.example'] });
    const ask = (host: string) => handler(new Request(`http://${host}/api/actions`, { headers: { host } })).then((r) => r.status);
    expect([await ask('proxy.example:8080'), await ask('proxy.example:8080'), await ask('shop.example')]).toEqual([421, 421, 200]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/A request came for "proxy\.example:8080", which is not one of this website's names \(shop\.example\): it was answered 421\..*SITE_HOSTS/);
    expect(await ask(`${'x'.repeat(500)}.example`)).toBe(421);
    expect(lines).toHaveLength(2); expect(lines[1]!.length).toBeLessThan(400);
  });
  it('with hosts: any other name is refused, and a name without a port is that name on any port', async () => {
    const call = route({ hosts: ['shop.example', 'localhost'] });
    expect(await call('shop.example')).toBe(200);
    expect(await call('localhost:3000', 'http://localhost:3000')).toBe(200);
    expect(await call('evil.example:5173', 'http://evil.example:5173')).toBe(421);
    expect(await call('evil.example')).toBe(421);
  });
  it('without hosts, in development: a browser page on another name is refused; this computer, and requests that are not from a browser, are answered', async () => {
    process.env.NODE_ENV = 'development';
    const call = route();
    expect(await call('evil.example:3000', 'http://evil.example:3000')).toBe(421);
    expect(await call('localhost:3000', 'http://localhost:3000')).toBe(200);
    expect(await call('shop.localhost:3000', 'http://shop.localhost:3000')).toBe(200);
    expect(await call('127.0.0.1:3000', 'http://127.0.0.1:3000')).toBe(200);
    expect(await call('evil.example:3000')).toBe(200); // curl, a server, a test: not a page in a browser
  });
  it('without hosts, in production: every name is answered, as before (a site\'s own pages must keep working); give hosts there', async () => {
    process.env.NODE_ENV = 'production';
    expect(await route()('shop.example', 'http://shop.example')).toBe(200);
  });
});
