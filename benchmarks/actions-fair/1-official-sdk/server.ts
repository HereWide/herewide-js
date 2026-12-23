// Official MCP TypeScript SDK v2 by hand, in a Hono site. REST and OpenAPI are written by hand: the SDK offers neither.
//@wiring
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
//@business
import { book, freeNights, priceOf } from '../given/cabins.ts';
//@protection
import { hostHeaderValidationResponse, originValidationResponse } from '@modelcontextprotocol/server';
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
const mcp = createMcpHandler(() => {
  const server = new McpServer({ name: 'cabins', version: '1.0.0' });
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
  return server;
});

const openapi = {
  openapi: '3.1.0',
  info: { title: 'Cabins', version: '1.0.0' },
  paths: Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      `/api/${name}`,
      {
        post: {
          operationId: name,
          summary: t.title,
          description: t.description,
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(t.inputSchema) } } },
          responses: {
            200: { description: 'Done' },
            202: { description: 'Waiting for approval' },
            401: { description: 'Not signed in' },
            409: { description: 'Not done again' },
            422: { description: 'Invalid input' },
          },
        },
      },
    ]),
  ),
};

const app = new Hono<{ Variables: { user: string } }>();
app.get('/openapi.json', (c) => c.json(openapi));
//@protection
app.route('/owner', owner);
const hosts = ['127.0.0.1', 'localhost'];
app.use('/api/*', async (c, next) => {
  const stranger = hostHeaderValidationResponse(c.req.raw, hosts) ?? originValidationResponse(c.req.raw, hosts);
  if (stranger) return stranger;
  const user = userOf(c.req.header('authorization'));
  if (!user) return c.json({ message: 'Sign in first.' }, 401);
  c.set('user', user.id);
  return next();
});
//@wiring
app.all('/api/mcp', (c) => mcp.fetch(c.req.raw, { authInfo: { token: '', scopes: [], clientId: c.get('user') } }));
app.post('/api/free_nights', async (c) => {
  const input = Nights.safeParse(await c.req.json().catch(() => null));
  return input.success ? c.json(await findNights(input.data)) : c.json({ message: z.prettifyError(input.error) }, 422);
});
app.post('/api/book_cabin', async (c) => {
  const input = BookingRequest.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ message: z.prettifyError(input.error) }, 422);
  const a = await bookCabin(input.data, c.get('user'));
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: '127.0.0.1' });
