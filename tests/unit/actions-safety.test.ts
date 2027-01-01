/**
 * What HereWide Actions promises about who may do what, and about doing it once: nothing is offered until its definition says to whom, a name is never taken for
 * proof, what is not public stays closed when the rules cannot be read, and a request is carried out once across restarts and servers. Signatures are checked with the
 * test vectors of the IETF draft (draft-ietf-webbotauth-httpsig-protocol-01, appendix E.2), not only with our own. SQLite is the real one in Node; PostgreSQL is in
 * an integration test of its own; Redis is a stand-in for its two commands.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createActions, memoryStore, NotDone, redisStore, sqliteStore, sqlStore, sqlStoreSchema, signAgentRequest, verifySignatures, type ActionEvent, type ActionsOptions, type Store } from '../../src/actions/index';
import { dictionary, signatureInput, thumbprint } from '../../src/actions/identity';

type Body = Record<string, unknown>;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const KEYS = { projectKey: `pk_${'a'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example' };
const post = (http: { POST(r: Request): Promise<Response> }) => async (name: string, body: unknown, headers: Record<string, string> = {}) => {
  if (headers['idempotency-key']) headers = { ...headers, 'idempotency-key': headers['idempotency-key'].padEnd(16, '0') };
  const r = await http.POST(new Request(`https://cabins.example/api/actions/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'ShopBot/2', ...headers }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Body, headers: r.headers };
};
const get = async (http: { GET(r: Request): Promise<Response> }, path: string, headers: Record<string, string> = {}) => http.GET(new Request(`https://cabins.example/api/actions${path}`, { headers }));
const userOf = (r: Request) => (r.headers.get('cookie') ? { id: r.headers.get('cookie')! } : null);

describe('nothing is offered until its definition says to whom', () => {
  const make = (o: Partial<ActionsOptions<{ id: string }>> = {}) => {
    const errors: string[] = [];
    const a = createActions<{ id: string }>({ standalone: true, user: userOf, onError: (e) => errors.push((e as Error).message), ...o });
    const run = () => ({ result: 'secret' });
    const refund = a.define({ name: 'refund_all', description: 'Refunds everything.', risk: 'write', input: {}, run });
    a.define({ name: 'opening_hours', description: 'Opening hours.', risk: 'read', access: 'public', input: {}, run: () => ({ result: '9 to 5' }) });
    a.define({ name: 'my_orders', description: 'Your orders.', risk: 'read', access: 'signed-in', input: {}, run });
    a.define({ name: 'trade_prices', description: 'Trade prices.', risk: 'read', access: 'verified-agent', input: {}, run });
    a.define({ name: 'staff_notes', description: 'Notes.', risk: 'read', access: (c) => c.user?.id === 'boss', input: {}, run });
    a.define({ name: 'broken_rule', description: 'x', risk: 'read', access: () => { throw new Error('no database'); }, input: {}, run });
    return { a, errors, refund, http: a.http('/api/actions', { agents: async (r) => (r.headers.get('x-proof') === 'good' ? { name: 'chatgpt.com' } : null) }) };
  };

  it('an action without access is served to nobody, described to nobody, and works from your own code', async () => {
    const s = make(); const send = post(s.http);
    expect(await send('refund_all', {}, { cookie: 'boss', 'idempotency-key': '1' })).toMatchObject({ status: 404, body: { status: 'invalid' } });
    for (const path of ['', '/openapi.json', '/webmcp.js']) expect(await (await get(s.http, path, { cookie: 'boss' })).text()).not.toContain('refund_all');
    expect(await s.a.call('refund_all', {}, { via: 'mcp', agent: 'x', user: { id: 'boss' }, idempotencyKey: '1000000000000000' })).toMatchObject({ status: 'invalid' });
    expect(s.errors.join()).toMatch(/refund_all was called, but its definition does not say who may call it/);
    expect(await s.refund({})).toMatchObject({ status: 'done' });
    expect(Object.fromEntries(s.a.list().map((x) => [x.name, x.access]))).toEqual({ refund_all: 'nobody', opening_hours: 'public', my_orders: 'signed-in', trade_prices: 'verified-agent', staff_notes: 'your function', broken_rule: 'your function' });
  });

  it('everybody is shown and served only what they may use, in every way in', async () => {
    const s = make(); const send = post(s.http);
    const rpc = async (headers: Record<string, string>) => ((await send('mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers)).body.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name).sort();
    for (const [headers, may] of [[{}, ['opening_hours']], [{ cookie: 'ada' }, ['my_orders', 'opening_hours']], [{ 'x-proof': 'good' }, ['opening_hours', 'trade_prices']], [{ cookie: 'boss' }, ['my_orders', 'opening_hours', 'staff_notes']]] as Array<[Record<string, string>, string[]]>) {
      expect(((await (await get(s.http, '', headers)).json()) as { actions: Array<{ name: string }> }).actions.map((x) => x.name).sort()).toEqual(may);
      expect(await rpc(headers)).toEqual(may);
      const js = await (await get(s.http, '/webmcp.js', headers)).text();
      for (const n of ['my_orders', 'opening_hours', 'staff_notes', 'trade_prices']) {
        expect(js.includes(n)).toBe(may.includes(n));
        expect((await send(n, {}, headers)).status === 200).toBe(may.includes(n));
        expect((await send(n, {}, { ...headers, 'x-herewide-via': 'webmcp' })).status === 200).toBe(may.includes(n));
        expect(((await send('mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: n, arguments: {} } }, headers)).body.result as { isError?: boolean }).isError !== true).toBe(may.includes(n));
      }
      expect(js).not.toContain('refund_all');
    }
    expect((await send('broken_rule', {}, { cookie: 'boss' })).status).toBe(403);
  });

  it('says how to go on: sign in, or prove who you are. A shared cache never keeps what was made for one visitor', async () => {
    const s = make(); const send = post(s.http);
    const r = await send('my_orders', {});
    expect([r.status, r.body.reason, r.headers.get('www-authenticate')]).toEqual([401, 'sign_in', 'Bearer']);
    expect(await send('trade_prices', {})).toMatchObject({ status: 403, body: { reason: 'agent_not_verified' } });
    const oauth = s.a.http('/api/actions', { resourceMetadata: 'https://cabins.example/.well-known/oauth-protected-resource' });
    const m = await post(oauth)('mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'my_orders', arguments: {} } });
    expect([m.status, m.headers.get('www-authenticate')]).toEqual([401, 'Bearer resource_metadata="https://cabins.example/.well-known/oauth-protected-resource"']);
    expect((await get(s.http, '/webmcp.js', { cookie: 'ada' })).headers.get('cache-control')).toBe('private, no-store');
    const open = createActions({ standalone: true }); open.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    expect((await get(open.http('/api/actions'), '/webmcp.js')).headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('a spelling mistake in access is told when the action is defined', () => {
    const d = (access: unknown) => () => createActions({ standalone: true }).define({ name: 'x', description: 'd', risk: 'read', access, input: {}, run: () => ({}) } as never);
    for (const x of ['Public', 'everyone', [], ['public'], null, 1]) expect(d(x)).toThrow(/access is/);
    expect(d(['signed-in', 'verified-agent'])).not.toThrow();
  });
});

describe('a name is not proof', () => {
  it('HereWide is told that a name was proved only when it was, and never because the agent says so', async () => {
    const asked: Body[] = [];
    const a = createActions({ ...KEYS, fetch: (async (_u: unknown, i: RequestInit) => { const b = JSON.parse(String(i.body)) as Body; asked.push(b); return Response.json({ decision: 'allow', reason: 'r', decision_id: '1' }); }) as typeof fetch });
    a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    const send = post(a.http('/api/actions', { agents: async (r) => { if (r.headers.get('x-proof') === 'broken') throw new Error('directory away'); return r.headers.get('x-proof') === 'good' ? { name: 'chatgpt.com' } : null; } }));
    await send('hours', { }, { 'user-agent': 'chatgpt.com' });
    expect((await send('hours', { }, { 'user-agent': 'chatgpt.com', 'x-proof': 'broken', 'x-agent-verified': 'true' })).status).toBe(503);
    await send('hours', { }, { 'user-agent': 'anything', 'x-proof': 'good' });
    expect(asked.map((b) => [b.agent, b.agent_verified])).toEqual([['chatgpt.com', undefined], ['chatgpt.com', true]]); // the one whose proof could not be checked was not asked about at all
    expect((await send('hours', { agent_verified: true })).status).toBe(422);
  });
});

/* ------------------------------------------------------------------ signatures */

/** What a verifier says, in one word. */
const verdict = (p: ReturnType<ReturnType<typeof verifySignatures>>) => Promise.resolve(p).then((x) => x?.name ?? 'unsigned', (e: Error) => (e.name === 'BadSignature' ? 'bad' : 'unsure'));
const VECTOR_KEY = { kty: 'OKP', crv: 'Ed25519', x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs' };
const KID = 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U';
const VECTORS = {
  dictionary: { 'signature-agent': 'sig2="https://signature-agent.test"', signature: 'sig2=:CGokAoY/FrPpyuzTe1Fb2kLTAH9Idw6qSFd1+D77r1firsMRCxeuLu5e6O+ek3zQgDMAzjiXtLVfqE00xnABCQ==:',
    'signature-input': `sig2=("@authority" "signature-agent";key="sig2");created=1735689600;keyid="${KID}";alg="ed25519";expires=4889289600;nonce="n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==";tag="web-bot-auth"` },
  legacy: { 'signature-agent': '"https://signature-agent.test"', signature: 'sig2=:jdq0SqOwHdyHr9+r5jw3iYZH6aNGKijYp/EstF4RQTQdi5N5YYKrD+mCT1HA1nZDsi6nJKuHxUi/5Syp3rLWBA==:',
    'signature-input': `sig2=("@authority" "signature-agent");created=1735689600;keyid="${KID}";alg="ed25519";expires=1735693200;nonce="e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==";tag="web-bot-auth"` },
};

describe('signed requests (RFC 9421, Web Bot Auth)', () => {
  it('accepts the two test vectors of the IETF draft, for the host they were made for and no other', async () => {
    vi.useFakeTimers({ now: 1735689700_000 });
    const v = (hosts: string[]) => verifySignatures({ hosts, trust: [{ name: 'signature-agent.test', keys: [VECTOR_KEY] }] });
    for (const headers of Object.values(VECTORS)) {
      expect(await v(['example.com'])(new Request('https://example.com/foo?param=Value', { headers }))).toEqual({ name: 'signature-agent.test' });
      // The same headers, sent on to somebody else's website: the Host header is the sender's to choose, so it is never asked.
      expect(await verdict(v(['cabins.example'])(new Request('https://example.com/foo', { headers: { ...headers, host: 'example.com' } })))).toBe('bad');
    }
    expect(thumbprint(VECTOR_KEY.x)).toBe(KID);
  });

  /** An operator with its own key, and a website that looks it up. */
  const operator = (name = 'agent.example') => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
    const signed = (o: { host?: string; path?: string; method?: string; body?: string; covered?: string; created?: number; life?: number; key?: KeyObject; id?: string; tag?: string; agent?: string; tamper?: (h: Record<string, string>) => void; lines?: string[] } = {}) => {
      const host = o.host ?? 'cabins.example', now = Math.floor(Date.now() / 1000), created = o.created ?? now;
      const covered = o.covered ?? '"@authority" "signature-agent";key="a"';
      const params = `(${covered});created=${created};expires=${created + (o.life ?? 60)};keyid="${o.id ?? thumbprint(x)}";tag="${o.tag ?? 'web-bot-auth'}"`;
      const agent = o.agent ?? `"https://${name}"`;
      const digest = o.body === undefined ? '' : `sha-256=:${createHash('sha256').update(o.body).digest('base64')}:`;
      const value: Record<string, string> = { '"@authority"': host, '"signature-agent";key="a"': agent, '"@method"': o.method ?? 'POST', '"@path"': o.path ?? '/api/actions/x', '"content-digest"': digest };
      const text = [...covered.split(' ').map((c) => `${c}: ${value[c]}`), `"@signature-params": ${params}`].join('\n');
      const headers: Record<string, string> = { 'content-type': 'application/json', 'signature-agent': `a=${agent}`, 'signature-input': `a=${params}`, signature: `a=:${sign(null, Buffer.from(text), o.key ?? privateKey).toString('base64')}:`, ...(digest ? { 'content-digest': digest } : {}) };
      o.tamper?.(headers);
      return new Request(`https://${host}${o.path ?? '/api/actions/x'}`, { method: o.method ?? 'POST', headers, body: o.body ?? '{}' });
    };
    return { x, signed, jwk: { kty: 'OKP', crv: 'Ed25519', x } };
  };

  it('fetches keys only from operators you trust, once, and never because a request names an address', async () => {
    const op = operator(); const asked: string[] = [];
    const v = verifySignatures({ hosts: ['cabins.example'], trust: ['agent.example'], fetch: (async (u: string, i: RequestInit) => { asked.push(u); expect(i.redirect).toBe('error'); return Response.json({ keys: [op.jwk] }); }) as never });
    expect(await v(op.signed())).toEqual({ name: 'agent.example' });
    await Promise.all(Array.from({ length: 10 }, () => v(op.signed())));
    expect(asked).toEqual(['https://agent.example/.well-known/http-message-signatures-directory']);
    for (const agent of ['"https://evil.example"', '"http://agent.example"', '"https://agent.example.evil.example"', '"https://x:y@agent.example"', '"https://169.254.169.254"', '"file:///etc/passwd"', '"https://agent.example:8443"']) expect(await v(op.signed({ agent }))).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('a loopback name listed without a port counts on the port a request came in on (localhost:3000 while developing); a public name never does', async () => {
    const op = operator();
    const local = verifySignatures({ hosts: ['localhost'], trust: [{ name: 'agent.example', keys: [op.jwk] }] });
    const at = (host: string, signedFor = host) => new Request(`https://${host}/api/actions/x`, op.signed({ host: signedFor }));
    expect(await local(at('localhost:3000'))).toEqual({ name: 'agent.example' });
    const site = verifySignatures({ hosts: ['cabins.example'], trust: [{ name: 'agent.example', keys: [op.jwk] }] });
    // Another service on another port of the same public name is not yours (security review, 22 Dec 2026): list the port to accept it.
    await expect(site(at('cabins.example:9000'))).rejects.toThrow();
    const listed = verifySignatures({ hosts: ['cabins.example', 'cabins.example:8443'], trust: [{ name: 'agent.example', keys: [op.jwk] }] });
    expect(await listed(at('cabins.example:8443'))).toEqual({ name: 'agent.example' });
    // Signed for another name: proves nothing, whatever address the request arrives at.
    await expect(local(at('localhost:3000', 'evil.example:3000'))).rejects.toThrow();
  });

  it('signAgentRequest makes exactly what verifySignatures accepts, for that host only, and only for a trusted key', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string };
    const v = verifySignatures({ hosts: ['cabins.example'], trust: [{ name: 'agent.example', keys: [jwk] }] });
    const req = (url = 'https://cabins.example/api/actions/mcp') => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const signed = await signAgentRequest(req(), { operator: 'agent.example', key: privateKey });
    expect(await v(signed)).toEqual({ name: 'agent.example' });
    expect(signed.headers.get('content-type')).toBe('application/json');
    await expect(v(await signAgentRequest(req('http://localhost:3000/api/actions/mcp'), { operator: 'agent.example', key: privateKey }))).rejects.toThrow(); // made for another host
    // Method, path and body are signed: a captured signature cannot be used for another request while it holds.
    const elsewhere = new Request('https://cabins.example/api/actions/rest/book_cabin', { method: 'POST', headers: signed.headers, body: '{}' });
    await expect(v(elsewhere)).rejects.toThrow();
    const otherBody = new Request('https://cabins.example/api/actions/mcp', { method: 'POST', headers: signed.headers, body: '{"x":1}' });
    await expect(v(otherBody)).rejects.toThrow();
    expect(await signed.text()).toBe('{}');
    const other = generateKeyPairSync('ed25519').privateKey;
    await expect(v(await signAgentRequest(req(), { operator: 'agent.example', key: other }))).rejects.toThrow();
    await expect(signAgentRequest(req(), { operator: 'https://agent.example', key: privateKey })).rejects.toThrow(/not a host name/);
    await expect(signAgentRequest(req(), { operator: 'agent.example', key: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey })).rejects.toThrow(/Ed25519/);
  });

  it('refuses everything that is not exactly a fresh signature for this request', async () => {
    const op = operator(), other = operator(); const why: string[] = [];
    const v = verifySignatures({ hosts: ['cabins.example'], trust: [{ name: 'agent.example', keys: [op.jwk] }], onReject: (w) => why.push(w) });
    const now = Math.floor(Date.now() / 1000);
    const other_: string[] = ['another tag', 'nonsense', 'host and agent unreadable']; // not a signature of this kind at all
    const bad: Array<[string, Request]> = [
      ['another host', op.signed({ host: 'other.example' })], ['expired', op.signed({ created: now - 120, life: 60 })], ['too old', op.signed({ created: now - 7200, life: 86_400 })], ['from the future', op.signed({ created: now + 600 })],
      ['another tag', op.signed({ tag: 'something-else' })], ['signed by somebody else', op.signed({ key: generateKeyPairSync('ed25519').privateKey })], ['a key it does not publish', op.signed({ id: thumbprint(other.x) })],
      ['host not covered', op.signed({ covered: '"signature-agent";key="a"' })], ['agent not covered', op.signed({ covered: '"@authority"' })],
      ['a changed lifetime', op.signed({ tamper: (h) => { h['signature-input'] = h['signature-input']!.replace(/expires=\d+/, `expires=${now + 9999}`); } })],
      ['a changed agent', op.signed({ tamper: (h) => { h['signature-agent'] = 'a="https://agent.example/x"'; } })], ['no signature under the label', op.signed({ tamper: (h) => { h.signature = h.signature!.replace('a=', 'b='); } })],
      ['nonsense', op.signed({ tamper: (h) => { h['signature-input'] = 'a=("@authority";sf "signature-agent"'; } })], ['an unsigned part it cannot read', op.signed({ covered: '"@authority" "signature-agent";key="a" "@status"' })],
    ];
    for (const [name, r] of bad) expect([name, await verdict(v(r))]).toEqual([name, other_.includes(name) ? 'unsigned' : 'bad']);
    expect(why.length).toBeGreaterThanOrEqual(bad.length - 1); expect(why.join()).not.toContain('undefined');
    expect(await v(op.signed())).toEqual({ name: 'agent.example' });
    expect(await v(new Request('https://cabins.example/', { headers: {} }))).toBeNull();
  });

  it('where the agent signs the method, the path and the body, changing any of them is found', async () => {
    const op = operator(); const v = verifySignatures({ hosts: ['cabins.example'], trust: [{ name: 'agent.example', keys: [op.jwk] }] });
    const covered = '"@authority" "signature-agent";key="a" "@method" "@path" "content-digest"';
    const good = op.signed({ covered, body: '{"n":1}' });
    expect(await v(good)).toEqual({ name: 'agent.example' }); expect(await good.json()).toEqual({ n: 1 }); // and the body can still be read
    const r = op.signed({ covered, body: '{"n":1}' });
    expect(await verdict(v(new Request(r.url, { method: 'POST', headers: r.headers, body: '{"n":9}' })))).toBe('bad');
    expect(await verdict(v(new Request('https://cabins.example/api/actions/y', { method: 'POST', headers: r.headers, body: '{"n":1}' })))).toBe('bad');
  });

  it('a directory that is away says “cannot tell”, never “nobody”, to a newcomer and takes nothing from keys already known; the printed example key never counts', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-20T12:00:00Z') });
    const op = operator(); let up = false; let n = 0;
    const v = verifySignatures({ hosts: ['cabins.example'], trust: ['agent.example', 'signature-agent.test'], fetch: (async () => { n += 1; if (!up) throw new TypeError('fetch failed'); return Response.json({ keys: [op.jwk, VECTOR_KEY] }); }) as never });
    await expect(v(op.signed())).rejects.toThrow(/could not be read/); await expect(v(op.signed())).rejects.toThrow(); expect(n).toBe(1);
    up = true; vi.advanceTimersByTime(61_000); expect(await v(op.signed())).toEqual({ name: 'agent.example' });
    up = false; vi.advanceTimersByTime(3_700_000); expect(await v(op.signed())).toEqual({ name: 'agent.example' });
    vi.setSystemTime(1735689700_000); expect(await verdict(v(new Request('https://example.com/', { headers: VECTORS.dictionary })))).toBe('bad');
  });

  it('needs your host names and whom to trust, and reads structured fields strictly', () => {
    expect(() => verifySignatures({ hosts: [], trust: ['a.example'] })).toThrow(/needs hosts/); expect(() => verifySignatures({ hosts: ['a.example'], trust: [] })).toThrow(/needs trust/);
    expect(() => verifySignatures({ hosts: ['https://a.example/'], trust: ['a.example'] })).toThrow(/not a host name/);
    expect([...dictionary('a=("x" "y,z");n="1,2", b=:AA==:')!.keys()]).toEqual(['a', 'b']);
    for (const x of ['', 'a', 'a="', 'a=(', '=1', 'A="x"']) expect(dictionary(x)).toBeNull();
    for (const x of ['("a" "a");created=1', '("a");created=1;created=2', '("a";req);created=1', '"a"', '("a" b)']) expect(signatureInput(x)).toBeNull();
  });
});

/* ------------------------------------------------------------------ what the owner reads of a request */

describe('the summary for the owner', () => {
  it('B6 a line your own code wrote is sent to be kept with the request; an older HereWide is asked again without that word, and then not asked with it', async () => {
    const asked: Body[] = []; let older = false;
    const a = createActions({ ...KEYS, onError: () => undefined, fetch: (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as Body; if (u.endsWith('/report')) return Response.json({}); asked.push(b); if (older && 'summary_kept' in b) return Response.json({ error: { message: 'The request body has a property this endpoint does not accept.', details: { allowed: ['project_key', 'action', 'risk', 'agent', 'terms_hash', 'request_hash', 'idempotency_key', 'attempt', 'protocol', 'summary'] } } }, { status: 422 }); return Response.json({ decision: 'allow', reason: 'r', decision_id: String(asked.length) }); }) as never });
    a.define({ name: 'book', description: 'b', risk: 'write', access: 'public', input: {}, terms: () => ({ summary: 'Loch cabin, 2027-06-05' }), run: () => ({ reference: 'B-1' }) });
    a.define({ name: 'plain', description: 'p', risk: 'write', access: 'public', input: {}, run: () => ({ reference: 'P-1' }) });
    const call = (name: string, k: string) => a.call(name, {}, { via: 'mcp', agent: 'x', user: null, idempotencyKey: k.padEnd(16, '0') });
    expect(await call('book', '1')).toMatchObject({ status: 'done' });
    expect(asked.at(-1)).toMatchObject({ summary: 'Loch cabin, 2027-06-05', summary_kept: true });
    expect(await call('plain', '2')).toMatchObject({ status: 'done' });
    expect(asked.at(-1)).not.toHaveProperty('summary'); expect(asked.at(-1)).not.toHaveProperty('summary_kept');
    older = true; const before = asked.length;
    expect(await call('book', '3')).toMatchObject({ status: 'done' });
    expect(asked.slice(before).map((b) => 'summary_kept' in b)).toEqual([true, false]); expect(asked.at(-1)).toMatchObject({ summary: 'Loch cabin, 2027-06-05' }); expect(asked.at(-1)!.attempt).toBe(asked.at(-2)!.attempt);
    const then = asked.length;
    expect(await call('book', '4')).toMatchObject({ status: 'done' }); expect(asked.slice(then).map((b) => 'summary_kept' in b)).toEqual([false]);
  });
});

/* ------------------------------------------------------------------ when HereWide is away */

describe('when the rules cannot be read', () => {
  it('only what is public is read; what is confidential and what changes something wait', async () => {
    const state = { down: true, reads: 0 };
    const a = createActions<{ id: string }>({ ...KEYS, user: userOf, timeoutMs: 300, onError: () => undefined, fetch: (async () => { if (state.down) throw new TypeError('fetch failed'); return Response.json({ decision: 'allow', reason: 'r', decision_id: '1' }); }) as typeof fetch });
    a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({ result: '9 to 5' }) });
    a.define({ name: 'my_orders', description: 'o', risk: 'read', access: 'signed-in', input: {}, run: () => { state.reads += 1; return { result: 'Ada, 4 orders' }; } });
    a.define({ name: 'cancel_order', description: 'c', risk: 'write', access: 'signed-in', input: {}, run: () => { state.reads += 1; return {}; } });
    const send = post(a.http('/api/actions'));
    expect((await send('hours', {}, { cookie: 'ada' })).status).toBe(200);
    for (const n of ['my_orders', 'cancel_order']) for (const way of [{}, { 'x-herewide-via': 'webmcp' }] as Array<Record<string, string>>) { const r = await send(n, {}, { cookie: 'ada', ...way }); expect([r.status, r.body.status, JSON.stringify(r.body).includes('Ada')]).toEqual([503, 'unavailable', false]); }
    expect(state.reads).toBe(0);
    state.down = false;
    expect((await send('my_orders', {}, { cookie: 'ada' })).status).toBe(200); // at once, not after the pause that public reading takes
  });

  it('a 200 that is no decision is no answer either: what is public is still read, the rest waits (found by the attack of 25 December 2026)', async () => {
    for (const nonsense of [() => new Response('<html>Sign in to this network</html>', { status: 200 }), () => Response.json({ ok: true }), () => Response.json({})]) {
      let reads = 0;
      const a = createActions<{ id: string }>({ ...KEYS, user: userOf, timeoutMs: 300, onError: () => undefined, fetch: (async () => nonsense()) as typeof fetch });
      a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({ result: '9 to 5' }) });
      a.define({ name: 'my_orders', description: 'o', risk: 'read', access: 'signed-in', input: {}, run: () => { reads += 1; return { result: 'Ada, 4 orders' }; } });
      a.define({ name: 'cancel_order', description: 'c', risk: 'write', access: 'signed-in', input: {}, run: () => { reads += 1; return {}; } });
      const send = post(a.http('/api/actions'));
      expect((await send('hours', {}, { cookie: 'ada' })).status).toBe(200);
      for (const n of ['my_orders', 'cancel_order']) { const r = await send(n, {}, { cookie: 'ada' }); expect([r.status, r.body.status]).toEqual([503, 'unavailable']); }
      expect(reads).toBe(0);
    }
    // An answer that carries a word of decision is HereWide speaking, also where something is missing from it or the word is not one this version
    // knows: that is no silence, and what is public waits too (found by the eighteenth reader: a "refuse" without its number let a read through).
    for (const said of [{ decision: 'refuse', reason: 'agent_blocked' }, { decision: 'ask' }, { decision: 'yes', decision_id: '1' }]) {
      const a = createActions<{ id: string }>({ ...KEYS, user: userOf, timeoutMs: 300, onError: () => undefined, fetch: (async () => Response.json(said)) as typeof fetch });
      let read = 0; a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => { read += 1; return { result: '9 to 5' }; } });
      expect((await post(a.http('/api/actions'))('hours', {}, { cookie: 'ada' })).status).toBe(503); expect(read).toBe(0);
    }
  });

  it('a 500, nonsense, a redirect or an answer that is too slow is no answer', async () => {
    const answers: Array<() => Promise<Response>> = [async () => new Response('x', { status: 500 }), async () => Response.json({ decision: 'yes' }), async () => Response.json({ decision: 'allow' }), async () => new Response('<html>', { status: 200 }), async () => Response.json({ error: { message: 'slow down' } }, { status: 429 })];
    for (const answer of answers) {
      let ran = 0;
      const a = createActions({ ...KEYS, timeoutMs: 300, onError: () => undefined, fetch: answer as typeof fetch });
      a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: () => { ran += 1; return {}; } });
      expect(await a.call('buy', {}, { via: 'mcp', agent: 'x', user: null, idempotencyKey: '1000000000000000' })).toMatchObject({ status: 'unavailable' }); expect(ran).toBe(0);
    }
  });

  it('a busy moment is waited out, and a yes that was lost on the way is asked for again by the same try only', async () => {
    const asked: Body[] = []; let n = 0; let ran = 0;
    const a = createActions({ ...KEYS, onError: () => undefined, fetch: (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as Body; if (u.endsWith('/report')) return Response.json({}); asked.push(b); n += 1; if (n === 1) return Response.json({ error: { message: 'busy' } }, { status: 503, headers: { 'retry-after': '0' } }); if (n === 2) throw new TypeError('socket closed'); return Response.json({ decision: 'allow', reason: 'resumed', decision_id: '1' }); }) as never });
    a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: () => { ran += 1; return { reference: 'O-1' }; } });
    const buy = (k: string) => a.call('buy', {}, { via: 'mcp', agent: 'x', user: null, idempotencyKey: k.padEnd(16, '0') });
    expect(await buy('1')).toMatchObject({ status: 'done' }); expect(ran).toBe(1);
    expect(new Set(asked.map((b) => b.attempt)).size).toBe(1); await buy('2'); expect(asked.at(-1)!.attempt).not.toBe(asked[0]!.attempt);
    for (const status of [400, 401, 403, 404, 422]) { let m = 0; const w = createActions({ ...KEYS, onError: () => undefined, fetch: (async () => { m += 1; return Response.json({}, { status }); }) as never }); w.define({ name: 'buy', description: 'b', risk: 'write', access: 'public', input: {}, run: () => ({}) }); expect(await w.call('buy', {}, { via: 'mcp', agent: 'x', user: null, idempotencyKey: 'k000000000000000' })).toMatchObject({ status: 'unavailable' }); expect(m).toBe(1); }
  });

  it('a missing key stops the server from starting instead of switching the rules off; the key only travels encrypted', async () => {
    expect(() => createActions({ projectKey: '', apiKey: '' })).toThrow(/standalone: true/);
    expect(() => createActions({ ...KEYS, baseUrl: 'http://h.example' })).toThrow(/must be https/);
    expect(() => createActions({ ...KEYS, baseUrl: 'http://shop.localhost:3000' })).not.toThrow();
    const check = async (status: number) => createActions({ ...KEYS, fetch: (async (u: string, i: RequestInit) => { expect([u, i.method]).toEqual([`https://h.example/v1/agent-actions/rules?project_key=${KEYS.projectKey}`, 'GET']); return Response.json({}, { status }); }) as never }).check();
    expect([await check(200), await check(401), await check(403), await check(404)].map((x) => [x.ok, x.message])).toEqual([[true, 'HereWide accepts these keys.'], [false, 'HereWide does not know this API key.'], [false, 'This API key does not have the scope activity.write.'], [false, 'This API key is not for this project.']]);
  });
});

/* ------------------------------------------------------------------ on its own */

describe('standalone: useful without HereWide', () => {
  const shop = (o: Partial<ActionsOptions<{ id: string }>> = {}) => {
    const made: string[] = []; const events: ActionEvent[] = [];
    const a = createActions<{ id: string }>({ standalone: true, user: userOf, onEvent: (e) => events.push(e), fetch: (() => { throw new Error('nothing may be sent'); }) as never, ...o });
    a.define<{ lamps: number; note?: string }>({ name: 'buy_lamps', description: 'Buys lamps.', risk: 'purchase', access: 'public', input: { type: 'object', properties: { lamps: { type: 'integer', minimum: 1 }, note: { type: 'string' } }, required: ['lamps'] },
      terms: ({ lamps }) => ({ amountMinor: lamps * 4500, currency: 'GBP', quantity: lamps }), run: (_i, c) => { made.push(c.idempotencyKey); return { reference: `O-${made.length}`, sale: { chargedMinor: 1 } }; } });
    return { a, made, events, send: post(a.http('/api/actions')) };
  };
  it('sends nothing anywhere, carries a request out once, and tells your log what happened without saying what was in it', async () => {
    const s = shop();
    for (const again of [undefined, true]) expect((await s.send('buy_lamps', { lamps: 1, note: 'for Ada Lovelace' }, { 'idempotency-key': 'k1' })).body).toEqual({ status: 'done', reference: 'O-1', ...(again ? { already_done: true, done_at: expect.any(String), note: expect.stringContaining('Whether it still stands is not known here') } : {}), total: { amount_minor: 4500, currency: 'GBP', text: '£45.00' } });
    expect(s.made).toEqual([expect.stringMatching(/^[\w-]{43}$/)]);
    expect(s.events).toMatchObject([{ action: 'buy_lamps', via: 'rest', agent: 'ShopBot', identity: 'declared', status: 'done', again: false, reference: 'O-1', amountMinor: 4500, currency: 'GBP' }, { again: true }]);
    expect(JSON.stringify(s.events)).not.toMatch(/Ada|note/);
    expect(await s.a.check()).toMatchObject({ ok: true });
  });
  it('holds your own limits, and waits for your own approval of exactly this order', async () => {
    const approved = new Set<string>(); const asked: string[] = [];
    const s = shop({ limits: { currency: 'GBP', maxAmountMinor: 45_000, maxQuantity: 8 }, policy: (q) => { if (q.agent === 'BadBot') return { refuse: 'Not you.' }; if (q.terms.amountMinor! <= 10_000) return 'allow'; asked.push(q.termsHash); return approved.has(q.termsHash) ? 'allow' : 'wait'; } });
    const buy = (lamps: number, key: string, more: Record<string, string> = {}) => s.send('buy_lamps', { lamps }, { 'idempotency-key': key, ...more });
    expect((await buy(11, 'a')).body).toMatchObject({ reason: 'over_order_limit' }); expect((await buy(9, 'b')).body).toMatchObject({ reason: 'over_quantity' });
    expect((await buy(1, 'c', { 'user-agent': 'BadBot/1' })).body).toMatchObject({ status: 'refused', message: 'Not you.' });
    expect((await buy(4, 'd')).status).toBe(202); approved.add(asked[0]!);
    expect((await buy(5, 'd')).status).toBe(202); expect((await buy(4, 'd')).body.status).toBe('done'); expect(s.made).toHaveLength(1);
    const broken = shop({ policy: () => { throw new Error('database away'); }, onError: () => undefined });
    expect((await broken.send('buy_lamps', { lamps: 1 }, { 'idempotency-key': 'x' })).status).toBe(503); expect(broken.made).toEqual([]);
  });
  it('the same definitions run under HereWide’s rules when it is switched on', async () => {
    const asked: Body[] = [];
    const s = shop({ standalone: false, ...KEYS, fetch: (async (u: string, i: RequestInit) => { asked.push({ u, ...JSON.parse(String(i.body)) as Body }); return Response.json(u.endsWith('/decide') ? { decision: 'ask', reason: 'over', decision_id: '1' } : {}); }) as never });
    expect((await s.send('buy_lamps', { lamps: 3 }, { 'idempotency-key': 'k' })).status).toBe(202); expect(asked).toHaveLength(1); expect(s.made).toEqual([]);
  });
});

/* ------------------------------------------------------------------ once, across restarts and servers */

const fakeRedis = () => { // its two commands as Redis 7 documents them
  const m = new Map<string, { v: string; until: number }>(); const live = (k: string) => { const x = m.get(k); if (x && x.until <= Date.now()) { m.delete(k); return undefined; } return x; };
  return async (c: string[]): Promise<unknown> => {
    if (c[0] === 'CONFIG') throw new Error('ERR unknown command'); // as a hosted Redis that does not let its settings be read
    if (c[0] === 'SET') { expect(c.slice(3, 6)).toEqual(['NX', 'GET', 'EX']); const was = live(c[1]!); if (!was) m.set(c[1]!, { v: c[2]!, until: Date.now() + Number(c[6]) * 1000 }); return was?.v ?? null; }
    const [, , , k, from, to, ex] = c as [string, string, string, string, string, string, string];
    if (live(k)?.v !== from) return 0; if (to === '') m.delete(k); else m.set(k, { v: to, until: Date.now() + Number(ex) * 1000 }); return 1;
  };
};

describe('a Redis that may push entries out', () => {
  it('is named once, in one line, and never in the way of a request; one that keeps everything, or does not let itself be asked, is left alone', async () => {
    for (const [policy, warned] of [['allkeys-lru', true], ['noeviction', false], [null, false]] as const) {
      const said: string[] = [], seen: string[] = [], inner = fakeRedis();
      const s = redisStore(async (c) => { seen.push(c[0]!); if (c[0] === 'CONFIG') { if (policy === null) throw new Error('NOPERM'); return ['maxmemory-policy', policy]; } return inner(c); }, { say: (l) => said.push(l) });
      expect(await s.claim('k', 'one', 60)).toBeNull(); expect(await s.claim('k', 'two', 60)).toBe('one'); expect(await s.swap('k', 'one', 'three', 60)).toBe(true);
      await new Promise((r) => setTimeout(r, 10));
      expect(seen.filter((c) => c === 'CONFIG'), 'asked once').toHaveLength(1); expect(said).toHaveLength(warned ? 1 : 0);
      if (warned) expect(said[0]).toMatch(/may push entries out when it is full \(maxmemory-policy is allkeys-lru\).*noeviction/);
    }
  });
});

describe.each(['memory', 'sqlite', 'redis (stand-in)'])('the store: %s', (kind) => {
  let close: () => void = () => undefined;
  const open = (): (() => Store) => {
    if (kind === 'memory') { const s = memoryStore(); return () => s; }
    if (kind === 'sqlite') { const dir = mkdtempSync(join(tmpdir(), 'hw-store-')); const all: DatabaseSync[] = []; close = () => { for (const d of all) d.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }; return () => { const d = new DatabaseSync(join(dir, 'a.db')); all.push(d); return sqliteStore(d); }; }
    const r = fakeRedis(); return () => redisStore(r);
  };
  afterEach(() => { close(); close = () => undefined; });

  it('keeps its two promises', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const s = open()();
    expect(await s.claim('k', 'one', 60)).toBeNull(); expect(await s.claim('k', 'two', 60)).toBe('one');
    expect(await s.swap('k', 'two', 'three', 60)).toBe(false); expect(await s.swap('k', 'one', 'three', 60)).toBe(true); expect(await s.claim('k', 'x', 60)).toBe('three');
    vi.setSystemTime(1_000_000 + 61_000); expect(await s.swap('k', 'three', 'late', 60)).toBe(kind === 'sqlite'); // sqlite finds it until it is cleared or taken; nobody else had it
    if (kind === 'sqlite') await s.swap('k', 'late', null, 0);
    expect(await s.claim('k', 'four', 60)).toBeNull(); expect(await s.swap('k', 'four', null, 0)).toBe(true); expect(await s.claim('k', 'five', 60)).toBeNull();
  }, 30_000); // The sqlite kind is a real database on disk: correct but slow on a busy machine (5.8 s in the 0.2.3 rehearsal, 22 Dec). Assertions unchanged.

  it('two servers and a restart make one order, also for the website’s own form, and every copy gets the same answer', async () => {
    const at = open(); const made: string[] = [];
    const server = () => { const a = createActions<{ id: string }>({ standalone: true, store: at() }); const buy = a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: { n: { type: 'integer' } }, terms: () => ({ amountMinor: 100, currency: 'GBP' }), run: async (_i, c) => { await new Promise((r) => setTimeout(r, 30)); made.push(c.idempotencyKey); return { reference: `O-${made.length}`, result: { paid: 100 } }; } }); return { a, buy }; };
    const [x, y] = [server(), server()];
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? x : y).a.call('buy', { n: 1 }, { via: 'mcp', agent: 'claude', user: null, idempotencyKey: 'r100000000000000' })));
    expect(made).toHaveLength(1); expect(new Set(all.map((r) => JSON.stringify({ ...r, again: null, doneAt: undefined }))).size).toBe(1); expect(all.filter((r) => r.status === 'done' && !r.again)).toHaveLength(1);
    expect(await server().a.call('buy', { n: 1 }, { via: 'mcp', agent: 'claude', user: null, idempotencyKey: 'r100000000000000' })).toEqual({ status: 'done', reference: 'O-1', result: { paid: 100 }, again: true, doneAt: expect.any(Number), total: { amountMinor: 100, currency: 'GBP', text: '£1.00' } });
    const forms = await Promise.all([x, y, x, y].map((s) => s.buy({ n: 2 }, { idempotencyKey: 'form-10000000000' }))); expect(made).toHaveLength(2); expect(forms.every((f) => f.status === 'done' && f.reference === 'O-2')).toBe(true);
    expect(await y.a.call('buy', { n: 3 }, { via: 'mcp', agent: 'claude', user: null, idempotencyKey: 'r100000000000000' })).toMatchObject({ status: 'refused', reason: 'idempotency_conflict' });
  });
});

describe('the same request stays the same (found by comparing with other ways of building this)', () => {
  const site = (o: { price?: () => number; user?: () => unknown; stock?: () => number; more?: object } = {}) => {
    let booked = 0;
    const a = createActions<unknown>({ standalone: true, onError: () => undefined, user: () => (o.user ? o.user() : { id: 'ann' }), ...o.more });
    a.define({ name: 'book', description: 'b', risk: 'purchase', access: 'signed-in', input: { night: { type: 'string' } }, terms: () => { if (o.stock && o.stock() - booked <= 0) throw new NotDone('Sold out.'); return { amountMinor: o.price?.() ?? 9500, currency: 'GBP' }; }, run: () => ({ reference: `B-${(booked += 1)}` }) });
    const send = post(a.http('/api/actions')); return { send: (b: object, h?: Record<string, string>) => send('book', b, h), n: () => booked };
  };
  it('when the price has moved since, with an id and without', async () => {
    for (const id of [{ request_id: 'r1' }, {}]) { let price = 9500; const s = site({ price: () => price }); await s.send({ night: 'x', ...id }); price = 9900; expect((await s.send({ night: 'x', ...id })).body).toEqual({ status: 'done', reference: 'B-1', already_done: true, done_at: expect.any(String), note: expect.stringContaining('Whether it still stands is not known here'), total: { amount_minor: 9500, currency: 'GBP', text: '£95.00' } }); expect(s.n()).toBe(1); }
  });
  it('when the last one is gone, because this person has it', async () => { const s = site({ stock: () => 1 }); await s.send({ night: 'x', request_id: 'r1' }); expect((await s.send({ night: 'x', request_id: 'r1' })).body).toMatchObject({ status: 'done', reference: 'B-1' }); });
  it('when the session has changed but the person has not; and it says so when it cannot tell who it is', async () => {
    let iat = 1; for (const k of ['id', 'sub', 'userId', 'user_id']) { const s = site({ user: () => ({ [k]: 'ann', iat: (iat += 1) }) }); await s.send({ night: 'x', request_id: 'r1' }); await s.send({ night: 'x', request_id: 'r1' }); expect([k, s.n()]).toEqual([k, 1]); }
    const errors: string[] = []; const s = site({ user: () => ({ account: 7, iat: (iat += 1) }), more: { onError: (e: Error) => errors.push(e.message) } }); expect((await s.send({ night: 'x' })).status).toBe(401); expect(s.n()).toBe(0); expect(errors[0]).toMatch(/userId: \(user\)/);
    const own = site({ user: () => ({ account: 7, iat: (iat += 1) }), more: { userId: (u: { account: number }) => u.account } }); await own.send({ night: 'x' }); await own.send({ night: 'x' }); expect(own.n()).toBe(1);
    const two = ['ann', 'bob']; const t = site({ user: () => ({ id: two.shift() }) }); await t.send({ night: 'x' }); await t.send({ night: 'x' }); expect(t.n()).toBe(2);
  });
  it('and an id that is no text is sent back, never ignored', async () => {
    const s = site(); for (const request_id of [7, '', null, {}, ['a'], true]) expect(await s.send({ night: 'x', request_id })).toMatchObject({ status: 422, body: { problems: [{ path: 'request_id' }] } }); expect(s.n()).toBe(0);
  });
});

describe('MCP, revision 2026-07-28', () => {
  const a = createActions({ standalone: true }); a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({ result: '9 to 5' }) });
  const http = a.http('/api/actions'); const V = '2026-07-28', META = { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'c', version: '1' } };
  const ask = (method: string, params: object, headers: Record<string, string | null> = {}) => post(http)('mcp', { jsonrpc: '2.0', id: 1, method, params }, Object.fromEntries(Object.entries({ 'mcp-protocol-version': V, 'mcp-method': method, ...headers }).filter((e): e is [string, string] => e[1] !== null)));
  const code = (r: { status: number; body: Body }) => [r.status, (r.body.error as { code: number } | undefined)?.code];
  it('answers a request that says everything it must', async () => {
    const r = await ask('tools/call', { name: 'hours', arguments: {}, _meta: META }, { 'mcp-name': 'hours' }); expect(r.status).toBe(200); expect(r.body.result).toMatchObject({ resultType: 'complete', structuredContent: { status: 'done', result: '9 to 5' } });
    expect((await ask('tools/call', { name: 'hours', arguments: {}, _meta: META }, { 'mcp-name': `=?base64?${Buffer.from('hours').toString('base64')}?=` })).status).toBe(200);
  });
  it('refuses what contradicts itself, what is missing, and what is no longer there', async () => {
    expect(code(await ask('tools/list', { _meta: META }, { 'mcp-protocol-version': '2025-11-25' }))).toEqual([400, -32020]);
    expect(code(await ask('tools/list', { _meta: META }, { 'mcp-protocol-version': null }))).toEqual([400, -32020]);
    for (const h of [{ 'mcp-method': 'TOOLS/LIST' }, { 'mcp-method': null }]) expect(code(await ask('tools/list', { _meta: META }, h))).toEqual([400, -32020]);
    for (const h of [{ 'mcp-name': 'other' }, {}]) expect(code(await ask('tools/call', { name: 'hours', arguments: {}, _meta: META }, h as Record<string, string>))).toEqual([400, -32020]);
    for (const m of [undefined, {}, { ...META, 'io.modelcontextprotocol/clientCapabilities': undefined }]) expect(code(await ask('tools/list', m ? { _meta: m } : {}))).toEqual([400, -32602]);
    for (const m of ['initialize', 'ping', 'resources/subscribe', 'nothing']) expect(code(await ask(m, { _meta: META }))).toEqual([404, -32601]);
    expect(code(await ask('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '1999-01-01' } }, { 'mcp-protocol-version': '1999-01-01' }))).toEqual([400, -32022]);
  });
});

describe('a request that was cut off', () => {
  const setup = (o: { find?: boolean; store?: Store } = {}) => {
    const orders = new Map<string, string>(); const state = { mode: 'ok' as 'ok' | 'dies before' | 'dies after' | 'not done' }; const store = o.store ?? memoryStore();
    const server = () => { const a = createActions({ standalone: true, store, onError: () => undefined }); a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 100, currency: 'GBP' }),
      run: (_i, c) => { if (state.mode === 'not done') throw new NotDone('Sold out.'); if (state.mode === 'dies before') throw new Error('killed'); orders.set(c.idempotencyKey, `O-${orders.size + 1}`); if (state.mode === 'dies after') throw new Error('connection lost'); return { reference: orders.get(c.idempotencyKey)! }; },
      ...(o.find ? { find: (key: string) => (orders.has(key) ? { reference: orders.get(key)! } : null) } : {}) }); return () => a.call('buy', {}, { via: 'rest', agent: 'x', user: null, idempotencyKey: 'k000000000000000' }); };
    return { orders, state, server };
  };
  it('is never guessed at; your records settle it', async () => {
    const blind = setup(); blind.state.mode = 'dies after'; expect(await blind.server()()).toMatchObject({ status: 'unknown' }); blind.state.mode = 'ok';
    expect(await blind.server()()).toMatchObject({ status: 'unknown' }); expect(blind.orders.size).toBe(1);
    const s = setup({ find: true }); s.state.mode = 'dies after'; expect(await s.server()()).toMatchObject({ status: 'unknown' }); s.state.mode = 'ok';
    // With what it came to, as agreed when it began (kept with the request's place since 25 December 2026): the answer to any other repeat says so too.
    expect(await s.server()()).toEqual({ status: 'done', reference: 'O-1', result: null, again: true, total: { amountMinor: 100, currency: 'GBP', text: '£1.00' } }); expect(s.orders.size).toBe(1);
  });
  it('that never happened can be sent again, but only once it is sure', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-20T12:00:00Z'), toFake: ['Date'] });
    const s = setup({ find: true }); s.state.mode = 'dies before'; await s.server()(); s.state.mode = 'ok';
    expect(await s.server()()).toMatchObject({ status: 'unknown' }); expect(s.orders.size).toBe(0);
    vi.setSystemTime(Date.parse('2026-12-20T12:11:00Z')); expect(await s.server()()).toMatchObject({ status: 'failed' }); expect(await s.server()()).toMatchObject({ status: 'done', reference: 'O-1', again: false });
  });
  it('a certain failure is free again at once', async () => { const s = setup(); s.state.mode = 'not done'; expect(await s.server()()).toMatchObject({ status: 'failed', message: 'Sold out.' }); s.state.mode = 'ok'; expect(await s.server()()).toMatchObject({ status: 'done' }); });
  it('a store that is away stops what only it protects', async () => {
    const away: Store = { claim: async () => { throw new Error('ECONNREFUSED'); }, swap: async () => { throw new Error('ECONNREFUSED'); } };
    const s = setup({ store: away }); expect(await s.server()()).toMatchObject({ status: 'unavailable' }); expect(s.orders.size).toBe(0);
  });
  it('a full memory refuses instead of forgetting', async () => { const m = memoryStore(2); await m.claim('a', '1', 60); await m.claim('b', '1', 60); await expect(m.claim('c', '1', 60)).rejects.toThrow(/full/); expect(await m.claim('a', '2', 60)).toBe('1'); });
  it('a table name is a table name', () => { expect(() => sqlStore(async () => [], { table: 'x; drop table y' })).toThrow(/not a table name/); expect(sqlStoreSchema('shop.actions')).toContain('create table if not exists shop.actions'); expect(sqlStoreSchema()).toContain('alter table herewide_actions enable row level security'); });
});

describe('found by an independent security review before anything was published', () => {
  const quiet = { standalone: true as const, onError: () => undefined };
  const LONG = (x: string) => x.padEnd(16, '0');
  it('an approval for one date is for that date, also when the schema makes objects of dates; what cannot be told apart is refused', async () => {
    const asked: string[] = []; const ok = new Set<string>(); const made: string[] = [];
    const a = createActions({ ...quiet, policy: (q) => { asked.push(q.termsHash); return ok.has(q.termsHash) ? 'allow' : 'wait'; } });
    a.define<{ night: Date }>({ name: 'book', description: 'b', risk: 'purchase', access: 'public', input: z.object({ night: z.string().pipe(z.coerce.date()) }) as never, terms: () => ({ amountMinor: 100, currency: 'GBP' }), run: ({ night }) => { made.push(night.toISOString().slice(0, 10)); return {}; } });
    const book = (night: string, id: string) => a.call('book', { night }, { via: 'rest', agent: 'x', user: null, idempotencyKey: LONG(id) });
    await book('2027-06-04', 'a'); ok.add(asked[0]!);
    expect(await book('2027-12-31', 'b')).toMatchObject({ status: 'waiting' }); expect(await book('2027-06-04', 'a')).toMatchObject({ status: 'done' }); expect(made).toEqual(['2027-06-04']);
    for (const also of [new Map([['to', 1]]), new Set([1]), new URL('https://x.example'), NaN, () => 1]) { const b = createActions(quiet); b.define({ name: 'x', description: 'x', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP', also }), run: () => ({}) }); expect(await b.call('x', {}, { via: 'rest', agent: 'x', user: null, idempotencyKey: LONG('k') })).toMatchObject({ status: 'failed' }); }
  });

  it('an operator’s keys are only at its one address: a file somebody can put elsewhere on that host proves nothing and is never fetched', async () => {
    const evil = generateKeyPairSync('ed25519'); const x = (evil.publicKey.export({ format: 'jwk' }) as { x: string }).x; const asked: string[] = [];
    const v = verifySignatures({ hosts: ['cabins.example'], trust: ['agent.example'], fetch: (async (u: string) => { asked.push(u); return Response.json({ keys: u.includes('well-known') ? [] : [{ kty: 'OKP', crv: 'Ed25519', x }] }); }) as never });
    for (const address of ['https://agent.example/uploads/me.json', 'https://agent.example/?n=1', 'https://agent.example/#a']) {
      const t = Math.floor(Date.now() / 1000), params = `("@authority" "signature-agent";key="a");created=${t};expires=${t + 60};keyid="${thumbprint(x)}";tag="web-bot-auth"`;
      const s = sign(null, Buffer.from(`"@authority": cabins.example\n"signature-agent";key="a": "${address}"\n"@signature-params": ${params}`), evil.privateKey).toString('base64');
      expect(await verdict(v(new Request('https://cabins.example/', { method: 'POST', headers: { 'signature-agent': `a="${address}"`, 'signature-input': `a=${params}`, signature: `a=:${s}:` } })))).toBe('bad');
    }
    expect(asked).toEqual([]);
  });

  it('one customer’s request id is never another’s: not under another name, for another action, nor looked up for a stranger', async () => {
    const keys: string[] = []; const orders = new Map<string, { reference: string; result: string }>(); let left = 1;
    const a = createActions<{ id: string }>({ ...quiet, user: userOf });
    for (const name of ['book_a', 'book_b']) a.define<{ c: string }>({ name, description: 'x', risk: 'purchase', access: 'public', input: { c: { type: 'string' } }, terms: ({ c }) => { if (c === 'last' && !left) throw new NotDone('Sold out.'); return { amountMinor: 1, currency: 'GBP' }; }, run: ({ c }, { idempotencyKey }) => { keys.push(idempotencyKey); if (c === 'last') left -= 1; const d = { reference: 'B1', result: 'door code 4711' }; orders.set(idempotencyKey, d); return d; }, find: (k) => orders.get(k) ?? null });
    const send = post(a.http('/api/actions'));
    await send('book_a', { c: 'x' }, { 'idempotency-key': '1', 'user-agent': 'claude' }); await send('book_a', { c: 'y' }, { 'idempotency-key': '1', 'user-agent': 'gpt' }); await send('book_a', { c: 'x' }, { 'idempotency-key': '1', cookie: '7' }); await send('book_b', { c: 'x' }, { 'idempotency-key': '1', cookie: '7' });
    expect(new Set(keys).size).toBe(4);
    await send('book_a', { c: 'last' }, { 'idempotency-key': 'v', 'user-agent': 'claude' });
    for (const agent of ['claude', 'evil']) expect(JSON.stringify((await send('book_a', { c: 'last' }, { 'idempotency-key': `w${agent}`, 'user-agent': agent })).body)).not.toContain('4711');
    const short = await a.http('/api/actions').POST(new Request('https://cabins.example/api/actions/book_a', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': '1' }, body: '{"c":"x"}' })); expect(short.status).toBe(422);
  });

  it('a name cannot switch the rules off: it is made safe first, and an answer that is no yes never opens what is public', async () => {
    const asked: Body[] = []; let status = 200;
    const a = createActions({ ...KEYS, onError: () => undefined, fetch: (async (_u: string, i: RequestInit) => { asked.push(JSON.parse(String(i.body)) as Body); return status === 200 ? Response.json({ decision: 'refuse', reason: 'action_off', decision_id: '1' }) : Response.json({ error: { message: 'no' } }, { status }); }) as never });
    a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({ result: 'open' }) });
    for (const agent of ['x'.repeat(301), 'me@evil.example', '\u0000<b>', '']) expect(await a.call('hours', {}, { via: 'mcp', agent, user: null })).toMatchObject({ status: 'refused' });
    for (const b of asked) if (b.agent !== undefined) expect(b.agent).toMatch(/^[\w.:/ -]{1,100}$/);
    for (status of [400, 401, 403, 422, 429]) expect(await a.call('hours', {}, { via: 'mcp', agent: 'x', user: null })).toMatchObject({ status: 'unavailable' });
    status = 200; expect((await a.call('hours', {}, { via: 'mcp', agent: 'x', user: null })).status).not.toBe('done'); // and nobody else got in meanwhile
  });

  it('nobody is nobody, whatever JavaScript calls it', async () => {
    for (const nobody of [false, '', 0, null, undefined, {}, NaN, { id: NaN }, { id: 2 ** 60 }, { id: '' }]) { const a = createActions<never>({ ...quiet, user: () => nobody as never }); a.define({ name: 'mine', description: 'm', risk: 'read', access: 'signed-in', input: {}, run: () => ({ result: 'private' }) }); expect([nobody, (await post(a.http('/api/actions'))('mine', {})).status]).toEqual([nobody, 401]); }
  });

  it('a read the owner wants to be asked about is approved each time, not once for ever', async () => {
    const keys: unknown[] = []; const reports: Body[] = []; let decision = 'allow';
    const a = createActions<{ id: string }>({ ...KEYS, user: userOf, onError: () => undefined, fetch: (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as Body; if (u.endsWith('/report')) { reports.push(b); return Response.json({}); } keys.push(b.idempotency_key); return Response.json({ decision, reason: 'x', decision_id: 'd1', approval_id: 'a1' }); }) as never });
    a.define({ name: 'export_all', description: 'x', risk: 'read', access: 'signed-in', input: {}, run: () => ({ result: 'all' }) }); const send = post(a.http('/api/actions'));
    await send('export_all', {}, { cookie: 'ada' }); await send('export_all', {}, { cookie: 'ada' }); expect(new Set(keys).size).toBe(2); expect(reports).toHaveLength(2);
    decision = 'duplicate'; expect((await send('export_all', {}, { cookie: 'ada' })).status).toBe(503);
  });

  it('a crowd of strangers is sent back before it uses up what people who are known need', async () => {
    const a = createActions<{ id: string }>({ ...quiet, user: userOf, perMinute: { publicReads: 5, unknownChanges: 3 } });
    a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({}) }); a.define({ name: 'hold', description: 'h', risk: 'write', access: 'public', input: {}, run: () => ({}) }); const send = post(a.http('/api/actions'));
    const got = async (n: string, h: (i: number) => Record<string, string>) => { const out: number[] = []; for (let i = 0; i < 8; i += 1) out.push((await send(n, {}, h(i))).status); return out.filter((x) => x === 200).length; };
    vi.useFakeTimers({ now: Date.parse('2026-12-20T12:00:05Z'), toFake: ['Date'] });
    expect([await got('hours', () => ({})), await got('hold', (i) => ({ 'idempotency-key': `k${i}` })), await got('hold', (i) => ({ cookie: `p${i}` })), await got('hours', () => ({ cookie: 'ada' }))]).toEqual([5, 3, 8, 8]);
    vi.setSystemTime(Date.parse('2026-12-20T12:01:05Z')); expect(await got('hours', () => ({}))).toBe(5);
  });

  it('two businesses in one store stay two', async () => {
    const store = memoryStore(); const b = (namespace: string) => { const a = createActions<{ id: string }>({ ...quiet, store, namespace }); a.define({ name: 'buy', description: 'b', risk: 'write', access: 'signed-in', input: {}, run: () => ({ result: namespace }) }); return a.call('buy', {}, { via: 'rest', agent: null, user: { id: '42' } }); };
    expect([await b('shop-a'), await b('shop-b')]).toMatchObject([{ result: 'shop-a', again: false }, { result: 'shop-b', again: false }]);
  });

  it('a signature that covers the body works all the way through the route', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519'); const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x; const body = '{"c":"x"}';
    const a = createActions(quiet); a.define({ name: 'trade', description: 't', risk: 'read', access: 'verified-agent', input: { c: { type: 'string' } }, run: ({ c }) => ({ result: c }) });
    const http = a.http('/api/actions', { agents: verifySignatures({ hosts: ['cabins.example'], trust: [{ name: 'agent.example', keys: [{ kty: 'OKP', crv: 'Ed25519', x }] }] }) });
    const t = Math.floor(Date.now() / 1000), digest = `sha-256=:${createHash('sha256').update(body).digest('base64')}:`, params = `("@authority" "signature-agent";key="a" "content-digest");created=${t};expires=${t + 60};keyid="${thumbprint(x)}";tag="web-bot-auth"`;
    const s = sign(null, Buffer.from(`"@authority": cabins.example\n"signature-agent";key="a": "https://agent.example"\n"content-digest": ${digest}\n"@signature-params": ${params}`), privateKey).toString('base64');
    const headers = { 'content-type': 'application/json', 'content-digest': digest, 'signature-agent': 'a="https://agent.example"', 'signature-input': `a=${params}`, signature: `a=:${s}:` };
    const send = (b: string) => http.POST(new Request('https://cabins.example/api/actions/trade', { method: 'POST', headers, body: b }));
    expect(await (await send(body)).json()).toEqual({ status: 'done', result: 'x' }); expect((await send('{"c":"y"}')).status).toBe(401);
  });

  it('a limit that would never be checked is refused when the action is defined', async () => {
    for (const bad of [{ type: 'integer', maximum: '3' }, { type: 'string', maxLength: '5' }, { type: 'string', enum: 'x' }, { type: 'string', pattern: 5 }, { type: 'array', items: { type: 'string' }, maxItems: 1.5 }, { type: 'number', multipleOf: 0 }]) expect(() => createActions(quiet).define({ name: 'x', description: 'd', risk: 'read', input: { a: bad }, run: () => ({}) })).toThrow(/must be/);
    for (const quantity of [NaN, 0, -1, 1.5, '3']) { const a = createActions({ ...quiet, limits: { currency: 'GBP', maxQuantity: 2 } }); a.define({ name: 'x', description: 'd', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP', quantity: quantity as number }), run: () => ({}) }); expect(await a.call('x', {}, { via: 'rest', agent: 'x', user: null, idempotencyKey: LONG('k') })).toMatchObject({ status: 'failed' }); }
  });
});

describe('found when the same reviewer tried to break the fixes', () => {
  const quiet = { standalone: true as const, onError: () => undefined };
  it('an approval is for what will be done: a word that means another thing tomorrow needs another one; a remark that changes nothing is no second order', async () => {
    let today = '2027-06-04'; const ok = new Set<string>(); const asked: string[] = []; const made: string[] = [];
    const a = createActions<{ id: string }>({ ...quiet, policy: (q) => { asked.push(q.termsHash); return ok.has(q.termsHash) ? 'allow' : 'wait'; } });
    a.define<{ cabin: string; night: string }>({ name: 'book', description: 'b', risk: 'purchase', access: 'signed-in', input: z.object({ cabin: z.string().trim(), night: z.string().overwrite((v) => (v === 'today' ? today : v)) }) as never, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: ({ night }) => { made.push(night); return { reference: `B-${made.length}` }; } });
    const book = (o: object) => a.call('book', { cabin: 'loch', night: 'today', ...o }, { via: 'rest', agent: 'x', user: { id: 'ann' } });
    await book({}); ok.add(asked[0]!); today = '2027-06-05'; expect(await book({})).toMatchObject({ status: 'waiting' }); today = '2027-06-04';
    expect(await book({})).toMatchObject({ status: 'done', reference: 'B-1' }); for (const same of [{ note: 'retry' }, { cabin: 'loch ' }]) expect(await book(same)).toMatchObject({ reference: 'B-1', again: true }); expect(made).toEqual(['2027-06-04']);
  });
  it('an agent whose signature does not hold is told to sign again, and is never taken for an unsigned one: its repeat is not another order', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-20T12:00:00Z'), toFake: ['Date'] });
    const pair = () => { const k = generateKeyPairSync('ed25519'); return { ...k, x: (k.publicKey.export({ format: 'jwk' }) as { x: string }).x }; }; const [one, two] = [pair(), pair()]; let published = [one.x]; let made = 0;
    const a = createActions(quiet); a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: () => ({ reference: `O-${(made += 1)}` }) });
    const http = a.http('/api/actions', { agents: verifySignatures({ hosts: ['cabins.example'], trust: ['agent.example'], fetch: (async () => Response.json({ keys: published.map((x) => ({ kty: 'OKP', crv: 'Ed25519', x })) })) as never }) });
    const request = (k: typeof one, t = Math.floor(Date.now() / 1000)) => { const params = `("@authority" "signature-agent";key="a");created=${t};expires=${t + 60};keyid="${thumbprint(k.x)}";tag="web-bot-auth"`; const s = sign(null, Buffer.from(`"@authority": cabins.example\n"signature-agent";key="a": "https://agent.example"\n"@signature-params": ${params}`), k.privateKey).toString('base64'); return () => http.POST(new Request('https://cabins.example/api/actions/buy', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'a-random-id-0001', 'signature-agent': 'a="https://agent.example"', 'signature-input': `a=${params}`, signature: `a=:${s}:` }, body: '{}' })); };
    const first = request(one); expect((await first()).status).toBe(200);
    published = [two.x]; expect((await request(two)()).status).toBe(401); expect(made).toBe(1); // a new key, not read yet
    vi.setSystemTime(Date.parse('2026-12-20T12:01:30Z')); expect(await (await request(two)()).json()).toMatchObject({ reference: 'O-1', already_done: true });
    expect((await first()).status).toBe(401); expect(made).toBe(1); // the old one again, after its time
  });
  it('two proven partners never become one, and a limit that is no number is told at the start', async () => {
    const a = createActions(quiet); a.define({ name: 'trade', description: 't', risk: 'read', access: (c) => c.agent === 'acme-partner', input: {}, run: () => ({ result: 'prices' }) });
    const as = (agent: string) => a.call('trade', {}, { via: 'rest', agent, identity: 'verified', user: null });
    expect(await as('acme-partner')).toMatchObject({ status: 'done' }); for (const n of ['acme(partner', 'acme partner', 'ACME-partner', `${'a'.repeat(101)}`, '']) expect(await as(n)).toMatchObject({ status: 'refused' });
    for (const limits of [{ currency: 'GBP', maxAmountMinor: NaN }, { currency: 'GBP', maxAmountMinor: 'abc' }, { currency: 'pounds' }, { currency: 'GBP', maxQuantity: 0 }]) expect(() => createActions({ ...quiet, limits: limits as never })).toThrow(/limits/);
    for (const perMinute of [{ unknownChanges: NaN }, { publicReads: 0 }]) expect(() => createActions({ ...quiet, perMinute })).toThrow(/above 0/);
  });
  it('told to slow down, public reading pauses and orders go on', async () => {
    const asked: string[] = []; const a = createActions({ ...KEYS, onError: () => undefined, timeoutMs: 300, fetch: (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as Body; if (u.endsWith('/report')) return Response.json({}); asked.push(String(b.risk)); return b.risk === 'read' ? Response.json({}, { status: 429 }) : Response.json({ decision: 'allow', reason: 'x', decision_id: '1' }); }) as never });
    a.define({ name: 'hours', description: 'h', risk: 'read', access: 'public', input: {}, run: () => ({}) }); a.define({ name: 'buy', description: 'b', risk: 'write', access: 'public', input: {}, run: () => ({}) });
    for (let i = 0; i < 20; i += 1) expect(await a.call('hours', {}, { via: 'rest', agent: 'x', user: null })).toMatchObject({ status: 'unavailable' });
    expect(await a.call('buy', {}, { via: 'rest', agent: 'x', user: null, idempotencyKey: 'a-random-id-0001' })).toMatchObject({ status: 'done' }); expect(asked).toEqual(['read', 'write']);
  });
});

it('an approval given to one stranger is not another’s, though both call themselves the same and ask for the same', async () => {
  const ok = new Set<string>(); const asked: string[] = []; const made: string[] = [];
  const a = createActions({ standalone: true, onError: () => undefined, policy: (q) => { asked.push(q.termsHash); return ok.has(q.termsHash) ? 'allow' : 'wait'; } });
  a.define({ name: 'buy', description: 'b', risk: 'purchase', access: 'public', input: {}, terms: () => ({ amountMinor: 1, currency: 'GBP' }), run: (_i, c) => { made.push(c.idempotencyKey); return {}; } });
  const buy = (id: string) => a.call('buy', {}, { via: 'mcp', agent: 'claude', user: null, idempotencyKey: id });
  await buy('a-random-id-of-ada'); ok.add(asked[0]!); expect(await buy('a-random-id-of-eve')).toMatchObject({ status: 'waiting' }); expect(await buy('a-random-id-of-ada')).toMatchObject({ status: 'done' }); expect(made).toHaveLength(1);
});

describe('what the browser is given', () => {
  it('keeps nothing in the browser’s storage, and a signed-in visitor’s requests carry no id of their own', async () => {
    const a = createActions<{ id: string }>({ standalone: true, user: userOf });
    a.define({ name: 'book', description: 'b', risk: 'write', access: 'public', untrusted: true, input: { diagnosis: { type: 'string' } }, run: () => ({}) });
    const http = a.http('/api/actions');
    const [anon, known] = [await (await get(http, '/webmcp.js')).text(), await (await get(http, '/webmcp.js', { cookie: 'ada' })).text()];
    for (const js of [anon, known]) { expect(js).not.toMatch(/sessionStorage|localStorage|indexedDB|document\.cookie|caches\./); expect(js).toContain('"untrustedContentHint":true'); expect(() => new (Object.getPrototypeOf(async () => undefined).constructor as FunctionConstructor)(js)).not.toThrow(); }
    expect(anon).toContain('ids.set'); expect(known).not.toContain('randomUUID'); expect(known).not.toContain('ada');
  });
});
