/**
 * What an existing application already offers, read from its files only: the server framework, TypeScript or JavaScript, the package manager, OpenAPI
 * descriptions, and the route handlers it already has (Next.js route files and API routes, Express, Fastify, Hono and Koa routers), each with its method
 * and path. Nothing is executed, imported, sent or offered: `herewide actions init` turns this into a proposal the developer reviews.
 *
 * Every route is classified: a read (GET or HEAD), a change (anything else) or unknown (a handler for every method). A route whose path or file looks
 * sensitive (admin, sign-in, passwords, payments, refunds, deletion, users, exports, webhooks …) is never suggested for public use, and neither is one
 * that cannot be shown to be public: a handler that reads who is signed in, route middleware, a router mounted behind sign-in, anything after
 * app.use(authenticate), and Next.js middleware.ts (or proxy.ts) that checks sign-in for the paths its matcher covers.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { dirname, join, relative, resolve } from 'node:path';
import { detectProject } from './detect';
import { reader } from './discover-reach';
import { asYours } from './own-lines';

/** Frameworks that bundle their server code and serve a file by its place in the project. */
export type FileKind = 'next-app' | 'next-pages' | 'sveltekit' | 'nuxt' | 'astro';
export const isFileKind = (k: string | undefined | null): k is FileKind => !!k && ['next-app', 'next-pages', 'sveltekit', 'nuxt', 'astro'].includes(k);
export type ServerKind = FileKind | 'express' | 'fastify' | 'hono' | 'koa' | 'node';
export interface DiscoveredRoute {
  /** GET, POST …, or ANY for one handler of every method. */
  method: string;
  /** OpenAPI form: /api/products/{id}. */
  path: string;
  file: string;
  line: number;
  kind: 'read' | 'change' | 'unknown';
  /** Why it is never suggested for public use; empty when nothing looks sensitive. */
  sensitive: string[];
  /** A read whose own code plainly answers a page, and no JSON. */
  page?: true;
  /** A read whose own code neither plainly answers a page nor plainly JSON alone. */
  unseen?: true;
  /** The comment just above the handler, as a starting description. */
  comment?: string;
  /** Set when the path is not certain (a router mounted where it could not be followed). */
  note?: string;
  /** Names the handler reads from the query string and from a JSON body, as far as its code shows them. */
  query?: string[];
  body?: string[];
  /** Names it reads from a form (request.formData()), and whether it reads its body as JSON by itself (request.json()). */
  form?: string[];
  json?: true;
}
export interface OpenApiFile { file: string; format: 'json' | 'yaml'; operations: number; error?: string }
export interface Mount { kind: ServerKind; file: string; line: number; ident: string; module: 'esm' | 'cjs' }
export interface Discovery {
  server: { kind: ServerKind; name: string } | null;
  typescript: boolean;
  packageManager: string | null;
  /** The project's own modules are ES modules (type: module). */
  esm: boolean;
  nextAppDir: string | null;
  openapi: OpenApiFile[];
  routes: DiscoveredRoute[];
  skipped: Array<{ file: string; line: number; why: string }>;
  /** Your own routes at /api/actions or below it, where HereWide would answer instead of them. */
  taken: Array<{ path: string; file: string; line: number }>;
  /** Where one line serves the actions, when there is exactly one such place. */
  mount: Mount | null;
}

const NAMES: Record<ServerKind, string> = { 'next-app': 'Next.js (App Router)', 'next-pages': 'Next.js (Pages Router)', sveltekit: 'SvelteKit', nuxt: 'Nuxt', astro: 'Astro', express: 'Express', fastify: 'Fastify', hono: 'Hono', koa: 'Koa', node: 'Node.js (node:http)' };
const SKIP = /^(node_modules|dist|build|out|coverage|vendor|\.next|\.nuxt|\.output|\.svelte-kit|\.vercel|\.turbo|\.git|\.herewide|test|tests|__tests__|e2e|fixtures|__mocks__)$/i;
const CODE = /\.(?:[cm]?[jt]sx?)$/i;
const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** Words that make a route sensitive, whole words of its path and file (camelCase and dashes split). */
const SENSITIVE: Array<[RegExp, string]> = [
  [/^(admins?|administrators?|administration|superadmin|staff|internal|debug|ops|operators?|backoffice|superuser|sudo)$/, 'admin'],
  [/^(auth|authenticate|authorize|login|logout|sign|signin|signup|sessions?|tokens?|oauth|sso|callback|verify|verification|otp|2fa|mfa|register)$/, 'sign-in'],
  [/^(passwords?|passwd|reset|secrets?|credentials?|keys?|apikeys?)$/, 'password or key'],
  [/^(pay|payments?|checkout|charges?|billing|invoices?|stripe|cards?|payouts?|wallets?|subscriptions?)$/, 'payment'],
  [/^(refunds?|chargebacks?|cancel|cancellations?)$/, 'refund'],
  [/^(delete|remove|destroy|purge|wipe)$/, 'delete'],
  [/^(users?|accounts?|profiles?|customers?|members?|me|people|persons?|addresses|orders?|bookings?|reservations?|messages?|inbox)$/, 'personal data'],
  [/^(exports?|downloads?|backups?|dump|reports?)$/, 'export'],
  [/^(webhooks?|hooks?|cron|jobs?|queues?|tasks?|workers?)$/, 'webhook'],
  [/^(uploads?|imports?|files?)$/, 'upload'],
];
/**
 * A handler that reads who is signed in answers for one person: never suggested for everybody (in a real integration, reads behind a bearer
 * token were proposed as public). Plain words of the code, no guessing beyond them.
 */
const SIGN_IN = /\blocals\.(?:user|session|auth)\b|\b(authorization|bearer|getServerSession|getSession|getUser|getUserSession|requireUserSession|currentUser|requireUser|requireAuth|requireSession|requireLogin|requireAdmin|verifyToken|verifyJwt|verifyIdToken|getToken|getAuth|withAuth|withApiAuthRequired|withPageAuthRequired|authenticate|authenticated|isAuthenticated|ensureAuthenticated|ensureLoggedIn|isLoggedIn|loginRequired|authMiddleware|authGuard|authorize|clerkMiddleware|bearerAuth|basicAuth|protect)\b|jwt\.verify|\bjwt\s*\(|\bauth\(\)|\bauth\.protect\b|\bcookies\(\)|\b(req|request|ctx\.request)\.(user|session|auth)\b|\bctx\.state\.user\b|res\.locals\.user|session\.user|\.auth\.getUser\b/i;
export const SIGNED_IN = 'reads who is signed in';
export const readsSignIn = (handler: string): string[] => (SIGN_IN.test(handler) ? [SIGNED_IN] : []);
/** Sign-in middleware in front of a route: app.use(requireAuth), router.use('/account', auth, accountRouter), Next.js middleware.ts. */
export const behindSignIn = (where: string) => `behind sign-in middleware (${where})`;
/** A reason that says the route answers for whoever is signed in: what the API protects, never offered to everybody. */
export const isSignInReason = (s: string): boolean => s === SIGNED_IN || s.startsWith('behind sign-in middleware');

/** Addresses for staff wherever the word stands, and the ones that are only when the website itself begins with them: "/owner", not "/pets/owner". */
const STAFF_PATH = /(?:^|\/)(?:admin|administrator|administration|staff|internal|backoffice|back-office|ops|cms|superuser|moderation)(?:\/|$)|^\/(?:owner|manager|management)(?:\/|$)|^\/(?:owner|business|shop|store|company)[-/]dashboard(?:\/|$)/i;
/** "/manage" is the business's, unless it says that it is the customer's own thing that is managed. */
const MANAGE_PATH = /^\/manage(?:\/(?!(?:my|your|account|profile|preferences|cookies?|(?:booking|reservation|appointment|order|subscription|membership|hire|rental|ticket|notification|consent)s?)(?:\/|$)|\{)|$)/i;
/** For machines: health checks, metrics, what other services call, and files. Only at the top: "/account/webhooks" is a customer's page. */
const TECHNICAL_PATH = /^\/(?:health|healthz|health-?check|livez|readyz|liveness|readiness|metrics|ping|heartbeat|webhooks?|hooks|cron|_next|static)(?:\/|$)|^\/[^{}]*\.(?:css|m?js|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|txt|xml|webmanifest)$/i;
/** Why an address is nobody's page to open as a customer, by what it says; null where it says nothing of the kind. */
export function notForCustomers(path: string): { kind: 'staff' | 'technical'; why: string } | null {
  if (/^\/api(?:\/v\d+)?\/?$/i.test(path)) return { kind: 'technical', why: 'the start of your API, not a page' };
  const at = path.replace(/^\/api(?:\/v\d+)?(?=\/)/i, '');
  if (STAFF_PATH.test(at) || MANAGE_PATH.test(at)) return { kind: 'staff', why: 'its address is one for your staff' };
  return TECHNICAL_PATH.test(at) ? { kind: 'technical', why: 'a technical address, not a page' } : null;
}

export const sensitiveWords = (method: string, path: string, file: string): string[] => {
  const words = `${path} ${file.replace(/\.[^.]+$/, '')}`.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const found = new Set<string>();
  for (const w of words) for (const [re, label] of SENSITIVE) if (re.test(w)) found.add(label);
  if (method === 'DELETE') found.add('delete');
  const not = notForCustomers(path);
  if (not) found.add(not.kind === 'staff' ? 'admin' : 'technical address');
  return [...found];
};
/** What a handler reads, from its own code: searchParams.get('q'), req.query.q, const { a, b } = req.body, (await request.json()).a … */
export function fieldsIn(code: string): { query?: string[]; body?: string[]; form?: string[]; json?: true } {
  const query = new Set<string>();
  const body = new Set<string>();
  const names = (list: string) => list.split(',').map((x) => x.split(/[:=]/)[0]!.trim()).filter((x) => /^[A-Za-z_]\w*$/.test(x));
  for (const m of code.matchAll(/searchParams\.get(?:All)?\(\s*['"]([\w-]+)['"]|\b(?:req|request|ctx)\.query\.([A-Za-z_]\w*)|\bquery\[\s*['"]([\w-]+)['"]\s*\]|\.req\.query\(\s*['"]([\w-]+)['"]\s*\)/g)) query.add((m[1] ?? m[2] ?? m[3] ?? m[4])!);
  // const params = new URL(request.url).searchParams; params.get('q')   (also request.nextUrl.searchParams)
  for (const v of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*[^;\n]*\bsearchParams\b(?!\s*\.\s*get)/g)) {
    for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${v[1]!.replace(/\$/g, '\\$')}\\.(?:get|getAll|has)\\(\\s*['"]([\\w-]+)['"]`, 'g'))) query.add(m[1]!);
  }
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:req|request|ctx)\.query\b/g)) for (const n of names(m[1]!)) query.add(n);
  for (const m of code.matchAll(/\b(?:req|request|ctx\.request)\.body\.([A-Za-z_]\w*)/g)) body.add(m[1]!);
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:req|request|ctx\.request|c\.req)\.(?:body\b|json\(\))/g)) for (const n of names(m[1]!)) body.add(n);
  for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(?:await\s+)?(?:req|request|ctx\.request|c\.req)\.(?:body\b|json\(\))/g)) {
    for (const f of code.matchAll(new RegExp(`\\b${m[1]}\\.([A-Za-z_]\\w*)`, 'g'))) body.add(f[1]!);
    for (const f of code.matchAll(new RegExp(`(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*${m[1]}\\b`, 'g'))) for (const n of names(f[1]!)) body.add(n);
  }
  for (const x of ['json', 'then', 'length', 'toString']) body.delete(x);
  const form = new Set<string>();
  for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*await\s+(?:req|request|c\.req)\.(?:formData|parseBody)\(\)/g)) for (const f of code.matchAll(new RegExp(`(?<![\\w$.])${m[1]}\\.(?:get|getAll|has)\\(\\s*['"]([\\w.-]+)['"]`, 'g'))) form.add(f[1]!);
  return { ...(query.size ? { query: [...query] } : {}), ...(body.size ? { body: [...body] } : {}), ...(form.size ? { form: [...form] } : {}), ...(/\b(?:req|request|ctx\.request|c\.req)\.json\(\s*\)/.test(code) ? { json: true as const } : {}) };
}
const escapedName = (n: string): string => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** What a name in this file is brought in from: the project's own file, and its name there (null: the whole of it). fileOf: discover-reach.ts. */
export function broughtIn(fileOf: (spec: string, from: string) => string | null, file: string, code: string, name: string): { file: string; name: string | null } | null {
  for (const m of code.matchAll(/\bimport\s+(?!type\b)([^'"();]*?)\s*\bfrom\s*['"]([^'"]+)['"]|\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const said = m[1] ?? m[3]!, at = fileOf(m[2] ?? m[4]!, file); if (!at) continue;
    for (const n of (/\{([^}]*)\}/.exec(said)?.[1] ?? '').split(',')) { const x = /^\s*([\w$]+)(?:\s*(?:\bas\b|:)\s*([\w$]+))?\s*$/.exec(n); if (x && (x[2] ?? x[1]) === name) return { file: at, name: x[1]! }; }
    if (new RegExp(String.raw`^\s*(?:\*\s*as\s+)?${escapedName(name)}\s*(?:,|$)`).test(said)) return { file: at, name: null };
  }
  return null;
}
const BODY = String.raw`(?:req|request|ctx\.request|c\.req)\.(?:body\b(?!\s*\.)|json\(\s*\))`;
/** The parameters of a function and what it does, where a file writes it out plainly. */
function functionIn(code: string, name: string): { params: string[]; body: string } | null {
  const n = escapedName(name);
  const m = new RegExp(String.raw`(?:\bfunction\s+${n}\s*(?:<[^>()]*>)?|(?:\b(?:const|let|var)\s+|\bexports\s*\.\s*)${n}\s*(?::[^=;\n]+)?=\s*(?:async\s*)?(?:function\b\s*[\w$]*)?|^[ \t]*(?:async\s+)?${n}\s*(?=\([^()]*\)\s*(?::[^{;\n]+)?\{))\s*\(`, 'm').exec(code); if (!m) return null;
  const open = m.index + m[0].length - 1, args = parenArgs(code, open), rest = code.slice(open + args.length + 2), begins = /^\s*(?::[^={;]+)?(=>)?\s*/.exec(rest)!, from = begins[0].length;
  if (rest[from] !== '{' && !begins[1]) return null;
  // A type with a comma in it, Record<string, unknown>, is one parameter.
  const params = topArgs(args).reduce<string[]>((all, p) => { const last = all.at(-1), depth = (last ?? '').replace(/=>/g, '').split('').reduce((d, c) => d + (c === '<' ? 1 : c === '>' ? -1 : 0), 0); if (last !== undefined && depth > 0) all[all.length - 1] = `${last}, ${p}`; else all.push(p); return all; }, []);
  return { params, body: rest[from] === '{' ? parenArgs(rest, from) : rest.slice(from).split(/;\s*(?:\n|$)|\n\s*\n/)[0]! };
}
/** The names a value is read by: value.a, value?.a, const { a, b: c } = value. value: a pattern of how it is written. */
function namesOf(code: string, value: string): string[] {
  const names = new Set<string>(), plain = (l: string) => { for (const x of l.split(',')) { const n = x.split(/[:=]/)[0]!.trim(); if (/^[A-Za-z_]\w*$/.test(n)) names.add(n); } };
  for (const m of code.matchAll(new RegExp(String.raw`\{([^{}]*)\}\s*(?::[^=;\n]+)?=\s*(?:await\s+)?\(*\s*${value}(?![\w$]|\s*\??[.([])`, 'g'))) plain(m[1]!);
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])${value}\s*\??\.\s*([A-Za-z_]\w*)(?![\w$]|\s*\()`, 'g'))) names.add(m[1]!);
  names.delete('length'); return [...names];
}
/**
 * The fields of a request whose body is handed on whole, createHire(user, req.body): read in the function that takes it, and in the one that takes it from there.
 * Nothing is guessed: a function that is not written out in the project gives none.
 */
function bodyFields(code: ReturnType<typeof reader>, read: (f: string) => string | null, file: string, text: string): string[] {
  const found = new Set<string>(), seen = new Set<string>();
  const go = (at: string, body: string, value: string, depth: number): void => {
    for (const n of namesOf(body, value)) found.add(n);
    if (depth > 3) return;
    const whole = blankComments(read(at) ?? ''), is = new RegExp(String.raw`^(?:await\s+)?\(*\s*${value}\s*(?:\?\?\s*\{\s*\}\s*)?\)*(?:\s+as\s+[\s\S]+)?$`);
    for (const c of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*\(/g)) {
      const i = topArgs(parenArgs(body, c.index + c[0].length - 1)).findIndex((a) => is.test(a)); if (i < 0) continue;
      const from = broughtIn(code.fileOf, at, whole, c[1]!), name = c[2] ?? from?.name ?? c[1]!, there = from ? from.file : c[2] ? null : at; if (!there || (c[2] && from?.name)) continue;
      const key = `${there}#${name}#${i}`; if (seen.has(key)) continue; seen.add(key);
      const f = functionIn(blankComments(read(there) ?? ''), name), p = f?.params[i]; if (!f || !p) continue;
      const taken = /^\{([^{}]*)\}/.exec(p); if (taken) { for (const x of taken[1]!.split(',')) { const n = x.split(/[:=]/)[0]!.trim(); if (/^[A-Za-z_]\w*$/.test(n)) found.add(n); } continue; }
      const own = /^([A-Za-z_$][\w$]*)\s*(?:\?|:|=|$)/.exec(p)?.[1]; if (own) go(there, f.body, escapedName(own), depth + 1);
    }
  };
  const code0 = blankComments(text); go(file, code0, BODY, 0);
  for (const m of code0.matchAll(new RegExp(String.raw`(?<![\w$.{,])([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=(?!=)\s*(?:await\s+)?${BODY}`, 'g'))) go(file, code0, escapedName(m[1]!), 0);
  return [...found];
}
/** What somebody who works for the business is called in a role check. */
const STAFF_ROLE = String.raw`['"](?:owner|(?:super[_-]?)?admin|administrator|staff|manager|employee|operator|moderator)['"]`;
/** `req.user!.role !== 'owner'`, about the person who asks. Not `membership.role`, which a customer has in a team of their own. */
const NOT_STAFF = new RegExp(String.raw`^\s*(?:[\w$]+[!?]?\.){0,3}(?:user|session|auth|currentUser)[!?]?\.role\s*!==?\s*${STAFF_ROLE}\s*$`, 'i');
/** requireRole('owner'), onlyRole("admin", "staff"): every role it names works for the business. */
const STAFF_GATE = new RegExp(String.raw`^[\w$.]*role[\w$]*\(\s*${STAFF_ROLE}(?:\s*,\s*${STAFF_ROLE})*\s*\)$`, 'i');
/**
 * Whether a handler turns away everybody who does not work for the business, as its own code plainly shows: a role check in front of it, or one it begins with
 * and that ends in a refusal. A check inside another condition, or one that lets the customer it is about through as well, is not one.
 */
export function refusesCustomers(handler: string): boolean {
  const call = /^[\w$]+\s*\.\s*\w+\s*\(/.exec(handler), text = blankComments(call ? parenArgs(handler, call[0].length - 1) : handler);
  if (call && topArgs(text).slice(1, -1).some((a) => STAFF_GATE.test(a))) return true;
  const bare = blankComments(text, true);
  for (const m of bare.matchAll(/\bif\s*\(/g)) {
    const before = bare.slice(0, m.index); if (before.split('{').length - before.split('}').length !== 1) continue;
    const open = m.index + m[0].length - 1, asked = parenArgs(text, open), after = text.slice(open + asked.length + 2), at = after.search(/\S/);
    if (!asked.split('||').some((x) => x.split('&&').every((y) => NOT_STAFF.test(y)))) continue;
    const then = after[at] === '{' ? parenArgs(after, at) : after.split(/;|\n/)[0]!;
    if (/\b(?:return|throw)\b/.test(then) && /\b40[134]\b|\bthrow\b|redirect|forbidden|notFound/i.test(then)) return true;
  }
  return false;
}
/** Each route's own handler text, for following what it calls (discover-reach.ts). */
export const handlerText = (r: DiscoveredRoute): string => HANDLER.get(r) ?? '';
const HANDLER = new WeakMap<DiscoveredRoute, string>();
/** Where a visitor's session is loaded in front of a route, when that is all that is in front: the route itself decides who may have an answer. */
const LOADED = new WeakMap<DiscoveredRoute, string>();
const add = (routes: DiscoveredRoute[], handler: string, r: DiscoveredRoute, loaded: string | null = null): void => { HANDLER.set(r, handler); if (loaded) LOADED.set(r, loaded); routes.push(r); };
/** `(req, res, next) => { res.locals.user = req.user || null; next(); }`: what your views show of the visitor, kept for them, and everybody goes on. */
export const KEEPS_FOR_VIEWS = /^(?:function\s*[\w$]*\s*)?\(\s*([\w$]+)\s*,\s*([\w$]+)\s*,\s*([\w$]+)\s*\)\s*(?:=>\s*)?\{\s*(?:\2\.locals\.[\w$]+\s*=\s*!{0,2}\1(?:\??\.[\w$]+(?:\(\s*(?:'[^'\n]*'|"[^"\n]*")?\s*\))?)+(?:\s*(?:\|\||\?\?)\s*(?:null|false|undefined|''|""|\{\s*\}|\[\s*\]))?\s*;\s*)+(?:return\s+)?\3\(\s*\)\s*;?\s*\}$/;
/** `session({ … })` of express-session or cookie-session, and Passport's own two: they find a visitor's session and let everybody through. */
function onlyLoads(middleware: string, text: string): boolean {
  const m = middleware.trim();
  if (/^passport\s*\.\s*(?:(?:initialize|session)\s*\([^()]*\)|authenticate\s*\(\s*(['"])session\1\s*\))$/.test(m) || KEEPS_FOR_VIEWS.test(m)) return true;
  const name = /^([A-Za-z_$][\w$]*)\s*\(/.exec(m);
  if (!name || !new RegExp(`(?:\\bimport\\s+${name[1]!.replace(/\$/g, '\\$')}\\s+from\\s*|\\b(?:const|let|var)\\s+${name[1]!.replace(/\$/g, '\\$')}\\s*=\\s*require\\s*\\(\\s*)['"](?:express-session|cookie-session)['"]`).test(text)) return false;
  return `${name[0]}${parenArgs(m, name[0].length - 1)})` === m;
}
/** What a request says of itself, and never of who sent it. */
const OF_THE_REQUEST = /^\s*(?:\.\s*(?:method|path|url|originalUrl|secure|protocol)\b|\.\s*(?:get|header)\s*\(\s*['"](?:origin|host|referer|referrer|sec-fetch-[a-z]+|content-type|x-forwarded-(?:proto|host))['"]\s*\)|\.\s*headers\s*(?:\.\s*(?:origin|host|referer)\b|\[\s*['"](?:origin|host|referer|referrer|sec-fetch-[a-z]+|content-type|x-forwarded-(?:proto|host))['"]\s*\]))/i;
const OF_A_PERSON = /user|session|auth|account|member|log-?in|sign|token|cookie|jwt|passw|secret|key|role|admin|customer|person|identity|allowed(?!origin|host)/i;
/**
 * JavaScript without its comments, and once more without what its strings say, both as long as it was, so that a place in one is the same place in the other.
 * null where it cannot be told without a real parser, such as at a regular expression.
 */
function bareCode(code: string): { said: string; bare: string } | null {
  let said = '', bare = '', last = '', deep = 0;
  const inText: number[] = []; // the depth at which each template's ${ … } was opened
  for (let i = 0; i < code.length;) {
    const c = code[i]!, two = code.slice(i, i + 2);
    if (c === '{') deep += 1;
    if (c === '`' || (c === '}' && inText.at(-1) === deep)) {
      if (c === '}') inText.pop();
      let e = i + 1; while (e < code.length && code[e] !== '`' && code.slice(e, e + 2) !== '${') e += code[e] === '\\' ? 2 : 1;
      if (e >= code.length) return null;
      const more = code[e] === '$', to = more ? e + 2 : e + 1;
      said += code.slice(i, to); bare += (c === '`' ? '"' : ' ') + ' '.repeat(e - i - 1) + (more ? '  ' : '"');
      if (more) inText.push(deep); last = more ? '(' : '"'; i = to; continue;
    }
    if (c === '}') deep -= 1;
    if (two === '//' || two === '/*') {
      const e = two === '//' ? code.indexOf('\n', i) : code.indexOf('*/', i + 2);
      if (two === '/*' && e < 0) return null;
      const to = e < 0 ? code.length : two === '//' ? e : e + 2, gap = ' '.repeat(to - i);
      said += gap; bare += gap; i = to; continue;
    }
    if (c === '/' && !/[\w$)\]]/.test(last)) return null;
    if (c === '\'' || c === '"') {
      let e = i + 1; while (e < code.length && code[e] !== c) { if (code[e] === '\n') return null; e += code[e] === '\\' ? 2 : 1; }
      if (e >= code.length) return null;
      said += code.slice(i, e + 1); bare += c + ' '.repeat(e - i - 1) + c; last = c; i = e + 1; continue;
    }
    said += c; bare += c; if (!/\s/.test(c)) last = c; i += 1;
  }
  return { said, bare };
}
const WORDS = new Set('if else return const let var for of in while do switch case break continue default true false null undefined typeof new void try catch finally String URL Boolean Number Date Math encodeURIComponent decodeURIComponent randomBytes randomUUID crypto process console'.split(' '));
/** What may be done with a value that is not a person: text, a list, a random number, a line in the log. */
const METHODS = new Set('includes startsWith endsWith indexOf slice split join concat replace replaceAll trim toLowerCase toUpperCase toString randomBytes randomUUID log warn info now random floor round'.split(' '));
/** A constant of this file, used as it is and never asked anything: worked out once, so the same for every visitor. */
const constantOf = (name: string, after: string, text: string): boolean => !OF_A_PERSON.test(name) && !/^\s*(?:\.|\(|\[|`|\?\s*\.)/.test(after)
  && [...text.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var|function|class)\\s+${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))].map((x) => x[0].startsWith('const')).join() === 'true';
/** A value of this file that is written out where it is named: text, a number, or a list of texts. */
function writtenOut(name: string, text: string): boolean {
  const id = name.replace(/\$/g, '\\$');
  return !OF_A_PERSON.test(name) && [...text.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*(?:=(?!=)|\\+=|\\+\\+|--|\\|\\|=|&&=|\\?\\?=)`, 'g'))].length === 1
    && new RegExp(`\\bconst\\s+${id}\\s*=\\s*(?:(?:'[^'\\\\\\n]*'|"[^"\\\\\\n]*"|\\d[\\w.]*)|\\[(?:\\s*(?:'[^'\\\\\\n]*'|"[^"\\\\\\n]*"|\\d[\\w.]*)\\s*,?){1,60}\\s*\\])\\s*(?:;|\\n|$)`).test(text);
}
/**
 * A function of the site's own in front of its routes that cannot be a sign-in check, because it never learns who is asking: it sets headers, turns http into
 * https, or refuses a form sent from another website. Written in this file, and read whole; anything it uses that HereWide does not know leaves it unread.
 */
function neverAsksWho(middleware: string, text: string): boolean {
  let fn = middleware.trim();
  if (/^[A-Za-z_$][\w$]*$/.test(fn)) {
    const id = fn.replace(/\$/g, '\\$'), all = [...text.matchAll(new RegExp(`(?:\\b(?:const|let|var)\\s+${id}\\s*(?::[^=\\n]{0,80})?=\\s*|(?=\\b(?:async\\s+)?function\\s+${id}\\s*\\())`, 'g'))];
    // Given another value later, it is another function by then.
    if (all.length !== 1 || [...text.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*(?::[^=\\n]{0,80})?=(?![=>])`, 'g'))].length > (all[0]![0].includes('=') ? 1 : 0)) return false;
    const from = all[0]!.index! + all[0]![0].length, open = text.indexOf('{', text.indexOf(')', from));
    if (open < 0) return false;
    const inside = parenArgs(text, open);
    if (text[open + 1 + inside.length] !== '}') return false; // longer than is read here
    fn = `${text.slice(from, open)}{${inside}}`;
  }
  const m = /^(?:async\s+)?(?:function\s*[\w$]*\s*)?\(\s*([\w$]+)\s*(?::[^,(){}]*)?,\s*([\w$]+)\s*(?::[^,(){}]*)?,\s*([\w$]+)\s*(?::[^,(){}]*)?\)\s*(?::\s*[\w<>]+\s*)?(?:=>\s*)?\{([\s\S]*)\}$/.exec(fn);
  if (!m || parenArgs(fn, fn.length - m[4]!.length - 2) !== m[4]) return false;
  const [, req, res, next] = m as unknown as [string, string, string, string], word = (n: string) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
  const read = bareCode(m[4]!); if (!read || m[4]!.length > 4000) return false;
  const { said: body, bare } = read;
  const asks = [...body.matchAll(word(req))];
  if (asks.some((a) => !OF_THE_REQUEST.test(body.slice(a.index! + req.length)))) return false;
  // Shut to everybody but one host: that is a door of some kind, and not a form sent from another website.
  if (/\b4\d\d\b/.test(bare) && /['"]host['"]|\.\s*host/i.test(body) && !/origin|refer?rer|sec-fetch/i.test(body.replace(/originalUrl/g, ''))) return false;
  // 401 is what a sign-in check says, whatever it looked at.
  if (OF_A_PERSON.test(asks.length ? body : bare) || /\b(?:await|this|arguments|eval|import|require|401)\b/.test(bare)) return false;
  // Every name it uses is known here: its own three, one it makes itself out of those, a word of the language, or a value written out in this file.
  const own = new Set([req, res, next, ...[...bare.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)].map((x) => x[1]!)]);
  for (const n of bare.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)) {
    if (own.has(n[0]) || WORDS.has(n[0]) || (/^\s*:(?!:)/.test(bare.slice(n.index! + n[0].length)) && /[{,]\s*$/.test(bare.slice(0, n.index!)))) continue;
    if (!writtenOut(n[0], text) && !(asks.length === 0 && constantOf(n[0], bare.slice(n.index! + n[0].length), text))) return false;
  }
  if ([...bare.matchAll(/\bprocess\b(.{0,40})/gs)].some((x) => !/^\s*\.\s*env\s*\.\s*NODE_ENV\b/.test(x[1]!))) return false;
  if (/\?\s*\.\s*[([]|\]\s*\(|\)\s*\(/.test(bare)) return false; // called in a way that is not read here
  // What is on the answer already may have been put there by a sign-in; the answer itself is not handed on to a function that is not read here.
  if ([...bare.matchAll(word(res))].some((a) => !/^\s*\.\s*(?:(?:set|setHeader|header|append|vary|type|status|sendStatus|send|json|end|redirect|removeHeader|writeHead)\s*\(|locals\s*\.\s*\w+\s*=(?!=)|statusCode\s*=(?!=))/.test(bare.slice(a.index! + res.length)))) return false;
  const calls = [...bare.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((c) => c[1]!);
  if (calls.some((c) => c !== next && !/^(?:if|for|while|switch|return|String|URL|Boolean|Number|Date|encodeURIComponent|decodeURIComponent|randomBytes|randomUUID)$/.test(c))) return false;
  // What is called on the request and on the answer was looked at above. On anything else, only what tells nothing about a person.
  const theirs = [...bare.matchAll(/([\w$]+|[)\]'"])\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\(/g)].filter((c) => c[1] !== req && c[1] !== res && c[1] !== ')' && c[1] !== 'headers');
  if (theirs.some((c) => !METHODS.has(c[2]!))) return false;
  if ([...bare.matchAll(/\)\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\(/g)].some((c) => !METHODS.has(c[1]!) && !/^(?:set|setHeader|header|append|vary|type|status|sendStatus|send|json|end|redirect|removeHeader|writeHead)$/.test(c[1]!))) return false;
  return new RegExp(`(?<![\\w$.])${next.replace(/\$/g, '\\$')}\\s*\\(\\s*\\)`).test(bare);
}
const kindOf = (m: string): DiscoveredRoute['kind'] => (m === 'GET' || m === 'HEAD' ? 'read' : m === 'ANY' ? 'unknown' : 'change');

export function walk(root: string, at: string, depth: number, files: string[]): void {
  if (files.length >= 4000 || depth > 10) return;
  let entries: import('node:fs').Dirent[] = [];
  try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = join(at, e.name);
    if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(root, abs, depth + 1, files); continue; }
    if (e.isFile() && files.length < 4000) files.push(relative(root, abs).split('\\').join('/'));
  }
}
/** A JSON file, also one that an editor saved with a byte order mark in front. Throws as JSON.parse does. */
export const readJson = (abs: string): unknown => JSON.parse(readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
export const readSmall = (abs: string): string | null => { try { return statSync(abs).size <= 400_000 ? readFileSync(abs, 'utf8') : null; } catch { return null; } };
/** The same, without the lines HereWide's installer added: for everything that decides what a file of yours does. */
const readYours = (abs: string): string | null => { const t = readSmall(abs); return t === null ? null : asYours(t); };
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
/** The comment that ends on the line just above `index`: a block comment, or // lines. */
function commentAbove(text: string, index: number): string | undefined {
  const before = text.slice(0, text.lastIndexOf('\n', index - 1) + 1).replace(/\s+$/, '');
  // The last block comment right above (from its own /*, not the first one in the file: a second documented route kept losing its description).
  if (before.endsWith('*/')) {
    const open = before.lastIndexOf('/*');
    if (open >= 0) return clean(before.slice(open + 2, -2).replace(/^\*/, '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join('\n'));
  }
  const lines: string[] = [];
  for (const l of before.split('\n').reverse()) { const m = /^\s*\/\/\s?(.*)$/.exec(l); if (!m) break; lines.unshift(m[1]!); }
  return lines.length ? clean(lines.join('\n')) : undefined;
}
/**
 * The start of a comment, as an agent may read it. A comment is written for colleagues: after its first sentence come reasons, internals and warnings, and
 * the description of an action is public. So: the first paragraph's first sentence, without the route's own address or the names of functions and files.
 */
function clean(comment: string): string | undefined {
  if (/herewide|eslint|ts-ignore|prettier/i.test(comment)) return undefined;
  let t = comment.trim().split(/\n\s*\n|\n\s*[-=*]{3,}/)[0]!.replace(/(^|\s)@\w+[^@]*/g, '$1').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:GET|HEAD|POST|PUT|PATCH|DELETE)(?:\s*[,/|]\s*(?:GET|HEAD|POST|PUT|PATCH|DELETE))*\s+\/\S*\s*(?:[—–:-]+\s*)?/, '');
  t = (/^.*?[.!?](?=\s+[A-Z"'(`]|$)/.exec(t)?.[0] ?? t).replace(/\s*\([^()]*(?:`|\w\(\)|\.[jt]sx?\b)[^()]*\)/g, '');
  const code = t.search(/`|\b\w+\(\)|\b[\w/-]+\.[jt]sx?\b/);
  if (code >= 0) { const head = t.slice(0, code); const at = Math.max(...[':', ';', ',', '—', '–', '. '].map((x) => head.lastIndexOf(x))); t = at > 0 ? t.slice(0, at) : ''; }
  t = t.replace(/[\s,;:—–-]+$/, '');
  return t.length >= 6 ? cut(t.charAt(0).toUpperCase() + t.slice(1), 200) : undefined;
}

/** A Next.js folder path as a URL path: groups dropped, [id] as {id}; null with a reason when it cannot be one path. */
export function nextPath(segments: string[]): { path: string } | { why: string } {
  const out: string[] = [];
  for (const s of segments) {
    if (/^\(.*\)$/.test(s)) continue;
    if (s.startsWith('@') || s.startsWith('_')) return { why: 'a parallel or private folder (@ or _) is not a URL' };
    if (/^\[\[?\.\.\./.test(s)) return { why: `a catch-all segment (${s}) is many paths, not one: describe it in OpenAPI to offer it` };
    const m = /^\[([A-Za-z_]\w*)\]$/.exec(s);
    out.push(m ? `{${m[1]}}` : s);
  }
  return { path: `/${out.join('/')}` };
}

/** The HTTP methods a route file exports (Next.js route.ts, SvelteKit +server.ts, Astro endpoints), each as a route. */
function exportedMethods(text: string, path: string, file: string, routes: DiscoveredRoute[]): void {
  const found = new Map<string, number>();
  for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+(GET|HEAD|POST|PUT|PATCH|DELETE)\b|export\s+(?:const|let|var)\s+(GET|HEAD|POST|PUT|PATCH|DELETE)\s*=/g)) found.set((m[1] ?? m[2])!, m.index!);
  for (const m of text.matchAll(/export\s*(?:const|let|var)?\s*\{([^}]*)\}/g)) for (const n of m[1]!.split(',')) { const name = n.split(/\s+as\s+/).at(-1)!.trim().split(/[:\s]/)[0]!; if ((HTTP_METHODS as readonly string[]).includes(name) && !found.has(name)) found.set(name, m.index!); }
  const sorted = [...found].sort((a, b) => a[1] - b[1]);
  sorted.forEach(([method, at], i) => {
    add(routes, text.slice(at, sorted[i + 1]?.[1] ?? text.length), { method, path: path, file, line: lineAt(text, at), kind: kindOf(method), sensitive: [...sensitiveWords(method, path, file), ...readsSignIn(text.slice(at, sorted[i + 1]?.[1] ?? text.length))], comment: commentAbove(text, at), ...fieldsIn(text.slice(at, sorted[i + 1]?.[1] ?? text.length)) });
  });
}

function nextAppRoutes(root: string, appDir: string, files: string[], routes: DiscoveredRoute[], skipped: Discovery['skipped']): void {
  for (const file of files) {
    if (!file.startsWith(`${appDir}/`) || !/(^|\/)route\.(?:[cm]?[jt]sx?)$/.test(file)) continue;
    const text = readYours(join(root, file));
    if (text === null) continue;
    const p = nextPath(file.slice(appDir.length + 1).split('/').slice(0, -1));
    if ('why' in p) { skipped.push({ file, line: 1, why: p.why }); continue; }
    if (p.path === '/api/actions' || p.path.startsWith('/api/actions/')) continue; // HereWide's own route
    exportedMethods(text, p.path, file, routes);
  }
}

/** SvelteKit: src/routes/api/classes/[id]/+server.ts. */
function sveltekitRoutes(root: string, files: string[], routes: DiscoveredRoute[], skipped: Discovery['skipped']): void {
  for (const file of files) {
    const m = /^src\/routes\/(?:(.+)\/)?\+server\.[cm]?[jt]s$/.exec(file);
    const text = m && readYours(join(root, file));
    if (!m || !text) continue;
    const parts = (m[1] ?? '').split('/').filter(Boolean).map((x) => x.replace(/^\[([A-Za-z_]\w*)=\w+\]$/, '[$1]')); // [id=integer]
    if (parts.some((x) => /^\[\[/.test(x) && !x.startsWith('[[...'))) { skipped.push({ file, line: 1, why: 'an optional part ([[…]]) is two paths, not one: describe it in OpenAPI to offer it' }); continue; }
    const p = nextPath(parts);
    if ('why' in p) { skipped.push({ file, line: 1, why: p.why }); continue; }
    if (!/^\/api\/actions(\/|$)/.test(p.path)) exportedMethods(text, p.path, file, routes);
  }
}

/** Astro: src/pages/api/workshops.ts. */
function astroRoutes(root: string, files: string[], routes: DiscoveredRoute[], skipped: Discovery['skipped']): void {
  for (const file of files) {
    const m = /^src\/pages\/(.+)\.[cm]?[jt]s$/.exec(file);
    const text = m && readYours(join(root, file));
    if (!m || !text) continue;
    const parts = m[1]!.split('/');
    if (parts.at(-1) === 'index') parts.pop();
    const p = nextPath(parts);
    if ('why' in p) { if (!parts.some((x) => x.startsWith('_'))) skipped.push({ file, line: 1, why: p.why }); continue; }
    if (!/^\/api\/actions(\/|$)/.test(p.path)) exportedMethods(text, p.path, file, routes);
  }
}

/** Nuxt: server/api/products/[id].get.ts (the method is in the name), server/routes/… at the root of the site. */
function nuxtRoutes(root: string, files: string[], routes: DiscoveredRoute[], skipped: Discovery['skipped']): void {
  for (const file of files) {
    const m = /^server\/(api|routes)\/(.+?)(?:\.(get|head|post|put|patch|delete))?\.[cm]?[jt]s$/.exec(file);
    const text = m && readYours(join(root, file));
    if (!m || !text) continue;
    const parts = [...(m[1] === 'api' ? ['api'] : []), ...m[2]!.split('/')];
    if (parts.at(-1) === 'index') parts.pop();
    const p = nextPath(parts);
    if ('why' in p) { skipped.push({ file, line: 1, why: p.why }); continue; }
    if (/^\/api\/actions(\/|$)/.test(p.path)) continue;
    const at = Math.max(0, text.search(/export\s+default/));
    const method = m[3]?.toUpperCase() ?? 'ANY';
    add(routes, text, { method, path: p.path, file, line: lineAt(text, at), kind: kindOf(method), sensitive: [...sensitiveWords(method, p.path, file), ...readsSignIn(text)], comment: commentAbove(text, at), ...fieldsIn(text), ...(method === 'ANY' ? { note: 'the file name does not say which method it answers (products.get.ts): say it in the proposal' } : {}) });
  }
}

/**
 * SvelteKit's hooks, Astro's and Nuxt's server middleware run in front of every route. One that turns people away (401, 403, a redirect, a thrown error) may
 * be the site's sign-in, for paths this does not read: then no route is suggested for everybody.
 */
function frontGate(root: string, files: string[], kind: FileKind): string | null {
  const where = kind === 'sveltekit' ? /^src\/hooks\.server\.[cm]?[jt]s$/ : kind === 'astro' ? /^src\/middleware(?:\/index)?\.[cm]?[jt]s$/ : kind === 'nuxt' ? /^server\/middleware\/.+\.[cm]?[jt]s$/ : null;
  if (!where) return null;
  for (const f of files) if (where.test(f)) { const t = readYours(join(root, f)); if (t && /\b(?:401|403)\b|\bredirect\b|\bsendRedirect\b|\bcreateError\b|\bUnauthori[sz]ed\b/.test(t)) return f; }
  return null;
}

function nextPagesRoutes(root: string, files: string[], routes: DiscoveredRoute[], skipped: Discovery['skipped']): void {
  for (const file of files) {
    const m = /^(?:src\/)?pages\/(api\/.+)\.(?:[cm]?[jt]sx?)$/.exec(file);
    if (!m) continue;
    const text = readYours(join(root, file));
    if (text === null) continue;
    const p = nextPath(m[1]!.split('/').filter((s, i, all) => !(i === all.length - 1 && s === 'index')));
    if ('why' in p) { skipped.push({ file, line: 1, why: p.why }); continue; }
    if (p.path === '/api/actions' || p.path.startsWith('/api/actions/')) continue;
    const at = Math.max(0, text.search(/export\s+default/));
    const methods = [...new Set([...text.matchAll(/method\s*===?\s*['"](GET|HEAD|POST|PUT|PATCH|DELETE)['"]|case\s+['"](GET|HEAD|POST|PUT|PATCH|DELETE)['"]/g)].map((x) => (x[1] ?? x[2])!))];
    for (const method of methods.length ? methods : ['ANY']) add(routes, text, { method, path: p.path, file, line: lineAt(text, at), kind: kindOf(method), sensitive: [...sensitiveWords(method, p.path, file), ...readsSignIn(text)], comment: commentAbove(text, at), ...fieldsIn(text), ...(methods.length ? {} : { note: 'one handler for every method: say which method is a read before offering it' }) });
  }
}

/** A Next.js matcher (path-to-regexp form, as middleware's config.matcher writes it) as a regular expression; null when it cannot be read. */
function matcherRe(m: string): RegExp | null {
  try {
    const s = m.replace(/\/:(\w+)\*/g, '(?:/.*)?').replace(/\/:(\w+)\+/g, '/.+').replace(/\/:(\w+)\?/g, '(?:/[^/]+)?').replace(/:(\w+)/g, '[^/]+');
    return new RegExp(`^${s}/?$`);
  } catch { return null; }
}
/**
 * Next.js middleware.ts (proxy.ts from Next.js 16) that reads who is signed in: the routes it runs for are behind sign-in. Its matcher decides which;
 * a matcher this cannot read, or none, means every route. One that only keeps the visitor's session alive and lets everybody through is `refresh`: each route
 * then decides for itself. Clerk's createRouteMatcher lists are followed: a "public" list exempts, a protected one limits.
 */
function nextMiddleware(root: string, inFront: (file: string) => 'none' | 'refresh' | 'gate'): { file: string; refresh: boolean; covers: (path: string) => boolean } | null {
  for (const f of ['middleware', 'proxy', 'src/middleware', 'src/proxy'].flatMap((b) => ['ts', 'js', 'mjs', 'tsx'].map((e) => `${b}.${e}`))) {
    const text = readYours(join(root, f));
    if (text === null) continue;
    const role = inFront(f);
    if (role === 'none' && !SIGN_IN.test(text) && !/next-auth\/middleware|@clerk\/nextjs|@auth0\/nextjs|@supabase\/ssr|updateSession|getToken|withMiddlewareAuthRequired/.test(text)) return null;
    const list = (src: string): Array<RegExp | null> => [...(/source\s*:/.test(src) ? src.matchAll(/source\s*:\s*(['"`])([^'"`]+)\1/g) : src.matchAll(/(['"`])([^'"`]+)\1/g))].map((x) => matcherRe(x[2]!));
    const config = /matcher\s*:\s*(\[[\s\S]*?\]\s*[,}]|(['"`])[^'"`]+\2)/.exec(text)?.[1];
    const matchers = config ? list(config) : [];
    const named = [...text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*createRouteMatcher\s*\(\s*(\[[\s\S]*?\])\s*\)/g)].map((x) => ({ name: x[1]!, res: list(x[2]!) }));
    const hit = (res: Array<RegExp | null>, p: string) => res.some((r) => r === null || r.test(p));
    return {
      file: f,
      refresh: role === 'refresh',
      covers: (path) => {
        if (matchers.length && !hit(matchers, path)) return false;
        for (const n of named) if (/public/i.test(n.name) && n.res.every((r) => r !== null) && hit(n.res, path)) return false;
        const guarding = named.filter((n) => !/public/i.test(n.name));
        if (guarding.length && guarding.every((n) => n.res.every((r) => r !== null)) && !guarding.some((n) => hit(n.res, path))) return false;
        return true;
      },
    };
  }
  return null;
}

/** Receivers that are an app or a router in this file. */
const RECEIVER_DECL = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>]+\s*)?=\s*(?:await\s+)?(express\s*\(|require\(\s*['"]express['"]\s*\)\s*\(|(?:express|require\(\s*['"]express['"]\s*\))\s*\.\s*Router\s*\(|Router\s*\(|new\s+Router\s*\(|new\s+Hono\s*(?:<[^>]*>)?\s*\(|Fastify\s*\(|fastify\s*\(|new\s+Koa\s*\()([^;\n]*)/g;
const CONVENTIONAL = /^(app|router|server|fastify|api|routes|r)$/;

function serverRoutes(root: string, files: string[], deps: Set<string>, routes: DiscoveredRoute[], skipped: Discovery['skipped'], mounts: Mount[], esm: boolean, taken: Discovery['taken']): void {
  const frameworkDeps = ['express', 'fastify', 'hono', 'koa', '@koa/router', 'koa-router'].filter((d) => deps.has(d));
  const perFile = new Map<string, Array<{ method: string; path: string; line: number; at: number; text: string; router: string }>>();
  const prefixes = new Map<string, string>(); // file -> prefix it is mounted under
  const mountedFrom = new Map<string, { file: string; at: number }>(); // file -> where it is mounted
  // A file may export several routers, each mounted at an address of its own: app.use('/', pages), app.use('/api', publicApi).
  const routerAt = new Map<string, Map<string, { prefix: string; file: string; at: number }>>(); // file -> router -> where it is mounted
  const exportedAs = (text: string, local: string): string => { for (const m of text.matchAll(/import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s+from/g)) for (const n of m[1]!.split(',')) { const [was, now] = n.trim().split(/\s+as\s+/); if ((now ?? was) === local) return was!; } return local; };
  const mountRouter = (target: string, local: string, text: string, prefix: string, file: string, at: number): void => { const all = routerAt.get(target) ?? new Map(); all.set(exportedAs(text, local), { prefix, file, at }); routerAt.set(target, all); };
  const guards: Array<{ file: string; at: number; line: number; prefix: string; loads: boolean }> = []; // sign-in middleware, prefix within its own file
  const relativeImports = (file: string, text: string): Map<string, string> => {
    const map = new Map<string, string>();
    for (const m of text.matchAll(/import\s+(?:([A-Za-z_$][\w$]*)|\{([^}]*)\}|\*\s+as\s+([A-Za-z_$][\w$]*))\s+from\s+['"](\.[^'"]+)['"]|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
      const spec = m[4] ?? m[6]!;
      const target = resolveModule(root, dirname(file), spec);
      if (!target) continue;
      for (const n of [m[1], m[3], m[5], ...(m[2] ? m[2].split(',').map((x) => x.split(/\s+as\s+/).at(-1)!.trim()) : [])]) if (n) map.set(n, target);
    }
    return map;
  };
  /** The project's own file with routes in it that this names, by require('./x') or by an import's name; null for anything else, such as a check. */
  const routerFile = (arg: string, file: string, imports: Map<string, string>): string | null => {
    const spec = /^require\s*\(\s*['"](\.[^'"]+)['"]\s*\)$/.exec(arg.trim())?.[1], target = spec ? resolveModule(root, dirname(file), spec) : /^[A-Za-z_$][\w$]*$/.test(arg.trim()) ? imports.get(arg.trim()) ?? null : null;
    const t = target ? readYours(join(root, target)) : null;
    return target && t && /\bRouter\s*\(/.test(t) && /\.\s*(?:get|post|put|patch|delete|route|use)\s*\(\s*['"`]/.test(t) ? target : null;
  };
  /** A router that only holds pages: nothing in it runs in front of what is mounted beside it or after it. */
  const onlyPages = (arg: string, file: string, imports: Map<string, string>): boolean => {
    const target = routerFile(arg, file, imports), t = target ? readYours(join(root, target)) : null;
    return !!t && !/\.\s*(?:use|all|addHook|param|route)\s*\(|\.\s*(?:get|post|put|patch|delete|head)\s*\(\s*(?:[^'"`\s]|(['"`])[^'"`]*[*(])/.test(t);
  };
  for (const file of files) {
    if (!CODE.test(file) || /\.(test|spec|d)\.[cm]?[jt]sx?$/.test(file) || /^(?:src\/)?(app|pages)\//.test(file)) continue;
    const text = readYours(join(root, file));
    if (text === null || !/\.(get|post|put|patch|delete|head|route|use|register|all)\s*\(/.test(text)) continue;
    const usesFramework = /from\s+['"](express|fastify|hono|koa|@koa\/router|koa-router)['"]|require\(\s*['"](express|fastify|hono|koa|@koa\/router|koa-router)['"]\s*\)/.test(text);
    if (!usesFramework && !frameworkDeps.length) continue;
    const receivers = new Map<string, string>(); // name -> base path
    for (const m of text.matchAll(RECEIVER_DECL)) {
      const base = /\.basePath\(\s*['"`]([^'"`]+)['"`]\s*\)/.exec(m[3] ?? '')?.[1] ?? '';
      receivers.set(m[1]!, base.replace(/\/+$/, ''));
      const isApp = /^(express\s*\(|require\([^)]*\)\s*\(|new\s+Hono|Fastify|fastify|new\s+Koa)/.test(m[2]!);
      if (isApp) {
        const kind: ServerKind = /^(?:express|require)/.test(m[2]!) ? 'express' : /Hono/.test(m[2]!) ? 'hono' : /Koa/.test(m[2]!) ? 'koa' : 'fastify';
        mounts.push({ kind, file, line: lineAt(text, m.index!), ident: m[1]!, module: moduleOf(file, text, esm) });
      }
    }
    // Plugins and route modules take the app as a parameter: (fastify, opts) => …, function routes(app) {…}.
    if (usesFramework || frameworkDeps.length) for (const m of text.matchAll(/\(\s*([A-Za-z_$][\w$]*)\s*(?:[,:)])/g)) if (CONVENTIONAL.test(m[1]!) && !receivers.has(m[1]!)) receivers.set(m[1]!, '');
    if (!receivers.size) continue;
    const names = [...receivers.keys()].map((n) => n.replace(/\$/g, '\\$')).join('|');
    // A router made in this file and mounted here: app.use('/api/help', help). Its routes take the mount's prefix, and a gate in that mount
    // (app.use('/api/help', requireSignIn, help)) covers all of them, written above the mount or below it.
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*use\\s*\\(\\s*(['"\`])([^'"\`]*)\\2\\s*,`, 'g'))) {
      const parts = topArgs(parenArgs(text, text.indexOf('(', m.index! + m[1]!.length)));
      const last = parts.at(-1);
      if (!last || last === m[1] || !receivers.has(last) || mounts.some((x) => x.file === file && x.ident === last)) continue;
      const base = `${receivers.get(m[1]!) ?? ''}${m[3]}`.replace(/\/+$/, '');
      receivers.set(last, `${base}${receivers.get(last) ?? ''}`.replace(/\/+$/, ''));
      const middle = parts.slice(1, -1);
      if (SIGN_IN.test(middle.join(',')) || unreadMiddleware(middle, text)) guards.push({ file, at: 0, line: lineAt(text, m.index!), prefix: base, loads: false });
    }
    const list: Array<{ method: string; path: string; line: number; at: number; text: string; router: string }> = [];
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*(get|post|put|patch|delete|head|all)\\s*\\(\\s*(['"\`])([^'"\`]*)\\3`, 'g'))) {
      list.push({ method: m[2] === 'all' ? 'ANY' : m[2]!.toUpperCase(), path: `${receivers.get(m[1]!) ?? ''}${m[4]}`, line: lineAt(text, m.index!), at: m.index!, text, router: m[1]! });
    }
    // router.route('/x').get(…).post(…), one call per line or on the same line.
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*route\\s*\\(\\s*(['"\`])([^'"\`]*)\\2\\s*\\)`, 'g'))) {
      const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 3000);
      const end = after.search(/;\s*(\n|$)|\n\s*\n/);
      for (const c of (end < 0 ? after : after.slice(0, end)).matchAll(/(?:^|\n|\))\s*\.\s*(get|post|put|patch|delete|head|all)\s*\(/g)) list.push({ method: c[1] === 'all' ? 'ANY' : c[1]!.toUpperCase(), path: `${receivers.get(m[1]!) ?? ''}${m[3]}`, line: lineAt(text, m.index!), at: m.index!, text, router: m[1]! });
    }
    // Fastify: app.route({ method: 'GET', url: '/x', … }).
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*route\\s*\\(\\s*\\{`, 'g'))) {
      const body = text.slice(m.index!, m.index! + 600);
      const url = /\burl\s*:\s*['"`]([^'"`]+)['"`]/.exec(body)?.[1];
      const methods = /\bmethod\s*:\s*(\[[^\]]*\]|['"`]\w+['"`])/.exec(body)?.[1];
      if (!url || !methods) continue;
      for (const x of methods.matchAll(/['"`](\w+)['"`]/g)) list.push({ method: x[1]!.toUpperCase(), path: `${receivers.get(m[1]!) ?? ''}${url}`, line: lineAt(text, m.index!), at: m.index!, text, router: m[1]! });
    }
    if (list.length) perFile.set(file, list);
    // Where routers are mounted: app.use('/api', router), app.use('/account', requireAuth, router), app.route('/api', sub) (Hono), app.register(plugin, { prefix: '/api' }) (Fastify).
    const imports = relativeImports(file, text);
    const own = receivers.get([...receivers.keys()][0]!) ?? '';
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*(?:use|route)\\s*\\(\\s*(['"\`])([^'"\`]*)\\2\\s*,`, 'g'))) {
      const rest = parenArgs(text, text.indexOf('(', m.index! + m[1]!.length)).replace(/^\s*(['"`])[^'"`]*\1\s*,/, '');
      const last = /(?:require\(\s*['"](\.[^'"]+)['"]\s*\)|([A-Za-z_$][\w$]*))\s*$/.exec(rest.trim());
      const target = last?.[1] ? resolveModule(root, dirname(file), last[1]) : last?.[2] ? imports.get(last[2]) : undefined;
      const prefix = `${receivers.get(m[1]!) ?? own}${m[3]}`.replace(/\/+$/, '');
      if (target) { prefixes.set(target, prefix); mountedFrom.set(target, { file, at: m.index! }); if (last?.[2]) mountRouter(target, last[2], text, prefix, file, m.index!); }
      // app.use('/', pages, accountRoutes, ownerRoutes): each of them is mounted there.
      for (const a of topArgs(rest).slice(0, -1)) { const t = routerFile(a, file, imports); if (!t) continue; mountRouter(t, a, text, prefix, file, m.index!); if (!prefixes.has(t)) { prefixes.set(t, prefix); mountedFrom.set(t, { file, at: m.index! }); } }
    }
    // The same without an address: app.use(require('./routes')), app.use(requireAuth, pages).
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*use\\s*\\(\\s*(?=[A-Za-z_$])`, 'g'))) {
      const last = topArgs(parenArgs(text, m.index! + m[0].trimEnd().length - 1)).at(-1) ?? '', target = routerFile(last, file, imports);
      if (target && !prefixes.has(target)) { prefixes.set(target, receivers.get(m[1]!) ?? own); mountedFrom.set(target, { file, at: m.index! }); }
    }
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*register\\s*\\(\\s*(?:require\\(\\s*['"](\\.[^'"]+)['"]\\s*\\)|([A-Za-z_$][\\w$]*))\\s*,\\s*\\{[^}]*prefix\\s*:\\s*['"\`]([^'"\`]+)['"\`]`, 'g'))) {
      const target = m[2] ? resolveModule(root, dirname(file), m[2]) : imports.get(m[3]!);
      if (target) { prefixes.set(target, m[4]!.replace(/\/+$/, '')); mountedFrom.set(target, { file, at: m.index! }); }
    }
    // Sign-in middleware in front of what follows: app.use(requireAuth), router.use('/account', auth, sub), app.all('/api/*', protect),
    // fastify.addHook('onRequest', fastify.authenticate), app.use('/api/me/*', jwt({ … })) (Hono).
    for (const m of text.matchAll(new RegExp(`\\b(${names})\\s*\\.\\s*(use|all|addHook)\\s*\\(`, 'g'))) {
      const args = parenArgs(text, m.index! + m[0].length - 1);
      const parts = topArgs(args);
      // use('/x', gate, router): the last argument is what is mounted, not a gate (followed through prefixes above). use(gate) alone: it is the gate.
      const fns = parts.filter((a) => !/^['"`]/.test(a));
      // use('/x', require('./routes/x')) and use(require('./routes')) put pages there, and nothing in front of any.
      if (m[2] === 'use' && fns.length === 1 && /^require\s*\(/.test(fns[0]!) && routerFile(fns[0]!, file, imports)) continue;
      const before = m[2] === 'use' && parts.length > 1 && fns.length > 1 ? fns.slice(0, -1) : m[2] === 'use' && /^['"`]/.test(parts[0] ?? '') && fns.length === 1 && /^[A-Za-z_$][\w$]*$/.test(fns[0]!) && (imports.get(fns[0]!) || receivers.has(fns[0]!)) ? [] : fns;
      const inFront = before.filter((x) => !onlyPages(x, file, imports));
      if (before.length && !inFront.length) continue;
      if (inFront.length && inFront.every((x) => neverAsksWho(x, text))) continue;
      if (!SIGN_IN.test(args) && !unreadMiddleware(inFront, text)) continue;
      const first = /^\s*(['"`])([^'"`]*)\1/.exec(args)?.[2];
      const prefix = m[2] === 'addHook' || first === undefined ? '' : first.replace(/\(\.\*\)$|\/?\*+$/, '').replace(/\/+$/, '');
      guards.push({ file, at: m.index!, line: lineAt(text, m.index!), prefix: `${receivers.get(m[1]!) ?? ''}${prefix}`, loads: m[2] === 'use' && fns.length > 0 && fns.every((x) => onlyLoads(x, text)) });
    }
  }
  const appFiles = new Set(mounts.map((m) => m.file));
  /** The sign-in middleware a route at `at` in `file` is behind: in its own file before it, or in front of where its file is mounted (followed up to 5 levels). */
  const guardFor = (file: string, at: number, path: string, loads = false, mount?: { prefix: string; file: string; at: number }): string | null => {
    let f = file; let pos = at;
    for (let depth = 0; depth < 6; depth++) {
      const mine = depth === 0 ? mount : undefined, base = mine?.prefix ?? prefixes.get(f) ?? '';
      const g = guards.find((x) => x.loads === loads && x.file === f && x.at <= pos && (path === `${base}${x.prefix}` || path.startsWith(`${base}${x.prefix}/`) || x.prefix === ''));
      if (g) return `${g.file}:${g.line}`;
      const up = mine ?? mountedFrom.get(f);
      if (!up) return null;
      f = up.file; pos = up.at;
    }
    return null;
  };
  for (const [file, list] of perFile) {
    list.sort((a, b) => a.at - b.at);
    const prefix = prefixes.get(file);
    const unsure = prefix === undefined && !appFiles.has(file) && list.some((r) => r.text.match(/Router\s*\(|\(\s*(fastify|app|router)\b/));
    for (const [i, r] of list.entries()) {
      // Only where the file has several: one router of a file is where the file is.
      const several = routerAt.get(file), mount = several && several.size > 1 ? several.get(r.router) : undefined;
      const raw = `${mount?.prefix ?? prefix ?? ''}${r.path}`.replace(/\/{2,}/g, '/') || '/';
      // At HereWide's own address: yours, unless you serve the actions there by a line of your own.
      if (/^\/api\/actions(?:[/*]|$)/i.test(raw)) {
        const said = r.text.slice(r.at, list.slice(i + 1).find((x) => x.at > r.at)?.at ?? r.text.length);
        if (!(/herewide/i.test(r.text) && /\b(?:handler|listener|herewideActions|actions)\b/.test(said.replace(/(['"`])[^'"`]*\1/g, '')))) taken.push({ path: `${r.method} ${raw}`, file, line: r.line });
        continue;
      }
      if (/[*()]|:\w+\?|\/:[^/]*\(/.test(raw)) { skipped.push({ file, line: r.line, why: `${r.method} ${raw}: a wildcard or optional part is many paths, not one: describe it in OpenAPI to offer it` }); continue; }
      const path = raw.replace(/:([A-Za-z_]\w*)/g, '{$1}').replace(/(.)\/$/, '$1');
      const guard = guardFor(file, r.at, path, false, mount);
      // The handler's own text: up to the next route, or the next sign-in middleware (which is in front of what follows, not of this route).
      const end = Math.min(list.slice(i + 1).find((x) => x.at > r.at)?.at ?? r.text.length, guards.find((g) => g.file === file && g.at > r.at)?.at ?? r.text.length);
      const own = r.text.slice(r.at, end);
      // Middleware between the path and the handler: app.get('/dashboard', requireSignIn, handler).
      const callArgs = topArgs(parenArgs(r.text, r.text.indexOf('(', r.at)));
      const between = unreadMiddleware(callArgs.slice(1, -1), r.text);
      add(routes, own, { method: r.method, path, file, line: r.line, kind: kindOf(r.method), sensitive: [...sensitiveWords(r.method, path, file), ...readsSignIn(own), ...(guard ? [behindSignIn(guard)] : []), ...(between && !guard && !readsSignIn(own).length ? [behindSignIn(`${between}, in front of this route; if it does not check sign-in, give the route an access yourself`)] : [])], comment: commentAbove(r.text, r.at), ...fieldsIn(own), ...(unsure ? { note: 'mounted somewhere this could not follow: check that the path is the full address' } : r.method === 'ANY' ? { note: 'one handler for every method: say which method is a read before offering it' } : {}) }, guard ? null : guardFor(file, r.at, path, true, mount));
    }
  }
}

/** The text between the `(` (or `{`) at `open` and the one that closes it (strings skipped), at most 2000 characters. */
export function parenArgs(text: string, open: number): string {
  let depth = 0; const from = text[open] === '{' ? '{' : '(', to = from === '{' ? '}' : ')';
  const end = Math.min(text.length, open + 2000);
  for (let i = open; i < end; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') { for (i++; i < end && text[i] !== c; i++) if (text[i] === '\\') i++; continue; }
    if (c === from) depth++;
    else if (c === to && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1, end);
}

/** Top-level arguments of a call's argument text (commas inside brackets, braces, parentheses and strings do not split). */
export function topArgs(args: string): string[] {
  const out: string[] = []; let depth = 0; let from = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i]!;
    if (c === '"' || c === "'" || c === '`') { for (i++; i < args.length && args[i] !== c; i++) if (args[i] === '\\') i++; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) { out.push(args.slice(from, i).trim()); from = i + 1; }
  }
  const last = args.slice(from).trim();
  if (last) out.push(last);
  return out;
}
/** Middleware that parses, logs, limits or serves files: never a sign-in check. Anything else in front of a route may be one. */
const HARMLESS = /^(?:express|bodyParser)\s*\.\s*(?:json|urlencoded|raw|text|static)\s*\(|^(?:json|urlencoded|cors|helmet|compression|morgan|cookieParser|cookieSession|serveStatic|rateLimit|slowDown|requestId|responseTime|methodOverride|express\.Router)\s*\(|^(?:upload|multer\([^)]*\))\s*\.\s*(?:single|array|fields|none|any)\s*\(/;
/**
 * The first middleware in front of a route (or of what a use() covers) that is not known to be harmless: a function whose name HereWide does not know may
 * check sign-in (requireSignIn, ensureLoggedIn, your own gate), so such a route is never suggested for everybody. Null when there is none.
 */
function unreadMiddleware(args: string[], text: string): string | null {
  for (const a of args) {
    if (!a || /^['"`]/.test(a) || HARMLESS.test(a) || neverAsksWho(a, text)) continue;
    return a.replace(/\s+/g, ' ').slice(0, 40);
  }
  return null;
}

function resolveModule(root: string, fromDir: string, spec: string): string | null {
  const base = join(root, fromDir, spec);
  const stem = base.replace(/\.(?:[cm]?js)$/, '');
  for (const c of [base, ...['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.tsx', '.jsx'].map((e) => stem + e), ...['index.ts', 'index.js', 'index.mjs'].map((i) => join(base, i))]) {
    try { if (statSync(c).isFile()) return relative(root, c).split('\\').join('/'); } catch { /* next */ }
  }
  return null;
}
const moduleOf = (file: string, text: string, esm: boolean): 'esm' | 'cjs' => (/\.mjs$|\.mts$/.test(file) ? 'esm' : /\.cjs$|\.cts$/.test(file) ? 'cjs' : /^\s*import\s/m.test(text) ? 'esm' : /\brequire\s*\(/.test(text) ? 'cjs' : esm ? 'esm' : 'cjs');

function openapiFiles(root: string, files: string[]): OpenApiFile[] {
  const out: OpenApiFile[] = [];
  for (const file of files) {
    const name = file.split('/').at(-1)!;
    if (!/^(openapi|swagger|api-docs|api)([.-][\w.-]*)?\.(json|ya?ml)$/i.test(name) || file.split('/').length > 4) continue;
    const yaml = /\.ya?ml$/i.test(name);
    const text = readYours(join(root, file));
    if (text === null) continue;
    if (yaml) { if (/^\s*(openapi|swagger)\s*:/m.test(text)) out.push({ file, format: 'yaml', operations: (text.match(/^\s+operationId\s*:/gm) ?? []).length, error: 'YAML: convert it to JSON first (HereWide reads JSON only, so it needs nothing else installed)' }); continue; }
    let spec: unknown;
    try { spec = JSON.parse(text); } catch { continue; }
    if (typeof spec !== 'object' || spec === null || !('paths' in spec)) continue;
    const s = spec as { openapi?: unknown; swagger?: unknown; paths?: Record<string, Record<string, { operationId?: unknown }>> };
    if (typeof s.openapi !== 'string' && typeof s.swagger !== 'string') continue;
    let n = 0;
    for (const item of Object.values(s.paths ?? {})) if (item && typeof item === 'object') for (const m of ['get', 'head', 'post', 'put', 'patch', 'delete']) if (typeof item[m]?.operationId === 'string') n++;
    out.push({ file, format: 'json', operations: n, ...(typeof s.openapi === 'string' && s.openapi.startsWith('3.') ? {} : { error: 'Swagger 2.0: convert it to OpenAPI 3 first' }) });
  }
  return out;
}

/** Files of a framework that serve /api/actions or below it, without folders that are no part of the address: (shop). */
const AT_ACTIONS: Array<[string, RegExp]> = [
  ['next', /^(?:src\/)?(?:app\/api\/actions\/(?:.+\/)?route|pages\/api\/actions(?:\/.+)?)\.[cm]?[jt]sx?$/],
  ['@sveltejs/kit', /^src\/routes\/api\/actions\/(?:.+\/)?\+server\.[cm]?[jt]s$/],
  ['nuxt', /^server\/(?:routes\/)?api\/actions(?:[./].+)?\.[cm]?[jt]s$/],
  ['astro', /^src\/pages\/api\/actions(?:\/.+)?\.[cm]?[jt]s$/],
];
function takenFiles(root: string, files: string[], deps: Set<string>): Discovery['taken'] {
  const at = AT_ACTIONS.find(([d]) => deps.has(d));
  return !at ? [] : files.flatMap((file) => {
    const plain = file.replace(/\([^/)]*\)\//g, '');
    if (!at[1].test(plain)) return [];
    const text = readSmall(join(root, file)) ?? '';
    // Next.js refuses a route at the address itself, and a second catch-all, beside the one that HereWide writes, whoever wrote them.
    const beside = at[0] === 'next' && /(?:app\/api\/actions\/(?:\[\.\.\.[^/]+\]\/)?route|pages\/api\/actions(?:\/index|\/\[\.\.\.[^/]+\])?)\.\w+$/.test(plain);
    return !beside && /herewide|\.http\(\s*['"]\/api\/actions/i.test(text) ? [] : [{ path: '/api/actions', file, line: lineAt(text, Math.max(0, text.search(/^export\b/m))) }];
  });
}

/** The project's own files and the follower of its code, for whoever needs both: reading them once is most of the time this takes. */
export interface Opened { files: string[]; code: ReturnType<typeof reader> }
/**
 * What the handler of a read answers, from its own text: JSON or a page only where that is plainly seen and nothing else is. A helper, a controller in another file, a value
 * whose content is not written there, a redirect or a stream is "unseen". Answers with an error status say nothing.
 */
function answersWith(r: DiscoveredRoute): 'json' | 'page' | 'unseen' {
  const whole = HANDLER.get(r) ?? '', call = /^\s*[\w$]+\s*\.\s*(?:get|head)\s*\(/.exec(whole), text = blankComments(call ? parenArgs(whole, call[0].length - 1) : whole), code = blankComments(text, true);
  const params = (/\(([^()]*)\)\s*(?::[^={]+)?(?:=>|\{)/.exec(code)?.[1] ?? /(?:^|,)\s*(?:async\s+)?([\w$]+)\s*=>/.exec(code)?.[1] ?? '').split(',').flatMap((x) => /^\s*([\w$]+)/.exec(x)?.[1] ?? []).slice(0, 2);
  const to = [...new Set([...params, 'res', 'response', 'reply', 'Response', 'NextResponse'])].map((n) => n.replace(/\$/g, '\\$')).join('|'), isJson = /application\/json/.test(text), html = /^['"`]\s*</;
  let json = false, page = /\btext\/html\b/.test(text), other = /(?<![\w$.])(?:permanentRedirect|redirect)\s*\(/.test(code);
  const said = (value: string, sends: boolean): void => { if (html.test(value)) page = true; else if (isJson || (sends && /^[{[]/.test(value))) json = true; else other = true; };
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:(?:${to})((?:\s*\.\s*[\w$]+\s*\([^()]*(?:\([^()]*\)[^()]*)*\))*)\s*\.\s*(jsonp?|send|end|write|body|text|render|view|html|sendFile|sendStatus|redirect|download|format|pipe)|(json)|new\s+(Response|NextResponse))\s*\(`, 'g'))) {
    const open = m.index + m[0].length - 1, args = topArgs(parenArgs(text, open)), first = args[0] ?? '', verb = m[2] ?? m[3] ?? 'body', before = text.slice(m.index, open);
    if (/\.\s*(?:status|code)\s*\(\s*[45]\d\d\s*\)/.test(before) || /^[45]\d\d$|\bstatus\s*:\s*[45]\d\d\b/.test(args[1] ?? '') || (verb === 'sendStatus' && /^[45]/.test(first)) || (verb === 'end' && !first)) continue;
    if (/^jsonp?$/.test(verb)) { if (first) json = true; } else if (/^(?:render|view|html)$/.test(verb) || /\.\s*type\s*\(\s*['"](?:text\/)?html['"]/.test(before)) page = true;
    else if (/^(?:send|end|write|body|text)$/.test(verb)) said(first, verb === 'send'); else other = true;
  }
  // Koa: ctx.body = { … }. Fastify, Nuxt and Hono: what the handler itself returns.
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])(?:${to})\s*\.\s*body\s*=(?!=)\s*`, 'g'))) said(text.slice(m.index + m[0].length), true);
  const at = Math.max(0, code.search(/\bexport\s+default\b/)), body = /=>\s*(?=[({[])|\bfunction\b[^{]*(?=\{)/.exec(code.slice(at)), from = body ? at + body.index + body[0].length : -1;
  if (from >= 0) { if (/^(?:\(\s*\{|\[)/.test(code.slice(from))) json = true; let deep = 0; for (let i = from; i < code.length; i++) { if ('([{'.includes(code[i]!)) deep++; else if (')]}'.includes(code[i]!)) { if (--deep === 0) break; } else if (deep === 1 && /^\breturn\s*[{[]/.test(code.slice(i, i + 40)) && !/[\w$.]/.test(code[i - 1] ?? '')) json = true; } }
  // The answer handed on to a function of yours, which may send anything.
  const res = params[1]; if (res && new RegExp(String.raw`[(,]\s*${res.replace(/\$/g, '\\$')}\s*[,)]`).test(code.replace(/\([^()]*\)\s*(?::[^={]+)?(?:=>|\{)/g, ''))) other = true;
  return json && !page && !other ? 'json' : page && !json ? 'page' : 'unseen';
}
/** An app of a server framework made in a file. */
const MAKES_APP = /=\s*(?:(?:express|[Ff]astify)\s*(?:<[^>(]*>)?\(|new\s+(?:Hono|Koa)\b)/;
/**
 * Folders below that have a package.json and a server of their own, such as admin/ or mock/, beside a server in this folder that uses nothing of theirs: other
 * projects, whose routes are not this website's. Empty where this folder has no server of its own.
 */
export function serversBelow(root: string, files: string[]): string[] {
  const all = files.filter((f) => f.endsWith('/package.json')).map((f) => dirname(f)), folders = all.filter((b) => !all.some((x) => b.startsWith(`${x}/`))); if (!folders.length) return [];
  const inside = (f: string) => folders.find((b) => f.startsWith(`${b}/`)), code = files.filter((f) => CODE.test(f) && !/\.(?:test|spec|d)\./.test(f)).map((f) => ({ f, text: blankComments(readSmall(join(root, f)) ?? '') }));
  const here = code.filter((x) => !inside(x.f)); if (!here.some((x) => MAKES_APP.test(x.text) || (/\bcreateServer\s*\(\s*[A-Za-z_$][\w$]*\s*\)/.test(x.text) && !/^(?:scripts?|bin|tools)\//.test(x.f)))) return [];
  return folders.filter((b) => code.some((x) => inside(x.f) === b && MAKES_APP.test(x.text)) && !here.some((x) => x.text.includes(`/${b}/`)));
}
/** The files of this project: without those of another one in a folder below. */
export function filesHere(root: string): string[] {
  const files: string[] = []; walk(root, root, 0, files);
  const others = serversBelow(root, files); return others.length ? files.filter((f) => !others.some((b) => f.startsWith(`${b}/`))) : files;
}
export function discover(dir: string, opened?: Opened): Discovery {
  const root = resolve(dir);
  let pkg: { type?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { /* none */ }
  const deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  const d = detectProject(root);
  const files = opened?.files ?? filesHere(root);
  const esm = pkg.type === 'module';
  const routes: DiscoveredRoute[] = [];
  const skipped: Discovery['skipped'] = [];
  const mounts: Mount[] = [];
  const taken: Discovery['taken'] = takenFiles(root, files, deps);
  const nextAppDir = deps.has('next') ? ['src/app', 'app'].find((x) => existsSync(join(root, x))) ?? null : null;
  if (nextAppDir) nextAppRoutes(root, nextAppDir, files, routes, skipped);
  if (deps.has('next')) nextPagesRoutes(root, files, routes, skipped);
  const code = opened?.code ?? reader(root, { ...pkg.dependencies, ...pkg.devDependencies }, files);
  const unread = new Set<DiscoveredRoute>();
  /** A handler that leaves "who is asking?" to the project's own code (`await resolveActor(request)`) is as protected as one that says it itself. */
  const follow = (): void => {
    for (const r of routes) {
      const own = HANDLER.get(r);
      if (own === undefined || r.sensitive.some(isSignInReason)) continue;
      const a = code.asksWho(r.file, own);
      if (a.asks) r.sensitive.push(SIGNED_IN);
      else if (a.unread) { unread.add(r); const at = LOADED.get(r); if (at) r.sensitive.push(behindSignIn(at)); }
    }
  };
  follow();
  if (deps.has('next')) {
    const mw = nextMiddleware(root, code.inFront);
    // Where the front only refreshes sessions, a route is behind sign-in when what it does could not be followed to the end.
    if (mw) for (const r of routes) if (mw.covers(r.path) && !r.sensitive.some(isSignInReason) && (!mw.refresh || unread.has(r))) r.sensitive.push(behindSignIn(mw.file));
  }
  const fileKind: FileKind | null = nextAppDir || deps.has('next') ? null : deps.has('@sveltejs/kit') ? 'sveltekit' : deps.has('nuxt') ? 'nuxt' : deps.has('astro') ? 'astro' : null;
  if (fileKind) {
    (fileKind === 'sveltekit' ? sveltekitRoutes : fileKind === 'nuxt' ? nuxtRoutes : astroRoutes)(root, files, routes, skipped);
    follow();
    const gate = frontGate(root, files, fileKind);
    if (gate) for (const r of routes) if (!r.sensitive.some(isSignInReason)) r.sensitive.push(behindSignIn(gate));
  }
  serverRoutes(root, files, deps, routes, skipped, mounts, esm, taken);
  follow();
  // A body handed on whole is read where it is taken apart.
  for (const r of routes) if (r.kind === 'change' && !r.body && !r.form) { const f = bodyFields(code, (x) => readYours(join(root, x)), r.file, HANDLER.get(r) ?? ''); if (f.length) r.body = f; }
  // node:http: createServer(app) with a named handler.
  for (const file of files) {
    if (!CODE.test(file) || /\.(test|spec|d)\./.test(file)) continue;
    const text = readYours(join(root, file));
    const m = text ? /\bcreateServer\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(text) : null;
    if (m && text && !/from\s+['"]next['"]/.test(text)) mounts.push({ kind: 'node', file, line: lineAt(text, m.index), ident: m[1]!, module: moduleOf(file, text, esm) });
  }
  const has = (k: ServerKind) => mounts.some((m) => m.kind === k);
  const kind: ServerKind | null = nextAppDir ? 'next-app' : deps.has('next') ? 'next-pages' : fileKind ? fileKind
    : has('express') || deps.has('express') ? 'express' : has('fastify') || deps.has('fastify') ? 'fastify' : has('hono') || deps.has('hono') ? 'hono' : has('koa') || deps.has('koa') ? 'koa' : has('node') ? 'node' : null;
  const candidates = kind && !isFileKind(kind) ? mounts.filter((m) => m.kind === kind) : [];
  // Said in the words that every reader of these reasons already takes for a check in front of a route, and one for staff.
  for (const r of routes) if (refusesCustomers(HANDLER.get(r) ?? '')) r.sensitive.push(behindSignIn('a check for staff in its own code, in front of everything it does'));
  for (const r of routes) if (r.kind === 'read') { const a = answersWith(r); if (a !== 'json') r[a] = true; }
  const seen = new Set<string>();
  const unique = routes.filter((r) => { const k = `${r.method} ${r.path}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return {
    server: kind ? { kind, name: NAMES[kind] } : null,
    typescript: d.typescript,
    packageManager: d.packageManager,
    esm,
    nextAppDir,
    openapi: openapiFiles(root, files),
    routes: unique,
    skipped,
    taken,
    mount: candidates.length === 1 ? candidates[0]! : null,
  };
}

/** At most `max` characters, ended at a word (never mid-word), with … when something was left out. */
export function cut(t: string, max: number): string {
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const at = head.lastIndexOf(' ');
  return `${(at > max * 0.5 ? head.slice(0, at) : head).replace(/[\s,;:.\-–]+$/, '')}…`;
}

/** An action defined in code: actions.define({ name: '…', … }), read as text only (nothing is run). Values are set only when they are literals. */
export interface CodeAction { name: string; file: string; line: number; access?: string; risk?: string; description?: string }
/** Index of the `}` that closes the `{` at `open`, skipping strings, template text and comments; -1 when it does not close. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) return -1; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}
/** The top-level `key: 'literal'` of an object literal's text (nested objects and functions are skipped). */
function topLiterals(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  let depth = 0;
  for (let i = 1; i < body.length - 1; i++) {
    const c = body[i]!;
    if (c === '/' && body[i + 1] === '/') { const e = body.indexOf('\n', i); if (e < 0) break; i = e; continue; }
    if (c === '/' && body[i + 1] === '*') { const e = body.indexOf('*/', i + 2); if (e < 0) break; i = e + 1; continue; }
    if (c === '{' || c === '[' || c === '(') { depth++; continue; }
    if (c === '}' || c === ']' || c === ')') { depth--; continue; }
    if (c === '"' || c === "'" || c === '`') { for (i++; i < body.length && body[i] !== c; i++) if (body[i] === '\\') i++; continue; }
    if (depth !== 0 || !/[A-Za-z_$]/.test(c) || /[\w$.]/.test(body[i - 1] ?? ' ')) continue;
    const m = /^([A-Za-z_$][\w$]*)\s*:\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`([^`$\\]*)`)\s*(?=[,}\n\r]|$)/.exec(body.slice(i, i + 800));
    if (m) { out[m[1]!] = m[2] ?? m[3] ?? m[4] ?? ''; i += m[0].length - 1; }
    else { const id = /^[A-Za-z_$][\w$]*/.exec(body.slice(i))![0]; i += id.length - 1; }
  }
  return out;
}
/** After these a "/" begins a pattern, not a division. */
const BEFORE_PATTERN = /(?:^|=>|(?<!\+)\+|(?<!-)-|[(,=:[!&|?{;*%~^]|\b(?:return|typeof|case|in|of|delete|void|throw|new|else|do|await|yield))\s*$/;
/** The text with its comments blanked (same length, so offsets and lines hold); strings and patterns left alone, or, with `strings`, what is in them blanked too. */
export function blankComments(text: string, strings = false): string {
  const blank = (t: string) => t.replace(/[^\n]/g, ' ');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? text.length : e; out += ' '.repeat(end - i); i = end - 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? text.length : e + 2; out += blank(text.slice(i, end)); i = end - 1; continue; }
    if (c === '/' && BEFORE_PATTERN.test(out.slice(-24))) {
      let j = i + 1, inside = false; for (; j < text.length && text[j] !== '\n' && (inside || text[j] !== '/'); j++) { if (text[j] === '\\') j++; else if (text[j] === '[') inside = true; else if (text[j] === ']') inside = false; }
      if (text[j] === '/') { out += strings ? `/${blank(text.slice(i + 1, j))}/` : text.slice(i, j + 1); i = j; continue; }
    }
    if (c === '"' || c === "'" || c === '`') { let j = i + 1; for (; j < text.length && text[j] !== c; j++) if (text[j] === '\\') j++; const all = text.slice(i, j + 1); out += strings && all.length > 1 ? `${c}${blank(all.slice(1, -1))}${all.at(-1)!}` : all; i = j; continue; }
    out += c;
  }
  return out;
}
const CODE_FILE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
/** Every actions.define({ name: '…' }) call in the project's own source files (never node_modules or tests), as far as plain text shows. */
const TYPE_ARGS = '(?:<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>)?';
const DEFINE_CALL = new RegExp(`\\.define\\s*${TYPE_ARGS}\\s*\\(`), DEFINE_OPEN = new RegExp(`\\b[A-Za-z_$][\\w$]*\\s*\\.\\s*define\\s*${TYPE_ARGS}\\s*\\(\\s*\\{`, 'g');
export function findCodeActions(dir: string): CodeAction[] {
  const root = resolve(dir);
  const files: string[] = [];
  walk(root, root, 0, files);
  const found: CodeAction[] = [];
  for (const file of files) {
    if (!CODE_FILE.test(file) || /\.d\.ts$/.test(file)) continue;
    const raw = readYours(join(root, file));
    const text = raw ? blankComments(raw) : null;
    // define<Input, Result>(…): the types between < and > may hold < and > of their own, two deep (define<Record<string, unknown>, Order>). One written
    // so was passed over without a word, and `actions check` listed two of three actions (a coding assistant's install, 25 December 2026).
    if (!text || !DEFINE_CALL.test(text)) continue;
    for (const m of text.matchAll(DEFINE_OPEN)) {
      const open = m.index! + m[0].length - 1;
      const end = closing(text, open);
      if (end < 0) continue;
      const lit = topLiterals(text.slice(open, end + 1));
      if (!lit.name) continue;
      found.push({ name: lit.name, file, line: lineAt(text, m.index!), ...(lit.access ? { access: lit.access } : {}), ...(lit.risk ? { risk: lit.risk } : {}), ...(lit.description ? { description: cut(lit.description, 120) } : {}) });
    }
  }
  return found;
}

/** The port the application listens on, when the files say so reliably: a dev/start script (-p, --port, PORT=), PORT in .env.example; else null. */
export function findPort(dir: string): number | null {
  const root = resolve(dir);
  const ok = (n: string | undefined): number | null => { const v = Number(n); return n && Number.isInteger(v) && v >= 1024 && v <= 65535 ? v : null; };
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    const s = pkg.scripts ?? {};
    for (const k of ['dev', 'start']) {
      const t = typeof s[k] === 'string' ? (s[k] as string) : '';
      const v = ok(/(?:^|\s)(?:-p|--port)(?:\s+|=)(\d{2,5})\b/.exec(t)?.[1]) ?? ok(/\bPORT=(\d{2,5})\b/.exec(t)?.[1]);
      if (v) return v;
    }
  } catch { /* none */ }
  for (const f of ['.env.example', '.env.sample', '.env.development', '.env.local.example']) {
    const t = readYours(join(root, f));
    const v = t ? ok(/^\s*PORT\s*=\s*['"]?(\d{2,5})\b/m.exec(t)?.[1]) : null;
    if (v) return v;
  }
  return null;
}
