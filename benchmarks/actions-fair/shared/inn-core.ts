// What the four alternatives share for the second task: the inn's three operations with the same protections (an agent the business trusts, one request carried out once,
// approval above £100 for exactly that order, the price from the inn, only declared fields passed on). Written once, copied into each, counted for each.
//@business
import { createHash } from 'node:crypto';
import { z } from 'zod';
import * as inn from './upstream.ts';
//@protection
import { once, type Answer } from './guard.ts';

//@business
const Room = z.enum(['sea', 'garden', 'attic']);
export const RoomPrice = z.object({ room: Room, night: z.iso.date() });
export const BookRoom = RoomPrice.extend({ guest_email: z.email() });
export const CancelBooking = z.object({ booking: z.string().regex(/^HI-\d+$/) });
//@protection
const requestId = z.string().min(16).max(200).describe('Your own random id for this request, at least 16 characters. The same one when you try again, a new one for a new order.');
export const BookRoomRequest = BookRoom.extend({ request_id: requestId });
export const CancelBookingRequest = CancelBooking.extend({ request_id: requestId });
const key = (agent: string, id: string) => createHash('sha256').update(JSON.stringify([agent, id])).digest('base64url');
const refusedAsConflict = (a: Answer<Record<string, unknown>>): Answer<Record<string, unknown>> => (a.status === 'done' && 'refused' in a.result ? { status: 'conflict', message: `The inn said no (${String(a.result.refused)}). Nothing was done.` } : a);
const unsure = async (run: () => Promise<Answer<Record<string, unknown>>>): Promise<Answer<Record<string, unknown>>> => {
  try {
    return await run();
  } catch (e) {
    if (e instanceof inn.Uncertain) return { status: 'unknown', message: 'The inn did not answer. It may or may not have been done: do not order again, ask the business.' };
    throw e;
  }
};
const settle = async <R>(run: () => Promise<R>) => {
  try {
    return await run();
  } catch (e) {
    if (e instanceof inn.Refused) return { refused: e.status } as never; // nothing was done: a settled answer
    throw e;
  }
};

//@business
export const roomPrice = (input: z.infer<typeof RoomPrice>) => inn.price(input.room, input.night);
//@protection
export async function bookRoom({ request_id, ...input }: z.infer<typeof BookRoomRequest>, agent: string, expectMinor?: number): Promise<Answer<Record<string, unknown>>> {
  const q = await inn.price(input.room, input.night);
  if (expectMinor !== undefined && expectMinor !== q.price_minor) return { status: 'conflict', message: 'The price is no longer the one shown.' };
  return unsure(async () => refusedAsConflict(await once({ user: agent, requestId: request_id, input, amount: q.price_minor, summary: `${q.name}, ${input.night}` }, () => settle(() => inn.book(input.room, input.night, input.guest_email, key(agent, request_id))))));
}
export const cancelBooking = ({ request_id, ...input }: z.infer<typeof CancelBookingRequest>, agent: string): Promise<Answer<Record<string, unknown>>> =>
  unsure(async () => refusedAsConflict(await once({ user: agent, requestId: request_id, input, amount: 0, summary: `Cancel ${input.booking}` }, () => settle(() => inn.cancel(input.booking, key(agent, request_id))))));

//@wiring
/** What UCP needs from the inn: its price for one item ("room:night"), and to place the order. */
export const ucpOptions = {
  price: async (item: string) => {
    const asked = RoomPrice.safeParse(Object.fromEntries([['room', item.split(':')[0]], ['night', item.split(':')[1]]]));
    const q = asked.success ? await roomPrice(asked.data).catch(() => null) : null;
    return q ? { title: `${q.name}, ${q.night}`, unitPriceMinor: q.price_minor, currency: q.currency, available: q.available } : null;
  },
  order: async (o: { agent: string; key: string; item: string; email?: string; totalMinor: number }) => {
    const [room, night] = o.item.split(':');
    const asked = BookRoomRequest.safeParse({ room, night, guest_email: o.email, request_id: o.key });
    if (!asked.success) return { status: 'conflict', message: 'This order cannot be taken as it is.' } as const;
    const a = await bookRoom(asked.data, o.agent, o.totalMinor);
    return a.status === 'done' ? { status: 'done', reference: String((a.result as { booking_number?: string }).booking_number) } as const : a;
  },
  paymentHandlers: { 'com.example.pay_at_desk': [{ id: 'desk', version: '2026-08-25', config: { note: 'Paid at the desk on arrival (demonstration)' } }] },
  links: [{ type: 'terms_of_service', url: 'https://harbour-inn.example/terms' }, { type: 'privacy_policy', url: 'https://harbour-inn.example/privacy' }],
  orderUrl: (reference: string) => `https://harbour-inn.example/bookings/${reference}`,
};
