/**
 * Where requests that change something are kept, so that the same one is carried out once: while it runs, after a restart, and on every copy of your server.
 * Two operations, both atomic, are all it takes; everything else is decided from what they answer. Nothing in here is sent to HereWide.
 *
 * What is kept for 24 hours: a hash of the request (never the input), whether it is running or done, your reference and the result your own code returned.
 *
 *   memoryStore()              this process only: for development, and for one server that may forget when it restarts
 *   sqliteStore(db)            one machine, survives restarts (node:sqlite, better-sqlite3)
 *   sqlStore(query)            every server that uses your PostgreSQL
 *   redisStore(command)        every server that uses your Redis (7 or later)
 *
 * Several businesses, or a test and a live site, in one store: give each createActions its own `namespace`. Otherwise user 42 of one is taken for user 42 of the other.
 * With HereWide your project key does this by itself.
 */
export interface Store {
  /** Keeps `value` under `key` when nothing (or only something expired) is there, and answers null. Otherwise changes nothing and answers what is there. */
  claim(key: string, value: string, seconds: number): Promise<string | null>;
  /** Replaces exactly `from` with `to` (null: removes it). False, and nothing changed, when something else is there by now. */
  swap(key: string, from: string, to: string | null, seconds: number): Promise<boolean>;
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
 * The table sqlStore uses. Run it once, with your own migrations. Every role but the one that owns the table (your server's) is shut out of it (no policy is
 * given), so where a database also serves tables to browsers (Supabase's Data API serves the public schema), these records, which hold
 * grants and results, are never among them. Better still, a schema browsers are not served: sqlStoreSchema('internal.herewide_actions').
 */
export const sqlStoreSchema = (table = 'herewide_actions'): string => `create table if not exists ${tableName(table)} (key text primary key, value text not null, until timestamptz not null);\ncreate index if not exists ${tableName(table).replace('.', '_')}_until on ${table} (until);\nalter table ${table} enable row level security;`;

export function sqlStore(query: SqlQuery, options: { table?: string } = {}): Store {
  const t = tableName(options.table ?? 'herewide_actions');
  const rows = async (text: string, params: unknown[]) => { const r = await query(text, params); return Array.isArray(r) ? r : r.rows; };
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

/** One machine: `sqliteStore(new DatabaseSync('actions.db'))`. Makes its table itself. Several processes on that machine may share the file. */
export function sqliteStore(db: SqliteDatabase, options: { table?: string } = {}): Store {
  const t = tableName(options.table ?? 'herewide_actions').replace('.', '_');
  db.exec(`pragma busy_timeout = 5000; pragma journal_mode = wal; create table if not exists ${t} (key text primary key, value text not null, until integer not null) without rowid`);
  const take = db.prepare(`insert into ${t} (key, value, until) values (?, ?, ?) on conflict (key) do update set value = excluded.value, until = excluded.until where ${t}.until <= ?`);
  const read = db.prepare(`select value from ${t} where key = ? and until > ?`);
  const put = db.prepare(`update ${t} set value = ?, until = ? where key = ? and value = ?`);
  const drop = db.prepare(`delete from ${t} where key = ? and value = ?`);
  const clear = db.prepare(`delete from ${t} where until <= ?`);
  return {
    async claim(k, v, s) {
      if (Math.random() < 0.01) clear.run(Date.now());
      for (let i = 0; i < 5; i += 1) {
        const now = Date.now();
        if (Number(take.run(k, v, now + s * 1000, now).changes) > 0) return null;
        const there = read.get(k, now) as { value: string } | undefined;
        if (there) return there.value;
      }
      throw new Error('The request could not be kept.');
    },
    async swap(k, from, to, s) { return Number((to === null ? drop.run(k, from) : put.run(to, Date.now() + s * 1000, k, from)).changes) > 0; },
  };
}

/** Sends one Redis command: `(args) => client.sendCommand(args)` with node-redis, `([c, ...a]) => client.call(c, ...a)` with ioredis. */
export type RedisCommand = (args: string[]) => Promise<unknown>;

export function redisStore(command: RedisCommand, options: { prefix?: string } = {}): Store {
  const at = (k: string) => `${options.prefix ?? 'herewide:actions:'}${k}`;
  const SWAP = "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end if ARGV[2] == '' then redis.call('del', KEYS[1]) else redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3]) end return 1";
  return {
    async claim(k, v, s) { const was = await command(['SET', at(k), v, 'NX', 'GET', 'EX', String(s)]); return was === null || was === undefined ? null : String(was); },
    async swap(k, from, to, s) { return Number(await command(['EVAL', SWAP, '1', at(k), from, to ?? '', String(s)])) === 1; },
  };
}
