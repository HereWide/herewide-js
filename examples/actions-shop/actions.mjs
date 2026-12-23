// A small online shop (invented: Tidewater Prints): its catalogue, prices, delivery and orders, written once as actions. From them come a REST API, MCP
// tools, browser-agent tools, and UCP (catalogue, checkout with delivery, order status) for AI shopping platforms. Payments: HereWide's labelled sandbox
// provider only; nothing is ever charged. Standalone: nothing is sent to HereWide.
import { generateKeyPairSync } from 'node:crypto';
import { createActions, NotDone } from 'herewide/actions';

export const PRINTS = {
  'tide-a4': { title: 'Tide chart print, A4', priceMinor: 2400, stock: 30 },
  'tide-a3': { title: 'Tide chart print, A3', priceMinor: 3600, stock: 12 },
  'harbour-card': { title: 'Harbour gift card (sent by email)', priceMinor: 2500, stock: 1000, digital: true },
};
export const orders = new Map(); // ref -> { items, address, delivery, status, request }
const DELIVERY = { GB: [{ id: 'second-class', title: 'Royal Mail 2nd class', amountMinor: 350 }, { id: 'tracked-24', title: 'Tracked 24', amountMinor: 650 }] };

export const actions = createActions({
  business: { name: 'Print Shop', about: 'Art prints, delivered (an invented shop)' },
  standalone: true,
  limits: { currency: 'GBP', maxAmountMinor: 50_000, maxQuantity: 10 },
  onEvent: (e) => console.log(`[actions] ${e.via} · ${e.agent ?? 'unnamed'} · ${e.action} · ${e.status}${e.reason ? ` (${e.reason})` : ''}`),
});
const product = (id) => { const p = PRINTS[id]; return p && { id, title: p.title, unitPriceMinor: p.priceMinor, currency: 'GBP', available: p.stock > 0, requiresShipping: !p.digital }; };

actions.define({ name: 'print_price', description: 'Price and availability of one print.', risk: 'read', access: 'public', input: { id: { type: 'string', maxLength: 40 }, quantity: { type: 'integer', minimum: 1 } },
  run: ({ id, quantity }) => ({ result: PRINTS[id] ? { ...product(id), available: PRINTS[id].stock >= quantity } : null }) });
actions.define({ name: 'search_prints', description: 'Prints whose title contains the words.', risk: 'read', access: 'public', input: { query: { type: 'string', maxLength: 80 }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
  run: ({ query = '', limit = 20 }) => ({ result: Object.keys(PRINTS).filter((id) => PRINTS[id].title.toLowerCase().includes(query.toLowerCase())).slice(0, limit).map(product) }) });
actions.define({ name: 'lookup_prints', description: 'Prints by id.', risk: 'read', access: 'public', input: { ids: { type: 'array', items: { type: 'string' }, maxItems: 50 } },
  run: ({ ids }) => ({ result: ids.filter((id) => PRINTS[id]).map(product) }) });
actions.define({ name: 'delivery_options', description: 'Delivery options and prices to a country.', risk: 'read', access: 'public', input: { country: { type: 'string', pattern: '^[A-Z]{2}$' } },
  run: ({ country }) => ({ result: DELIVERY[country] ?? [] }) });
actions.define({ name: 'returns_policy', title: 'Returns policy', description: 'How to return a print. Not a UCP capability: offered over REST, MCP and to browser agents.', risk: 'read', access: 'public', input: {},
  run: () => ({ result: { days: 30, condition: 'unopened', how: 'Reply to your order email.' } }) });
actions.define({
  name: 'order_prints', description: 'Places an order for prints at the shop\'s own prices.', risk: 'purchase', access: 'verified-agent',
  input: { items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } } }, minItems: 1 }, email: { type: 'string' }, address: { type: 'object', properties: Object.fromEntries(['first_name', 'last_name', 'street_address', 'extended_address', 'address_locality', 'address_region', 'postal_code', 'address_country'].map((k) => [k, { type: 'string' }])) }, delivery: { type: 'string' } },
  terms: ({ items, delivery, address }) => ({ amountMinor: items.reduce((t, i) => t + (PRINTS[i.id]?.priceMinor ?? 0) * i.quantity, 0) + ((DELIVERY[address?.address_country] ?? []).find((d) => d.id === delivery)?.amountMinor ?? 0), currency: 'GBP', quantity: Math.max(...items.map((i) => i.quantity)) }),
  find: (key) => { const hit = [...orders.entries()].find(([, o]) => o.request === key); return hit ? { reference: hit[0] } : null; },
  run: ({ items, address, delivery }, { idempotencyKey }) => {
    for (const i of items) if (!PRINTS[i.id] || PRINTS[i.id].stock < i.quantity) throw new NotDone(`${i.id} is not available in that quantity.`);
    for (const i of items) PRINTS[i.id].stock -= i.quantity;
    const ref = `TP-${1000 + orders.size + 1}`;
    orders.set(ref, { items, address, delivery, status: 'confirmed', request: idempotencyKey });
    return { reference: ref };
  },
});
actions.define({ name: 'order_status', description: 'Where an order is.', risk: 'read', access: 'verified-agent', input: { reference: { type: 'string' } },
  offer: { rest: false, mcp: false, webmcp: false }, // only through UCP, which answers the agent that placed the order and nobody else
  run: ({ reference }) => ({ result: orders.has(reference) ? { status: orders.get(reference).status, events: [] } : null }) });

// The key that signs order webhooks to platforms. A real shop keeps one (rotated) in its secrets; made at start-up here.
const signing = { ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), kty: 'EC', crv: 'P-256', kid: `shop-${Date.now()}` };

export function ucpFor(origin) {
  return actions.ucp('/ucp', {
    price: { action: 'print_price', input: (item) => item, read: (r) => r && { title: r.title, unitPriceMinor: r.unitPriceMinor, currency: 'GBP', available: r.available, requiresShipping: r.requiresShipping } },
    order: { action: 'order_prints', input: (o) => ({ items: o.lines.map((l) => ({ id: l.id, quantity: l.quantity })), email: o.buyer?.email, ...(o.fulfilment ? { address: o.fulfilment.destination, delivery: o.fulfilment.option.id } : {}) }) },
    paymentHandlers: { 'com.example.sandbox_card': [{ id: 'sandbox_card', version: '2026-08-25', available_instruments: [{ type: 'card' }], config: { environment: 'sandbox', charges: false } }] },
    payments: { sandbox_card: 'sandbox' }, // HereWide's labelled sandbox provider: success_token authorises, fail_token declines, nothing is charged
    links: { termsOfService: `${origin}/terms`, privacyPolicy: `${origin}/privacy` },
    orderUrl: (ref) => `${origin}/orders/${ref}`,
    fulfilment: { action: 'delivery_options', input: (q) => ({ country: q.destination.address_country ?? '' }), read: (r) => r },
    catalogue: { currency: 'GBP', search: { action: 'search_prints', input: (q) => q, read: (r) => r }, lookup: { action: 'lookup_prints', input: (ids) => ({ ids }), read: (r) => r } },
    orders: { action: 'order_status', input: (reference) => ({ reference }), read: (r) => r, signingKey: signing },
    // DEMONSTRATION ONLY: a header names the agent. A real shop proves agents with verifySignatures (RFC 9421).
    agents: async (r) => (r.headers.get('x-demo-agent') ? { name: r.headers.get('x-demo-agent') } : null),
  });
}
