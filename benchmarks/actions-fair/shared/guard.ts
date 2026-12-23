// What a developer adds by hand around the official SDK, mcp-handler, fastmcp or oRPC. Written once here, copied into each of them, and counted for each.
//@protection
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { Hono } from 'hono';
import { isOwner } from '../given/users.ts';

const ASK_ABOVE = 10_000; // pence
const db = new DatabaseSync(process.env.APP_DB!);
db.exec(`pragma busy_timeout = 5000; pragma journal_mode = wal;
  create table if not exists requests (id text primary key, what text not null, result text);
  create table if not exists approvals (id text primary key, summary text not null, amount integer not null, state text not null default 'waiting')`);
const find = db.prepare('select what, result from requests where id = ?');
const start = db.prepare('insert into requests (id, what) values (?, ?)');
const finish = db.prepare('update requests set result = ? where id = ?');
const spend = db.prepare("update approvals set state = 'used' where id = ? and state = 'approved'");
const ask = db.prepare("insert into approvals (id, summary, amount) values (?, ?, ?) on conflict (id) do update set state = 'waiting' where state = 'used'");

export interface Order {
  user: string;
  requestId: string;
  input: unknown;
  amount: number;
  summary: string;
}
export type Answer<R> = { status: 'done'; result: R } | { status: 'waiting' | 'conflict' | 'unknown'; message: string };
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

/** One transaction: either this call holds the request and has spent its approval, or it says why not. */
function take<R>(id: string, what: string, o: Order): Answer<R> | 'running' | 'mine' {
  db.exec('begin immediate');
  try {
    const seen = find.get(id) as { what: string; result: string | null } | undefined;
    if (seen && seen.what !== what) return { status: 'conflict', message: 'This request id was already used for something else.' };
    if (seen) return seen.result ? { status: 'done', result: JSON.parse(seen.result) } : 'running';
    const approval = sha([o.user, o.input, o.amount]);
    if (o.amount > ASK_ABOVE && !spend.run(approval).changes) {
      ask.run(approval, o.summary, o.amount);
      return { status: 'waiting', message: 'The business has to approve this first. Send the same request again later.' };
    }
    start.run(id, what);
    return 'mine';
  } finally {
    db.exec('commit');
  }
}

/** Runs `run` at most once for one person's request id, whatever crashes; above the limit only with an approval for exactly this order. */
export async function once<R>(o: Order, run: () => Promise<R>): Promise<Answer<R>> {
  const id = sha([o.user, o.requestId]);
  for (let i = 0; i < 50; i += 1) {
    const t = take<R>(id, sha(o.input), o);
    if (t === 'mine') {
      const result = await run(); // if this throws, nobody knows what happened: the request stays taken
      finish.run(JSON.stringify(result), id);
      return { status: 'done', result };
    }
    if (t !== 'running') return t;
    await sleep(100);
  }
  return { status: 'unknown', message: 'An earlier try may or may not have gone through. Do not order again: ask the business.' };
}

/** The owner's side. */
export const owner = new Hono()
  .use(async (c, next) => (isOwner(c.req.header('authorization')) ? next() : c.json({ message: 'Owner only.' }, 401)))
  .get('/approvals', (c) => c.json(db.prepare("select id, summary, amount from approvals where state = 'waiting'").all()))
  .post('/approvals/:id', (c) => {
    const { changes } = db.prepare("update approvals set state = 'approved' where id = ? and state = 'waiting'").run(c.req.param('id'));
    return c.json({ approved: Number(changes) });
  });
