/**
 * Following a route into the project's own code, as text (nothing is run). A handler often leaves "who is asking?" to a helper of its own
 * (`const actor = await resolveActor(request)`), under a name nobody could list, so the names in the handler are not enough: what it calls is read too,
 * from the file each name is imported from, until only packages are left.
 *
 * The answer is careful in one direction. Finding a sign-in check keeps a route from being offered to everybody; so does code that could not be found
 * where the site has sign-in in front. Nothing found here ever makes a route more open than its own text says.
 */
import { statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { builtinModules } from 'node:module';
import { join, posix } from 'node:path';
import { asYours } from './own-lines';

/** Reads who is asking: a session, the visitor's cookies, or the credential a request came with. An outgoing call's own Authorization header is not that. */
const ASKS_WHO = new RegExp([
  // HereWide's own line for the customer, or the one an assistant acts for (docs/customers-assistants.md, "In your own code"): it may be all that a page or handler asks.
  String.raw`\bwebsite\s*\.\s*(?:user|act)\s*\(`,
  String.raw`\blocals\.(?:user|session|auth)\b`,
  String.raw`\b(?:getServerSession|getSession|getUser|getUserSession|requireUserSession|currentUser|requireUser|requireAuth|requireSession|requireLogin|requireAdmin|verifyToken|verifyJwt|verifyIdToken|getToken|getAuth|withAuth|withApiAuthRequired|withPageAuthRequired|authenticate|isAuthenticated|ensureAuthenticated|ensureLoggedIn|isLoggedIn|loginRequired|authMiddleware|authGuard|clerkMiddleware|bearerAuth|basicAuth)\b`,
  String.raw`\bjwt\.verify|\bjwtVerify\b|\bauth\(\)|\bauth\.protect\b|\bcookies\(\)|\.auth\.getUser\b|\bsession\.user\b`,
  String.raw`\b(?:req|request|ctx\.request|event)\.(?:user|session|auth|cookies)\b|\bctx\.state\.user\b|\bres\.locals\.user`,
  String.raw`\bheaders?(?:\s*\(\s*\))?\s*\)*\s*(?:\?\.|\.)?\s*(?:get\s*\(\s*|\[\s*)?['"\x60]?(?:authorization|cookie|x-(?:api|auth|admin|access|secret|internal)[\w-]*)\b`,
].join('|'), 'i');
/** A handler that says no to somebody, in its own words. */
const SAYS_NO = /\b(?:401|403)\b|\bunauthori[sz]ed\b|\bunauthenticated\b/i;
/** The visitor's cookies: a session in front of a site only when sign-in is mentioned too (a language choice is a cookie as well). */
const COOKIES = /\bcookies\b/i;
const SIGN_IN_WORDS = /\b(?:401|403)\b|log-?in|sign-?in|auth|session|token|passw/i;
/** A response that is not the page asked for. In front of every route, that is how somebody is turned away. */
const TURNS_AWAY = /\bredirect\b|\brewrite\s*\(|\bnew\s+(?:Next)?Response\b|\bResponse\s*\.\s*(?:json|error)\b|\b(?:notFound|unauthorized|forbidden)\s*\(|\brequest\s*\.\s*headers\s*\.\s*(?:set|append)\b|\bnew\s+Headers\b/;
/** A visitor who is not signed in is sent to the sign-in page, or told that they may not. */
const SENDS_TO_SIGN_IN = /\bredirect\w*\s*\(\s*(?:\d+\s*,\s*)?[^)]{0,80}?(?:log-?in|sign-?in|\/auth\b)|\b(?:unauthorized|forbidden)\s*\(\s*\)|\bredirectToSignIn\b|\bauth\.protect\b/i;
/** Packages that answer nobody by themselves: what is imported from them cannot turn a visitor away without the site's own code saying so. */
const PASSIVE = /^(?:next\/(?:server|headers)|@supabase\/(?:ssr|supabase-js)|server-only)$/;

const EXT = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx', '.cjs', '.cts', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];
const BUILTIN = new Set(builtinModules);
const TOP = /\n(?=(?:export|async\s+function|function|const|let|var|class|abstract\s+class|type|interface|enum|declare|import)\b)/g;
const DECLARED = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|class|abstract\s+class|enum)\s+([A-Za-z_$][\w$]*)/;

interface Source { imports: Map<string, { from: string; name: string }>; parts: Map<string, string>; stars: string[]; fallback: string | null }
export interface Reached { text: string[]; packages: Set<string>; unread: boolean }

/** Comments out, line breaks kept. Strings stay: a header's name is in one. */
function bare(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/' && text[i - 1] !== '\\') { const e = text.indexOf('\n', i); if (e < 0) break; i = e - 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? text.length : e + 2; out += text.slice(i, end).replace(/[^\n]/g, ''); i = end - 1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      for (; j < text.length && text[j] !== c && (c === '`' || text[j] !== '\n'); j++) if (text[j] === '\\') j++;
      out += text.slice(i, j + 1); i = j; continue;
    }
    out += c;
  }
  return out;
}

/** A declaration without the statements after it: `const app = express();` is not everything the file then does with app. */
function own(part: string): string {
  let depth = 0;
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (c === '"' || c === "'" || c === '`') { for (i++; i < part.length && part[i] !== c && (c === '`' || part[i] !== '\n'); i++) if (part[i] === '\\') i++; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '\n' && depth <= 0 && /\S/.test(part.slice(0, i)) && /[A-Za-z_$]/.test(part[i + 1] ?? '')) return part.slice(0, i);
  }
  return part;
}

/** The project's own import aliases: tsconfig's or jsconfig's paths, and the ones each framework brings. */
function aliases(root: string): Array<{ prefix: string; exact: boolean; to: string[] }> {
  const out: Array<{ prefix: string; exact: boolean; to: string[] }> = [];
  for (const f of ['tsconfig.json', 'jsconfig.json']) {
    try {
      const t = JSON.parse(bare(readFileSync(join(root, f), 'utf8')).replace(/,(\s*[}\]])/g, '$1')) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
      const base = t.compilerOptions?.baseUrl ?? '.';
      for (const [k, to] of Object.entries(t.compilerOptions?.paths ?? {})) out.push({ prefix: k.replace(/\*$/, ''), exact: !k.endsWith('*'), to: to.map((x) => posix.join(base, x.replace(/\*$/, ''))) });
      if (t.compilerOptions?.baseUrl) out.push({ prefix: '', exact: false, to: [base] });
    } catch { /* none, or not readable: the usual ones below */ }
  }
  out.push({ prefix: '$lib/', exact: false, to: ['src/lib/'] }, { prefix: '$lib', exact: true, to: ['src/lib/index'] }, { prefix: '~~/', exact: false, to: ['./'] }, { prefix: '@@/', exact: false, to: ['./'] },
    { prefix: '@/', exact: false, to: ['src/', './', 'app/'] }, { prefix: '~/', exact: false, to: ['src/', './', 'app/'] });
  return out;
}

export function reader(root: string, dependencies: Record<string, string>, files: string[]) {
  const alias = aliases(root);
  const sources = new Map<string, Source | null>();

  // The files were listed once already: asking the disk again for every name would take minutes on a real site.
  const known = new Set(files);
  const fileAt = (rel: string): string | null => {
    for (const e of EXT) {
      const p = posix.normalize(rel.replace(/\\/g, '/')).replace(/\/$/, '') + e;
      // TypeScript's own habit: './x.js' is written for x.ts.
      for (const q of [p, p.replace(/\.js$/, '.ts'), p.replace(/\.mjs$/, '.mts')]) if (known.has(q)) return q;
    }
    return null;
  };
  /** A file of the project; 'package' for something installed; null for code of the project's own that could not be found. */
  const find = (spec: string, from: string): string | 'package' | null => {
    if (spec.startsWith('.')) return fileAt(posix.join(posix.dirname(from), spec));
    for (const a of alias) if (a.exact ? spec === a.prefix : spec.startsWith(a.prefix)) for (const to of a.to) { const f = fileAt(a.exact ? to : posix.join(to, spec.slice(a.prefix.length))); if (f) return f; }
    if (/^(?:node:|\$app\/|\$env\/|astro:|#imports$|#app|h3$|virtual:)/.test(spec) || BUILTIN.has(spec.split('/')[0]!)) return 'package';
    const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
    const version = dependencies[name];
    // Another package of the same repository is the project's own code, somewhere this does not look.
    return version !== undefined && !/^(?:workspace:|file:|link:|\*$)/.test(version) ? 'package' : null;
  };

  const read = (file: string): Source | null => {
    if (sources.has(file)) return sources.get(file)!;
    let s: Source | null = null;
    try {
      const abs = join(root, file);
      if (statSync(abs).size <= 400_000) {
        const text = bare(asYours(readFileSync(abs, 'utf8')));
        s = { imports: new Map(), parts: new Map(), stars: [], fallback: null };
        for (const m of text.matchAll(/\bimport\s+(?!type\b)([^'"();]*?)\s*\bfrom\s*['"]([^'"]+)['"]/g)) {
          const [names, from] = [m[1]!, m[2]!];
          const braces = /\{([^}]*)\}/.exec(names)?.[1];
          for (const n of (braces ?? '').split(',')) { const x = /^\s*(?!type\s)([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(n); if (x) s.imports.set(x[2] ?? x[1]!, { from, name: x[1]! }); }
          const rest = names.replace(/\{[^}]*\}/, '');
          const all = /\*\s*as\s+([\w$]+)/.exec(rest)?.[1];
          if (all) s.imports.set(all, { from, name: '*' });
          const one = /^\s*([\w$]+)/.exec(rest)?.[1];
          if (one) s.imports.set(one, { from, name: 'default' });
        }
        for (const m of text.matchAll(/(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          if (m[1]!.startsWith('{')) for (const n of m[1]!.slice(1, -1).split(',')) { const x = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(n); if (x) s.imports.set(x[2] ?? x[1]!, { from: m[2]!, name: x[1]! }); }
          else s.imports.set(m[1]!, { from: m[2]!, name: '*' });
        }
        for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) for (const n of m[1]!.split(',')) { const x = /^\s*(?!type\s)([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(n); if (x) s.imports.set(x[2] ?? x[1]!, { from: m[2]!, name: x[1]! }); }
        for (const m of text.matchAll(/\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g)) s.stars.push(m[1]!);
        // Top-level statements start at the left edge: each is one part, by the name it declares.
        for (const whole of `\n${text}`.split(TOP)) {
          const part = own(whole);
          const name = DECLARED.exec(part.trimStart())?.[1];
          if (name) s.parts.set(name, `${s.parts.get(name) ?? ''}\n${part}`);
          if (/^\s*export\s+default\b/.test(part)) s.fallback = part;
          const spread = /^\s*(?:export\s+)?(?:const|let|var)\s*[{[]([^}\]=]*)[}\]]\s*(?::[^=]*)?=/.exec(part)?.[1];
          for (const n of (spread ?? '').split(',')) { const x = /([\w$]+)\s*$/.exec(n.trim())?.[1]; if (x) s.parts.set(x, part); }
        }
        for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}(?!\s*from)/g)) for (const n of m[1]!.split(',')) { const x = /^\s*([\w$]+)\s+as\s+([\w$]+)\s*$/.exec(n); if (x && s.parts.has(x[1]!)) { if (x[2] === 'default') s.fallback = s.parts.get(x[1]!)!; else s.parts.set(x[2]!, s.parts.get(x[1]!)!); } }
      }
    } catch { /* not readable */ }
    sources.set(file, s);
    return s;
  };

  /** Nuxt puts what server/utils exports in every route's reach, with no import to follow. */
  let auto: Map<string, string> | null = null;
  const autoImports = (): Map<string, string> => {
    if (auto) return auto;
    auto = new Map();
    if (dependencies.nuxt !== undefined) for (const f of files) if (/^server\/utils\/.+\.[cm]?[jt]s$/.test(f)) for (const n of read(f)?.parts.keys() ?? []) auto.set(n, f);
    return auto;
  };

  /** Every part of the project's own code that `text`, written in `file`, can reach. */
  function reach(file: string, text: string, enough: (text: string) => boolean = () => false): Reached {
    const out: Reached = { text: [], packages: new Set(), unread: false };
    const seen = new Set<string>();
    const queue: Array<{ file: string; text: string }> = [{ file, text: bare(text) }];
    const named = (f: string, name: string, depth = 0): void => {
      const key = `${f}#${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      const s = read(f);
      if (!s || depth > 12) { out.unread = true; return; }
      if (name === '*') { for (const n of s.parts.keys()) named(f, n, depth + 1); if (s.fallback) queue.push({ file: f, text: s.fallback }); for (const x of s.stars) through(f, x, '*', depth + 1); return; }
      const part = name === 'default' ? s.fallback : s.parts.get(name);
      if (part) { queue.push({ file: f, text: part }); return; }
      const again = s.imports.get(name);
      if (again) { through(f, again.from, again.name, depth + 1); return; }
      if (s.stars.length) { for (const x of s.stars) through(f, x, name, depth + 1); return; }
      out.unread = true;
    };
    const through = (f: string, spec: string, name: string, depth = 0): void => {
      const to = find(spec, f);
      if (to === null) out.unread = true;
      else if (to === 'package') out.packages.add(spec);
      else if (!/\.(?:json|css|svg|png)$/.test(to)) named(to, name, depth);
    };
    while (queue.length) {
      if (out.text.length >= 600) { out.unread = true; break; }
      const at = queue.shift()!;
      out.text.push(at.text);
      if (enough(at.text)) break;
      const s = read(at.file);
      if (!s) { out.unread = true; continue; }
      for (const id of new Set(at.text.match(/[A-Za-z_$][\w$]*/g) ?? [])) {
        const imported = s.imports.get(id);
        if (imported) through(at.file, imported.from, imported.name);
        else if (s.parts.has(id)) named(at.file, id);
        else if (autoImports().has(id)) named(autoImports().get(id)!, id);
      }
      // import('./x') inside a function, used in place.
      for (const m of at.text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) through(at.file, m[1]!, '*');
    }
    return out;
  }

  return {
    /** A file and everything of the project's own that it uses, as one text. */
    everything(file: string): string { try { return reach(file, asYours(readFileSync(join(root, file), 'utf8'))).text.join('\n'); } catch { return ''; } },
    /** Does this code, or anything of the project's own that it uses, say this? */
    says(file: string, text: string, what: RegExp): boolean { return reach(file, text, (t) => what.test(t)).text.some((t) => what.test(t)); },
    /** The project's own file that an import in `from` names, or null. */
    fileOf(spec: string, from: string): string | null { const f = find(spec, from); return f === 'package' ? null : f; },
    /** Does this code, or anything of the project's own that it uses, send away a visitor who is not signed in (to a sign-in page, or with a refusal)? */
    needsSignIn(file: string, text: string): boolean {
      const r = reach(file, text);
      return r.text.some((t) => SENDS_TO_SIGN_IN.test(t)) && r.text.some((t) => ASKS_WHO.test(t));
    },
    /** Does this code, or anything of the project's own that it uses, read who is asking? `unread`: some of it could not be found. */
    asksWho(file: string, text: string): { asks: boolean; unread: boolean } {
      const r = reach(file, text, (t) => ASKS_WHO.test(t));
      return { asks: SAYS_NO.test(r.text[0] ?? '') || r.text.some((t) => ASKS_WHO.test(t)), unread: r.unread };
    },
    /**
     * What runs in front of a Next.js site: 'none' has nothing to do with sign-in; 'refresh' keeps a visitor's session alive and lets everybody through
     * (each route then decides for itself); 'gate' may turn people away, which is also the answer whenever some of it could not be read.
     */
    inFront(file: string): 'none' | 'refresh' | 'gate' {
      let text: string;
      try { text = asYours(readFileSync(join(root, file), 'utf8')); } catch { return 'gate'; }
      const r = reach(file, text);
      const asks = r.text.some((t) => ASKS_WHO.test(t.replace(/\bcookies\b/gi, ''))) || (r.text.some((t) => COOKIES.test(t)) && r.text.some((t) => SIGN_IN_WORDS.test(t)));
      if (r.unread) return 'gate';
      const passive = [...r.packages].every((p) => PASSIVE.test(p));
      const away = r.text.some((t) => TURNS_AWAY.test(t) || (/\bthrow\b/.test(t) && ASKS_WHO.test(t)));
      if (passive && !away) return asks ? 'refresh' : 'none';
      return asks ? 'gate' : 'none';
    },
  };
}
