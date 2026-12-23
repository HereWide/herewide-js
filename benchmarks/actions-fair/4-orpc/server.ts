// oRPC 2 (beta): one definition gives REST, OpenAPI and MCP tools. Sign-in is its middleware; "once" is an ordinary call.
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { McpRegistrar } from '@orpc/mcp';
import { openapi, OpenAPIGenerator } from '@orpc/openapi';
import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { ORPCError, os } from '@orpc/server';
import { z } from 'zod';
//@business
import { book, freeNights, priceOf } from '../given/cabins.ts';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
import { userOf } from '../given/users.ts';
import { once, owner } from './guard.ts';

const signedIn = os.$context<{ authorization?: string | null }>().use(({ context, next }) => {
  const user = userOf(context.authorization);
  if (!user) throw new ORPCError('UNAUTHORIZED', { message: 'Sign in first.' });
  return next({ context: { user: user.id } });
});

//@business
const Cabin = z.enum(['loch', 'glen']);
const Nights = z.object({ cabin: Cabin, month: z.string().regex(/^\d{4}-\d{2}$/) });
const Booking = z.object({ cabin: Cabin, night: z.iso.date(), guest: z.string().min(2).max(80) });
//@protection
const BookingRequest = Booking.extend({ request_id: z.string().min(1).max(200).describe('Your own id for this request. The same one when you try again, a new one for a new order.') });

//@business
const router = {
  free_nights: signedIn
    .meta(openapi({ path: '/free_nights', summary: 'Free nights', description: 'Lists the free nights of a cabin in one month.' }))
    .input(Nights)
    .handler(async ({ input: { cabin, month } }) => ({ cabin, free: await freeNights(cabin, month) })),
  book_cabin: signedIn
    .meta(
      openapi({
        path: '/book_cabin',
        summary: 'Book a cabin',
        description: 'Books one night in a cabin and returns the booking number. Check free_nights first.',
      }),
    )
    .input(BookingRequest)
    .handler(async ({ input: { request_id, ...input }, context }) => {
      const amount = await priceOf(input.cabin);
      //@protection
      const order = { user: context.user, requestId: request_id, input, amount, summary: `${input.cabin} cabin, ${input.night}` };
      const a = await once(order, async () => {
        //@business
        const reference = await book(input.cabin, input.night, input.guest, amount);
        return { reference, night: input.night, paid: amount };
        //@protection
      });
      if (a.status === 'conflict' || a.status === 'unknown') throw new ORPCError('CONFLICT', { message: a.message });
      return a;
      //@business
    }),
};

//@wiring
const rest = new OpenAPIHandler(router);
const registrar = new McpRegistrar(router);
const mcp = createMcpHandler(async () => {
  const server = new McpServer({ name: 'cabins', version: '1.0.0' });
  await registrar.register(server, { context: (ctx) => ({ authorization: ctx.http?.req?.headers.get('authorization') }) });
  return server;
});
const spec = await new OpenAPIGenerator().generate(router, {
  version: '3.1.0',
  base: { info: { title: 'Cabins', version: '1.0.0' }, servers: [{ url: '/api' }] },
});

const app = new Hono();
app.get('/openapi.json', (c) => c.json(spec));
//@protection
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts) ?? next());
//@wiring
app.all('/api/mcp', (c) => mcp.fetch(c.req.raw));
app.all('/api/*', async (c) => {
  const { response } = await rest.handle(c.req.raw, { prefix: '/api', context: { authorization: c.req.header('authorization') } });
  return response ?? c.notFound();
});
//@protection
app.route('/owner', owner);
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
