/**
 * The lines `npx herewide install --products assistants` puts into files of yours: how they are known again, taken out, and left out when your website is read.
 * What decides which of your pages are private must see your website, never what HereWide added to it.
 */
import { blankComments } from './discover-actions';

export const CUSTOMERS_MARK = '// herewide:customers';
/** The lines that serve your actions, put there by `npx herewide actions init`. */
export const ACTIONS_MARK = '// herewide:actions';
/** node:http: your own server line, with your function wrapped in it. */
export const WITH_ACTIONS = /withActions\(\s*([A-Za-z_$][\w$]*)\s*\)/;
export const CLIENT = /customerClient\(createServerClient, herewide\.website, await herewideHeaders\(\)\)/;

/** A statement without what a formatter chooses: white space, the kind of quotes, a comma before a closing bracket and the last semicolon say nothing about who wrote it. */
export const flat = (s: string): string => s.replace(/\s+/g, '').replace(/"/g, "'").replace(/,(?=[})\]])/g, '').replace(/;$/, '');
/** A line that hands over, without the brackets around `a ? b : c` that Prettier takes away. */
export const handed = (s: string): string => flat(s).replace(/^([\w$.]+\(\(\w+,\w+\)=>)\((.*:next\(\))\)\)$/, '$1$2)');
const handOver = (line: string): RegExp => new RegExp(`^${handed(line).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('APP', '([\\w$.]+)').replace('HAND', '([\\w$]+)')}$`);
/**
 * The one line that hands over, exactly as the versions before 0.3.0-preview.1 wrote it (first) and printed it to be added by hand (second), white space aside,
 * and what this version writes in its place. APP and HAND: the names in the developer's file. A line that says anything more is the developer's.
 */
export const OLD_HAND_OVER = ([
  ["APP.use((ctx, next) => (ctx.path === '/api/actions' || ctx.path.startsWith('/api/actions/') ? ((ctx.respond = false), HAND(ctx.req, ctx.res)) : next()));", 'APP.use((ctx, next) => (herewideAnswers(ctx.path) ? ((ctx.respond = false), HAND(ctx.req, ctx.res)) : next()));'],
  ["APP.use((ctx, next) => (ctx.path.startsWith('/api/actions') ? ((ctx.respond = false), HAND(ctx.req, ctx.res)) : next()));", 'APP.use((ctx, next) => (herewideAnswers(ctx.path) ? ((ctx.respond = false), HAND(ctx.req, ctx.res)) : next()));'],
  ["APP.addHook('onRequest', (request, reply, done) => { if (!/^\\/api\\/actions(\\/|\\?|$)/.test(request.raw.url ?? '')) return done(); reply.hijack(); void HAND(request.raw, reply.raw); });", "APP.addHook('onRequest', (request, reply, done) => { if (!herewideAnswers(request.raw.url ?? '')) return done(); reply.hijack(); void HAND(request.raw, reply.raw); });"],
  ["APP.addHook('onRequest', (request, reply, done) => { if (!request.raw.url?.startsWith('/api/actions')) return done(); reply.hijack(); void HAND(request.raw, reply.raw); });", "APP.addHook('onRequest', (request, reply, done) => { if (!herewideAnswers(request.raw.url ?? '')) return done(); reply.hijack(); void HAND(request.raw, reply.raw); });"],
  // Written and printed alike.
  ["APP.on(['GET', 'POST'], ['/api/actions', '/api/actions/*'], (c) => HAND(c.req.raw));", 'APP.use((c, next) => (herewideAnswers(c.req.path) ? HAND(c.req.raw) : next()));'],
] as const).map(([was, now]) => ({ was: handOver(was), now, is: handOver(now) }));
/** Whether this is a line that hands over to the actions exactly as HereWide writes it, or wrote it, for a framework that hands over by path. ours: also with HereWide's own name for them. */
export const handsOver = (line: string, ours = false): boolean => OLD_HAND_OVER.some((o) => { const m = o.was.exec(handed(line)) ?? o.is.exec(handed(line)); return !!m && (!ours || m[2] === 'herewideActions'); });
/** What HereWide's own imports bring in, as it writes them. */
export const NAMES = new Set(['listener as herewideActions', 'listener as herewideActions, answers as herewideAnswers', 'handler as herewideActions', 'handler as herewideActions, answers as herewideAnswers', 'withActions', 'access', 'assistantsFirst', 'customerClient', 'actions as herewide', 'headers as herewideHeaders', 'NextResponse as HereWideNext'].flatMap((n) => [flat(n), flat(n.replace(/ as /g, ': '))]));
/** What one import (or require) brings in, and from where. null: it is anything else. f: the statement as `flat` gives it. */
export const imported = (f: string): { names: string; from: string } | null => { const m = /^import\{([^}]+)\}from'([^']+)'$/.exec(f) ?? /^const\{([^}]+)\}=require\('([^']+)'\)$/.exec(f); return m && { names: m[1]!, from: m[2]! }; };
/** Whether this is, apart from its layout, one of the statements of HereWide's that are long enough for a formatter to split. */
function ownStatement(text: string): boolean {
  const f = flat(text), imp = imported(f);
  return imp ? NAMES.has(imp.names) && /(?:^|\/)herewide-(?:actions|customers)(?:\.\w+)?$|^next\/(?:headers|server)$/.test(imp.from) : handsOver(text, true) || /^exportconst\{[\w,]+\}=actions\.http\('\/api\/actions',\{hosts,\.\.\.access\.http\}\)$/.test(f);
}
/**
 * The source with each of HereWide's own statements on one line again, where a formatter split it and nothing else was changed: only then can it be taken out exactly.
 * keep: the lines it took stay, blank, so that every other line has its number.
 */
/**
 * A text with each of its lines changed or taken out (null), and every other line left with the line ending it has. Until the eighth candidate the
 * lines were put together again with one ending for all, so a file with both kinds came back with one, and a line of yours was no longer the bytes
 * it had been (the twenty-second reader). Between two lines stands the ending of the first; after the last one, nothing: as a join does.
 */
export function relined(source: string, each: (line: string, i: number) => string | null): string {
  const parts = source.split(/(\r?\n)/), kept: Array<[string, string]> = [];
  for (let k = 0; k < parts.length; k += 2) { const line = each(parts[k]!, k / 2); if (line !== null) kept.push([line, parts[k + 1] ?? '']); }
  return kept.map(([line, end], i) => (i === kept.length - 1 ? line : line + end)).join('');
}

export function joined(source: string, marks: string[] = [CUSTOMERS_MARK, ACTIONS_MARK], keep = false): string {
  const at = marks.flatMap((mark) => splitLines(source, mark).map((n) => ({ i: n - 1, mark }))); if (!at.length) return source;
  const lines: Array<string | null> = source.split(/\r?\n/), ends = (l: string) => [CUSTOMERS_MARK, ACTIONS_MARK].some((m) => l.trimEnd().endsWith(m));
  for (const { i, mark } of at) for (let j = i - 1; j >= 0 && i - j < 16 && lines[j] !== null && !ends(lines[j]!); j--) {
    const text = [...lines.slice(j, i), lines[i]!.trimEnd().slice(0, -mark.length)].join(' ').replace(/\s+/g, ' ').replace(/,(?= ?[})\]])/g, '').trim();
    if (!ownStatement(text)) continue;
    lines[i] = `${/^\s*/.exec(lines[j]!)![0]}${text} ${mark}`; lines.fill(null, j, i); break;
  }
  return relined(source, (_, i) => (lines[i] !== null ? lines[i]! : keep ? '' : null));
}

const HTTP = /, \.\.\.access\.http \}\)(?=;?$)/;
/** A line as it was before: itself, itself without what was put into it, or null for one that was not there. */
function before(line: string): string | null {
  if (!line.trimEnd().endsWith(CUSTOMERS_MARK)) return line;
  const own = line.trimEnd().slice(0, -CUSTOMERS_MARK.length).trimEnd();
  if (HTTP.test(own)) return own.replace(HTTP, ' })');
  // The line your proxy began with, kept beside what stands there now.
  if (own.startsWith('// export ')) return own.slice(3);
  return CLIENT.test(own) ? own.replace(CLIENT, 'createServerClient') : null;
}

const balance = (code: string): number => [...code].reduce((n, c) => n + ('([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0), 0);
/** Code that goes on in the next line, and a line that only decides whether the next one runs. */
export const GOES_ON = /(?:=>|[=(,?:&|.]|(?<!\+)\+|\belse|^(?:if|for|while)\s*\((?:[^()]|\([^()]*\))*\))$/;
/**
 * The marked lines, by number, that are not a whole statement by themselves: a formatter splits a long line and leaves the mark on its last piece. To take out that
 * piece alone would leave the rest standing, and the file would not load.
 */
export function splitLines(source: string, mark: string): number[] {
  if (/^\s*\{/.test(source) || !source.includes(mark)) return [];
  const lines = source.split(/\r?\n/), ours = (i: number) => !!lines[i]?.trimEnd().endsWith(mark);
  const code = (i: number) => blankComments(ours(i) ? lines[i]!.trimEnd().slice(0, -mark.length) : lines[i]!, true).trim();
  return lines.flatMap((l, i) => {
    if (!ours(i)) return [];
    const own = code(i);
    // A line kept as it was stands above the one that took its place, and the two are changed together.
    if (/^\s*\/\/ export /.test(l)) return ours(i + 1) ? [] : [i + 1];
    if (i > 0 && ours(i - 1) && /^\s*\/\/ export /.test(lines[i - 1]!)) return balance(own) === balance(blankComments(lines[i - 1]!.trim().slice(3, -mark.length), true)) && !own.endsWith('=') ? [] : [i + 1];
    if (own === '' || own === '...access.options,' || HTTP.test(own) || CLIENT.test(own) || WITH_ACTIONS.test(own)) return []; // nothing of yours goes with these
    let above = i - 1; while (above >= 0 && !code(above)) above--;
    return balance(own) !== 0 || /^[)}\].?:,]/.test(own) || GOES_ON.test(own) || (above >= 0 && GOES_ON.test(code(above))) ? [i + 1] : [];
  });
}

/** A file without what was put into it: the inverse of every edit. The plan loses its "website". A file with a line that was split is left as it is. Pure. */
export function stripCustomers(source: string): string {
  if (/^\s*\{/.test(source)) { try { const p = JSON.parse(source) as Record<string, unknown>; if (!('website' in p) && !('agents' in p)) return source; delete p.website; delete p.agents; return `${JSON.stringify(p, null, 2)}\n`; } catch { return source; } }
  const whole = joined(source, [CUSTOMERS_MARK]); if (splitLines(whole, CUSTOMERS_MARK).length) return source;
  return relined(whole, before);
}

/** Your code as it is without HereWide, line for line: a file the installer wrote is empty, and a line it added is a blank one. */
export function asYours(source: string): string {
  if (source.startsWith('// Written by `npx herewide install`')) return '';
  // The line that answers for your actions lets everybody else through: read as middleware of yours it would put every page after it behind sign-in.
  const mine = (l: string): string => (l.trimEnd().endsWith(ACTIONS_MARK) && !l.includes('withActions(') ? '' : before(l) ?? '');
  return source.includes(CUSTOMERS_MARK) || source.includes(ACTIONS_MARK) ? joined(source, undefined, true).split('\n').map(mine).join('\n') : source;
}
