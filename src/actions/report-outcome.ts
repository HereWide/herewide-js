/**
 * Report a business outcome your server confirmed, from anywhere in your code (not only from an action): an enquiry that arrived, a booking, an order,
 * a payment, a refund. A site whose enquiry pages are rightly kept out of analytics still needs
 * HereWide to know that the enquiry arrived.
 *
 *   import { reportOutcome } from 'herewide/actions';
 *   await reportOutcome({ type: 'enquiry_submitted', idempotencyKey: enquiry.id, attribution: { visitorId } });
 *
 * Only these fields are sent; never what a person wrote, a name or an email address. The same idempotencyKey on every retry, so it is counted once;
 * a later state with the same key moves it on (attempted, then confirmed). Keys from HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY (scope analytics.write),
 * on your server only.
 */
import type { ActionOutcome, OutcomeHints } from './index';

const TYPES: readonly string[] = ['enquiry_submitted', 'enquiry_qualified', 'quote_accepted', 'booking_confirmed', 'order_placed', 'order_completed', 'payment_confirmed', 'subscription_started', 'refund_recorded', 'revenue'];
const NEEDS_AMOUNT = new Set(['payment_confirmed', 'refund_recorded', 'revenue']);
const VIAS = new Set(['website', 'api', 'rest', 'mcp', 'webmcp', 'ucp', 'acp', 'phone', 'email', 'in_person']);

export interface OutcomeReport {
  type: ActionOutcome;
  /** confirmed (default), attempted, failed or void. */
  state?: 'attempted' | 'confirmed' | 'failed' | 'void';
  /** Your own id for this outcome, the same on every retry. Stored only as a keyed hash. */
  idempotencyKey: string;
  /** Your enquiry, booking or order number. Stored only as a keyed hash. */
  reference?: string;
  amountMinor?: number;
  currency?: string;
  occurredAt?: Date;
  /** Only to change an outcome already confirmed: amount_wrong, cancelled, not_genuine, duplicate, reported_in_error or refunded. */
  correction?: 'amount_wrong' | 'cancelled' | 'not_genuine' | 'duplicate' | 'reported_in_error' | 'refunded';
  /** Only links your server really has. Leave out what it does not know: it is shown as unknown. */
  attribution?: OutcomeHints & { via?: string; agentActionId?: string };
  projectKey?: string;
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface OutcomeAnswer { recorded: boolean; change: 'new' | 'same' | 'progressed' | 'corrected' | null; status: number }

/** Sends one outcome. Throws on a wrong field before anything is sent; answers HereWide's status otherwise (never throws for a 4xx or 5xx). */
export async function reportOutcome(o: OutcomeReport): Promise<OutcomeAnswer> {
  const projectKey = o.projectKey ?? process.env.HEREWIDE_PROJECT_KEY;
  const apiKey = o.apiKey ?? process.env.HEREWIDE_API_KEY;
  const base = (o.baseUrl ?? process.env.HEREWIDE_API_URL ?? 'https://herewide.com').replace(/\/+$/, '');
  if (!projectKey || !/^pk_[A-Za-z0-9]{8,64}$/.test(projectKey)) throw new Error('reportOutcome: a project key (pk_…) is needed: HEREWIDE_PROJECT_KEY.');
  if (!apiKey) throw new Error('reportOutcome: a server API key with analytics.write is needed: HEREWIDE_API_KEY. Never in a browser.');
  if (!TYPES.includes(o.type)) throw new Error(`reportOutcome: type is one of ${TYPES.join(', ')}.`);
  if (typeof o.idempotencyKey !== 'string' || !o.idempotencyKey.trim() || o.idempotencyKey.length > 200) throw new Error('reportOutcome: idempotencyKey is your own id for this outcome, up to 200 characters.');
  const money = o.amountMinor !== undefined || o.currency !== undefined;
  if (money && !(Number.isSafeInteger(o.amountMinor) && (o.amountMinor as number) >= 0 && /^[A-Z]{3}$/.test(o.currency ?? ''))) throw new Error('reportOutcome: amountMinor is a whole number of minor units with a three-letter currency.');
  if (!money && NEEDS_AMOUNT.has(o.type)) throw new Error(`reportOutcome: a ${o.type} needs amountMinor and currency.`);
  const at = o.attribution ?? {};
  if (at.via !== undefined && !VIAS.has(at.via)) throw new Error(`reportOutcome: attribution.via is one of ${[...VIAS].join(', ')}.`);
  const attribution = Object.fromEntries(Object.entries({
    visitor_id: at.visitorId ?? undefined, agent_action_id: at.agentActionId, via: at.via, utm_source: at.utmSource, utm_medium: at.utmMedium,
    utm_campaign: at.utmCampaign, referrer_host: at.referrerHost, release: at.release,
  }).filter(([, v]) => v !== undefined && v !== null));
  const body = {
    project_key: projectKey, type: o.type, state: o.state ?? 'confirmed', idempotency_key: o.idempotencyKey,
    ...(o.reference ? { reference: o.reference.slice(0, 100) } : {}), ...(money ? { amount_minor: o.amountMinor, currency: o.currency } : {}),
    ...(o.occurredAt ? { occurred_at: o.occurredAt.toISOString() } : {}), ...(o.correction ? { correction: o.correction } : {}),
    ...(Object.keys(attribution).length ? { attribution } : {}),
  };
  const r = await (o.fetch ?? fetch)(`${base}/v1/analytics/outcomes`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
  });
  const answer = (await r.json().catch(() => ({}))) as { recorded?: boolean; change?: OutcomeAnswer['change'] };
  return { recorded: answer.recorded === true, change: answer.change ?? null, status: r.status };
}
