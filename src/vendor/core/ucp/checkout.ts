/**
 * The checkout engine: turns a platform's Create or Update Checkout input plus the connector's quote into the
 * stored checkout and its status, messages and totals (UCP 2026-08-25, checkout/index.md, fulfillment.md, discount.md).
 * Pure apart from id generation; the gateway (gateway.ts) persists, negotiates and logs.
 *
 * Rules kept here, whatever the connector:
 *   - The business is the authority for prices, titles, totals, applied discounts and fulfilment options: those
 *     fields are never taken from the platform.
 *   - Totals are integer minor units: exactly one subtotal and one total; discounts negative; the total equals the
 *     sum of every other entry.
 *   - Status: ready_for_complete only when Complete would be accepted (every line sellable, delivery chosen when
 *     needed, no outstanding error); requires_escalation when only the buyer can resolve something (continue_url).
 */
import { randomBytes } from 'node:crypto';
import type { DiscountQuote, Quote, QuoteInput, UcpPostalAddress } from './quote-types';

export type Severity = 'recoverable' | 'requires_buyer_input' | 'requires_buyer_review' | 'unrecoverable';
export interface UcpMessage { type: 'error' | 'warning' | 'info'; code?: string; content: string; severity?: Severity; path?: string }
export interface UcpTotal { type: string; amount: number; display_text?: string }
export interface UcpLineItem { id: string; item: { id: string; title: string; price: number; image_url?: string }; quantity: number; totals: UcpTotal[]; parent_id?: string }
export interface UcpDestination extends UcpPostalAddress { id: string; type: 'shipping_address' }
export interface UcpOption { id: string; title: string; totals: UcpTotal[]; carrier?: string; earliest_fulfillment_time?: string; latest_fulfillment_time?: string }
export interface UcpGroup { id: string; line_item_ids: string[]; options?: UcpOption[]; selected_option_id?: string | null }
export interface UcpMethod { id: string; type: string; line_item_ids: string[]; destinations?: UcpDestination[]; selected_destination_id?: string | null; groups?: UcpGroup[] }
export interface UcpApplied { code?: string; title: string; amount: number; automatic?: boolean; allocations?: Array<{ path: string; amount: number }> }
export interface UcpInstrument { id: string; handler_id: string; type: string; selected?: boolean; display?: Record<string, unknown>; billing_address?: UcpPostalAddress }

/** What is stored for a checkout (the response without `ucp`, `id`, `status`, `currency` and `links`). */
export interface StoredCheckout {
  line_items: UcpLineItem[];
  buyer?: Record<string, unknown>;
  context?: Record<string, unknown>;
  signals?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  fulfillment?: { methods: UcpMethod[] };
  discounts?: { codes: string[]; applied?: UcpApplied[] };
  totals: UcpTotal[];
  messages: UcpMessage[];
  payment?: { instruments: UcpInstrument[] };
  order?: { id: string; permalink_url: string; label?: string };
  continue_url?: string;
  expires_at: string;
  /** Whether any line needs delivery. */
  needs_delivery: boolean;
  /** ActFor purchasing-authority state (response part of the vendor extension). */
  purchasing_authority?: { required: boolean; audience: string; terms_sha256?: string; status: 'not_presented' | 'verified' | 'refused'; reason?: string };
  /** Buyer consent decisions recorded through the buyer_consent extension (consent.ts); rendered as buyer.consent when active. */
  consent?: Record<string, { granted: boolean; source: 'business' | 'platform'; segments?: Record<string, { granted: boolean; source: 'business' | 'platform' }> }>;
  /** The cart this checkout was converted from (cart capability). */
  cart_id?: string;
}

export type CheckoutStatus = 'incomplete' | 'requires_escalation' | 'ready_for_complete' | 'complete_in_progress' | 'completed' | 'canceled';

/** A request the platform must fix (400): never a business outcome. */
export class InvalidRequest extends Error {
  constructor(message: string, readonly path?: string) {
    super(message);
    this.name = 'InvalidRequest';
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 26 random alphanumeric characters (~154 bits). */
export function randomId(prefix: string, length = 26): string {
  const bytes = randomBytes(length * 2);
  let out = '';
  for (let i = 0; i < bytes.length && out.length < length; i++) if (bytes[i]! < 248) out += ALNUM[bytes[i]! % 62];
  while (out.length < length) out += ALNUM[randomBytes(1)[0]! % 62];
  return `${prefix}${out}`;
}

const ADDRESS_FIELDS = ['street_address', 'extended_address', 'address_locality', 'address_region', 'postal_code', 'address_country', 'first_name', 'last_name', 'phone_number'] as const;

function cleanAddress(v: unknown, path: string): UcpPostalAddress {
  if (!isObj(v)) throw new InvalidRequest('An address must be an object.', path);
  const out: UcpPostalAddress = {};
  for (const f of ADDRESS_FIELDS) {
    const x = v[f];
    if (x === undefined || x === null) continue;
    if (typeof x !== 'string' || x.length > 200 || /[\p{Cc}]/u.test(x)) throw new InvalidRequest(`${f} must be text of at most 200 characters.`, `${path}.${f}`);
    (out as Record<string, string>)[f] = x;
  }
  if (out.address_country !== undefined) out.address_country = out.address_country.toUpperCase();
  return out;
}

function cleanFreeObject(v: unknown, path: string, maxBytes = 4096): Record<string, unknown> | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new InvalidRequest('Must be an object.', path);
  if (JSON.stringify(v).length > maxBytes) throw new InvalidRequest('Too large.', path);
  return v;
}

export interface ParsedInput {
  lines: Array<{ requestedId: string | null; itemId: string; quantity: number; parentId: string | null }>;
  buyer?: Record<string, unknown>;
  context?: Record<string, unknown>;
  signals?: Record<string, unknown>;
  attribution?: Record<string, unknown>;
  fulfillment?: { method: { id: string | null; type: string; destinations: Array<{ id: string | null; address: UcpPostalAddress }>; selectedDestinationId: string | null; groupId: string | null; selectedOptionId: string | null } | null };
  discountCodes?: string[];
  instruments?: UcpInstrument[];
  authorityReceipt?: string;
  /** buyer.consent as sent (unvalidated): the buyer consent extension merges it (consent.ts). */
  consent?: unknown;
}

/** Validate Create (op 'create') or Update ('update', a full replacement) input. */
export function parseCheckoutInput(body: unknown, op: 'create' | 'update'): ParsedInput {
  if (!isObj(body)) throw new InvalidRequest('The request body must be a JSON object.');
  const rawLines = body.line_items;
  if (!Array.isArray(rawLines) || rawLines.length < 1) throw new InvalidRequest('line_items must list at least one item.', '$.line_items');
  if (rawLines.length > 100) throw new InvalidRequest('At most 100 line items.', '$.line_items');
  const lines = rawLines.map((l, i) => {
    const p = `$.line_items[${i}]`;
    if (!isObj(l) || !isObj(l.item) || typeof l.item.id !== 'string' || !ID.test(l.item.id)) throw new InvalidRequest('Each line item needs item.id.', `${p}.item.id`);
    const q = l.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > 1_000_000_000) throw new InvalidRequest('quantity must be a whole number of at least 1.', `${p}.quantity`);
    const requestedId = op === 'update' && typeof l.id === 'string' && ID.test(l.id) ? l.id : null;
    const parentId = typeof l.parent_id === 'string' && ID.test(l.parent_id) ? l.parent_id : null;
    return { requestedId, itemId: l.item.id, quantity: q, parentId };
  });
  const out: ParsedInput = { lines };
  if (body.buyer !== undefined && body.buyer !== null) {
    const b = cleanFreeObject(body.buyer, '$.buyer', 2048)!;
    for (const f of ['email', 'first_name', 'last_name', 'phone_number']) {
      if (b[f] !== undefined && (typeof b[f] !== 'string' || (b[f] as string).length > 200)) throw new InvalidRequest(`buyer.${f} must be text.`, `$.buyer.${f}`);
    }
    if (typeof b.email === 'string' && b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) throw new InvalidRequest('buyer.email is not an email address.', '$.buyer.email');
    // buyer.consent belongs to the buyer consent extension (consent.ts): it is validated there and never kept as free buyer data.
    const { consent, ...rest } = b;
    if (consent !== undefined) out.consent = consent;
    if (Object.keys(rest).length) out.buyer = rest;
  }
  out.context = cleanFreeObject(body.context, '$.context');
  out.signals = cleanFreeObject(body.signals, '$.signals');
  out.attribution = cleanFreeObject(body.attribution, '$.attribution');
  if (body.fulfillment !== undefined && body.fulfillment !== null) {
    if (!isObj(body.fulfillment)) throw new InvalidRequest('fulfillment must be an object.', '$.fulfillment');
    const methods = body.fulfillment.methods;
    if (methods !== undefined && !Array.isArray(methods)) throw new InvalidRequest('fulfillment.methods must be an array.', '$.fulfillment.methods');
    const m = Array.isArray(methods) && methods.length ? methods[0] : null;
    if (Array.isArray(methods) && methods.length > 1) throw new InvalidRequest('This business offers one fulfilment method per checkout.', '$.fulfillment.methods');
    if (m === null) out.fulfillment = { method: null };
    else {
      if (!isObj(m)) throw new InvalidRequest('A fulfilment method must be an object.', '$.fulfillment.methods[0]');
      const type = typeof m.type === 'string' ? m.type : 'shipping';
      const dests = m.destinations === undefined || m.destinations === null ? [] : m.destinations;
      if (!Array.isArray(dests) || dests.length > 10) throw new InvalidRequest('destinations must be an array of at most 10 addresses.', '$.fulfillment.methods[0].destinations');
      const destinations = dests.map((d, i) => ({ id: isObj(d) && typeof d.id === 'string' && ID.test(d.id) ? d.id : null, address: cleanAddress(d, `$.fulfillment.methods[0].destinations[${i}]`) }));
      const groups = Array.isArray(m.groups) ? m.groups : [];
      const g0 = isObj(groups[0]) ? groups[0] : null;
      out.fulfillment = {
        method: {
          id: typeof m.id === 'string' && ID.test(m.id) ? m.id : null,
          type,
          destinations,
          selectedDestinationId: typeof m.selected_destination_id === 'string' ? m.selected_destination_id : null,
          groupId: g0 && typeof g0.id === 'string' && ID.test(g0.id) ? g0.id : null,
          selectedOptionId: g0 && typeof g0.selected_option_id === 'string' ? g0.selected_option_id : null,
        },
      };
    }
  }
  if (body.discounts !== undefined && body.discounts !== null) {
    if (!isObj(body.discounts)) throw new InvalidRequest('discounts must be an object.', '$.discounts');
    const codes = body.discounts.codes ?? [];
    if (!Array.isArray(codes) || codes.length > 10 || !codes.every((c) => typeof c === 'string' && c.length >= 1 && c.length <= 60)) {
      throw new InvalidRequest('discounts.codes must be a list of at most 10 codes.', '$.discounts.codes');
    }
    out.discountCodes = codes as string[];
  }
  out.instruments = parseInstruments(body.payment);
  const auth = body.purchasing_authority;
  if (isObj(auth) && typeof auth.receipt === 'string' && auth.receipt.length <= 4096) out.authorityReceipt = auth.receipt;
  return out;
}

/** Payment instruments without their credentials (ActFor never stores a credential token). */
export function parseInstruments(payment: unknown): UcpInstrument[] | undefined {
  if (payment === undefined || payment === null) return undefined;
  if (!isObj(payment)) throw new InvalidRequest('payment must be an object.', '$.payment');
  const list = payment.instruments ?? [];
  if (!Array.isArray(list) || list.length > 5) throw new InvalidRequest('payment.instruments must be a list.', '$.payment.instruments');
  return list.map((x, i) => {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.handler_id !== 'string' || typeof x.type !== 'string') {
      throw new InvalidRequest('Each instrument needs id, handler_id and type.', `$.payment.instruments[${i}]`);
    }
    const display = isObj(x.display) ? cleanFreeObject(x.display, `$.payment.instruments[${i}].display`, 1024) : undefined;
    const inst: UcpInstrument = { id: x.id.slice(0, 120), handler_id: x.handler_id.slice(0, 120), type: x.type.slice(0, 60) };
    if (typeof x.selected === 'boolean') inst.selected = x.selected;
    if (display) inst.display = display;
    if (x.billing_address !== undefined) inst.billing_address = cleanAddress(x.billing_address, `$.payment.instruments[${i}].billing_address`);
    return inst;
  });
}

/** The credential token of the chosen instrument at Complete (never stored). */
export function completionPayment(body: unknown): { instrument: UcpInstrument; token: string | null; credentialType: string | null } | null {
  if (!isObj(body) || !isObj(body.payment) || !Array.isArray(body.payment.instruments) || body.payment.instruments.length === 0) return null;
  const list = body.payment.instruments.filter(isObj);
  const chosen = list.find((x) => x.selected === true) ?? list[0];
  if (!chosen) return null;
  const inst = parseInstruments({ instruments: [chosen] })![0]!;
  const cred = isObj(chosen.credential) ? chosen.credential : null;
  // 8 KiB: a Google Pay ECv2 payment token is a few kilobytes of JSON (read only by HereWide's payment provider, payments.ts; never stored or sent to the merchant).
  const token = cred && typeof cred.token === 'string' && cred.token.length <= 8192 ? cred.token : null;
  const credentialType = cred && typeof cred.type === 'string' ? cred.type.slice(0, 40) : null;
  return { instrument: inst, token, credentialType };
}

export interface BuildContext {
  prev: StoredCheckout | null;
  /** Active capabilities of this request. */
  fulfilmentActive: boolean;
  discountActive: boolean;
  ttlHours: number;
}

/** The quote input for the connector, from parsed input (and the previous state for fields the update leaves out). */
export function quoteInputFrom(parsed: ParsedInput, prev: StoredCheckout | null, currency: string | null, state: QuoteInput['state']): { input: QuoteInput; lineIds: string[] } {
  const prevIds = new Set(prev?.line_items.map((l) => l.id) ?? []);
  const used = new Set<string>();
  const lineIds = parsed.lines.map((l) => {
    const id = l.requestedId && prevIds.has(l.requestedId) && !used.has(l.requestedId) ? l.requestedId : randomId('li_', 16);
    used.add(id);
    return id;
  });
  const method = parsed.fulfillment?.method ?? null;
  let destination: UcpPostalAddress | null = null;
  if (method && method.selectedDestinationId) {
    const d = method.destinations.find((x) => x.id === method.selectedDestinationId);
    if (d) destination = d.address;
  }
  return {
    lineIds,
    input: {
      currency,
      lines: parsed.lines.map((l, i) => ({ lineId: lineIds[i]!, itemId: l.itemId, quantity: l.quantity })),
      destination,
      selectedOptionId: destination ? method?.selectedOptionId ?? null : null,
      discountCodes: parsed.discountCodes ?? [],
      buyerEmail: typeof parsed.buyer?.email === 'string' ? (parsed.buyer.email as string) : null,
      state,
    },
  };
}

/** Allocate an amount across lines in proportion to their totals (largest remainder), so allocations sum exactly. */
function allocate(amount: number, lines: UcpLineItem[]): Array<{ path: string; amount: number }> {
  const base = lines.map((l) => l.item.price * l.quantity);
  const sum = base.reduce((a, b) => a + b, 0);
  if (sum <= 0) return [];
  const exact = base.map((b) => (amount * b) / sum);
  const floors = exact.map(Math.floor);
  let rest = amount - floors.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (rest <= 0) break; floors[i]! += 1; rest--; }
  return floors.map((a, i) => ({ path: `$.line_items[${i}]`, amount: a })).filter((a) => a.amount > 0);
}

export interface BuildResult { doc: StoredCheckout; currency: string; status: CheckoutStatus; totalMinor: number }

/**
 * Build the stored checkout from parsed input and the connector's quote. `wholeRefusal` is set when no line can be
 * sold at all on Create (the spec's resourceless Error Response).
 */
export function buildCheckout(parsed: ParsedInput, lineIds: string[], quote: Quote, ctx: BuildContext, continueUrl: string): BuildResult & { wholeRefusal: UcpMessage | null } {
  const messages: UcpMessage[] = [];
  const quoted = new Map(quote.lines.map((l) => [l.lineId, l]));
  const unknown = new Set(quote.unknownItems);
  const lineItems: UcpLineItem[] = [];
  let sellable = 0;
  parsed.lines.forEach((l, i) => {
    const id = lineIds[i]!;
    const q = quoted.get(id);
    if (!q || unknown.has(l.itemId)) {
      messages.push({ type: 'error', code: 'item_unavailable', severity: 'recoverable', path: `$.line_items[${i}]`, content: `Item ${l.itemId} was not found: this business does not sell it (unknown item).` });
      lineItems.push({ id, item: { id: l.itemId, title: l.itemId, price: 0 }, quantity: l.quantity, totals: [{ type: 'subtotal', amount: 0 }, { type: 'total', amount: 0 }], ...(l.parentId ? { parent_id: l.parentId } : {}) });
      return;
    }
    const lineTotal = q.unitPriceMinor * l.quantity;
    lineItems.push({
      id, item: { id: l.itemId, title: q.title, price: q.unitPriceMinor, ...(q.imageUrl ? { image_url: q.imageUrl } : {}) }, quantity: l.quantity,
      totals: [{ type: 'subtotal', amount: lineTotal }, { type: 'total', amount: lineTotal }], ...(l.parentId ? { parent_id: l.parentId } : {}),
    });
    if (!q.available) messages.push({ type: 'error', code: 'out_of_stock', severity: 'recoverable', path: `$.line_items[${i}].quantity`, content: `${q.title} is out of stock for the quantity requested (${l.quantity}).` });
    else sellable++;
  });
  const wholeRefusal: UcpMessage | null = sellable === 0 && ctx.prev === null
    ? (parsed.lines.every((l) => unknown.has(l.itemId) || !quoted.get(lineIds[parsed.lines.indexOf(l)]!))
        ? { type: 'error', code: 'item_unavailable', severity: 'unrecoverable', path: '$.line_items', content: 'None of the items was found: this business does not sell them (unknown items).' }
        : { type: 'error', code: 'out_of_stock', severity: 'unrecoverable', path: '$.line_items', content: 'All items are out of stock or unavailable for purchase.' })
    : null;

  const subtotal = lineItems.reduce((a, l) => a + l.totals[0]!.amount, 0);
  const totals: UcpTotal[] = [{ type: 'subtotal', amount: subtotal }];
  const needsDelivery = quote.lines.some((l) => l.requiresShipping);

  // Discounts: the business decides what applies; rejected codes are warnings (discount.md "Rejected Codes").
  let discounts: StoredCheckout['discounts'];
  let discountTotal = 0;
  if (ctx.discountActive) {
    const codes = parsed.discountCodes ?? [];
    const applied: UcpApplied[] = [];
    const byCode = new Map<string, DiscountQuote>(quote.discounts.map((d) => [d.code.toUpperCase(), d]));
    const seen = new Set<string>();
    codes.forEach((code, i) => {
      const d = byCode.get(code.toUpperCase());
      if (seen.has(code.toUpperCase())) {
        messages.push({ type: 'warning', code: 'discount_code_already_applied', path: `$.discounts.codes[${i}]`, content: `Code '${code}' is already applied.` });
        return;
      }
      if (!d || !d.applied || !d.amountMinor) {
        const why = d?.reason === 'not_applicable' ? 'does not apply to this checkout' : 'is not a valid code';
        messages.push({ type: 'warning', code: 'discount_code_invalid', path: `$.discounts.codes[${i}]`, content: `Code '${code}' ${why}.` });
        return;
      }
      seen.add(code.toUpperCase());
      // A basket never goes below nothing: what is applied (and allocated to the lines) is what is left, so the amounts always add up to the total.
      const amount = Math.min(d.amountMinor, subtotal - discountTotal);
      if (amount <= 0) {
        messages.push({ type: 'warning', code: 'discount_code_invalid', path: `$.discounts.codes[${i}]`, content: `Code '${code}' changes nothing: the items are already free.` });
        return;
      }
      applied.push({ code: d.code, title: d.title ?? d.code, amount, allocations: allocate(amount, lineItems) });
      discountTotal += amount;
    });
    discounts = { codes, ...(applied.length ? { applied } : {}) };
    if (discountTotal > 0) totals.push({ type: 'discount', amount: -discountTotal, display_text: 'Discount' });
  }

  // Fulfilment: one shipping method; options for the selected destination come from the connector.
  let fulfillment: StoredCheckout['fulfillment'];
  let delivery = 0;
  let deliveryChosen = false;
  const shippableIds = lineItems.filter((l, i) => quoted.get(lineIds[i]!)?.requiresShipping).map((l) => l.id);
  const reqMethod = parsed.fulfillment !== undefined ? parsed.fulfillment.method : null;
  // Update is a full replacement (checkout/index.md): a fulfilment the platform leaves out is no longer requested.
  if (ctx.fulfilmentActive && reqMethod) {
    const method: UcpMethod = { id: reqMethod.id ?? randomId('fm_', 16), type: reqMethod.type, line_item_ids: shippableIds };
    if (method.type !== 'shipping') {
      messages.push({ type: 'error', code: 'fulfillment_method_unsupported', severity: 'recoverable', path: '$.fulfillment.methods[0].type', content: `This business offers shipping only, not ${method.type}.` });
    } else {
      const dests: UcpDestination[] = reqMethod.destinations.map((d) => ({ ...d.address, id: d.id ?? randomId('dest_', 12), type: 'shipping_address' as const }));
      if (dests.length) method.destinations = dests;
      const wantDest = reqMethod.selectedDestinationId;
      const dest = wantDest ? dests.find((d) => d.id === wantDest) : undefined;
      if (wantDest && !dest) {
        messages.push({ type: 'error', code: 'invalid_destination', severity: 'recoverable', path: '$.fulfillment.methods[0].selected_destination_id', content: `Unknown destination '${wantDest}'. Choose one of the destinations listed.` });
      }
      method.selected_destination_id = dest ? dest.id : null;
      if (dest) {
        const options = (quote.fulfilment?.options ?? []).map((o): UcpOption => ({
          id: o.id, title: o.title, totals: [{ type: 'subtotal', amount: o.amountMinor }, { type: 'total', amount: o.amountMinor }],
          ...(o.carrier ? { carrier: o.carrier } : {}), ...(o.earliest ? { earliest_fulfillment_time: o.earliest } : {}), ...(o.latest ? { latest_fulfillment_time: o.latest } : {}),
        }));
        const groupId = reqMethod.groupId ?? randomId('fg_', 16);
        const wantOption = reqMethod.selectedOptionId;
        const option = wantOption ? options.find((o) => o.id === wantOption) : undefined;
        if (wantOption && !option) {
          messages.push({ type: 'error', code: 'invalid_option', severity: 'recoverable', path: '$.fulfillment.methods[0].groups[0].selected_option_id', content: `Unknown delivery option '${wantOption}'. Offered: ${options.map((o) => o.id).join(', ') || 'none'}.` });
        }
        if (options.length === 0) {
          messages.push({ type: 'error', code: 'address_undeliverable', severity: 'recoverable', path: '$.fulfillment.methods[0].selected_destination_id', content: 'This business cannot deliver to the selected address.' });
        }
        method.groups = [{ id: groupId, line_item_ids: shippableIds, options, selected_option_id: option ? option.id : null }];
        if (option) {
          deliveryChosen = true;
          delivery = option.totals[1]!.amount;
          totals.push({ type: 'fulfillment', amount: delivery, display_text: option.title });
        }
      }
    }
    fulfillment = { methods: [method] };
  }

  if (quote.taxMinor > 0) totals.push({ type: 'tax', amount: quote.taxMinor });
  const totalMinor = subtotal - discountTotal + delivery + quote.taxMinor;
  totals.push({ type: 'total', amount: totalMinor });

  const now = Date.now();
  const doc: StoredCheckout = {
    line_items: lineItems,
    totals,
    messages,
    expires_at: ctx.prev?.expires_at ?? new Date(now + ctx.ttlHours * 3600_000).toISOString(),
    needs_delivery: needsDelivery,
  };
  if (parsed.buyer) doc.buyer = parsed.buyer;
  if (parsed.context) doc.context = parsed.context;
  if (parsed.signals) doc.signals = parsed.signals;
  if (parsed.attribution) doc.attribution = parsed.attribution;
  if (fulfillment) doc.fulfillment = fulfillment;
  if (discounts) doc.discounts = discounts;
  if (parsed.instruments) doc.payment = { instruments: parsed.instruments };
  const status = statusOf(doc, ctx.fulfilmentActive, deliveryChosen);
  if (status === 'requires_escalation') doc.continue_url = continueUrl;
  return { doc, currency: quote.currency, status, totalMinor, wholeRefusal };
}

/** Status from what the checkout carries. */
export function statusOf(doc: StoredCheckout, fulfilmentActive: boolean, deliveryChosen: boolean): CheckoutStatus {
  const errors = doc.messages.filter((m) => m.type === 'error');
  if (errors.some((m) => m.severity === 'requires_buyer_input' || m.severity === 'requires_buyer_review') && !errors.some((m) => m.severity === 'recoverable')) {
    return 'requires_escalation';
  }
  if (errors.length) return 'incomplete';
  if (doc.needs_delivery && !fulfilmentActive) return 'requires_escalation';
  if (doc.needs_delivery && !deliveryChosen) return 'incomplete';
  return 'ready_for_complete';
}

/** Whether delivery is chosen in a stored checkout. */
export function deliveryChosen(doc: StoredCheckout): boolean {
  const g = doc.fulfillment?.methods[0]?.groups?.[0];
  return Boolean(g?.selected_option_id && g.options?.some((o) => o.id === g.selected_option_id));
}

/** The selected destination of a stored checkout, if any. */
export function selectedDestination(doc: StoredCheckout): UcpDestination | null {
  const m = doc.fulfillment?.methods[0];
  return m?.destinations?.find((d) => d.id === m.selected_destination_id) ?? null;
}

export function totalOf(doc: StoredCheckout): number {
  return doc.totals.find((t) => t.type === 'total')?.amount ?? 0;
}

/** Strip fields of capabilities not active in this response. */
export function renderDoc(doc: StoredCheckout, active: { fulfillment: boolean; discount: boolean; authority: boolean }): Record<string, unknown> {
  const { needs_delivery: _n, fulfillment, discounts, purchasing_authority, consent: _c, cart_id: _cart, ...rest } = doc;
  const out: Record<string, unknown> = { ...rest };
  if (active.fulfillment && fulfillment) out.fulfillment = fulfillment;
  if (active.discount && discounts) out.discounts = discounts;
  if (active.authority && purchasing_authority) out.purchasing_authority = purchasing_authority;
  if (!doc.messages.length) delete out.messages;
  return out;
}
