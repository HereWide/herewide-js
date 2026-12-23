// What this (invented) business can do, written once. Everything else is made from this.
import { DatabaseSync } from 'node:sqlite';
import { createActions, NotDone, sqliteStore } from 'herewide/actions';

const PRICE = { loch: 12000, glen: 9500 }; // pence
// The business's own records: one row for a cabin and a night, and which request it came from. A real site has this already.
const db = new DatabaseSync(process.env.ACTIONS_DB ?? ':memory:');
db.exec('create table if not exists bookings (id integer primary key autoincrement, cabin text not null, night text not null, request text not null unique, unique (cabin, night))');
const number = (row) => `B-${1000 + Number(row.id)}`;

export const actions = createActions({
  // Whose tools these are: AI assistants are told this when they connect.
  business: { name: 'Example Cabins', about: 'Two holiday cabins, Loch and Glen, booked by the night (an invented business)' },
  standalone: process.env.STANDALONE === '1', // said on purpose: without it, missing HereWide keys stop the server instead of switching the rules off
  store: sqliteStore(db), // which requests were carried out: with a file it survives restarts; several servers share sqlStore (PostgreSQL) or redisStore
  limits: { currency: 'GBP', maxAmountMinor: 50000 }, // for agents, whatever else is set
  onEvent: (e) => console.log(e.at, e.action, e.via, e.agent, e.identity, e.status, e.reference ?? ''), // never the input or the person
  onError: (error, about) => console.error(about.action, about.step, error),
});

actions.define({
  name: 'free_nights',
  description: 'Lists the free nights of a cabin in one month, and its price a night.',
  risk: 'read', rule: 'browse', access: 'public',
  input: { cabin: { type: 'string', enum: ['loch', 'glen'] }, month: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'Such as 2027-06', examples: ['2027-06'] } },
  run: ({ cabin, month }) => ({ result: { cabin, price_a_night: `£${(PRICE[cabin] / 100).toFixed(2)}`, free: Array.from({ length: 28 }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter((n) => !db.prepare('select 1 from bookings where cabin = ? and night = ?').get(cabin, n)) } }),
});

export const bookCabin = actions.define({
  name: 'book_cabin',
  title: 'Book a cabin',
  description: 'Books one night in a cabin for a named guest and returns the booking number. Check free_nights first.',
  risk: 'purchase', rule: 'book',
  access: 'public', // anybody may book a cabin here, as on the form. Leave it out and nobody can call it; use 'signed-in' for what belongs to one customer
  input: { cabin: { type: 'string', enum: ['loch', 'glen'] }, night: { type: 'string', format: 'date' }, guest: { type: 'string', minLength: 2, maxLength: 80 } },
  // Your own records settle a request that was cut off (a crash between booking and answering).
  find: (key) => { const row = db.prepare('select id from bookings where request = ?').get(key); return row ? { reference: number(row) } : null; },
  // The price is worked out here. Whatever an agent believes it to be does not matter.
  // The summary is what the owner reads when asked to approve: what and when, never who.
  terms: ({ cabin, night }) => ({ amountMinor: PRICE[cabin], currency: 'GBP', quantity: 1, summary: `${cabin === 'loch' ? 'Loch' : 'Glen'} cabin, ${night}` }),
  run: ({ cabin, night }, { idempotencyKey }) => {
    const row = db.prepare('insert into bookings (cabin, night, request) values (?, ?, ?) on conflict (cabin, night) do nothing returning id').get(cabin, night, idempotencyKey);
    if (!row) throw new NotDone('That night has been taken. Look at free_nights for another.');
    const reference = number(row);
    return { reference, result: { cabin, night }, sale: { kind: 'booking', lines: [{ item: cabin, slot: night, unitAmountMinor: PRICE[cabin], listAmountMinor: PRICE[cabin], available: 1 }], chargedMinor: PRICE[cabin] } };
  },
});
