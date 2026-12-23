/**
 * visitorFrom (packages/cli/src/actions/visitor.ts): the HereWide visitor id from the hw_vid cookie the website script keeps with data-visitor-cookie,
 * read on the business's own server. What must hold: the id comes back from every usual request shape; anything that is not exactly an id gives null (no
 * cookie, empty, too short or long, other characters, two that disagree); other cookies are never read or returned; it never throws.
 */
import { describe, expect, it } from 'vitest';
import { visitorFrom, VISITOR_COOKIE } from '../../src/actions/index';

const ID = 'Kq3_x-9ZbT0aLmN2pQrS4uVw'; // 24 characters of base64url, as the script makes them

describe('visitorFrom', () => {
  it('reads hw_vid from a Fetch Request, Headers, a Node request and the header itself', () => {
    expect(VISITOR_COOKIE).toBe('hw_vid');
    const header = `theme=dark; hw_vid=${ID}; session=abc.def`;
    expect(visitorFrom(new Request('https://shop.example/enquire', { headers: { cookie: header } }))).toBe(ID);
    expect(visitorFrom(new Headers({ cookie: header }))).toBe(ID);
    expect(visitorFrom({ headers: { cookie: header } })).toBe(ID);
    expect(visitorFrom({ headers: { cookie: [`a=1`, `hw_vid=${ID}`] as unknown as string } })).toBe(ID);
    expect(visitorFrom(header)).toBe(ID);
    expect(visitorFrom(`hw_vid="${ID}"`)).toBe(ID);
  });
  it('null without the cookie, which is how a visitor without analytics consent arrives', () => {
    expect(visitorFrom(new Request('https://shop.example/enquire'))).toBeNull();
    expect(visitorFrom('session=abc')).toBeNull();
    expect(visitorFrom('hw_vid=')).toBeNull();
    expect(visitorFrom(undefined)).toBeNull();
    expect(visitorFrom(null)).toBeNull();
    expect(visitorFrom({ headers: {} })).toBeNull();
  });
  it('null for anything that is not exactly an id: it never passes on what someone put in the cookie', () => {
    for (const v of ['short', 'sam@example.com', `${ID}<script>`, `${ID} ${ID}`, 'a'.repeat(65), '%41%42%43%44%45%46%47%48%49%4A%4B%4C']) {
      expect(visitorFrom(`hw_vid=${v}`), v).toBeNull();
    }
  });
  it('never reads a cookie of another name, however close', () => {
    expect(visitorFrom(`xhw_vid=${ID}; hw_vid_old=${ID}; HW_VID=${ID}`)).toBeNull();
  });
  it('two hw_vid cookies (a parent domain\'s and the site\'s) that disagree: neither is trusted; the same twice is fine', () => {
    expect(visitorFrom(`hw_vid=${ID}; hw_vid=${ID.replace('K', 'L')}`)).toBeNull();
    expect(visitorFrom(`hw_vid=${ID}; hw_vid=${ID}`)).toBe(ID);
  });
  it('never throws, whatever it is given', () => {
    const odd: unknown[] = [42, {}, { headers: null }, { headers: { get: () => { throw new Error('boom'); } } }, 'x'.repeat(20_000)];
    for (const v of odd) expect(() => visitorFrom(v as never)).not.toThrow();
    expect(visitorFrom(`hw_vid=${ID}; pad=${'x'.repeat(20_000)}`)).toBeNull(); // an oversized header is not parsed
  });
});
