// HereWide Actions, standalone (no account, nothing sent anywhere), with its SQLite store and a policy of the developer's own.
//@protection
import { DatabaseSync } from 'node:sqlite';
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createActions, sqliteStore } from 'herewide/actions';
//@business
import { book, freeNights, priceOf, type Cabin } from '../given/cabins.ts';
//@protection
import { isOwner, userOf, type User } from '../given/users.ts';

const ASK_ABOVE = 10_000; // pence
const db = new DatabaseSync(process.env.APP_DB!);
const store = sqliteStore(db);
db.exec("create table if not exists approvals (id text primary key, summary text not null, amount integer not null, state text not null default 'waiting')");
const spend = db.prepare("update approvals set state = 'used' where id = ? and state = 'approved'");
const ask = db.prepare("insert into approvals (id, summary, amount) values (?, ?, ?) on conflict (id) do update set state = 'waiting' where state = 'used'");

//@wiring
const actions = createActions<User>({
  standalone: true,
  //@protection
  store,
  user: (request) => userOf(request.headers.get('authorization')),
  policy: ({ risk, terms, termsHash }) => {
    if (risk === 'read' || terms.amountMinor! <= ASK_ABOVE || spend.run(termsHash).changes) return 'allow';
    ask.run(termsHash, terms.summary!, terms.amountMinor!);
    return 'wait';
  },
  //@wiring
});

//@business
const cabin = { type: 'string', enum: ['loch', 'glen'] };
actions.define<{ cabin: Cabin; month: string }>({
  name: 'free_nights',
  description: 'Lists the free nights of a cabin in one month.',
  risk: 'read',
  //@protection
  access: 'signed-in',
  //@business
  input: { cabin, month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' } },
  run: async ({ cabin, month }) => ({ result: { cabin, free: await freeNights(cabin, month) } }),
});
actions.define<{ cabin: Cabin; night: string; guest: string }>({
  name: 'book_cabin',
  title: 'Book a cabin',
  description: 'Books one night in a cabin and returns the booking number. Check free_nights first.',
  risk: 'purchase',
  //@protection
  access: 'signed-in',
  //@business
  input: { cabin, night: { type: 'string', format: 'date' }, guest: { type: 'string', minLength: 2, maxLength: 80 } },
  terms: async ({ cabin, night }) => ({ amountMinor: await priceOf(cabin), currency: 'GBP', quantity: 1, summary: `${cabin} cabin, ${night}` }),
  run: async ({ cabin, night, guest }, { terms }) => ({
    reference: await book(cabin, night, guest, terms.amountMinor!),
    result: { night, paid: terms.amountMinor },
  }),
});

//@wiring
const { handler } = actions.http('/api', {
  server: { name: 'cabins', version: '1.0.0' },
  //@protection
  hosts: process.env.HOSTS!.split(','),
  //@wiring
});
const app = new Hono();
app.all('/api/*', (c) => handler(c.req.raw));
//@protection
app.use('/owner/*', async (c, next) => (isOwner(c.req.header('authorization')) ? next() : c.json({ message: 'Owner only.' }, 401)));
app.get('/owner/approvals', (c) => c.json(db.prepare("select id, summary, amount from approvals where state = 'waiting'").all()));
app.post('/owner/approvals/:id', (c) => {
  const { changes } = db.prepare("update approvals set state = 'approved' where id = ? and state = 'waiting'").run(c.req.param('id'));
  return c.json({ approved: Number(changes) });
});
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
