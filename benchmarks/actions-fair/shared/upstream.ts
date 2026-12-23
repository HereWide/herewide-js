// What an alternative needs to call the business's EXISTING REST API (Harbour Inn, given/inn-api.mjs): its own key, one request id carried as Idempotency-Key, a time limit,
// and a change that may have happened is never treated as failed. Written once, copied into each of the four, counted for each.
//@wiring
const BASE = process.env.INN_URL!;
const KEY = process.env.INN_KEY!;

/** The answer is not known: the call may or may not have gone through. */
export class Uncertain extends Error {}
/** The inn's API said no, and nothing was done. */
export class Refused extends Error {
  status: number;
  constructor(status: number) {
    super(`The inn's API answered ${status}`);
    this.status = status;
  }
}
async function send(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
  let r: Response;
  try {
    r = await fetch(BASE + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: { authorization: `Bearer ${KEY}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw method === 'GET' ? new Error('The inn could not be reached.') : new Uncertain('The inn did not answer.');
  }
  if (r.status >= 500) throw method === 'GET' ? new Error('The inn failed.') : new Uncertain('The inn failed.');
  if (!r.ok) throw new Refused(r.status);
  return (await r.json()) as Record<string, unknown>;
}
const pick = (o: Record<string, unknown>, fields: string[]) => Object.fromEntries(fields.map((f) => [f, o[f]]));
export const price = async (room: string, night: string) => pick(await send('GET', `/rooms/${room}/price?night=${night}`), ['room', 'night', 'name', 'price_minor', 'currency', 'available']) as { room: string; night: string; name: string; price_minor: number; currency: string; available: boolean };
export const book = async (room: string, night: string, guest_email: string, key: string) => pick(await send('POST', '/bookings', { room, night, guest_email }, key), ['booking_number', 'room', 'night', 'total_minor', 'status']) as { booking_number: string; total_minor: number };
export const cancel = async (booking: string, key: string) => pick(await send('POST', `/bookings/${booking}/cancel`, {}, key), ['booking_number', 'room', 'night', 'total_minor', 'status']);
