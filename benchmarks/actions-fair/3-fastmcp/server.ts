// fastmcp: MCP is its own; REST through the Hono app it gives out; OpenAPI by hand (it can read OpenAPI, it does not write it).
//@wiring
import { FastMCP, UserError } from 'fastmcp';
import { z } from 'zod';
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

//@business
const nightsTool = {
  name: 'free_nights',
  description: 'Lists the free nights of a cabin in one month.',
  parameters: Nights,
  annotations: { title: 'Free nights', readOnlyHint: true },
};
const bookingTool = {
  name: 'book_cabin',
  description: 'Books one night in a cabin and returns the booking number. Check free_nights first.',
  parameters: BookingRequest,
  annotations: { title: 'Book a cabin', destructiveHint: true, idempotentHint: true },
};

//@wiring
const server = new FastMCP<{ id: string }>({
  name: 'cabins',
  version: '1.0.0',
  //@protection
  authenticate: async (request) => {
    const user = userOf(request?.headers.authorization);
    if (!user) throw new Response('Sign in first.', { status: 401 });
    return { id: user.id };
  },
  //@wiring
});
const outputSchema = z.looseObject({});
server.addTool({ ...nightsTool, outputSchema, execute: async (input) => findNights(input) });
server.addTool({
  ...bookingTool,
  outputSchema,
  execute: async (input, { session }) => {
    const a = await bookCabin(input, session!.id);
    if (a.status === 'conflict' || a.status === 'unknown') throw new UserError(a.message);
    return { ...a };
  },
});

const openapi = {
  openapi: '3.1.0',
  info: { title: 'Cabins', version: '1.0.0' },
  paths: Object.fromEntries(
    [nightsTool, bookingTool].map((t) => [
      `/api/${t.name}`,
      {
        post: {
          operationId: t.name,
          summary: t.annotations.title,
          description: t.description,
          requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(t.parameters) } } },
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
const app = server.getApp();
app.get('/openapi.json', (c) => c.json(openapi));
//@protection
app.route('/owner', owner);
app.use('/api/*', async (c, next) => (userOf(c.req.header('authorization')) ? next() : c.json({ message: 'Sign in first.' }, 401)));
//@wiring
app.post('/api/free_nights', async (c) => {
  const input = Nights.safeParse(await c.req.json().catch(() => null));
  return input.success ? c.json(await findNights(input.data)) : c.json({ message: z.prettifyError(input.error) }, 422);
});
app.post('/api/book_cabin', async (c) => {
  const input = BookingRequest.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ message: z.prettifyError(input.error) }, 422);
  const a = await bookCabin(input.data, userOf(c.req.header('authorization'))!.id);
  return c.json(a, a.status === 'done' ? 200 : a.status === 'waiting' ? 202 : 409);
});
await server.start({
  transportType: 'httpStream',
  httpStream: { port: Number(process.env.PORT), host: '127.0.0.1', stateless: true, enableJsonResponse: true },
});
