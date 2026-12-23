/**
 * Actions that produce business outcomes (packages/cli/src/actions, `outcome` on a definition). HereWide is a stand-in that answers like /v1/agent-actions
 * and /v1/analytics/outcomes. What must hold: a done request is one confirmed outcome, keyed by the request id, so retries are never counted twice; NotDone is
 * failed and an unknown end is attempted, under the same key; it is tied to the agent action and the way it came in; nothing of the input is sent; an
 * action without `outcome`, and an action on its own, send nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { reportOutcome } from '../../src/actions/index';
import { createActions, NotDone } from '../../src/actions/index';

type Body = Record<string, unknown>;
function herewide() {
  const seen: Array<{ path: string; body: Body }> = [];
  let n = 0;
  const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init!.body)) as Body;
    seen.push({ path, body });
    if (path.endsWith('/decide')) return Response.json({ decision: 'allow', reason: 'within_rules', decision_id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
    if (path.endsWith('/report')) return Response.json({ recorded: true });
    if (path.endsWith('/outcomes')) return Response.json({ recorded: true, change: 'new' }, { status: 201 });
    return Response.json({}, { status: 404 });
  });
  return { send: send as unknown as typeof fetch, seen, outcomes: () => seen.filter((x) => x.path === '/v1/analytics/outcomes').map((x) => x.body) };
}

function firm(h = herewide(), standalone = false) {
  const state = { fail: null as Error | null };
  const actions = createActions(standalone ? { standalone: true } : { projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: h.send, onError: () => undefined });
  actions.define({
    name: 'send_enquiry', description: 'Sends an enquiry about a listing.', risk: 'write', access: 'public', outcome: 'enquiry_submitted',
    input: z.object({ listing: z.string(), message: z.string() }),
    run: async () => { if (state.fail) throw state.fail; return { reference: 'ENQ-77', attribution: { utmSource: 'newsletter', release: 'v3', visitorId: 'not an id!' } }; },
  });
  actions.define({
    name: 'book_viewing', description: 'Books a viewing.', risk: 'purchase', rule: 'book', access: 'public', outcome: 'booking_confirmed',
    input: z.object({ day: z.string() }), terms: () => ({ amountMinor: 2500, currency: 'GBP', quantity: 1 }), run: async () => ({ reference: 'BK-1' }),
  });
  actions.define({ name: 'ask_question', description: 'Asks a question.', risk: 'write', access: 'public', input: z.object({ q: z.string() }), run: async () => ({ reference: 'Q-1' }) });
  const http = actions.http('/api/actions');
  const call = async (name: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await http.POST(new Request(`https://firm.example/api/actions/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'ShopBot/2.1', ...headers }, body: JSON.stringify(body) }));
    return (await r.json()) as Body;
  };
  return { h, actions, call, state };
}
const ENQ = { listing: 'forklift-12', message: 'Is it still for sale? Call me on 07700 900123, Sam' };

describe('actions that produce business outcomes', () => {
  it('a done enquiry is one confirmed outcome, tied to the agent action and the way it came in, with nothing of the input', async () => {
    const f = firm();
    expect(await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0001' })).toMatchObject({ status: 'done', reference: 'ENQ-77' });
    const [o] = f.h.outcomes();
    expect(o).toEqual({
      project_key: `pk_${'b'.repeat(24)}`, type: 'enquiry_submitted', state: 'confirmed', idempotency_key: expect.stringMatching(/^act:[\w-]{43}$/), reference: 'ENQ-77',
      attribution: { agent_action_id: '00000000-0000-4000-8000-000000000001', via: 'rest', agent: 'ShopBot', agent_verified: false, utm_source: 'newsletter', release: 'v3' },
    });
    const sent = JSON.stringify(f.h.seen);
    for (const secret of ['07700', 'Sam', 'forklift-12', 'Is it still', 'not an id']) expect(sent).not.toContain(secret);
  });

  it('a retry of the same request is the same outcome key; a new request is a new one', async () => {
    const f = firm();
    await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0002' });
    await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0002' }); // answered from the store: nothing runs, nothing is sent again
    await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0003' });
    const keys = f.h.outcomes().map((o) => o.idempotency_key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it('NotDone is failed, an unknown end is attempted, and a later success moves the same key on', async () => {
    const f = firm();
    f.state.fail = new NotDone('That listing has been sold.');
    expect(await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0004' })).toMatchObject({ status: 'failed' });
    f.state.fail = null;
    expect(await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0004' })).toMatchObject({ status: 'done' });
    const [a, b] = f.h.outcomes();
    expect([a!.state, b!.state]).toEqual(['failed', 'confirmed']);
    expect(a!.idempotency_key).toBe(b!.idempotency_key);
    f.state.fail = new Error('database went away');
    expect(await f.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0005' })).toMatchObject({ status: 'unknown' });
    expect(f.h.outcomes().at(-1)).toMatchObject({ state: 'attempted' });
  });

  it('a booking carries the amount of its terms; an action without outcome and an action on its own send none', async () => {
    const f = firm();
    await f.call('book_viewing', { day: 'monday' }, { 'idempotency-key': 'booking-request-0001' });
    expect(f.h.outcomes()[0]).toMatchObject({ type: 'booking_confirmed', state: 'confirmed', amount_minor: 2500, currency: 'GBP', reference: 'BK-1' });
    await f.call('ask_question', { q: 'hello' }, { 'idempotency-key': 'question-request-0001' });
    expect(f.h.outcomes()).toHaveLength(1);
    const alone = firm(herewide(), true);
    expect(await alone.call('send_enquiry', ENQ, { 'idempotency-key': 'enquiry-request-0006' })).toMatchObject({ status: 'done' });
    expect(alone.h.seen).toHaveLength(0);
  });

  it('refuses an outcome that is not one, or one on an action that only reads', () => {
    const a = createActions({ standalone: true });
    expect(() => a.define({ name: 'x', description: 'x', risk: 'write', access: 'public', input: {}, outcome: 'sale' as never, run: () => ({}) })).toThrow(/outcome is one of/);
    expect(() => a.define({ name: 'y', description: 'y', risk: 'read', access: 'public', input: {}, outcome: 'enquiry_submitted', run: () => ({}) })).toThrow(/only reads/);
  });
});

describe('a HereWide that does not know confirmed outcomes yet', () => {
  it('a refused outcome is a line in the log: the booking stands, is reported as done, and is not made twice', async () => {
    const h = herewide();
    const older = (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith('/outcomes')) { void h.send(url as string, init); return Response.json({ error: { code: 'invalid_request' } }, { status: 400 }); }
      return h.send(url as string, init);
    }) as typeof fetch;
    const errors: string[] = [];
    let made = 0;
    const actions = createActions({ projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: older, onError: (e: unknown) => { errors.push(String(e)); } });
    actions.define({ name: 'book', description: 'Books.', risk: 'write', access: 'public', outcome: 'booking_confirmed', input: z.object({ day: z.string() }), run: async () => { made += 1; return { reference: 'BK-9' }; } });
    const send = async () => (await (await actions.http('/api/actions').POST(new Request('https://firm.example/api/actions/book', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'one-booking-only-1' }, body: JSON.stringify({ day: 'Monday' }) }))).json()) as Body;
    expect(await send()).toMatchObject({ status: 'done', reference: 'BK-9' });
    expect(await send()).toMatchObject({ status: 'done', reference: 'BK-9' });
    await expect.poll(() => errors.join(' ')).toMatch(/HereWide answered 400 to the confirmed outcome of book/);
    expect(made).toBe(1);
    expect(h.seen.some((x) => x.path.endsWith('/report') && x.body.outcome === 'done')).toBe(true);
  });
});

describe('a slow HereWide never delays the answer', () => {
  it('the outcome is sent after the answer: a 3-second outcome endpoint does not hold the caller', async () => {
    const h = herewide();
    const slow = (async (url: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(url)).pathname.endsWith('/outcomes')) await new Promise((r) => setTimeout(r, 3000));
      return h.send(url as string, init);
    }) as typeof fetch;
    const f = firm({ ...h, send: slow });
    const started = Date.now();
    const out = await f.call('send_enquiry', { listing: 'L-1', message: 'Is it still for sale?' }, { 'idempotency-key': 'enquiry-request-slow1' });
    expect(out.status).toBe('done');
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('reportOutcome: an outcome from anywhere in your server code', () => {
  it('sends only the allowed fields, refuses wrong ones before sending, and answers HereWide\'s status', async () => {
    const h = herewide();
    const keys = { projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: h.send };
    const a = await reportOutcome({ ...keys, type: 'enquiry_submitted', idempotencyKey: 'enq-1042', reference: 'ENQ-1042', attribution: { visitorId: 'v_0123456789abcdef', via: 'website' } });
    expect(a).toEqual({ recorded: true, change: 'new', status: 201 });
    expect(h.outcomes()).toEqual([{ project_key: keys.projectKey, type: 'enquiry_submitted', state: 'confirmed', idempotency_key: 'enq-1042', reference: 'ENQ-1042', attribution: { visitor_id: 'v_0123456789abcdef', via: 'website' } }]);
    await expect(reportOutcome({ ...keys, type: 'revenue', idempotencyKey: 'r-1' })).rejects.toThrow(/needs amountMinor/);
    await expect(reportOutcome({ ...keys, type: 'nonsense' as never, idempotencyKey: 'x' })).rejects.toThrow(/type is one of/);
    await expect(reportOutcome({ ...keys, apiKey: '', type: 'enquiry_submitted', idempotencyKey: 'x' })).rejects.toThrow(/API key/);
    expect(h.outcomes()).toHaveLength(1);
  });
});
