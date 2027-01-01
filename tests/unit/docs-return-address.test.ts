/**
 * The lines frameworks.md gives a sign-in page for sending the customer on afterwards, taken out of the document and run. Two earlier forms of them were
 * wrong, each found by somebody who followed them: the first let `/.//evil.example` through (a coding assistant, 25 December 2026); the second
 * threw on `//`, which ends a sign-in in an error, and sent a customer on `www.` to the website's first name, where their sign-in cookie is not
 * (the twenty-second independent reader, 27 December 2026, whose list of addresses this is).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = readFileSync(['packages/cli/repo/docs', 'docs'].map((x) => join(import.meta.dirname, '../..', x, 'frameworks.md')).find((x) => existsSync(x))!, 'utf8');
const source = /function backTo\(next, host\) \{[\s\S]*?\n {2}\}/.exec(page)?.[0] ?? '';
// eslint-disable-next-line no-new-func -- runs the document's own lines, to see what they do
const backTo = new Function(`${source}\nreturn backTo;`)() as (next: unknown, host: string) => string;

const HOST = 'shop.example';
/** Where a browser on the sign-in page ends up when it is sent to `to`. */
const lands = (to: string) => new URL(to, `https://${HOST}/login`);
const AWAY: unknown[] = ['//evil.example', '/\\evil.example', '\\\\evil.example', '/\t/evil.example', '/%09/evil.example', '/.//evil.example', '/x/..//evil.example', 'https:evil.example', 'https:/evil.example', 'https:\\\\evil.example',
  'https://shop.example@evil.example', 'https://shop.example.evil.example', 'javascript:alert(1)', 'data:text/html,x', 'blob:https://shop.example/x', 'https://shop.example:444/', '/ok\r\nLocation: https://evil.example', '///evil.example',
  '////evil.example', ' //evil.example', '\u0000//evil.example', 'https://shop\u3002example/', '', undefined, null, 'http://[', '//', 'https://', 'https://%zz/', ['/a', '//evil.example'], 42, {}];

describe('the lines for the way back after a sign-in', () => {
  it('are in the document', () => { expect(source).toContain('function backTo(next, host)'); });

  it('never send a customer off the website, and never throw, whatever comes as the address', () => {
    for (const next of AWAY) {
      let to = ''; expect(() => { to = backTo(next, HOST); }, JSON.stringify(next)).not.toThrow();
      expect(to.startsWith('/') && !to.startsWith('//') && !to.startsWith('/\\'), `${JSON.stringify(next)} gave ${JSON.stringify(to)}`).toBe(true);
      expect(lands(to).host, `${JSON.stringify(next)} gave ${JSON.stringify(to)}`).toBe(HOST);
      expect(/[\r\n]/.test(to), JSON.stringify(next)).toBe(false);
    }
  });

  it('send the customer on to a place on the website, with what was asked of it', () => {
    expect(backTo('/api/actions/oauth/authorize?client_id=1&state=a%20b', HOST)).toBe('/api/actions/oauth/authorize?client_id=1&state=a%20b');
    expect(backTo('/login?next=/login', HOST)).toBe('/login?next=/login');
    expect(backTo('https://shop.example/account?x=1', HOST)).toBe('/account?x=1');
    expect(backTo('/ok#part', HOST)).toBe('/ok');
  });

  it('keep a customer on the name they signed in on, where their sign-in is, and take another name of the website for somewhere else', () => {
    expect(backTo('/api/actions/oauth/authorize?client_id=1', 'www.shop.example')).toBe('/api/actions/oauth/authorize?client_id=1');
    expect(backTo('https://www.shop.example/account', HOST)).toBe('/');
    // The name as a browser may send it: with capitals, or with the port that is the usual one anyway.
    expect(backTo('/account?x=1', 'Shop.Example')).toBe('/account?x=1');
    expect(backTo('/account', 'shop.example:80')).toBe('/account');
    expect(backTo('https://SHOP.example/account', 'shop.example')).toBe('/account');
    // A development server: the name carries a port.
    expect(backTo('/account', 'localhost:3000')).toBe('/account');
    expect(backTo('http://localhost:3000/account', 'localhost:3000')).toBe('/account');
    expect(backTo('http://localhost:4000/account', 'localhost:3000')).toBe('/');
  });
});
