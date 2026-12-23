// Vercel mcp-handler for MCP; @hono/zod-openapi (the most downloaded way to REST and OpenAPI from Zod in a Hono site) for the rest.
//@wiring
import { serve } from '@hono/node-server';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
import { createMiddleware } from 'hono/factory';
//@business
import { book, freeNights, priceOf } from '../given/cabins.ts';
//@protection
import { userOf } from '../given/users.ts';
import { once, owner } from './guard.ts';

//@business
const Cabin = z.enum(['loch', 'glen']);
const Nights = z.object({ cabin: Cabin, month: z.string().regex(/^\d{4}-\d{2}$/) });
const Booking = z.object({ cabin: Cabin, night: z.iso.date(), guest: z.string().min(2).max(80) });
//@protection
const BookingRequest = Booking.extend({ request_id: z.string().min(1).max(200).describe('Your own id for this request. The same one when you try again, a new one for a new order.') });

//@business
const tools = {
  free_nights: {
    title: 'Free nights',
    description: 'Lists the free nights of a cabin in one month.',
    inputSchema: Nights,
    annotations: { readOnlyHint: true },
  },
  book_cabin: {
    title: 'Book a cabin',
    description: 'Books one night in a cabin and returns the booking number. Check free_nights first.',
    inputSchema: BookingRequest,
    annotations: { destructiveHint: true, idempotentHint: true },
  },
};
async function findNights({ cabin, month }: z.infer<typeof Nights>) {
  return { cabin, free: await freeNights(cabin, month) };
}
//@protection
async function bookCabin({ request_id, ...input }: z.infer<typeof BookingRequest>, user: string) {
  const amount = await priceOf(input.cabin);
  return once({ user, requestId: request_id, input, amount, summary: `${input.cabin} cabin, ${input.night}` }, async () => {
    //@business
    const reference = await book(input.cabin, input.night, input.guest, amount);
    return { reference, night: input.night, paid: amount };
    //@protection
  });
}

//@wiring
const handler = createMcpHandler(
  (server) => {
    const answer = (value: Record<string, unknown>, isError = false) => ({
      content: [{ type: 'text' as const, text: JSON.stringify(value) }],
      structuredContent: value,
      isError,
    });
    server.registerTool('free_nights', tools.free_nights, async (input) => answer(await findNights(input)));
    server.registerTool('book_cabin', tools.book_cabin, async (input, ctx) => {
      const a = await bookCabin(input, ctx.http!.authInfo!.clientId);
      return answer(a, a.status === 'conflict' || a.status === 'unknown');
    });
  },
  { serverInfo: { name: 'cabins', version: '1.0.0' } },
);
//@protection
const mcp = withMcpAuth(
  handler,
  (_request, token) => {
    const user = userOf(`Bearer ${token}`);
    return user ? { token: token!, scopes: [], clientId: user.id } : undefined;
  },
  { required: true },
);
const signedIn = createMiddleware<{ Variables: { user: string } }>(async (c, next) => {
  const user = userOf(c.req.header('authorization'));
  if (!user) return c.json({ message: 'Sign in first.' }, 401);
  c.set('user', user.id);
  return next();
});

//@wiring
const route = <T extends z.ZodObject>(name: keyof typeof tools, schema: T) =>
  createRoute({
    method: 'post',
    path: `/api/${name}`,
    operationId: name,
    summary: tools[name].title,
    description: tools[name].description,
    middleware: [signedIn] as const,
    request: { body: { required: true, content: { 'application/json': { schema } } } },
    responses: {
      200: { description: 'Done' },
      202: { description: 'Waiting for approval' },
      400: { description: 'Invalid input' },
      401: { description: 'Not signed in' },
      409: { description: 'Not done again' },
    },
  });
const app = new OpenAPIHono();
//@protection
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts) ?? next());
//@wiring
app.openapi(route('free_nights', Nights), async (c) => c.json(await findNights(c.req.valid('json'))));
app.openapi(route('book_cabin', BookingRequest), async (c) => {
  const a = await bookCabin(c.req.valid('json'), c.get('user'));
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
app.doc31('/openapi.json', { openapi: '3.1.0', info: { title: 'Cabins', version: '1.0.0' } });
app.all('/api/mcp', (c) => mcp(c.req.raw));
//@protection
app.route('/owner', owner);
//@wiring
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
