// Second task, Vercel mcp-handler for MCP and @hono/zod-openapi for REST and OpenAPI, over the business's existing REST API (given/inn-api.mjs), and a UCP checkout by hand.
//@wiring
import { serve } from '@hono/node-server';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { createMcpHandler } from 'mcp-handler';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
import { createMiddleware } from 'hono/factory';
import { agentOf } from '../given/agents.ts';
import { owner } from './guard.ts';
import { BookRoomRequest, bookRoom, CancelBookingRequest, cancelBooking, roomPrice, RoomPrice, ucpOptions } from './inn-core.ts';
import { ucpApp } from './ucp-by-hand.ts';

//@business
const tools = {
  room_price: { title: 'Room price', description: 'The price of one night in a room at Harbour Inn, and whether it is free.', inputSchema: RoomPrice, annotations: { readOnlyHint: true } },
  book_room: { title: 'Book a room', description: 'Books one night in a room for a guest and returns the booking number. Check the price first.', inputSchema: BookRoomRequest, annotations: { destructiveHint: true, idempotentHint: true } },
  cancel_booking: { title: 'Cancel a booking', description: 'Cancels a booking by its number. Free until 48 hours before the night.', inputSchema: CancelBookingRequest, annotations: { destructiveHint: true, idempotentHint: true } },
};

//@wiring
const mcp = createMcpHandler(
  (server) => {
    const answer = (value: Record<string, unknown>, isError = false) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value, isError });
    //@protection
    const verified = (ctx: { http?: { req?: Request } }) => agentOf(ctx.http?.req?.headers.get('x-demo-agent'));
    const refuse = answer({ status: 'refused', message: 'Only agents the business can verify may do this.' }, true);
    //@wiring
    server.registerTool('room_price', tools.room_price, async (input) => answer(await roomPrice(input)));
    server.registerTool('book_room', tools.book_room, async (input, ctx) => {
      const agent = verified(ctx);
      if (!agent) return refuse;
      const a = await bookRoom(input, agent);
      return answer(a, a.status === 'conflict' || a.status === 'unknown');
    });
    server.registerTool('cancel_booking', tools.cancel_booking, async (input, ctx) => {
      const agent = verified(ctx);
      if (!agent) return refuse;
      const a = await cancelBooking(input, agent);
      return answer(a, a.status === 'conflict' || a.status === 'unknown');
    });
  },
  { serverInfo: { name: 'harbour-inn', version: '1.0.0' } },
);

//@protection
const verifiedOnly = createMiddleware<{ Variables: { agent: string } }>(async (c, next) => {
  const agent = agentOf(c.req.header('x-demo-agent'));
  if (!agent) return c.json({ message: 'Only agents the business can verify may do this.' }, 401);
  c.set('agent', agent);
  return next();
});

//@wiring
const route = <T extends z.ZodObject>(name: keyof typeof tools, schema: T, protectedRoute: boolean) =>
  createRoute({
    method: 'post',
    path: `/api/${name}`,
    operationId: name,
    summary: tools[name].title,
    description: tools[name].description,
    middleware: protectedRoute ? ([verifiedOnly] as const) : ([] as const),
    request: { body: { required: true, content: { 'application/json': { schema } } } },
    responses: { 200: { description: 'Done' }, 202: { description: 'Waiting for approval' }, 400: { description: 'Invalid input' }, 401: { description: 'Not a verified agent' }, 409: { description: 'Not done again' } },
  });
const app = new OpenAPIHono();
//@protection
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts) ?? next());
//@wiring
app.openapi(route('room_price', RoomPrice, false), async (c) => c.json(await roomPrice(c.req.valid('json'))));
app.openapi(route('book_room', BookRoomRequest, true), async (c) => {
  const a = await bookRoom(c.req.valid('json'), c.get('agent' as never));
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
app.openapi(route('cancel_booking', CancelBookingRequest, true), async (c) => {
  const a = await cancelBooking(c.req.valid('json'), c.get('agent' as never));
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
app.doc31('/openapi.json', { openapi: '3.1.0', info: { title: 'Harbour Inn for agents', version: '1.0.0' } });
app.all('/api/mcp', (c) => mcp(c.req.raw));
app.route('/', ucpApp(ucpOptions));
//@protection
app.route('/owner', owner);
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
