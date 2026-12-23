/**
 * AI Crawler Analytics, server side. Works without a CDN or host feature: it sees each request in the business's own Node server (Express
 * or Connect style) or fetch handler (Next.js route handlers and middleware, Hono, Workers, ...), classifies the visitor and sends ONLY
 * automated visitors (crawlers, AI assistants, AI agents, generic bots) to Herewide as `crawl` or `robots.fetch` events. People are never
 * sent. No query string, no cookies, no headers and no IP address are stored; the address is sent for the moment of the check only,
 * so Herewide can compare it with the provider's published ranges, and is then discarded (set sendIp: false to keep it from leaving).
 *
 * The client address is taken from the socket by default. A proxy header is trusted only when you name it (ipHeader), because anyone can
 * forge x-forwarded-for, and a forged address in a provider's range would otherwise earn "verified".
 */
import { classifyVisitor, crawlerToken, providerSlug, type ActorClass } from '../contracts/visitor-classification';
import { ActivitySender, type ActivityEventPayload, type ActivitySenderOptions } from './activity-sender';

const AUTOMATED: readonly ActorClass[] = ['search_crawler', 'ai_crawler', 'ai_assistant', 'ai_agent', 'bot'];

export interface CrawlObservation {
  /** Path as requested; any query string or fragment is removed here. */
  path: string;
  status: number;
  userAgent: string;
  headers?: Headers | Record<string, string | string[] | undefined | null> | null;
  /** Client address, used for the published-range check only; never stored. */
  ip?: string | null;
  durationMs?: number | null;
  at?: Date | number | null;
  /** A stable id makes a repeated import count once. Defaults to a random one. */
  id?: string;
}

export interface CrawlEventOptions { sourceId: string; version: string; sendIp?: boolean; classes?: readonly ActorClass[] }

/** Path without query, fragment or control characters, at most 120 characters. */
export function cleanCrawlPath(raw: string): string {
  const base = (raw.split('#')[0] ?? '').split('?')[0] ?? '';
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const p = base.replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, 120);
  return p.startsWith('/') ? p : `/${p}`;
}

/** Status code to the model's outcome: 2xx and 3xx fine, 401/403/429 refused, anything else from 400 up an error. */
export function crawlOutcome(status: number): { status: 'ok' | 'error' | 'denied'; error_category?: string } {
  if (!Number.isFinite(status) || status < 400) return { status: 'ok' };
  if (status === 401 || status === 403 || status === 429) return { status: 'denied', error_category: `http_${status}` };
  return { status: 'error', error_category: `http_${status >= 500 ? '5xx' : status}` };
}

/** The activity event for one request, or null when the visitor is not automated (a person, or unknown). Pure. */
export function crawlEvent(o: CrawlObservation, opts: CrawlEventOptions): ActivityEventPayload | null {
  const c = classifyVisitor({ userAgent: o.userAgent ?? '', headers: o.headers ?? null });
  if (!(opts.classes ?? AUTOMATED).includes(c.actorClass) || c.actorClass === 'human' || c.actorClass === 'unknown') return null;
  const path = cleanCrawlPath(o.path);
  const out = crawlOutcome(o.status);
  const at = o.at instanceof Date ? o.at : typeof o.at === 'number' ? new Date(o.at) : new Date();
  const ip = opts.sendIp !== false && o.ip && /^[0-9a-fA-F:.]{3,45}$/.test(o.ip) ? o.ip : undefined;
  return {
    id: o.id ?? `cr_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
    kind: path === '/robots.txt' ? 'robots.fetch' : 'crawl',
    occurred_at: at.toISOString(),
    source_id: opts.sourceId,
    source_version: opts.version,
    actor_class: c.actorClass,
    actor_confidence: c.confidence,
    actor_provider: providerSlug(c.provider) ?? undefined,
    client_name: crawlerToken(o.userAgent ?? '') ?? undefined,
    name: path,
    status: out.status,
    error_category: out.error_category,
    duration_ms: o.durationMs === null || o.durationMs === undefined ? undefined : Math.max(0, Math.round(o.durationMs)),
    protocol: 'http',
    ...(ip ? { ip } : {}),
  };
}

export interface CrawlerAnalyticsOptions extends Omit<ActivitySenderOptions, 'product'>, Pick<CrawlEventOptions, 'sendIp' | 'classes'> {
  /** A short id for this site or server, for example "www". */
  sourceId: string;
  /** Your deployment version or commit. */
  version: string;
  /** Name a header your own proxy sets (for example "x-real-ip" on Vercel, "cf-connecting-ip" on Cloudflare). Default: the socket address. */
  ipHeader?: string;
}

export interface CrawlerAnalytics {
  /** Express or Connect middleware. Add it before your routes. */
  express: () => (req: NodeLikeRequest, res: NodeLikeResponse, next: (e?: unknown) => void) => void;
  /** Wrap a fetch handler `(request) => Response`: records after the response is made. */
  wrap: <H extends (request: Request, ...rest: never[]) => Response | Promise<Response>>(handler: H) => H;
  /** For Next.js middleware, where the final status is not known: record the visit with the status you know. */
  observe: (request: Request, status?: number, durationMs?: number) => void;
  record: (o: CrawlObservation) => void;
  flush: () => Promise<void>;
  close: () => Promise<void>;
  readonly sender: ActivitySender;
}

export interface NodeLikeRequest { method?: string; originalUrl?: string; url?: string; headers: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } }
export interface NodeLikeResponse { statusCode: number; on: (event: 'finish' | 'close', cb: () => void) => unknown }

export function createCrawlerAnalytics(options: CrawlerAnalyticsOptions): CrawlerAnalytics {
  const sender = new ActivitySender({ ...options, product: 'crawler' });
  const ev: CrawlEventOptions = { sourceId: options.sourceId, version: options.version, sendIp: options.sendIp, classes: options.classes };
  const headerIp = (h: Headers | Record<string, string | string[] | undefined>): string | null => {
    if (!options.ipHeader) return null;
    const v = typeof (h as Headers).get === 'function' ? (h as Headers).get(options.ipHeader) : (h as Record<string, string | string[] | undefined>)[options.ipHeader.toLowerCase()];
    const s = Array.isArray(v) ? v[0] : v;
    return s ? (s.split(',')[0] ?? '').trim() : null;
  };
  const record = (o: CrawlObservation): void => {
    try { const e = crawlEvent(o, ev); if (e) sender.push(e); } catch { /* never affect the host */ }
  };
  const ua = (h: Headers | Record<string, string | string[] | undefined>): string => {
    const v = typeof (h as Headers).get === 'function' ? (h as Headers).get('user-agent') : (h as Record<string, string | string[] | undefined>)['user-agent'];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  return {
    sender,
    record,
    flush: () => sender.flush(),
    close: () => sender.close(),
    express: () => (req, res, next) => {
      const started = Date.now();
      try {
        res.on('finish', () => {
          record({ path: req.originalUrl ?? req.url ?? '/', status: res.statusCode, userAgent: ua(req.headers), headers: req.headers, ip: headerIp(req.headers) ?? req.socket?.remoteAddress ?? null, durationMs: Date.now() - started });
        });
      } catch { /* ignore */ }
      next();
    },
    wrap: ((handler: (request: Request, ...rest: never[]) => Response | Promise<Response>) => async (request: Request, ...rest: never[]) => {
      const started = Date.now();
      const res = await handler(request, ...rest);
      try { record({ path: new URL(request.url).pathname, status: res.status, userAgent: ua(request.headers), headers: request.headers, ip: headerIp(request.headers), durationMs: Date.now() - started }); } catch { /* ignore */ }
      return res;
    }) as never,
    observe: (request, status = 200, durationMs) => {
      try { record({ path: new URL(request.url).pathname, status, userAgent: ua(request.headers), headers: request.headers, ip: headerIp(request.headers), durationMs: durationMs ?? null }); } catch { /* ignore */ }
    },
  };
}
