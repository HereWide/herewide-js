/**
 * How a website signs its own customers in, and which of its pages belong to a signed-in customer: read from the code as text (nothing is run, nothing is sent).
 * Each answer says what HereWide can set up by itself, what needs the developer's decision, and what cannot be connected safely yet. What is found is offered to
 * nobody: an area opens to assistants only when the developer says so in herewide.actions.json, and to one of them only when a customer allows it.
 */
import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join } from 'node:path';
import { blankComments, discover, filesHere, findPort, handlerText, isSignInReason, nextPath, notForCustomers, parenArgs, readSmall, sensitiveWords, topArgs, walk, type Discovery } from './discover-actions';
import { answersIn } from './discover-answers';
import { asYours } from './own-lines';
import { reader } from './discover-reach';

export type LoginKind = 'supabase' | 'express-session' | 'passport' | 'next-auth' | 'better-auth' | 'clerk' | 'iron-session' | 'jwt-cookie' | 'provider' | 'browser-only' | 'none';
/** ready: HereWide can connect it by itself. decide: it works with a few lines only the developer can write. not-yet: not safely, today. */
export type Readiness = 'ready' | 'decide' | 'not-yet';
export interface Login {
  kind: LoginKind; name: string; state: Readiness;
  /** One sentence for the developer: why it is not ready. */
  why?: string;
  /** Your sign-in's cookies, where the code says their names. */
  cookies: string[];
  /** express-session: the field of the session that holds the customer's id. */
  field?: string;
  /** The session plainly holds one id there, whatever else is still open. */
  holds?: true;
  /** Where your customers sign in, and how it is told where to go back to. */
  signIn: { path: string; file: string; back: string | null } | null;
}
export interface FoundArea { offered: false; title: string; description: string; risk: 'read' | 'write' | 'purchase'; pages: string[]; from: string; sensitive?: string[]; needs?: string; /** The names its form or request has, as the code reads them, and whether it is sent as JSON: for assistants without a browser here. */ fields?: string[]; json?: true; /** Names in the address it goes on to that say it was not done. */ notDone?: string[]; /** What it counts as in HereWide when it was done. */ outcome?: string }
export interface SiteCode { root: string; files: string[]; deps: Record<string, string>; /** A file as it is on disk. */ read: (file: string) => string | null; /** The same without the lines HereWide's installer added. */ yours: (file: string) => string | null; found: Discovery; code: ReturnType<typeof reader>; nextMajor: number | null; front: { file: string; role: 'none' | 'refresh' | 'gate' } | null }

const CODE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const TEST = /(?:^|\/)(?:tests?|__tests__|e2e|cypress|stories)\/|\.(?:test|spec|stories|d)\.[cm]?[jt]sx?$/;

export function siteCode(dir: string): SiteCode {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try { pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as typeof pkg; } catch { /* none */ }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const files = filesHere(dir);
  const code = reader(dir, deps, files);
  const kept = new Map<string, string | null>();
  const read = (f: string) => { if (!kept.has(f)) kept.set(f, readSmall(join(dir, f))); return kept.get(f)!; };
  // The version that is installed, else the one asked for.
  let nextMajor: number | null = null;
  if (deps.next) { let v = deps.next; try { v = (JSON.parse(readFileSync(join(dir, 'node_modules/next/package.json'), 'utf8')) as { version: string }).version; } catch { /* not installed */ } const m = /(\d+)/.exec(v); nextMajor = m ? Number(m[1]) : null; }
  const at = deps.next ? ['proxy', 'src/proxy', 'middleware', 'src/middleware'].flatMap((b) => ['ts', 'js', 'mjs', 'tsx'].map((e) => `${b}.${e}`)).find((f) => existsSync(join(dir, f))) : undefined;
  const yours = (f: string) => { const t = read(f); return t === null ? null : asYours(t); };
  return { root: dir, files: files.filter((f) => CODE.test(f) && !TEST.test(f)), deps, read, yours, found: discover(dir, { files, code }), code, nextMajor, front: at ? { file: at, role: code.inFront(at) } : null };
}

/* ------------------------------------------------------------------------------------------------ the sign-in page */

const SIGN_IN_PATHS = ['/login', '/log-in', '/signin', '/sign-in', '/auth/login', '/auth/signin', '/auth/sign-in', '/account/login', '/accounts/login', '/users/login', '/user/login', '/customer/login', '/members/login'];
const BACK = 'next|redirectTo|redirect_to|returnTo|return_to|returnUrl|return_url|redirectUrl|redirect_url|redirect|callbackUrl|callback_url|continue|from';
const BACK_READ = [
  new RegExp(String.raw`(?:searchParams|params|query)\b(?:\s*\(\s*\))?[^;\n]{0,40}?(?:\.get\(\s*['"]|\[\s*['"]|\??\.)(${BACK})\b`),
  new RegExp(String.raw`searchParams\b[^;]{0,160}?[{,;]\s*(${BACK})\s*\??\s*[:,}]`),
  new RegExp(String.raw`\{[^{}]*\b(${BACK})\b[^{}]*\}\s*=\s*(?:await\s+)?(?:props\.)?(?:searchParams|(?:req|request)\.query)\b`),
];
export function findSignIn(s: SiteCode): Login['signIn'] {
  const pages = new Map<string, string>();
  for (const f of s.files) { const p = pageOf(s, f); if (p) pages.set(p, f); }
  for (const r of s.found.routes) if (r.method === 'GET' && !pages.has(r.path)) pages.set(r.path, r.file);
  const path = SIGN_IN_PATHS.find((p) => pages.has(p));
  if (!path) return null;
  const file = pages.get(path)!;
  const folder = file.slice(0, file.lastIndexOf('/') + 1);
  // The page itself first, then what lies beside it, then the project's other sign-in files (its form is often a component of its own).
  const near = [file, ...s.files.filter((f) => f !== file && folder !== '' && f.startsWith(folder)), ...s.files.filter((f) => !f.startsWith(folder || '\0') && /(?:log-?in|sign-?in|auth)[^/]*$/i.test(f))];
  for (const f of near.slice(0, 40)) { const t = s.read(f); if (t) for (const re of BACK_READ) { const m = re.exec(t); if (m) return { path, file, back: m[1]! }; } }
  return { path, file, back: null };
}
/** Auth.js brings a sign-in page of its own, which goes back to `callbackUrl` on this site, unless the project names another one (`pages: { signIn }`). */
function authPage(s: SiteCode): Login['signIn'] {
  const file = s.files.find((f) => /(?:^|\/)api\/auth\/\[\.\.\.nextauth\](?:\/route)?\.[jt]sx?$/.test(f));
  if (!file) return null;
  const own = s.files.map((f) => ({ file: f, path: /\bpages\s*:\s*\{[^{}]*?\bsignIn\s*:\s*['"](\/[^'"?#]*)['"]/.exec(s.read(f) ?? '')?.[1] })).find((x) => x.path);
  return own ? { path: own.path!, file: own.file, back: null } : { path: '/api/auth/signin', file, back: 'callbackUrl' };
}
function pageOf(s: SiteCode, file: string): string | null {
  const app = s.found.nextAppDir;
  if (app && file.startsWith(`${app}/`) && /\/page\.(?:[jt]sx?)$/.test(file)) { const p = nextPath(file.slice(app.length + 1).split('/').slice(0, -1)); return 'path' in p ? p.path.replace(/(?<=.)\/$/, '') : null; }
  return null;
}

/* ------------------------------------------------------------------------------------------------ how customers sign in */

/** Sign-in services whose own code keeps the session, found by the package that does it: HereWide cannot show an assistant to them yet. */
const PROVIDERS: Array<[RegExp, string]> = [[/^(?:@auth0\/nextjs-auth0|express-openid-connect)$/, 'Auth0'], [/^@workos-inc\//, 'WorkOS'], [/^@kinde-oss\//, 'Kinde']];
/** The same where the project may as well have a session of its own beside it, which comes first. */
const PARTS: Array<[RegExp, string]> = [[/^firebase-admin$/, 'Firebase'], [/^@fastify\/session$/, '@fastify/session']];
/** Where firebase-admin says who is signed in. The same package also sends notifications and keeps data, on websites without any sign-in. */
const FIREBASE_SIGN_IN = /['"]firebase-admin\/auth['"]|\bverify(?:IdToken|SessionCookie)\s*\(|\bgetAuth\s*\(|\.\s*auth\s*\(/;
const named = (s: SiteCode, list: typeof PROVIDERS): string | null => list.find(([re]) => Object.keys(s.deps).some((d) => re.test(d)))?.[1] ?? null;

/** The frameworks this command writes into. Everything else is connected by hand. */
const WIRED = new Set(['next-app', 'express']);
/** Server frameworks whose routes HereWide does not read, by their package. NestJS runs on Express or Fastify, and is neither to its developer. */
const BY_PACKAGE: Array<[RegExp, string]> = [[/^@nestjs\/core$/, 'NestJS'], [/^@adonisjs\/core$/, 'AdonisJS'], [/^@hapi\/hapi$/, 'hapi'], [/^restify$/, 'Restify'], [/^elysia$/, 'Elysia'], [/^h3$/, 'h3'], [/^polka$/, 'Polka'], [/^@react-router\/dev$/, 'React Router'], [/^@remix-run\/(?:node|serve|express|react)$/, 'Remix']];
/** The server framework of this website, where this command cannot connect customers' sign-in by itself. null: it can, or no framework was found. */
export function notWired(s: SiteCode): string | null {
  const kind = s.found.server?.kind;
  if (kind === 'next-app') return null;
  const other = BY_PACKAGE.find(([re]) => Object.keys(s.deps).some((d) => re.test(d)))?.[1];
  if (other && (!kind || kind === 'node' || other === 'NestJS' || other === 'Remix' || other === 'React Router')) return other;
  return kind && !WIRED.has(kind) ? s.found.server!.name : null;
}
/** What to do there: the way by hand first, and what works beside it. */
export function byHand(l: Pick<Login, 'kind' | 'name'>, name: string, /** What has to be run before the documents are there. */ first: string | null): string[] {
  const measure = 'See what people and AI assistants do on your website: npx herewide install';
  return [`Connect your sign-in by hand: node_modules/herewide/docs/frameworks.md, "Koa, Fastify and Hono by hand"${/^(?:Koa|Fastify|Hono)$/.test(name) ? '' : `, shows the calls to make in ${name} too`}${first ? `. The file comes with the package: ${first}` : ''}`,
    ...(l.kind === 'clerk' || l.kind === 'provider' || l.kind === 'browser-only' ? whatNow(l).filter((x) => x !== measure) : []), measure];
}

/** What works on this website today, where assistants cannot act for its customers yet: a command, or a sentence for the coding assistant. */
export function whatNow(l: Pick<Login, 'kind' | 'name'>): string[] {
  const again = 'then run npx herewide install --products assistants --dry-run and show me what it found.', paste = (x: string) => `Paste this to your coding assistant: "${x}"`;
  const measure = 'See what people and AI assistants do on your website: npx herewide install';
  const own = (user: string) => `Write what a customer's assistant may do as actions, in place of website pages: npx herewide actions init --dry-run shows the start. ${user} Your customers then allow each assistant on a page of your own website: node_modules/herewide/docs/frameworks.md, "Clerk (and the other providers above)"`;
  if (l.kind === 'clerk') return [own('Clerk says who is signed in: createActions({ user: async () => { const { userId } = await auth(); return userId ? { id: userId } : null; }, … }).'), measure];
  if (l.kind === 'provider') return [own(`${l.name} says who is signed in: user in createActions({ user, … }) asks its own session check, and gives { id } or null.`), measure];
  // Neither is ever "not yet" for another reason than the version of Next.js.
  if (l.kind === 'supabase' || l.kind === 'jwt-cookie') return [paste(`Upgrade this project to Next.js 16 or later, rename middleware to proxy as its upgrade guide says, run the tests and the build, ${again}`), measure];
  if (l.kind === 'browser-only') return [paste(`Our server does not know which customer is signed in. Keep the sign-in session in an httpOnly cookie that the server checks on every page and request of a customer, with our sign-in provider's own server package, ${again}`), measure];
  return ['Offer what anybody may do, such as looking up times and prices: npx herewide actions init --dry-run', measure, paste(`Our customers do sign in on this website. Show me which server code decides who is signed in, make that one function every customer page asks, ${again}`)];
}

export function findLogin(s: SiteCode): Login {
  const l = loginOf(s);
  // What runs in front of an older Next.js runs apart from your server, so it cannot know an assistant, and would send each one to your sign-in page. Where a
  // service's own code keeps the session, an upgrade alone would not help: that is the answer then. A service's package beside another sign-in changes nothing.
  if (s.found.server?.kind !== 'next-app' || !s.front || s.nextMajor === null || s.nextMajor >= 16) return l;
  if (l.kind === 'supabase' || l.kind === 'clerk' || l.kind === 'provider' || (l.kind === 'browser-only' && named(s, PROVIDERS))) return l;
  return { cookies: [], signIn: findSignIn(s), kind: 'jwt-cookie', name: 'next-auth' in s.deps || '@auth/core' in s.deps ? 'Auth.js (NextAuth)' : 'better-auth' in s.deps ? 'Better Auth' : 'a sign-in of your own', state: 'not-yet', why: `it needs Next.js 16 or later, whose proxy runs on your server (this project has ${s.nextMajor}, and ${s.front.file} in front of its pages)` };
}
function loginOf(s: SiteCode): Login {
  const has = (n: string) => n in s.deps;
  const signIn = findSignIn(s);
  const express = s.found.server?.kind === 'express';
  const base = { cookies: [] as string[], signIn };
  const all = (re: RegExp) => s.files.some((f) => re.test(s.read(f) ?? ''));
  if (has('@supabase/ssr')) {
    const name = 'Supabase Auth';
    if (s.found.server?.kind !== 'next-app') return { ...base, kind: 'supabase', name, state: 'decide', why: 'HereWide sets this up by itself in Next.js with the App Router; elsewhere it takes a few lines' };
    if ((s.nextMajor ?? 0) < 16) return { ...base, kind: 'supabase', name, state: 'not-yet', why: `it needs Next.js 16 or later, whose proxy runs on your server (this project has ${s.nextMajor ?? 'an unknown version'})` };
    return { ...base, kind: 'supabase', name, state: 'ready' };
  }
  const provider = named(s, PROVIDERS), clerk = has('@clerk/nextjs') || has('@clerk/express') || has('@clerk/backend');
  const other = (name: string): Login => ({ ...base, kind: 'provider', name, state: 'not-yet', why: `${name}'s own code says who is signed in, and HereWide cannot show it an assistant yet. HereWide Actions work with it` });
  if (clerk) return { ...base, kind: 'clerk', name: 'Clerk', state: 'not-yet', why: 'Clerk\'s own code asks Clerk who is signed in, so an assistant cannot be shown to it without Clerk\'s part. HereWide Actions work with it (user: from Clerk\'s auth())' };
  const both = (...names: string[]) => names.flatMap((n) => [n, `__Secure-${n}`]);
  if (has('next-auth') || has('@auth/core')) return { ...base, signIn: signIn ?? authPage(s), cookies: [...both('authjs.session-token', 'authjs.session-token.0', 'authjs.session-token.1'), ...both('next-auth.session-token', 'next-auth.session-token.0', 'next-auth.session-token.1')], kind: 'next-auth', name: 'Auth.js (NextAuth)', state: 'decide', why: 'your pages call auth() themselves, so each page that assistants may use asks through one line' };
  if (has('better-auth')) return { ...base, cookies: both('better-auth.session_token', 'better-auth.session_data'), kind: 'better-auth', name: 'Better Auth', state: 'decide', why: 'your pages call auth.api.getSession() themselves, so each page that assistants may use asks through one line' };
  if (has('express-session') && express) {
    const name = sessionCookie(s), cookies = name.cookie ? [name.cookie] : [], unnamed = `the name of the session's cookie is not known: ${'why' in name ? name.why : ''}`;
    if (has('passport')) {
      const id = s.files.map((f) => /serializeUser\s*\(([\s\S]{0,300})/.exec(s.read(f) ?? '')?.[1]).filter(Boolean).map((t) => /\(\s*null\s*,\s*(?:[\w$]+|\(\s*[\w$]+\s+as\s+[\w$.]+\s*\))\s*!?\.\s*([\w$]+)\s*\)/.exec(t!)?.[1]);
      const l: Login = { ...base, kind: 'passport', name: 'Passport with express-session', cookies, field: 'passport', state: 'ready' };
      if (id.length !== 1 || !id[0]) return { ...l, state: 'decide', why: 'serializeUser does not plainly keep one id, so say what your session holds' };
      return cookies.length ? { ...l, holds: true } : { ...l, holds: true, state: 'decide', why: unnamed };
    }
    const fields = new Map<string, string>();
    for (const f of s.files) for (const m of (s.read(f) ?? '').matchAll(/\b(?:req|request)\.session\.([A-Za-z_$][\w$]*)\s*=(?!=)\s*([^;\n]+)/g)) if (/user|customer|account|member|uid/i.test(m[1]!) && !/^(?:null|undefined|false|''|"")/.test(m[2]!.trim())) fields.set(m[1]!, m[2]!.trim());
    const l: Login = { ...base, kind: 'express-session', name: 'express-session', cookies, state: 'ready' };
    if (fields.size !== 1) return { ...l, state: 'decide', why: fields.size ? `your session keeps ${[...fields.keys()].join(', ')}: say which of them says who is signed in` : 'it is not plain which field of the session says who is signed in' };
    const [[field, value]] = [...fields] as [[string, string]];
    if (value.startsWith('{') || !/(?:\bid|Id|_id|ID|uid)\s*(?:\)|$)|\.id\b/.test(value)) return { ...l, field, state: 'decide', why: `your session keeps more than an id in ${field}, so say how it is made from a customer` };
    return cookies.length ? { ...l, field, holds: true } : { ...l, field, holds: true, state: 'decide', why: unnamed };
  }
  if (has('iron-session')) return { ...base, kind: 'iron-session', name: 'iron-session', state: 'decide', why: 'your pages read the session themselves, so the function that does it asks through one line' };
  const server = s.found.server !== null;
  if (server && (has('jsonwebtoken') || has('jose') || has('cookie-session') || has('lucia')) && all(/cookies?\b/i)) return { ...base, cookies: ownCookies(s), kind: 'jwt-cookie', name: 'a sign-in of your own (a cookie)', state: 'decide', why: 'only you know how a request becomes a customer in your code' };
  const kept = named(s, PARTS), part = kept === 'Firebase' && !has('firebase') && !all(FIREBASE_SIGN_IN) ? null : kept;
  if (has('firebase') && part === 'Firebase') return other(part);
  if (has('@supabase/supabase-js') || has('firebase') || has('@auth0/auth0-react') || has('@clerk/clerk-react')) return { ...base, kind: 'browser-only', name: 'a sign-in kept in the browser only', state: 'not-yet', why: 'your server does not know who is signed in, and permissions are only worth something when a server enforces them' };
  if (server && signIn && all(/\bcookies?\b/i)) return { ...base, cookies: ownCookies(s), kind: 'jwt-cookie', name: 'a sign-in of your own (a cookie)', state: 'decide', why: 'only you know how a request becomes a customer in your code' };
  if (provider ?? part) return other((provider ?? part)!);
  // Somebody signs in here: "no customer sign-in" would be wrong, whatever keeps it.
  if (signIn) return { ...base, cookies: ownCookies(s), kind: 'jwt-cookie', name: 'a sign-in of your own', state: 'decide', why: `HereWide found your sign-in page (${signIn.path}) and could not read what your code keeps for a customer who is signed in` };
  return { ...base, kind: 'none', name: 'no customer sign-in', state: 'not-yet', why: 'no sign-in for customers was found, so there is nobody for an assistant to act for. Actions for everybody still work' };
}

/** The cookies your own code sets for the server only (httpOnly), by the names written there. */
function ownCookies(s: SiteCode): string[] {
  const names = new Set<string>();
  for (const f of s.files) for (const m of (s.read(f) ?? '').matchAll(/\.(?:set|cookie)\(\s*['"]([\w.-]{1,80})['"]([^;]{0,400})/g)) if (/\bhttpOnly\s*:\s*true/.test(m[2]!)) names.add(m[1]!);
  return [...names].slice(0, 8);
}

/* ------------------------------------------------------------------------------------------------ a value your code writes plainly */

/** Code without its comments; text in quotes stays as it is. */
const uncommented = (t: string): string => t.replace(/'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith('/') ? ' ' : m));
/** `key` of an object as it is written, without its braces: its value; undefined where it is plainly not there; null where a spread or the like may change it. */
function optionOf(object: string, key: string): string | null | undefined {
  let value: string | null | undefined;
  for (const x of topArgs(object)) {
    const m = /^(?:([\w$]+)|(['"])([^'"]+)\2)\s*(?::\s*([\s\S]+))?$/.exec(x);
    if (!m) { if (/^\.\.\.|^\[/.test(x)) value = null; continue; }
    if ((m[1] ?? m[3]) === key) value = m[4]?.trim() ?? key;
  }
  return value;
}
/** What a name stands for where it is declared once and never given anything else: the expression, and the file it is in. Follows a simple import. */
function declared(s: SiteCode, file: string, name: string, depth = 0): { file: string; is: string } | null {
  const t = uncommented(s.yours(file) ?? ''), n = name.replace(/\$/g, '\\$');
  const made = [...t.matchAll(new RegExp(String.raw`(?<![\w$.])const\s+${n}\s*(?::[^=;\n]+)?=(?!=)\s*`, 'g'))];
  if (made.length > 1) return null;
  const asked = made.length ? /^require\(\s*['"]([^'"]+)['"]\s*\)(?:\s*\.\s*([\w$]+))?\s*(?=;|\n|$)/.exec(t.slice(made[0]!.index! + made[0]![0].length)) : null;
  if (made.length && !asked) {
    const rest = t.slice(made[0]!.index! + made[0]![0].length);
    // Object.freeze({…}) is the same object.
    const wrap = /^Object\s*\.\s*freeze\s*\(\s*/.exec(rest)?.[0].length ?? 0, from = rest.slice(wrap);
    return { file, is: from.startsWith('{') ? `{${parenArgs(from, 0)}}` : /^[^;\n]*/.exec(from)![0].trim() };
  }
  if (depth > 3) return null;
  const outside = (spec: string, wanted: string | null): { file: string; is: string } | null => {
    const at = s.code.fileOf(spec, file); if (!at) return null;
    const u = uncommented(s.yours(at) ?? '');
    if (wanted !== null) {
      if (new RegExp(String.raw`(?<![\w$.])const\s+${wanted.replace(/\$/g, '\\$')}\s*(?::[^=;\n]+)?=(?!=)`).test(u)) return declared(s, at, wanted, depth + 1);
      const said = new RegExp(String.raw`(?:^|[;\s])(?:module\s*\.\s*)?exports\s*\.\s*${wanted.replace(/\$/g, '\\$')}\s*=(?!=)\s*([^;\n]+)`).exec(u)?.[1]; if (said) return { file: at, is: said.trim() };
    }
    const all = /(?:module\s*\.\s*exports\s*=(?!=)|export\s+default)\s*/.exec(u); if (!all) return null;
    const rest = u.slice(all.index + all[0].length), whole = rest.startsWith('{') ? { file: at, is: `{${parenArgs(rest, 0)}}` } : /^[\w$]+(?=\s*(?:;|\n|$))/.test(rest) ? declared(s, at, /^[\w$]+/.exec(rest)![0], depth + 1) : null;
    if (wanted === null || !whole) return whole;
    const one = whole.is.startsWith('{') ? optionOf(whole.is.slice(1, -1), wanted) : null;
    return one ? { file: whole.file, is: one } : null;
  };
  for (const m of t.matchAll(/(?:\bimport\s+(?!type\b)(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"])|(?:\b(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\))/g))
    for (const part of (m[1] ?? m[3])!.split(',')) { const x = /^\s*([\w$]+)(?:\s*(?:\bas\b|:)\s*([\w$]+))?\s*$/.exec(part); if (x && (x[2] ?? x[1]) === name) return outside((m[2] ?? m[4])!, x[1]!); }
  if (asked) return outside(asked[1]!, asked[2] ?? null);
  const one = new RegExp(String.raw`\bimport\s+${n}\s*(?:,[^'"]*)?\s+from\s*['"]([^'"]+)['"]`).exec(t); if (one) return outside(one[1]!, null);
  return null;
}
/** The text an expression stands for, where the code writes it out: 'sid', a constant, config.cookieName. null: it is made while the website runs, or cannot be followed. */
function plainText(s: SiteCode, file: string, is: string, depth = 0): string | null {
  const x = is.trim().replace(/\s+as\s+(?:const|string)$/, ''), said = /^(['"`])([^'"`\\$]*)\1$/.exec(x)?.[2];
  if (said !== undefined || depth > 4) return said ?? null;
  const parts = /^([\w$]+)((?:\s*\.\s*[\w$]+)*)$/.exec(x); if (!parts) return null;
  let at = declared(s, file, parts[1]!); if (!at) return null;
  for (const key of parts[2]!.split('.').map((k) => k.trim()).filter(Boolean)) {
    const value: string | null | undefined = at.is.startsWith('{') ? optionOf(at.is.slice(1, at.is.lastIndexOf('}')), key) : null; if (!value) return null;
    at = { file: at.file, is: value };
  }
  return at.is === x && at.file === file ? null : plainText(s, at.file, at.is, depth + 1);
}
/** The names a file has for express-session itself. */
const SESSION_NAMES = /\bimport\s+(?!type\b)(?:\*\s*as\s+)?([\w$]+)\s*(?:,\s*\{[^}]*\}\s*)?from\s*['"]express-session['"]|\bimport\s+([\w$]+)\s*=\s*require\(\s*['"]express-session['"]\s*\)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['"]express-session['"]\s*\)/;
/** The name of the session's cookie, where one place makes the session and says it plainly. A file that only uses express-session for a store or a type makes none. */
function sessionCookie(s: SiteCode): { cookie: string } | { cookie: null; why: string } {
  const no = (why: string) => ({ cookie: null, why }) as const, made: Array<{ file: string; args: string }> = [];
  for (const f of s.files) {
    const t = uncommented(s.yours(f) ?? ''); if (!t.includes('express-session')) continue;
    const m = SESSION_NAMES.exec(t), name = m?.[1] ?? m?.[2] ?? m?.[3];
    const calls = [...t.matchAll(new RegExp(String.raw`(?:${name ? `(?<![\\w$.])${name.replace(/\$/g, '\\$')}|` : ''}require\(\s*['"]express-session['"]\s*\))\s*\(`, 'g'))];
    for (const c of calls) { const open = c.index! + c[0].length - 1, args = parenArgs(t, open); if (t[open + args.length + 1] !== ')') return no(`the options in ${f} are longer than HereWide reads`); made.push({ file: f, args: args.trim().replace(/,$/, '') }); }
  }
  if (!made.length) return no('no call of express-session was found that HereWide can read');
  if (made.length > 1) return no(`the session is made in more than one place (${[...new Set(made.map((x) => x.file))].join(', ')})`);
  const { file, args } = made[0]!, given = topArgs(args);
  if (given.length !== 1) return given.length ? no(`the options in ${file} are not one plain object`) : { cookie: 'connect.sid' };
  const as = given[0]!.replace(/\}\s+(?:as|satisfies)\s+[\w$.]+$/, '}'), options = as.startsWith('{') ? { file, is: as } : /^[\w$]+$/.test(as) ? declared(s, file, as) : null;
  if (!options?.is.startsWith('{')) return no(`the options in ${file} are not written out there`);
  const name = optionOf(options.is.slice(1, options.is.lastIndexOf('}')), 'name');
  if (name === undefined) return { cookie: 'connect.sid' };
  if (name === null) return no(`the options in ${options.file} take in others (...), which may name it`);
  const text = plainText(s, options.file, name);
  return text && /^[\w.-]+$/.test(text) ? { cookie: text } : no(`"name" in ${options.file} is ${/^[\w$.\s]{1,60}$/.test(name) ? `${name}, which HereWide could not follow to plain text` : 'worked out while your website runs'}`);
}

/* ------------------------------------------------------------------------------------------------ the address on this computer */

export interface LocalAddress { port: number; /** Where it is written. null: nothing says it, so it is a guess. */ from: string | null }
/** The ports in the project's own code: those it falls back to where PORT is not set, those it listens on, and how many times anything listens. */
function portsIn(s: SiteCode): { listens: Map<number, string>; defaults: Map<number, string>; calls: number } {
  const ENV = String.raw`\benv\s*(?:\.\s*PORT\b|\[\s*['"]PORT['"]\s*\])`, listens = new Map<number, string>(), defaults = new Map<number, string>(); let calls = 0;
  const add = (to: Map<number, string>, n: string | undefined, file: string) => { const p = portOf(n); if (p && !to.has(p)) to.set(p, file); };
  for (const f of s.files) {
    if (/(?:^|\/)(?:scripts?|bin|tools|mocks?|fixtures?)\//.test(f)) continue;
    const t = uncommented(s.yours(f) ?? ''); calls += [...t.matchAll(/\.\s*listen\s*\(/g)].length;
    for (const m of t.matchAll(new RegExp(String.raw`${ENV}\s*\)?\s*(?:\?\?|\|\||\?[^:;\n]{1,80}:)\s*(?:Number\(\s*)?['"\x60]?(\d{2,5})\b`, 'g'))) add(defaults, m[1], f);
    for (const m of t.matchAll(/\bPORT\s*=\s*['"]?(\d{2,5})['"]?[^{}]*\}\s*=\s*process\s*\.\s*env\b/g)) add(defaults, m[1], f);
    for (const m of t.matchAll(/\.\s*listen\s*\(\s*(?:\{[^{}]*?\bport\s*:\s*)?(?:(\d{2,5})\b|([A-Za-z_$][\w$]*)\s*[,)}])/g)) {
      if (m[1]) add(listens, m[1], f); else { const d = declared(s, f, m[2]!); if (d && /^\d+$/.test(d.is)) add(listens, d.is, d.file); }
    }
  }
  return { listens, defaults, calls };
}
const portOf = (n: string | undefined): number | null => { const v = Number(n); return n && v >= 80 && v <= 65535 ? v : null; };
/** Every port seen in the code, with the file, and how many times anything listens: one of each, or nobody can say from it where the website answers. */
export const portsSeen = (s: SiteCode): { ports: Map<number, string>; calls: number } => { const { listens, defaults, calls } = portsIn(s); return { ports: new Map([...listens, ...defaults]), calls }; };
/** The port the website listens on here, where the project says it plainly. */
export function localAddress(s: SiteCode): LocalAddress {
  const ok = portOf; let scripts: Record<string, unknown> = {};
  try { scripts = (JSON.parse(s.read('package.json') ?? '{}') as { scripts?: Record<string, unknown> }).scripts ?? {}; } catch { /* none */ }
  for (const k of ['dev', 'start']) { const t = typeof scripts[k] === 'string' ? scripts[k] as string : '', p = ok(/(?:^|\s)(?:-p|--port)(?:\s+|=)(\d{2,5})\b/.exec(t)?.[1] ?? /\bPORT=(\d{2,5})\b/.exec(t)?.[1]); if (p) return { port: p, from: `"${k}" in package.json` }; }
  if (s.found.server?.kind === 'next-app') return { port: findPort(s.root) ?? 3000, from: 'Next.js' };
  const { listens, defaults } = portsIn(s);
  // Two servers in one project: nothing here says which is the website.
  const found = defaults.size ? defaults : listens;
  if (found.size === 1) { const [port, file] = [...found][0]!; return { port, from: file }; }
  const example = findPort(s.root); if (example) return { port: example, from: 'your example settings' };
  const readme = ['README.md', 'readme.md', 'Readme.md', 'README'].map((f) => readSmall(join(s.root, f))).find((t) => t !== null) ?? '';
  const said = [...new Set([...readme.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b/g)].map((m) => m[1]!))];
  const port = said.length === 1 ? ok(said[0]) : null;
  return port ? { port, from: 'README.md' } : { port: 3000, from: null };
}

export interface SessionUse { /** Where app.use(session(…)) starts and ends. */ start: number; end: number; app: string }
/** The one `app.use(session({…}))` of a file: what goes before it and after it. */
export function sessionUse(text: string): SessionUse | null {
  const name = /import\s+([\w$]+)\s+from\s+['"]express-session['"]|(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['"]express-session['"]\s*\)/.exec(text);
  if (!name) return null;
  const uses = [...text.matchAll(new RegExp(String.raw`^[ \t]*([A-Za-z_$][\w$]*)\s*\.\s*use\s*\(\s*${(name[1] ?? name[2])!.replace(/\$/g, '\\$')}\s*\(`, 'gm'))];
  if (uses.length !== 1) return null;
  const m = uses[0]!;
  const open = text.indexOf('(', text.indexOf('use', m.index));
  const args = parenArgs(text, open);
  const end = open + args.length + 2;
  if (text[end - 1] !== ')') return null; // longer than is read: not plain
  return { start: m.index!, end, app: m[1]! };
}

/* ------------------------------------------------------------------------------------------------ what your code has already */

/** How your own code looks a customer up by id, as the customers file can do it too. */
export interface Lookup { /** Where you do it now. */ seen: string; /** The file it is in, and what to import from it: by name, as the default, or all of it. */ file: string; name: string; as: 'named' | 'default' | 'all'; cjs: boolean; /** What follows the name: '(id)', '.findUser(id)'. */ call: string }
/** The one function of yours that says who is signed in, asked by every page that needs to know: a data access layer, as Next.js shows it. */
export interface OwnUser { file: string; name: string; cached: boolean; lookup: Lookup | null }

const PERSON = /user|customer|member|account|client|patient|guest|person|viewer/i;
const NOT_A_LOOKUP = /orders?\b|bookings?|appointments?|update|delete|remove|save|create|insert|session|count|^set|^log|^is[A-Z]|^has[A-Z]/i;
/** What a lookup is called: findUser, getById, users.get, userById, prisma.user.findUnique, customers.byId. Anything else may do something to the customer it is given, and every request of an assistant asks it. */
const A_LOOKUP = /^(?:find|get|load|fetch|read|look_?up|retrieve|select)(?![a-z])|(?:By|by|_by_?)(?:Id|ID|id|_id|Pk|PK|Uid|UID)$|^by_?id$|^(?:user|customer|member|account|client|patient|guest|person|viewer)$/;
/** findByIdAndDelete, getAndTouch: more than looking. */
const AND_MORE = /And[A-Z]|_and_/;
/** Your own check of whether somebody may still come in: a lookup without it would let an assistant in for a customer you have blocked. */
const STILL_WELCOME = /block|\bban|suspend|disabled|deactivat|\b(?:in|is_?)?active\b|archived|deleted|locked|\.status\b|expired|revoked/i;
/** Names the customers file has already. */
const TAKEN = /^(?:access|accounts|agentAccount|agentid|assistants|assistantsFirst|chatgpt|claude|customerById|dirname|existsSync|folderOf|id|idFrom|inCode|isAgent|join|loginCookies|nodeRequest|plan|planFile|readFileSync|sessionSignIn|signInProviders|siteAddress|standInSession|whoIsSignedIn)$/;
/** The call in `body` that gives a customer for an id, where the function is your own and the id is all it needs. `id`: how the id is written there. */
function lookupIn(s: SiteCode, file: string, body: string, id: string, seen: string | null = null, anyName = false): Lookup | null {
  const whole = s.yours(file) ?? '', line = (t: string) => `${file}:${(whole.slice(0, Math.max(0, whole.indexOf(t))).match(/\n/g)?.length ?? 0) + 1}`;
  for (const m of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)((?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g)) {
    const said = `${m[1]}${m[2]}`.replace(/\s+/g, '');
    const parts = said.split('.');
    if (TAKEN.test(m[1]!) || parts.some((w) => NOT_A_LOOKUP.test(w) || AND_MORE.test(w)) || !A_LOOKUP.test(parts.at(-1)!) || !(anyName || PERSON.test(said))) continue;
    const args = parenArgs(body, m.index! + m[0].length - 1).trim();
    const plain = new RegExp(`^(?:(?:String|Number)\\()?(?:${id})\\)?$`).test(args);
    // { where: { id: session.userId } }: names, plain values and the id, and nothing else of yours.
    const rest = args.replace(new RegExp(`(?<![\\w$.])(?:${id})(?![\\w$])`, 'g'), '0').replace(/(['"])[^'"]*\1/g, '0').replace(/[A-Za-z_$][\w$]*\s*:/g, '').replace(/\b(?:true|false|null)\b/g, '');
    if (!plain && !(args.startsWith('{') && rest !== args && !/[A-Za-z_$]/.test(rest))) continue;
    const as = s.found.typescript ? 'id as never' : 'id';
    const call = `${m[2]!.replace(/\s+/g, '')}(${plain ? as : args.replace(new RegExp(`(?<![\\w$.])(?:${id})(?![\\w$])`, 'g'), as).replace(/\s+/g, ' ')})`;
    const root = m[1]!.replace(/\$/g, '\\$'), found = (name: string, how: Lookup['as'], spec: string | null, cjs = false): Lookup | null => { const at = spec === null ? file : s.code.fileOf(spec, file); return at ? { seen: seen ?? line(`${m[0]}`), file: at, name, as: how, cjs, call } : null; };
    const named = new RegExp(`\\bimport\\s+(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*['"]([^'"]+)['"]`, 'g');
    for (const i of whole.matchAll(named)) for (const n of i[1]!.split(',')) { const x = /^\s*(?!type\s)([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(n); if (x && (x[2] ?? x[1]) === m[1] && !x[2]) return found(x[1]!, 'named', i[2]!); }
    const one = new RegExp(`\\bimport\\s+(\\*\\s*as\\s+)?${root}\\s*(?:,[^'"]*)?\\s+from\\s*['"]([^'"]+)['"]`).exec(whole); if (one) return found(m[1]!, one[1] ? 'all' : 'default', one[2]!);
    const all = new RegExp(`(?:const|let|var)\\s+${root}\\s*=\\s*require\\(\\s*['"]([^'"]+)['"]\\s*\\)\\s*;?\\s*(?:\\r?\\n|$)`).exec(whole); if (all) return found(m[1]!, 'default', all[1]!, true);
    const part = [...whole.matchAll(/(?:const|let|var)\s+\{([^}]*)\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)].find((x) => x[1]!.split(',').some((n) => n.trim() === m[1])); if (part) return found(m[1]!, 'named', part[2]!, true);
    if (new RegExp(`^export\\s+(?:async\\s+)?(?:function\\s*\\*?|const|let|class)\\s+${root}\\b`, 'm').test(whole)) return found(m[1]!, 'named', null);
  }
  return null;
}
const AN_ID = String.raw`[\w$]+\??\.(?:user\??\.)?(?:userId|user_id|customerId|accountId|memberId|sub|uid|id)`;

/** Passport and express-session: the lookup that your own sign-in does for the id in the session. */
export function sessionLookup(s: SiteCode, login: Login): Lookup | null {
  if (login.kind === 'passport') for (const f of s.files) {
    const t = s.yours(f) ?? '', at = /\.\s*deserializeUser\s*\(/.exec(t); if (!at) continue;
    const body = parenArgs(t, at.index + at[0].length - 1), given = /^\s*(?:async\s+)?(?:function\s*[\w$]*\s*)?\(?\s*(?:[\w$]+\s*(?::[^,]+)?,\s*)?([\w$]+)\s*(?::[^,)]+)?,\s*[\w$]+\s*(?::[^,)]+)?\)?\s*(?:=>|\{)/.exec(body);
    return given && !STILL_WELCOME.test(body) ? lookupIn(s, f, body.slice(given[0].length), given[1]!.replace(/\$/g, '\\$'), `passport.deserializeUser in ${f}`, true) : null;
  }
  if (login.kind === 'express-session' && login.field) for (const f of s.files) { const l = lookupIn(s, f, s.yours(f) ?? '', String.raw`(?:req|request)\.session\??\.${login.field}`); if (l) return l; }
  return null;
}
/** The words for an account that may no longer come in, in code and in a schema. */
const STATE = String.raw`(?:is_?|has_?)?(?:block(?:ed)?|banned|suspended|disabled|deactivated|archived|locked|closed|deleted)(?:_?(?:at|on|reason))?|(?:is_?)?active|account_?status`;
const A_PERSON = String.raw`(?:users?|customers?|members?|accounts?|clients?|patients?|guests?|people|persons?|profiles?)`;
/**
 * Where your code or your schema says that a customer's account can be closed or blocked, and the look-up does not ask. null: nothing here says so, or it does ask.
 * Rather once too often than once too few: it only decides whether the developer is asked.
 */
export function accountCanEnd(s: SiteCode, lookup: Lookup): { at: string; word: string } | null {
  const own = s.yours(lookup.file) ?? '', called = (/([\w$]+)\(/.exec(lookup.call.replace(/^\(/, `${lookup.name}(`))?.[1] ?? lookup.name).replace(/\$/g, '\\$');
  const defined = new RegExp(String.raw`(?:function\s+|const\s+|let\s+|[{,]\s*|^\s*(?:async\s+)?)${called}\s*(?:[=:(])[\s\S]{0,600}?(?=\n\S|\n\s*\n|$)`, 'm').exec(own)?.[0] ?? '';
  if (new RegExp(String.raw`(?<![A-Za-z])(?:${STATE})(?![A-Za-z])|\.status\b`, 'i').test(defined)) return null;
  const word = new RegExp(String.raw`(?<![A-Za-z])(${STATE})(?![A-Za-z])`, 'i');
  const near = new RegExp(String.raw`(?<![A-Za-z])${A_PERSON}(?![A-Za-z])`, 'i'), block = new RegExp(String.raw`(?:^|\s)(?:model|interface|type|class|create\s+table(?:\s+if\s+not\s+exists)?|(?:const|let)\s+\w+\s*=\s*\w*table\s*\()\s*["'\`\w.]*${A_PERSON}["'\`]?\b`, 'i');
  const schemas: string[] = []; walk(s.root, s.root, 0, schemas);
  for (const f of [...s.files.filter((x) => !/(?:^|\/)herewide-/.test(x)), ...schemas.filter((x) => /\.(?:prisma|sql)$/.test(x))]) {
    const lines = (CODE.test(f) ? s.yours(f) : s.read(f))?.split('\n') ?? []; let inside = 0;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!; if (/^\s*(?:\/\/|\*|\/\*|--|#)/.test(l)) continue;
      if (block.test(l)) inside = 40; else if (/^\s*[})]/.test(l)) inside = 0;
      const m = word.exec(l); if (m && (inside > 0 || near.test(l.replace(/(['"`])[^'"`]*\s[^'"`]*\1/g, (q) => (/\b(?:select|update|where|from)\b/i.test(q) ? q : "''"))))) return { at: `${f}:${i + 1}`, word: m[1]! };
      if (inside) inside--;
    }
  }
  return null;
}
/** getUser, currentCustomer, viewer, whoami: a function that is asked who it is. Not touchUser or refreshAccount. */
const GIVES_A_PERSON = /^(?:(?:get|fetch|load|read|find|look_?up|retrieve)_?\w*(?:user|customer|member|account|client|patient|guest|person|viewer|profile|me)|(?:(?:current|my|the|this|session|signed_?in|logged_?in|auth(?:ed|enticated)?)_?)?(?:user|customer|member|account|client|patient|guest|person|viewer|profile|me)|who_?am_?i)$/i;
/** The function every signed-in page asks, when there is exactly one and it is plainly that. `used`: the pages and handlers that need a customer. */
export function ownUser(s: SiteCode, used: string[]): OwnUser | null {
  const found: OwnUser[] = [];
  for (const file of s.files) {
    if (/(?:^|\/)(?:page|layout|route|proxy|middleware|template|error|loading)\.\w+$|(?:^|\/)herewide-/.test(file)) continue;
    const text = s.yours(file); if (!text || !/from\s+['"]next\/headers['"]/.test(text) || /^\s*['"]use client['"]/.test(text)) continue;
    const lines = text.split('\n');
    lines.forEach((l, i) => {
      const m = /^export\s+const\s+([\w$]+)\s*=\s*(cache\(\s*)?async\s*\(\s*\)\s*(?::[^=]+)?=>/.exec(l) ?? /^export\s+()?async\s+function\s+([\w$]+)\s*\(\s*\)/.exec(l); if (!m) return;
      const name = l.includes('function') ? m[2]! : m[1]!, end = lines.findIndex((x, j) => j > i && /^(?:export|const|let|var|function|async\s+function|class|type|interface|import)\b/.test(x)), body = lines.slice(i, end < 0 ? undefined : end).join('\n');
      // It reads the visitor's cookies and gives a person. One that sends people away, or gives a session, is another function.
      if (!GIVES_A_PERSON.test(name) || AND_MORE.test(name) || /(?:Ids?|_id|Count)$/.test(name)) return;
      if (!/\b(?:cookies|headers)\s*\(\s*\)/.test(body) || /\bredirect\s*\(|\bthrow\b|\bunauthorized\s*\(/.test(body) || /^require|^verify|^set|^delete|^create/i.test(name)) return;
      if (new RegExp(`(?<![\\w$.])${name}\\b(?!\\s*\\()`).test(lines.filter((_, j) => j !== i).join('\n').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) return; // given to something as a value: not plainly this
      const lookup = STILL_WELCOME.test(body) ? null : lookupIn(s, file, body.slice(l.length), AN_ID, `your own ${name}() in ${file}`);
      found.push({ file, name, cached: l.includes('cache('), lookup });
    });
  }
  const asks = (u: OwnUser) => used.some((f) => new RegExp(`(?<![\\w$.])${u.name}\\s*\\(`).test(s.code.everything(f)));
  const yes = found.filter(asks);
  // An account without an id by that name could not be named in a permission.
  return yes.length === 1 && s.files.some((f) => /\b\w*(?:user|customer|account|member|me|viewer)\w*\??\.id\b/i.test(s.yours(f) ?? '')) ? yes[0]! : null;
}

/* ------------------------------------------------------------------------------------------------ the areas of a website */

/** Pages of the sign-in itself, and pages for staff: never proposed. */
const OF_SIGN_IN = /(?:^|\/)(?:log-?in|log-?out|sign-?(?:in|up|out)|register|forgot(?:-password)?|reset(?:-password)?|mfa|2fa|otp|verify(?:-email)?|callback|auth|oauth|api\/auth)(?:\/|$)/i;
const OF_STAFF = /(?:^|\/)(?:admin|administrator|staff|internal|backoffice|back-office|ops|cms|superuser|moderation)(?:\/|$)/i;
const CAREFUL: Array<[RegExp, string]> = [[/security|password|passkey|2fa|mfa/i, 'security settings'], [/payment|billing|(?<!(?:loyalty|library|gift|member|membership|business|post|score|report)[-_]?)(?<![a-z])cards?(?![a-z])|(?:credit|debit)cards?|bank|payout|iban/i, 'payment details'], [/api-?keys?|tokens?|webhooks?/i, 'keys'], [/verif|identity|passport|kyc|insolvency/i, 'identity or legal documents'], [/delete|close-account|erase/i, 'deletes something'], [/profile|address|personal/i, 'personal details'], [/(?:^|[/_-])(?:teams?|members?|users?|roles?)(?:[/_-]|$)/i, 'other people\'s access'],
  [/medical|patient|prescription|diagnos|clinical|therap|disabilit|health-?(?:records?|data|history|insurance)/i, 'health'], [/salar(?:y|ies)|payroll|payslip|wages?(?:[/_-]|$)|(?:^|[/_-])(?:tax(?:es)?|income)(?:[/_-]|$)/i, 'pay or tax'], [/wallet|(?:^|[/_-])(?:transfers?|withdrawals?|send-?money)(?:[/_-]|$)/i, 'moves money'], [/criminal|biometric|ethnic|religio|sexual/i, 'very personal details'], [/(?:^|[/_-])(?:child(?:ren)?|kids?|pupils?)(?:[/_-]|$)/i, 'about a child']];
/** A change of where somebody is reached is a change of who can sign in as them. */
const REACHED_AT = /(?:^|[/_-])(?:e-?mail|phone|mobile)(?:-?(?:address|number))?(?:[/_-]|$)/i;
const PAYS = /(?:^|\/)(?:checkout|purchase|buy|pay|payment|place-?order|subscribe|top-?up|donat(?:e|ion)|deposit|bid|pledge|tip|gift-?card|invest|credit)s?(?:\/|$)/i;
/** Code that takes money. A booking without it is one that is paid for later, or never. */
const TAKES_MONEY = /\b(?:stripe|paypal|braintree|adyen|klarna|mollie|squareup|gocardless|worldpay|opayo|sagepay|razorpay|paddle|checkout\.com|lemonsqueezy)\b|\bpaymentIntents?\b|\bcharge(?:Card|Customer)?\s*\(|\b(?:take|make|create|capture|collect|authori[sz]e)Payment\s*\(/i;
const UNDOES = /(?:^|\/)(?:cancel|refund|return|delete|remove|withdraw)(?:\/|$)/i;
/** A payment provider's own package, whoever uses it here. */
const PAYMENT_PACKAGE = /stripe|paypal|braintree|adyen|klarna|mollie|square|gocardless|worldpay|opayo|sagepay|razorpay|paddle|lemonsqueezy|checkout-sdk|medusa|shopify|payload-.*payment/i;
/** A request to another server, which may take the money there. */
const ASKS_ELSEWHERE = /\bfetch\s*\(|\baxios\b|\bgot\s*[.(]|\bundici\b|\bhttps?\s*\.\s*request\s*\(|\bky\s*[.(]/;
/** Something people book or order, which some websites have paid for at once. */
const MAY_COST = /(?:^|\/)(?:book|booking|reserve|reservation|appointment|order|ticket)s?(?:\/|$)/i;
/** What is charged for later, by an invoice or a card on file, whether or not any code here says so. */
const CHARGED_LATER = /(?:^|\/)(?:upgrade|downgrade|renew|renewal|extend|extension|re-?order|rebook|resume|reactivate|add-?on|upsell)s?(?:\/|$)/i;
/** What somebody pays for month by month: a change of it may change what they pay, unless it only stops it. */
const PAID_FOR = /(?:^|\/)(?:plan|tier|subscription|membership|package)s?(?:\/|$)/i, ONLY_STOPS = /(?:^|\/)(?:pause|cancel|stop|end|leave)\/?$/i;
/** A yes to a price somebody named, or an order: owed, whoever takes the money and when. */
const COMMITS = /(?:^|\/)(?:accept|approve|confirm|submit|agree|sign|place|orders?)(?:\/[{[*:][^/]*)?\/?$/i;
/** Code that charges now, not only one that knows a payment provider. */
const CHARGES_NOW = /\bpaymentIntents?\b|\b(?:charges?|sessions|orders|payments?)\s*\.\s*(?:create|capture|confirm)\s*\(|\bcharge(?:Card|Customer)?\s*\(|\b(?:take|make|create|capture|collect|authori[sz]e)Payment\s*\(/i;

/** requireAdmin, isStaff, adminOnly, requireRole('admin'). Not a role that customers have too. */
const STAFF_WORD = /(?:^|[^a-z])(?:super_?)?(?:admin|staff|employee|moderator|superuser|backoffice)|Admin|Staff|Employee|Moderator|Super[Uu]ser|BackOffice/;
const forStaff = (said: string): boolean => STAFF_WORD.test(said) && !/['"](?:customer|user|member|client|patient|guest|buyer)s?['"]/i.test(said);
/** Code that turns everybody away who does not work for the business. */
function onlyStaff(text: string): boolean {
  for (const m of text.matchAll(/(?<![\w$.])(\w*(?:require|ensure|assert|authori[sz]e|check|verify|must|only|guard|restrict)\w*)\s*\(([^()]*)\)/gi)) if (!/function\s*$/.test(text.slice(Math.max(0, m.index - 12), m.index)) && forStaff(`${m[1]} ${m[2]}`)) return true;
  for (const m of text.matchAll(/\bif\s*\(/g)) {
    const at = m.index + m[0].length - 1, asked = parenArgs(text, at);
    if (/!/.test(asked) && forStaff(asked) && /^\s*\{?\s*(?:return\s+)?(?:await\s+)?(?:redirect|notFound|forbidden|unauthorized|throw|next|res\b|response\b|reply\b|NextResponse|Response|new\s+(?:Next)?Response|null)/.test(text.slice(at + asked.length + 2))) return true;
  }
  return false;
}

/** The one area of pages that everybody can see. */
export const LOOK_AROUND = 'Look around the website';
/** What any signed-in page has: it is the customer's own, and the customer is asked. */
const ITS_OWN = /^(?:personal data|sign-in|payment)$/;
/** Addresses for an app or another server, which bring a token of their own: a browser on the website never calls them. */
const FOR_APPS = /\/(?:mobile|native|ios|android|internal|partner|public-api)(?:\/|$)/i;

const words = (path: string) => path.split('/').filter((x) => x && !/^(?:[{[*]|v\d+$)/.test(x));
const star = (path: string) => path.replace(/\{\w+\}/g, '*');
/** Pages for everybody that say nothing about what is on offer. */
const SMALL_PRINT = /(?:^|\/)(?:privacy|terms|cookies?|legal|imprint|impressum|sitemap|robots|rss|feed|health|healthz|status|manifest|favicon|og|404|500|error|unsubscribe|webhooks?)(?:[-./]|$)/i;

const one = (w: string) => (/ies$/.test(w) ? w.replace(/ies$/, 'y') : /(?:ss|us|is)$/.test(w) ? w : /(?:[sc]h|x|ss|z)es$/.test(w) ? w.slice(0, -2) : w.replace(/s$/, ''));
const an = (w: string) => `${/^(?:[aeio]|u(?!ni|se))/.test(w) ? 'an' : 'a'} ${w}`;
const VERB = /^(?:accept|add|approve|archive|cancel|change|close|confirm|decline|delete|downgrade|edit|extend|join|leave|move|pause|pay|postpone|rebook|redeem|refund|remove|rename|renew|reopen|reorder|reschedule|restore|resume|return|save|send|skip|submit|update|upgrade|withdraw)$/;
/** What belongs to one customer, and is changed rather than made. */
const ONES_OWN = /^(?:account|addresse?s?|avatar|basket|billing|cart|contact|details?|e ?mail|language|notifications?|password|phone|preferences|profile|settings?|subscription|vehicle|wishlist)$/;
/** What HereWide counts it as, where the address says it plainly. A result is only counted where every answer in the code is understood (discover-answers.ts). */
const countsAs = (path: string, buys: boolean): { outcome?: string } => (/(?:^|\/)(?:book|booking|reserve|reservation|appointment)s?(?:\/|$)/i.test(path) ? { outcome: 'booking_confirmed' } : buys && /(?:^|\/)(?:order|checkout|buy|purchase)s?(?:\/|$)/i.test(path) ? { outcome: 'order_placed' } : /(?:^|\/)(?:enquiry|enquiries|inquiry|inquiries|quote|quotes|contact)(?:\/|$)/i.test(path) ? { outcome: 'enquiry_submitted' } : {});
const MAKES: Record<string, string> = { appointment: 'Make', booking: 'Make', reservation: 'Make', payment: 'Make', order: 'Place', message: 'Send', enquiry: 'Send', inquiry: 'Send', request: 'Send', ticket: 'Open', review: 'Write', comment: 'Write', note: 'Leave', quote: 'Ask for', refund: 'Ask for', callback: 'Ask for' };
/** What a request does, as a customer would say it, or null where its address does not say. */
function saidPlainly(method: string, path: string): string | null {
  const w = words(path.replace(/^\/api(?=\/)/, '')).map(spoken).filter((x) => !/^(?:my|me|new|create)$/.test(x)), last = w.at(-1), before = w.at(-2), single = /[{[*:][^/]*\/?[^/]*$/.test(path);
  if (!last) return null;
  if (VERB.test(last) && before) return `${last} ${ONES_OWN.test(before) ? `your ${before}` : single ? an(one(before)) : `your ${before}`}`;
  if (ONES_OWN.test(last)) return `${method === 'DELETE' ? 'delete' : 'change'} your ${last}`;
  if (method === 'DELETE') return `delete ${an(one(last))}`;
  if (method !== 'POST') return `change ${an(one(last))}`;
  if (/^(?:book|reserve)$/.test(last)) return before ? `${last} ${an(one(before))}` : `make a ${last === 'book' ? 'booking' : 'reservation'}`;
  if (/^(?:checkout|buy|purchase|place order)$/.test(last)) return 'buy what is in the basket';
  const thing = one(last), verb = MAKES[thing];
  return verb ? `${verb.toLowerCase()} ${an(thing)}` : null;
}
const spoken = (w: string) => w.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

/** Server actions that need no word: the ones that only sign people in, up or out, and the ones that already ask for an area. */
const settled = (code: string): boolean => {
  const names = [...code.matchAll(/\bexport\s+(?:async\s+function\s+|const\s+)(\w+)/g)].map((m) => m[1]!);
  return /website\s*\.\s*act\s*\(/.test(code) || (names.length > 0 && names.every((n) => /^(?:(?:do|handle)_?)?(?:sign|log)_?(?:in|out|up|on|off)|^(?:register|authenticate)(?:User|Customer)?$/i.test(n)));
};
/** Never a one-time token or a password: nobody hands those to an assistant. */
const fieldsOf = (names: string[] | undefined): { fields?: string[] } => { const f = (names ?? []).filter((n) => !/csrf|xsrf|_token$|^token$|passw|secret/i.test(n)).slice(0, 40); return f.length ? { fields: f } : {}; };
/** Turns away everything but JSON: 415, beside a look at the content type. */
const ONLY_JSON = /^(?=[\s\S]*\b415\b)[\s\S]*(?:\bis\s*\(\s*\[?\s*['"](?:application\/|\*\/)?json|application\/(?:[\w.-]+\+)?json)/;
const READS_BODY = /\b(?:req|request|ctx\.request)\s*\.\s*(?:body\b|(?:json|formData)\s*\()|\bc\.req\.(?:json|parseBody|formData)\s*\(/;
/** What a route is to be sent: whether the website refuses anything but JSON there, and whether a script of its own pages sends JSON there and no form does. */
function whatItTakes(s: SiteCode): { refuses: (r: SiteCode['found']['routes'][number]) => boolean; posts: (r: SiteCode['found']['routes'][number]) => boolean } {
  let gates: Array<{ file: string; line: number; prefix: string; app: boolean }> | null = null, texts: string[] | null = null;
  const inFront = () => (gates ??= s.files.flatMap((file) => {
    const t = blankComments(s.yours(file) ?? ''); if (!/\.\s*use\s*\(/.test(t)) return [];
    return [...t.matchAll(/\.\s*use\s*\(/g)].flatMap((m) => {
      const args = parenArgs(t, m.index + m[0].length - 1), on = /^\s*(['"`])([^'"`]*)\1/.exec(args)?.[2];
      if (!ONLY_JSON.test(args) && !topArgs(args).some((x) => /^[A-Za-z_$][\w$]*$/.test(x) && s.code.says(file, x, ONLY_JSON) && !s.code.says(file, x, /\bRouter\s*\(/))) return [];
      return [{ file, line: t.slice(0, m.index).split('\n').length, prefix: (on ?? /\.startsWith\(\s*['"`]([^'"`]+)/.exec(args)?.[1] ?? '').replace(/\/+$/, ''), app: /\bexpress\s*\(\s*\)/.test(t) }];
    });
  }));
  /** An address as a page writes it, with whatever stands for its {names}. */
  const written = (path: string) => path.split(/\{\w+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`(?:\$\{[^}]*\}|<%[^%]*%>|\{\{[^}]*\}\}|[^'"\x60/\s?]+)`);
  const pages = () => (texts ??= ((): string[] => { const all: string[] = []; walk(s.root, s.root, 0, all); return all.filter((f) => (CODE.test(f) && !TEST.test(f)) || /\.(?:html?|ejs|hbs|handlebars|njk|liquid|pug|vue|svelte|astro)$/.test(f)).slice(0, 1500).flatMap((f) => { const t = CODE.test(f) ? s.yours(f) : s.read(f); return t && /<form|application\/json|\baxios\b/i.test(t) ? [CODE.test(f) ? blankComments(t) : t] : []; }); })());
  return {
    refuses: (r) => s.code.says(r.file, handlerText(r), ONLY_JSON) || inFront().some((g) => (g.file === r.file ? g.line < r.line && r.path.includes(g.prefix) : g.app && (g.prefix === '' || `${r.path}/`.startsWith(`${g.prefix}/`)))),
    posts: (r) => {
      const at = written(r.path), form = new RegExp(String.raw`\baction\s*=\s*\{?\s*["'\x60]${at}["'\x60?]`); if (pages().some((t) => form.test(t))) return false;
      return pages().some((t) => [...t.matchAll(new RegExp(String.raw`([\w$.]+)\s*\(\s*["'\x60]${at}["'\x60]`, 'g'))].some((m) => {
        const name = m[1]!, open = m.index + name.length + /^\s*/.exec(t.slice(m.index + name.length))![0].length, method = new RegExp(String.raw`\bmethod\s*:\s*['"\x60]${r.method}`, 'i');
        if (/(?:^|\.)fetch$/.test(name)) { const args = parenArgs(t, open); return method.test(args) && /application\/json/i.test(args); }
        if (new RegExp(String.raw`(?:^|\.)${r.method}$`, 'i').test(name)) return /\baxios\b/.test(t) && !/\bFormData\b|\bURLSearchParams\b/.test(parenArgs(t, open));
        // A helper of the page's own, which sends JSON to whatever address it is given.
        const its = name.includes('.') ? null : new RegExp(String.raw`(?:\bfunction\s+${name.replace(/\$/g, '\\$')}\s*\(|\b(?:const|let|var)\s+${name.replace(/\$/g, '\\$')}\s*=\s*(?:async\b\s*)?(?:function\b|\())[\s\S]{0,800}`).exec(t)?.[0];
        return !!its && /\bfetch\s*\(/.test(its) && /application\/json/i.test(its) && method.test(its);
      }));
    },
  };
}
export function findAreas(s: SiteCode): { areas: Record<string, FoundArea>; staff: number; /** Each page that is nobody's to open as a customer, and why. */ leftOut: Array<{ page: string; why: string }>; /** Requests whose fields could not be read. */ noFields: string[]; /** Requests that are refused unless they are JSON. */ onlyJson: string[]; serverActions: string[]; /** Bookings and orders whose code takes no money that could be seen. */ maybe: string[]; /** Changes whose address does not say what they do. */ unclear: string[]; /** Pages that may do something as soon as they are opened. */ acts: string[]; /** Where the code itself charges. */ charges: string[] } {
  const areas: Record<string, FoundArea> = {}; const maybe: string[] = [], unclear: string[] = [], acts: string[] = [], charges: string[] = [], leftOut: Array<{ page: string; why: string }> = [], noFields: string[] = [], onlyJson: string[] = [];
  let staff = 0;
  const forOwn = (page: string, path: string): void => { staff++; leftOut.push({ page, why: OF_STAFF.test(path) || notForCustomers(path)?.kind === 'staff' ? 'its address is one for your staff' : 'your code lets only your staff in' }); };
  // A website without any payment provider cannot take money for a booking at once, unless it asks another server to.
  const couldPay = Object.keys(s.deps).some((d) => PAYMENT_PACKAGE.test(d)) || s.files.some((f) => TAKES_MONEY.test(s.yours(f) ?? ''));
  const careful = (method: string, path: string, file: string): string[] => [...new Set([...CAREFUL.filter(([re]) => re.test(path)).map(([, w]) => w), ...(method !== 'GET' && REACHED_AT.test(path) ? ['how they are reached and sign in'] : []), ...sensitiveWords(method, path, file).filter((w) => !isSignInReason(w) && !ITS_OWN.test(w) && !(w === 'refund' && !/refund/i.test(path)))])]; // to cancel is said in the area's own title, and the customer is asked for it
  const put = (base: string, a: FoundArea): void => { let n = base.replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '').slice(0, 50) || 'area'; for (let i = 2; areas[n]; i++) n = `${base.slice(0, 50)}_${i}`; areas[n] = a; };
  // Looking: the pages that ask who is signed in, a page and the pages of its single items together.
  const looks = new Map<string, { pages: string[]; from: string; sensitive: Set<string> }>();
  // What stands in front of a route of an Express app or router: the guard that was found, and every other one in its own file before it.
  const guards = (r: { file: string; line: number; path: string; sensitive: string[] }): boolean => {
    const lines = (s.yours(r.file) ?? '').split('\n'), from = (file: string, line: number) => { const t = (s.yours(file) ?? '').split('\n').slice(line - 1, line + 12).join('\n'), at = t.indexOf('('); return at < 0 ? '' : parenArgs(t, at); };
    for (const x of r.sensitive) { const at = /^behind sign-in middleware \((?:(.+):(\d+)\)$|(.+?), in front of)/.exec(x); if (at && forStaff(at[3] ?? from(at[1]!, Number(at[2])))) return true; }
    for (let i = 0; i < r.line - 1; i++) if (/^\s*[\w$]+\s*\.\s*use\s*\(/.test(lines[i]!)) { const args = topArgs(from(r.file, i + 1)), on = /^['"`]([^'"`]*)/.exec(args[0] ?? '')?.[1]; if (args.slice(on === undefined ? 0 : 1).some((a) => /^[\w$.]+(?:\([^()]*\))?$/.test(a) && forStaff(a)) && (on === undefined || `${r.path}/`.includes(`${on.replace(/\/$/, '')}/`))) return true; }
    // app.get('/dashboard', requireAdmin, handler)
    const own = topArgs(from(r.file, r.line)); return own.length > 2 && own.slice(1, -1).some(forStaff);
  };
  const look = (path: string, file: string, only = false, text = ''): void => {
    if (OF_SIGN_IN.test(path)) return;
    if (only || OF_STAFF.test(path)) { forOwn(path, path); return; }
    const not = notForCustomers(path); if (not?.kind === 'technical') { leftOut.push({ page: path, why: not.why }); return; }
    const w = words(path); if (!w.length) return; // the home page belongs to everybody
    const from = file.replace(/:\d+$/, ''); if (s.code.says(from, text, CHARGES_NOW)) charges.push(star(path));
    // "/bids" and "/orders" list something; "/bid" and "/orders/place" do it.
    const last = `/${w.at(-1)!}`; if (VERB.test(spoken(w.at(-1)!)) || CHARGED_LATER.test(last) || (!/s$/i.test(last) && (PAYS.test(last) || (COMMITS.test(last) && !/order$/i.test(last)))) || s.code.says(from, text, TAKES_MONEY)) acts.push(star(path));
    const key = `/${w.join('/')}`;
    const g = looks.get(key) ?? { pages: [], from: file, sensitive: new Set<string>() };
    if (!g.pages.includes(star(path))) g.pages.push(star(path));
    for (const x of careful('GET', path, file)) g.sensitive.add(x);
    looks.set(key, g);
  };
  const app = s.found.nextAppDir, kept = new Set<string>(); // pages for staff by what their code asks, not by their address
  if (app) for (const f of s.files) {
    const path = pageOf(s, f);
    if (!path) continue;
    const text = s.yours(f);
    if (text === null) continue;
    // A page that only greets who is signed in is everybody's: an assistant sees it as any visitor does. An area is a page that sends others to sign in.
    let asks = s.front?.role === 'gate' || s.code.needsSignIn(f, text);
    // A layout above it that does so is in front of every page below.
    for (let d = f.slice(0, f.lastIndexOf('/')); !asks && d.startsWith(`${app}/`); d = d.slice(0, d.lastIndexOf('/'))) for (const e of ['tsx', 'jsx', 'js']) { const l = s.yours(`${d}/layout.${e}`); if (l && s.code.needsSignIn(`${d}/layout.${e}`, l)) asks = true; }
    let only = onlyStaff(text);
    for (let d = f.slice(0, f.lastIndexOf('/')); !only && d.startsWith(app); d = d.slice(0, d.lastIndexOf('/'))) for (const e of ['tsx', 'jsx', 'js']) if (onlyStaff(s.yours(`${d}/layout.${e}`) ?? '')) only = true;
    if (only) kept.add(path);
    if (asks || only) look(path, f, only, text);
  }
  for (const r of s.found.routes) if (!app && r.method === 'GET' && r.sensitive.some(isSignInReason)) look(r.path, `${r.file}:${r.line}`, guards(r) || onlyStaff(handlerText(r)), handlerText(r));
  // What everybody can see: an assistant that has no browser here needs it to know what there is to book or buy.
  const open: Array<{ page: string; from: string }> = [];
  const all = app ? s.files.flatMap((f) => { const p = pageOf(s, f); return p ? [{ page: p, from: f }] : []; }) : s.found.routes.filter((r) => r.method === 'GET' && !r.sensitive.some(isSignInReason) && !r.note && !/^\/api(?:\/|$)/.test(r.path)).map((r) => ({ page: r.path, from: `${r.file}:${r.line}` }));
  for (const x of all) if (!looks.has(`/${words(x.page).join('/')}`) && !OF_SIGN_IN.test(x.page) && !OF_STAFF.test(x.page) && !kept.has(x.page) && !SMALL_PRINT.test(x.page) && !open.some((o) => o.page === star(x.page)) && !/\[\[?\.\.\./.test(x.page)) open.push({ page: star(x.page), from: x.from });
  if (open.length) { open.sort((x, y) => x.page.split('/').length - y.page.split('/').length || (x.page < y.page ? -1 : 1)); put('look_around', { offered: false, title: LOOK_AROUND, description: 'Opens the pages that everybody can see, such as what is on offer.', risk: 'read', pages: open.slice(0, 12).map((x) => x.page), from: open[0]!.from }); }
  for (const [key, g] of looks) {
    const w = words(key); const last = spoken(w.at(-1)!);
    put(w.slice(-2).map((x) => spoken(x).replace(/ /g, '_')).join('_'), { offered: false, title: `See your ${last}`, description: `Opens ${key} for you and reads what it says.`, risk: 'read', pages: g.pages.sort(), from: g.from, ...(g.sensitive.size ? { sensitive: [...g.sensitive] } : {}) });
  }
  // Changing: each request that asks who is signed in and changes something. A server that reads JSON and no forms gets JSON.
  const every = app ? [] : [...new Set(s.found.routes.map((r) => r.file)), ...s.files.filter((f) => CODE.test(f) && !TEST.test(f))].slice(0, 400), reads = (re: RegExp) => every.some((f) => re.test(s.read(f) ?? ''));
  const jsonOnly = !app && !reads(/\burlencoded\b|@fastify\/formbody|koa-body|\bformData\s*\(|\bparseBody\s*\(/) && (s.deps.fastify !== undefined || reads(/\bexpress\s*\.\s*json\s*\(|\bbodyParser\s*\.\s*json\s*\(|\bjson\s*\(\s*\)/));
  const takes = whatItTakes(s);
  for (const r of s.found.routes) {
    if (r.kind !== 'change' || r.method === 'ANY' || !r.sensitive.some(isSignInReason) || OF_SIGN_IN.test(r.path) || FOR_APPS.test(r.path) || /webhook|cron/i.test(r.path)) continue;
    if (OF_STAFF.test(r.path) || (!app && guards(r)) || onlyStaff(handlerText(r))) { forOwn(`${r.method} ${r.path}`, r.path); continue; }
    const w = words(r.path.replace(/^\/api(?=\/)/, '')); if (!w.length) continue;
    const buys = !UNDOES.test(r.path) && (PAYS.test(r.path) || s.code.says(r.file, handlerText(r), TAKES_MONEY)); if (!buys && !UNDOES.test(r.path) && ((r.method === 'POST' && MAY_COST.test(r.path) && (couldPay || s.code.says(r.file, handlerText(r), ASKS_ELSEWHERE))) || (r.method !== 'DELETE' && (CHARGED_LATER.test(r.path) || COMMITS.test(r.path) || (PAID_FOR.test(r.path) && !ONLY_STOPS.test(r.path)))))) maybe.push(`${r.method} ${r.path}`);
    if (s.code.says(r.file, handlerText(r), CHARGES_NOW)) charges.push(`${r.method} ${star(r.path)}`);
    const sensitive = careful(r.method, r.path, r.file).filter((x) => !(buys && x === 'payment details')), said = answersIn(handlerText(r));
    const verb = { POST: '', PUT: 'change', PATCH: 'change', DELETE: 'delete' }[r.method] ?? '';
    const plainly = saidPlainly(r.method, r.path); if (!plainly) unclear.push(`${r.method} ${r.path}`);
    // A form for your details that takes a new e-mail address, too; and one that takes whatever is sent, which nobody can read here.
    const names = [...(r.form ?? []), ...(r.body ?? [])];
    if (plainly && /^change your /.test(plainly) && !sensitive.length && names.some((f) => /^(?:new_?)?e_?mail/i.test(f))) sensitive.push('how they are reached and sign in');
    else if (plainly && !names.length && /^change your (?:account|profile|details?|contact|settings?)$/.test(plainly)) unclear.push(`${r.method} ${r.path}`);
    const refuses = !r.form && takes.refuses(r); if (refuses) onlyJson.push(`${r.method} ${star(r.path)}`);
    if (!names.length && s.code.says(r.file, handlerText(r), READS_BODY)) noFields.push(`${r.method} ${r.path}`);
    const title = plainly ?? `${[verb, ...w.slice(-2).map(spoken)].filter(Boolean).join(' ')}`;
    put((plainly ?? [verb, ...w.slice(-2).map(spoken)].filter(Boolean).join(' ')).replace(/\b(?:an?|your|the|what is in) /g, '').replace(/ /g, '_'), { offered: false, title: title.charAt(0).toUpperCase() + title.slice(1), description: r.comment ?? (plainly ? `${title.charAt(0).toUpperCase()}${title.slice(1)} on this website, as you would yourself.` : `Sends ${r.method} ${r.path} on this website for you.`), risk: buys ? 'purchase' : 'write', pages: [`${r.method} ${star(r.path)}`], from: `${r.file}:${r.line}`, ...(sensitive.length ? { sensitive } : {}), ...fieldsOf(r.form ?? r.body), ...(!r.form && (r.json || jsonOnly || refuses || (!app && takes.posts(r))) ? { json: true as const } : {}), ...(said.saysNo.length || said.whole ? { notDone: said.saysNo } : {}), ...(said.whole && r.method === 'POST' && !UNDOES.test(r.path) ? countsAs(r.path, buys) : {}) });
  }
  const serverActions = app ? s.files.filter((f) => /^\s*(['"])use server\1/m.test((s.read(f) ?? '').slice(0, 2000)) && !OF_STAFF.test(f.replace(/\.[^.]+$/, '/')) && s.code.asksWho(f, s.read(f)!).asks && !settled(s.read(f)!)) : [];
  return { areas, staff, leftOut, noFields, onlyJson, serverActions, maybe, unclear, acts, charges };
}
