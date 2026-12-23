// Second task, oRPC 2 (beta): one definition for REST, OpenAPI and MCP, over the business's existing REST API (given/inn-api.mjs), and a UCP checkout by hand.
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { McpRegistrar } from '@orpc/mcp';
import { openapi, OpenAPIGenerator } from '@orpc/openapi';
import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { ORPCError, os } from '@orpc/server';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
import { agentOf } from '../given/agents.ts';
import { owner } from './guard.ts';
import { BookRoomRequest, bookRoom, CancelBookingRequest, cancelBooking, roomPrice, RoomPrice, ucpOptions } from './inn-core.ts';
import { ucpApp } from './ucp-by-hand.ts';

type Context = { proof?: string | null };
const open = os.$context<Context>();
const verified = open.use(({ context, next }) => {
  const agent = agentOf(context.proof);
  if (!agent) throw new ORPCError('UNAUTHORIZED', { message: 'Only agents the business can verify may do this.' });
  return next({ context: { agent } });
});

//@business
const router = {
  room_price: open
    .meta(openapi({ path: '/room_price', summary: 'Room price', description: 'The price of one night in a room at Harbour Inn, and whether it is free.' }))
    .input(RoomPrice)
    .handler(({ input }) => roomPrice(input)),
  book_room: verified
    .meta(openapi({ path: '/book_room', summary: 'Book a room', description: 'Books one night in a room for a guest and returns the booking number. Check the price first.' }))
    .input(BookRoomRequest)
    .handler(async ({ input, context }) => {
      const a = await bookRoom(input, context.agent);
      if (a.status === 'conflict' || a.status === 'unknown') throw new ORPCError('CONFLICT', { message: a.message });
      return a;
    }),
  cancel_booking: verified
    .meta(openapi({ path: '/cancel_booking', summary: 'Cancel a booking', description: 'Cancels a booking by its number. Free until 48 hours before the night.' }))
    .input(CancelBookingRequest)
    .handler(async ({ input, context }) => {
      const a = await cancelBooking(input, context.agent);
      if (a.status === 'conflict' || a.status === 'unknown') throw new ORPCError('CONFLICT', { message: a.message });
      return a;
    }),
};

//@wiring
const rest = new OpenAPIHandler(router);
const registrar = new McpRegistrar(router);
const mcp = createMcpHandler(async () => {
  const server = new McpServer({ name: 'harbour-inn', version: '1.0.0' });
  await registrar.register(server, { context: (ctx) => ({ proof: ctx.http?.req?.headers.get('x-demo-agent') }) });
  return server;
});
const spec = await new OpenAPIGenerator().generate(router, { version: '3.1.0', base: { info: { title: 'Harbour Inn for agents', version: '1.0.0' }, servers: [{ url: '/api' }] } });

const app = new Hono();
app.get('/openapi.json', (c) => c.json(spec));
//@protection
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts) ?? next());
//@wiring
app.all('/api/mcp', (c) => mcp.fetch(c.req.raw));
app.all('/api/*', async (c) => {
  const { response } = await rest.handle(c.req.raw, { prefix: '/api', context: { proof: c.req.header('x-demo-agent') } });
  return response ?? c.notFound();
});
app.route('/', ucpApp(ucpOptions));
//@protection
app.route('/owner', owner);
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
