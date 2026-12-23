/**
 * Protocol versions on the wire. The gateway has ONE business implementation, written to UCP 2026-08-25 (protocol.ts, checkout.ts,
 * gateway.ts). Platforms that speak the older ratified release 2026-04-08 (Google documents only 2026-04-08 and 2026-01-23 for native
 * checkout; its FAQ asks for a separate endpoint per version) are served by translating at the edge: requests are rewritten into the
 * 2026-08-25 shapes before the engine sees them, and responses are rewritten into 2026-04-08 shapes after it answers.
 *
 * Where each merchant serves what (paths below the merchant base, /ucp/<slug> or <slug>.ucp.<host>):
 *   /.well-known/ucp                      2026-08-25 profile; `supported_versions` maps 2026-04-08 to the leaf profile below
 *   /2026-04-08/.well-known/ucp           2026-04-08 profile (a leaf: no supported_versions), REST endpoint /2026-04-08
 *   /.well-known/ucp/2026-04-08           the same leaf profile (the URI form the specification's example uses)
 *   /2026-04-08/checkout-sessions/...     the 2026-04-08 REST binding (accepts only 2026-04-08 platforms)
 *   /checkout-sessions/...                the 2026-08-25 binding; a 2026-04-08 platform is also served here, in 2026-04-08 shapes
 *                                         (overview, Request-Time Validation: a version listed in supported_versions MAY proceed)
 *
 * The differences handled, from the two tags' schemas (source/schemas) and pages (read 17 December 2026; tags v2026-04-08 and
 * v2026-08-25 of Universal-Commerce-Protocol/ucp):
 *   - envelope: `ucp.version` and each dev.ucp.* capability and handler version name the negotiated release;
 *   - profile: 2026-04-08 publishes signing keys in `signing_keys[]` (canonical) and MAY mirror them in `keys[]`; 2026-08-25 uses `keys[]`.
 *     Specification pages sit at the top level in 2026-04-08 (specification/checkout, specification/fulfillment, ...);
 *   - fulfilment: 2026-04-08 destinations are a postal address plus id (`oneOf` shipping destination or retail location) with no
 *     `type` discriminator; 2026-08-25 adds `type: "shipping_address"`. 2026-04-08 platforms also send the group's line_item_ids on
 *     update, which the engine ignores (the business decides grouping in both releases);
 *   - buyer consent: 2026-04-08 is four booleans (`analytics`, `preferences`, `marketing`, `sale_of_data`); 2026-08-25 is a per-purpose
 *     map (`dev.ucp.consent.marketing` with `granted`, `source`, `description`, segments). Only marketing is advertised here, so only
 *     `marketing` is carried across, and a 2026-04-08 decision is a platform-captured buyer decision for marketing and its email segment;
 *   - AP2: 2026-04-08 names the extension `dev.ucp.shopping.ap2_mandate` with a different schema; it is not offered at 2026-04-08
 *     (only `dev.ucp.common.payment.ap2_mandate` at 2026-08-25, when the merchant switches it on);
 *   - messages, totals, line items, payment instruments, order, cart and catalogue shapes are identical between the two tags for every
 *     field this gateway emits (checked by validating translated responses against each release's schemas in the unit tests).
 *
 * Self-contained (no imports), so that HereWide Actions (the public package) answers in both releases with this same code.
 */
/** The current release, the same as protocol.ts's UCP_VERSION (a unit test keeps them equal). */
export const UCP_V0825 = '2026-08-25';
const UCP_VERSION = UCP_V0825;

export const UCP_V0408 = '2026-04-08';
/** Releases the gateway answers in, newest first. */
export const WIRE_VERSIONS = [UCP_VERSION, UCP_V0408] as const;
export type WireVersion = (typeof WIRE_VERSIONS)[number];

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function isWireVersion(v: unknown): v is WireVersion {
  return typeof v === 'string' && (WIRE_VERSIONS as readonly string[]).includes(v);
}

/**
 * Splits a version-specific path: "/2026-04-08/checkout-sessions" -> { pinned: "2026-04-08", path: "/checkout-sessions" }. Only older
 * releases have a prefix (the current release is the unprefixed binding). The leaf-profile alias /.well-known/ucp/<version> is
 * recognised too.
 */
export function splitVersionPath(path: string): { pinned: WireVersion | null; path: string } {
  const prefix = `/${UCP_V0408}`;
  if (path === prefix || path.startsWith(`${prefix}/`)) return { pinned: UCP_V0408, path: path.slice(prefix.length) || '/' };
  if (path === `/.well-known/ucp/${UCP_V0408}`) return { pinned: UCP_V0408, path: '/.well-known/ucp' };
  return { pinned: null, path };
}

/** The base URL a version is served at, from the merchant's root base. */
export function versionBase(rootBase: string, version: WireVersion): string {
  return version === UCP_VERSION ? rootBase : `${rootBase}/${version}`;
}

/** The URL of the profile for a version (the leaf profile for older releases). */
export function versionProfileUrl(rootBase: string, version: WireVersion): string {
  return `${versionBase(rootBase, version)}/.well-known/ucp`;
}

/* ------------------------------------------------------------------ profile */

/** 2026-04-08 page and schema paths below https://ucp.dev/2026-04-08/ for each capability (the release's page layout). */
const SPEC_0408: Record<string, { spec: string; schema: string }> = {
  'dev.ucp.shopping.checkout': { spec: 'specification/checkout', schema: 'schemas/shopping/checkout.json' },
  'dev.ucp.shopping.order': { spec: 'specification/order', schema: 'schemas/shopping/order.json' },
  'dev.ucp.shopping.fulfillment': { spec: 'specification/fulfillment', schema: 'schemas/shopping/fulfillment.json' },
  'dev.ucp.shopping.discount': { spec: 'specification/discount', schema: 'schemas/shopping/discount.json' },
  'dev.ucp.shopping.cart': { spec: 'specification/cart', schema: 'schemas/shopping/cart.json' },
  'dev.ucp.shopping.buyer_consent': { spec: 'specification/buyer-consent', schema: 'schemas/shopping/buyer_consent.json' },
  'dev.ucp.shopping.catalog.search': { spec: 'specification/catalog/search', schema: 'schemas/shopping/catalog_search.json' },
  'dev.ucp.shopping.catalog.lookup': { spec: 'specification/catalog/lookup', schema: 'schemas/shopping/catalog_lookup.json' },
};

/** Capabilities that exist at 2026-04-08 under the same name (vendor extensions carry their own versions and are kept). */
export function capabilityAvailableAt(name: string, version: WireVersion): boolean {
  if (version === UCP_VERSION) return true;
  return !name.startsWith('dev.ucp.') || name in SPEC_0408;
}

/**
 * The profile for a version, from the 2026-08-25 profile the engine builds. For 2026-08-25 it adds `supported_versions` (pointing at
 * the leaf profiles); for 2026-04-08 it is a leaf with `signing_keys[]` (and the `keys[]` mirror), 2026-04-08 page URLs and no
 * capability the release does not define.
 */
export function profileAt(profile: Json, version: WireVersion, rootBase: string, switchedOff: readonly string[] = []): Json {
  const out = clone(profile);
  const ucp = out.ucp as Json;
  if (version === UCP_VERSION) {
    const older = WIRE_VERSIONS.filter((v) => v !== UCP_VERSION && !switchedOff.includes(v));
    if (older.length) ucp.supported_versions = Object.fromEntries(older.map((v) => [v, versionProfileUrl(rootBase, v)]));
    return out;
  }
  const base = `https://ucp.dev/${version}`;
  ucp.version = version;
  delete ucp.supported_versions;
  if (isObj(ucp.services)) {
    for (const list of Object.values(ucp.services)) {
      for (const s of Array.isArray(list) ? list : []) {
        if (!isObj(s)) continue;
        s.version = version;
        s.spec = `${base}/specification/overview`;
        if (s.transport === 'rest') s.schema = `${base}/services/shopping/rest.openapi.json`;
        if (s.transport === 'mcp') s.schema = `${base}/services/shopping/mcp.openrpc.json`;
      }
    }
  }
  if (isObj(ucp.capabilities)) {
    for (const [name, list] of Object.entries(ucp.capabilities)) {
      if (!capabilityAvailableAt(name, version)) { delete ucp.capabilities[name]; continue; }
      const urls = SPEC_0408[name];
      if (!urls) continue; // vendor extension: its own version and documents
      for (const e of Array.isArray(list) ? list : []) if (isObj(e)) Object.assign(e, { version, spec: `${base}/${urls.spec}`, schema: `${base}/${urls.schema}` });
    }
  }
  versionHandlers(ucp.payment_handlers, version);
  // 2026-04-08: signing_keys[] is the canonical field every verifier reads; keys[] is the RFC 7517 mirror (same kids, same keys).
  if (Array.isArray(out.keys)) out.signing_keys = clone(out.keys);
  return out;
}

function versionHandlers(handlers: unknown, version: WireVersion): void {
  if (!isObj(handlers)) return;
  for (const list of Object.values(handlers)) for (const h of Array.isArray(list) ? list : []) if (isObj(h) && h.version === UCP_VERSION) h.version = version;
}

/* ------------------------------------------------------------------ responses */

const CONSENT_MARKETING = 'dev.ucp.consent.marketing';
const CONSENT_MARKETING_EMAIL = 'dev.ucp.consent.marketing.email';

/** buyer.consent: 2026-08-25 per-purpose map -> 2026-04-08 booleans (marketing only: the one purpose advertised). */
function consentTo0408(consent: unknown): Json | undefined {
  if (!isObj(consent)) return undefined;
  const mk = consent[CONSENT_MARKETING];
  if (!isObj(mk)) return {};
  // More specific values win (buyer-consent.md): the email segment decides the marketing this business does.
  const seg = isObj(mk.segments) && isObj(mk.segments[CONSENT_MARKETING_EMAIL]) ? mk.segments[CONSENT_MARKETING_EMAIL] : null;
  const granted = seg && typeof seg.granted === 'boolean' ? seg.granted : mk.granted;
  return typeof granted === 'boolean' ? { marketing: granted } : {};
}

function envelopeTo(ucp: Json, version: WireVersion): void {
  ucp.version = version;
  if (isObj(ucp.capabilities)) {
    for (const [name, list] of Object.entries(ucp.capabilities)) {
      if (!capabilityAvailableAt(name, version)) { delete ucp.capabilities[name]; continue; }
      if (name.startsWith('dev.ucp.')) for (const e of Array.isArray(list) ? list : []) if (isObj(e)) e.version = version;
    }
  }
  versionHandlers(ucp.payment_handlers, version);
}

/**
 * A gateway response body (checkout, cart, order, catalogue, the error envelope) in the wire shape of a version. Bodies without a `ucp`
 * envelope (protocol errors {code, content}) are unchanged. The engine's body is never modified.
 */
export function responseTo(version: WireVersion, body: unknown): unknown {
  if (version === UCP_VERSION || !isObj(body)) return body;
  const out = clone(body);
  if (isObj(out.ucp)) envelopeTo(out.ucp, version);
  const methods = isObj(out.fulfillment) && Array.isArray(out.fulfillment.methods) ? out.fulfillment.methods : [];
  for (const m of methods) {
    if (!isObj(m) || !Array.isArray(m.destinations)) continue;
    for (const d of m.destinations) if (isObj(d) && d.type === 'shipping_address') delete d.type;
  }
  if (isObj(out.buyer) && out.buyer.consent !== undefined) {
    const c = consentTo0408(out.buyer.consent);
    if (c) out.buyer.consent = c;
    else delete out.buyer.consent;
  }
  return out;
}

/* ------------------------------------------------------------------ requests */

/**
 * A platform's request body in the engine's (2026-08-25) shape. Only buyer consent differs in what the engine reads: a 2026-04-08
 * `marketing` boolean is the buyer's decision as captured by the platform, applied to the marketing purpose and its email segment.
 * The other 2026-04-08 booleans name purposes this business does not advertise and are ignored, as unadvertised purposes are.
 */
export function requestFrom(version: WireVersion, raw: string): string {
  if (version === UCP_VERSION || !raw) return raw;
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return raw; } // the engine reports the invalid JSON
  if (!isObj(body) || !isObj(body.buyer) || !isObj(body.buyer.consent)) return raw;
  const c = body.buyer.consent;
  if (typeof c.marketing !== 'boolean') { delete body.buyer.consent; return JSON.stringify(body); }
  const d = { granted: c.marketing, source: 'platform' };
  body.buyer.consent = { [CONSENT_MARKETING]: { ...d, segments: { [CONSENT_MARKETING_EMAIL]: { ...d } } } };
  return JSON.stringify(body);
}
