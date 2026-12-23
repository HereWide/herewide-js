// Second task, fastmcp for MCP and the Hono app it gives out for REST; OpenAPI by hand; over the business's existing REST API (given/inn-api.mjs), and a UCP checkout by hand.
//@wiring
import { FastMCP, UserError } from 'fastmcp';
import { z } from 'zod';
//@protection
import { agentOf } from '../given/agents.ts';
import { owner } from './guard.ts';
import { BookRoomRequest, bookRoom, CancelBookingRequest, cancelBooking, roomPrice, RoomPrice, ucpOptions } from './inn-core.ts';
import { ucpApp } from './ucp-by-hand.ts';

//@business
const tools = {
  room_price: { name: 'room_price', description: 'The price of one night in a room at Harbour Inn, and whether it is free.', parameters: RoomPrice, annotations: { title: 'Room price', readOnlyHint: true } },
  book_room: { name: 'book_room', description: 'Books one night in a room for a guest and returns the booking number. Check the price first.', parameters: BookRoomRequest, annotations: { title: 'Book a room', destructiveHint: true, idempotentHint: true } },
  cancel_booking: { name: 'cancel_booking', description: 'Cancels a booking by its number. Free until 48 hours before the night.', parameters: CancelBookingRequest, annotations: { title: 'Cancel a booking', destructiveHint: true, idempotentHint: true } },
};

//@wiring
const server = new FastMCP<{ agent: string | null }>({
  name: 'harbour-inn',
  version: '1.0.0',
  //@protection
  authenticate: async (request) => ({ agent: agentOf(request?.headers['x-demo-agent'] as string | undefined) }),
  //@wiring
});
const outputSchema = z.looseObject({});
//@protection
const verified = (session?: { agent: string | null }) => {
  if (!session?.agent) throw new UserError('Only agents the business can verify may do this.');
  return session.agent;
};
//@wiring
server.addTool({ ...tools.room_price, outputSchema, execute: async (input) => roomPrice(input) });
server.addTool({
  ...tools.book_room,
  outputSchema,
  execute: async (input, { session }) => {
    const a = await bookRoom(input, verified(session));
    if (a.status === 'conflict' || a.status === 'unknown') throw new UserError(a.message);
    return { ...a };
  },
});
server.addTool({
  ...tools.cancel_booking,
  outputSchema,
  execute: async (input, { session }) => {
    const a = await cancelBooking(input, verified(session));
    if (a.status === 'conflict' || a.status === 'unknown') throw new UserError(a.message);
    return { ...a };
  },
});

const openapi = {
  openapi: '3.1.0',
  info: { title: 'Harbour Inn for agents', version: '1.0.0' },
  paths: Object.fromEntries(
    Object.values(tools).map((t) => [
      `/api/${t.name}`,
      { post: { operationId: t.name, summary: t.annotations.title, description: t.description, requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(t.parameters) } } }, responses: { 200: { description: 'Done' }, 202: { description: 'Waiting for approval' }, 401: { description: 'Not a verified agent' }, 409: { description: 'Not done again' }, 422: { description: 'Invalid input' } } } },
    ]),
  ),
};
const app = server.getApp();
app.get('/openapi.json', (c) => c.json(openapi));
//@protection
app.route('/owner', owner);
for (const path of ['/api/book_room', '/api/cancel_booking']) app.use(path, async (c, next) => (agentOf(c.req.header('x-demo-agent')) ? next() : c.json({ message: 'Only agents the business can verify may do this.' }, 401)));
//@wiring
app.post('/api/room_price', async (c) => {
  const input = RoomPrice.safeParse(await c.req.json().catch(() => null));
  return input.success ? c.json(await roomPrice(input.data)) : c.json({ message: z.prettifyError(input.error) }, 422);
});
app.post('/api/book_room', async (c) => {
  const input = BookRoomRequest.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ message: z.prettifyError(input.error) }, 422);
  const a = await bookRoom(input.data, agentOf(c.req.header('x-demo-agent'))!);
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
app.post('/api/cancel_booking', async (c) => {
  const input = CancelBookingRequest.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ message: z.prettifyError(input.error) }, 422);
  const a = await cancelBooking(input.data, agentOf(c.req.header('x-demo-agent'))!);
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
app.route('/', ucpApp(ucpOptions));
await server.start({ transportType: 'httpStream', httpStream: { port: Number(process.env.PORT), host: '127.0.0.1', stateless: true, enableJsonResponse: true } });
