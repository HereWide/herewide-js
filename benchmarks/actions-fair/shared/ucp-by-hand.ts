// A minimal UCP 2026-08-25 business, by hand, because none of mcp-handler, the official SDK, fastmcp or oRPC has any: /.well-known/ucp and the checkout (create, read,
// update, complete, cancel) over REST. What the business says (prices, totals, order) is the business's own, never the platform's. Written once, copied into each, counted for each.
//@wiring
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
//@protection
import { agentOf } from '../given/agents.ts';

//@wiring
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Options {
  price(item: string): Promise<{ title: string; unitPriceMinor: number; currency: string; available: boolean } | null>;
  order(o: { agent: string; key: string; item: string; email?: string; totalMinor: number }): Promise<{ status: 'done'; reference: string } | { status: 'waiting' | 'conflict' | 'unknown'; message: string }>;
  paymentHandlers: Record<string, Array<{ id: string; version: string } & Json>>;
  links: Array<{ type: string; url: string }>;
  orderUrl(reference: string): string;
}
const VERSION = '2026-08-25';
const CAPABILITY = 'dev.ucp.shopping.checkout';
const db = new DatabaseSync(process.env.APP_DB!);
db.exec('pragma busy_timeout = 5000; create table if not exists checkouts (id text primary key, owner text not null, status text not null, doc text not null, key text)');
const id = () => `chk_${[...randomBytes(26)].map((b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('')}`;

export function ucpApp(o: Options): Hono {
  const app = new Hono();
  const hosts = process.env.HOSTS!.split(',');
  const handlers = Object.values(o.paymentHandlers).flat().map((h) => h.id);
  const envelope = () => ({ version: VERSION, status: 'success', capabilities: { [CAPABILITY]: [{ version: VERSION }] }, payment_handlers: o.paymentHandlers });
  const fail = (c: { json: (b: unknown, s: number) => Response }, status: number, content: string) => c.json({ code: 'invalid', content }, status as 400);
  const show = (row: { id: string; status: string; doc: string }, more: Json[] = []) => {
    const doc = JSON.parse(row.doc) as Json;
    const messages = [...(doc.messages ?? []), ...more];
    return { ucp: envelope(), id: row.id, status: row.status, currency: doc.currency, ...doc, messages: messages.length ? messages : undefined, links: o.links };
  };
  /** Prices every line with the business's own price; what the platform said about prices is never read. */
  async function build(body: Json, previous?: Json) {
    const lines: Json[] = [];
    const raw = Array.isArray(body.line_items) ? body.line_items : [];
    if (raw.length < 1 || raw.length > 20) return { error: 'line_items needs 1 to 20 lines.' };
    for (const l of raw) {
      const item = typeof l?.item?.id === 'string' ? l.item.id : '';
      if (!/^[\w:.-]{1,128}$/.test(item) || !Number.isSafeInteger(l?.quantity) || l.quantity < 1) return { error: 'Each line needs item.id and a whole quantity of at least 1.' };
      const p = await o.price(item);
      if (!p) return { refusal: { type: 'error', code: 'item_unavailable', severity: 'unrecoverable', path: '$.line_items', content: 'None of the items was found.' } };
      const amount = p.unitPriceMinor * l.quantity;
      lines.push({ id: `li_${randomBytes(8).toString('hex')}`, item: { id: item, title: p.title, price: p.unitPriceMinor }, quantity: l.quantity, totals: [{ type: 'subtotal', amount }, { type: 'total', amount }], available: p.available, currency: p.currency });
    }
    const total = lines.reduce((n, l) => n + l.totals[1].amount, 0);
    const buyer = body.buyer ?? previous?.buyer;
    const messages: Json[] = [];
    if (lines.some((l) => !l.available)) messages.push({ type: 'error', code: 'out_of_stock', severity: 'recoverable', path: '$.line_items[0]', content: 'That room is taken.' });
    if (lines.length !== 1 || lines[0]!.quantity !== 1) messages.push({ type: 'error', code: 'invalid', severity: 'recoverable', path: '$.line_items', content: 'One room and one night per booking.' });
    if (typeof buyer?.email !== 'string') messages.push({ type: 'error', code: 'missing', severity: 'recoverable', path: '$.buyer.email', content: 'guest_email is required.' });
    const doc = { currency: lines[0]!.currency, line_items: lines.map(({ available, currency, ...l }) => l), totals: [{ type: 'subtotal', amount: total }, { type: 'total', amount: total }], expires_at: new Date(Date.now() + 6 * 3600_000).toISOString(), ...(buyer ? { buyer } : {}), messages };
    return { doc, status: messages.length ? 'incomplete' : 'ready_for_complete' };
  }
  //@protection
  const mine = (row: { owner: string } | undefined, agent: string | null) => !!row && (row.owner === '' || row.owner === agent);
  const find = (cid: string) => db.prepare('select * from checkouts where id = ?').get(cid) as { id: string; owner: string; status: string; doc: string; key: string | null } | undefined;
  const save = (row: { id: string }, status: string, doc: Json) => db.prepare('update checkouts set status = ?, doc = ? where id = ?').run(status, JSON.stringify(doc), row.id);
  //@wiring
  app.use('/ucp/*', async (c, next) => (hosts.includes(c.req.header('host') ?? '') ? next() : c.json({ code: 'misdirected', content: 'This host is not served here.' }, 421)));
  app.get('/.well-known/ucp', (c) => {
    const base = `https://ucp.dev/${VERSION}`;
    c.header('cache-control', 'public, max-age=300');
    return c.json({ ucp: { version: VERSION, services: { 'dev.ucp.shopping': [{ version: VERSION, spec: `${base}/specification/overview/`, transport: 'rest', endpoint: `${new URL(c.req.url).origin}/ucp`, schema: `${base}/services/shopping/rest.openapi.json` }] }, capabilities: { [CAPABILITY]: [{ version: VERSION, spec: `${base}/specification/shopping/checkout`, schema: `${base}/schemas/shopping/checkout.json` }] }, payment_handlers: o.paymentHandlers } });
  });
  app.post('/ucp/checkout-sessions', async (c) => {
    const made = await build((await c.req.json().catch(() => null)) ?? {});
    if ('error' in made) return fail(c, 400, made.error!);
    if ('refusal' in made) return c.json({ ucp: { version: VERSION, status: 'error' }, messages: [made.refusal] });
    //@protection
    const row = { id: id(), owner: agentOf(c.req.header('x-demo-agent')) ?? '', status: made.status!, doc: JSON.stringify(made.doc) };
    db.prepare('insert into checkouts (id, owner, status, doc) values (?, ?, ?, ?)').run(row.id, row.owner, row.status, row.doc);
    //@wiring
    return c.json(show(row), 201);
  });
  app.on(['GET', 'PUT'], '/ucp/checkout-sessions/:id', async (c) => {
    const row = find(c.req.param('id'));
    //@protection
    if (!mine(row, agentOf(c.req.header('x-demo-agent')))) return c.json({ code: 'not_found', content: 'There is no such checkout.' }, 404);
    //@wiring
    if (c.req.method === 'GET') return c.json(show(row!));
    if (row!.status !== 'incomplete' && row!.status !== 'ready_for_complete') return c.json(show(row!, [{ type: 'error', code: 'invalid_state', severity: 'recoverable', path: '$.status', content: 'This checkout can no longer be changed.' }]));
    const made = await build((await c.req.json().catch(() => null)) ?? {}, JSON.parse(row!.doc));
    if ('error' in made) return fail(c, 400, made.error!);
    if ('refusal' in made) return c.json({ ucp: { version: VERSION, status: 'error' }, messages: [made.refusal] });
    save(row!, made.status!, made.doc!);
    return c.json(show({ id: row!.id, status: made.status!, doc: JSON.stringify(made.doc) }));
  });
  app.post('/ucp/checkout-sessions/:id/cancel', (c) => {
    const row = find(c.req.param('id'));
    //@protection
    if (!mine(row, agentOf(c.req.header('x-demo-agent')))) return c.json({ code: 'not_found', content: 'There is no such checkout.' }, 404);
    //@wiring
    if (row!.status === 'completed' || row!.status === 'complete_in_progress') return c.json(show(row!, [{ type: 'error', code: 'invalid_state', severity: 'unrecoverable', path: '$.status', content: 'This checkout is being completed or was completed, so it cannot be cancelled here.' }]));
    save(row!, 'canceled', JSON.parse(row!.doc));
    return c.json(show({ ...row!, status: 'canceled' }));
  });
  app.post('/ucp/checkout-sessions/:id/complete', async (c) => {
    const agent = agentOf(c.req.header('x-demo-agent'));
    let row = find(c.req.param('id'));
    //@protection
    if (!mine(row, agent)) return c.json({ code: 'not_found', content: 'There is no such checkout.' }, 404);
    //@wiring
    if (row!.status === 'completed') return c.json(show(row!));
    if (row!.status !== 'ready_for_complete' && row!.status !== 'complete_in_progress') return c.json(show(row!, [{ type: 'error', code: 'invalid_state', severity: row!.status === 'canceled' ? 'unrecoverable' : 'recoverable', path: '$.status', content: row!.status === 'canceled' ? 'This checkout was cancelled.' : 'This checkout is not ready to complete: read its messages.' }]));
    const instrument = ((await c.req.json().catch(() => null)) as Json | null)?.payment?.instruments?.[0];
    //@protection
    if (typeof instrument?.id !== 'string' || !handlers.includes(instrument.handler_id)) return fail(c, 400, 'A payment instrument for a payment handler this business accepts is required.');
    if (!agent) return c.json(show(row!, [{ type: 'error', code: 'agent_blocked', severity: 'unrecoverable', content: 'Only agents the business can verify may place an order.' }]));
    // One checkout, one request id, whatever the platform sends next time: a retry with a new Idempotency-Key is never a second order.
    db.prepare('update checkouts set key = coalesce(key, ?), status = ? where id = ?').run(c.req.header('idempotency-key') ?? row!.id, 'complete_in_progress', row!.id);
    row = find(row!.id)!;
    //@wiring
    const doc = JSON.parse(row.doc) as Json;
    const a = await o.order({ agent: agent!, key: row.key!, item: doc.line_items[0].item.id, email: doc.buyer?.email, totalMinor: doc.totals[1].amount });
    if (a.status === 'done') {
      const done = { ...doc, messages: [], order: { id: a.reference, permalink_url: o.orderUrl(a.reference) }, payment: { instruments: [{ id: instrument.id, handler_id: instrument.handler_id, type: instrument.type, selected: true }] } };
      save(row, 'completed', done);
      return c.json(show({ id: row.id, status: 'completed', doc: JSON.stringify(done) }));
    }
    if (a.status === 'conflict') save(row, 'incomplete', doc);
    return c.json(show({ ...row, status: a.status === 'conflict' ? 'incomplete' : 'complete_in_progress' }, [{ type: a.status === 'waiting' ? 'info' : 'error', code: a.status === 'waiting' ? 'approval_required' : a.status === 'unknown' ? 'outcome_unknown' : 'price_changed', severity: 'recoverable', content: a.message }]));
  });
  return app;
}
