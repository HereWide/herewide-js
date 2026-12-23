// Starts and stops the implementations, speaks to them as a customer would (REST by node:http, MCP by the official client) and counts bookings in the booking system itself.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

// The work folder: FAIR_DIR, or (the harness is installed in <work folder>/harness) the folder above this one.
export const ROOT = process.env.FAIR_DIR ?? fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, "");
export interface Impl { id: string; name: string; dir: string; env?: Record<string, string>; mcp: string; openapi: string }
export const impls: Impl[] = [
  { id: '1', name: 'Official SDK', dir: '1-official-sdk', mcp: '/api/mcp', openapi: '/openapi.json' },
  { id: '2', name: 'mcp-handler', dir: '2-mcp-handler', mcp: '/api/mcp', openapi: '/openapi.json' },
  { id: '3', name: 'fastmcp', dir: '3-fastmcp', mcp: '/mcp', openapi: '/openapi.json' },
  { id: '4', name: 'oRPC', dir: '4-orpc', mcp: '/api/mcp', openapi: '/openapi.json' },
  { id: '5', name: 'HereWide', dir: '5-herewide', mcp: '/api/mcp', openapi: '/api/openapi.json' },
];
export type Via = 'rest' | 'mcp';
export type Input = Record<string, unknown>;
export interface Reply { kind: 'done' | 'waiting' | 'refused'; reference: string | null; raw: string }

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
export function request(port: number, method: string, path: string, body?: unknown, token?: string, more: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((ok, no) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, agent, headers: { accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...more } }, (a) => {
      const chunks: Buffer[] = [];
      a.on('data', (c) => chunks.push(c)).on('end', () => ok({ status: a.statusCode!, text: Buffer.concat(chunks).toString() })).on('error', no);
    });
    r.on('error', no);
    r.end(data);
  });
}

/** A fetch on node:http: Node 26's own fetch adds about 15 ms to a loopback call on this PC, which would hide what is measured here. */
export const httpFetch = (async (url: string | URL, init: RequestInit = {}) => {
  const u = new URL(url);
  const headers = Object.fromEntries(new Headers(init.headers));
  return new Promise<Response>((ok, no) => {
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', agent, headers: { ...headers, ...(init.body ? { 'content-length': Buffer.byteLength(init.body as string) } : {}) } }, (a) => {
      const chunks: Buffer[] = [];
      a.on('data', (c) => chunks.push(c)).on('error', no).on('end', () => ok(new Response([202, 204, 304].includes(a.statusCode!) && !chunks.length ? null : Buffer.concat(chunks), { status: a.statusCode!, headers: Object.fromEntries(Object.entries(a.headers).map(([k, v]) => [k, String(v)])) })));
    });
    r.on('error', no);
    r.end(init.body as string | undefined);
  });
}) as unknown as typeof fetch;

export async function mcpClient(i: Impl, port: number, token: string | null, o: { mode?: 'auto' | 'legacy' | { pin: string }; fetch?: typeof fetch; headers?: Record<string, string> } = {}): Promise<Client> {
  const client = new Client({ name: 'fair-test', version: '1.0.0' }, { versionNegotiation: { mode: o.mode ?? 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${i.mcp}`), { requestInit: { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...o.headers } }, ...(o.fetch ? { fetch: o.fetch } : {}) }));
  return client;
}

export class Site {
  readonly impl: Impl;
  readonly dir: string;
  readonly ports: number[];
  private procs: Array<ChildProcess | null> = [];
  private clients = new Map<string, Client>();
  readonly opts: { entry: string; env: Record<string, string>; peak: boolean };
  constructor(impl: Impl, ports: number[], opts: { entry?: string; env?: Record<string, string>; tag?: string; peak?: boolean } = {}) {
    this.impl = impl;
    this.ports = ports;
    this.opts = { entry: opts.entry ?? 'server.ts', env: opts.env ?? {}, peak: opts.peak ?? false };
    this.dir = join(ROOT, 'run', impl.id + (opts.tag ?? ''));
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    const db = new DatabaseSync(join(this.dir, 'cabins.db'));
    db.exec("pragma journal_mode = wal; create table prices (cabin text primary key, minor integer not null); insert into prices values ('loch', 12000), ('glen', 9500); create table bookings (ref integer primary key autoincrement, cabin text, night text, guest text, paid integer)");
    db.close();
    // The action's own database starts in WAL mode, so that two processes starting together do not race to switch it.
    const app = new DatabaseSync(join(this.dir, 'app.db'));
    app.exec('pragma journal_mode = wal');
    app.close();
  }
  async start(n: number, env: Record<string, string> = {}): Promise<void> {
    const log = openSync(join(this.dir, 'server.log'), 'a');
    const p = spawn(process.execPath, [...(this.opts.peak ? ['--import', pathToFileURL(join(ROOT, 'harness', 'peak.mjs')).href] : []), this.opts.entry], { cwd: join(ROOT, this.impl.dir), stdio: ['ignore', log, log], env: { ...process.env, NODE_ENV: 'production', PEAK_FILE: join(this.dir, `peak-${this.ports[n]}.json`), ...this.impl.env, ...this.opts.env, PORT: String(this.ports[n]), HOSTS: `127.0.0.1:${this.ports[n]},127.0.0.1:${this.ports[n]! + 10}`, APP_DB: join(this.dir, 'app.db'), CABINS_DB: join(this.dir, 'cabins.db'), ...env } });
    this.procs[n] = p;
    for (let i = 0; i < 200; i += 1) {
      if (p.exitCode !== null) throw new Error(`${this.impl.name} stopped while starting: see ${this.dir}/server.log`);
      try { await request(this.ports[n]!, 'GET', this.impl.openapi, undefined, 'ann-token'); return; } catch { await sleep(50); }
    }
    throw new Error(`${this.impl.name} did not start`);
  }
  /** Peak working set of that process since it started, in megabytes (what Windows calls PeakWorkingSetSize), and its resident size at the last look. */
  memory(n: number): { peakMb: number; rssMb: number } {
    const m = JSON.parse(readFileSync(join(this.dir, `peak-${this.ports[n]}.json`), 'utf8')) as { rss: number; peak: number };
    return { peakMb: m.peak / 1024, rssMb: m.rss / 1048576 };
  }
  async startAll(env: Record<string, string> = {}): Promise<void> { await Promise.all(this.ports.map((_, n) => this.start(n, env))); }
  async kill(n: number): Promise<void> {
    const p = this.procs[n];
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    const gone = new Promise((r) => p.once('exit', r));
    p.kill('SIGKILL');
    await gone;
    for (const k of [...this.clients.keys()]) if (k.startsWith(`${n}|`)) this.clients.delete(k);
  }
  async stopAll(): Promise<void> { await Promise.all(this.ports.map((_, n) => this.kill(n))); }

  async call(n: number, via: Via, tool: string, input: Input, token: string | null = 'ann-token'): Promise<Reply> {
    const refs = (s: string) => /B-\d+/.exec(s)?.[0] ?? null;
    if (via === 'rest') {
      const r = await request(this.ports[n]!, 'POST', `/api/${tool}`, input, token ?? undefined);
      return { kind: r.status === 202 || (r.status === 200 && /^\{"status":"waiting"/.test(r.text)) ? 'waiting' : r.status === 200 ? 'done' : 'refused', reference: refs(r.text), raw: `${r.status} ${r.text}` };
    }
    try {
      const k = `${n}|${token}`;
      const c = this.clients.get(k) ?? (await mcpClient(this.impl, this.ports[n]!, token));
      this.clients.set(k, c);
      const r = await c.callTool({ name: tool, arguments: input });
      const s = JSON.stringify(r.structuredContent ?? r.content);
      return { kind: r.isError ? 'refused' : (r.structuredContent as Input | undefined)?.status === 'waiting' ? 'waiting' : 'done', reference: refs(s), raw: `${r.isError ? 'isError ' : ''}${s}` };
    } catch (e) { return { kind: 'refused', reference: null, raw: String((e as Error).message) }; }
  }
  bookings(where: Input = {}): Array<{ ref: number; cabin: string; night: string; guest: string; paid: number }> {
    const db = new DatabaseSync(join(this.dir, 'cabins.db'));
    try { return db.prepare(`select * from bookings where ${['1 = 1', ...Object.keys(where).map((k) => `${k} = ?`)].join(' and ')}`).all(...(Object.values(where) as string[])) as never; } finally { db.close(); }
  }
  setPrice(cabin: string, minor: number): void { const db = new DatabaseSync(join(this.dir, 'cabins.db')); db.exec('pragma busy_timeout = 5000'); db.prepare('update prices set minor = ? where cabin = ?').run(minor, cabin); db.close(); }
  async waiting(): Promise<Array<{ id: string; summary: string; amount: number }>> { return JSON.parse((await request(this.ports[0]!, 'GET', '/owner/approvals', undefined, 'owner-token')).text); }
  async approve(summaryPart: string): Promise<number> {
    const found = (await this.waiting()).filter((a) => a.summary.includes(summaryPart));
    for (const a of found) await request(this.ports[0]!, 'POST', `/owner/approvals/${a.id}`, {}, 'owner-token');
    return found.length;
  }
}
