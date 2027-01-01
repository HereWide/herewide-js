/**
 * Report a business outcome your server confirmed, from anywhere in your code (not only from an action): an enquiry that arrived, a booking, an order,
 * a payment, a refund. A site whose enquiry pages are rightly kept out of analytics still needs
 * HereWide to know that the enquiry arrived.
 *
 *   import { reportOutcome } from 'herewide/actions';
 *   await reportOutcome({ type: 'enquiry_submitted', idempotencyKey: `enquiry-${enquiry.id}`, attribution: { visitorId } });
 *
 * Only these fields are sent; never what a person wrote, a name or an email address. The same idempotencyKey on every retry, so it is counted once;
 * a later state with the same key moves it on (attempted, then confirmed). A booking or an order that is called off is taken back by your own number for it,
 * whoever made it, a person or an assistant through an action:
 *
 *   await reportOutcome({ type: 'booking_confirmed', state: 'void', correction: 'cancelled', reference: booking.number, idempotencyKey: `cancelled-${booking.number}` });
 *
 * Keys from HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY (scope analytics.write),
 * on your server only.
 */
import type { ActionOutcome, OutcomeHints } from './index';

const TYPES: readonly string[] = ['enquiry_submitted', 'enquiry_qualified', 'quote_accepted', 'booking_confirmed', 'order_placed', 'order_completed', 'payment_confirmed', 'subscription_started', 'refund_recorded', 'revenue'];
const NEEDS_AMOUNT = new Set(['payment_confirmed', 'refund_recorded', 'revenue']);
const VIAS = new Set(['website', 'browser', 'api', 'rest', 'mcp', 'webmcp', 'ucp', 'acp', 'phone', 'email', 'in_person']);

export interface OutcomeReport {
  type: ActionOutcome;
  /** confirmed (default), attempted, failed or void. */
  state?: 'attempted' | 'confirmed' | 'failed' | 'void';
  /** Your own id for this outcome, the same on every retry. Stored only as a keyed hash. */
  idempotencyKey: string;
  /** Your enquiry, booking or order number. Stored only as a keyed hash. With a correction it finds the outcome to change, when its idempotencyKey is not one you know. */
  reference?: string;
  amountMinor?: number;
  currency?: string;
  /** true: the amount is agreed and not paid yet (on collection, on invoice). It is shown as still to be paid, never as money received, until a payment_confirmed with the same reference says what was paid. A HereWide that does not know this yet is told of the outcome without the amount. */
  paymentDue?: boolean;
  occurredAt?: Date;
  /** Only to change an outcome already confirmed: amount_wrong, cancelled, not_genuine, duplicate, reported_in_error or refunded. */
  correction?: 'amount_wrong' | 'cancelled' | 'not_genuine' | 'duplicate' | 'reported_in_error' | 'refunded';
  /** Only links your server really has. Leave out what it does not know: it is shown as unknown. */
  attribution?: OutcomeHints & { via?: string; agentActionId?: string };
  projectKey?: string;
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** For the whole call, a second try included. Default 5000. */
  timeoutMs?: number;
}

export interface OutcomeAnswer { recorded: boolean; change: 'new' | 'same' | 'progressed' | 'corrected' | null; status: number }

/** Sends one outcome, and once more with the same key when HereWide was busy or did not answer: it is counted once. Throws on a wrong field before anything
 *  is sent, and when HereWide could not be reached; answers its status otherwise (never throws for a 4xx or 5xx). */
export async function reportOutcome(o: OutcomeReport): Promise<OutcomeAnswer> {
  const projectKey = o.projectKey ?? process.env.HEREWIDE_PROJECT_KEY;
  const apiKey = o.apiKey ?? process.env.HEREWIDE_API_KEY;
  const base = (o.baseUrl ?? (process.env.HEREWIDE_API_URL || process.env.HEREWIDE_ORIGIN || 'https://herewide.com')).replace(/\/+$/, '');
  if (!projectKey || !/^pk_[A-Za-z0-9]{8,64}$/.test(projectKey)) throw new Error('reportOutcome: a project key (pk_…) is needed: HEREWIDE_PROJECT_KEY.');
  if (!apiKey) throw new Error('reportOutcome: a server API key with analytics.write is needed: HEREWIDE_API_KEY. Never in a browser.');
  if (!TYPES.includes(o.type)) throw new Error(`reportOutcome: type is one of ${TYPES.join(', ')}.`);
  // HereWide takes 8 to 200 visible characters. A shorter one (a bare id such as 42, 'paid-12') was sent and refused there, and the caller saw only
  // recorded: false (found on 25 December 2026): said here, before anything is sent, with what to write.
  if (typeof o.idempotencyKey !== 'string' || !/^[\x21-\x7e]{8,200}$/.test(o.idempotencyKey)) throw new Error('reportOutcome: idempotencyKey is your own id for this outcome, 8 to 200 visible characters without spaces, the same every time you send it again: put a word before a short number, such as `enquiry-${id}`.');
  const money = o.amountMinor !== undefined || o.currency !== undefined;
  if (money && !(Number.isSafeInteger(o.amountMinor) && (o.amountMinor as number) >= 0 && /^[A-Z]{3}$/.test(o.currency ?? ''))) throw new Error('reportOutcome: amountMinor is a whole number of minor units with a three-letter currency.');
  // Taking one back (state void) needs no amount: HereWide knows it by its reference.
  if (!money && NEEDS_AMOUNT.has(o.type) && o.state !== 'void') throw new Error(`reportOutcome: a ${o.type} needs amountMinor and currency.`);
  if (o.paymentDue !== undefined && typeof o.paymentDue !== 'boolean') throw new Error('reportOutcome: paymentDue is true or false.');
  if (o.paymentDue && (!money || NEEDS_AMOUNT.has(o.type) || o.type === 'order_completed')) throw new Error('reportOutcome: paymentDue goes with an amount that is agreed and not paid yet: not with a payment, a refund, income or an order that is paid.');
  const at = o.attribution ?? {};
  if (at.via !== undefined && !VIAS.has(at.via)) throw new Error(`reportOutcome: attribution.via is one of ${[...VIAS].join(', ')}.`);
  const attribution = Object.fromEntries(Object.entries({
    visitor_id: at.visitorId ?? undefined, agent_action_id: at.agentActionId, via: at.via, utm_source: at.utmSource, utm_medium: at.utmMedium,
    utm_campaign: at.utmCampaign, referrer_host: at.referrerHost, release: at.release,
  }).filter(([, v]) => v !== undefined && v !== null));
  let body: Record<string, unknown> = {
    project_key: projectKey, type: o.type, state: o.state ?? 'confirmed', idempotency_key: o.idempotencyKey,
    ...(o.reference ? { reference: o.reference.slice(0, 100) } : {}), ...(money ? { amount_minor: o.amountMinor, currency: o.currency, ...(o.paymentDue === undefined ? {} : { payment_due: o.paymentDue }) } : {}),
    ...(o.occurredAt ? { occurred_at: o.occurredAt.toISOString() } : {}), ...(o.correction ? { correction: o.correction } : {}),
    ...(Object.keys(attribution).length ? { attribution } : {}),
  };
  const all = o.timeoutMs ?? 5000, until = Date.now() + all;
  const send = (ms: number) => (o.fetch ?? fetch)(`${base}/v1/analytics/outcomes`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.max(1, Math.round(ms))),
  });
  // The first try leaves time for a second, so that nobody waits longer than timeoutMs.
  let r = await send(all * 0.6).catch(() => null);
  if (!r || r.status >= 500 || r.status === 429) {
    await new Promise((done) => setTimeout(done, Math.min(300, all * 0.1)));
    r = await send(until - Date.now());
  }
  let answer = (await r.json().catch(() => ({}))) as { recorded?: boolean; change?: OutcomeAnswer['change'] };
  // A HereWide that does not know payment_due yet is told of the outcome without the amount, never as money received.
  if ((r.status === 400 || r.status === 422) && 'payment_due' in body && /payment_due/.test(JSON.stringify(answer))) {
    // "Still to be paid" goes without its amount, which that server would count as received. "Paid" is what that server takes an amount for anyway.
    const { payment_due: due, ...rest } = body, { amount_minor: _a, currency: _c, ...plain } = rest; body = due === true ? plain : rest;
    r = await send(Math.max(1000, until - Date.now())); answer = (await r.json().catch(() => ({}))) as typeof answer;
  }
  return { recorded: answer.recorded === true, change: answer.change ?? null, status: r.status };
}
