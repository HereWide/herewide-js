// A marketplace (an invented one for used workshop equipment): anyone's assistant may search listings; a signed-in buyer's assistant may ask a seller a
// question or request to buy; a request names one listing, at the seller's price, once. Sellers' and buyers' records stay apart.
import { createActions, NotDone } from 'herewide/actions';

export const listings = new Map([
  ['L-101', { seller: 's_mill', title: 'Bandsaw, 14 inch', priceMinor: 42000, stock: 1, status: 'live' }],
  ['L-102', { seller: 's_mill', title: 'Pillar drill', priceMinor: 18500, stock: 2, status: 'live' }],
  ['L-103', { seller: 's_forge', title: 'Anvil, 50 kg', priceMinor: 26000, stock: 1, status: 'sold' }],
]);
export const enquiries = []; // { listing, buyer, request } — the question itself goes to the seller by the marketplace's own messaging, never through an analytics tool
export const orders = []; // { ref, listing, buyer, request, amountMinor }

export const actions = createActions({
  business: { name: 'Workshop Marketplace', about: 'Used workshop equipment from many sellers (an invented marketplace)' },
  standalone: true,
  user: (request) => { const who = request.headers.get('x-demo-user'); return who ? { id: who } : null; }, // the marketplace's own sign-in; a demonstration header here
  limits: { currency: 'GBP', maxAmountMinor: 100_000, maxQuantity: 2 }, // the most any assistant may request at once, whatever else is set
  onEvent: (e) => console.log(`[actions] ${e.via} · ${e.agent ?? 'unnamed'} · ${e.action} · ${e.status}${e.reason ? ` (${e.reason})` : ''}`),
});

const live = (id) => { const l = listings.get(id); return l && l.status === 'live' ? l : null; };

actions.define({
  name: 'search_listings', title: 'Search listings', description: 'Live listings whose title contains the words, with price and how many are left.',
  risk: 'read', access: 'public', input: { words: { type: 'string', maxLength: 80, examples: ['drill'] } },
  run: ({ words }) => ({ result: [...listings.entries()].filter(([, l]) => l.status === 'live' && l.title.toLowerCase().includes(words.toLowerCase())).map(([id, l]) => ({ id, title: l.title, price_minor: l.priceMinor, currency: 'GBP', left: l.stock })) }),
});

actions.define({
  name: 'ask_seller', title: 'Ask the seller a question', description: 'Sends the seller of a live listing a question from the signed-in buyer. The seller answers in the marketplace.',
  risk: 'write', access: 'signed-in', input: { listing: { type: 'string', pattern: '^L-\\d+$' }, question: { type: 'string', minLength: 3, maxLength: 1000 } },
  run: ({ listing }, { user, idempotencyKey }) => { if (!live(listing)) throw new NotDone('That listing is not live.'); enquiries.push({ listing, buyer: user.id, request: idempotencyKey }); return { reference: `Q-${enquiries.length}` }; },
});

actions.define({
  name: 'request_to_buy', title: 'Request to buy', description: 'Asks the seller to sell a live listing to the signed-in buyer at the listed price. Nothing is charged until the seller accepts.',
  risk: 'purchase', access: 'signed-in', input: { listing: { type: 'string', pattern: '^L-\\d+$' }, quantity: { type: 'integer', minimum: 1, maximum: 2 } },
  terms: ({ listing, quantity }) => { const l = live(listing); if (!l) throw new NotDone('That listing is not live.'); return { amountMinor: l.priceMinor * quantity, currency: 'GBP', quantity, summary: `${l.title} x${quantity}` }; },
  // The marketplace's own records settle a request that was cut off: was an order made for this request id?
  find: (key) => { const o = orders.find((x) => x.request === key); return o ? { reference: o.ref } : null; },
  run: ({ listing, quantity }, { user, idempotencyKey, terms }) => {
    const l = live(listing);
    if (!l || l.stock < quantity) throw new NotDone('Not enough left.');
    if (l.seller === user.id) throw new NotDone('That is your own listing.');
    l.stock -= quantity;
    const ref = `O-${500 + orders.length + 1}`;
    orders.push({ ref, listing, buyer: user.id, request: idempotencyKey, amountMinor: terms.amountMinor });
    return { reference: ref, result: { status: 'awaiting_seller' } };
  },
});
