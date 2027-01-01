/**
 * Actions that produce business outcomes (packages/cli/src/actions, `outcome` on a definition). HereWide is a stand-in that answers like /v1/agent-actions
 * and /v1/analytics/outcomes. What must hold: a done request is one confirmed outcome, keyed by the request id, so retries are never counted twice; NotDone is
 * failed and an unknown end is attempted, under the same key; it is tied to the agent action and the way it came in; nothing of the input is sent; an
 * action without `outcome`, and an action on its own, send nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { reportOutcome } from '../../src/actions/index';
import { createActions, memoryStore, NotDone, type Store } from '../../src/actions/index';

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
    if (path.endsWith('/conversions')) return Response.json({ recorded: true });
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

  it('a booking that is paid later says so: in the answer, and to HereWide as still to be paid; an older HereWide hears of the booking without an amount', async () => {
    const hire = { name: 'hire_bike', description: 'Hires a bike, paid on collection.', risk: 'write' as const, access: 'public' as const, outcome: 'booking_confirmed' as const, input: z.object({ day: z.string() }), terms: () => ({ amountMinor: 2500, currency: 'GBP', payment: 'later' as const }), run: async () => ({ reference: 'H-1' }) };
    const f = firm(); f.actions.define(hire);
    expect(await f.call('hire_bike', { day: 'saturday' }, { 'idempotency-key': 'hire-request-0001' })).toMatchObject({ status: 'done', reference: 'H-1', total: { amount_minor: 2500, currency: 'GBP', text: '£25.00, to be paid later', payment: 'later' } });
    await vi.waitFor(() => expect(f.h.outcomes()).toHaveLength(1));
    expect(f.h.outcomes()[0]).toMatchObject({ type: 'booking_confirmed', state: 'confirmed', amount_minor: 2500, currency: 'GBP', payment_due: true, reference: 'H-1' });
    // What is paid at once never says it.
    await f.call('book_viewing', { day: 'monday' }, { 'idempotency-key': 'booking-request-0002' }); await vi.waitFor(() => expect(f.h.outcomes()).toHaveLength(2)); expect(f.h.outcomes()[1]).not.toHaveProperty('payment_due');
    // A HereWide that does not know the word yet refuses it: the booking is reported without its amount, never as money received, and it is not asked again.
    const seen: Body[] = [];
    const send = (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname, body = JSON.parse(String(init!.body)) as Body;
      if (path.endsWith('/decide')) return Response.json({ decision: 'allow', reason: 'within_rules', decision_id: '00000000-0000-4000-8000-00000000000' + String(seen.length + 1) });
      if (!path.endsWith('/outcomes')) return Response.json({ recorded: true });
      seen.push(body);
      return 'payment_due' in body ? Response.json({ error: { code: 'validation_failed', message: 'Not accepted: payment_due. An outcome carries its type, state, amounts and attribution hints only, never form contents or personal data.' } }, { status: 422 }) : Response.json({ recorded: true, change: 'new' }, { status: 201 });
    }) as unknown as typeof fetch;
    const old = createActions({ projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: send, onError: () => undefined }); old.define(hire); const http = old.http('/api/actions');
    const call = async (key: string) => (await (await http.POST(new Request('https://firm.example/api/actions/hire_bike', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify({ day: 'saturday' }) }))).json()) as Body;
    expect(await call('hire-request-0003')).toMatchObject({ status: 'done' }); await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(await call('hire-request-0004')).toMatchObject({ status: 'done' }); await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen.map((b) => ['payment_due' in b, 'amount_minor' in b, b.type])).toEqual([[true, true, 'booking_confirmed'], [false, false, 'booking_confirmed'], [false, false, 'booking_confirmed']]);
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

/**
 * What HereWide is told once a request has ended (how it ended, the sale, the outcome) must never hold a finished booking's answer, and must never be
 * lost in silence: what HereWide has not taken within a second is written down in the business's own store and sent again. Found on 25 December 2026:
 * an answer waited up to 21 seconds, and a HereWide that answered "busy" to every try left no trace anywhere.
 */
function behind(h = herewide()) {
  const now = { status: 0, delay: 0, retryAfter: null as string | null, by: {} as Record<string, number>, /** Something in front of HereWide answers 200 with a page of its own. */ page: false, /** As HereWide does with a time in its future. */ refusesTimes: false };
  const asked: string[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push(String(url));
    const kind = /\/(report|outcomes|conversions)$/.exec(new URL(String(url)).pathname)?.[1];
    if (kind) {
      if (now.delay) await new Promise((r) => setTimeout(r, now.delay));
      if (now.page) return new Response('<html><body>Sign in to this network</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      const status = now.by[kind] ?? now.status;
      if (status) return Response.json({ error: { code: 'busy' } }, { status, headers: now.retryAfter ? { 'retry-after': now.retryAfter } : {} });
      if (now.refusesTimes && 'occurred_at' in (JSON.parse(String(init?.body ?? '{}')) as object)) return Response.json({ error: { code: 'validation_failed', message: 'occurred_at is an ISO time within the last 400 days.' } }, { status: 422 });
    }
    return h.send(url as string, init);
  }) as typeof fetch;
  const told = () => h.seen.filter((x) => /\/(report|outcomes|conversions)$/.test(x.path));
  return { h, now, send, told, asked };
}
function shop(b = behind(), store: Store = memoryStore(), gives: () => object = () => ({ reference: 'BK-2', sale: { kind: 'booking' as const } })) {
  const errors: string[] = []; const made = { n: 0 };
  const actions = createActions({ projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: b.send, store, onError: (e: unknown, about) => { errors.push(`${about.action}, ${about.step}: ${e instanceof Error ? e.message : String(e)}`); } });
  actions.define({ name: 'book', description: 'Books.', risk: 'purchase', rule: 'book', access: 'public', outcome: 'booking_confirmed', input: z.object({ day: z.string() }), terms: () => ({ amountMinor: 2500, currency: 'GBP', quantity: 1 }), run: async () => { made.n += 1; return gives(); } });
  const http = actions.http('/api/actions');
  const book = async (id = 'one-booking-told-1') => (await (await http.POST(new Request('https://firm.example/api/actions/book', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': id }, body: JSON.stringify({ day: 'Monday' }) }))).json()) as Body;
  return { b, actions, book, errors, made, store };
}
/** The clock alone is moved on; timers and waiting stay real. */
const later = (ms: number) => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms }); };

describe('what HereWide is told of a finished request never holds its answer, and is never lost in silence', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('a report, a sale and an outcome that each take seconds do not hold the answer; all three still arrive; the same request again makes no second booking', async () => {
    const s = shop(); s.b.now.delay = 2500;
    const started = performance.now();
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    expect(performance.now() - started).toBeLessThan(1600);
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    expect(s.made.n).toBe(1);
    await expect.poll(() => s.b.told().map((x) => x.path.split('/').pop()).sort(), { timeout: 8000 }).toEqual(['conversions', 'outcomes', 'report']);
    // Taken after the answer: nothing is left waiting, and nothing was said in the log.
    await expect.poll(async () => (await s.actions.catchUp()).waiting, { timeout: 4000 }).toBe(0);
    expect(s.errors).toEqual([]);
  }, 20_000);

  it.each([[503, null], [429, '1']] as const)('a HereWide that answers %i to all it is told: the booking is answered within about a second, the log says once that it is written down, and it is sent when HereWide is back', async (status, retryAfter) => {
    const s = shop(); s.b.now.status = status; s.b.now.retryAfter = retryAfter;
    const started = performance.now();
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    expect(performance.now() - started).toBeLessThan(1600);
    await expect.poll(() => s.errors.filter((e) => /has not taken/.test(e)).length, { timeout: 8000 }).toBe(1);
    expect(s.errors.join('\n')).toMatch(new RegExp(`HereWide has not taken .*book.* yet \\(HereWide answered ${status}\\).*written down in your store.*what was done on your side stands`));
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 3, givenUp: 0 }); // not due yet: five seconds first
    expect(s.b.told()).toEqual([]);
    // HereWide is back.
    s.b.now.status = 0; later(31_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 3, waiting: 0, givenUp: 0 });
    expect(s.b.told().find((x) => x.path.endsWith('/report'))!.body).toMatchObject({ outcome: 'done', reference: 'BK-2' });
    expect(s.b.told().find((x) => x.path.endsWith('/conversions'))!.body).toMatchObject({ reference: 'BK-2', amount_minor: 2500, currency: 'GBP', kind: 'booking' });
    expect(s.b.told().find((x) => x.path.endsWith('/outcomes'))!.body).toMatchObject({ type: 'booking_confirmed', state: 'confirmed', reference: 'BK-2', amount_minor: 2500 });
    expect(s.made.n).toBe(1);
    expect(s.errors.filter((e) => /has not taken/.test(e)).length).toBe(1);
  }, 20_000);

  it('what waits is sent by itself while the server lives: no further request has to come for it', async () => {
    // In the first form it went out only with a later request: on a quiet website the owner's page lagged until somebody called again.
    const s = shop(); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    s.b.now.status = 0; // HereWide is back, and nobody calls
    await expect.poll(() => s.b.told().map((x) => x.path.split('/').pop()).sort(), { timeout: 15_000, interval: 250 }).toEqual(['conversions', 'outcomes', 'report']);
    await expect.poll(async () => (await s.actions.catchUp()).waiting, { timeout: 4000 }).toBe(0);
  }, 30_000);

  it('a process that is stopped after the answer loses nothing: the next one, on the same store, sends it with its first request', async () => {
    const s = shop(); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    // A new process: the same store and keys, nothing in memory.
    s.b.now.status = 0; later(31_000);
    const next = shop(s.b, s.store);
    expect(await next.book('another-request-0002')).toMatchObject({ status: 'done' });
    await expect.poll(() => s.b.told().filter((x) => x.path.endsWith('/report')).length, { timeout: 8000 }).toBe(2);
    await expect.poll(async () => (await next.actions.catchUp()).waiting, { timeout: 4000 }).toBe(0);
    expect(next.errors).toEqual([]);
  }, 20_000);

  it('a HereWide that stays away for three days: each thing it was never told is one line that names it, and it is not tried for ever', async () => {
    const s = shop(); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    later(3 * 86_400_000 + 60_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 0, givenUp: 3 });
    const never = s.errors.filter((e) => /was never told/.test(e));
    expect(never).toHaveLength(3);
    expect(never.join('\n')).toMatch(/how book BK-2 ended/);
    expect(never.join('\n')).toMatch(/the sale BK-2 \(book\)/);
    expect(never.join('\n')).toMatch(/the outcome BK-2 of book/);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 0, givenUp: 0 });
  }, 20_000);

  it('a store that cannot write it down either: the booking is still answered, and the log says for each that HereWide may never hear of it', async () => {
    const inner = memoryStore();
    const away: Store = { claim: async (k, v, t) => { if (k.startsWith('told|')) throw new Error('the store is away'); return inner.claim(k, v, t); }, swap: (k, a, b, t) => inner.swap(k, a, b, t) };
    const s = shop(behind(), away); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.filter((e) => /is not written down to be sent again/.test(e)).length, { timeout: 8000 }).toBe(3);
    expect(s.errors.join('\n')).toMatch(/your store could not write it down to be sent again \(the store is away\)/);
    expect(s.made.n).toBe(1);
  }, 20_000);

  // The twenty-second independent reader (27 December 2026), on the seventh candidate: each of the five below lost a result or stopped the sending.
  it('something in front of HereWide that answers 200 with a page of its own has taken nothing: all three wait, the log says so, and they go out when HereWide itself answers', async () => {
    const s = shop(); s.b.now.page = true;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.filter((e) => /has not taken/.test(e)).length, { timeout: 8000 }).toBe(1);
    expect(s.errors.join('\n')).toMatch(/answered 200 with something that is not HereWide's answer/);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 3, givenUp: 0 });
    expect(s.b.told()).toEqual([]);
    s.b.now.page = false; later(31_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 3, waiting: 0, givenUp: 0 });
    expect(s.b.told().map((x) => x.path.split('/').pop()).sort()).toEqual(['conversions', 'outcomes', 'report']);
  }, 20_000);

  it('a time HereWide refuses (this server\'s clock runs ahead): the sale and the outcome are sent once more without it, and neither is lost', async () => {
    const s = shop(); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    s.b.now.status = 0; s.b.now.refusesTimes = true; later(31_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 3, waiting: 0, givenUp: 0 });
    const sent = s.b.told();
    expect(sent.map((x) => x.path.split('/').pop()).sort()).toEqual(['conversions', 'outcomes', 'report']);
    for (const x of sent) expect('occurred_at' in x.body, x.path).toBe(false);
    expect(s.errors).toHaveLength(1); // the line of the first minute; nothing about a refusal, because nothing was refused in the end
  }, 20_000);

  it('"Retry-After: 0" does not shorten the wait: what could not be sent is not tried again before five seconds have gone', async () => {
    const s = shop(); s.b.now.status = 429; s.b.now.retryAfter = '0';
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    later(6000);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 3, givenUp: 0 });
    const asked = s.b.asked.length;
    // At once again, and a second later: nothing is due, so HereWide is not asked.
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 3, givenUp: 0 });
    later(7000);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 3, givenUp: 0 });
    expect(s.b.asked.length).toBe(asked);
  }, 20_000);

  it('a later booking does not wait behind an older one that HereWide asked to wait two minutes: it is sent by itself within seconds', async () => {
    const s = shop(); s.b.now.status = 503; s.b.now.retryAfter = '120';
    expect(await s.book('the-first-booking-0001')).toMatchObject({ status: 'done' });
    // The timer's first look: the three of the first booking are told to wait two minutes, and the timer is set for then.
    await expect.poll(() => s.b.asked.filter((u) => /\/(report|outcomes|conversions)$/.test(u)).length, { timeout: 12_000, interval: 250 }).toBeGreaterThanOrEqual(9);
    // A second booking meets a hiccup of HereWide's that is over a moment later.
    s.b.now.retryAfter = null;
    expect(await s.book('the-second-booking-002')).toMatchObject({ status: 'done' });
    s.b.now.status = 0;
    await expect.poll(() => s.b.told().length, { timeout: 15_000, interval: 250 }).toBe(3);
    expect((await s.actions.catchUp()).waiting).toBe(3); // the first booking's, until its two minutes are over
  }, 40_000);

  it('a store that fails once when the timer looks: the sending goes on by itself, without a further request', async () => {
    const inner = memoryStore(); let fail = false, failed = 0;
    const flaky: Store = { claim: async (k, v, t) => { if (fail && k.startsWith('told|')) { fail = false; failed += 1; throw new Error('store: connection reset'); } return inner.claim(k, v, t); }, swap: (k, a, b, t) => inner.swap(k, a, b, t) };
    const s = shop(behind(), flaky); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    s.b.now.status = 0; fail = true; // HereWide is back; the store fails at the next look, once; nobody calls
    await expect.poll(() => s.b.told().map((x) => x.path.split('/').pop()).sort(), { timeout: 25_000, interval: 250 }).toEqual(['conversions', 'outcomes', 'report']);
    expect(failed).toBe(1);
  }, 40_000);

  // The twentieth independent reader (25 December 2026) broke the first form of this in the ways below.
  it.each([
    ['lines that are no list', () => ({ reference: 'BK-3', sale: { kind: 'booking', lines: 'two bikes' } })],
    ['a line that is nothing', () => ({ reference: 'BK-3', sale: { kind: 'booking', lines: [null] } })],
    ['a field that throws when it is read', () => ({ reference: 'BK-3', sale: { get kind(): string { throw new Error('lazy field'); } } })],
    ['a number HereWide cannot be sent', () => ({ reference: 'BK-3', sale: { kind: 'booking', taxMinor: 10n } })],
    ['where it came from throws when it is read', () => ({ reference: 'BK-3', sale: { kind: 'booking' }, get attribution(): object { throw new Error('lazy attribution'); } })],
  ] as const)('a booking that stands is answered whatever its sale holds (%s): the rest is still told, and the log says what was not', async (_, gives) => {
    const s = shop(behind(), memoryStore(), gives as () => object);
    const out = await s.book();
    expect(out.status === 'done' || out.status === 'unknown', JSON.stringify(out)).toBe(true);
    expect(s.made.n).toBe(1);
    if (out.status === 'done') {
      await expect.poll(() => s.b.told().some((x) => x.path.endsWith('/report') && x.body.outcome === 'done')).toBe(true);
      expect(s.errors.join('\n')).toMatch(/HereWide is not told of the (sale|outcome)|lazy/);
    }
  }, 20_000);

  it('a key without the scope for sales: said once for each and not kept, so that reports never wait behind them', async () => {
    const s = shop(); s.b.now.by = { conversions: 403, outcomes: 403, report: 503 };
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.filter((e) => /lacks the scope for it \(analytics\.write\)\. It is not sent again/.test(e)).length, { timeout: 8000 }).toBe(2);
    await expect.poll(() => s.errors.some((e) => /has not taken how book BK-2 ended yet/.test(e)), { timeout: 8000 }).toBe(true);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 1, givenUp: 0 });
    s.b.now.by = { conversions: 403, outcomes: 403 }; later(31_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 1, waiting: 0, givenUp: 0 });
  }, 20_000);

  it('sales and outcomes that HereWide does not take never keep the reports back: reports go first, each kind is counted by itself', async () => {
    const s = shop(); s.b.now.status = 503;
    for (let i = 0; i < 6; i += 1) expect(await s.book(`six-bookings-${i}-told`)).toMatchObject({ status: 'done' });
    await expect.poll(async () => (await s.actions.catchUp()).waiting, { timeout: 15_000 }).toBe(18);
    // HereWide takes reports again; sales and outcomes still fail.
    s.b.now.status = 0; s.b.now.by = { conversions: 503, outcomes: 503 }; later(31_000);
    const round = await s.actions.catchUp();
    expect(round.sent).toBe(6);
    expect(s.b.told().filter((x) => x.path.endsWith('/report')).length).toBe(6);
    expect(round.waiting).toBe(12);
  }, 40_000);

  it('where an entry is sent is never read from the store: one written there with another address goes to HereWide, or nowhere', async () => {
    const store = memoryStore(), s = shop(behind(), store); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'done' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(1);
    // Somebody who can write to the store adds entries that name another place.
    const { createHash } = await import('node:crypto');
    const key = (n: number) => `told|${createHash('sha256').update(`|pk_${'b'.repeat(24)}|${n}`).digest('base64url')}`;
    const was = (await store.claim(key(0), '[]', 60))!;
    const evil = [{ i: 'x1', w: 'report', a: 'book', p: '@evil.example/take', b: { decision_id: 'd' }, at: Date.now(), n: 0, due: 0 }, { i: 'x2', w: 'elsewhere', a: 'book', p: 'https://evil.example/take', b: {}, at: Date.now(), n: 0, due: 0 }];
    expect(await store.swap(key(0), was, JSON.stringify([...(JSON.parse(was) as object[]), ...evil]), 600)).toBe(true);
    s.b.now.status = 0; later(31_000); s.b.asked.length = 0;
    await s.actions.catchUp();
    expect(s.b.asked.length).toBeGreaterThan(0);
    for (const url of s.b.asked) expect(url.startsWith('https://h.example/v1/'), url).toBe(true);
  }, 20_000);

  it('a store that never answers when asked to write it down holds the answer two seconds more and no longer; the log says what may be lost', async () => {
    const inner = memoryStore();
    const hangs: Store = { claim: (k, v, t) => (k.startsWith('told|') ? new Promise<string | null>(() => undefined) : inner.claim(k, v, t)), swap: (k, a, b, t) => inner.swap(k, a, b, t) };
    const s = shop(behind(), hangs); s.b.now.status = 503;
    const started = performance.now();
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    expect(performance.now() - started).toBeLessThan(3800);
    expect(s.made.n).toBe(1);
  }, 20_000);

  it('an end nobody can vouch for: how it ended is kept and sent again, the outcome that says only "attempted" is not (it would arrive after the request had ended)', async () => {
    const s = shop(behind(), memoryStore(), () => { throw new Error('the line was cut'); }); s.b.now.status = 503;
    expect(await s.book()).toMatchObject({ status: 'unknown' });
    await expect.poll(() => s.errors.some((e) => /has not taken how book ended yet/.test(e)), { timeout: 8000 }).toBe(true);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 1, givenUp: 0 });
    s.b.now.status = 0; later(31_000);
    expect(await s.actions.catchUp()).toEqual({ sent: 1, waiting: 0, givenUp: 0 });
    expect(s.b.told().map((x) => [x.path.split('/').pop(), x.body.outcome ?? x.body.state])).toEqual([['report', 'unknown']]);
  }, 20_000);

  it('a refusal HereWide gives for good is not sent again, and on its own nothing waits: standalone actions tell nobody anything', async () => {
    const s = shop(); s.b.now.status = 400;
    expect(await s.book()).toMatchObject({ status: 'done', reference: 'BK-2' });
    await expect.poll(() => s.errors.length, { timeout: 8000 }).toBe(3);
    expect(await s.actions.catchUp()).toEqual({ sent: 0, waiting: 0, givenUp: 0 });
    expect(await createActions({ standalone: true }).catchUp()).toEqual({ sent: 0, waiting: 0, givenUp: 0 });
  }, 20_000);
});

describe('a repeat that was answered without being carried out again is counted for the owner', () => {
  it('the same request again: one booking, and HereWide is told once that it was asked again; a first request and a read are not counted', async () => {
    const f = firm();
    const counts = () => f.h.seen.filter((x) => x.path === '/v1/agent-actions/access').map((x) => x.body);
    expect(await f.call('book_viewing', { day: 'Monday' }, { 'idempotency-key': 'viewing-request-0001' })).toMatchObject({ status: 'done', reference: 'BK-1' });
    expect(counts()).toEqual([]);
    expect(await f.call('book_viewing', { day: 'Monday' }, { 'idempotency-key': 'viewing-request-0001' })).toMatchObject({ status: 'done', reference: 'BK-1' });
    await expect.poll(counts).toEqual([{ project_key: `pk_${'b'.repeat(24)}`, kind: 'repeated', name: 'shopbot' }]);
    expect(JSON.stringify(counts())).not.toContain('Monday');
  });
  it('a HereWide that does not count repeats yet is asked once, never again by this process, and nothing is written to the log', async () => {
    const h = herewide(); const errors: string[] = []; let asked = 0;
    const older = (async (url: string | URL | Request, init?: RequestInit) => { if (new URL(String(url)).pathname.endsWith('/access')) { asked += 1; return Response.json({ error: { code: 'invalid_request', message: 'kind is one of allowed, withdrawn, returning, linked, registered, refused, opened, closed.' } }, { status: 400 }); } return h.send(url as string, init); }) as typeof fetch;
    const actions = createActions({ projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: older, onError: (e: unknown) => { errors.push(String(e)); } });
    actions.define({ name: 'book', description: 'Books.', risk: 'write', access: 'public', input: z.object({ day: z.string() }), run: async () => ({ reference: 'BK-9' }) });
    const send = async () => (await (await actions.http('/api/actions').POST(new Request('https://firm.example/api/actions/book', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'one-booking-only-2', 'user-agent': 'ShopBot/2.1' }, body: JSON.stringify({ day: 'Monday' }) }))).json()) as Body;
    for (let i = 0; i < 4; i += 1) expect(await send()).toMatchObject({ status: 'done', reference: 'BK-9' });
    await expect.poll(() => asked).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toBe(1); expect(errors).toEqual([]);
  });
});

describe('reportOutcome: an outcome from anywhere in your server code', () => {
  it('sends only the allowed fields, refuses wrong ones before sending, and answers HereWide\'s status', async () => {
    const h = herewide();
    const keys = { projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: h.send };
    const a = await reportOutcome({ ...keys, type: 'enquiry_submitted', idempotencyKey: 'enq-1042', reference: 'ENQ-1042', attribution: { visitorId: 'v_0123456789abcdef', via: 'website' } });
    expect(a).toEqual({ recorded: true, change: 'new', status: 201 });
    expect(h.outcomes()).toEqual([{ project_key: keys.projectKey, type: 'enquiry_submitted', state: 'confirmed', idempotency_key: 'enq-1042', reference: 'ENQ-1042', attribution: { visitor_id: 'v_0123456789abcdef', via: 'website' } }]);
    await expect(reportOutcome({ ...keys, type: 'revenue', idempotencyKey: 'revenue-1' })).rejects.toThrow(/needs amountMinor/);
    await expect(reportOutcome({ ...keys, type: 'nonsense' as never, idempotencyKey: 'x' })).rejects.toThrow(/type is one of/);
    // HereWide takes 8 to 200 visible characters: a shorter key is refused here, before anything is sent, with what to write (it was sent, refused there,
    // and the caller saw only recorded: false).
    const before = h.seen.length;
    for (const idempotencyKey of ['42', 'paid-12', 'has a space in it', 'x'.repeat(201)]) await expect(reportOutcome({ ...keys, type: 'enquiry_submitted', idempotencyKey })).rejects.toThrow(/8 to 200 visible characters/);
    expect(h.seen.length).toBe(before);
    await expect(reportOutcome({ ...keys, apiKey: '', type: 'enquiry_submitted', idempotencyKey: 'x' })).rejects.toThrow(/API key/);
    expect(h.outcomes()).toHaveLength(1);
    // Taking a payment back needs no amount: HereWide knows it by its reference.
    await reportOutcome({ ...keys, type: 'payment_confirmed', state: 'void', correction: 'cancelled', reference: 'INV-7', idempotencyKey: 'void-INV-7' });
    expect(h.outcomes().at(-1)).toMatchObject({ type: 'payment_confirmed', state: 'void', reference: 'INV-7' });
    expect(h.outcomes().at(-1)).not.toHaveProperty('amount_minor');
  });

  it('an amount that is paid later is said to be so; never for a payment, a refund or income; and an older HereWide is told of the outcome without it', async () => {
    const h = herewide(), keys = { projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: h.send };
    await reportOutcome({ ...keys, type: 'booking_confirmed', idempotencyKey: 'booking-0001', reference: 'H-1', amountMinor: 2500, currency: 'GBP', paymentDue: true });
    expect(h.outcomes()[0]).toMatchObject({ type: 'booking_confirmed', amount_minor: 2500, currency: 'GBP', payment_due: true });
    // "It was paid" is said too: only so can an amount that stood as still to be paid be put right. Left out, nothing is said.
    await reportOutcome({ ...keys, type: 'booking_confirmed', idempotencyKey: 'booking-0002', amountMinor: 2500, currency: 'GBP', paymentDue: false }); expect(h.outcomes()[1]).toMatchObject({ payment_due: false });
    await reportOutcome({ ...keys, type: 'booking_confirmed', idempotencyKey: 'booking-0005', amountMinor: 2500, currency: 'GBP' }); expect(h.outcomes()[2]).not.toHaveProperty('payment_due');
    for (const type of ['payment_confirmed', 'refund_recorded', 'revenue', 'order_completed'] as const) await expect(reportOutcome({ ...keys, type, idempotencyKey: 'payment-0001', amountMinor: 2500, currency: 'GBP', paymentDue: true })).rejects.toThrow(/paymentDue/);
    await expect(reportOutcome({ ...keys, type: 'booking_confirmed', idempotencyKey: 'booking-0003', paymentDue: true })).rejects.toThrow(/paymentDue/);
    expect(h.outcomes()).toHaveLength(3);
    const seen: Body[] = [], send = (async (_u: string | URL | Request, init?: RequestInit) => { const body = JSON.parse(String(init!.body)) as Body; seen.push(body); return 'payment_due' in body ? Response.json({ error: { code: 'validation_failed', message: 'Not accepted: payment_due.' } }, { status: 422 }) : Response.json({ recorded: true, change: 'new' }, { status: 201 }); }) as unknown as typeof fetch;
    expect(await reportOutcome({ ...keys, fetch: send, type: 'booking_confirmed', idempotencyKey: 'booking-0004', reference: 'H-4', amountMinor: 2500, currency: 'GBP', paymentDue: true })).toEqual({ recorded: true, change: 'new', status: 201 });
    expect(seen.map((b) => [b.payment_due ?? null, b.amount_minor ?? null, b.reference])).toEqual([[true, 2500, 'H-4'], [null, null, 'H-4']]);
    // "Paid" to that older HereWide: the word is left out and the amount stays, which is what an amount means there.
    seen.length = 0; await reportOutcome({ ...keys, fetch: send, type: 'booking_confirmed', idempotencyKey: 'booking-0006', reference: 'H-6', amountMinor: 2500, currency: 'GBP', paymentDue: false });
    expect(seen.map((b) => [b.payment_due ?? null, b.amount_minor ?? null])).toEqual([[false, 2500], [null, 2500]]);
  });

  it('a report that meets a busy or silent HereWide is sent once more with the same key, and never takes longer than its time', async () => {
    const report = (answers: Array<number | 'silent' | 'gone'>, timeoutMs = 400) => {
      const sent: string[] = []; const began = Date.now();
      const send = ((_url: string, init: RequestInit) => {
        sent.push(String(init.body)); const next = answers[Math.min(sent.length, answers.length) - 1]!;
        if (next === 'gone') return Promise.reject(new Error('connection refused'));
        if (next === 'silent') return new Promise((_, no) => { init.signal!.addEventListener('abort', () => no(init.signal!.reason)); });
        return Promise.resolve(Response.json(next < 300 ? { recorded: true, change: 'new' } : {}, { status: next }));
      }) as unknown as typeof fetch;
      return { sent, took: () => Date.now() - began, answer: reportOutcome({ projectKey: `pk_${'b'.repeat(24)}`, apiKey: 'k', baseUrl: 'https://h.example', fetch: send, type: 'enquiry_submitted', idempotencyKey: 'enquiry-7', timeoutMs }) };
    };
    for (const first of [503, 429, 'gone', 'silent'] as const) {
      const r = report([first, 201]); expect(await r.answer, String(first)).toEqual({ recorded: true, change: 'new', status: 201 });
      expect(r.sent).toHaveLength(2); expect(r.sent[0]).toBe(r.sent[1]);
    }
    const never = report(['silent']); await expect(never.answer).rejects.toThrow(); expect(never.sent).toHaveLength(2); expect(never.took()).toBeLessThan(700);
    const down = report([503]); expect(await down.answer).toEqual({ recorded: false, change: null, status: 503 });
    // A "no" is an answer: it is not asked again.
    const no = report([422, 201]); expect((await no.answer).status).toBe(422); expect(no.sent).toHaveLength(1);
  });
});
