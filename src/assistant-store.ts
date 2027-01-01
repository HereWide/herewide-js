/**
 * Where a website keeps what its customers allowed their assistants, chosen from what the project has already: the one database connection its own code exports, or,
 * without one, a file on the server. Nothing is guessed: two connections, or one that is not plainly for everybody, and the file is used and said.
 */
import type { SiteCode } from './assistant-login';
import { blankComments, parenArgs } from './discover-actions';

export type StoreKind = 'pg' | 'postgres' | 'sqlite' | 'ioredis' | 'redis';
export interface Keeper { kind: StoreKind; /** The file with your connection, and what to import from it. */ file: string; name: string; as: 'named' | 'default' | 'member'; cjs: boolean }

/** How each connection is made, and the package that has to be imported for it to be that one. */
const MADE: Array<{ kind: StoreKind; from: RegExp; by: string }> = [
  { kind: 'pg', from: /['"]pg['"]/, by: String.raw`new\s+(?:\w+\s*\.\s*)?Pool\s*\(` },
  { kind: 'postgres', from: /['"]postgres['"]/, by: String.raw`postgres\s*\(` },
  { kind: 'sqlite', from: /['"](?:better-sqlite3|node:sqlite)['"]/, by: String.raw`new\s+(?:\w+\s*\.\s*)?(?:Database|DatabaseSync|Sqlite|SQLite)\s*\(` },
  { kind: 'ioredis', from: /['"]ioredis['"]/, by: String.raw`new\s+(?:\w+\s*\.\s*)?(?:Redis|IORedis)\s*\(` },
  { kind: 'redis', from: /['"]redis['"]/, by: String.raw`(?:await\s+)?createClient\s*\(` },
];
/** A connection for something else: a copy to read from, reports, a queue, somebody else's data. */
const ELSEWHERE = /replica|read_?only|reader|report|analytic|warehouse|legacy|archive|queue|pub|sub|cache|session|test|mock|seed|migrat/i;
/** The same said by what it connects to (WAREHOUSE_URL, 'cache.db', config.readReplica) or by the file it is in, word by word: a "publicUrl" is no "pub". */
const ELSEWHERE_WORD = /(?:^|_)(?:replicas?|read_?only|readers?|ro|reports?|reporting|analytics?|warehouse|legacy|archives?|queues?|jobs?|pub|sub|pubsub|cache|sessions?|tests?|mocks?|seeds?|migrat\w*)(?:_|$)/i;
const spokenOf = (code: string): string => code.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_');
/** With what its names stand for in the same file: `const url = process.env.WAREHOUSE_URL` says it, not `url`. */
const meant = (args: string, text: string): string => { let all = args; for (let i = 0; i < 2; i++) for (const w of new Set(all.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [])) { const is = new RegExp(String.raw`^\s*(?:export\s+)?(?:const|let|var)\s+${w.replace(/\$/g, '\\$')}\s*(?::[^=\n]+)?=\s*([^\n]*(?:\n[ \t]+[^\n]*)*)`, 'm').exec(text)?.[1]; if (is && !all.includes(is)) all += `\n${is}`; } return all; };
const forElse = (args: string, file: string): boolean => ELSEWHERE_WORD.test(spokenOf(args.replace(/[!=]==?\s*(['"`]).*?\1/g, ''))) || ELSEWHERE_WORD.test(spokenOf(file.replace(/\.\w+$/, '').split('/').slice(-2).join('/')));
const PER_REQUEST = /(?:^|\/)(?:page|layout|route|proxy|middleware)\.\w+$|(?:^|\/)herewide-|(?:^|\/)(?:scripts?|migrations?|tests?|__tests__|seeds?|bin)\//;

export function findKeeper(s: SiteCode): Keeper | null {
  const found: Keeper[] = [];
  for (const file of s.files) {
    if (!/\.[cm]?[jt]s$/.test(file) || PER_REQUEST.test(file)) continue;
    const whole = s.yours(file); if (!whole) continue;
    const text = blankComments(whole);
    for (const { kind, from, by } of MADE) {
      if (!from.test(text)) continue;
      // At the left edge of the file: one connection for the whole server, not one that a function makes.
      for (const m of text.matchAll(new RegExp(String.raw`^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:\(?[\w$.]+(?:\s+as\s+[^)\n]+\))?[\w$.]*\s*(?:\?\?=?|\|\|=?)\s*)?\(?\s*${by}([^\n]*)`, 'gm'))) {
        const name = m[2]!, n = name.replace(/\$/g, '\\$'); if (ELSEWHERE.test(name)) continue;
        const args = parenArgs(text, m.index + m[0].length - m[3]!.length - 1); if (/:memory:/.test(args) || forElse(meant(args, text), file)) continue;
        const how: Pick<Keeper, 'name' | 'as' | 'cjs'> | null = m[1] || new RegExp(String.raw`^export\s*\{[^}]*(?<![\w$])${n}(?!\s+as\b)(?![\w$])[^}]*\}`, 'm').test(text) ? { name, as: 'named', cjs: false }
          : new RegExp(String.raw`^export\s+default\s+${n}\s*;?\s*$`, 'm').test(text) ? { name, as: 'default', cjs: false }
            : new RegExp(String.raw`^module\.exports\s*=\s*${n}\s*;?\s*$`, 'm').test(text) ? { name, as: 'default', cjs: true }
              : new RegExp(String.raw`^module\.exports\s*=\s*\{[^}]*(?<![\w$.:]|:\s)${n}\s*(?=[,}\n])`, 'm').test(text) || new RegExp(String.raw`^(?:module\.)?exports\.${n}\s*=\s*${n}\s*;?\s*$`, 'm').test(text) ? { name, as: 'member', cjs: true } : null;
        if (how) found.push({ kind, file, ...how });
      }
    }
  }
  return found.length === 1 ? found[0]! : null;
}

/** The import and the store, as the customers file has them, and one sentence about it for people. */
export function keeperLines(k: Keeper | null, from: string | null): { imports: string[]; needs: string; store: string; said: string } {
  if (!k || !from) return { imports: [], needs: 'fileStore', store: 'fileStore()', said: 'in a small private file on your server, .herewide/data' };
  // A name of its own, so that it never meets one the file has already.
  const imports = [k.as === 'named' ? `import { ${k.name} as yourStore } from '${from}';` : `import ${k.as === 'member' ? 'yourStoreFile' : 'yourStore'} from '${from}';`], it = k.as === 'member' ? `yourStoreFile.${k.name}` : 'yourStore';
  const own = `your own ${k.kind === 'ioredis' || k.kind === 'redis' ? 'Redis' : 'database'} (${k.file})`;
  if (k.kind === 'pg') return { imports, needs: 'sqlStore', store: `sqlStore((text, values) => ${it}.query(text, values))`, said: `in ${own}, in one table of its own, herewide_actions, made when it is first needed` };
  if (k.kind === 'postgres') return { imports, needs: 'sqlStore', store: `sqlStore((text, values) => ${it}.unsafe(text, values as never[]))`, said: `in ${own}, in one table of its own, herewide_actions, made when it is first needed` };
  if (k.kind === 'sqlite') return { imports, needs: 'sqliteStore', store: `sqliteStore(${it})`, said: `in ${own}, in one table of its own, herewide_actions` };
  if (k.kind === 'ioredis') return { imports, needs: 'redisStore', store: `redisStore((command) => ${it}.call(command[0]!, ...command.slice(1)))`, said: `in ${own}, under names that start with herewide:` };
  return { imports, needs: 'redisStore', store: `redisStore((command) => ${it}.sendCommand(command))`, said: `in ${own}, under names that start with herewide:` };
}
/** The same line for a JavaScript file. */
export const untyped = (line: string): string => line.replace(/ as never\[\]/g, '').replace(/command\[0\]!/g, 'command[0]');
