// Validates UCP documents against the OFFICIAL UCP 2026-04-08 JSON Schemas (the release the gateway's own unit tests use). Every implementation here answers in 2026-08-25
// shapes, so every answer is first given the same re-labelling to 2026-04-08 (version strings and page addresses; what the gateway's own UCP version handling does for the
// fields concerned), whoever wrote it. The schemas are copied from the repository's official UCP fixtures by setup.mjs.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ROOT } from './lib.ts';

const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith('.json') ? [join(d, n)] : []));
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const k of ['ucp_request', 'ucp_response', 'ucp_shared_request', 'name']) ajv.addKeyword(k);
for (const f of walk(join(ROOT, 'ucp-schemas'))) ajv.addSchema(JSON.parse(readFileSync(f, 'utf8')));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const V = '2026-04-08', NEW = '2026-08-25', BASE = `https://ucp.dev/${V}`;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const handlers = (h: Json | undefined) => { for (const list of Object.values(h ?? {})) for (const x of list as Json[]) if (x.version === NEW) x.version = V; };
const check = (ref: string, data: unknown): string | null => {
  const v = ajv.getSchema(`https://ucp.dev/schemas/${ref}`);
  if (!v) return `no schema ${ref}`;
  return v(data) ? null : JSON.stringify(v.errors?.slice(0, 3));
};

/** null when the profile is a valid business profile. */
export function validProfile(profile: Json): string | null {
  const p = clone(profile);
  const u = p.ucp;
  u.version = V;
  for (const list of Object.values(u.services ?? {})) for (const s of list as Json[]) Object.assign(s, { version: V, spec: `${BASE}/specification/overview`, ...(s.transport === 'rest' ? { schema: `${BASE}/services/shopping/rest.openapi.json` } : {}) });
  for (const [name, list] of Object.entries(u.capabilities ?? {})) for (const e of list as Json[]) if (name === 'dev.ucp.shopping.checkout') Object.assign(e, { version: V, spec: `${BASE}/specification/checkout`, schema: `${BASE}/schemas/shopping/checkout.json` });
  handlers(u.payment_handlers);
  return check('ucp.json#/$defs/business_schema', u);
}
/** null when the body is a valid checkout. */
export function validCheckout(body: Json): string | null {
  const b = clone(body);
  if (b.ucp) { b.ucp.version = V; for (const list of Object.values(b.ucp.capabilities ?? {})) for (const e of list as Json[]) e.version = V; handlers(b.ucp.payment_handlers); }
  return check('shopping/checkout.json', b);
}
