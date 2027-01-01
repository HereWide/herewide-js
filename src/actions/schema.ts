/**
 * What an action accepts, checked the same way for every caller. An input is described once: a schema from a library that follows Standard Schema with JSON
 * Schema output (Zod 4.2 and later and others), or plain JSON Schema. Plain JSON Schema is checked here by a deliberately small set of keywords; a keyword this
 * cannot check is refused when the action is defined, never ignored when a request comes in. No dependencies.
 */
export type JsonSchema = Record<string, unknown>;
export interface StandardSchema<I = unknown, O = I> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => { readonly value: O; readonly issues?: undefined } | { readonly issues: ReadonlyArray<{ readonly message: string; readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> }> } | Promise<{ readonly value: O; readonly issues?: undefined } | { readonly issues: ReadonlyArray<{ readonly message: string; readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> }> }>;
    readonly jsonSchema?: { readonly input: (options: { target: string }) => Record<string, unknown> };
    readonly types?: { readonly input: I; readonly output: O };
  };
}
export interface Problem { path: string; message: string }
export type Checked = { ok: true; value: Record<string, unknown> } | { ok: false; problems: Problem[] };
export interface InputShape { json: JsonSchema; check(value: unknown): Promise<Checked> }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KNOWN = new Set(['type', 'description', 'title', 'default', 'examples', 'example', 'deprecated', '$comment', '$schema', '$id', 'enum', 'const', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern', 'format', 'items', 'minItems', 'maxItems', 'uniqueItems', 'properties', 'required', 'additionalProperties']);
/** The same as [...text].length (a letter outside the basic plane is one), without a list of letters per request. */
const letters = (v: string): number => { let n = v.length; for (let i = 0; i < v.length - 1; i += 1) { const c = v.charCodeAt(i); if (c >= 0xd800 && c <= 0xdbff) { const d = v.charCodeAt(i + 1); if (d >= 0xdc00 && d <= 0xdfff) { n -= 1; i += 1; } } } return n; };
/** Patterns are the action's own, fixed when it is defined: compiled once, kept. Bounded, as an action can also be defined from a description read at run time. */
const patterns = new Map<string, RegExp>();
const pattern = (source: string): RegExp => { let r = patterns.get(source); if (!r) { r = new RegExp(source, 'u'); if (patterns.size >= 500) patterns.clear(); patterns.set(source, r); } return r; };
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const NUMBERS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'], COUNTS = ['minLength', 'maxLength', 'minItems', 'maxItems'];
const day = (v: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
const FORMATS: Record<string, (v: string) => boolean> = {
  date: day,
  'date-time': (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(v) && day(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)),
  email: (v) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  uuid: (v) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v),
  uri: (v) => { try { return /^https?:$/.test(new URL(v).protocol); } catch { return false; } },
};

/** Refuses a schema with anything in it this could not check. Called when the action is defined. */
export function assertCheckable(s: unknown, at = 'input'): asserts s is JsonSchema {
  if (!isObj(s)) throw new Error(`${at} is not a JSON Schema object.`);
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`${at} uses "${k}", which is not checked here. Use a schema library (such as Zod), or describe it with: ${[...KNOWN].slice(10).join(', ')}.`);
  // A limit written as text would be skipped when a request comes in.
  for (const k of NUMBERS) if (k in s && (typeof s[k] !== 'number' || !Number.isFinite(s[k]) || (k === 'multipleOf' && s[k] <= 0))) throw new Error(`${at}.${k} must be a number.`);
  for (const k of COUNTS) if (k in s && (!Number.isInteger(s[k]) || (s[k] as number) < 0)) throw new Error(`${at}.${k} must be a whole number.`);
  if ('enum' in s && (!Array.isArray(s.enum) || s.enum.length === 0)) throw new Error(`${at}.enum must be a list.`);
  if ('required' in s && (!Array.isArray(s.required) || !s.required.every((x) => typeof x === 'string'))) throw new Error(`${at}.required must be a list of names.`);
  for (const k of ['pattern', 'format']) if (k in s && typeof s[k] !== 'string') throw new Error(`${at}.${k} must be text.`);
  if ('uniqueItems' in s && typeof s.uniqueItems !== 'boolean') throw new Error(`${at}.uniqueItems must be true or false.`);
  if ('additionalProperties' in s && typeof s.additionalProperties !== 'boolean' && !isObj(s.additionalProperties)) throw new Error(`${at}.additionalProperties must be true, false or a schema.`);
  // One type, or one type or null (["string", "null"], as JSON Schema and OpenAPI 3.1 say "may be null").
  const type = Array.isArray(s.type) && s.type.length === 2 && s.type[1] === 'null' && s.type[0] !== 'null' ? s.type[0] : s.type;
  if (type !== undefined && (typeof type !== 'string' || !TYPES.has(type))) throw new Error(`${at}.type is one of ${[...TYPES].join(', ')}, or one of them and "null".`);
  if (type === undefined && !('enum' in s) && !('const' in s)) throw new Error(`${at} needs a type.`);
  if (typeof s.format === 'string' && !FORMATS[s.format]) throw new Error(`${at}.format is one of ${Object.keys(FORMATS).join(', ')}.`);
  if (typeof s.pattern === 'string') new RegExp(s.pattern, 'u');
  if (s.properties !== undefined) { if (!isObj(s.properties)) throw new Error(`${at}.properties is an object.`); for (const [k, v] of Object.entries(s.properties)) assertCheckable(v, `${at}.${k}`); }
  if (isObj(s.additionalProperties)) assertCheckable(s.additionalProperties, `${at}.*`);
  if (s.items !== undefined) assertCheckable(s.items, `${at}[]`);
}

/** The problems of one value. Pure. */
export function problemsOf(s: JsonSchema, v: unknown, path = ''): Problem[] {
  const bad = (message: string): Problem[] => [{ path: path || 'input', message }];
  if ('const' in s && JSON.stringify(v) !== JSON.stringify(s.const)) return bad(`must be ${JSON.stringify(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.some((x) => (typeof x === 'string' && typeof v === 'string' ? x === v : JSON.stringify(x) === JSON.stringify(v)))) return bad(`must be one of ${s.enum.map(String).join(', ')}`);
  const n = (k: string) => (typeof s[k] === 'number' ? (s[k] as number) : null);
  if (Array.isArray(s.type)) return v === null ? [] : problemsOf({ ...s, type: s.type[0] }, v, path);
  switch (s.type) {
    case undefined: return [];
    case 'null': return v === null ? [] : bad('must be null');
    case 'boolean': return typeof v === 'boolean' ? [] : bad('must be true or false');
    case 'integer':
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v) || (s.type === 'integer' && !Number.isInteger(v))) return bad(s.type === 'integer' ? 'must be a whole number' : 'must be a number');
      if (n('minimum') !== null && v < n('minimum')!) return bad(`must be ${n('minimum')} or more`);
      if (n('maximum') !== null && v > n('maximum')!) return bad(`must be ${n('maximum')} or less`);
      if (n('exclusiveMinimum') !== null && v <= n('exclusiveMinimum')!) return bad(`must be more than ${n('exclusiveMinimum')}`);
      if (n('exclusiveMaximum') !== null && v >= n('exclusiveMaximum')!) return bad(`must be less than ${n('exclusiveMaximum')}`);
      if (n('multipleOf') !== null && Math.abs(v / n('multipleOf')! - Math.round(v / n('multipleOf')!)) > 1e-9) return bad(`must be a multiple of ${n('multipleOf')}`);
      return [];
    }
    case 'string': {
      if (typeof v !== 'string') return bad('must be text');
      const size = letters(v);
      if (n('minLength') !== null && size < n('minLength')!) return bad(size === 0 ? 'is required' : `must have at least ${n('minLength')} characters`);
      // Never without an end: a caller cannot make the server hold more than this.
      const most = n('maxLength') ?? 10_000;
      if (size > most) return bad(`must have at most ${most} characters`);
      if (typeof s.pattern === 'string' && !pattern(s.pattern).test(v)) return bad(`must match ${s.pattern}`);
      if (typeof s.format === 'string' && !FORMATS[s.format]!(v)) return bad(`must be a valid ${s.format}`);
      return [];
    }
    case 'array': {
      if (!Array.isArray(v)) return bad('must be a list');
      if (n('minItems') !== null && v.length < n('minItems')!) return bad(`must have at least ${n('minItems')} entries`);
      const most = n('maxItems') ?? 1000;
      if (v.length > most) return bad(`must have at most ${most} entries`);
      if (s.uniqueItems === true && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) return bad('must not repeat an entry');
      return isObj(s.items) ? v.flatMap((x, i) => problemsOf(s.items as JsonSchema, x, `${path}[${i}]`)) : [];
    }
    default: {
      if (!isObj(v)) return bad('must be an object');
      const props = isObj(s.properties) ? s.properties : {};
      const out: Problem[] = [];
      const name = (k: string) => (path ? `${path}.${k}` : k);
      for (const k of Array.isArray(s.required) ? (s.required as string[]) : []) if (!Object.hasOwn(v, k) || v[k] === undefined) out.push({ path: name(k), message: 'is required' });
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) continue;
        if (Object.hasOwn(props, k)) out.push(...problemsOf(props[k] as JsonSchema, x, name(k)));
        else if (isObj(s.additionalProperties)) out.push(...problemsOf(s.additionalProperties, x, name(k)));
        else if (s.additionalProperties !== true) out.push({ path: name(k).slice(0, 100), message: 'is not something this accepts' });
      }
      return out;
    }
  }
}

/** One shape from either kind of description. Throws when the action is defined, never when it is called. */
export function inputShape(input: StandardSchema | JsonSchema): InputShape {
  const std = (input as StandardSchema)['~standard'];
  if (std) {
    const toJson = std.jsonSchema?.input;
    if (!toJson) throw new Error(`This ${std.vendor} schema cannot describe itself as JSON Schema. Use a version that can (Zod 4.2 or later), or give plain JSON Schema.`);
    const { $schema: _s, ...json } = toJson({ target: 'draft-2020-12' });
    if (json.type !== 'object') throw new Error('An action takes an object, such as z.object({ … }).');
    return {
      json,
      async check(value) {
        const r = await std.validate(value ?? {});
        if (!r.issues) return { ok: true, value: r.value as Record<string, unknown> };
        return { ok: false, problems: r.issues.slice(0, 20).map((i) => ({ path: (i.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.') || 'input', message: i.message })) };
      },
    };
  }
  // { cabin: { type: 'string' } } is short for an object whose properties are all required unless they have a default or say optional.
  const whole = isObj(input) && (input.type === 'object' || 'properties' in input) ? { type: 'object', additionalProperties: false, ...input } : { type: 'object', properties: input, required: Object.keys(input), additionalProperties: false };
  assertCheckable(whole);
  defaultsFit(whole, 'input');
  return { json: whole, check: async (value) => { const p = problemsOf(whole, value ?? {}); return p.length ? { ok: false, problems: p.slice(0, 20) } : { ok: true, value: filled(whole, value === undefined || value === null ? {} : value) as Record<string, unknown> }; } };
}

/** A declared default stands in for a field that was left out, as it does with a Zod schema: leaving it out and writing it out are then one request, not two,
 *  and your code is given the value either way. In objects, in the items of a list, and in a default that is itself put in. Only where the schema says
 *  `default`; nothing else is changed. */
function filled(schema: unknown, value: unknown): unknown {
  if (!isObj(schema)) return value;
  if (Array.isArray(value)) {
    if (!isObj(schema.items)) return value;
    let list: unknown[] | null = null;
    value.forEach((v, n) => { const f = filled(schema.items, v); if (f !== v) { list ??= [...value]; list[n] = f; } });
    return list ?? value;
  }
  if (!isObj(schema.properties) || !isObj(value)) return value;
  let out: Record<string, unknown> | null = null;
  for (const [k, s] of Object.entries(schema.properties)) {
    if (!isObj(s)) continue;
    const had = Object.hasOwn(value, k) && value[k] !== undefined;
    const v = had ? filled(s, value[k]) : 'default' in s ? filled(s, JSON.parse(JSON.stringify(s.default ?? null)) as unknown) : undefined;
    if (had ? v !== value[k] : v !== undefined) { out ??= { ...value }; out[k] = v; }
  }
  return out ?? value;
}
/** A default must fit its own schema: your code would be given it unchecked. Said when the action is defined, not when a customer's request comes in. */
function defaultsFit(s: unknown, at: string): void {
  if (!isObj(s)) return;
  if ('default' in s) { const p = problemsOf(s as JsonSchema, s.default); if (p.length) throw new Error(`${at}: its default does not fit its own schema (${p[0]!.message}).`); }
  if (isObj(s.properties)) for (const [k, v] of Object.entries(s.properties)) defaultsFit(v, `${at}.${k}`);
  if (isObj(s.items)) defaultsFit(s.items, `${at}[]`);
}
