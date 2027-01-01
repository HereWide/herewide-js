/**
 * Where requests that change something are kept, so that the same one is carried out once: while it runs, after a restart, and on every copy of your server.
 * Two operations, both atomic, are all it takes; everything else is decided from what they answer. Nothing in here is sent to HereWide.
 *
 * What is kept for 24 hours: a hash of the request (never the input), whether it is running or done, your reference and the result your own code returned.
 *
 *   memoryStore()              this process only: for development, and for one server that may forget when it restarts
 *   fileStore()                one machine, survives restarts: a file it makes by itself, nothing to set up
 *   sqliteStore(db)            the same, in an SQLite database of your own (node:sqlite, better-sqlite3)
 *   sqlStore(query)            every server that uses your PostgreSQL. Makes its one table itself when that is missing
 *   redisStore(command)        every server that uses your Redis (7 or later)
 *   supabaseStore({ … })       every server of a Supabase project, over its own API: no database connection to set up
 *
 * Several businesses, or a test and a live site, in one store: give each createActions its own `namespace`. Otherwise user 42 of one is taken for user 42 of the other.
 * With HereWide your project key does this by itself.
 */
import { quiet } from './quiet';

/** A line for your log. Your `say` may throw, or be async and fail later: neither changes anything (before 25 December 2026 either could end the process, or fail the request it came with). */
const saying = (say: ((line: string) => unknown) | undefined) => (line: string): void => { try { quiet((say ?? ((l: string) => console.warn(l)))(line)); } catch { /* a line that cannot be said changes nothing */ } };
export interface Store {
  /** Keeps `value` under `key` when nothing (or only something expired) is there, and answers null. Otherwise changes nothing and answers what is there. */
  claim(key: string, value: string, seconds: number): Promise<string | null>;
  /** Replaces exactly `from` with `to` (null: removes it). False, and nothing changed, when something else is there by now. */
  swap(key: string, from: string, to: string | null, seconds: number): Promise<boolean>;
}

/**
 * One store in memory for everything in this process that names the same scope. A framework may load your actions more than once: Next.js has one copy for what runs
 * in front of the site and another for its routes, in production too, and while you develop one more after every change. What one keeps, the others have to find.
 */
export function processStore(scope: string): Store {
  const g = globalThis as { [k: symbol]: Map<string, Store> | undefined };
  const all = (g[Symbol.for('herewide.actions.process')] ??= new Map());
  let s = all.get(scope);
  if (!s) { s = memoryStore(); all.set(scope, s); }
  return s;
}

/** This process only. When full it refuses rather than forgets: a forgotten request could be carried out twice. */
export function memoryStore(most = 50_000): Store {
  const m = new Map<string, { v: string; until: number }>();
  const live = (k: string) => { const x = m.get(k); if (x && x.until <= Date.now()) { m.delete(k); return undefined; } return x; };
  return {
    async claim(k, v, s) {
      const x = live(k);
      if (x) return x.v;
      if (m.size >= most) { const now = Date.now(); for (const [old, y] of m) if (y.until <= now) m.delete(old); if (m.size >= most) throw new Error(`The store in memory is full (${most} requests in 24 hours). Use sqliteStore, sqlStore or redisStore.`); }
      m.set(k, { v, until: Date.now() + s * 1000 });
      return null;
    },
    async swap(k, from, to, s) {
      if (live(k)?.v !== from) return false;
      if (to === null) m.delete(k); else m.set(k, { v: to, until: Date.now() + s * 1000 });
      return true;
    },
  };
}

const tableName = (t: string): string => { if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$/.test(t)) throw new Error(`"${t}" is not a table name.`); return t; };

/** Runs one parameterised statement ($1, $2 …) and answers its rows: `(text, params) => pool.query(text, params)` with node-postgres, for example. */
export type SqlQuery = (text: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>;

/**
 * The table sqlStore uses. It makes it by itself the first time, where your database user may; otherwise run this once, with your own migrations. Every role but the one that owns the table (your server's) is shut out of it (no policy is
 * given), so where a database also serves tables to browsers (Supabase's Data API serves the public schema), these records, which hold
 * grants and results, are never among them. Better still, a schema browsers are not served: sqlStoreSchema('internal.herewide_actions').
 */
export const sqlStoreSchema = (table = 'herewide_actions'): string => `create table if not exists ${tableName(table)} (key text primary key, value text not null, until timestamptz not null);\ncreate index if not exists ${tableName(table).replace('.', '_')}_until on ${table} (until);\nalter table ${table} enable row level security;`;

export function sqlStore(query: SqlQuery, options: { table?: string } = {}): Store {
  const t = tableName(options.table ?? 'herewide_actions');
  const ask = async (text: string, params: unknown[]) => { const r = await query(text, params); return Array.isArray(r) ? r : r.rows; };
  const code = (e: unknown) => String((e as { code?: unknown } | null)?.code ?? '');
  // No such table (42P01): it is made once, by the first request that needs it. Several servers may do so at the same moment: the others are then told
  // that it exists, in more than one way (42710 among them: until 25 December 2026 that one was taken for "could not be made", and with six
  // servers starting together one of them said so in 6 of 40 rounds, found by an independent reader on a real PostgreSQL).
  let making: Promise<void> | undefined;
  const make = async (): Promise<void> => {
    for (const one of sqlStoreSchema(t).split(';\n')) {
      try { await ask(one.replace(/;\s*$/, ''), []); } catch (e) {
        if (['23505', '42P07', '42710', 'XX000', '40001', '40P01'].includes(code(e))) continue;
        throw new Error(`The table ${t} is missing, and could not be made (${code(e) || (e as Error)?.message}). Make it once, as the owner of your database: npx herewide actions schema`, { cause: e });
      }
    }
  };
  const rows = async (text: string, params: unknown[]) => {
    try { return await ask(text, params); } catch (e) {
      if (code(e) !== '42P01') throw e;
      try { await (making ??= make()); } catch (x) { making = undefined; throw x; }
      return ask(text, params);
    }
  };
  return {
    async claim(k, v, s) {
      // Now and then, what expired is cleared away.
      if (Math.random() < 0.01) await rows(`delete from ${t} where until < now() - interval '1 hour'`, []);
      for (let i = 0; i < 5; i += 1) {
        const mine = await rows(`insert into ${t} as x (key, value, until) values ($1, $2, now() + $3 * interval '1 second') on conflict (key) do update set value = excluded.value, until = excluded.until where x.until <= now() returning value`, [k, v, s]);
        if (mine.length) return null;
        const there = await rows(`select value from ${t} where key = $1 and until > now()`, [k]);
        if (there.length) return String(there[0]!.value);
        // It ended between the two statements: once more.
      }
      throw new Error('The request could not be kept.');
    },
    async swap(k, from, to, s) {
      const done = to === null ? await rows(`delete from ${t} where key = $1 and value = $2 returning key`, [k, from])
        : await rows(`update ${t} set value = $3, until = now() + $4 * interval '1 second' where key = $1 and value = $2 returning key`, [k, from, to, s]);
      return done.length > 0;
    },
  };
}

/** What node:sqlite's DatabaseSync and better-sqlite3 have in common. */
export interface SqliteDatabase { exec(sql: string): unknown; prepare(sql: string): { get(...params: unknown[]): unknown; run(...params: unknown[]): { changes: number | bigint } } }

/** SQLite's "somebody else is writing": node:sqlite gives a number, better-sqlite3 a name. */
const isBusy = (e: unknown): boolean => { const x = e as { errcode?: number; code?: string } | null; return [5, 6].includes((x?.errcode ?? 0) & 0xff) || /^SQLITE_(?:BUSY|LOCKED)/.test(String(x?.code)); };

/** Waits for somebody else's write without holding up the rest of the server: SQLite's own waiting would stop every request meanwhile. At most five seconds, then it is a fault. */
async function patiently<T>(f: () => T): Promise<T> {
  for (const until = Date.now() + 5000; ;) {
    try { return f(); } catch (e) { if (!isBusy(e) || Date.now() > until) throw e; }
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 45));
  }
}

/** How long this connection lets SQLite itself wait for another process's write, in milliseconds. */
const waits = (db: SqliteDatabase): number => Number(Object.values((db.prepare('pragma busy_timeout').get() ?? {}) as object)[0] ?? 0);
/** Runs f with that set to `ms`, and puts back what was there. All of it is one step: nothing of yours runs in between. */
function waiting<T>(db: SqliteDatabase, ms: number, f: () => T): T {
  const was = waits(db);
  if (was === ms) return f();
  db.exec(`pragma busy_timeout = ${ms}`);
  try { return f(); } finally { db.exec(`pragma busy_timeout = ${was}`); }
}

function keptIn(db: SqliteDatabase, t: string): Store {
  // Several processes that start together: SQLite lets one of them change this and tells the others "locked" at once, without waiting. The file keeps it for all.
  try { db.exec('pragma journal_mode = wal'); } catch (e) { if (!isBusy(e)) throw e; }
  db.exec(`create table if not exists ${t} (key text primary key, value text not null, until integer not null) without rowid`);
  const take = db.prepare(`insert into ${t} (key, value, until) values (?, ?, ?) on conflict (key) do update set value = excluded.value, until = excluded.until where ${t}.until <= ?`);
  const read = db.prepare(`select value from ${t} where key = ? and until > ?`);
  const put = db.prepare(`update ${t} set value = ?, until = ? where key = ? and value = ?`);
  const drop = db.prepare(`delete from ${t} where key = ? and value = ?`);
  const clear = db.prepare(`delete from ${t} where until <= ?`);
  /** One statement of the store's own: SQLite does not wait in it, `patiently` does. */
  const own = <T>(f: () => T): T => waiting(db, 0, f);
  /** The calls of this process take turns, in the order they came, and each has its five seconds from its own turn. Without that they competed with each
   *  other as well as with the other processes: with four processes writing without a pause 156 of 960 were refused (found by the sixteenth reader on
   *  25 December 2026). The price: behind others that wait in vain, a call waits longer than five seconds, as it did inside SQLite before. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => T): Promise<T> => { const mine = last.then(() => patiently(() => own(f))); last = mine.catch(() => undefined); return mine; };
  return {
    async claim(k, v, s) {
      // Now and then, what expired is cleared away. When somebody else is writing, another time.
      if (Math.random() < 0.01) try { own(() => clear.run(Date.now())); } catch (e) { if (!isBusy(e)) throw e; }
      for (let i = 0; i < 5; i += 1) {
        const got = await inTurn(() => { const now = Date.now(); return Number(take.run(k, v, now + s * 1000, now).changes) > 0 ? null : (read.get(k, now) as { value: string } | undefined) ?? 'gone'; });
        if (got === null) return null;
        if (got !== 'gone') return got.value;
      }
      throw new Error('The request could not be kept.');
    },
    async swap(k, from, to, s) { return inTurn(() => Number((to === null ? drop.run(k, from) : put.run(to, Date.now() + s * 1000, k, from)).changes) > 0); },
  };
}

/** One machine: `sqliteStore(new DatabaseSync('actions.db'))`. Makes its table itself. Several processes on that machine may share the file.
 *  Give it a connection of its own (docs/actions.md, "Stores", says why). It waits for another process's write by itself and not inside SQLite, so
 *  that the rest of your server goes on answering: until 25 December 2026 it let SQLite wait up to five seconds, and while another process held the
 *  file no request of any kind was answered (found by an independent reader: 2.6 seconds in 3 of 3 rounds). That holds for its own statements only.
 *  The first correction switched the waiting off for the whole connection, and two things broke (found by the sixteenth reader the same day): your
 *  website's own writes on that connection failed at once, and so did the making of the table, below, where several processes started together. */
export function sqliteStore(db: SqliteDatabase, options: { table?: string } = {}): Store {
  const t = tableName(options.table ?? 'herewide_actions').replace('.', '_');
  // Made once, while your server loads, when there is nobody to answer yet: here SQLite does wait, at least five seconds.
  return waiting(db, Math.max(waits(db), 5000), () => keptIn(db, t));
}

/** Hosts that run any number of copies of a server and throw their files away: a file there would be lost without a word. */
const FORGETFUL: Array<[string, string]> = [['VERCEL', 'Vercel'], ['NETLIFY', 'Netlify'], ['AWS_LAMBDA_FUNCTION_NAME', 'AWS Lambda'], ['K_SERVICE', 'Cloud Run'], ['FUNCTIONS_WORKER_RUNTIME', 'Azure Functions'], ['CF_PAGES', 'Cloudflare Pages']];

export interface FileStoreOptions { /** The folder. HEREWIDE_DATA_DIR, or .herewide/data where your server starts. */ folder?: string; /** Where a line about what it could not do goes. console.warn. */ say?: (line: string) => void }
/**
 * One machine, nothing to set up: a small database in a file of its own, made when it is first needed, which only your server's user can read and Git never sees. It
 * survives a restart. It does not survive a host that starts every release from a clean copy, unless HEREWIDE_DATA_DIR is a folder that stays (a disk, a volume).
 * Where a file cannot be kept (a serverless host, no SQLite in this Node.js, a disk that is read-only) it says so once and keeps them in this process, as before.
 *
 * A file that is there and cannot be opened is never replaced by an empty memory: what was stopped or withdrawn would count again. Every call fails until it can
 * be opened, so no assistant is let in, and the website itself goes on.
 */
export function fileStore(o: FileStoreOptions = {}): Store {
  let made: Store | undefined, opening: Promise<Store> | undefined, told = false;
  const say = saying(o.say);
  const memory = (why: string): Store => { say(`[herewide] What your customers allow is kept in this process only: ${why}. A restart ends it. To keep it, give "store" a database: node_modules/herewide/docs/actions.md, "Stores".`); return processStore('file'); };
  const make = async (): Promise<Store> => {
    const host = FORGETFUL.find(([name]) => process.env[name])?.[1];
    if (host) return memory(`${host} keeps no files between requests`);
    // Asked for while it runs, so that no bundler takes it for a package, and an older Node.js still loads the rest.
    const get = (process as { getBuiltinModule?: (name: string) => unknown }).getBuiltinModule, old = 'this Node.js has no SQLite (22.13 or later has it)';
    const fs = get?.('node:fs') as typeof import('node:fs') | undefined, path = get?.('node:path') as typeof import('node:path') | undefined, sqlite = get?.('node:sqlite') as { DatabaseSync: new (file: string) => SqliteDatabase & { close(): void } } | undefined;
    if (!fs || !path) return memory(old);
    const folder = path.resolve(o.folder ?? (process.env.HEREWIDE_DATA_DIR?.trim() || '.herewide/data')), file = path.join(folder, 'permissions.db');
    // Only "there is no such file" means there is none. A folder this user may not look into is not an empty one.
    const there = (): boolean => { try { fs.statSync(file); return true; } catch (e) { return !['ENOENT', 'ENOTDIR'].includes((e as { code?: string }).code ?? ''); } };
    const why = (e: unknown): string => String((e as { errstr?: string })?.errstr ?? (e as { code?: string })?.code ?? (e as Error)?.message);
    const shut = (reason: string): Error => {
      const line = `The file that keeps what your customers allow is there and cannot be opened (${reason}): ${file}. No assistant is let in until it can. Bring it back from a copy: without it, what you or a customer stopped is forgotten too. If it came along with a release, leave .herewide/data out of the release, and let HEREWIDE_DATA_DIR name a folder that stays.`;
      if (!told) { told = true; say(`[herewide] ${line}`); }
      return new Error(line);
    };
    if (!there()) {
      if (!sqlite) return memory(old);
      try {
        const ours = fs.mkdirSync(folder, { recursive: true, mode: 0o700 }) !== undefined || folder === path.resolve('.herewide/data');
        // In a folder of yours, only this file is kept out of Git, never your own.
        const git = path.join(folder, '.gitignore'), said = fs.existsSync(git) ? fs.readFileSync(git, 'utf8') : null;
        if (said === null) fs.writeFileSync(git, ours ? '*\n' : 'permissions.db*\n'); else if (!/^(?:\*|permissions\.db\*)[ \t]*\r?$/m.test(said)) fs.appendFileSync(git, `${said && !said.endsWith('\n') ? '\n' : ''}permissions.db*\n`);
        fs.closeSync(fs.openSync(file, 'a', 0o600));
      } catch (e) { if (!there()) return memory(`a file could not be made (${(e as { code?: string })?.code ?? (e as Error)?.message})`); }
    }
    if (!sqlite) throw shut(old);
    try {
      return await patiently(() => {
        const db = new sqlite.DatabaseSync(file);
        try { db.exec('pragma busy_timeout = 0'); return keptIn(db, 'herewide_actions'); } catch (e) { try { db.close(); } catch { /* it was never open */ } throw e; }
      });
    } catch (e) { throw shut(why(e)); }
  };
  // One opening for all who ask at once. One that failed is tried again by the next request: a lock ends, a file is brought back.
  const open = async (): Promise<Store> => made ?? (opening ??= make().then((s) => (made = s)).finally(() => { opening = undefined; }));
  return { claim: async (k, v, s) => (await open()).claim(k, v, s), swap: async (k, from, to, s) => (await open()).swap(k, from, to, s) };
}

/** Sends one Redis command: `(args) => client.sendCommand(args)` with node-redis, `([c, ...a]) => client.call(c, ...a)` with ioredis. */
export type RedisCommand = (args: string[]) => Promise<unknown>;

export function redisStore(command: RedisCommand, options: { prefix?: string; /** Where the one line about a Redis that may push entries out goes. Default: console.warn. */ say?: (line: string) => void } = {}): Store {
  const at = (k: string) => `${options.prefix ?? 'herewide:actions:'}${k}`;
  // "Carried out once" stands on a store that keeps what it is given. A Redis that pushes entries out when it is full does not: asked once, beside the
  // first command and never in its way, and said in one line. A Redis that does not let this be asked (many hosted ones) is left alone.
  let asked = false;
  const policy = (): void => {
    if (asked) return; asked = true;
    void command(['CONFIG', 'GET', 'maxmemory-policy']).then((r) => {
      const v: unknown = Array.isArray(r) ? r[1] : r && typeof r === 'object' ? (r as Record<string, unknown>)['maxmemory-policy'] : undefined;
      if (typeof v === 'string' && v !== 'noeviction') saying(options.say)(`[herewide] This Redis may push entries out when it is full (maxmemory-policy is ${v}). A request whose entry is pushed out can be carried out a second time. Set maxmemory-policy to noeviction for the Redis that redisStore uses.`);
    }, () => undefined);
  };
  const SWAP = "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end if ARGV[2] == '' then redis.call('del', KEYS[1]) else redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3]) end return 1";
  return {
    async claim(k, v, s) { policy(); const was = await command(['SET', at(k), v, 'NX', 'GET', 'EX', String(s)]); return was === null || was === undefined ? null : String(was); },
    async swap(k, from, to, s) { policy(); return Number(await command(['EVAL', SWAP, '1', at(k), from, to ?? '', String(s)])) === 1; },
  };
}

/**
 * What supabaseStore needs in your project, once: `supabase migration new herewide_actions`, with this in it. One table and two functions that only your server's own
 * key may use: browsers and signed-in customers are shut out of all three.
 */
export const supabaseStoreSchema = (): string => `create table if not exists public.herewide_actions (key text primary key, value text not null, until timestamptz not null);
create index if not exists herewide_actions_until on public.herewide_actions (until);
alter table public.herewide_actions enable row level security;
revoke all on table public.herewide_actions from public, anon, authenticated;
grant select, insert, update, delete on table public.herewide_actions to service_role;

create or replace function public.herewide_actions_claim(p_key text, p_value text, p_seconds integer) returns text
language plpgsql volatile security invoker set search_path = '' as $$
declare v text;
begin
  if random() < 0.01 then delete from public.herewide_actions where until < now() - interval '1 hour'; end if;
  for i in 1..5 loop
    insert into public.herewide_actions as x (key, value, until) values (p_key, p_value, now() + p_seconds * interval '1 second')
      on conflict (key) do update set value = excluded.value, until = excluded.until where x.until <= now() returning x.value into v;
    if found then return null; end if;
    select x.value into v from public.herewide_actions x where x.key = p_key and x.until > now();
    if found then return v; end if;
  end loop;
  raise exception 'The request could not be kept.';
end $$;

create or replace function public.herewide_actions_swap(p_key text, p_from text, p_to text, p_seconds integer) returns boolean
language plpgsql volatile security invoker set search_path = '' as $$
begin
  if p_to is null then delete from public.herewide_actions where key = p_key and value = p_from;
  else update public.herewide_actions set value = p_to, until = now() + p_seconds * interval '1 second' where key = p_key and value = p_from; end if;
  return found;
end $$;

revoke all on function public.herewide_actions_claim(text, text, integer), public.herewide_actions_swap(text, text, text, integer) from public, anon, authenticated;
grant execute on function public.herewide_actions_claim(text, text, integer), public.herewide_actions_swap(text, text, text, integer) to service_role;
`;

export interface SupabaseStoreOptions { /** https://abcdefgh.supabase.co */ url: string; /** Your server's own key (secret, or the older service_role key). Never in a browser. */ secretKey: string; fetch?: typeof fetch }
export function supabaseStore(o: SupabaseStoreOptions): Store {
  if (!o.url || !o.secretKey) throw new Error('supabaseStore needs the url of your project and your server\'s own key.');
  const base = new URL(o.url);
  if (base.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(base.hostname)) throw new Error('supabaseStore.url is the https address of your project.');
  const send = o.fetch ?? fetch;
  const headers = { apikey: o.secretKey, 'content-type': 'application/json', ...(o.secretKey.startsWith('sb_') ? {} : { authorization: `Bearer ${o.secretKey}` }) };
  const ask = async (name: string, body: unknown): Promise<unknown> => {
    const r = await send(`${base.origin}${base.pathname.replace(/\/+$/, '')}/rest/v1/rpc/herewide_actions_${name}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (!r.ok) { await r.body?.cancel(); throw new Error(r.status === 404 ? 'Your Supabase project does not have HereWide\'s table yet: apply the migration herewide_actions.' : `Supabase answered ${r.status} when a request was to be kept.`); }
    const text = await r.text();
    return text === '' ? null : JSON.parse(text) as unknown;
  };
  return {
    async claim(k, v, s) { const was = await ask('claim', { p_key: k, p_value: v, p_seconds: Math.ceil(s) }); if (was !== null && typeof was !== 'string') throw new Error('Supabase gave no usable answer.'); return was; },
    async swap(k, from, to, s) { const done = await ask('swap', { p_key: k, p_from: from, p_to: to, p_seconds: Math.ceil(s) }); if (typeof done !== 'boolean') throw new Error('Supabase gave no usable answer.'); return done; },
  };
}
