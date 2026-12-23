// Second task, official MCP TypeScript SDK v2: the business already has a REST API (given/inn-api.mjs). REST, OpenAPI and MCP for AI agents, and a UCP checkout, all by hand.
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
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
const mcp = createMcpHandler(() => {
  const server = new McpServer({ name: 'harbour-inn', version: '1.0.0' });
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
  return server;
});

const openapi = {
  openapi: '3.1.0',
  info: { title: 'Harbour Inn for agents', version: '1.0.0' },
  paths: Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      `/api/${name}`,
      { post: { operationId: name, summary: t.title, description: t.description, requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(t.inputSchema) } } }, responses: { 200: { description: 'Done' }, 202: { description: 'Waiting for approval' }, 401: { description: 'Not a verified agent' }, 409: { description: 'Not done again' }, 422: { description: 'Invalid input' } } } },
    ]),
  ),
};

const app = new Hono();
app.get('/openapi.json', (c) => c.json(openapi));
//@protection
app.route('/owner', owner);
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts) ?? next());
const verifiedOnly = async (c: { req: { header(n: string): string | undefined }; json(b: unknown, s: 401): Response }, next: () => Promise<void>) => (agentOf(c.req.header('x-demo-agent')) ? next() : c.json({ message: 'Only agents the business can verify may do this.' }, 401));
app.use('/api/book_room', verifiedOnly);
app.use('/api/cancel_booking', verifiedOnly);
//@wiring
app.all('/api/mcp', (c) => mcp.fetch(c.req.raw));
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
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
