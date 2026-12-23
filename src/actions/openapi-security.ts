/**
 * What an OpenAPI description says about who may call an operation, read the way the specification says: the operation's own `security`, else the
 * description's global `security`; `security: []` on an operation says anybody may call it; an empty requirement `{}` in the list says calling without a
 * credential is one of the alternatives (sign-in optional). OpenAPI 3.0 and 3.1 (components.securitySchemes) and Swagger 2.0 (securityDefinitions):
 * apiKey (header, query, cookie), http (bearer, basic and others), oauth2, openIdConnect and mutualTLS.
 *
 * Finding an operation is not permission to offer it. Anything this cannot read is taken as "requires a credential", never as public. Pure, no imports.
 */
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * none: nothing is declared anywhere (the description says nothing about sign-in).
 * public: `security: []` (or only `{}`): anybody, said on purpose.
 * optional: a credential is accepted, and calling without one is allowed too.
 * required: every alternative needs a credential, or the declaration cannot be read.
 */
export type SecurityState = 'none' | 'public' | 'optional' | 'required';
export interface OperationSecurity {
  state: SecurityState;
  /** For the developer, in words: "requires bearer auth (bearerAuth)". Empty for none and public. */
  text: string;
  /** Where it was said. */
  from: 'operation' | 'global' | null;
  /** Header names (lower case) that carry a credential for this operation: Authorization, an apiKey's own header, Cookie for an apiKey in a cookie. */
  headers: string[];
}

function schemesOf(spec: unknown): Json {
  if (!isObj(spec)) return {};
  if (isObj(spec.components) && isObj(spec.components.securitySchemes)) return spec.components.securitySchemes;
  return isObj(spec.securityDefinitions) ? spec.securityDefinitions : {};
}
/** One local $ref (#/components/securitySchemes/x), as some descriptions write it. Nothing is fetched. */
function local(spec: unknown, v: unknown): unknown {
  if (!isObj(v) || typeof v.$ref !== 'string' || !v.$ref.startsWith('#/')) return v;
  let node: unknown = spec;
  for (const part of v.$ref.slice(2).split('/')) node = isObj(node) && Object.hasOwn(node, part) ? node[part] : undefined;
  return node;
}
function scheme(spec: unknown, name: string, scopes: unknown): { text: string; headers: string[] } {
  const s = local(spec, schemesOf(spec)[name]);
  const list = Array.isArray(scopes) ? scopes.filter((x): x is string => typeof x === 'string') : [];
  if (!isObj(s)) return { text: `${name} (not described in securitySchemes)`, headers: ['authorization'] };
  const type = String(s.type ?? '');
  if (type === 'apiKey') {
    const where = s.in === 'header' ? 'header' : s.in === 'query' ? 'query parameter' : s.in === 'cookie' ? 'cookie' : 'request';
    const header = s.in === 'header' && typeof s.name === 'string' ? [s.name.toLowerCase()] : s.in === 'cookie' ? ['cookie'] : [];
    return { text: `an API key in the ${typeof s.name === 'string' ? `${s.name} ` : ''}${where} (${name})`, headers: header };
  }
  if (type === 'http' || type === 'basic') {
    const how = type === 'basic' ? 'basic' : String(s.scheme ?? '').toLowerCase();
    return { text: how === 'bearer' ? `bearer auth (${name})` : how === 'basic' ? `basic auth (${name})` : `HTTP ${how || 'auth'} auth (${name})`, headers: ['authorization'] };
  }
  if (type === 'oauth2') return { text: `OAuth 2 (${name}${list.length ? `, scopes ${list.join(', ')}` : ''})`, headers: ['authorization'] };
  if (type === 'openIdConnect') return { text: `OpenID Connect (${name})`, headers: ['authorization'] };
  if (type === 'mutualTLS') return { text: `a client certificate (mutual TLS, ${name})`, headers: [] };
  return { text: `${name} (security type ${type || 'not said'})`, headers: ['authorization'] };
}

/** What the description says about calling `op` (its operation object). */
export function securityOf(spec: unknown, op: unknown): OperationSecurity {
  const own = isObj(op) && Object.hasOwn(op, 'security') ? op.security : undefined;
  const global = isObj(spec) && Object.hasOwn(spec, 'security') ? spec.security : undefined;
  const from: OperationSecurity['from'] = own !== undefined ? 'operation' : global !== undefined ? 'global' : null;
  const req = own !== undefined ? own : global;
  if (req === undefined) return { state: 'none', text: '', from: null, headers: [] };
  if (!Array.isArray(req)) return { state: 'required', text: 'requires security that cannot be read (security is not a list)', from, headers: ['authorization'] };
  if (req.length === 0) return { state: 'public', text: '', from, headers: [] };
  const alternatives: string[] = [];
  const headers = new Set<string>();
  let anonymous = false;
  for (const r of req) {
    if (!isObj(r)) { alternatives.push('security that cannot be read'); headers.add('authorization'); continue; }
    const names = Object.keys(r);
    if (!names.length) { anonymous = true; continue; }
    const parts = names.map((n) => scheme(spec, n, r[n]));
    for (const p of parts) for (const h of p.headers) headers.add(h);
    alternatives.push(parts.map((p) => p.text).join(' and '));
  }
  if (!alternatives.length) return { state: 'public', text: '', from, headers: [] };
  if (anonymous) return { state: 'optional', text: `accepts ${alternatives.join(' or ')}, and also no credential (sign-in optional)`, from, headers: [...headers] };
  return { state: 'required', text: `requires ${alternatives.join(' or ')}`, from, headers: [...headers] };
}

/** A header that carries a credential: Authorization, Cookie, one the description names for an apiKey, or one whose name says key, token, secret or session. */
export const isCredentialHeader = (name: string, named: readonly string[] = []): boolean =>
  /^(authorization|proxy-authorization|cookie)$/i.test(name) || named.includes(name.toLowerCase()) || /(api[-_]?key|token|secret|session|auth|credential|password|signature)/i.test(name);

/** Access that only a person has: signed in with your own sign-in, or an agent acting under that person's grant. */
export const personOnly = (access: unknown): boolean => access === 'signed-in' || (Array.isArray(access) && access.length > 0 && access.every((x) => x === 'signed-in'));
