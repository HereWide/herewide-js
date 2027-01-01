import { chmodSync, existsSync, rmSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { basename, resolve } from 'node:path';
import { MANIFEST } from './commerce';
import { CONTRACT_BASE_PATH, SECRET_ENV } from './commerce-templates';

/**
 * `herewide login --commerce`, and the last step of `herewide add commerce`: create (or update) the SANDBOX shop without a dashboard
 * session, after the business owner or an admin approves ONE code in their browser (the OAuth device authorisation pattern, RFC 8628).
 *
 *   1. asks HereWide for a request and prints the address and the code for the owner;
 *   2. waits (polling every few seconds, at most 10 minutes) for the approval;
 *   3. with the short-lived onboarding credential it receives (sandbox only, one project, 15 minutes at most), creates or updates the
 *      shop, writes the shop's contract secret to .env (never .env.example, never printed), records the shop address in
 *      actfor.commerce.json, puts the shop live in the sandbox and runs HereWide's connection test;
 *   4. revokes the credential itself, whatever happened.
 *
 * The credential lives only in memory. It cannot create API keys, change purchasing authority, budgets or policies, turn on live
 * payments or production mode, invite anyone or read customer data: the HereWide database refuses all of that, not only this program.
 */
export interface ConnectInput {
  dir: string; origin: string; projectId?: string; slug?: string; siteUrl?: string; storeUrl?: string; name?: string;
  /** Issue a new shop secret even if .env holds one (the fix for signature_refused). */
  rotateSecret?: boolean;
  /** The caller goes on to run the check itself (add commerce --verify): leave out the "Next: run doctor" lines. */
  quiet?: boolean;
  /** Opens an address in the browser (best effort). Omitted for --no-browser, so the address is only printed. */
  open?: (url: string) => boolean;
  fetchImpl?: typeof fetch; out: (line: string) => void; sleep?: (ms: number) => Promise<void>;
}
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const ENV_START = '# actfor-commerce-secret:start';
export const ENV_END = '# actfor-commerce-secret:end';
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

function readJson(path: string): Json | null {
  try { return JSON.parse(readFileSync(path, 'utf8')) as Json; } catch { return null; }
}

/** A shop address from the project's name: lower-case, hyphens, a short random tail so two projects called "shop" do not collide. */
export function proposeSlug(root: string): string {
  const pkg = readJson(resolve(root, 'package.json'));
  const base = String(pkg?.name ?? basename(root)).replace(/^@[^/]+\//, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, 30) || 'shop';
  const tail = Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x').padEnd(4, 'x');
  const slug = `${base.length < 3 ? `${base}-shop` : base}-${tail}`.replace(/-{2,}/g, '-');
  return SLUG.test(slug) ? slug : `shop-${tail}`;
}

/** Writes (or replaces) our block in .env. The secret goes nowhere else. */
export function writeEnvSecret(root: string, values: Record<string, string>, start = ENV_START, end = ENV_END, note = 'Written by herewide (HereWide commerce, sandbox). Secret: keep this file out of version control.'): { path: string; created: boolean } {
  const path = resolve(root, '.env');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const block = [start, `# ${note}`, ...Object.entries(values).map(([k, v]) => `${k}=${v}`), end].join('\n');
  const s = current.indexOf(start);
  const e = current.indexOf(end);
  const next = s >= 0 && e > s ? current.slice(0, s) + block + current.slice(e + end.length) : current + (current && !current.endsWith('\n') ? '\n' : '') + block + '\n';
  writeFileSync(path, next, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* not supported on this file system */ }
  return { path, created: !current };
}

/** The value of one of our .env entries (or any KEY=value line), if present. */
export function readEnvValue(root: string, key: string): string | null {
  try {
    for (const line of readFileSync(resolve(root, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && m[1] === key) return m[2]!.replace(/^["']|["']$/g, '') || null;
    }
  } catch { /* no .env */ }
  return null;
}

/**
 * Local-path dependencies on HereWide packages in the project's package.json (written by an earlier `npm install --save-dev <tarball>`):
 * they only work on this machine. Returns warning lines, empty when there are none. package.json is never edited.
 */
export function localDependencyWarnings(root: string): string[] {
  const pkg = readJson(resolve(root, 'package.json'));
  const found: string[] = [];
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, spec] of Object.entries((pkg?.[section] ?? {}) as Record<string, unknown>)) {
      if (/^(herewide|actfor|@herewide\/|@actfor\/)/.test(name) && typeof spec === 'string' && /^(file:|link:)|\.tgz$/.test(spec)) found.push(`${name} (${spec.replace(/\\/g, '/')})`);
    }
  }
  return found.length ? [`WARNING: package.json holds a path on this machine for ${found.join(', ')}. It breaks installs for everyone else and in CI. Remove it with: npm uninstall ${found.map((f) => f.split(' ')[0]).join(' ')}, then run the tool with npx herewide (the packages are not published yet: use npm install --no-save <tarball>, which leaves package.json alone).`] : [];
}

export function gitIgnoresEnv(root: string): boolean | null {
  const gi = resolve(root, '.gitignore');
  if (!existsSync(gi)) return existsSync(resolve(root, '.git')) ? false : null;
  return readFileSync(gi, 'utf8').split(/\r?\n/).some((l) => /^\s*\/?\.env(\*|\..*)?\s*$/.test(l) || /^\s*\.env\*?\s*$/.test(l));
}

/** Removes our block from .env (the shop secret). Deletes .env only when nothing else was in it. Returns what happened. */
export function removeEnvBlock(root: string, start = ENV_START, end = ENV_END, dryRun = false): 'removed' | 'deleted' | 'absent' {
  const path = resolve(root, '.env');
  if (!existsSync(path)) return 'absent';
  const current = readFileSync(path, 'utf8');
  const s = current.indexOf(start);
  const e = current.indexOf(end);
  if (s < 0 || e < s) return 'absent';
  const next = current.slice(0, s).replace(/\n+$/, current.slice(0, s).trim() ? '\n' : '') + current.slice(e + end.length).replace(/^\r?\n/, '');
  if (!next.trim()) { if (!dryRun) rmSync(path); return 'deleted'; }
  if (!dryRun) writeFileSync(path, next, { mode: 0o600 });
  return 'removed';
}

export class ApiError extends Error { constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterMs?: number) { super(message); } }

/** A failure worth waiting out while an approval is pending: the service is busy or unreachable, not a refusal. */
export function isTransient(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true; // network error, timeout, unreadable answer
  return e.status === 408 || e.status === 425 || e.status === 429 || e.status >= 500;
}
export type Api = (method: string, path: string, body?: unknown, token?: string) => Promise<Json>;

export function apiClient(doFetch: typeof fetch, origin: string): Api {
  return async (method, path, body, token) => {
    const r = await doFetch(`${origin}${path}`, {
      method, signal: AbortSignal.timeout(20_000),
      headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await r.json().catch(() => ({}))) as Json;
    if (!r.ok) {
      const ra = Number(r.headers?.get?.('retry-after'));
      throw new ApiError(r.status, String(json?.error?.code ?? r.status), String(json?.error?.message ?? `HTTP ${r.status}`), Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : undefined);
    }
    return json;
  };
}

/**
 * The device-authorisation round (RFC 8628 pattern) shared by set-up, disconnect and buying-agent requests: start, print the address and
 * code for the owner, poll until approved. Returns the approved token answer, or an exit code after saying why it stopped.
 */
export async function requestApproval(o: { api: Api; sleep: (ms: number) => Promise<void>; out: (l: string) => void; body: Json; explain: string; refused: string; ask?: string; /** Opens an address in the browser (best effort); absent means print only. */ open?: (url: string) => boolean }): Promise<Json | number> {
  const { api, sleep, out } = o;
  let start: Json;
  try {
    start = await api('POST', '/v1/commerce/onboarding/requests', o.body);
  } catch (e) {
    out(e instanceof ApiError ? `HereWide refused the request: ${e.message}` : `Could not reach HereWide (${(e as Error).message}).`);
    out(o.refused);
    return 1;
  }
  out('');
  out(o.ask ?? 'One approval needed. Ask the business owner or an admin to open this address, check the code and approve:');
  out(`  ${start.verification_uri_complete}`);
  out(`  Code: ${start.user_code}`);
  if (o.open?.(String(start.verification_uri_complete))) out('Opening it in your browser (if nothing opens, use the address above).');
  out(o.explain);
  out(`Waiting for approval (the code expires in ${Math.round(Number(start.expires_in) / 60)} minutes)...`);
  let interval = Math.max(Number(start.interval) || 5, 1) * 1000;
  const deadline = Date.now() + Number(start.expires_in) * 1000 + 5_000;
  let failures = 0;
  for (;;) {
    if (Date.now() > deadline) { out('The code expired before anyone approved it. Run the command again for a new code.'); return 1; }
    await sleep(interval);
    let p: Json;
    try { p = await api('POST', '/v1/commerce/onboarding/token', { device_code: start.device_code }); failures = 0; } catch (e) {
      // A busy or unreachable service must not waste the code: wait (with backoff, honouring Retry-After) until the approval window ends.
      // A refusal (any other 4xx) or the expiry still ends it, clearly.
      if (!isTransient(e)) { out(`Polling failed: ${(e as Error).message}`); return 1; }
      failures += 1;
      if (failures === 1) out(`HereWide did not answer cleanly (${(e as Error).message}). Still waiting; the code stays valid until it expires.`);
      if (e instanceof ApiError && e.status === 429) interval += 5000;
      await sleep(Math.min(Math.max((e as ApiError).retryAfterMs ?? 0, 2000 * 2 ** Math.min(failures - 1, 4)), 30_000));
      continue;
    }
    if (p.status === 'approved') return p;
    if (p.status === 'slow_down') { interval += 5000; continue; }
    if (p.status === 'pending') continue;
    out(p.status === 'denied' ? `The request was denied${p.reason === 'agent_limit' ? ' (the business already has the most sandbox agents allowed; revoke one first)' : ''}. ${o.refused}` : p.status === 'used' ? 'This code was already used. Run the command again for a new one.' : 'The code expired. Run the command again for a new one.');
    return 1;
  }
}

export interface DisconnectInput { open?: (url: string) => boolean; origin: string; slug: string; projectId?: string; dir: string; fetchImpl?: typeof fetch; out: (line: string) => void; sleep?: (ms: number) => Promise<void> }

/**
 * `herewide add commerce --remove`, remote part: disconnects the named SANDBOX shop after the owner approves ONE code (a fresh approval for
 * this shop only: scope commerce.merchant.sandbox.disconnect). The shop stops being served, its secret stops working; orders and history are
 * kept. Then checks that the public profile no longer answers, and ends its own access. Returns 0 when the shop is disconnected.
 */
export async function disconnectCommerce(input: DisconnectInput): Promise<number> {
  const doFetch = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const out = input.out;
  const origin = input.origin.replace(/\/+$/, '');
  const api = apiClient(doFetch, origin);
  const manual = `Disconnect it yourself: in the dashboard open the project, Sell to AI assistants, the shop "${input.slug}", and pause it; or run \`herewide add commerce --disconnect --merchant ${input.slug}\` later.`;
  const approval = await requestApproval({
    api, sleep, out, open: input.open, refused: `The shop "${input.slug}" is still live in the sandbox. ${manual}`,
    body: { client_label: `HereWide CLI (${basename(resolve(input.dir))})`.slice(0, 80), purpose: 'merchant_disconnect', target_slug: input.slug, ...(input.projectId ? { project_id: input.projectId } : {}) },
    ask: `To disconnect the sandbox shop "${input.slug}", ask the business owner or an admin to open this address, check the code and approve:`,
    explain: 'It allows disconnecting THIS sandbox shop only, for 15 minutes. Orders and history are kept; nothing else can be changed.',
  });
  if (typeof approval === 'number') return approval;
  const token = String(approval.credential);
  try {
    const shop = ((await api('GET', '/v1/commerce/onboarding/merchants', undefined, token)).data as Json[]).find((m) => m.slug === input.slug);
    if (!shop) { out(`No sandbox shop "${input.slug}" in the approved project. ${manual}`); return 1; }
    const r = await api('POST', `/v1/commerce/onboarding/merchants/${shop.id}/disconnect`, undefined, token);
    out(`${r.already ? 'already disconnected' : 'disconnected'}: sandbox shop ${input.slug} is no longer served and its secret no longer works (${r.orders_kept} order(s) and the history are kept)`);
    try {
      const p = await doFetch(`${origin}/ucp/${input.slug}/.well-known/ucp`, { signal: AbortSignal.timeout(10_000) });
      out(p.status === 404 ? `checked: ${origin}/ucp/${input.slug}/.well-known/ucp now answers 404` : `warning: ${origin}/ucp/${input.slug}/.well-known/ucp still answers ${p.status}`);
    } catch { /* the check is informational */ }
    return 0;
  } catch (e) {
    out(`Disconnect stopped: ${(e as Error).message}. ${manual}`);
    return 1;
  } finally {
    try { await api('DELETE', '/v1/commerce/onboarding/credential', undefined, token); out('ended the disconnect access (revoked the credential)'); } catch { out('Could not end the disconnect access early; it ends by itself within 15 minutes.'); }
  }
}

export async function connectCommerce(input: ConnectInput): Promise<number> {
  const doFetch = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const out = input.out;
  const root = resolve(input.dir);
  const origin = input.origin.replace(/\/+$/, '');
  const manifestPath = resolve(root, MANIFEST);
  const manifest = readJson(manifestPath);
  if (!manifest || manifest.generatedBy !== 'actfor add commerce') { out(`No ${MANIFEST} here: run \`actfor add commerce\` first (it prepares the project), then this.`); return 1; }
  const adapter = String(manifest.adapter);
  const siteUrl = (input.siteUrl ?? manifest.siteUrl ?? '').replace(/\/+$/, '');
  const storeUrl = (input.storeUrl ?? manifest.storeUrl ?? '').replace(/\/+$/, '');
  const connectorUrl = adapter === 'http' ? (siteUrl ? `${siteUrl}${CONTRACT_BASE_PATH}` : '') : adapter === 'woocommerce' ? storeUrl : '';
  if (adapter !== 'hosted' && !connectorUrl) {
    out(adapter === 'http'
      ? 'To create the shop I need the address where HereWide can reach this site: run again with --site-url (an https address; locally http://localhost:<port>).'
      : 'To create the shop I need your WooCommerce store address: run again with --store-url https://your-store.example.');
    return 1;
  }
  const slug = input.slug ?? manifest.merchantSlug ?? proposeSlug(root);
  if (!SLUG.test(slug) || slug.includes('--')) { out('--slug is 3 to 40 lower-case letters, digits and single hyphens.'); return 2; }
  const name = (input.name ?? String(readJson(resolve(root, 'package.json'))?.name ?? basename(root)).replace(/^@[^/]+\//, '')).slice(0, 80).padEnd(2, '-');

  const api = apiClient(doFetch, origin);

  // 1-2. The request and the owner's approval.
  const approval = await requestApproval({ api, sleep, out, open: input.open, body: { client_label: `HereWide CLI (${basename(root)})`.slice(0, 80), ...(input.projectId ? { project_id: input.projectId } : {}) },
    explain: 'It allows sandbox shop set-up in ONE project for 15 minutes: no API keys, budgets, purchasing authority, live payments or customer data.',
    refused: 'Nothing was created. Create the shop in the dashboard instead (Sell to AI assistants), or run `herewide login --commerce` later.' });
  if (typeof approval === 'number') return approval;
  const token = String(approval.credential);
  const projectId = String(approval.project_id);
  const controlCentre = approval.organisation_id ? `${origin}/org/${approval.organisation_id}/projects/${projectId}/commerce` : null;
  out(`Approved for project ${projectId}. Setting up the sandbox shop "${slug}"...`);

  // 3. The shop, with the credential; 4. always revoke it.
  try {
    const list = (await api('GET', '/v1/commerce/onboarding/merchants', undefined, token)).data as Json[];
    let merchant = list.find((m) => m.slug === slug) ?? null;
    let secret: string | null = null;
    if (!merchant) {
      const created = await api('POST', '/v1/commerce/onboarding/merchants', { slug, name, connector: adapter, ...(connectorUrl ? { connector_url: connectorUrl } : {}) }, token);
      merchant = created.merchant;
      secret = created.contract_secret ?? null;
      out(`created sandbox shop ${slug} (${adapter})`);
    } else {
      if (merchant.connector !== adapter) { out(`A shop "${slug}" already exists with the ${merchant.connector} connector, not ${adapter}. Choose another --slug, or remove the old one first with \`npx herewide add commerce --remove\` (the owner approves the disconnection).`); return 1; }
      if (connectorUrl && merchant.connector_url !== connectorUrl) { await api('PATCH', `/v1/commerce/onboarding/merchants/${merchant.id}`, { connector_url: connectorUrl }, token); out(`updated the shop's connector address to ${connectorUrl}`); }
      if (adapter === 'http' && (input.rotateSecret || !readEnvValue(root, SECRET_ENV))) { secret = (await api('POST', `/v1/commerce/onboarding/merchants/${merchant.id}/secret`, undefined, token)).contract_secret; out(input.rotateSecret ? 'issued a new shop secret (the old one stopped working): restart your site so it loads .env' : 'the shop had a secret this project does not hold: issued a new one (the old one stopped working)'); }
      else out(`using existing sandbox shop ${slug}`);
    }
    const env: Record<string, string> = { HEREWIDE_COMMERCE_MERCHANT: slug };
    if (secret) env[SECRET_ENV] = secret;
    else { const existing = readEnvValue(root, SECRET_ENV); if (existing) env[SECRET_ENV] = existing; }
    const w = writeEnvSecret(root, env);
    out(`wrote ${basename(w.path)} (${secret ? `${SECRET_ENV}, shown nowhere else` : 'shop address'}; never .env.example)`);
    if (gitIgnoresEnv(root) === false) out('WARNING: .gitignore does not exclude .env. Add a line ".env" before you commit: the file holds a secret.');
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, merchantSlug: slug, ...(siteUrl ? { siteUrl } : {}), ...(storeUrl ? { storeUrl } : {}) }, null, 2) + '\n');
    out(`recorded the shop address in ${MANIFEST}`);
    if (merchant!.status !== 'active') { await api('PATCH', `/v1/commerce/onboarding/merchants/${merchant!.id}`, { status: 'active' }, token); out('the shop is live in the sandbox (nothing is charged)'); }
    const h = await api('POST', `/v1/commerce/onboarding/merchants/${merchant!.id}/health`, undefined, token);
    out(h.ok ? `connection test: passed (${h.latency_ms} ms)` : adapter === 'http'
      ? `connection test: not yet, as expected at this point (${h.detail}): HereWide will reach your site once the store is mapped, the handler mounted and the site started with .env loaded. Then run doctor.`
      : `connection test: not yet (${h.detail}). ${adapter === 'woocommerce' ? 'Check the store address.' : ''}`);
    if (!input.quiet) {
      out('');
      out('Next: check everything, including one sandbox checkout:');
      out(`  npx herewide doctor --commerce --origin ${origin}${adapter === 'http' ? ` --site-url ${siteUrl}` : ''}`);
    }
    if (controlCentre) {
      out(`Your control centre for this project: ${controlCentre}`);
      if (input.open?.(controlCentre)) out('(opening it in your browser)');
    }
    if (adapter === 'hosted') out('  Products for the hosted catalogue are added in the dashboard (form or CSV); the set-up access does not include the catalogue.');
    return 0;
  } catch (e) {
    out(`Set-up stopped: ${(e as Error).message}`);
    return 1;
  } finally {
    try { await api('DELETE', '/v1/commerce/onboarding/credential', undefined, token); out('ended the set-up access (revoked the credential)'); } catch { out('Could not end the set-up access early; it ends by itself within 15 minutes, or revoke it on the project page.'); }
  }
}
