// The invented business's API as it already is: Harbour Inn, three rooms, a booking endpoint that honours Idempotency-Key, and an owner's export.
// Nothing here knows about HereWide. It only checks its own API key.
import { createServer } from 'node:http';

export const API_KEY = 'inn-demo-key'; // the inn's own credential; in real life from your server's configuration

/** Its OpenAPI description, as a business would already have it (served at /openapi.json too). */
export const description = {
  openapi: '3.1.0',
  info: { title: 'Harbour Inn API', version: '1.4.0' },
  components: {
    schemas: {
      Room: { type: 'string', enum: ['sea', 'garden', 'attic'] },
      Night: { type: 'string', format: 'date' },
      Booking: { type: 'object', required: ['booking_number', 'room', 'night', 'total_minor'], properties: { booking_number: { type: 'string' }, room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' }, total_minor: { type: 'integer' }, status: { type: 'string' } } },
    },
  },
  paths: {
    '/rooms/{room}/price': { get: { operationId: 'getRoomPrice', summary: 'Price of a room for one night', description: 'The price of one night in a room at Harbour Inn, and whether it is free.', parameters: [{ name: 'room', in: 'path', required: true, schema: { $ref: '#/components/schemas/Room' } }, { name: 'night', in: 'query', required: true, schema: { $ref: '#/components/schemas/Night' } }], responses: { 200: { description: 'The price', content: { 'application/json': { schema: { type: 'object', required: ['room', 'night', 'name', 'price_minor', 'currency', 'available'], properties: { room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' }, name: { type: 'string' }, price_minor: { type: 'integer' }, currency: { type: 'string' }, available: { type: 'boolean' } } } } } } } } },
    '/bookings': { post: { operationId: 'createBooking', summary: 'Book a room', description: 'Books one night in a room for a guest and returns the booking number. Check the price first.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['room', 'night', 'guest_email'], properties: { room: { $ref: '#/components/schemas/Room' }, night: { $ref: '#/components/schemas/Night' }, guest_email: { type: 'string', format: 'email' } } } } } }, responses: { 201: { description: 'Booked', content: { 'application/json': { schema: { $ref: '#/components/schemas/Booking' } } } }, 409: { description: 'That night is taken' } } } },
    '/bookings/{booking}/cancel': { post: { operationId: 'cancelBooking', summary: 'Cancel a booking', description: 'Cancels a booking by its number. Free until 48 hours before the night.', parameters: [{ name: 'booking', in: 'path', required: true, schema: { type: 'string', pattern: '^HI-\\d+$' } }], responses: { 200: { description: 'Cancelled', content: { 'application/json': { schema: { $ref: '#/components/schemas/Booking' } } } }, 404: { description: 'No such booking' } } } },
    '/enquiries': { post: { operationId: 'sendEnquiry', summary: 'Ask the inn a question', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email', 'message'], properties: { email: { type: 'string', format: 'email' }, message: { type: 'string', maxLength: 2000 } } } } } }, responses: { 202: { description: 'Received' } } } },
    '/admin/guests': { get: { operationId: 'exportGuests', summary: 'Every guest and their e-mail address, for the owner', responses: { 200: { description: 'Guests', content: { 'application/json': { schema: { type: 'object', properties: { guests: { type: 'array', items: { type: 'string' } } } } } } } } } },
  },
};

const PRICE = { sea: 14000, garden: 9000, attic: 6500 }; // pence
const NAME = { sea: 'Sea room', garden: 'Garden room', attic: 'Attic room' };

/** Starts the API on a free port of 127.0.0.1. `log` lists every request it received, so the demonstration can show what reached it. */
export async function startExistingApi() {
  const bookings = new Map(); // number -> booking
  const byKey = new Map(); // Idempotency-Key -> booking number
  const log = [];
  const keys = []; // every Idempotency-Key a booking request carried, in order
  let next = 2001;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    log.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/bookings' && req.method === 'POST') keys.push(req.headers['idempotency-key'] ?? null);
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/openapi.json') return send(200, description);
    if (req.headers.authorization !== `Bearer ${API_KEY}`) return send(401, { error: 'unknown key' });
    let m;
    if ((m = /^\/rooms\/([a-z]+)\/price$/.exec(url.pathname)) && req.method === 'GET') {
      const room = m[1]; const night = url.searchParams.get('night');
      if (!PRICE[room]) return send(404, { error: 'no such room' });
      const taken = [...bookings.values()].some((b) => b.room === room && b.night === night && b.status === 'confirmed');
      return send(200, { room, night, name: NAME[room], price_minor: PRICE[room], currency: 'GBP', available: !taken, internal_cost_minor: 3100 });
    }
    if (url.pathname === '/bookings' && req.method === 'POST') {
      const key = req.headers['idempotency-key'];
      if (key && byKey.has(key)) return send(201, bookings.get(byKey.get(key)));
      const { room, night, guest_email } = JSON.parse(raw || '{}');
      if ([...bookings.values()].some((b) => b.room === room && b.night === night && b.status === 'confirmed')) return send(409, { error: 'taken' });
      const b = { booking_number: `HI-${next++}`, room, night, total_minor: PRICE[room], status: 'confirmed', guest_email };
      bookings.set(b.booking_number, b);
      if (key) byKey.set(key, b.booking_number);
      return send(201, b);
    }
    if ((m = /^\/bookings\/(HI-\d+)\/cancel$/.exec(url.pathname)) && req.method === 'POST') {
      const b = bookings.get(m[1]);
      if (!b) return send(404, { error: 'no such booking' });
      b.status = 'cancelled';
      return send(200, b);
    }
    if (url.pathname === '/enquiries' && req.method === 'POST') return send(202, { received: true });
    if (url.pathname === '/admin/guests') return send(200, { guests: [...bookings.values()].map((b) => b.guest_email) });
    return send(404, { error: 'nothing here' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, log, keys, bookings, close: () => new Promise((r) => server.close(r)) };
}
