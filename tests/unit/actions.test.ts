/**
 * HereWide Actions (packages/cli/src/actions), one definition behind REST, MCP and WebMCP. HereWide itself is a stand-in here that keeps the same promises as
 * /v1/agent-actions (one allow per key, approvals bound to terms); the real service is used in an integration test of its own. MCP is spoken by the
 * official TypeScript client. What must hold: the business's price counts, not the agent's; nothing runs without an answer; nothing runs twice; what an agent
 * is told is true.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createActions, NotDone, type ActionsOptions } from '../../src/actions/index';
import { webmcpScript } from '../../src/actions/http';
import { inputShape, problemsOf } from '../../src/actions/schema';

type Body = Record<string, unknown>;
/** A stand-in for /v1/agent-actions with the promises the real one keeps. */
function herewide(rules: { askAbove?: number; blocked?: string[]; down?: boolean } = {}) {
  const seen: Array<{ path: string; body: Body }> = [];
  const keys = new Map<string, { terms: string; state: string; reference?: unknown }>(); const ids = new Map<string, string>(); const approved = new Set<string>(); let n = 0;
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (rules.down) throw new TypeError('fetch failed');
    const path = new URL(String(url)).pathname; const b = JSON.parse(String(init!.body)) as Body; seen.push({ path, body: b });
    const say = (decision: string, reason: string, more: Body = {}) => { const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`; if (decision === 'allow' && b.risk !== 'read') { keys.set(String(b.idempotency_key), { terms: String(b.terms_hash), state: 'held' }); ids.set(id, String(b.idempotency_key)); } return Response.json({ decision, reason, decision_id: id, ...more }); };
    if (path.endsWith('/report')) { const k = ids.get(String(b.decision_id))!; if (b.outcome === 'failed') keys.delete(k); else Object.assign(keys.get(k)!, { state: String(b.outcome), reference: b.reference }); return Response.json({ recorded: true }); }
    if (path.endsWith('/conversions')) return Response.json({ recorded: true, problems: [] }, { status: 201 });
    if (rules.blocked?.includes(String(b.agent))) return say('refuse', 'agent_blocked');
    if (b.risk === 'read') return say('allow', 'within_rules');
    const prior = keys.get(String(b.idempotency_key));
    if (prior) return prior.terms !== b.terms_hash ? say('refuse', 'idempotency_conflict') : say('duplicate', prior.state === 'done' ? 'already_done' : prior.state === 'unknown' ? 'outcome_unknown' : 'in_progress', prior.state === 'done' ? { reference: prior.reference } : {});
    if (rules.askAbove !== undefined && Number(b.amount_minor) > rules.askAbove && !approved.has(String(b.terms_hash))) return say('ask', 'over_approval_amount');
    return say('allow', 'within_rules');
  });
  return { send: send as unknown as typeof fetch, seen, approve: (terms: unknown) => approved.add(String(terms)), rules };
}

function shop(h = herewide(), o: Partial<ActionsOptions<{ id: string }>> = {}) {
  const s0 = o;
  const made: Array<{ cabin: string; night: string; key: string }> = [];
  const state = { price: 12000, fail: null as Error | null, wait: 0 };
  const actions = createActions<{ id: string }>({ projectKey: `pk_${'a'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: h.send, ...o });
  const book = actions.define({
    name: 'book_cabin', description: 'Books one night in a cabin.', risk: 'purchase', rule: 'book', access: 'public',
    input: z.object({ cabin: z.enum(['loch', 'glen']), night: z.iso.date() }),
    terms: ({ cabin }) => ({ amountMinor: state.price, currency: 'GBP', quantity: 1, summary: `${cabin} cabin` }),
    run: async ({ cabin, night }, { idempotencyKey }) => { if (state.wait) await new Promise((r) => setTimeout(r, state.wait)); if (state.fail) throw state.fail; made.push({ cabin, night, key: idempotencyKey }); return { reference: `B-${made.length}`, result: { cabin, night } }; },
  });
  actions.define({ name: 'free_nights', description: 'Lists free nights.', risk: 'read', rule: 'browse', access: 'public', input: { cabin: { type: 'string', enum: ['loch', 'glen'] } }, run: ({ cabin }) => ({ result: { cabin, nights: ['2027-06-04'] } }) });
  const http = actions.http('/api/actions', { website: (r) => r.headers.get('x-form-token') === 'mine' });
  const rest = async (name: string, body: unknown, given: Record<string, string> = {}) => { const headers = 'idempotency-key' in given ? { ...given, 'idempotency-key': given['idempotency-key']!.padEnd(16, '0') } : given; const r = await http.POST(new Request(`https://cabins.example/api/actions/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'ShopBot/2.1', ...('idempotency-key' in headers || headers.bare || s0.user ? {} : { 'idempotency-key': `same-request-for:${JSON.stringify(body)}`.replace(/\s/g, "_") }), ...headers }, body: JSON.stringify(body) })); return { status: r.status, body: (await r.json()) as Body }; };
  return { h, actions, book, http, rest, made, state };
}
const NIGHT = { cabin: 'loch', night: '2027-06-04' };

describe('one definition, every way in', () => {
  it('REST: your price and your agent name are asked about, the order is made once and reported', async () => {
    const s = shop();
    expect(await s.rest('book_cabin', NIGHT, { 'idempotency-key': 'r-1' })).toEqual({ status: 200, body: { status: 'done', reference: 'B-1', result: NIGHT, total: { amount_minor: 12000, currency: 'GBP', text: '£120.00' } } });
    expect(s.h.seen.map((x) => x.path)).toEqual(['/v1/agent-actions/decide', '/v1/agent-actions/report']);
    expect(s.h.seen[0]!.body).toMatchObject({ action: 'book', risk: 'purchase', agent: 'ShopBot', protocol: 'rest', amount_minor: 12000, currency: 'GBP', quantity: 1, idempotency_key: expect.stringMatching(/^[\w-]{43}$/), summary: 'loch cabin' });
    expect(JSON.stringify(s.h.seen)).not.toContain('2027-06-04'); // what was asked for never leaves
    expect(s.h.seen[1]!.body).toMatchObject({ outcome: 'done', reference: 'B-1' });
    expect(s.made).toEqual([{ ...NIGHT, key: s.h.seen[0]!.body.idempotency_key }]); // the same one for your payment provider
  });

  describe('MCP, spoken by the official client', () => {
    let server: Server | null = null;
    afterAll(() => server?.close());
    it('lists the same actions and runs them under the same rules', async () => {
      const s = shop(herewide({ askAbove: 10000 }));
      server = createServer(async (q, a) => {
        const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer);
        const r = await s.http.handler(new Request(`http://127.0.0.1${q.url}`, { method: q.method, headers: q.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
        a.writeHead(r.status, Object.fromEntries(r.headers)); a.end(Buffer.from(await r.arrayBuffer()));
      });
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
      const client = new Client({ name: 'assistant', version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/actions/mcp`)));
      const { tools } = await client.listTools();
      expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([['book_cabin', false], ['free_nights', true]]);
      expect(tools[0]!.inputSchema.properties).toHaveProperty('request_id');
      expect((await client.callTool({ name: 'free_nights', arguments: { cabin: 'loch' } })).structuredContent).toEqual({ status: 'done', result: { cabin: 'loch', nights: ['2027-06-04'] } });
      const order = () => client.callTool({ name: 'book_cabin', arguments: { ...NIGHT, request_id: 'q-1-7f3a9c2e5b8d' } });
      const asked = await order();
      expect(asked.structuredContent).toMatchObject({ status: 'waiting' }); expect(asked.isError).toBeFalsy(); expect(s.made).toEqual([]);
      s.h.approve(s.h.seen.at(-1)!.body.terms_hash);
      expect((await order()).structuredContent).toMatchObject({ status: 'done', reference: 'B-1' });
      expect((await order()).structuredContent).toMatchObject({ status: 'done', reference: 'B-1', already_done: true });
      const wrong = await client.callTool({ name: 'book_cabin', arguments: { cabin: 'moon', night: '2027-02-30' } });
      expect(wrong.isError).toBe(true); expect((wrong.structuredContent as { problems: unknown[] }).problems).toHaveLength(2);
      expect(s.made).toHaveLength(1);
      await client.close();
    });
  });

  it('the website uses the same function, without the rules for agents, and an agent cannot pass itself off as the website', async () => {
    const s = shop(herewide({ askAbove: 0 }));
    expect(await s.book(NIGHT as never, { user: { id: 'u1' } })).toMatchObject({ status: 'done', reference: 'B-1' });
    expect((await s.rest('book_cabin', { ...NIGHT, night: '2027-06-05' }, { 'x-form-token': 'mine' })).body.status).toBe('done');
    expect(s.h.seen).toEqual([]);
    expect((await s.rest('book_cabin', { ...NIGHT, night: '2027-06-06' }, { 'x-herewide-via': 'webmcp', 'x-form-token': 'mine' })).status).toBe(202);
  });

  it('describes itself as OpenAPI and as a WebMCP script that cannot break out of its page', async () => {
    const s = shop();
    s.actions.define({ name: 'odd', description: 'Says </script><script>alert(1)</script> \u2028', risk: 'read', access: 'public', input: {}, run: () => ({}) });
    const doc = await (await s.http.GET(new Request('https://cabins.example/api/actions/openapi.json'))).json();
    expect(Object.keys(doc.paths)).toEqual(['/api/actions/book_cabin', '/api/actions/free_nights', '/api/actions/odd']);
    const js = webmcpScript(s.actions.list(), '/api/actions');
    expect(js).not.toContain('</script>');
    expect(() => new (Object.getPrototypeOf(async () => undefined).constructor as FunctionConstructor)(js)).not.toThrow();
  });
});

describe('never twice, never without an answer', () => {
  it('the same request again gives the first answer; the same id for something else is refused', async () => {
    const s = shop();
    const one = () => s.rest('book_cabin', NIGHT, { 'idempotency-key': 'r-1' });
    expect((await one()).body).toEqual({ status: 'done', reference: 'B-1', result: NIGHT, total: { amount_minor: 12000, currency: 'GBP', text: '£120.00' } });
    expect((await one()).body).toEqual({ status: 'done', reference: 'B-1', result: NIGHT, already_done: true, done_at: expect.any(String), note: expect.stringContaining('Whether it still stands is not known here'), total: { amount_minor: 12000, currency: 'GBP', text: '£120.00' } });
    expect((await s.rest('book_cabin', { ...NIGHT, cabin: 'glen' }, { 'idempotency-key': 'r-1' })).body).toMatchObject({ status: 'refused', reason: 'idempotency_conflict' });
    expect(s.made).toHaveLength(1);
  });

  it('twenty copies at the same moment, and a server that restarts and remembers nothing, make one order', async () => {
    const h = herewide(); const s = shop(h); s.state.wait = 20;
    const all = await Promise.all(Array.from({ length: 20 }, () => s.rest('book_cabin', NIGHT)));
    expect(new Set(all.map((x) => x.body.reference))).toEqual(new Set(['B-1'])); expect(s.made).toHaveLength(1);
    const restarted = shop(h);
    expect((await restarted.rest('book_cabin', NIGHT)).body).toEqual({ status: 'done', reference: 'B-1', already_done: true, note: expect.stringContaining('Whether it still stands is not known here') }); // the number of the first time, from HereWide: when it was done is not known to this server
    expect(restarted.made).toEqual([]);
  });

  it('a price that moved between approval and order needs a new approval', async () => {
    const s = shop(herewide({ askAbove: 10000 }));
    const one = () => s.rest('book_cabin', NIGHT, { 'idempotency-key': 'r-1' });
    expect((await one()).status).toBe(202); s.h.approve(s.h.seen.at(-1)!.body.terms_hash);
    s.state.price = 15000;
    expect((await one()).status).toBe(202); expect(s.made).toEqual([]);
  });

  it('when HereWide cannot be reached, reading goes on and nothing is ordered', async () => {
    const errors: string[] = [];
    const s = shop(herewide({ down: true }), { onError: (_e, a) => errors.push(`${a.action}:${a.step}`) });
    expect((await s.rest('free_nights', { cabin: 'glen' })).status).toBe(200);
    expect(await s.rest('book_cabin', NIGHT)).toMatchObject({ status: 503, body: { status: 'unavailable' } });
    expect(s.made).toEqual([]); expect(errors).toEqual(['free_nights:decide', 'book_cabin:decide']);
    s.h.rules.down = false;
    expect((await s.rest('book_cabin', NIGHT)).body.status).toBe('done');
  });

  it('a certain failure can be tried again; an uncertain one never is', async () => {
    const s = shop(herewide(), { onError: () => undefined });
    s.state.fail = new NotDone('That night has just gone.');
    expect(await s.rest('book_cabin', NIGHT)).toEqual({ status: 409, body: { status: 'failed', message: 'That night has just gone.' } });
    s.state.fail = new Error('socket hang up at 10.0.0.7');
    const lost = await s.rest('book_cabin', NIGHT);
    expect(lost.body.status).toBe('unknown'); expect(JSON.stringify(lost)).not.toContain('10.0.0.7');
    s.state.fail = null;
    expect((await s.rest('book_cabin', NIGHT)).body.status).toBe('unknown');
    expect(s.made).toEqual([]);
  });

  it('a refusal by the business stops it, with a sentence the agent can pass on', async () => {
    const s = shop(herewide({ blocked: ['ShopBot'] }));
    expect(await s.rest('book_cabin', NIGHT)).toEqual({ status: 403, body: { status: 'refused', reason: 'agent_blocked', message: 'This business has turned this assistant away. Only the business can let it in again; its customers can still do this themselves on its website.' } });
    expect(s.made).toEqual([]);
  });

  it('an order can also arrive as a confirmed sale with its facts', async () => {
    const s = shop();
    s.actions.define({ name: 'buy_lamp', description: 'Buys a lamp.', risk: 'purchase', rule: 'buy', access: 'public', input: {}, terms: () => ({ amountMinor: 4500, currency: 'GBP' }), run: () => ({ reference: 'O/1', sale: { lines: [{ item: 'lamp', unitAmountMinor: 4500, available: 3 }], chargedMinor: 4500 } }) });
    await s.rest('buy_lamp', {});
    expect(s.h.seen.at(-1)).toMatchObject({ path: '/v1/analytics/conversions', body: { reference: 'O_1', kind: 'purchase', amount_minor: 4500, charged_minor: 4500, lines: [{ item: 'lamp', available: 3 }] } });
  });
});

describe('two customers are never taken for one', () => {
  it('without an id and without a sign-in, an order is sent back; with either, it is made', async () => {
    const s = shop();
    const r = await s.rest('book_cabin', NIGHT, { bare: '1' });
    expect(r).toMatchObject({ status: 422, body: { status: 'invalid', problems: [{ path: 'request_id' }] } }); expect(s.made).toEqual([]);
    expect((await s.rest('book_cabin', NIGHT, { 'idempotency-key': 'ada' })).body.reference).toBe('B-1');
    expect((await s.rest('book_cabin', NIGHT, { 'idempotency-key': 'grace' })).body.reference).toBe('B-2');
    expect((await s.rest('free_nights', { cabin: 'loch' }, { bare: '1' })).status).toBe(200);
    const known = shop(herewide(), { user: (q) => ({ id: q.headers.get('cookie')! }) });
    expect((await known.rest('book_cabin', NIGHT, { cookie: 'ada' })).body.reference).toBe('B-1');
    expect((await known.rest('book_cabin', NIGHT, { cookie: 'ada' })).body).toMatchObject({ reference: 'B-1', already_done: true });
    expect((await known.rest('book_cabin', NIGHT, { cookie: 'grace' })).body.reference).toBe('B-2');
  });
  it('a body with a length is read at once and means the same as one that arrives in pieces; too large a length is refused', async () => {
    const s = shop(); const post = (body: BodyInit, headers: Record<string, string> = {}) => s.http.POST(new Request('https://cabins.example/api/actions/free_nights', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, duplex: 'half' } as RequestInit));
    const whole = '{"cabin":"loch"}';
    const bytes = new TextEncoder().encode(whole);
    expect((await post(whole, { 'content-length': String(bytes.length) })).status).toBe(200);
    expect((await post(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }), {})).status).toBe(200);
    expect((await post('{"cabin":', { 'content-length': '10' })).status).toBe(400);
    expect((await post(whole, { 'content-length': String(300 * 1024) })).status).toBe(413);
  });
  it('a body without a length is refused while it arrives, not afterwards; a host that is not yours is not served', async () => {
    const s = shop(); let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(64 * 1024).fill(32)); } });
    const r = await s.http.POST(new Request('https://cabins.example/api/actions/book_cabin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: endless, duplex: 'half' } as RequestInit));
    expect(r.status).toBe(413); expect(pulled).toBeLessThan(10);
    const only = s.actions.http('/api/actions', { hosts: ['cabins.example'] });
    const at = (host: string) => only.POST(new Request(`https://${host}/api/actions/free_nights`, { method: 'POST', headers: { 'content-type': 'application/json', host, origin: `https://${host}` }, body: '{"cabin":"loch"}' }));
    expect([(await at('cabins.example')).status, (await at('evil.example')).status]).toEqual([200, 421]);
  });
});

describe('who may ask', () => {
  it('another website cannot use a visitor’s session, and only JSON is read', async () => {
    const s = shop();
    expect((await s.rest('book_cabin', NIGHT, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await s.rest('book_cabin', NIGHT, { origin: 'https://cabins.example' })).status).toBe(200);
    expect((await s.rest('book_cabin', NIGHT, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(s.made).toHaveLength(1);
  });
  it('your own sign-in decides who the user is, and can refuse', async () => {
    const s = shop(herewide(), { user: (r) => { if (!r.headers.get('cookie')) throw new Error('no'); return { id: 'u1' }; } });
    expect((await s.rest('book_cabin', NIGHT)).status).toBe(401);
    expect((await s.rest('book_cabin', NIGHT, { cookie: 's=1' })).status).toBe(200);
  });
  it('the same request id from two people is never one answer', async () => {
    const s = shop(herewide(), { user: (r) => ({ id: r.headers.get('cookie')! }) });
    expect((await s.rest('book_cabin', NIGHT, { cookie: 'a', 'idempotency-key': '1' })).body.reference).toBe('B-1');
    expect((await s.rest('book_cabin', NIGHT, { cookie: 'b', 'idempotency-key': '1' })).body).toMatchObject({ status: 'done', reference: 'B-2' }); // an assistant may number everybody's requests alike
  });
});

describe('mistakes are told when the action is defined, not when a customer calls', () => {
  const d = (o: object) => () => shop().actions.define({ name: 'x', description: 'd', risk: 'read', input: {}, run: () => ({}), ...o } as never);
  it.each([
    ['a purchase without terms', { risk: 'purchase' }, /needs terms/], ['a name', { name: 'Book Cabin' }, /not an action name/], ['a taken name', { name: 'free_nights' }, /defined twice/], ['its own addresses', { name: 'mcp' }, /address of its own/],
    ['a change under the rule for reading', { risk: 'write', rule: 'browse' }, /cannot follow the rule for reading/], ['a keyword nobody would check', { input: { a: { type: 'string', contentEncoding: 'base64' } } }, /contentEncoding/], ['no description', { description: '' }, /needs a description/],
  ])('%s', (_n, o, why) => { expect(d(o)).toThrow(why); });
  it('needs its keys', () => { expect(() => createActions({ projectKey: 'x', apiKey: 'k' })).toThrow(/HEREWIDE_PROJECT_KEY/); expect(() => createActions({ projectKey: `pk_${'a'.repeat(24)}`, apiKey: '' })).toThrow(/HEREWIDE_API_KEY/); });
});

describe('plain JSON Schema is checked', () => {
  const s = inputShape({ type: 'object', required: ['n', 'when'], properties: { n: { type: 'integer', minimum: 1, maximum: 5 }, when: { type: 'string', format: 'date' }, tags: { type: 'array', items: { type: 'string', maxLength: 3 }, maxItems: 2, uniqueItems: true }, at: { type: 'object', properties: { code: { type: 'string', pattern: '^[A-Z]{2}$' } }, required: ['code'] } } });
  it.each([
    [{ n: 1, when: '2027-02-28' }, []], [{ n: 0, when: '2027-02-30' }, ['n', 'when']], [{ n: 1.5, when: 'x' }, ['n', 'when']], [{}, ['n', 'when']], [{ n: 2, when: '2027-01-01', more: 1 }, ['more']],
    [{ n: 2, when: '2027-01-01', tags: ['a', 'a'] }, ['tags']], [{ n: 2, when: '2027-01-01', tags: ['long'] }, ['tags[0]']], [{ n: 2, when: '2027-01-01', at: { code: 'gb' } }, ['at.code']], [{ n: '2', when: 3 }, ['n', 'when']], [[], ['input']], ['x', ['input']],
  ])('%j', async (v, paths) => { const r = await s.check(v); expect(r.ok ? [] : r.problems.map((p) => p.path)).toEqual(paths); });
  it('never lets text without an end through', () => expect(problemsOf({ type: 'string' }, 'x'.repeat(10_001))).toHaveLength(1));
  it('is not fooled by names every object has', async () => { expect((await s.check({ n: 1, when: '2027-01-01', constructor: 1 })).ok).toBe(false); expect((await s.check(JSON.parse('{"n":1,"when":"2027-01-01","__proto__":{"x":1}}'))).ok).toBe(false); });
});

describe('the checks that run on every request give the same answers as before they were made faster', () => {
  it('counts a letter outside the basic plane once, as a person would', () => {
    const s = { type: 'string', maxLength: 3 };
    expect(problemsOf(s, '😀😀😀')).toEqual([]);
    expect(problemsOf(s, '😀😀😀😀')).toHaveLength(1);
    expect(problemsOf(s, 'a\ud83d\ud83d')).toEqual([]); // two lone halves are two letters
    expect(problemsOf({ type: 'string', minLength: 2 }, '😀')).toHaveLength(1);
  });
  it('keeps a pattern and a choice of words enforced on every call, not only the first', () => {
    const s = { type: 'object', required: ['m', 'c'], properties: { m: { type: 'string', pattern: '^\\d{4}-\\d{2}$' }, c: { type: 'string', enum: ['loch', 'glen'] } }, additionalProperties: false };
    for (let i = 0; i < 3; i += 1) {
      expect(problemsOf(s, { m: '2027-06', c: 'loch' })).toEqual([]);
      expect(problemsOf(s, { m: '2027-6', c: 'loch' }).map((p) => p.path)).toEqual(['m']);
      expect(problemsOf(s, { m: '2027-06', c: 'lake' }).map((p) => p.path)).toEqual(['c']);
    }
  });
  it('still tells two different orders apart, and the same order the same, whatever order the fields come in', async () => {
    const seen: string[] = [];
    const a = createActions<{ id: string }>({ standalone: true, user: () => ({ id: 'ann' }), policy: ({ termsHash }) => { seen.push(termsHash); return 'allow'; } });
    a.define<{ x: string; y: number }>({ name: 'look', description: 'Looks.', risk: 'read', access: 'signed-in', input: { x: { type: 'string' }, y: { type: 'integer' } }, terms: async () => ({}), run: async () => ({ result: {} }) });
    const user = { id: 'ann' };
    await a.call('look', { x: 'a', y: 1 }, { via: 'rest', agent: null, user });
    await a.call('look', { y: 1, x: 'a' }, { via: 'rest', agent: null, user });
    await a.call('look', { x: 'a', y: 2 }, { via: 'rest', agent: null, user });
    await a.call('look', { x: 'a', y: 1 }, { via: 'rest', agent: null, user: { id: 'bob' } });
    expect(seen[0]).toBe(seen[1]);
    expect(new Set(seen).size).toBe(3);
  });
});
