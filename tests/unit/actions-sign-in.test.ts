/**
 * Signing in to a business with an account the customer has elsewhere (sign-in.ts), for two simulated providers with one implementation: "Sign in with ChatGPT"
 * and "Sign in with Claude", as the two companies publish them. Whose account it is, new customers, returning ones, adding a provider, an assistant asking to
 * connect, security notices, and what an attacker, a broken answer or an outage can do: never somebody else's account, never a session that was not asked for.
 *
 * Simulated providers (tests/helpers/identity-provider.ts); locally tested. Neither OpenAI nor Anthropic has taken part.
 */
import { createHash, createHmac, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { chatgpt, claude, createActions, grantKey, memoryStore, nodeRequest, openIdProvider, type SignInEvent, type SignInProfile, type Store } from '../../src/actions/index';
import { IdentityProvider, type Person } from '../helpers/identity-provider';

const ORIGIN = 'https://bikes.example', BASE = '/api/actions';
interface User { id: string; email: string; checked: boolean; closed?: boolean }
type Kind = 'chatgpt' | 'claude';
interface Setup { store?: Store; create?: boolean; off?: Kind[]; users?: User[]; /** HereWide, which is told of every sign-in; without it the shop is on its own. */ herewide?: typeof fetch }

function shop(o: Setup = {}) {
  const users: User[] = o.users ?? [{ id: 'u-ada', email: 'Ada@example.test', checked: true }, { id: 'u-bo', email: 'bo@example.test', checked: true }, { id: 'u-new', email: 'typed@example.test', checked: false }];
  const sessions = new Map<string, { user: string; mark?: string }>(), events: SignInEvent[] = [], errors: string[] = [], made: SignInProfile[] = [], kept: string[] = [];
  const idp = { chatgpt: new IdentityProvider('chatgpt'), claude: new IdentityProvider('claude') };
  for (const k of ['chatgpt', 'claude'] as const) idp[k].redirects.push(`${ORIGIN}${BASE}/sign-in/${k}/callback`);
  const memory = memoryStore(), base = o.store ?? memory;
  const store: Store = { claim: (k, v, s) => { kept.push(k, v); return base.claim(k, v, s); }, swap: (k, f, t, s) => { if (t) kept.push(t); return base.swap(k, f, t, s); } };
  const cookie = (r: Request, n: string) => (r.headers.get('cookie') ?? '').split(';').map((x) => x.trim().split('=')).find(([k]) => k === n)?.[1] ?? '';
  const session = (r: Request) => sessions.get(cookie(r, 'sid'));
  const byId = (id: string) => users.find((u) => u.id === id && !u.closed) ?? null;
  const a = createActions<User>({ ...(o.herewide ? { projectKey: `pk_${'a'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: o.herewide } : { standalone: true }), store, business: { name: 'Loch Bikes' }, onError: (e) => errors.push((e as Error).message), user: (r) => byId(session(r)?.user ?? ''), grants: { audience: `${ORIGIN}${BASE}`, signingKey: grantKey().privateKey, user: byId } });
  a.define({ name: 'my_hires', title: 'See your hires', description: 'Lists your hires.', risk: 'read', access: 'signed-in', input: {}, run: (_i, c) => ({ result: { of: (c.user as User).id } }) });
  const id = (k: Kind) => (o.off?.includes(k) ? { clientId: '' } : { clientId: idp[k].clientId, clientSecret: idp[k].clientSecret });
  const http = a.http(BASE, {
    authorizationServer: { signIn: '/login?next={return}', provenClients: ['chatgpt.com', 'claude.ai'], unsafeClientMetadataFetch: async (u) => Response.json({ client_id: u, client_name: 'Assistant', redirect_uris: [`${new URL(u).origin}/back`] }) },
    signInWith: {
      providers: [chatgpt(id('chatgpt')), claude(id('claude'))], onSignIn: (e) => events.push(e),
      unsafeFetch: (async (u: string, i: RequestInit) => (await idp.chatgpt.answer(u, i as never)) ?? (await idp.claude.answer(u, i as never)) ?? new Response('nobody', { status: 599 })) as typeof fetch,
      accounts: {
        // As careless as a real database: it takes the Turkish dotless i for an i, and finds closed accounts too.
        byEmail: (e) => users.find((u) => u.email.toLowerCase().replace(/ı/g, 'i') === e.toLowerCase().replace(/ı/g, 'i')) ?? null, email: (u) => ({ address: (u as User).email, verified: (u as User).checked }),
        start: (u, mark) => { const sid = `s${randomBytes(6).toString('hex')}`; sessions.set(sid, { user: (u as User).id, mark }); return { 'set-cookie': `sid=${sid}; Path=/; HttpOnly; Secure` }; },
        mark: (r) => session(r)?.mark, end: (r) => { sessions.delete(cookie(r, 'sid')); return { 'set-cookie': 'sid=; Path=/; Max-Age=0' }; },
        ...(o.create ? { terms: '/terms', privacy: '/privacy', create: (p: SignInProfile) => { made.push(p); const u = { id: `u-${users.length + 1}`, email: p.email, checked: true }; users.push(u); return u; } } : {}),
      },
    },
  });
  /** A person's browser. */
  const visitor = (person: Partial<Record<Kind, Person | null>> = {}) => {
    const jar = new Map<string, string>();
    const v = {
      jar, person,
      async go(url: string, form?: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
        const h = new Headers({ 'sec-fetch-site': 'same-origin', ...(form ? { origin: ORIGIN } : {}), ...headers });
        if (jar.size) h.set('cookie', [...jar].map(([k, x]) => `${k}=${x}`).join('; '));
        const r = await http.handler(new Request(new URL(url, ORIGIN), { method: form ? 'POST' : 'GET', headers: h, ...(form ? { body: new URLSearchParams(form) } : {}) }));
        for (const c of r.headers.getSetCookie()) { const [kv, ...at] = c.split(';'), i = kv!.indexOf('='); if (at.some((x) => /max-age=0$/i.test(x))) jar.delete(kv!.slice(0, i)); else jar.set(kv!.slice(0, i), kv!.slice(i + 1)); }
        return r;
      },
      /** To the provider and back: the answer of the callback, and the address it was called with. */
      async trip(k: Kind, from: string): Promise<{ back: string; r: Response }> {
        const to = await v.go(from);
        if (to.status !== 303 || !to.headers.get('location')!.startsWith(idp[k].authorizeUrl)) return { back: '', r: to };
        idp[k].person = person[k] ?? null;
        const back = idp[k].authorize(to.headers.get('location')!);
        return { back, r: await v.go(back) };
      },
      signIn: (k: Kind, ret = '/account') => v.trip(k, `${BASE}/sign-in/${k}?return=${encodeURIComponent(ret)}`),
      usual(user: string) { const sid = `s${randomBytes(6).toString('hex')}`; sessions.set(sid, { user }); jar.set('sid', sid); },
      /** Who the business's pages take this browser for. */
      async who(): Promise<string | null> { const r = await v.go(`${BASE}/my_hires`, undefined); void r; const q = await http.handler(new Request(`${ORIGIN}${BASE}/my_hires`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: [...jar].map(([a_, b]) => `${a_}=${b}`).join('; ') }, body: '{}' })); return q.status === 200 ? ((await q.json()) as { result: { of: string } }).result.of : null; },
    };
    return v;
  };
  const notice = (k: Kind, token: string) => http.handler(new Request(`${ORIGIN}${BASE}/sign-in/${k}/logout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ logout_token: token }) }));
  return { a, http, users, sessions, events, errors, made, kept, idp, visitor, notice };
}
const where = (r: Response) => r.headers.get('location');
const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1] ?? '';
const ADA: Person = { sub: 'person-ada', email: 'ada@example.test', email_verified: true, name: 'Ada', sid: 'sess-1' };

describe.each(['chatgpt', 'claude'] as const)('signing in with %s', (k) => {
  it('takes a customer to the account they have, and knows them again when their address there has changed', async () => {
    const s = shop(), v = s.visitor({ [k]: ADA });
    const { r } = await v.signIn(k, '/account?tab=hires');
    expect([r.status, where(r)]).toEqual([303, '/account?tab=hires']);
    expect(await v.who()).toBe('u-ada');
    expect(s.events.map((e) => [e.provider, e.kind, e.assistant])).toEqual([[k, 'linked', false]]);
    const later = s.visitor({ [k]: { ...ADA, email: 'new-address@example.test' } });
    await later.signIn(k);
    expect(await later.who()).toBe('u-ada');
    expect(s.events.at(-1)!.kind).toBe('returning');
    expect(await s.http.signIns!.list('u-ada')).toMatchObject([{ provider: k }]);
  });

  it('asks the provider in the way it publishes, with nothing that was used before', async () => {
    const s = shop(), v = s.visitor({ [k]: ADA });
    await v.signIn(k); await v.signIn(k);
    const asked = s.idp[k].log.filter((x) => x.what === 'authorize').map((x) => x.params);
    for (const p of ['state', 'nonce', 'code_challenge']) expect(asked[0]!.get(p)).not.toBe(asked[1]!.get(p));
    expect(asked[0]!.get('scope')).toBe('openid profile email');
    expect(asked[0]!.has('oai_connection_id')).toBe(false);
    expect(s.idp[k].log.filter((x) => x.what === 'token')).toHaveLength(2);
  });

  it('does not take an unchecked address for proof: the owner of the account signs in once, and agrees', async () => {
    const s = shop(), v = s.visitor({ [k]: { sub: 'x', email: 'ada@example.test' } });
    v.usual('u-bo'); // somebody is signed in already: that does not count as Ada having signed in
    const { r } = await v.signIn(k);
    const html = await r.text();
    expect(r.status).toBe(200);
    expect(html).toContain('sign in the usual way once');
    expect(await v.who()).toBeNull();
    const next = decodeURIComponent(/href="\/login\?next=([^"]+)"/.exec(html)![1]!);
    // Bo signs in: nothing is added to Bo's account, and the page cannot be used again.
    const wrong = s.visitor({ [k]: { sub: 'y', email: 'ada@example.test' } });
    const other = decodeURIComponent(/href="\/login\?next=([^"]+)"/.exec(await (await wrong.signIn(k)).r.text())![1]!);
    wrong.usual('u-bo');
    expect((await wrong.go(other)).status).toBe(409);
    expect(await s.http.signIns!.list('u-bo')).toEqual([]);
    // Ada does: she sees which account it is, and it takes her own click.
    v.usual('u-ada');
    const page = await (await v.go(next)).text();
    expect(page).toContain('Ada@example.test');
    expect(await s.http.signIns!.list('u-ada')).toEqual([]);
    const form = { pending: field(page, 'pending'), csrf: field(page, 'csrf'), decision: 'yes' };
    expect((await v.go(`${BASE}/sign-in/${k}/link`, { ...form, csrf: 'guess' })).status).toBe(403);
    expect((await v.go(`${BASE}/sign-in/${k}/link`, form, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const done = await v.go(`${BASE}/sign-in/${k}/link`, form);
    expect([done.status, where(done)]).toEqual([303, '/account']);
    expect(await s.http.signIns!.list('u-ada')).toHaveLength(1);
    expect((await v.go(`${BASE}/sign-in/${k}/link`, form)).status).toBe(400);
  });

  it('does not hand over an account that somebody registered with an address they never proved', async () => {
    // The attacker typed the victim's address here before the victim came. Joining them would give the attacker the victim's account.
    const s = shop({ create: true }), v = s.visitor({ [k]: { sub: 'victim', email: 'typed@example.test', email_verified: true } });
    const { r } = await v.signIn(k);
    expect(await r.text()).toContain('sign in the usual way once');
    expect(await v.who()).toBeNull();
    expect(s.made).toEqual([]);
  });

  it('says the same about an unchecked address whether there is an account or not', async () => {
    const s = shop({ create: true });
    const say = async (email: string) => (await (await s.visitor({ [k]: { sub: email, email } }).signIn(k)).r.text()).replace(/pending%3D[A-Za-z0-9_-]+/g, 'P').replace(/nonce[-=]"?[A-Za-z0-9_-]+"?/g, 'N');
    expect(await say('ada@example.test')).toBe(await say('nobody@example.test'));
  });

  it('takes two addresses for one only when they are the same but for A to Z', async () => {
    const s = shop({ users: [{ id: 'u-i', email: 'mike@example.test', checked: true }] }), v = s.visitor({ [k]: { sub: 'z', email: 'mıke@example.test', email_verified: true } });
    expect((await v.signIn(k)).r.status).toBe(403);
    expect(await v.who()).toBeNull();
    const w = s.visitor({ [k]: { sub: 'w', email: 'MIKE@Example.TEST', email_verified: true } });
    await w.signIn(k);
    expect(await w.who()).toBe('u-i');
  });

  it('makes no account unless the business does, and never before the customer has seen the terms and agreed', async () => {
    const person: Person = { sub: 'cy', email: 'cy@example.test', email_verified: true, name: 'Cy <b>' };
    const closed = shop();
    expect((await closed.visitor({ [k]: person }).signIn(k)).r.status).toBe(403);
    const s = shop({ create: true }), v = s.visitor({ [k]: person });
    const page = await (await v.signIn(k)).r.text();
    for (const x of ['href="/terms"', 'href="/privacy"', 'cy@example.test', 'Cy &lt;b&gt;']) expect(page).toContain(x);
    expect(s.made).toEqual([]);
    const form = { pending: field(page, 'pending'), csrf: field(page, 'csrf'), decision: 'yes' };
    expect((await s.visitor().go(`${BASE}/sign-in/${k}/create`, form)).status).toBe(400); // another browser
    const both = await Promise.all([v.go(`${BASE}/sign-in/${k}/create`, form), v.go(`${BASE}/sign-in/${k}/create`, form)]);
    expect(both.map((r) => r.status).sort()).toEqual([303, 400]);
    expect(s.made).toEqual([{ email: 'cy@example.test', name: 'Cy <b>', provider: k }]);
    expect(s.events.at(-1)!.kind).toBe('registered');
    const again = s.visitor({ [k]: person }); await again.signIn(k);
    expect(await again.who()).toBe('u-4');
    // Declined: nothing is made, and the usual sign-in is there.
    const no = s.visitor({ [k]: { ...person, sub: 'dee', email: 'dee@example.test' } }), p2 = await (await no.signIn(k)).r.text();
    expect(where(await no.go(`${BASE}/sign-in/${k}/create`, { pending: field(p2, 'pending'), csrf: field(p2, 'csrf'), decision: 'no' }))).toBe('/login?next=%2Faccount');
    expect(s.made).toHaveLength(1);
    // Registered meanwhile in the usual way: that account is used, no second one is made.
    const mean = s.visitor({ [k]: { ...person, sub: 'eve', email: 'eve@example.test' } }), p3 = await (await mean.signIn(k)).r.text();
    s.users.push({ id: 'u-eve', email: 'eve@example.test', checked: true });
    await mean.go(`${BASE}/sign-in/${k}/create`, { pending: field(p3, 'pending'), csrf: field(p3, 'csrf'), decision: 'yes' });
    expect([await mean.who(), s.made.length]).toEqual(['u-eve', 1]);
  });

  it('finds nobody without an address, and lets no closed account in, new or known', async () => {
    const s = shop({ create: true });
    expect((await s.visitor({ [k]: { sub: 'n' } }).signIn(k)).r.status).toBe(403);
    const v = s.visitor({ [k]: ADA }); await v.signIn(k);
    s.users[0]!.closed = true;
    const w = s.visitor({ [k]: ADA });
    expect((await w.signIn(k)).r.status).toBe(403);
    expect([await w.who(), await v.who()]).toEqual([null, null]);
    s.users[1]!.closed = true;
    expect((await s.visitor({ [k]: { sub: 'b', email: 'bo@example.test', email_verified: true } }).signIn(k)).r.status).toBe(403);
  });

  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, otherEc = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const now = () => Math.floor(Date.now() / 1000);
  it.each<[string, (p: IdentityProvider) => void]>([
    ['from another issuer', (p) => { p.claims = (c) => ({ ...c, iss: 'https://evil.example' }); }],
    ['for another client', (p) => { p.claims = (c) => ({ ...c, aud: 'somebody-else' }); }],
    ['for several, not made for this one', (p) => { p.claims = (c) => ({ ...c, aud: [p.clientId, 'x'], azp: 'x' }); }],
    ['that has expired', (p) => { p.claims = (c) => ({ ...c, iat: now() - 900, exp: now() - 60 }); }],
    ['from the future', (p) => { p.claims = (c) => ({ ...c, iat: now() + 600 }); }],
    ['without a nonce', (p) => { p.claims = ({ nonce: _n, ...c }) => c; }],
    ['with another nonce', (p) => { p.claims = (c) => ({ ...c, nonce: 'another' }); }],
    ['about nobody', (p) => { p.claims = ({ sub: _s, ...c }) => c; }],
    ['with a sub that is no text', (p) => { p.claims = (c) => ({ ...c, sub: { a: 1 } }); }],
    ['without a signature (alg none)', (p) => { p.header = (h) => ({ ...h, alg: 'none' }); }],
    ['signed with the client secret (HS256)', (p) => { p.jwt = (h, c) => { const d = [{ ...h, alg: 'HS256', typ: 'JWT' }, c].map((x) => Buffer.from(JSON.stringify(x)).toString('base64url')).join('.'); return `${d}.${createHmac('sha256', p.clientSecret).update(d).digest('base64url')}`; }; }],
    ['signed with a key it did not publish', (p) => { const j = p.jwt.bind(p); p.jwt = (h, c) => j(h, c, (p.kind === 'chatgpt' ? other : otherEc) as KeyObject); }],
    ['naming a key it did not publish', (p) => { p.header = (h) => ({ ...h, kid: 'unknown' }); }],
    ['that is a security notice', (p) => { p.header = (h) => ({ ...h, typ: 'logout+jwt' }); }],
    ['with an extension nobody here knows', (p) => { p.header = (h) => ({ ...h, crit: ['x'], x: 1 }); }],
  ])('refuses an answer %s', async (_n, change) => {
    const s = shop(), v = s.visitor({ [k]: ADA }); change(s.idp[k]);
    const { r } = await v.signIn(k);
    expect(r.status).toBe(400);
    expect(await v.who()).toBeNull();
    expect(s.sessions.size).toBe(0);
    expect(s.events.map((e) => [e.kind, e.reason])).toEqual([['refused', 'token']]);
    expect(await r.text()).toContain('/login?next=%2Faccount'); // never a dead end
  });

  it('takes an answer once, in the browser that asked, for the provider that was asked', async () => {
    const s = shop(), v = s.visitor({ [k]: ADA }), { back } = await v.signIn(k);
    expect((await v.go(back)).status).toBe(400);
    // An attacker's own unused answer, opened in somebody else's browser: they would be signed in as the attacker.
    const bad = s.visitor({ [k]: ADA }), to = where(await bad.go(`${BASE}/sign-in/${k}`))!;
    s.idp[k].person = ADA;
    const theirs = s.idp[k].authorize(to), victim = s.visitor();
    expect((await victim.go(theirs)).status).toBe(400);
    expect(await victim.who()).toBeNull();
    const elsewhere = k === 'chatgpt' ? 'claude' : 'chatgpt';
    expect((await bad.go(theirs.replace(`/sign-in/${k}/`, `/sign-in/${elsewhere}/`))).status).toBe(400);
    expect((await bad.go(theirs.replace(/state=[^&]+/, 'state=x'))).status).toBe(400);
    // It names who it is from (RFC 9207): another's answer, or one without a name, is not taken.
    for (const f of [(u: string) => u.replace(/iss=[^&]+/, 'iss=https%3A%2F%2Fevil.example'), (u: string) => u.replace(/&iss=[^&]+/, '')]) {
      const w = s.visitor({ [k]: ADA }), t = where(await w.go(`${BASE}/sign-in/${k}`))!; s.idp[k].person = ADA;
      expect((await w.go(f(s.idp[k].authorize(t)))).status).toBe(400);
      expect(await w.who()).toBeNull();
    }
  });

  it('works in two tabs of one browser at once', async () => {
    const s = shop(), v = s.visitor(); s.idp[k].person = ADA;
    const one = s.idp[k].authorize(where(await v.go(`${BASE}/sign-in/${k}?return=/one`))!), two = s.idp[k].authorize(where(await v.go(`${BASE}/sign-in/${k}?return=/two`))!);
    const cookies = new Map(v.jar);
    expect(where(await v.go(one))).toBe('/one');
    for (const [a, b] of cookies) if (!v.jar.has(a)) v.jar.set(a, b);
    expect(where(await v.go(two))).toBe('/two');
  });

  it('sends people only to addresses of this website', async () => {
    const s = shop();
    for (const bad of ['https://evil.example/', '//evil.example', '/\\evil.example', '\\/evil.example', '/\n/evil.example', 'javascript:alert(1)', '']) {
      const v = s.visitor({ [k]: { ...ADA, sid: `s${bad}` } });
      expect(where((await v.signIn(k, bad)).r)).toBe('/');
    }
  });

  it('goes back to the usual sign-in when the customer says no there', async () => {
    const s = shop(), v = s.visitor({ [k]: null }), { r } = await v.signIn(k, '/basket');
    expect(where(r)).toBe('/login?next=%2Fbasket');
    expect(s.events.map((e) => e.reason)).toEqual(['denied']);
  });

  it.each(['discovery', 'jwks', 'token'])('changes nothing while its %s is down, offers the usual sign-in, and works again after', async (what) => {
    const s = shop(), v = s.visitor({ [k]: ADA }); s.idp[k].down.add(what);
    const { r } = await v.signIn(k);
    expect(r.status).toBe(503);
    expect(await r.text()).toContain('Sign in the usual way');
    expect(s.sessions.size).toBe(0);
    v.usual('u-bo'); expect(await v.who()).toBe('u-bo'); // your own sign-in does not depend on it
    s.idp[k].down.clear();
    const w = s.visitor({ [k]: ADA }); await w.signIn(k);
    expect(await w.who()).toBe('u-ada');
  });

  it('adds a provider to the account that is signed in, from a form of this website only', async () => {
    const s = shop(), v = s.visitor({ [k]: { sub: 'private', email: 'home@example.test' } });
    expect(where(await v.go(`${BASE}/sign-in/${k}/add?return=/me`))).toContain('/login?next=');
    v.usual('u-ada');
    const page = await (await v.go(`${BASE}/sign-in/${k}/add?return=/me`)).text();
    expect(page).toContain('Ada@example.test');
    const csrf = field(page, 'csrf'), add = `${BASE}/sign-in/${k}/add?return=/me`;
    expect((await v.go(add, { csrf: 'x', decision: 'yes' })).status).toBe(403);
    const go = await v.go(add, { csrf, decision: 'yes' });
    s.idp[k].person = v.person[k]!;
    const back = s.idp[k].authorize(where(go)!);
    // The browser has been signed in to another account meanwhile: nothing is added to either.
    const sid = v.jar.get('sid')!; v.usual('u-bo');
    const refused = await v.go(back);
    expect([refused.status, await s.http.signIns!.list('u-bo'), await s.http.signIns!.list('u-ada')]).toEqual([403, [], []]);
    v.jar.set('sid', sid);
    const p2 = await (await v.go(add)).text(), go2 = await v.go(add, { csrf: field(p2, 'csrf'), decision: 'yes' });
    expect(where(await v.go(s.idp[k].authorize(where(go2)!)))).toBe('/me');
    const w = s.visitor({ [k]: { sub: 'private' } }); await w.signIn(k);
    expect(await w.who()).toBe('u-ada');
    // Bo cannot take the same person for his account.
    const b = s.visitor({ [k]: { sub: 'private' } }); b.usual('u-bo');
    const p3 = await (await b.go(add)).text(), go3 = await b.go(add, { csrf: field(p3, 'csrf'), decision: 'yes' }); s.idp[k].person = { sub: 'private' };
    expect((await b.go(s.idp[k].authorize(where(go3)!))).status).toBe(409);
  });

  it('is off without a client ID, and nothing else depends on it', async () => {
    const s = shop({ off: [k] }), v = s.visitor({ [k]: ADA });
    expect((await v.go(`${BASE}/sign-in/${k}`)).status).toBe(404);
    expect(await (await v.go(`${BASE}/sign-in`)).text()).not.toContain(k === 'chatgpt' ? 'ChatGPT' : 'Claude');
    expect(s.http.signIns!.providers().find((p) => p.id === k)).toMatchObject({ on: false, callback: `${ORIGIN}${BASE}/sign-in/${k}/callback` });
    expect(s.http.signIns!.providers().find((p) => p.id === k)!.note).toMatch(k === 'chatgpt' ? /OpenAI approves/ : /Anthropic reviews/);
    const other_ = k === 'chatgpt' ? 'claude' : 'chatgpt', w = s.visitor({ [other_]: ADA }); await w.signIn(other_);
    expect(await w.who()).toBe('u-ada');
  });

  it('keeps no address, name or id where your store can read it', async () => {
    const s = shop({ create: true });
    await s.visitor({ [k]: ADA }).signIn(k); await s.visitor({ [k]: { sub: 'cy-sub', email: 'cy@example.test', email_verified: true, name: 'Cyrus' } }).signIn(k);
    expect(s.kept.length).toBeGreaterThan(5);
    for (const x of ['ada@', 'cy@', 'Cyrus', 'person-ada', 'cy-sub', 'u-ada', 'sess-1']) expect(s.kept.join('\n')).not.toContain(x);
    expect(JSON.stringify(s.events)).not.toMatch(/ada|cy/i);
  });

  it('forgets a provider when it is taken off the account, and its sessions end', async () => {
    const s = shop(), v = s.visitor({ [k]: ADA }); await v.signIn(k);
    const own = s.visitor(); own.usual('u-ada');
    expect(await s.http.signIns!.remove('u-ada', k)).toBe(1);
    expect([await v.who(), await own.who(), await s.http.signIns!.list('u-ada')]).toEqual([null, 'u-ada', []]);
  });

  it('counts as an assistant\'s when an assistant asked, acts on its hint once, and still asks what it may do', async () => {
    const s = shop(), v = s.visitor({ [k]: ADA });
    const hint: [string, string] = k === 'chatgpt' ? ['target_flow', 'chatgpt_siwc'] : ['idp_hint', 'claude'];
    const host = k === 'chatgpt' ? 'https://chatgpt.com' : 'https://claude.ai';
    const q = new URLSearchParams({ client_id: `${host}/client.json`, redirect_uri: `${host}/back`, response_type: 'code', state: 'outer-state-1', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', [hint[0]]: hint[1] });
    const first = await v.go(`${BASE}/oauth/authorize?${q}`);
    expect(where(first)).toMatch(new RegExp(`^${BASE}/sign-in/${k}\\?return=`));
    expect(decodeURIComponent(where(first)!)).not.toContain(hint[0]);
    const { r } = await v.trip(k, where(first)!);
    const asked = s.idp[k].log.find((x) => x.what === 'authorize')!.params;
    expect(asked.get('oai_connection_id')).toBe(k === 'chatgpt' ? 'outer-state-1' : null);
    expect(asked.get('state')).not.toBe('outer-state-1');
    const consent = await v.go(where(r)!), html = await consent.text();
    expect(html).toContain('Let an assistant act for you at Loch Bikes?');
    expect(html).toContain('You are signed in as Ada@example.test.');
    expect(s.events.at(-1)).toMatchObject({ kind: 'linked', assistant: true });
    expect(await s.a.grants.list()).toEqual([]); // signing in allowed nothing
    // Refused at the provider: the business's own sign-in, and back to the same question.
    const w = s.visitor({ [k]: null }), again = await w.trip(k, where(await w.go(`${BASE}/oauth/authorize?${q}`))!);
    expect(where(again.r)).toMatch(/^\/login\?next=%2Fapi%2Factions%2Foauth%2Fauthorize/);
    expect(where(again.r)).not.toContain(hint[0]);
    const plain = await w.go(decodeURIComponent(where(again.r)!.slice('/login?next='.length)));
    expect(where(plain)).toMatch(/^\/login/); // not the provider again
  });
});

describe('security notices', () => {
  const grant = async (s: ReturnType<typeof shop>, user: string, agent: string) => s.a.grants.issue({ user, agent, actions: ['my_hires'], expiresIn: 3600 });
  const active = async (s: ReturnType<typeof shop>) => (await s.a.grants.list()).filter((g) => !g.revoked).map((g) => g.agent).sort();

  it('about an account: every session it began ends, and what its assistants were allowed; nothing else', async () => {
    const s = shop(), one = s.visitor({ chatgpt: ADA }), two = s.visitor({ chatgpt: { ...ADA, sid: 'sess-2' } }), viaClaude = s.visitor({ claude: ADA }), own = s.visitor(), bo = s.visitor({ chatgpt: { sub: 'bo', email: 'bo@example.test', email_verified: true } });
    await one.signIn('chatgpt'); await two.signIn('chatgpt'); await viaClaude.signIn('claude'); own.usual('u-ada'); await bo.signIn('chatgpt');
    await grant(s, 'u-ada', 'chatgpt.com'); await grant(s, 'u-ada', 'claude.ai'); await grant(s, 'u-bo', 'chatgpt.com');
    const token = s.idp.chatgpt.notice({ sub: ADA.sub }, { iat: Math.floor(Date.now() / 1000) + 1 });
    expect((await s.notice('chatgpt', token)).status).toBe(200);
    expect(await Promise.all([one, two, viaClaude, own, bo].map((v) => v.who()))).toEqual([null, null, 'u-ada', 'u-ada', 'u-bo']);
    expect(await active(s)).toEqual(['chatgpt.com', 'claude.ai']); // Bo's, and Ada's Claude
    expect(s.events.at(-1)).toMatchObject({ kind: 'ended', reason: 'account' });
    // She signs in again later, and the same notice sent once more does not end that.
    await new Promise((r) => setTimeout(r, 2100));
    const later = s.visitor({ chatgpt: ADA }); await later.signIn('chatgpt');
    expect((await s.notice('chatgpt', token)).status).toBe(200);
    expect(await later.who()).toBe('u-ada');
  });

  it('about an account: also ends an assistant that registered itself, known by where it returns people to', async () => {
    const s = shop(), one = s.visitor({ claude: ADA }); await one.signIn('claude');
    const connect = async (body: { client_name: string; redirect_uris: string[] }) => {
      const reg = await (await s.http.handler(new Request(`${ORIGIN}${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))).json() as { client_id: string };
      const verifier = randomBytes(32).toString('base64url'), q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: body.redirect_uris[0]!, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'state-1', scope: 'actions:read' });
      const html = await (await one.go(`${BASE}/oauth/authorize?${q}`)).text(), field = (n: string) => new RegExp(`name="${n}" value="([^"]+)"`).exec(html)![1]!;
      const sent = await one.go(`${BASE}/oauth/authorize`, { consent: field('consent'), csrf: field('csrf'), decision: 'allow', lifetime: '86400', action: 'my_hires' }); expect(sent.status).toBe(303);
      const code = new URL(sent.headers.get('location')!).searchParams.get('code')!, t = await s.http.handler(new Request(`${ORIGIN}${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: body.redirect_uris[0]!, code_verifier: verifier }) }));
      expect(t.status, await t.clone().text()).toBe(200);
    };
    await connect({ client_name: 'My assistant', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }); await connect({ client_name: 'Claude Code', redirect_uris: ['http://localhost:3118/callback'] }); await connect({ client_name: 'Other', redirect_uris: ['https://other.example/cb'] });
    const list = async () => (await s.a.grants.list()).filter((g) => !g.revoked).map((g) => `${g.registered?.name} ${g.registered?.returnsTo.join()}`).sort();
    // The port of an address on the customer's own computer is not part of who an assistant is (24 December 2026): it changes with every start.
    expect(await list()).toEqual(['Claude Code localhost', 'My assistant claude.ai', 'Other other.example']);
    expect((await s.notice('claude', s.idp.claude.notice({ sub: ADA.sub }, { iat: Math.floor(Date.now() / 1000) + 1 }))).status).toBe(200);
    expect(await list()).toEqual(['Other other.example']);
  });

  it('about one session: only that one; one nobody knows, or of another person, ends nothing', async () => {
    const s = shop(), one = s.visitor({ chatgpt: ADA }), two = s.visitor({ chatgpt: { ...ADA, sid: 'sess-2' } });
    await one.signIn('chatgpt'); await two.signIn('chatgpt'); await grant(s, 'u-ada', 'chatgpt.com');
    const p = s.idp.chatgpt, ended = async () => Promise.all([one.who(), two.who()]);
    for (const about of [{ sid: 'unknown' }, { sub: ADA.sub, sid: 'unknown' }, { sub: 'somebody', sid: 'sess-1' }, { sub: `test-${ADA.sub}` }, { sub: 'nobody' }]) expect((await s.notice('chatgpt', p.notice(about))).status).toBe(200);
    expect(await ended()).toEqual(['u-ada', 'u-ada']);
    expect((await s.notice('chatgpt', p.notice({ sid: 'sess-1' }))).status).toBe(200);
    expect(await ended()).toEqual([null, 'u-ada']);
    expect((await s.notice('chatgpt', p.notice({ sub: ADA.sub, sid: 'sess-2' }))).status).toBe(200);
    expect(await ended()).toEqual([null, null]);
    expect(await active(s)).toEqual(['chatgpt.com']);
  });

  it('are taken from the provider only', async () => {
    const s = shop(), v = s.visitor({ chatgpt: ADA }), p = s.idp.chatgpt; await v.signIn('chatgpt');
    const about = { sub: ADA.sub }, t = Math.floor(Date.now() / 1000);
    const bad = [p.notice(about, { iss: 'https://evil.example' }), p.notice(about, { aud: 'x' }), p.notice(about, { exp: t - 60, iat: t - 180 }), p.notice(about, { nonce: 'n' }), p.notice(about, { events: {} }), p.notice(about, { events: undefined }), p.notice(about, { jti: undefined }), p.notice({}), p.notice(about, {}, { typ: 'JWT' }),
      p.jwt({ typ: 'logout+jwt' }, { iss: p.issuer }, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), s.idp.claude.notice(about), 'x.y.z', ''];
    for (const b of bad) expect((await s.notice('chatgpt', b)).status).toBe(400);
    expect(await v.who()).toBe('u-ada');
    expect((await s.http.handler(new Request(`${ORIGIN}${BASE}/sign-in/chatgpt/logout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logout_token: p.notice(about) }) }))).status).toBe(400);
  });

  it('are asked for again when they cannot be checked, or not be kept', async () => {
    const memory = memoryStore(); let down = false;
    const store: Store = { claim: (...a) => { if (down) throw new Error('down'); return memory.claim(...a); }, swap: (...a) => { if (down) throw new Error('down'); return memory.swap(...a); } };
    const s = shop({ store }), v = s.visitor({ chatgpt: ADA });
    const fresh = shop(); fresh.idp.chatgpt.down.add('jwks');
    expect((await fresh.notice('chatgpt', fresh.idp.chatgpt.notice({ sub: 'x' }))).status).toBe(503);
    await v.signIn('chatgpt');
    const token = s.idp.chatgpt.notice({ sub: ADA.sub }, { iat: Math.floor(Date.now() / 1000) + 1 });
    down = true;
    expect((await s.notice('chatgpt', token)).status).toBe(503);
    expect(await v.who()).toBeNull(); // what cannot be checked is not taken as signed in
    down = false;
    expect(await v.who()).toBe('u-ada');
    expect((await s.notice('chatgpt', token)).status).toBe(200);
    expect(await v.who()).toBeNull();
  });
});

describe('in an Express server that keeps its own sessions', () => {
  type Session = { userId?: string; mark?: string }; type R = express.Request & { session: Session; sid: string; user?: string };
  it('signs a session out before the business\'s page sees it, once its provider has ended it; and shows nobody\'s page while that cannot be told', async () => {
    const idp = new IdentityProvider('chatgpt'), sessions = new Map<string, Session>(), memory = memoryStore(); let down = false, asked = 0;
    const store: Store = { claim: (...a) => { asked += 1; if (down) throw new Error('down'); return memory.claim(...a); }, swap: (...a) => { if (down) throw new Error('down'); return memory.swap(...a); } };
    const app = express(), server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
    try {
      const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; idp.redirects.push(`${site}${BASE}/sign-in/chatgpt/callback`);
      const of = (r: Request) => nodeRequest<R>(r)!, ada = { id: 'ada' };
      const actions = createActions<{ id: string }>({ standalone: true, store, user: (r) => (of(r)?.session.userId ? ada : null), grants: { audience: `${site}${BASE}`, signingKey: grantKey().privateKey, user: () => ada } });
      const http = actions.http(BASE, { authorizationServer: { signIn: '/login?next={return}' }, signInWith: { providers: [chatgpt({ clientId: idp.clientId, clientSecret: idp.clientSecret })], unsafeFetch: ((u: string, i: RequestInit) => idp.answer(u, i as never)) as never,
        accounts: { byEmail: () => ada, email: () => ({ address: 'ada@example.test', verified: true }), mark: (r) => of(r).session.mark, start: (_u, mark, r) => { const q = of(r), sid = randomBytes(8).toString('hex'); q.session = { userId: 'ada', mark }; sessions.set(sid, q.session); return { 'set-cookie': `sid=${sid}; Path=/; HttpOnly` }; }, end: (r) => { const q = of(r); sessions.delete(q.sid); q.session = {}; } } } });
      app.use((q, _a, next) => { const r = q as R; r.sid = /sid=([^;]+)/.exec(q.headers.cookie ?? '')?.[1] ?? ''; r.session = sessions.get(r.sid) ?? {}; next(); });
      app.use((q, _a, next) => { const r = q as R; r.user = r.session.userId; next(); }); // as Passport does: the customer is read before anything below runs
      app.use(express.urlencoded({ extended: true })); app.use(http.listener);
      app.get('/account', (q, a) => { a.send((q as R).user ?? 'nobody'); });
      app.post('/account', (q, a) => { a.send(`${(q as R).user ?? 'nobody'} ${String((q.body as { say?: string }).say)}`); });
      const jar = new Map<string, string>();
      const go = async (u: string) => { const r = await fetch(new URL(u, site), { redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } }); for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!; if (/max-age=0/i.test(c)) jar.delete(k!); else jar.set(k!, v!); } return r; };
      idp.person = ADA;
      const back = idp.authorize(where(await go(`${BASE}/sign-in/chatgpt?return=/account`))!);
      expect(where(await go(back))).toBe('/account');
      expect(await (await go('/account')).text()).toBe('ada');
      down = true;
      const unsure = await go('/account');
      expect([unsure.status, unsure.headers.get('retry-after')]).toEqual([503, '5']);
      expect(await (await fetch(`${site}/account`)).text()).toBe('nobody'); // nobody else is held up by it
      sessions.set('own', { userId: 'ada' }); const before = asked;
      expect(await (await fetch(`${site}/account`, { headers: { cookie: 'sid=own' } })).text()).toBe('ada');
      expect(asked).toBe(before); // and your own sign-in costs nothing more
      down = false;
      const post = (token: string) => fetch(`${site}${BASE}/sign-in/chatgpt/logout`, { method: 'POST', body: new URLSearchParams({ logout_token: token }) });
      expect((await post(idp.notice({ sid: 'sess-1' }))).status).toBe(200);
      const over = await go('/account?tab=2');
      expect([over.status, where(over), await over.text()]).toEqual([307, '/account?tab=2', '']); // asked again from the start, so that nothing read before is shown
      expect(await (await go('/account')).text()).toBe('nobody');
      expect([...sessions.keys()]).toEqual(['own']);
      // A form that was being sent goes through as nobody's; and an address that would lead elsewhere does not.
      const again = async () => { idp.person = { ...ADA, sid: `sess-${randomBytes(4).toString('hex')}` }; jar.clear(); await go(new URL(idp.authorize(where(await go(`${BASE}/sign-in/chatgpt?return=/account`))!)).href); await post(idp.notice({ sid: idp.person.sid! })); return `sid=${jar.get('sid')}`; };
      const sent = await fetch(`${site}/account`, { method: 'POST', headers: { cookie: await again() }, body: new URLSearchParams({ say: 'hello' }) });
      expect([sent.status, await sent.text()]).toEqual([200, 'nobody hello']);
      expect(where(await fetch(`${site}//elsewhere.example/x`, { redirect: 'manual', headers: { cookie: await again() } }))).toBe('/');
    } finally { server.close(); server.closeAllConnections(); }
  });
});

describe('the rest', () => {
  it('tells HereWide what kind of sign-in it was and with whom, never who', async () => {
    const seen: string[] = []; const s = shop({ create: true, herewide: (async (u: string, i: RequestInit) => { seen.push(`${new URL(u).pathname} ${String(i.body)}`); return Response.json({ counted: true }); }) as typeof fetch });
    const v = s.visitor({ claude: ADA }); await v.signIn('claude'); await v.signIn('claude'); await s.visitor({ chatgpt: null }).signIn('chatgpt');
    await expect.poll(() => seen.length).toBe(3);
    const of = (kind: string, name: string) => `/v1/agent-actions/access ${JSON.stringify({ project_key: `pk_${'a'.repeat(24)}`, kind, name })}`;
    expect(seen).toEqual([of('linked', 'claude'), of('returning', 'claude'), of('refused', 'chatgpt')]); expect(s.errors).toEqual([]);
  });

  it('follows a provider that changes its keys', async () => {
    const s = shop(), v = s.visitor({ claude: ADA }); await v.signIn('claude');
    s.idp.claude.newKey();
    const w = s.visitor({ claude: ADA });
    expect((await w.signIn('claude')).r.status).toBe(400); // asked at most every 30 seconds
    const now = Date.now; Date.now = () => now() + 31_000;
    try { const x = s.visitor({ claude: ADA }); expect((await x.signIn('claude')).r.status).toBe(303); } finally { Date.now = now; }
  });

  it('cannot be used to fill the store', async () => {
    const s = shop({ store: undefined as unknown as Store });
    const a = createActions<User>({ standalone: true, grants: { audience: `${ORIGIN}${BASE}`, signingKey: grantKey().privateKey, user: () => null } });
    const http = a.http(BASE, { authorizationServer: { signIn: '/login?next={return}' }, signInWith: { providers: [chatgpt({ clientId: 'x', clientSecret: 'y' })], unsafeFetch: ((u: string) => s.idp.chatgpt.answer(u)) as never, accounts: { byEmail: () => null, email: () => null, start: () => undefined, mark: () => null, end: () => undefined } } });
    const got = await Promise.all(Array.from({ length: 1300 }, () => http.handler(new Request(`${ORIGIN}${BASE}/sign-in/chatgpt`)).then((r) => r.status)));
    expect(got.filter((x) => x === 303).length).toBeLessThanOrEqual(1200);
    expect(got).toContain(429);
  });

  it('says at the start what is missing or unsafe', () => {
    const accounts = { byEmail: () => null, email: () => null, start: () => undefined, mark: () => null, end: () => undefined };
    const a = createActions<User>({ standalone: true, grants: { audience: `${ORIGIN}${BASE}`, signingKey: grantKey().privateKey, user: () => null } });
    const make = (signInWith: unknown, more: object = { authorizationServer: { signIn: '/login?next={return}' } }) => () => a.http(BASE, { ...more, signInWith: signInWith as never });
    const p = { id: 'x', name: 'X', issuer: 'https://x.example', clientId: 'c', algorithms: ['RS256'] as const };
    expect(make({ providers: [], accounts }, {})).toThrow(/authorizationServer/);
    expect(make({ providers: [], accounts: {} })).toThrow(/byEmail/);
    expect(make({ providers: [], accounts: { ...accounts, create: () => ({}) } })).toThrow(/terms and privacy/);
    expect(make({ providers: [{ ...p, issuer: 'http://x.example' }], accounts })).toThrow(/https/);
    expect(make({ providers: [{ ...p, algorithms: ['none'] }], accounts })).toThrow(/RS256 or ES256/);
    expect(make({ providers: [{ ...p, auth: 'client_secret_post' }], accounts })).toThrow(/clientSecret/);
    expect(make({ providers: [p, p], accounts })).toThrow(/id of its own/);
    expect(make({ providers: [openIdProvider({ ...p, algorithms: ['ES256'] })], accounts })).not.toThrow();
  });
});
