/**
 * What the code of a website's own server says about how the actions are served and how a customer's assistant is let in: for every server but Next.js with the App
 * Router, whose files are read in assistant-access.ts. Only the few lines that the installer writes itself count as seen: each a whole statement of its own, on the
 * one app, beside the line that makes it. A static look proves little about somebody's server, so everything else is "Not checked", with no advice to move a line.
 */
import type { SiteCode } from './assistant-login';
import { blankComments, broughtIn, handlerText, isFileKind, isSignInReason, KEEPS_FOR_VIEWS, topArgs } from './discover-actions';
import type { Finding, Proposal } from './discover-plan';
import { GOES_ON, handsOver } from './own-lines';

export interface Spot { file: string; at: number; line: number }
export const placed = (x: Spot): string => `${x.file}:${x.line}`;
const HEREWIDE = /(?:^|\/)herewide-(?:customers|actions)\.\w+$/, GUIDE = 'node_modules/herewide/docs/customers-assistants.md, "In your own code"';
const esc = (n: string): string => n.replace(/\$/g, '\\$');
/** The files of the website itself, without comments: what is switched off there is not there. */
const own = (s: SiteCode, read: (f: string) => string | null): Array<{ file: string; code: string }> => s.files.filter((f) => !HEREWIDE.test(f)).flatMap((file) => { const t = read(file); return t ? [{ file, code: blankComments(t) }] : []; });
/** Where the bracket at `open` closes; the text's end where it does not. Texts in quotes are blanked before. */
const closes = (bare: string, open: number): number => { let depth = 0; for (let i = open; i < bare.length; i++) if (bare[i] === '(') depth++; else if (bare[i] === ')' && --depth === 0) return i; return bare.length; };
const list = (x: string[]): string => `${x.slice(0, 6).join(', ')}${x.length > 6 ? ` and ${x.length - 6} more` : ''}`;

/** The name a file has for the default export of one of these packages. */
const nameOf = (code: string, packages: string): string | undefined => { const m = new RegExp(String.raw`\bimport\s+(?!type\b)(?:\*\s*as\s+)?([\w$]+)[^'";]*\bfrom\s*['"](?:${packages})['"]|\b(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['"](?:${packages})['"]\s*\)`).exec(code); return m?.[1] ?? m?.[2]; };
/** The names a file has for what HereWide's own file exports as `what`. */
const fromHereWide = (code: string, file: 'customers' | 'actions', what: string): string[] => [...code.matchAll(new RegExp(String.raw`\bimport\s*\{([^}]*)\}\s*from\s*['"][^'"]*herewide-${file}(?:\.\w+)?['"]|\{([^}]*)\}\s*=\s*require\(\s*['"][^'"]*herewide-${file}(?:\.\w+)?['"]`, 'g'))]
  .flatMap((m) => (m[1] ?? m[2])!.split(',')).flatMap((n) => { const x = new RegExp(String.raw`^\s*${what}(?:\s*(?:\bas\b|:)\s*([\w$]+))?\s*$`).exec(n); return x ? [x[1] ?? what] : []; });
const SESSIONS = 'express-session|cookie-session|client-sessions', PASS_ON = ['body-parser', 'cookie-parser', 'compression', 'helmet', 'cors', 'morgan', 'serve-favicon', 'connect-flash', 'express-flash'];
/** Whether `code` keeps the session under this name (null: as the whole of what it exports), or a function that does nothing but give it. */
function makes(code: string, name: string | null): boolean {
  const maker = nameOf(code, SESSIONS); if (!maker) return false;
  return new RegExp((name === null ? String.raw`(?:\bexport\s+default|\bmodule\s*\.\s*exports\s*=)` : String.raw`(?:\bconst\s+${esc(name)}\s*(?::[^=;\n]+)?=|\bexports\s*\.\s*${esc(name)}\s*=)`) + String.raw`\s*(?:\(\s*\)\s*=>\s*)?${esc(maker)}\s*\(`).test(code);
}

/** The statements after the one that makes the app, to the end of the block it stands in: each whole, with its place. */
function statements(code: string, bare: string, from: number): Array<{ at: number; text: string; bare: string }> {
  const out: Array<{ at: number; text: string; bare: string }> = []; let depth = 0, start = -1;
  const end = (to: number) => { if (start >= 0) out.push({ at: start, text: code.slice(start, to), bare: bare.slice(start, to) }); start = -1; };
  for (let i = from; i < bare.length; i++) {
    const c = bare[i]!;
    if (start < 0) { if (/[\s;]/.test(c)) continue; if (c === '}') return out.slice(1); start = i; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth-- === 0) { end(i); return out.slice(1); } }
    else if (depth === 0 && c === ';') end(i);
    else if (depth === 0 && c === '\n') {
      const so = bare.slice(start, i).trimEnd();
      if (!GOES_ON.test(so) && !(DECIDES.test(so) && !so.endsWith('}')) && !/^\s*(?:[.,?:=&|+*)\]([`]|(?:else|catch|finally|while)\b)/.test(bare.slice(i, i + 400))) end(i);
    }
  }
  end(bare.length); return out.slice(1);
}
const DECIDES = /^(?:if|for|while|else|do|switch|try|with)\b/;

type Does = 'first' | 'serves' | 'session' | 'passport' | 'pages' | 'unread';
interface Step extends Spot { does: Does; /** The address it is for. null: every request. */ path: string | null }
/** What each statement on the app does, in order, as far as it is one of the forms known here; what does nothing to a request is left out. null: the app is not made plainly in one place. */
function steps(s: SiteCode, read: (f: string) => string | null): Step[] | null {
  const m = s.found.mount, source = m && read(m.file); if (!m || !source) return null;
  const code = blankComments(source), bare = blankComments(source, true), A = `${esc(m.ident)}(?![\\w$])`;
  const made = new RegExp(String.raw`\b(?:const|let|var)\s+${A}[^=\n]*=\s*(?:new\s+)?([\w$]+)`).exec(bare); if (!made) return null;
  const maker = nameOf(code, SESSIONS), first = fromHereWide(code, 'customers', 'assistantsFirst'), actions = fromHereWide(code, 'actions', 'actions'), listener = fromHereWide(code, 'actions', 'listener'), passOn = PASS_ON.flatMap((p) => nameOf(code, p) ?? []);
  /** One argument of app.use(): a name, or one call as a whole. null: neither, or not known. */
  const known = (a: string): Exclude<Does, 'unread'> | 'nothing' | null => {
    const b = blankComments(a, true), open = b.indexOf('('), call = open > 0 && closes(b, open) === b.length - 1, name = (call ? b.slice(0, open) : b).replace(/\s/g, ''), args = call ? a.slice(open + 1, -1).trim() : null;
    if (KEEPS_FOR_VIEWS.test(a.trim())) return 'nothing';
    if (!/^[\w$.]+$/.test(name)) return null;
    if (call && (passOn.includes(name.split('.')[0]!) || name === 'passport.initialize' || new RegExp(`^${esc(made[1]!)}\\.(?:static|json|urlencoded|text|raw)$`).test(name)) && !/\bfallthrough\b/.test(a)) return 'nothing';
    if (name === 'passport.session' && call) return 'passport';
    if (first.includes(name) && args !== null && actions.includes(args)) return 'first';
    if (listener.includes(name) && !call) return 'serves';
    if (call && name === maker) return 'session';
    const from = broughtIn(s.code.fileOf, m.file, code, name), there = from ? blankComments(read(from.file) ?? '') : '';
    if ((!call || args === '') && (makes(code, name) || (from && makes(there, from.name)))) return 'session';
    return !call && (/\bRouter\s*\(/.test(there) || new RegExp(String.raw`\bconst\s+${esc(name)}\s*(?::[^=;\n]+)?=\s*(?:[\w$]+\s*\.\s*)?Router\s*\(`).test(code)) ? 'pages' : null;
  };
  const out: Step[] = [];
  for (const st of statements(code, bare, made.index)) {
    const add = (does: Does, path: string | null = null) => out.push({ file: m.file, at: st.at, line: code.slice(0, st.at).split('\n').length, does, path });
    if (/^return\b/.test(st.bare)) break;
    if (!new RegExp(`(?<![\\w$.])${A}`).test(st.bare)) { if (DECIDES.test(st.bare) && /\breturn\b/.test(st.bare)) add('unread'); continue; }
    if (/^(?:module\s*\.\s*exports|exports\s*\.\s*[\w$]+)\s*=\s*[\w$]+\s*$|^export\s+(?:default\s+[\w$]+|\{[^{}]*\})\s*$/.test(st.bare) || new RegExp(String.raw`^${A}\s*\.\s*locals\b[\s\S]*=`).test(st.bare)) continue;
    if (handsOver(st.text)) { add('serves'); continue; }
    const on = new RegExp(String.raw`^${A}\s*\.\s*([\w$]+)\s*\(`).exec(st.bare), open = on ? on[0].length - 1 : 0, end = closes(st.bare, open);
    if (!on || st.bare.slice(end + 1).trim()) { add('unread'); continue; } // in a condition, given to something else, or one call after another
    const args = topArgs(st.text.slice(open + 1, end)), path = /^(['"`])([^'"`$]*)\1$/.exec(args[0] ?? '')?.[2] ?? null;
    if (/^(?:set|disable|enable|engine|listen)$/.test(on[1]!)) continue;
    if (/^(?:get|post|put|patch|delete|head|options)$/.test(on[1]!)) { add(path === null ? 'unread' : 'pages', path); continue; }
    const does = on[1] === 'use' ? (path === null ? args : args.slice(1)).map(known).filter((x) => x !== 'nothing') : [null];
    if (does.length === 1 && does[0] === 'session') add('session', path);
    else if (does.length === 1 && does[0] && (path === null || does[0] === 'pages')) add(does[0], path);
    else if (does.length) add(does.every((x) => x === 'pages') ? 'pages' : 'unread', path);
  }
  return out;
}
/** Whether what stands at this address is in front of another one. An address that is a pattern may be in front of anything. */
const inFront = (x: Step, page: string): boolean => { const p = x.path?.replace(/\/+$/, '') ?? ''; return p === '' || /[*:()[\]{}?+]/.test(p) || page === p || page.startsWith(`${p}/`); };
/** Whether it may answer in place of the actions, or before them. */
const inTheWay = (x: Step): boolean => (x.does === 'unread' || x.does === 'pages') && ['/api/actions', '/.well-known'].some((p) => inFront(x, p) || !!x.path?.startsWith(p));

export interface Wiring {
  /** Assistants are let in somewhere, in whatever way. */ connected: boolean;
  /** Where assistantsFirst is mounted, where the actions are served, where the session is read, and the last line that reads it (Passport's). null: not seen with certainty. */
  first: Spot | null; serves: Spot | null; session: Spot | null; last: Spot | null;
  /** What stands in front of the actions, and in front of these pages, that could not be read. */ above: Spot[]; between: Spot[];
  /** Those of these pages that nothing on the app is seen to serve. */ unseen: string[];
  /** Nothing that may be in the way of the actions stands above where they would have to be served. */ clear: boolean;
}
/** read: files as they would be, in a dry run. pages: the addresses an assistant is to reach. */
export function wiringOf(s: SiteCode, read: (f: string) => string | null = s.read, pages: string[] = []): Wiring {
  const files = own(s, read), all = steps(s, read) ?? [], one = (does: Does) => all.find((x) => x.does === does && x.path === null) ?? null;
  // One session in the whole project, or nobody can say from the text which of them a customer is signed in with.
  const made = files.reduce((n, { code }) => { const maker = nameOf(code, SESSIONS); return maker ? n + [...blankComments(code, true).matchAll(new RegExp(String.raw`(?<![\w$.])${esc(maker)}\s*\(`, 'g'))].length : n; }, 0);
  const serves = one('serves'), session = made === 1 && all.filter((x) => x.does === 'session').length === 1 ? one('session') : null, last = session && [session, ...all.filter((x) => x.does === 'passport')].reduce((a, b) => (b.at > a.at ? b : a));
  const end = Math.max(-1, ...all.filter((x) => x.does === 'pages').map((x) => x.at));
  const above = serves ? all.filter((x) => x.at < serves.at && inTheWay(x)) : [];
  return { connected: files.some(({ code }) => /(?<![\w$.])assistantsFirst\s*\(|\bwebsite\s*\.\s*connect\s*\(/.test(code)), first: one('first'), serves, session, last, above, clear: !!last && !all.some((x) => x.at < last.at && inTheWay(x)),
    unseen: pages.filter((p) => !all.some((x) => x.does === 'pages' && inFront(x, p))),
    between: all.filter((x) => x.does === 'unread' && x.at < end && !above.includes(x) && pages.some((p) => inFront(x, p))) };
}
/** Whether one line is seen to stand below another. null: one of them was not seen. */
export const below = (a: Spot | null, b: Spot | null): boolean | null => (a && b ? a.at > b.at : null);

/** Any use of what lets an assistant in, but for an import. */
const LETS = /\bassistantsFirst\b|\bwebsite\s*\??\.\s*(?:user|protect|connect|act|front|guard)\b|[{,]\s*website\s*[,}:]/, IMPORTS = /^[ \t]*(?:import\b[^;'"]*['"][^'"\n]*['"]|(?:const|let|var)\s*\{[^}]*\}\s*=\s*require\([^\n]*)/gm;
const NOT_CHECKED = 'Not checked: ';
const unsure = (message: string): Finding => ({ level: 'todo', holds: true, message: `${NOT_CHECKED}${message}` });
export const isUnchecked = (f: Finding): boolean => f.message.startsWith(NOT_CHECKED);

/** Whether the server hands HereWide's addresses over. null: seen, in one of the lines that HereWide writes, with nothing in front of it that could not be read. */
export function servingFinding(s: SiteCode, gen: Proposal['generated']): Finding | null {
  const file = gen.file.split('/').pop()!.replace(/\.\w+$/, '');
  if (gen.route) { const t = s.read(gen.route); return t === null || blankComments(t).includes(file) ? null : unsure(`whether ${gen.route} still serves the actions: it does not name ${gen.file} any more.`); }
  if (isFileKind(gen.serve)) return null;
  if (own(s, s.read).some(({ code }) => fromHereWide(code, 'actions', 'withActions').some((n) => new RegExp(String.raw`\bcreateServer\(\s*${esc(n)}\(\s*[\w$]+\s*\)\s*\)`).test(blankComments(code, true))))) return null;
  const w = wiringOf(s);
  if (!w.serves) return unsure(`whether ${gen.mount ?? 'your server'} serves the actions: HereWide sees no line of its own there that plainly hands them over. One that you wrote in another way, in a condition or in another file may do it, and cannot be judged from its text.`);
  return w.above.length ? unsure(`whether a request gets as far as ${placed(w.serves)}, which serves the actions: what stands above it cannot be read with certainty (${list(w.above.map(placed))}).`) : null;
}

/** What is wrong, or cannot be seen, between an assistant and the areas offered to it. session: the website keeps its sign-in in a session of its own. */
export function wiringFindings(s: SiteCode, areas: Record<string, { risk: string; pages: string[] }>, session: boolean): Finding[] {
  const routeOf = (page: string) => { const [method, at] = page.includes(' ') ? page.split(' ') as [string, string] : ['GET', page]; return s.found.routes.find((r) => r.method === method && r.path.replace(/\{\w+\}/g, '*') === at); };
  /** A page that plainly everybody sees shows itself to an assistant as well, whatever is wired. */
  const everybodys = (page: string): boolean => { const r = routeOf(page); return !!r && !r.sensitive.length && !r.note && !/redirect|\b40[13]\b|log_?in|sign_?in|session|customer|user|member|account|cookie|auth/i.test(blankComments(handlerText(r))); };
  const pages = Object.entries(areas).flatMap(([name, a]) => a.pages.filter((p) => a.risk !== 'read' || !everybodys(p)).map((page) => ({ name, page, sure: a.risk !== 'read' || !!routeOf(page)?.sensitive.some(isSignInReason) })));
  if (!pages.length) return [];
  const names = [...new Set(pages.map((n) => n.name))], which = `website area${names.length === 1 ? '' : 's'} ${list(names)}`, problem = (message: string): Finding => ({ level: 'problem', message });
  const express = s.found.server?.kind === 'express', w = wiringOf(s, s.read, pages.map((x) => x.page.replace(/^\w+ /, ''))), nothing = !own(s, s.read).some((f) => LETS.test(f.code.replace(IMPORTS, '')));
  if (nothing && pages.some((x) => x.sure)) return [problem(express
    ? `${which}: nothing in your server lets an assistant act for its customer, so each one is refused. ${session ? 'app.use(assistantsFirst(herewide))' : 'app.use(herewide.website.connect({ loginCookies, become }))'} is missing: it goes ${w.session ? `above the line that reads your session (${placed(w.session)})` : `before your ${session ? 'session' : 'own sign-in check'}`}. npx herewide install --products assistants says which lines to add.`
    : `${which}: no line was found in your code that lets an assistant in, so each one is refused. Every change needs website.protect() around its handler with website.user() inside it, and every page of a customer website.user(): ${GUIDE}, has the lines.`)];
  if (!express || !session || !w.connected) return [unsure(`whether an assistant is let in at ${list(pages.map((x) => x.page))}: that cannot be read with certainty from the code of ${s.found.server?.name ?? 'your server'}. ${express ? 'website.connect() has to run before your own sign-in check' : `A change needs website.protect() around its handler with website.user() inside it, a page website.user()`}: ${GUIDE}.`)];
  const out: Finding[] = [], early = below(w.first, w.session), late = below(w.serves, w.last) === false && !w.clear ? null : below(w.serves, w.last);
  if (early === true) out.push(problem(`${which}: ${placed(w.first!)} (assistantsFirst) stands below your session (${placed(w.session!)}), which then belongs to nobody for an assistant. Move it above that line.`));
  if (late === false) out.push(problem(`${placed(w.serves!)}, which serves the actions, stands above your session (${placed(w.last!)}), so nobody is signed in on the page where a customer allows an assistant. Move it to just below that line.`));
  const open = [...(early === null ? ['app.use(assistantsFirst(herewide)) runs for every request, before your session is read'] : []), ...(late === null ? ['the actions are served after your session is read'] : [])];
  if (open.length) out.push(unsure(`whether ${open.join(', and whether ')}: HereWide does not see each of these lines once and plainly, on the one app in one file. Without that order an assistant may be refused, before or after a customer allows it.`));
  if (w.between.length) out.push(unsure(`whether an assistant's request gets past ${list(w.between.map(placed))}, in front of the pages you offer: what that does to a request cannot be read with certainty.`));
  if (w.unseen.length) out.push(unsure(`whether an assistant's request gets as far as ${list(w.unseen)}: HereWide does not see everything that serves them, or that stands in front of them.`));
  return out;
}
