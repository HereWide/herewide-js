/**
 * Batching sender for activity events (POST /v1/activity) shared by the crawler, commerce and agent helpers. Rules: never throw into the
 * host program, never wait on the network from a request path, bounded memory (oldest events dropped when the queue is full), retries with
 * backoff, and the event id makes a retry count once.
 */
export interface ActivityEventPayload { id: string; kind: string; [key: string]: unknown }
export type ActivityProductName = 'crawler' | 'commerce' | 'agent';

export interface ActivitySenderOptions {
  baseUrl: string;
  /** An API key with scope activity.write. Keep it on the server. */
  apiKey: string;
  /** The project's public key (pk_...). */
  projectKey: string;
  product: ActivityProductName;
  maxQueue?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  maxAttempts?: number;
  fetch?: typeof fetch;
  onError?: (message: string) => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ActivitySender {
  private queue: ActivityEventPayload[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private disabled = false;
  dropped = 0;
  sent = 0;
  private readonly maxQueue: number;
  private readonly batch: number;
  private readonly attempts: number;
  private readonly doFetch: typeof fetch | undefined;

  constructor(private readonly o: ActivitySenderOptions) {
    this.maxQueue = Math.max(10, o.maxQueue ?? 1000);
    this.batch = Math.min(500, Math.max(1, o.batchSize ?? 100));
    this.attempts = Math.max(1, o.maxAttempts ?? 3);
    this.doFetch = o.fetch ?? globalThis.fetch;
    if (!this.doFetch) { this.disabled = true; this.warn('fetch is not available; analytics is off.'); return; }
    this.timer = setInterval(() => { void this.flush(); }, Math.max(250, o.flushIntervalMs ?? 5000));
    (this.timer as { unref?: () => void }).unref?.();
  }

  private warn(m: string): void { try { this.o.onError?.(m); } catch { /* the host's handler failed: ignore */ } }
  get pending(): number { return this.queue.length; }

  push(event: ActivityEventPayload): void {
    if (this.disabled) return;
    this.queue.push(event);
    while (this.queue.length > this.maxQueue) { this.queue.shift(); this.dropped++; }
    if (this.queue.length >= this.batch) void this.flush();
  }

  flush(): Promise<void> {
    if (this.disabled) return Promise.resolve();
    if (this.flushing) return this.flushing;
    this.flushing = this.run().catch((e) => this.warn(`send failed: ${(e as Error)?.message ?? 'unknown'}`)).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  private async run(): Promise<void> {
    while (this.queue.length > 0 && !this.disabled) {
      const events = this.queue.splice(0, this.batch);
      if (!(await this.post(events))) {
        const room = this.maxQueue - this.queue.length;
        this.queue.unshift(...events.slice(0, Math.max(0, room)));
        this.dropped += Math.max(0, events.length - Math.max(0, room));
        return;
      }
    }
  }

  private async post(events: ActivityEventPayload[]): Promise<boolean> {
    const url = `${this.o.baseUrl.replace(/\/+$/, '')}/v1/activity`;
    const body = JSON.stringify({ project_key: this.o.projectKey, product: this.o.product, events });
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        const res = await this.doFetch!(url, { method: 'POST', body, signal: AbortSignal.timeout(5000), headers: { authorization: `Bearer ${this.o.apiKey}`, 'content-type': 'application/json' } });
        if (res.status >= 200 && res.status < 300) { this.sent += events.length; return true; }
        if (res.status === 401 || res.status === 403) { this.disabled = true; this.queue.length = 0; this.warn(`Herewide refused the API key (${res.status}); analytics is off until restart.`); return true; }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) { this.dropped += events.length; this.warn(`Herewide refused a batch (${res.status}).`); return true; }
      } catch { /* network or timeout: retry */ }
      if (attempt < this.attempts) await sleep(Math.min(4000, 250 * 4 ** (attempt - 1)) * (0.5 + Math.random() / 2));
    }
    return false;
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }
}
