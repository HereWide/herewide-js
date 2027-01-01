/**
 * An API you already have, offered as actions without writing it again: its OpenAPI description (3.0 or 3.1) says what each operation takes and answers,
 * and each action calls the operation on your own server.
 *
 *   const shop = fromOpenAPI(spec, {
 *     baseUrl: 'http://127.0.0.1:4000',                                  // your API, as your server reaches it. Never taken from the description
 *     headers: () => ({ authorization: `Bearer ${process.env.SHOP_API_KEY}` }), // your own credential, from your server's configuration
 *     operations: {
 *       getRoomPrice: { access: 'public' },                              // named and given an access: offered
 *       createBooking: { access: 'public', risk: 'purchase', terms },    // a change: 'write' unless you say 'purchase'
 *       exportCustomers: {},                                             // named without access: for your own code only, offered to nobody
 *     },                                                                 // not named: not imported at all
 *   });
 *   for (const d of shop.definitions) actions.define(d);
 *
 * What is promised, whatever the description says:
 *   - Only operations you name are imported, and only those you give an `access` are offered (the rule of define()). A name that is not in the description stops
 *     the import: a typo never quietly offers less, or something else.
 *   - Only the declared parameters and body fields are sent on, checked against the description first. Anything else in a request is refused, not dropped.
 *     Path values cannot leave the path ('..' is refused) and the request never leaves `baseUrl` (no redirects are followed).
 *   - Your credential goes only to `baseUrl`; a caller's own headers are never forwarded. Header parameters that could carry a credential or change the request
 *     (Authorization, Cookie, Host, Idempotency-Key and the like) stop the import.
 *   - Anything that is not GET or HEAD changes something: risk 'write' unless you say 'purchase', so the owner's rules and approvals apply. Each try of one request
 *     sends the same Idempotency-Key, so an API that honours it does it once.
 *   - The answer is checked against the description, and only the fields it declares are passed on. An answer that does not match is never passed on: for a read
 *     the call failed; for a change it is not certain what happened, so it is answered as such and never carried out again by itself.
 *   - A time limit (default 10 seconds). A timeout, an outage or a 5xx on a change is "not certain", never "failed": that is what stops a second order.
 *   - What cannot be checked (oneOf, anyOf, recursion, cookies, bodies that are not JSON) stops the import with the operation's name. Give `input` of your own,
 *     or leave the operation out.
 *   - The description's own `security` is respected (the operation's, else the global one; `security: []` is public; `{}` among the alternatives is sign-in
 *     optional). An operation that requires a credential is offered only to a person (access 'signed-in': signed in, or an agent under their grant), and then
 *     only with `headers` as a function, so it can send that person's own credential: never one credential of yours for everybody. Anything else stops the
 *     import, unless you say `exposeProtected: true` for that operation, a decision that callers with its access may see what your API protects. Otherwise, on an
 *     operation that requires or accepts a credential, a caller who is not a person (or anybody, when headers is not a function) is sent as an anonymous
 *     request: your credential headers are left out, and your API decides as it does for an anonymous visitor. Where the description declares no security
 *     at all, the same holds for a caller who is not a person, and one fixed credential (headers as an object) offered beyond signed-in people stops the
 *     import, unless that operation says exposeProtected: true.
 *
 * An API inside the same process (Hono, a Next.js route handler, anything that takes a Request): give `handler` instead of the network. A plain function needs
 * no adapter: define({ run: (input) => yourFunction(input) }) is that adapter.
 *
 * Status: implemented and locally tested. No dependencies.
 */
import type { Access, ActionDefinition, Caller, Done, Risk, RunContext, Terms } from './index';
import { NotDone } from './index';
import { isCredentialHeader, personOnly, securityOf, type OperationSecurity } from './openapi-security';
import { assertCheckable, problemsOf, type JsonSchema, type Problem } from './schema';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface OpenApiOperation<U = unknown> {
  /** Who may call it. Not said: nobody; it is then only for your own code (define()'s function, or `request`). */
  access?: Access<U>;
  /** Default: 'read' for GET and HEAD, 'write' for everything else. A change is never taken for a read unless you say so. */
  risk?: Risk;
  /** The action's name. Default: the operationId in snake_case (getRoomPrice: get_room_price). */
  name?: string;
  title?: string;
  /** Default: the operation's summary and description. Agents read it to decide when to use the action: make it say exactly that. */
  description?: string;
  /** Needed for a purchase: the price your own server works out, never the caller's. */
  terms?: (input: Json, caller: Caller<U>) => Terms | Promise<Terms>;
  /** Looks a cut-off request up in your own records by its idempotencyKey (see define). */
  find?: (idempotencyKey: string, input: Json, caller: Caller<U>) => Done | null | Promise<Done | null>;
  rule?: ActionDefinition<Json, unknown, U>['rule'];
  untrusted?: boolean;
  offer?: { rest?: boolean; mcp?: boolean; webmcp?: boolean };
  /** Your own input schema (JSON Schema), when the description's cannot be checked here. Its property names are still the operation's parameters and body fields. */
  input?: JsonSchema;
  /** Where the booking or order number is in the answer: a top-level field, or a function. */
  reference?: string | ((answer: unknown) => string | undefined);
  /** False: pass the answer on without checking it against the description. Only for answers that cannot be described here; every field is then passed on. */
  checkAnswer?: boolean;
  /**
   * Your decision, for an operation whose description requires a credential, accepts one, or declares none while your headers send one: callers with this access may get what your API gives your own
   * credential. Without it such an operation is offered only to signed-in people, with `headers` as a function. Default false.
   */
  exposeProtected?: boolean;
}
export interface OpenApiImportOptions<U = unknown> {
  /** Your API as your server reaches it, such as http://127.0.0.1:4000 or https://api.example.com/v2. The description's own `servers` are never used. */
  baseUrl: string;
  /** The operations to import, by operationId. Nothing else is. */
  operations: Record<string, OpenApiOperation<U>>;
  /** Your API's own credential, from your server's configuration. Sent to baseUrl only. */
  /**
   * Your API's own credential, sent to baseUrl only. As a function it gets the call's context (null for request()): with a person's grant or your own sign-in,
   * context.user is that person, so your API can be asked as them (for example a short-lived token for that user, made by your server).
   */
  headers?: Record<string, string> | ((context: RunContext<unknown> | null) => Record<string, string> | Promise<Record<string, string>>);
  /** Default 10,000 ms. */
  timeoutMs?: number;
  /** The header that carries the request id on changes. Default Idempotency-Key; false: none. */
  idempotencyHeader?: string | false;
  /** An API in this same process: called with a Request instead of the network. */
  handler?: (request: Request) => Response | Promise<Response>;
  fetch?: typeof fetch;
}
export interface ImportedApi<U = unknown> {
  /** One definition for each operation named: give each to actions.define. */
  definitions: Array<ActionDefinition<Json, unknown, U>>;
  /** Calls a read operation that was named, for your own code (such as `terms`): input checked, answer checked. Changes go through actions, never through here. */
  request(operationId: string, input: Json): Promise<unknown>;
}

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete'] as const;
/** Headers a description must never let a caller set: credentials, routing, framing, and the request id this module sends itself. */
const NEVER_FORWARDED = /^(authorization|proxy-authorization|cookie|set-cookie|host|content-length|content-type|transfer-encoding|connection|upgrade|te|trailer|expect|forwarded|x-forwarded-.*|x-real-ip|idempotency-key|origin|referer)$/i;
/** Keywords that describe and never constrain: dropped (but for title, description and examples of what a caller sends). readOnly and writeOnly decide which side a property is on (below). */
const ANNOTATIONS = new Set(['description', 'title', 'example', 'examples', 'deprecated', 'externalDocs', 'xml', 'readOnly', 'writeOnly', 'nullable', '$comment', 'contentMediaType', 'contentEncoding']);
/** What the business wrote about a field for whoever fills it in: kept in what a caller sends, so that nobody has to guess what a day looks like. It constrains nothing. */
// Of a sensible length: a description of 200,000 characters went to every assistant with the list of tools (found by the twentieth reader). A title of
// 200 characters, a description of 1,000, five examples of 300 each; what is longer is cut, and an example that is longer is left out.
const short = (t: string, most: number): string => (t.length > most ? `${t.slice(0, most - 1).trimEnd()}…` : t);
const wordsOf = (s: Json): Json => {
  const examples = Array.isArray(s.examples) ? s.examples.filter((x) => { try { return JSON.stringify(x).length <= 300; } catch { return false; } }).slice(0, 5) : [];
  return { ...(typeof s.title === 'string' && s.title ? { title: short(s.title, 200) } : {}), ...(typeof s.description === 'string' && s.description ? { description: short(s.description, 1000) } : {}), ...(examples.length ? { examples } : {}) };
};
/** A converted schema without those words, all the way down. A property that is itself called "title" stays: it is a field. */
const bare = (v: unknown): unknown => !isObj(v) ? v : Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'title' && k !== 'description' && k !== 'examples')
  .map(([k, x]) => [k, k === 'properties' && isObj(x) ? Object.fromEntries(Object.entries(x).map(([n, p]) => [n, bare(p)])) : k === 'items' || k === 'additionalProperties' ? bare(x) : x]));
const CHECKED_FORMATS = new Set(['date', 'date-time', 'email', 'uuid', 'uri']);
/** Formats that only say how a value is stored: dropped. Any other format stops the import of a request schema. */
const STORAGE_FORMATS = new Set(['int32', 'int64', 'float', 'double', 'password', 'byte']);
const MOST_ANSWER = 1024 * 1024;

const snake = (id: string) => id.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();

/** A local reference (#/components/...), or the import stops: nothing is fetched. */
function deref(spec: Json, v: unknown, where: string, seen: ReadonlySet<string> = new Set()): { value: unknown; seen: ReadonlySet<string> } {
  let cur = v;
  let chain = seen;
  while (isObj(cur) && typeof cur.$ref === 'string') {
    const ref = cur.$ref;
    if (!ref.startsWith('#/')) throw new Error(`${where}: $ref ${ref} is not in this description. Only #/components/... can be imported (nothing is fetched).`);
    if (chain.has(ref)) throw new Error(`${where}: ${ref} refers to itself. Recursive schemas cannot be checked here: give input of your own.`);
    chain = new Set([...chain, ref]);
    let node: unknown = spec;
    for (const part of ref.slice(2).split('/').map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'))) node = isObj(node) && Object.hasOwn(node, part) ? node[part] : undefined;
    if (node === undefined) throw new Error(`${where}: ${ref} is not in this description.`);
    cur = node;
  }
  return { value: cur, seen: chain };
}

/**
 * A schema from the description in the form schema.ts checks. `side`: 'in' for what a caller sends (strict: undeclared properties refused, readOnly ones left out),
 * 'out' for what the API answers (writeOnly ones left out, undeclared ones removed by pick()).
 */
function convert(spec: Json, raw: unknown, where: string, side: 'in' | 'out', seen: ReadonlySet<string> = new Set()): JsonSchema {
  const r = deref(spec, raw, where, seen);
  const s = r.value;
  if (!isObj(s)) throw new Error(`${where} is not a schema.`);
  if (Array.isArray(s.allOf)) {
    // Composition of objects, as descriptions often write it: merged, and a property described twice differently stops the import.
    const { allOf, ...own } = s;
    const parts = [...(Object.keys(own).some((k) => !ANNOTATIONS.has(k) && !k.startsWith('x-')) ? [own] : []), ...allOf].map((p, i) => convert(spec, p, `${where}.allOf[${i}]`, side, r.seen)).filter((p) => Object.keys(bare(p) as Json).length > 0);
    const out: JsonSchema = { type: 'object', ...(side === 'in' ? wordsOf(s) : {}), properties: {}, required: [] };
    for (const p of parts) {
      if (p.type !== 'object') throw new Error(`${where}: allOf of anything but objects cannot be checked here.`);
      for (const [k, v] of Object.entries((p.properties as Json | undefined) ?? {})) {
        const had = (out.properties as Json)[k];
        // Two parts may say it in different words: only what is checked has to agree.
        if (had !== undefined && JSON.stringify(bare(had)) !== JSON.stringify(bare(v))) throw new Error(`${where}: ${k} is described differently in two parts of allOf.`);
        (out.properties as Json)[k] = isObj(had) ? { ...(v as Json), ...wordsOf(had) } : v;
      }
      out.required = [...new Set([...(out.required as string[]), ...((p.required as string[] | undefined) ?? [])])];
      if (p.additionalProperties !== undefined) out.additionalProperties = p.additionalProperties;
    }
    if (side === 'in' && out.additionalProperties === undefined) out.additionalProperties = false;
    return out;
  }
  const out: JsonSchema = side === 'in' ? wordsOf(s) : {};
  const nullable = s.nullable === true;
  for (const [k, v] of Object.entries(s)) {
    if (ANNOTATIONS.has(k) || k.startsWith('x-')) continue;
    if (k === 'format') {
      if (typeof v === 'string' && CHECKED_FORMATS.has(v)) out.format = v;
      else if (side === 'in' && !(typeof v === 'string' && STORAGE_FORMATS.has(v))) throw new Error(`${where}: format ${String(v)} cannot be checked here. Give input of your own.`);
      if (v === 'int32' && side === 'in') { out.minimum ??= -2147483648; out.maximum ??= 2147483647; }
      continue;
    }
    if (k === 'properties') {
      if (!isObj(v)) throw new Error(`${where}.properties is not an object.`);
      const props: Json = {};
      for (const [name, sub] of Object.entries(v)) {
        const d = deref(spec, sub, `${where}.${name}`, r.seen).value;
        if (isObj(d) && ((side === 'in' && d.readOnly === true) || (side === 'out' && d.writeOnly === true))) continue;
        props[name] = convert(spec, sub, `${where}.${name}`, side, r.seen);
      }
      out.properties = props;
      continue;
    }
    if (k === 'items' || k === 'additionalProperties') { out[k] = isObj(v) ? convert(spec, v, `${where}${k === 'items' ? '[]' : '.*'}`, side, r.seen) : v; continue; }
    // ["null", "string"] and ["string", "null"] say the same; schema.ts reads the second.
    out[k] = k === 'type' && Array.isArray(v) && v.length === 2 && v[0] === 'null' ? [v[1], 'null'] : v;
  }
  if (Array.isArray(out.required) && isObj(out.properties)) out.required = (out.required as unknown[]).filter((n) => typeof n === 'string' && Object.hasOwn(out.properties as Json, n));
  if (out.type === undefined && isObj(out.properties)) out.type = 'object';
  if (out.type === 'object' && side === 'in' && out.additionalProperties === undefined) out.additionalProperties = false;
  if (nullable && typeof out.type === 'string') out.type = [out.type, 'null'];
  if (side === 'in') assertCheckable(out, where);
  else {
    const unknown = Object.keys(out).find((k) => ['oneOf', 'anyOf', 'not', 'if', 'then', 'else', 'patternProperties', 'prefixItems', 'dependentSchemas', 'propertyNames'].includes(k));
    if (unknown) throw new Error(`${where} uses ${unknown}, which cannot be checked here. Say checkAnswer: false for this operation to pass its answer on unchecked.`);
  }
  return out;
}

/** Only what the description declares, so an internal field the API happens to return never reaches an agent. */
function pick(s: JsonSchema, v: unknown): unknown {
  if (Array.isArray(v)) return isObj(s.items) ? v.map((x) => pick(s.items as JsonSchema, x)) : v;
  if (!isObj(v) || !isObj(s.properties) || s.additionalProperties === true || isObj(s.additionalProperties)) return v;
  const props = s.properties;
  return Object.fromEntries(Object.entries(v).filter(([k]) => Object.hasOwn(props, k)).map(([k, x]) => [k, pick(props[k] as JsonSchema, x)]));
}

interface Param { name: string; in: 'path' | 'query' | 'header'; required: boolean; schema: JsonSchema }
interface Plan { operationId: string; method: string; path: string; params: Param[]; body: { mode: 'flat' | 'nested'; fields: string[]; required: boolean } | null; input: JsonSchema; answers: Map<string, JsonSchema | null>; risk: Risk; opt: OpenApiOperation<unknown>; security: OperationSecurity }

function plan(spec: Json, operationId: string, method: string, path: string, pathItem: Json, op: Json, opt: OpenApiOperation<unknown>): Plan {
  const where = `operation ${operationId}`;
  const byKey = new Map<string, Json>();
  for (const list of [pathItem.parameters, op.parameters]) for (const p of Array.isArray(list) ? list : []) {
    const d = deref(spec, p, `${where} parameter`).value;
    if (!isObj(d) || typeof d.name !== 'string' || typeof d.in !== 'string') throw new Error(`${where}: a parameter has no name or no "in".`);
    byKey.set(`${d.in}:${d.name}`, d);
  }
  const params: Param[] = [];
  for (const p of byKey.values()) {
    const name = p.name as string;
    if (p.in === 'cookie') throw new Error(`${where}: cookie parameters are not imported (a caller's cookies are never forwarded).`);
    if (p.in !== 'path' && p.in !== 'query' && p.in !== 'header') throw new Error(`${where}: parameter ${name} is in "${String(p.in)}", which is not imported.`);
    if (p.in === 'header' && NEVER_FORWARDED.test(name)) throw new Error(`${where}: header ${name} could carry a credential or change the request, so a caller may never set it. Leave it out of the description, or set it in headers yourself.`);
    if (p.content !== undefined || p.schema === undefined) throw new Error(`${where}: parameter ${name} needs a schema (content is not imported).`);
    const schema = opt.input ? {} : convert(spec, p.schema, `${where}.${name}`, 'in');
    const scalar = (t: unknown) => ['string', 'integer', 'number', 'boolean'].includes(Array.isArray(t) ? String(t[0]) : String(t));
    if (!opt.input && !(scalar(schema.type) || ((p.in === 'query') && schema.type === 'array' && isObj(schema.items) && scalar(schema.items.type)) || Array.isArray(schema.enum))) throw new Error(`${where}: parameter ${name} must be text, a number, true or false${p.in === 'query' ? ', or a list of them' : ''}.`);
    // What is said of the parameter itself is said of this use of it, and goes before what its schema says.
    if (!opt.input && typeof p.description === 'string' && p.description) schema.description = short(p.description, 1000);
    params.push({ name, in: p.in, required: p.in === 'path' || p.required === true, schema });
  }
  for (const m of path.matchAll(/\{([^}]+)\}/g)) if (!params.some((p) => p.in === 'path' && p.name === m[1])) throw new Error(`${where}: {${m[1]}} in ${path} is not a declared path parameter.`);
  for (const p of params) if (p.in === 'path' && !path.includes(`{${p.name}}`)) throw new Error(`${where}: path parameter ${p.name} is not in ${path}.`);

  const properties: Json = Object.fromEntries(params.map((p) => [p.name, p.schema]));
  const required = params.filter((p) => p.required).map((p) => p.name);
  let body: Plan['body'] = null;
  if (op.requestBody !== undefined) {
    const rb = deref(spec, op.requestBody, `${where} requestBody`).value;
    if (!isObj(rb) || !isObj(rb.content)) throw new Error(`${where}: requestBody has no content.`);
    const type = Object.keys(rb.content).find((t) => /^application\/(.+\+)?json$/i.test(t.split(';')[0]!.trim()));
    if (!type) throw new Error(`${where}: only JSON request bodies are imported.`);
    const media = rb.content[type];
    const schema = opt.input || !isObj(media) || media.schema === undefined ? null : convert(spec, media.schema, `${where} body`, 'in');
    const fields = schema && schema.type === 'object' && isObj(schema.properties) ? Object.keys(schema.properties) : [];
    const flat = schema !== null && schema.type === 'object' && isObj(schema.properties) && schema.additionalProperties === false && fields.every((f) => !Object.hasOwn(properties, f));
    if (flat) {
      Object.assign(properties, schema.properties);
      if (rb.required === true) required.push(...((schema.required as string[] | undefined) ?? []));
      body = { mode: 'flat', fields, required: rb.required === true };
    } else {
      if (Object.hasOwn(properties, 'body')) throw new Error(`${where}: a parameter is called body, and the request body cannot go beside it. Give input of your own.`);
      if (schema) properties.body = schema;
      if (rb.required === true) required.push('body');
      body = { mode: 'nested', fields: ['body'], required: rb.required === true };
    }
  }
  let input: JsonSchema = { type: 'object', properties, required, additionalProperties: false };
  if (opt.input) {
    input = { additionalProperties: false, ...opt.input, type: 'object' };
    assertCheckable(input, `${where} input`);
    const allowed = new Set([...params.map((p) => p.name), ...(body?.mode === 'flat' ? body.fields : body ? ['body'] : [])]);
    if (body && opt.input && isObj(opt.input.properties)) {
      // With an input of your own, body fields are the properties that are not parameters.
      const extra = Object.keys(opt.input.properties).filter((k) => !params.some((p) => p.name === k));
      body = { mode: body.mode === 'nested' && extra.length === 1 && extra[0] === 'body' ? 'nested' : 'flat', fields: extra, required: body.required };
      for (const k of extra) allowed.add(k);
    }
    for (const k of Object.keys((input.properties as Json | undefined) ?? {})) if (!allowed.has(k)) throw new Error(`${where} input: ${k} is neither a parameter nor in the request body.`);
  }

  const answers = new Map<string, JsonSchema | null>();
  if (!isObj(op.responses)) throw new Error(`${where} has no responses.`);
  for (const [code, rawResponse] of Object.entries(op.responses)) {
    if (!/^2(\d\d|XX)$/i.test(code)) continue;
    const resp = deref(spec, rawResponse, `${where} response ${code}`).value;
    if (!isObj(resp)) continue;
    const content = isObj(resp.content) ? resp.content : null;
    const jsonType = content ? Object.keys(content).find((t) => /^application\/(.+\+)?json$/i.test(t.split(';')[0]!.trim())) : undefined;
    if (content && Object.keys(content).length && !jsonType) throw new Error(`${where}: response ${code} is not JSON, so it is not imported.`);
    const media = jsonType ? content![jsonType] : undefined;
    answers.set(code.toUpperCase(), opt.checkAnswer === false ? {} : isObj(media) && media.schema !== undefined ? convert(spec, media.schema, `${where} response ${code}`, 'out') : jsonType ? {} : null);
  }
  if (!answers.size) throw new Error(`${where} describes no successful (2xx) response.`);
  const risk = opt.risk ?? (method === 'get' || method === 'head' ? 'read' : 'write');
  return { operationId, method, path, params, body, input, answers, risk, opt, security: securityOf(spec, op) };
}

const accessWords = (a: unknown): string => (typeof a === 'function' ? 'your access function' : Array.isArray(a) ? a.join(' or ') : String(a));
/**
 * An operation your API protects is offered to nobody beyond its own people unless you said so (exposeProtected): finding it is not permission to offer it,
 * and a GET is not public because it is a GET. Your own credential is never used for a caller your API would not let in.
 */
function guardProtected(p: Plan, headers: OpenApiImportOptions['headers']): void {
  const { security: s, opt } = p;
  if (opt.access === undefined || opt.exposeProtected === true || s.state === 'public') return;
  const fixed = isObj(headers) && Object.keys(headers).some((k) => isCredentialHeader(k, s.headers));
  const person = personOnly(opt.access);
  // Nothing declared (often because a gateway enforces it): one fixed credential of yours would answer for every caller.
  if (s.state === 'none') {
    // Signed-in people included: one key of yours for every signed-in customer lets each read what the key can (orders by id, anybody's), and sign-up is
    // usually open (found by the security review of 22 December 2026).
    if (fixed && person) throw new Error(`operation ${p.operationId}: your OpenAPI description declares no security, and headers is one fixed credential of yours for every signed-in person, so each of them could read what your credential can. Give headers as a function, (context) => …, that sends the signed-in person's own credential (context.user), or say exposeProtected: true for it (your decision).`);
    if (fixed && !person) throw new Error(`operation ${p.operationId}: your OpenAPI description declares no security, and headers sends your own credential for everybody. Say exposeProtected: true if callers with access ${accessWords(opt.access)} may use your credential for this operation, or give it access 'signed-in' with headers as a function that sends that person's own credential (context.user).`);
    return;
  }
  const where = `operation ${p.operationId}: your OpenAPI description says it ${s.text}`;
  const decide = `or, if callers with access ${accessWords(opt.access)} may see what your API protects, say exposeProtected: true for it (your decision).`;
  if (person && fixed) throw new Error(`${where}, and headers is one fixed credential for everybody. Give headers as a function, (context) => …, that sends the signed-in person's own credential (context.user), ${decide}`);
  if (s.state === 'required' && !person) throw new Error(`${where}, so it is not offered to ${accessWords(opt.access)}. Offer it as access 'signed-in' with headers as a function that sends that person's own credential (context.user), ${decide}`);
}

export function fromOpenAPI<U = unknown>(spec: unknown, o: OpenApiImportOptions<U>): ImportedApi<U> {
  if (!isObj(spec) || typeof spec.openapi !== 'string' || !/^3\.[01]\./.test(spec.openapi) || !isObj(spec.paths)) throw new Error('This is not an OpenAPI 3.0 or 3.1 description (an object with openapi and paths). Swagger 2.0 can be converted first.');
  if (!isObj(o?.operations) || Object.keys(o.operations).length === 0) throw new Error('Name the operations to import: operations: { getRoomPrice: { access: \'public\' } }. Nothing else is imported.');
  const base = new URL(o.baseUrl);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && (/^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost|.+\.internal)$/.test(base.hostname) || o.handler))) throw new Error('baseUrl must be https (or http on localhost or 127.0.0.1): your credential is sent there.');
  if (base.search || base.hash || base.username || base.password) throw new Error('baseUrl is an origin and an optional path, nothing more.');
  const root = base.href.replace(/\/+$/, '');
  const timeout = o.timeoutMs ?? 10_000;
  if (!(timeout > 0)) throw new Error('timeoutMs is a number above 0.');
  const idHeader = o.idempotencyHeader === undefined ? 'Idempotency-Key' : o.idempotencyHeader;
  if (idHeader !== false && !/^[A-Za-z0-9-]{1,60}$/.test(idHeader)) throw new Error('idempotencyHeader is a header name, or false.');
  // An API in this process may never look at the signal: the time limit holds for it too.
  const send: (url: string, init: RequestInit) => Promise<Response> = o.handler
    ? (url, init) => new Promise<Response>((resolve, reject) => { const signal = init.signal!; signal.addEventListener('abort', () => reject(signal.reason), { once: true }); Promise.resolve().then(() => o.handler!(new Request(url, init))).then(resolve, reject); })
    : (url, init) => (o.fetch ?? fetch)(url, init);

  const found = new Map<string, { method: string; path: string; item: Json; op: Json }>();
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!isObj(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op) || typeof op.operationId !== 'string') continue;
      if (found.has(op.operationId) && Object.hasOwn(o.operations, op.operationId)) throw new Error(`operationId ${op.operationId} appears twice in the description.`);
      found.set(op.operationId, { method, path, item, op });
    }
  }
  const plans = new Map<string, Plan>();
  for (const [operationId, opt] of Object.entries(o.operations)) {
    const f = found.get(operationId);
    if (!f) throw new Error(`operations.${operationId} is not in the description. Nothing was imported.`);
    const p = plan(spec, operationId, f.method, f.path, f.item, f.op, (opt ?? {}) as OpenApiOperation<unknown>);
    guardProtected(p, o.headers);
    plans.set(operationId, p);
  }

  /** One request to your API. Answers what it said, or throws: NotDone when it is certain nothing happened, any other error when that is not certain. */
  async function perform(p: Plan, input: Json, idempotencyKey: string | null, context: RunContext<unknown> | null): Promise<unknown> {
    const where = `${p.operationId}`;
    let path = p.path;
    const query = new URLSearchParams();
    const headers: Record<string, string> = { accept: 'application/json' };
    for (const prm of p.params) {
      const v = input[prm.name];
      if (v === undefined || v === null) continue;
      if (prm.in === 'path') {
        const text = String(v);
        if (text === '' || text === '.' || text === '..') throw new NotDone(`${prm.name} is not a value this accepts. Nothing new was done by this call.`);
        path = path.split(`{${prm.name}}`).join(encodeURIComponent(text));
      } else if (prm.in === 'query') for (const x of Array.isArray(v) ? v : [v]) query.append(prm.name, String(x));
      else if (/[\r\n]/.test(String(v))) throw new NotDone(`${prm.name} is not a value this accepts. Nothing new was done by this call.`);
      else headers[prm.name.toLowerCase()] = String(v);
    }
    let body: string | undefined;
    if (p.body) {
      const content = p.body.mode === 'nested' ? input.body : Object.fromEntries(p.body.fields.filter((f) => input[f] !== undefined).map((f) => [f, input[f]]));
      if (content !== undefined && !(p.body.mode === 'flat' && !p.body.required && Object.keys(content as Json).length === 0)) { body = JSON.stringify(content); headers['content-type'] = 'application/json'; }
    }
    if (p.risk !== 'read' && idHeader !== false && idempotencyKey) headers[idHeader.toLowerCase()] = idempotencyKey;
    const own = typeof o.headers === 'function' ? await o.headers(context) : o.headers ?? {};
    // Nobody borrows your credential for what your API protects: a caller who is not a person, or anybody when headers is one fixed credential for all
    // (request() is your own code: context null).
    const borrowed = context !== null && p.opt.exposeProtected !== true && (context.user == null || typeof o.headers !== 'function');
    // Such a call is sent as an anonymous request, and your API decides, as it does for an anonymous visitor. Where the description declares nothing,
    // the same for a caller who is not a person: your credential is not theirs unless you said so.
    // An operation without access is offered to nobody: only your own code (define()'s function) runs it, so your credential goes with it.
    const guarded = p.opt.access !== undefined && ((borrowed && (p.security.state === 'required' || p.security.state === 'optional'))
      || (p.security.state === 'none' && context !== null && context.user == null && p.opt.exposeProtected !== true));
    for (const [k, v] of Object.entries(own)) {
      if (guarded && isCredentialHeader(k, p.security.headers)) continue;
      headers[k.toLowerCase()] = v;
    }
    const url = new URL(`${root}${path}${query.size ? `?${query}` : ''}`);
    // The request stays where your credential is meant to go.
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname.replace(/\/+$/, ''))) throw new NotDone('This request would leave the business\'s own API. Nothing new was done by this call.');
    const r = await send(url.href, { method: p.method.toUpperCase(), headers, ...(body !== undefined ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(timeout) });
    const text = await (async () => {
      const reader = r.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const x = await reader?.read();
        if (!x || x.done) break;
        size += x.value.byteLength;
        if (size > MOST_ANSWER) { void reader!.cancel().catch(() => undefined); throw new Error(`${where}: the answer is larger than 1 MB.`); }
        chunks.push(x.value);
      }
      return Buffer.concat(chunks).toString('utf8');
    })();
    if (r.status >= 200 && r.status < 300) {
      // has(), not ??: null means the description lists this answer without a body, which ?? would wrongly treat as not listed.
      const schema = p.answers.has(String(r.status)) ? p.answers.get(String(r.status)) : p.answers.get('2XX');
      if (schema === undefined) throw new Error(`${where}: your API answered ${r.status}, which its description does not list.`);
      if (schema === null) {
        if (!text.trim()) return null;
        // The description lists this answer without saying what is in it (common: `200: { description: 'OK' }`). Where the description says anybody
        // may call the operation, the answer is what your API already gives anybody: it is passed on as it is. Where your API protects it, an
        // undescribed answer is never passed on (unknown fields could be private): describe it, or say checkAnswer: false (your decision).
        const open = p.security.state === 'none' || p.security.state === 'public';
        if (!open) throw new Error(`${where}: your API answered with a body its description does not describe, and the operation is protected, so the answer is not passed on. Describe response ${r.status} (content: application/json with a schema) in your OpenAPI, or set checkAnswer: false for it.`);
        if (!/^application\/(.+\+)?json\b/i.test(r.headers.get('content-type') ?? '')) throw new Error(`${where}: your API did not answer with JSON.`);
        try { return JSON.parse(text) as unknown; } catch { throw new Error(`${where}: your API's answer is not valid JSON.`); }
      }
      if (!/^application\/(.+\+)?json\b/i.test(r.headers.get('content-type') ?? '')) throw new Error(`${where}: your API did not answer with JSON.`);
      let value: unknown;
      try { value = JSON.parse(text); } catch { throw new Error(`${where}: your API's answer is not valid JSON.`); }
      if (p.opt.checkAnswer === false) return value;
      const kept = pick(schema, value);
      const problems: Problem[] = problemsOf(schema, kept);
      if (problems.length) throw new Error(`${where}: the answer does not match the description: ${problems.slice(0, 3).map((x) => `${x.path} ${x.message}`).join('; ')}.`);
      return kept;
    }
    // Said no, and so nothing happened: the request can be tried again. A conflict is taken as that too (taken, sold out), except where it may mean "still busy".
    if (r.status >= 400 && r.status < 500 && ![408, 425, 429].includes(r.status)) throw new NotDone(r.status === 404 ? 'Not found. Nothing new was done by this call.' : r.status === 409 ? 'The business\'s system says this is no longer possible (taken or changed). Nothing new was done by this call.' : 'The business\'s system did not accept this. Nothing new was done by this call.');
    throw new Error(`${where}: your API answered ${r.status}.`);
  }

  const definitions = [...plans.values()].map((p): ActionDefinition<Json, unknown, U> => {
    const opt = p.opt as OpenApiOperation<U>;
    const op = found.get(p.operationId)!.op;
    const said = [op.summary, op.description].filter((x): x is string => typeof x === 'string' && x.trim() !== '').join(' ').trim();
    const description = opt.description ?? (said ? said.slice(0, 1000) : '');
    if (!description) throw new Error(`operation ${p.operationId} has no summary or description: give one (it is how an agent knows when to use it).`);
    const ref = opt.reference;
    return {
      name: opt.name ?? snake(p.operationId),
      ...(typeof (opt.title ?? op.summary) === 'string' ? { title: String(opt.title ?? op.summary).slice(0, 120) } : {}),
      description,
      risk: p.risk,
      ...(opt.access !== undefined ? { access: opt.access } : {}),
      input: p.input,
      ...(opt.terms ? { terms: opt.terms } : {}),
      ...(opt.find ? { find: opt.find } : {}),
      ...(opt.rule ? { rule: opt.rule } : {}),
      ...(opt.untrusted !== undefined ? { untrusted: opt.untrusted } : {}),
      ...(opt.offer ? { offer: opt.offer } : {}),
      run: async (input, ctx) => {
        const answer = await perform(p, input, ctx.idempotencyKey, ctx as RunContext<unknown>);
        const reference = typeof ref === 'function' ? ref(answer) : typeof ref === 'string' && isObj(answer) && (typeof answer[ref] === 'string' || typeof answer[ref] === 'number') ? String(answer[ref]) : undefined;
        return { ...(reference !== undefined ? { reference } : {}), result: answer };
      },
    };
  });

  return {
    definitions,
    async request(operationId, input) {
      const p = plans.get(operationId);
      if (!p) throw new Error(`${operationId} was not named in operations.`);
      if (p.risk !== 'read') throw new Error(`${operationId} changes something: call it through actions, so that it is carried out once and under the owner's rules.`);
      const problems = problemsOf(p.input, input ?? {});
      if (problems.length) throw new Error(`${operationId}: ${problems.map((x) => `${x.path} ${x.message}`).join('; ')}.`);
      return perform(p, input ?? {}, null, null);
    },
  };
}
