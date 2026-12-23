/**
 * Integration checks shared by `herewide verify` and the developer portal's diagnostics panel: does an
 * issuer offer what a safe integration needs, and is a planned redirect address acceptable and
 * exactly registered. Read-only: only the public discovery document and key set are fetched.
 */

export type IntegrationCheckLevel = 'pass' | 'fail' | 'warn' | 'info';
export interface IntegrationCheck {
  id: string;
  level: IntegrationCheckLevel;
  message: string;
}

type Fetch = (url: string, init?: { signal?: AbortSignal; redirect?: 'error' }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const isLocalHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');

/** Redirect addresses must be exact: no wildcards, no fragments, https unless on this machine. */
export function checkRedirectUri(raw: string): IntegrationCheck[] {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return [{ id: 'redirect.parse', level: 'fail', message: `“${raw}” is not a complete web address. Write it in full, starting with http:// or https://, for example http://localhost:3000/api/auth/callback/actfor.` }];
  }
  const checks: IntegrationCheck[] = [];
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url.hostname))) {
    checks.push({ id: 'redirect.https', level: 'fail', message: 'This redirect address starts with http. Plain http is accepted only for localhost, 127.0.0.1 and .localhost addresses while developing, for example http://localhost:3000/api/auth/callback/actfor or http://shop.localhost:3000/auth/actfor/callback. For any other host, use https.' });
  }
  if (raw.includes('*')) checks.push({ id: 'redirect.wildcard', level: 'fail', message: 'The address contains a * wildcard, which is not allowed. Register and send the exact address.' });
  if (url.hash) checks.push({ id: 'redirect.fragment', level: 'fail', message: 'The address contains a # fragment, which is not allowed. Remove the # and everything after it.' });
  if (url.username || url.password) checks.push({ id: 'redirect.credentials', level: 'fail', message: 'The address contains a username or password, which is not allowed. Remove it.' });
  if (!checks.length) checks.push({ id: 'redirect.ok', level: 'pass', message: `The redirect address ${url.href} is well formed.` });
  return checks;
}

/**
 * Is the planned redirect address exactly one of the addresses registered for the client? The comparison is
 * exact (the engine does not normalise), and a near miss is explained: the usual causes are a trailing slash,
 * a different port, localhost versus 127.0.0.1, or http versus https.
 */
export function checkRegisteredRedirect(registered: readonly string[], planned: string): IntegrationCheck[] {
  if (registered.includes(planned)) return [{ id: 'redirect.registered', level: 'pass', message: 'The redirect address is registered exactly as written.' }];
  const base = (v: string) => v.replace(/\/+$/, '');
  const near = registered.find((r) => base(r) === base(planned));
  let hint = '';
  if (near) hint = ' It differs only by a trailing slash: remove or add the slash so both match.';
  else {
    try {
      const a = new URL(planned);
      const other = registered.map((r) => new URL(r)).find((b) => b.pathname === a.pathname);
      if (other) {
        if (other.port !== a.port) hint = ` The registered address uses port ${other.port || '(default)'} but yours uses ${a.port || '(default)'}: start your site on the registered port.`;
        else if (other.hostname !== a.hostname) hint = ` The registered host is ${other.hostname} but yours is ${a.hostname}. Open your site at the registered host: localhost and 127.0.0.1 count as different hosts.`;
        else if (other.protocol !== a.protocol) hint = ` The registered scheme is ${other.protocol.replace(':', '')} but yours is ${a.protocol.replace(':', '')}.`;
      }
    } catch {
      /* unparsable addresses are reported by checkRedirectUri */
    }
  }
  return [{ id: 'redirect.registered', level: 'fail', message: `This address is not registered for the client, so sign-in would be refused.${hint} Registered: ${registered.length ? registered.join(', ') : '(none)'}. Change the address your app sends, or register this one as a new client.` }];
}

export async function verifyIssuer(issuerRaw: string, options: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<IntegrationCheck[]> {
  const doFetch: Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const timeout = options.timeoutMs ?? 5000;
  const checks: IntegrationCheck[] = [];
  let issuer: URL;
  try {
    issuer = new URL(issuerRaw);
  } catch {
    return [{ id: 'issuer.parse', level: 'fail', message: `The issuer “${issuerRaw}” is not a complete web address. Copy it again from the quick start page.` }];
  }
  if (issuer.protocol !== 'https:' && !isLocalHost(issuer.hostname)) checks.push({ id: 'issuer.https', level: 'fail', message: 'The issuer starts with http. Only localhost addresses may use http: use the https issuer address from the quick start page.' });
  const base = issuer.href.replace(/\/$/, '');
  let discovery: Record<string, unknown>;
  try {
    const res = await doFetch(`${base}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
    if (!res.ok) return [...checks, { id: 'discovery.fetch', level: 'fail', message: `The sign-in service answered HTTP ${res.status} when asked for its settings (the discovery document), so it cannot be used. Check the issuer address, then try again.` }];
    discovery = (await res.json()) as Record<string, unknown>;
  } catch (error) {
    return [...checks, { id: 'discovery.fetch', level: 'fail', message: `The sign-in service could not be reached at ${base} (${(error as Error).message}). Check that it is running and that the issuer address is exactly as shown on the quick start page.` }];
  }
  const list = (key: string) => (Array.isArray(discovery[key]) ? (discovery[key] as unknown[]).map(String) : []);
  checks.push(
    String(discovery.issuer ?? '').replace(/\/$/, '') === base
      ? { id: 'discovery.issuer', level: 'pass', message: 'The discovery document names this issuer.' }
      : { id: 'discovery.issuer', level: 'fail', message: `The settings at this address name a different issuer (${String(discovery.issuer)}). Use that exact address as your issuer, or check you are not pointing at the wrong service.` },
  );
  checks.push(list('response_types_supported').includes('code') ? { id: 'flow.code', level: 'pass', message: 'Authorization code flow is supported.' } : { id: 'flow.code', level: 'fail', message: 'This issuer does not offer the authorization code flow, which sign-in needs. Check that the address is the sign-in service and not another site.' });
  checks.push(list('code_challenge_methods_supported').includes('S256') ? { id: 'flow.pkce', level: 'pass', message: 'PKCE with S256 is supported.' } : { id: 'flow.pkce', level: 'fail', message: 'This issuer does not say it supports PKCE (S256), which sign-in needs. Check that the address is the sign-in service.' });
  if (list('response_types_supported').some((t) => t.split(' ').includes('token'))) checks.push({ id: 'flow.implicit', level: 'warn', message: 'The issuer advertises implicit or hybrid flows. Do not use them.' });
  checks.push(list('subject_types_supported').includes('pairwise') ? { id: 'subject.pairwise', level: 'pass', message: 'Subjects are pairwise: key accounts by (issuer, sub), never by email.' } : { id: 'subject.pairwise', level: 'info', message: 'Pairwise subjects are not advertised.' });
  if (list('ui_locales_supported').length) checks.push({ id: 'ui.locales', level: 'info', message: `Sign-in languages: ${list('ui_locales_supported').join(', ')}. Send ui_locales to suggest one.` });
  const jwksUri = typeof discovery.jwks_uri === 'string' ? discovery.jwks_uri : '';
  if (!jwksUri) checks.push({ id: 'jwks.fetch', level: 'fail', message: 'The issuer’s settings do not say where its signing keys are (jwks_uri), so sign-in tokens cannot be checked. Check that the address is the sign-in service.' });
  else {
    try {
      const res = await doFetch(jwksUri, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
      const keys = res.ok ? ((await res.json()) as { keys?: unknown[] }).keys : undefined;
      checks.push(Array.isArray(keys) && keys.length ? { id: 'jwks.fetch', level: 'pass', message: `Signing keys published (${keys.length}).` } : { id: 'jwks.fetch', level: 'fail', message: 'The issuer’s signing keys are empty or could not be read, so sign-in tokens cannot be checked. Try again in a minute; if it persists, the sign-in service needs attention.' });
    } catch (error) {
      checks.push({ id: 'jwks.fetch', level: 'fail', message: `The issuer’s signing keys could not be read (${(error as Error).message}), so sign-in tokens cannot be checked. Try again in a minute.` });
    }
  }
  return checks;
}

export const integrationFailed = (checks: IntegrationCheck[]) => checks.some((c) => c.level === 'fail');
