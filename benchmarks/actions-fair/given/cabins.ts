// GIVEN to every implementation, counted for none: the business's existing booking system. It stands for something outside the action's own database (a payment
// provider, a property system): it takes no request id and refuses no duplicates, so every call is one more booking.
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const db = new DatabaseSync(process.env.CABINS_DB!);
db.exec('pragma busy_timeout = 5000');
const price = db.prepare('select minor from prices where cabin = ?');
const insert = db.prepare('insert into bookings (cabin, night, guest, paid) values (?, ?, ?, ?)');
const nights = db.prepare('select night from bookings where cabin = ? and night like ?');
const delay = Number(process.env.BOOK_DELAY_MS ?? 0);
/** For the outage measurement only: while OUTAGE_FILE exists the booking system is unreachable ('all': price and booking; 'write': booking only). Nothing happens when it is not set. */
const outage = process.env.OUTAGE_FILE;
const unreachable = (what: 'read' | 'write') => { if (outage && existsSync(outage) && (what === 'write' || readFileSync(outage, 'utf8') === 'all')) throw new Error('The booking system is unreachable.'); };

export type Cabin = 'loch' | 'glen';
export async function priceOf(cabin: Cabin): Promise<number> {
  unreachable('read');
  return (price.get(cabin) as { minor: number }).minor;
}
export async function freeNights(cabin: Cabin, month: string): Promise<string[]> {
  unreachable('read');
  const taken = new Set(nights.all(cabin, `${month}-%`).map((r) => (r as { night: string }).night));
  return Array.from({ length: 28 }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`).filter((n) => !taken.has(n));
}
/** The booking is made at once; the answer comes after the delay. A crash in between is the case that matters. */
export async function book(cabin: Cabin, night: string, guest: string, paid: number): Promise<string> {
  unreachable('write');
  const reference = `B-${insert.run(cabin, night, guest, paid).lastInsertRowid}`;
  if (delay) await sleep(delay);
  return reference;
}
