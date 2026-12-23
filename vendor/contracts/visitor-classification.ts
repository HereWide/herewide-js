/**
 * Visitor classification for web analytics (and reusable for server-side crawler analytics).
 *
 *   classifyVisitor({ userAgent, headers, signals }) → { actorClass, confidence, provider, reasons }
 *
 * Vocabulary comes from activity-events (ACTOR_CLASSES, ACTOR_CONFIDENCE). Confidence is honest:
 *   verified  a trusted caller proved identity (signals.verifiedProvider: a verified Web Bot Auth signature or a published IP range
 *             check done by the caller). This module never verifies anything itself, so the collect route never returns it today.
 *   declared  the visitor said who it is (a documented crawler user agent, or a Signature-Agent header that was NOT verified here).
 *   inferred  we concluded it from signals (automation marker, headless browser, missing browser-only headers, request bursts).
 *   unknown   no evidence either way: a plain browser that has not shown any interaction yet.
 * A user agent alone is never "verified": anyone can send any user agent.
 */
// Pure (no dependencies) so the server SDK can use it; core re-exports it. A unit test checks this vocabulary equals activity-events'.
export const ACTOR_CLASSES = ['human', 'ai_assistant', 'ai_agent', 'ai_crawler', 'search_crawler', 'bot', 'unknown'] as const;
export type ActorClass = (typeof ACTOR_CLASSES)[number];
export const ACTOR_CONFIDENCE = ['verified', 'declared', 'inferred', 'unknown'] as const;
export type ActorConfidence = (typeof ACTOR_CONFIDENCE)[number];

export interface VisitorSignals {
  /** navigator.webdriver was true in the page (sent by the script). */
  webdriver?: boolean;
  /** The page saw a pointer, key, touch or scroll event (sent with later events of the same page). */
  interaction?: boolean;
  /** The browser reported no languages, or a zero-size window: both typical of headless tools. */
  headlessHints?: boolean;
  /** Page views by this visitor in the last minute (counted by the caller); a burst suggests a script. */
  recentPageviews?: number;
  /** Set only by a caller that has verified identity itself (Web Bot Auth signature check, published IP ranges). */
  verifiedProvider?: string;
}
export interface ClassifyInput {
  userAgent: string;
  headers?: Headers | Record<string, string | string[] | undefined | null> | null;
  signals?: VisitorSignals;
}
export interface Classification {
  actorClass: ActorClass;
  confidence: ActorConfidence;
  provider: string | null;
  reasons: string[];
}

/** Classes counted as automated traffic. */
export const AUTOMATED_CLASSES: readonly ActorClass[] = ['search_crawler', 'ai_crawler', 'ai_assistant', 'ai_agent', 'bot'];
export const isAutomatedClass = (c: string): boolean => (AUTOMATED_CLASSES as readonly string[]).includes(c);
export const isActorClass = (v: unknown): v is ActorClass => typeof v === 'string' && (ACTOR_CLASSES as readonly string[]).includes(v);

interface Known { re: RegExp; provider: string; cls: ActorClass }
// Order matters: user-triggered assistants before the crawlers of the same company.
const KNOWN: Known[] = [
  { re: /ChatGPT-User|ChatGPT Agent|OAI-Operator/i, provider: 'OpenAI', cls: 'ai_assistant' },
  { re: /Perplexity-User/i, provider: 'Perplexity', cls: 'ai_assistant' },
  { re: /Claude-User/i, provider: 'Anthropic', cls: 'ai_assistant' },
  { re: /MistralAI-User/i, provider: 'Mistral', cls: 'ai_assistant' },
  { re: /DuckAssistBot/i, provider: 'DuckDuckGo', cls: 'ai_assistant' },
  { re: /GPTBot|OAI-SearchBot/i, provider: 'OpenAI', cls: 'ai_crawler' },
  { re: /PerplexityBot/i, provider: 'Perplexity', cls: 'ai_crawler' },
  { re: /ClaudeBot|Claude-SearchBot|anthropic-ai/i, provider: 'Anthropic', cls: 'ai_crawler' },
  { re: /Google-Extended|GoogleOther|Google-CloudVertexBot/i, provider: 'Google', cls: 'ai_crawler' },
  { re: /Applebot-Extended/i, provider: 'Apple', cls: 'ai_crawler' },
  { re: /Bytespider/i, provider: 'ByteDance', cls: 'ai_crawler' },
  { re: /Amazonbot/i, provider: 'Amazon', cls: 'ai_crawler' },
  { re: /meta-externalagent|FacebookBot|meta-webindexer/i, provider: 'Meta', cls: 'ai_crawler' },
  { re: /CCBot/i, provider: 'Common Crawl', cls: 'ai_crawler' },
  { re: /cohere-ai|Diffbot|YouBot|Timpibot|ImagesiftBot/i, provider: 'AI data collector', cls: 'ai_crawler' },
  { re: /Googlebot|Google-InspectionTool|AdsBot-Google|APIs-Google/i, provider: 'Google', cls: 'search_crawler' },
  { re: /bingbot|BingPreview|msnbot/i, provider: 'Microsoft Bing', cls: 'search_crawler' },
  { re: /DuckDuckBot/i, provider: 'DuckDuckGo', cls: 'search_crawler' },
  { re: /YandexBot|YandexImages/i, provider: 'Yandex', cls: 'search_crawler' },
  { re: /Baiduspider/i, provider: 'Baidu', cls: 'search_crawler' },
  { re: /Applebot/i, provider: 'Apple', cls: 'search_crawler' },
  { re: /Slurp/i, provider: 'Yahoo', cls: 'search_crawler' },
  { re: /Sogou|Qwantify|SeznamBot|PetalBot|Ecosia/i, provider: 'Search engine', cls: 'search_crawler' },
];
const GENERIC_BOT = /bot\b|bot\/|crawl|spider|scrape|headless|phantomjs|lighthouse|pagespeed|chrome-lighthouse|preview|monitor|uptime|pingdom|curl\/|wget|python|node-fetch|axios|go-http|java\/|okhttp|libwww|httpclient|playwright|puppeteer|selenium|postman|scrapy|facebookexternalhit|whatsapp\/|slack-imgproxy|skypeuripreview|embedly|httpx|aiohttp|urllib|guzzle|apache-httpclient/i;
/** Web Bot Auth / Signature-Agent hosts of browser-based AI agents. */
const AGENT_HOSTS: Array<[RegExp, string, ActorClass]> = [
  [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, 'OpenAI', 'ai_assistant'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity', 'ai_assistant'],
  [/(^|\.)anthropic\.com$|(^|\.)claude\.ai$/, 'Anthropic', 'ai_assistant'],
  [/(^|\.)browserbase\.com$/, 'Browserbase', 'ai_agent'],
];

function header(h: ClassifyInput['headers'], name: string): string | null {
  if (!h) return null;
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name);
  const v = (h as Record<string, string | string[] | undefined | null>)[name] ?? (h as Record<string, string | string[] | undefined | null>)[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

function agentHost(value: string): string | null {
  const m = /"?(https?:\/\/)?([A-Za-z0-9.-]+)/.exec(value.trim());
  return m?.[2]?.toLowerCase() ?? null;
}

export function classifyVisitor(input: ClassifyInput): Classification {
  const ua = input.userAgent ?? '';
  const sig = input.signals ?? {};
  const reasons: string[] = [];
  const out = (actorClass: ActorClass, confidence: ActorConfidence, provider: string | null): Classification => ({ actorClass, confidence, provider, reasons });

  const known = KNOWN.find((k) => k.re.test(ua));
  if (sig.verifiedProvider) {
    reasons.push('identity verified by the caller');
    return out(known?.cls ?? 'ai_agent', 'verified', sig.verifiedProvider.slice(0, 60));
  }
  const agent = header(input.headers, 'signature-agent');
  const signed = agent !== null && header(input.headers, 'signature') !== null;
  if (agent) {
    reasons.push(signed ? 'Signature-Agent header with a signature (not verified here)' : 'Signature-Agent header without a signature');
    const host = agentHost(agent);
    const hit = host ? AGENT_HOSTS.find(([re]) => re.test(host)) : undefined;
    // A claim that was not cryptographically verified here is "declared", never "verified".
    if (hit) return out(hit[2], 'declared', hit[1]);
    return out(known?.cls ?? 'ai_agent', 'declared', known?.provider ?? (host ? host.slice(0, 60) : null));
  }
  if (known) {
    reasons.push('documented crawler user agent (not verified: user agents can be forged)');
    return out(known.cls, 'declared', known.provider);
  }
  if (GENERIC_BOT.test(ua)) {
    reasons.push('automation token in the user agent');
    return out('bot', 'declared', null);
  }

  // Inference from signals: each is weak alone; two or more (or one strong one) make it a bot.
  let score = 0;
  if (sig.webdriver) { score += 3; reasons.push('navigator.webdriver is set (browser automation)'); }
  if (sig.headlessHints) { score += 2; reasons.push('no languages or a zero-size window'); }
  const claimsChromium = /Chrome\//.test(ua) && !/CriOS|Edg(e|A|iOS)?\//.test(ua) ? true : /Edg\//.test(ua);
  if (header(input.headers, 'sec-fetch-site') === null && header(input.headers, 'sec-fetch-mode') === null && header(input.headers, 'origin') !== null) { score += 2; reasons.push('browser-only Sec-Fetch headers are missing'); }
  if (claimsChromium && header(input.headers, 'sec-ch-ua') === null && header(input.headers, 'sec-fetch-site') !== null) { score += 1; reasons.push('Chromium user agent without client hints'); }
  if (!header(input.headers, 'accept-language') && input.headers) { score += 1; reasons.push('no Accept-Language'); }
  if ((sig.recentPageviews ?? 0) > 20) { score += 3; reasons.push('more than 20 page views in a minute'); }
  if (score >= 3) return out('bot', 'inferred', null);

  if (sig.interaction) { reasons.push('the page saw real interaction'); return out('human', 'inferred', null); }
  if (score > 0) reasons.push('weak signs of automation, not enough to decide');
  // A normal browser with no evidence either way: not shown as confirmed.
  return out('human', 'unknown', null);
}

/** The documented crawler token a user agent carries (for example GPTBot), or null. For labelling only: never a verification. */
export function crawlerToken(userAgent: string): string | null {
  const k = KNOWN.find((x) => x.re.test(userAgent ?? ''));
  const m = k ? k.re.exec(userAgent) : null;
  return m ? m[0].slice(0, 60) : null;
}

/** A provider name as the activity model stores it (actor_provider): lower case, letters, digits and hyphens. */
export function providerSlug(name: string | null | undefined): string | null {
  const s = (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || null;
}
