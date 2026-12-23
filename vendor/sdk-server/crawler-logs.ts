/**
 * Crawler log import: reads access logs you already have and turns the lines of crawlers and bots (never people) into `crawl` and
 * `robots.fetch` events. Formats: Common/Combined Log Format (Apache, nginx), JSON lines or a JSON array from Vercel log drains
 * (record fields id, timestamp, proxy.{timestamp, method, path, userAgent[], statusCode, clientIp}; Vercel docs, "Log Drains Reference"),
 * and Cloudflare Logpush HTTP requests (ClientIP, ClientRequestPath or ClientRequestURI, ClientRequestUserAgent, EdgeResponseStatus,
 * EdgeStartTimestamp, EdgeEndTimestamp, OriginResponseDurationMs; Cloudflare docs, "HTTP requests" dataset). Event ids come from the
 * line, so importing the same file twice counts once. Pure: no network, no files.
 */
import { createHash } from 'node:crypto';
import { crawlEvent, type CrawlEventOptions, type CrawlObservation } from './crawlers';
import type { ActivityEventPayload } from './activity-sender';

export type LogFormat = 'combined' | 'vercel' | 'cloudflare';

const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:(\S+) )?(\S+)(?: [^"]*)?" (\d{3}) (?:\d+|-)(?: "[^"]*" "((?:[^"\\]|\\.)*)")?/;

/** 10/Oct/2000:13:55:36 -0700 */
export function parseClfTime(s: string): Date | null {
  const m = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s);
  if (!m || MONTHS[m[2]!] === undefined) return null;
  const utc = Date.UTC(Number(m[3]), MONTHS[m[2]!]!, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const off = (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7] === '-' ? -1 : 1);
  return new Date(utc - off);
}

/** Milliseconds since the epoch, with the fraction, from seconds, ms, us or ns numbers or a date string. */
function epochMs(v: unknown): number | null {
  if (typeof v === 'string' && v && Number.isNaN(Number(v))) { const t = new Date(v).getTime(); return Number.isNaN(t) ? null : t; }
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e17 ? n / 1e6 : n > 1e14 ? n / 1e3 : n > 1e11 ? n : n * 1000; // ns, us, ms, s
}
function epoch(v: unknown): Date | null {
  const ms = epochMs(v);
  return ms === null || Number.isNaN(new Date(ms).getTime()) ? null : new Date(ms);
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function fromJson(o: Record<string, unknown>): CrawlObservation | null {
  const proxy = rec(o.proxy);
  if (proxy) { // Vercel
    const ua = Array.isArray(proxy.userAgent) ? String(proxy.userAgent[0] ?? '') : typeof proxy.userAgent === 'string' ? proxy.userAgent : '';
    const status = typeof proxy.statusCode === 'number' ? proxy.statusCode : NaN;
    if (typeof proxy.path !== 'string' || !Number.isFinite(status) || status < 0) return null;
    return { path: proxy.path, status, userAgent: ua, ip: typeof proxy.clientIp === 'string' ? proxy.clientIp : null, at: epoch(proxy.timestamp ?? o.timestamp) };
  }
  if (typeof o.ClientRequestUserAgent === 'string') { // Cloudflare Logpush
    const path = typeof o.ClientRequestPath === 'string' ? o.ClientRequestPath : typeof o.ClientRequestURI === 'string' ? o.ClientRequestURI : null;
    const status = typeof o.EdgeResponseStatus === 'number' ? o.EdgeResponseStatus : Number(o.EdgeResponseStatus);
    if (!path || !Number.isFinite(status)) return null;
    const start = epoch(o.EdgeStartTimestamp);
    const startMs = epochMs(o.EdgeStartTimestamp);
    const endMs = epochMs(o.EdgeEndTimestamp);
    const dur = startMs !== null && endMs !== null ? Math.round(endMs - startMs) : typeof o.OriginResponseDurationMs === 'number' ? o.OriginResponseDurationMs : null;
    return { path, status, userAgent: o.ClientRequestUserAgent, ip: typeof o.ClientIP === 'string' ? o.ClientIP : null, at: start, durationMs: dur !== null && dur >= 0 ? dur : null };
  }
  return null;
}

/** One line (or one already-parsed JSON record) to an observation; null for lines that are not requests. */
export function parseLogLine(line: string | Record<string, unknown>): CrawlObservation | null {
  if (typeof line !== 'string') return fromJson(line);
  const t = line.trim();
  if (!t) return null;
  if (t.startsWith('{')) { try { const o = rec(JSON.parse(t)); return o ? fromJson(o) : null; } catch { return null; } }
  const m = COMBINED.exec(t);
  if (!m) return null;
  return { path: m[4]!, status: Number(m[5]), userAgent: (m[6] ?? '').replace(/\\"/g, '"'), ip: m[1] ?? null, at: parseClfTime(m[2]!) };
}

export interface LogImportResult { events: ActivityEventPayload[]; lines: number; unreadable: number; ignored: number }

/** Crawler and bot events from a whole log (text of lines, JSON lines, or a JSON array). Humans are counted as ignored, not kept. */
export function crawlEventsFromLog(text: string, opts: CrawlEventOptions): LogImportResult {
  const out: LogImportResult = { events: [], lines: 0, unreadable: 0, ignored: 0 };
  let items: Array<string | Record<string, unknown>>;
  const trimmed = text.trimStart();
  if (trimmed.startsWith('[')) {
    try { items = (JSON.parse(trimmed) as unknown[]).map((x) => rec(x) ?? ''); } catch { items = text.split(/\r?\n/); }
  } else items = text.split(/\r?\n/);
  for (const item of items) {
    if (typeof item === 'string' && !item.trim()) continue;
    out.lines++;
    const obs = parseLogLine(item);
    if (!obs) { out.unreadable++; continue; }
    const raw = typeof item === 'string' ? item : JSON.stringify(item);
    const e = crawlEvent({ ...obs, id: `lg_${createHash('sha256').update(raw).digest('hex').slice(0, 40)}` }, opts);
    if (e) out.events.push(e); else out.ignored++;
  }
  return out;
}
