import { setting } from './origin';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from './your-bytes';
import { resolve } from 'node:path';
import { MANIFEST } from './commerce';
import { CONTRACT_BASE_PATH, SECRET_ENV } from './commerce-templates';
import { readEnvValue } from './commerce-onboard';

/**
 * `herewide doctor --commerce`: checks a HereWide Connect installation and runs ONE sandbox checkout end to end, as an AI platform would.
 * Each failed step prints a fix. Read-mostly: the only write is the sandbox order (stock for one unit is taken in the shop being tested).
 */
export interface CommerceDoctorInput {
  dir: string; origin: string; merchant?: string; siteUrl?: string; storeUrl?: string; country?: string; platformProfile?: string;
  secret?: string; fetchImpl?: typeof fetch; log?: (line: string) => void;
}
const BODY_PARSER_FIX = "mount the handler BEFORE express.json() or any body parser: put app.use('/actfor-merchant/v1', contractMiddleware) above app.use(express.json()) in your server file, then restart.";

export interface CommerceStep { ok: boolean; name: string; detail: string; fix?: string }
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const DESTINATIONS: Record<string, Json> = {
  GB: { street_address: '1 Test Street', address_locality: 'London', address_region: 'London', postal_code: 'SW1A 1AA', address_country: 'GB' },
  US: { street_address: '123 Market St', address_locality: 'San Francisco', address_region: 'CA', postal_code: '94105', address_country: 'US' },
};

export async function doctorCommerce(input: CommerceDoctorInput): Promise<{ code: number; steps: CommerceStep[]; lines: string[] }> {
  const doFetch = input.fetchImpl ?? fetch;
  const steps: CommerceStep[] = [];
  const add = (ok: boolean, name: string, detail: string, fix?: string) => { steps.push({ ok, name, detail, ...(fix ? { fix } : {}) }); return ok; };
  let manifest: Json | null = null;
  try { manifest = JSON.parse(readFileSync(resolve(input.dir, MANIFEST), 'utf8')) as Json; } catch { /* handled below */ }
  const origin = (input.origin || manifest?.origin || '').replace(/\/+$/, '');
  const slug = input.merchant ?? manifest?.merchantSlug ?? setting('COMMERCE_MERCHANT') ?? readEnvValue(input.dir, 'HEREWIDE_COMMERCE_MERCHANT') ?? '';
  const adapter: string = manifest?.adapter ?? 'unknown';
  let sampleData = false;
  const siteUrl = (input.siteUrl ?? manifest?.siteUrl ?? '').replace(/\/+$/, '');
  const storeUrl = (input.storeUrl ?? manifest?.storeUrl ?? '').replace(/\/+$/, '');

  add(!!manifest, 'Manifest', manifest ? `${MANIFEST}: adapter ${adapter}, sandbox` : `No ${MANIFEST} in ${resolve(input.dir)}`, manifest ? undefined : 'Run `herewide add commerce` in your project first (or pass --dir).');
  if (!slug) {
    add(false, 'Shop address', 'No shop address (slug) known.', `Create the shop in the dashboard (Sell to AI assistants), then set "merchantSlug" in ${MANIFEST} or pass --merchant <slug>.`);
    return finish(steps);
  }
  const base = `${origin}/ucp/${slug}`;

  // 1. Hosted UCP profile.
  let profile: Json | null = null;
  try {
    const r = await doFetch(`${base}/.well-known/ucp`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    try { profile = JSON.parse(text) as Json; } catch { /* below */ }
    if (r.status === 200 && isObj(profile?.ucp)) add(true, 'UCP profile', `${base}/.well-known/ucp answers 200 (version ${profile!.ucp.version}; ${Object.keys(profile!.ucp.capabilities ?? {}).length} capabilities)`);
    else add(false, 'UCP profile', `${base}/.well-known/ucp answered ${r.status}`, r.status === 404 ? `No shop "${slug}" is live. In the dashboard create it and press Go live, and check the slug and --origin (${origin}).` : 'Check that the HereWide web app is reachable at --origin.');
  } catch (e) {
    add(false, 'UCP profile', `Could not reach ${base}/.well-known/ucp (${(e as Error).message})`, `Is HereWide running at ${origin}? Locally: npm run dev in the HereWide repository.`);
  }
  if (!profile || !isObj(profile.ucp)) return finish(steps);
  const ucp = profile.ucp as Json;
  const keys: Json[] = Array.isArray(profile.keys) ? profile.keys : [];
  add(keys.some((k) => isObj(k) && k.kty && k.kid), 'Signature keys', keys.length ? `${keys.length} public key(s) published for order webhooks (${keys.map((k) => `${k.alg ?? '?'} ${String(k.kid).slice(0, 8)}`).join(', ')})` : 'The profile publishes no signing keys', 'Rotate the signing key in the shop page (Sell to AI assistants, shop, keys).');
  const rest = (Array.isArray(ucp.services?.['dev.ucp.shopping']) ? ucp.services['dev.ucp.shopping'] : []).find((s: Json) => s?.transport === 'rest');
  const endpoint = typeof rest?.endpoint === 'string' ? rest.endpoint.replace(/\/$/, '') : '';
  if (!add(!!endpoint, 'REST endpoint', endpoint || 'The profile advertises no REST shopping endpoint', 'The shop is probably in draft or paused: press Go live in the dashboard.')) return finish(steps);
  const handler = Object.values(isObj(ucp.payment_handlers) ? ucp.payment_handlers : {}).flat().find((h) => isObj(h) && h.id === 'actfor_sandbox');
  add(!!handler, 'Sandbox payment handler', handler ? 'actfor_sandbox (labelled sandbox, charges nothing)' : 'The profile does not offer the actfor_sandbox handler', 'Merchants offer it only in sandbox mode; check the shop is a sandbox shop.');

  // 2. Adapter health.
  if (adapter === 'http') {
    // The shell first, then the project's .env (where herewide login --commerce writes it).
    const secret = input.secret ?? process.env[SECRET_ENV] ?? readEnvValue(input.dir, SECRET_ENV) ?? '';
    if (!siteUrl) add(false, 'Own-website health', 'No --site-url (where this site runs) to call directly.', 'Start your site and pass --site-url http://localhost:<port> (or set "siteUrl" in the manifest).');
    else if (!secret) add(false, 'Own-website health', `${SECRET_ENV} is not set in this shell.`, `Export ${SECRET_ENV} (the secret shown once in the dashboard) in the shell where you run doctor, and in the environment that starts your site.`);
    else {
      const h = await signedCall(doFetch, siteUrl, secret, 'GET', '/health', '');
      if (h.status === 200 && h.json?.ok) {
        add(true, 'Own-website health', `${siteUrl}${CONTRACT_BASE_PATH}/health: signed request accepted`);
        sampleData = h.json.sample === true;
        add(h.json.mapped !== false, 'Store mapping', h.json.mapped === false ? 'The handler answers, but your store file still has unmapped TODOs.' : h.json.sample ? 'SAMPLE data: the handler serves the built-in sample catalogue (fine to prove the connection; replace it with your own catalogue next)' : 'searchProducts reads your catalogue', 'Fill in the TODO functions in your merchant-store file (see the list printed by `herewide add commerce`).');
        const bad = await signedCall(doFetch, siteUrl, secret, 'GET', '/health', '', { badSignature: true });
        add(bad.status === 401, 'Refuses a bad signature', bad.status === 401 ? 'A wrongly signed request is refused (401)' : `A wrongly signed request got ${bad.status}`, 'Do not edit merchant-contract: the signature check must run before anything else.');
        // A signed request WITH a body: a body parser mounted before the handler passes GET /health but swallows every POST.
        const post = await signedCall(doFetch, siteUrl, secret, 'POST', '/catalogue/search', '{"limit":1}', { timeoutMs: 6_000 });
        const parsed = post.json?.error?.code === 'body_already_parsed' || post.failure === 'timeout';
        add(!parsed && post.status > 0, 'Raw body reaches the handler', parsed
          ? (post.failure === 'timeout' ? 'A signed POST got no answer in 6 s while GET /health works: a body parser read the body first, so the handler waits for it (HereWide sees a timeout)' : 'The handler answered body_already_parsed: a body parser ran before it')
          : post.status > 0 ? `signed POST /catalogue/search answered ${post.status}` : `signed POST got no answer (${post.failure})`,
          parsed ? BODY_PARSER_FIX : `Check your server log for an error in searchProducts.`);
      } else if (h.status === 0) {
        add(false, 'Own-website health', `${siteUrl}${CONTRACT_BASE_PATH}/health: ${h.failure === 'refused' ? 'connection refused (nothing is listening there)' : h.failure === 'timeout' ? 'no answer within 10 s (timeout)' : h.failure === 'not_found_host' ? 'unknown host name' : 'no response (network error)'}`,
          h.failure === 'refused' ? `Start your site with .env loaded (for example node --env-file=.env server.js) so it listens at ${siteUrl}, or correct --site-url.`
            : h.failure === 'timeout' ? `The site accepted the connection but did not answer: check it is not stuck (server log), that ${CONTRACT_BASE_PATH} is not routed to something that waits (an auth wall or proxy), and that the handler is mounted.`
              : `Check the address ${siteUrl} (--site-url, or "siteUrl" in ${MANIFEST}).`);
      } else add(false, 'Own-website health', `${siteUrl}${CONTRACT_BASE_PATH}/health answered ${h.status}${h.json?.error?.code ? ` (${h.json.error.code})` : ''}`, h.status === 401 ? `The secret your site loaded differs from the one doctor read (${SECRET_ENV} in this shell or .env). Restart the site so it loads the current .env; if the shop's secret itself is wrong, run \`herewide login --commerce --rotate-secret\` (one approval) and restart.` : h.status === 503 ? `Set ${SECRET_ENV} in the environment that starts your site: for Express, start it with node --env-file=.env server.js (Node 20.6 or later) or load .env with dotenv; Next.js loads .env itself.` : h.status === 404 ? `Nothing answers at ${CONTRACT_BASE_PATH}: mount the handler (see the \`herewide add commerce\` output) and restart the site.` : `Mount the handler (see \`herewide add commerce\` output) and make sure the site is running at ${siteUrl}. HereWide must be able to reach it: use a public https address (a tunnel locally if HereWide is not on this machine).`);
    }
  } else if (adapter === 'woocommerce') {
    if (!storeUrl) add(false, 'WooCommerce Store API', 'No --store-url given.', 'Pass --store-url https://your-store.example (or "storeUrl" in the manifest).');
    else {
      try {
        const r = await doFetch(`${storeUrl}/wp-json/wc/store/v1/products?per_page=1`, { signal: AbortSignal.timeout(10_000) });
        add(r.status === 200, 'WooCommerce Store API', `${storeUrl}/wp-json/wc/store/v1/products answered ${r.status}`, 'Check the address, that WooCommerce is active and that nothing blocks /wp-json/ (security plugins often do).');
      } catch (e) { add(false, 'WooCommerce Store API', `Could not reach ${storeUrl} (${(e as Error).message})`, 'Check the address and that the store is online.'); }
    }
  }

  /**
   * When the gateway says the shop's system did not answer: ask the handler (signed with the secret doctor holds) which requests from HereWide
   * it refused and why. It keeps codes and times only. That names the real cause the gateway does not reveal to buyers.
   */
  const gatewayDiagnosis = async (): Promise<string | null> => {
    if (adapter !== 'http' || !siteUrl) return null;
    const secret = input.secret ?? process.env[SECRET_ENV] ?? readEnvValue(input.dir, SECRET_ENV) ?? '';
    if (!secret) return null;
    const h = await signedCall(doFetch, siteUrl, secret, 'GET', '/health', '');
    if (h.status !== 200) return null;
    const recent: Json[] = (Array.isArray(h.json?.recent_refusals) ? h.json!.recent_refusals : []).filter((r: Json) => Date.now() - Date.parse(String(r.last_at)) < 5 * 60_000);
    const has = (code: string) => recent.some((r) => r.code === code);
    if (has('signature_invalid')) return `signature_refused: your handler refused HereWide's signed requests (signature_invalid), so the secret your site loaded is not the shop's secret in HereWide. Fix: run \`herewide login --commerce --rotate-secret\` (one approval; writes the new secret to .env), then restart your site with .env loaded.`;
    if (has('body_already_parsed')) return `body_already_parsed: a body parser ran before your handler, so HereWide's requests could not be checked. Fix: ${BODY_PARSER_FIX}`;
    if (has('not_configured')) return `not_configured: your site has no ${SECRET_ENV}. Fix: start it with .env loaded (node --env-file=.env server.js, or dotenv) and restart.`;
    if (has('stale')) return 'stale: HereWide\'s requests were refused as too old or too new. Fix: correct the server clock (NTP).';
    if (has('replayed')) return 'replayed: a proxy in front of your site repeats requests. Fix: turn off request retries for /actfor-merchant/v1.';
    return `No request from HereWide reached ${siteUrl}${CONTRACT_BASE_PATH} in the last 5 minutes (unreachable or timeout). Fix: check the shop's connector address is where HereWide can reach this site: run \`herewide login --commerce --site-url ${siteUrl}\` to set it (HereWide must reach that address; locally, run both on this machine). If the handler is slow, keep each answer under 8 s.`;
  };

  // 3. One sandbox checkout through the gateway.
  const platform = input.platformProfile ?? `${origin}/ucp/platform/profile.json`;
  const send = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const headers: Record<string, string> = { accept: 'application/json', 'ucp-agent': `profile="${platform}"`, 'request-id': randomUUID() };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['idempotency-key'] = randomUUID();
    const r = await doFetch(endpoint + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
    let json: Json = {};
    try { const p = JSON.parse(await r.text()); if (isObj(p)) json = p; } catch { /* leave empty */ }
    return { status: r.status, json };
  };
  const why = (r: { status: number; json: Json }) => String(r.json.messages?.[0]?.code ?? r.json.code ?? r.json.error?.code ?? `HTTP ${r.status}`) + (r.json.messages?.[0]?.content ? `: ${r.json.messages[0].content}` : r.json.content ? `: ${r.json.content}` : '');
  const FIX: Record<string, string> = {
    profile_unreachable: `HereWide could not fetch the platform profile (${platform}). Locally, pass --platform-profile with an address the gateway can reach (http://localhost:<port>/ucp/platform/profile.json).`,
    merchant_unavailable: adapter === 'http' ? `HereWide could not reach your site's handler (signature refused, timeout or unreachable). Check the shop's connector address in the dashboard (Test the connection), that the site is running with .env loaded and that the secret matches.` : 'The shop backend is unreachable: use Test the connection on the shop page.',
    out_of_stock: 'Every product is out of stock: add stock to one product.',
    not_mapped: 'Your merchant-store is not mapped yet: fill in the TODO functions.',
    invalid_profile_url: 'The platform profile address must be http(s) and reachable.',
  };
  const fixFor = async (code: string): Promise<string | undefined> => (code === 'merchant_unavailable' ? ((await gatewayDiagnosis()) ?? FIX[code]) : FIX[code]);
  try {
    const s = await send('POST', '/catalog/search', { query: '', pagination: { limit: 10 } });
    const products: Json[] = Array.isArray(s.json.products) ? s.json.products : [];
    if (s.status !== 200 || !products.length) { add(false, 'Catalogue search', `${s.status === 200 ? 'No products returned' : why(s)}`, (await fixFor(String(s.json.code ?? s.json.messages?.[0]?.code))) ?? (s.status === 200 ? 'Add at least one product with stock (dashboard catalogue, or your store mapping).' : 'See the shop page request log in the dashboard.')); return finish(steps); }
    add(true, 'Catalogue search', `${products.length} product(s), for example "${String(products[0]!.title ?? products[0]!.id)}"`);
    const pick = (products.find((p) => (p.variants ?? [{}]).every((v: Json) => v.availability?.available !== false)) ?? products[0])!;
    const itemId = String(pick.variants?.[0]?.id ?? pick.id);
    const dest = DESTINATIONS[(input.country ?? manifest?.sandbox?.country ?? 'GB').toUpperCase()] ?? DESTINATIONS.GB;
    let co = await send('POST', '/checkout-sessions', { line_items: [{ item: { id: itemId }, quantity: 1 }], buyer: { email: 'doctor@synthetic.test', first_name: 'Doctor', last_name: 'Sandbox' }, fulfillment: { methods: [{ type: 'shipping', destinations: [{ id: 'dest_1', ...dest }], selected_destination_id: 'dest_1' }] } });
    if (co.status >= 400 || !co.json.id) { add(false, 'Create checkout', why(co), (await fixFor(String(co.json.code ?? co.json.messages?.[0]?.code))) ?? FIX[why(co).split(':')[0]!] ?? 'See the shop page request log in the dashboard. If delivery is the problem, try --country US or fix your delivery rules.'); return finish(steps); }
    add(true, 'Create checkout', `${co.json.id}, status ${co.json.status}, total ${totalOf(co.json)} ${co.json.currency}`);
    const method = co.json.fulfillment?.methods?.[0];
    const group = method?.groups?.[0];
    if (group?.options?.length) {
      const cheapest = [...group.options].sort((a: Json, b: Json) => totalOf(a) - totalOf(b))[0];
      co = await send('PUT', `/checkout-sessions/${encodeURIComponent(co.json.id)}`, {
        line_items: co.json.line_items.map((l: Json) => ({ id: l.id, item: { id: l.item.id }, quantity: l.quantity })), ...(co.json.buyer ? { buyer: co.json.buyer } : {}),
        fulfillment: { methods: [{ id: method.id, type: method.type, line_item_ids: method.line_item_ids, destinations: method.destinations, selected_destination_id: method.selected_destination_id, groups: [{ id: group.id, selected_option_id: cheapest.id }] }] },
      });
      if (co.status >= 400 || !co.json.id) { add(false, 'Choose delivery', why(co), 'Check your delivery rules return an id, title and amount for this destination.'); return finish(steps); }
      add(true, 'Choose delivery', `${cheapest.title ?? cheapest.id}, total now ${totalOf(co.json)} ${co.json.currency}`);
    } else add(true, 'Choose delivery', 'No delivery needed or none offered (continuing)');
    const done = await send('POST', `/checkout-sessions/${encodeURIComponent(co.json.id)}/complete`, { payment: { instruments: [{ id: 'pi_1', handler_id: 'actfor_sandbox', type: 'card', selected: true, credential: { type: 'token', token: 'success_token' } }] } });
    const orderId = done.json.order?.id;
    if (done.status >= 400 || done.json.status !== 'completed' || !orderId) { add(false, 'Complete (sandbox payment)', `status ${done.json.status ?? done.status}: ${why(done)}`, (await fixFor(String(done.json.messages?.[0]?.code ?? done.json.code))) ?? (adapter === 'http' ? 'Your placeOrder threw or refused: check your server log; it must be idempotent, accept the expected total and take stock.' : 'See the shop page request log in the dashboard.')); return finish(steps); }
    add(true, 'Complete (sandbox payment)', `completed, order ${orderId}. Nothing was charged.`);
    const order = await send('GET', `/orders/${encodeURIComponent(orderId)}`);
    add(order.status === 200 && !!order.json.id, 'Order status', order.status === 200 ? `order ${order.json.id} readable` : why(order), adapter === 'http' ? 'Map getOrder in your merchant-store to your orders.' : 'See the shop page request log in the dashboard.');
  } catch (e) {
    add(false, 'Sandbox checkout', `Request failed: ${(e as Error).message}`, 'Check that HereWide is reachable and the shop is live.');
  }
  return finish(steps, sampleData);
}

function totalOf(o: Json): number { return (o.totals ?? []).find((t: Json) => t.type === 'total')?.amount ?? 0; }

function finish(steps: CommerceStep[], sampleData = false): { code: number; steps: CommerceStep[]; lines: string[] } {
  const lines: string[] = [];
  for (const s of steps) { lines.push(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}: ${s.detail}`); if (!s.ok && s.fix) lines.push(`      Fix: ${s.fix}`); }
  const failed = steps.some((s) => !s.ok);
  lines.push('');
  lines.push(failed ? 'FAIL  Sandbox commerce is not ready. Fix the first failure above and run again.' : `PASS  Sandbox commerce works end to end${sampleData ? ' on SAMPLE data (next: map your own catalogue in your merchant-store file, then run this again)' : ''} (sandbox only, status: locally tested; not provider-tested, no live payments).`);
  return { code: failed ? 1 : 0, steps, lines };
}

export type NetFailure = 'refused' | 'timeout' | 'not_found_host' | 'network';

/** Why a request got no answer: nothing listening, no answer in time, unknown host, or another network error. */
export function netFailure(e: unknown): NetFailure {
  const err = e as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  const code = err?.cause?.code ?? err?.code ?? '';
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.cause?.name === 'TimeoutError' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'ETIMEDOUT') return 'timeout';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'not_found_host';
  return 'network';
}

async function signedCall(doFetch: typeof fetch, siteUrl: string, secret: string, method: 'GET' | 'POST', path: string, body: string, o: { badSignature?: boolean; timeoutMs?: number } = {}): Promise<{ status: number; json: Json | null; failure?: NetFailure }> {
  const url = new URL(siteUrl + CONTRACT_BASE_PATH + path);
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(18).toString('base64url');
  const canonical = `actfor-merchant-v1\n${ts}\n${nonce}\n${method}\n${url.pathname + url.search}\n${createHash('sha256').update(body, 'utf8').digest('hex')}`;
  const mac = o.badSignature ? '0'.repeat(64) : createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  try {
    const r = await doFetch(url, { method, headers: { 'content-type': 'application/json', 'actfor-merchant': 'doctor', 'actfor-timestamp': String(ts), 'actfor-nonce': nonce, 'actfor-signature': `v1=${mac}` }, ...(method === 'POST' ? { body } : {}), signal: AbortSignal.timeout(o.timeoutMs ?? 10_000) });
    let json: Json | null = null;
    try { json = JSON.parse(await r.text()) as Json; } catch { /* not json */ }
    return { status: r.status, json };
  } catch (e) { return { status: 0, json: null, failure: netFailure(e) }; }
}

/**
 * `herewide doctor --commerce --wait-seconds N` (and `herewide add commerce --verify`): repeats the check every few seconds until it passes or N seconds
 * have gone, so one command can be started before the site is up (mount the handler and start the site while it waits). Prints one progress line per
 * try and the full result of the last try. Never retries a pass, and never waits longer than 10 minutes.
 */
export async function doctorCommerceWait(input: CommerceDoctorInput, seconds: number, out: (l: string) => void, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<number> {
  const limit = Math.min(Math.max(Math.floor(seconds), 0), 600) * 1000;
  const started = Date.now();
  for (let attempt = 1; ; attempt++) {
    const r = await doctorCommerce(input);
    const elapsed = Date.now() - started;
    if (r.code === 0 || elapsed + 3000 > limit) { for (const l of r.lines) out(l); return r.code; }
    const first = r.steps.find((s) => !s.ok);
    out(`waiting (${Math.round(elapsed / 1000)} s of ${Math.round(limit / 1000)} s): ${first ? `${first.name}: ${first.detail.slice(0, 120)}` : 'not ready'}`);
    await sleep(3000);
  }
}
