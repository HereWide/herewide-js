/**
 * Assistants that register themselves (RFC 7591). Anybody may call that endpoint, so nothing is kept for it: the client ID it answers carries what the assistant
 * said about itself, with a tag only this business can make. There is no list to fill up and none to run out, and an assistant that asks again with the same
 * words gets the same ID, so one assistant stays one assistant in what you see.
 *
 *   hwc_<tag>.<name and return addresses>
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface Registration { name: string | null; redirectUris: string[] }

const ID = /^(hwc_[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{4,1300})$/;
/** The longest list of names and addresses an ID carries: what it makes is sent along in addresses and in access tokens. */
const MOST = 960;
export const CLIENT_ID_MOST = 1400;

/** What an ID says, not yet known to be true. Null when it is not such an ID. */
export function registrationOf(id: string): Registration | null {
  const m = ID.exec(id);
  if (!m) return null;
  try {
    const v = JSON.parse(Buffer.from(m[2]!, 'base64url').toString('utf8')) as unknown;
    if (!Array.isArray(v) || v.length < 2 || !v.every((x, i) => typeof x === 'string' || (i === 0 && x === null))) return null;
    return { name: v[0] as string | null, redirectUris: v.slice(1) as string[] };
  } catch { return null; }
}
/** A name with somebody in it, such as "Ada's assistant" or an address: whose assistant it is stays with you. */
const OF_SOMEBODY = /['’‘`´]s?(?![\p{L}\p{N}])|\b(?:my|mine|our)\b|@|\d{6}/iu;
/** The name such an assistant gives itself, as a name for counting: "api:codex", which HereWide shows as a name nobody checked. Any other: as it is. */
export function countedName(agent: string, client: string | undefined): string {
  const said = client === undefined ? null : registrationOf(client);
  const name = (OF_SOMEBODY.test(said?.name ?? '') ? '' : said?.name ?? '').toLowerCase().replace(/[^a-z0-9_.:/-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 100);
  return said === null ? agent : `api:${name || 'unnamed'}`;
}
/** The same name for your rules in HereWide: the one the customer saw when they allowed it, whatever a request says about itself. Null: it gave none. */
export function ruledName(agent: string, client: string | null): string | null {
  const name = countedName(URL.canParse(agent) && /^https?:/i.test(agent) ? new URL(agent).host : agent, client ?? undefined).replace(/^api:/, '');
  return name === 'unnamed' ? null : name;
}
/** The short name of such an assistant, for lists and records. Any other ID as it is. */
export const shortId = (id: string): string => ID.exec(id)?.[1] ?? id;

export function registrar(seal: Buffer, audience: string): { idFor(r: Registration): string | null; read(id: string): Registration | null } {
  const key = createHmac('sha256', seal).update('herewide actions: registered clients').digest();
  const tag = (body: string) => createHmac('sha256', key).update(`${audience}|${body}`).digest().subarray(0, 16);
  return {
    idFor(r) {
      const said = Buffer.from(JSON.stringify([r.name, ...r.redirectUris]));
      if (said.byteLength > MOST) return null;
      const body = said.toString('base64url');
      return `hwc_${tag(body).toString('base64url')}.${body}`;
    },
    read(id) {
      const m = ID.exec(id);
      if (!m) return null;
      const given = Buffer.from(m[1]!.slice(4), 'base64url');
      return given.byteLength === 16 && timingSafeEqual(given, tag(m[2]!)) ? registrationOf(id) : null;
    },
  };
}
