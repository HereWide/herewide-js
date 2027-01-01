/**
 * The HereWide visitor id, read on your own server from the first-party cookie the website script keeps when the tag has data-visitor-cookie:
 *
 *   <script defer src="https://herewide.com/herewide.js" data-project="pk_…" data-visitor-cookie></script>
 *
 *   import { reportOutcome, visitorFrom } from 'herewide/actions';
 *   await reportOutcome({ type: 'enquiry_submitted', idempotencyKey: `enquiry-${enquiry.id}`, attribution: { visitorId: visitorFrom(request) } });
 *
 * The cookie (hw_vid) holds the id only while the visitor's consent allows analytics; the script removes it when consent is withdrawn. HereWide's server
 * also checks the consent it recorded before tying an outcome to the visit, so a stale or copied id ties nothing. This reads a random id and nothing else:
 * never a name or an email. Anything that is not exactly the id's format gives null.
 */

/** The cookie the HereWide website script writes when its tag has data-visitor-cookie. */
export const VISITOR_COOKIE = 'hw_vid';
/** The script's ids: 18 random bytes in base64url (24 characters). HereWide accepts 16 to 64 of these characters. */
const ID = /^[A-Za-z0-9_-]{16,64}$/;

/** A Fetch API Request (Next.js, Hono, Remix, Workers…), a Node or Express request, a Headers object, or the Cookie header itself. */
export type VisitorSource = Request | { headers: Headers | Record<string, string | string[] | undefined> } | Headers | string | null | undefined;

/** The visitor id from the hw_vid cookie, or null: no cookie, no consent (the script removed it), or not an id. Never throws. */
export function visitorFrom(source: VisitorSource): string | null {
  const header = cookieHeader(source);
  if (!header || header.length > 16_384) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== VISITOR_COOKIE) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    // Two cookies of the same name (one for a parent domain, say) that disagree: neither is trusted.
    if (found !== null && found !== value) return null;
    found = value;
  }
  return found !== null && ID.test(found) ? found : null;
}

function cookieHeader(source: VisitorSource): string | null {
  try {
    if (typeof source === 'string') return source;
    if (!source || typeof source !== 'object') return null;
    const h = 'headers' in source ? source.headers : source;
    if (typeof (h as Headers).get === 'function') return (h as Headers).get('cookie');
    const v = (h as Record<string, string | string[] | undefined>).cookie;
    return Array.isArray(v) ? v.join('; ') : typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}
