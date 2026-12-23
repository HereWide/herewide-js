// Second task, HereWide Actions: the business's existing REST API comes in from its OpenAPI description by naming operations (fromOpenAPI); actions.ucp gives the UCP profile and checkout.
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createActions, fromOpenAPI, NotDone, sqliteStore } from 'herewide/actions';
//@business
import { description } from '../given/inn-api.mjs';
//@protection
import { DatabaseSync } from 'node:sqlite';
import { agentOf } from '../given/agents.ts';
import { isOwner } from '../given/users.ts';

const ASK_ABOVE = 10_000; // pence
const db = new DatabaseSync(process.env.APP_DB!);
const store = sqliteStore(db);
db.exec("create table if not exists approvals (id text primary key, summary text not null, amount integer not null, state text not null default 'waiting')");
const spend = db.prepare("update approvals set state = 'used' where id = ? and state = 'approved'");
const ask = db.prepare("insert into approvals (id, summary, amount) values (?, ?, ?) on conflict (id) do update set state = 'waiting' where state = 'used'");
const agents = async (request: Request) => {
  const name = agentOf(request.headers.get('x-demo-agent'));
  return name ? { name } : null;
};

//@wiring
const actions = createActions({
  standalone: true,
  //@protection
  store,
  policy: ({ risk, terms, termsHash }) => {
    if (risk !== 'purchase' || terms.amountMinor! <= ASK_ABOVE || spend.run(termsHash).changes) return 'allow';
    ask.run(termsHash, terms.summary!, terms.amountMinor!);
    return 'wait';
  },
  //@wiring
});
const inn = fromOpenAPI(description, {
  baseUrl: process.env.INN_URL!,
  headers: () => ({ authorization: `Bearer ${process.env.INN_KEY}` }),
  timeoutMs: 2000,
  operations: {
    getRoomPrice: { access: 'public', name: 'room_price' },
    createBooking: {
      //@protection
      access: 'verified-agent',
      risk: 'purchase',
      //@business
      name: 'book_room',
      reference: 'booking_number',
      terms: async ({ room, night }: { room: string; night: string }) => {
        const q = await inn.request('getRoomPrice', { room, night });
        return { amountMinor: q.price_minor, currency: q.currency, quantity: 1, summary: `${q.name}, ${night}` };
      },
    },
    //@protection
    cancelBooking: { access: 'verified-agent', name: 'cancel_booking' },
    exportGuests: {},
    //@wiring
  },
});
for (const d of inn.definitions) actions.define(d);

//@wiring
const hosts = process.env.HOSTS!.split(',');
const http = actions.http('/api', { server: { name: 'harbour-inn', version: '1.0.0' }, agents, hosts });
const ucp = actions.ucp('/ucp', {
  price: { action: 'room_price', input: ({ id }) => { const [room, night] = id.split(':'); return { room, night }; }, read: (q: any) => ({ title: `${q.name}, ${q.night}`, unitPriceMinor: q.price_minor, currency: q.currency, available: q.available }) },
  order: { action: 'book_room', input: (o) => { if (o.lines.length !== 1 || o.lines[0]!.quantity !== 1) throw new NotDone('One room and one night per booking.'); const [room, night] = o.lines[0]!.id.split(':'); return { room, night, guest_email: o.buyer?.email }; } },
  paymentHandlers: { 'com.example.pay_at_desk': [{ id: 'desk', version: '2026-08-25', config: { note: 'Paid at the desk on arrival (demonstration)' } }] },
  links: { termsOfService: 'https://harbour-inn.example/terms', privacyPolicy: 'https://harbour-inn.example/privacy' },
  orderUrl: (reference) => `https://harbour-inn.example/bookings/${reference}`,
  agents,
  hosts,
});
const app = new Hono();
app.all('/api/*', (c) => http.handler(c.req.raw));
app.all('/ucp/*', (c) => ucp.handler(c.req.raw));
app.get('/.well-known/ucp', (c) => ucp.handler(c.req.raw));
//@protection
app.use('/owner/*', async (c, next) => (isOwner(c.req.header('authorization')) ? next() : c.json({ message: 'Owner only.' }, 401)));
app.get('/owner/approvals', (c) => c.json(db.prepare("select id, summary, amount from approvals where state = 'waiting'").all()));
app.post('/owner/approvals/:id', (c) => {
  const { changes } = db.prepare("update approvals set state = 'approved' where id = ? and state = 'waiting'").run(c.req.param('id'));
  return c.json({ approved: Number(changes) });
});
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
