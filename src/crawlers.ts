import { statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { crawlEventsFromLog } from '../vendor/sdk-server/index';

const MAX_BYTES = 200 * 1024 * 1024;

export interface CrawlerImportOptions {
  file: string;
  projectKey: string | undefined;
  /** From the HEREWIDE_API_KEY environment variable only: never a command-line argument (it would stay in shell history). */
  apiKey: string | undefined;
  origin: string;
  sourceId: string;
  version: string;
  sendIp: boolean;
  dryRun: boolean;
  fetch?: typeof fetch;
}

/**
 * `herewide crawlers import <file>`: reads an access log (Common/Combined, Vercel log drain JSON, Cloudflare Logpush JSON) and sends ONLY
 * the lines of crawlers and bots to HereWide as crawl events. People's lines are counted and dropped on your machine. The client address
 * is sent only for the moment of the published-range check (use --no-ip to keep it from leaving); HereWide never stores it.
 */
export async function importCrawlerLog(o: CrawlerImportOptions, out: (line: string) => void): Promise<number> {
  let text: string;
  try {
    if (statSync(o.file).size > MAX_BYTES) { out('That file is over 200 MB. Split it first (for example one file per day).'); return 2; }
    text = readFileSync(o.file, 'utf8');
  } catch {
    out(`Cannot read ${o.file}.`);
    return 2;
  }
  const r = crawlEventsFromLog(text, { sourceId: o.sourceId, version: o.version, sendIp: o.sendIp });
  out(`Read ${r.lines} lines: ${r.events.length} from crawlers and bots, ${r.ignored} from other visitors (not sent), ${r.unreadable} not recognised as requests.`);
  const by = new Map<string, number>();
  for (const e of r.events) by.set(String(e.client_name ?? e.actor_class), (by.get(String(e.client_name ?? e.actor_class)) ?? 0) + 1);
  for (const [k, n] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 10)) out(`  ${k}: ${n}`);
  if (o.dryRun) { out('Dry run: nothing was sent.'); return 0; }
  if (!o.projectKey || !/^pk_/.test(o.projectKey)) { out('--project-key pk_… is needed to send.'); return 2; }
  if (!o.apiKey) { out('Set HEREWIDE_API_KEY (an API key with scope activity.write) in the environment.'); return 2; }
  const doFetch = o.fetch ?? globalThis.fetch;
  let stored = 0;
  for (let i = 0; i < r.events.length; i += 500) {
    const res = await doFetch(`${o.origin}/v1/activity`, {
      method: 'POST', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${o.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ project_key: o.projectKey, product: 'crawler', events: r.events.slice(i, i + 500) }),
    });
    if (res.status < 200 || res.status >= 300) { out(`HereWide refused a batch (${res.status}). ${res.status === 404 ? 'Is AI Crawler Analytics switched on for the project?' : ''}`.trim()); return 1; }
    const body = (await res.json().catch(() => ({}))) as { stored?: number };
    stored += body.stored ?? 0;
  }
  out(`Sent ${r.events.length} events; HereWide kept ${stored} (the rest were repeats, or out of the one-day window).`);
  return 0;
}
