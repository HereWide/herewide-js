/**
 * What `npx herewide install` writes for a website whose customers may let an AI assistant act for them, in one call that never stops your website:
 *
 *   export const access = assistants({ plan, site, settings: { HEREWIDE_GRANT_KEY: process.env.HEREWIDE_GRANT_KEY }, customers: () => ({ user, byId, store }) });
 *   export const actions = createActions({ ...access.options });
 *   export const { GET, POST } = actions.http('/api/actions', { hosts, ...access.http });
 *
 * Your own pages load this file, so a mistake here must not become an error on them. A setting that is missing or wrong, or a plan that cannot be read, leaves
 * assistants OFF: nothing is offered to one, no permission is accepted, your log says why, and people sign in and buy as before. An area of the plan that cannot
 * be offered as it is written is left out by itself, and said so.
 */
import { createHash } from 'node:crypto';
import { checkAgentAccounts, type AgentAccountOptions, type AgentApplicant } from './agent-accounts';
import type { GrantLimits, GrantOptions } from './grants';
import { privateKeyOf } from './grants';
import type { HttpOptions } from './http';
import type { ActionsOptions, Risk } from './index';
import { checkSignInWith, type SignInOptions } from './sign-in';
import { processStore, type Store } from './store';
import { quiet } from './quiet';
import { areaUnclear, OUTCOMES, pagePatterns, type WebsiteArea } from './website';

/** One area as herewide.actions.json has it. Nothing is offered until `offered` is true. */
export interface PlannedArea { offered?: boolean; title?: string; description?: string; risk?: Risk | string | null; pages?: string[]; /** Names after the ? in the address your website goes on to when it did not do it: ["problem"] for /account?problem=full. */ notDone?: string[]; /** With HereWide: what it counts as when it was done, such as booking_confirmed, order_placed or enquiry_submitted. Needs notDone, or done in code. */ outcome?: string; /** For assistants without a browser here (Claude, ChatGPT): what the form's fields are called, or { name: what it means }; json when the page's script sends JSON; tool: false keeps it to an assistant's own browser. */ fields?: string[] | Record<string, string>; json?: boolean; tool?: boolean | { fields?: string[] | Record<string, string>; json?: boolean }; [more: string]: unknown }
/** AI agents that act for themselves, not for a customer of yours, each with an account of its own (agent-accounts.ts). None, until `offered` is true. */
export interface PlannedAgents {
  offered?: boolean;
  /** What such an account may use: names of your operations and website areas that you offer. */
  may?: string[];
  /** Agents that get one at once, by their domain. Everybody else waits for your answer in HereWide, or is refused where HereWide is not connected. */
  accept?: string[];
  /** The most one may spend, in each period of `days` (30). Needed for anything that costs money. */
  limits?: GrantLimits | null; days?: number;
  /** The https address of your terms for agents, if they have to agree to some. */
  terms?: string | null;
  [more: string]: unknown;
}
export interface AssistantsPlan { website?: { signIn?: string; /** Your business's time zone, such as Europe/London: the days and times your customers read. */ timeZone?: string; areas?: Record<string, PlannedArea> } | undefined; agents?: PlannedAgents | undefined; [more: string]: unknown }
/** Your customers: who is signed in, one by id, and where permissions are kept. */
export interface CustomerSource<U> { user: (request: Request) => U | null | Promise<U | null>; byId: (id: string) => U | null | Promise<U | null>; userId?: (user: U) => string | number; store?: Store; /** Your sign-in's cookies, when only this knows their names. */ loginCookies?: string[] }
export interface AssistantsOptions<U, C extends CustomerSource<U>> {
  /** herewide.actions.json. Its "website" says where your customers sign in and which areas are offered. */
  plan: AssistantsPlan;
  /** Your website's address, such as https://shop.example. Empty or missing: off. */
  site: string | null | undefined;
  /** What has to be set on your server, by name. HEREWIDE_GRANT_KEY signs the permissions (npx herewide actions key makes one). */
  settings: { HEREWIDE_GRANT_KEY: string | undefined } & Record<string, string | undefined>;
  /** Made only once every setting is there. */
  customers: () => C;
  /** What a plan cannot hold, by area: terms for a purchase (your own price), done, reference, outcome, same. */
  code?: Record<string, Partial<WebsiteArea<U>>>;
  /** Your own sign-in's cookies: taken out of an assistant's browser when a customer signs it in. */
  loginCookies?: string[];
  /** The most any customer can allow. A currency is needed before anything can be bought. */
  most?: GrantOptions<U>['most'];
  /** Customers who have an account with ChatGPT, Claude or another provider can sign in to your website with it (sign-in.ts). A provider without a client ID is off. */
  signInWith?: SignInOptions<U>;
  /** Makes an account for an AI agent that acts for itself, when the plan offers them ("agents"): yours, marked as an agent's, never a customer's. null: no. */
  agentAccount?: (agent: AgentApplicant) => U | null | undefined | Promise<U | null | undefined>;
  /** Whether an account of yours is an agent's, by the mark agentAccount gave it. Without it, agents have no accounts here: a customer's could be given to one. */
  isAgent?: (account: U) => boolean | Promise<boolean>;
  /** Where the actions are served. Default /api/actions. */
  route?: string;
  /** How long one token of a permission lasts, in seconds: 60 to 3600, default 900. The permission itself lasts as long as your customer chose; the assistant renews its token. */
  accessTokenSeconds?: number;
  /** Told why assistants are off, or an area is left out. Default: one line each on console.warn. */
  log?: (message: string) => void;
}
export interface Assistants<U, C> {
  /** Whether customers can connect an assistant now. */
  on: boolean;
  /** Why not, or which areas were left out. Names of settings, never their values. */
  problems: string[];
  /** The areas that are offered. */
  areas: string[];
  /** Whether AI agents that act for themselves can have an account of their own. */
  agents: boolean;
  /** For createActions({ ...access.options }). Empty when off. */
  options: Pick<ActionsOptions<U>, 'user' | 'userId' | 'store' | 'grants' | 'website' | 'places'>;
  /** For actions.http(route, { ...access.http }). Empty when off. */
  http: Pick<HttpOptions, 'authorizationServer' | 'personalAgents' | 'signInWith'>;
  /** What `customers` made; null when off. */
  customers: C | null;
}

/** Who a user is, as createActions reads it (index.ts, userIdOf). */
const idOf = <U>(u: U, by?: (user: U) => string | number): string | number | null => {
  if (by) return by(u);
  if (typeof u === 'string' || typeof u === 'number') return u;
  const id = isObj(u) ? ['id', 'sub', 'userId', 'user_id'].map((k) => u[k]).find((v) => v !== undefined && v !== null) : null;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/;

/** This computer's own names. */
const HERE = /^(?:localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/i;
/** A host name, in any script, or an address in numbers; a port may follow. */
const HOST = /^(?:[\p{L}\p{N}_](?:[\p{L}\p{M}\p{N}_-]*[\p{L}\p{M}\p{N}_])?(?:\.[\p{L}\p{N}_](?:[\p{L}\p{M}\p{N}_-]*[\p{L}\p{M}\p{N}_])?)*\.?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/iu;

/**
 * Your website's address for assistants: https and the first of SITE_HOSTS; without it, in development only, this computer at the port your server was given. A name
 * of this computer in SITE_HOSTS (localhost, shop.localhost:4000) is http at that port: a production build tried here, before it goes anywhere.
 * https:// before the name, and one slash after it, change nothing about which name is meant. Anything else that is no name gives an address that cannot be read, and
 * assistants() is then off and says why: never one that looks right and that nobody can reach.
 */
export function siteAddress(plan: AssistantsPlan & { apiBaseUrl?: unknown }, env: Record<string, string | undefined> = process.env): string {
  const given = env.SITE_HOSTS?.split(',')[0]?.trim(), at = given?.replace(/^https:\/\//i, '').replace(/\/$/, '').replace(/\.(?=(?::\d+)?$)/, ''), host = at && /^http:\/\//i.test(at) && HERE.test(at.slice(7)) ? at.slice(7) : at;
  if (given && !(host && HOST.test(host) && URL.canParse(`https://${host}`))) return 'https://SITE_HOSTS is not a name';
  const here = HERE.exec(host ?? '');
  if (host && !here) return `https://${host}`;
  if (here && (here[1] || /^\d+$/.test(env.PORT ?? ''))) return `http://${host!.toLowerCase()}${here[1] ? '' : `:${env.PORT!}`}`;
  const local = typeof plan?.apiBaseUrl === 'string' ? plan.apiBaseUrl : '';
  if ((env.NODE_ENV === 'production' && !here) || !LOCAL.test(local)) return '';
  return /^\d+$/.test(env.PORT ?? '') ? `http://localhost:${env.PORT}` : local;
}
/** How the plan has an area as a tool. Names only: what they mean is for the developer to add. */
const toolOf = (a: PlannedArea): WebsiteArea['tool'] => {
  if (a.tool === false) return false;
  // In the plan "fields" and "json" stand beside "tool"; in code they are inside it. Written as in code ("tool": { "fields": … }) they are read as well:
  // a coding assistant that wrote a plan from the types did, and the tool then named no field of the form (25 December 2026).
  const inside: { fields?: unknown; json?: unknown } = isObj(a.tool) ? a.tool : {};
  const named = (f: unknown) => (Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string').map((x) => [x, ''] as const) : isObj(f) ? Object.entries(f).filter((x): x is [string, string] => typeof x[1] === 'string') : []);
  // An empty "fields" beside "tool" names nothing, and does not hide those inside it.
  const beside = named(a.fields), names = beside.length ? beside : named(inside.fields);
  return { ...(names.length ? { fields: Object.fromEntries(names.slice(0, 100).map(([k, v]) => [k.slice(0, 100), v.slice(0, 300)])) } : {}), ...(a.json === true || inside.json === true ? { json: true } : {}) };
};
/** What an area of the plan may hold: what npx herewide install writes (FoundArea in assistant-login.ts) and what is read here. A comment begins with $, _ or /. */
const AREA_WORDS = new Set(['offered', 'title', 'description', 'risk', 'pages', 'from', 'sensitive', 'needs', 'fields', 'json', 'tool', 'notDone', 'outcome']);
/** Words of an area that nobody reads, such as a misspelt "feilds": the assistant would lack what they were to say, and nobody would know why. */
const unread = (a: PlannedArea): string[] => [...Object.keys(a).filter((k) => !AREA_WORDS.has(k)), ...(isObj(a.tool) ? Object.keys(a.tool).filter((k) => k !== 'fields' && k !== 'json').map((k) => `tool.${k}`) : [])].filter((k) => !/^(?:tool\.)?[$_/]/.test(k));
/** The areas of a plan that can be offered as they are written, why the others cannot, and what in an offered one nobody reads. Pure: the installer's check uses it too. */
export function plannedAreas<U = unknown>(plan: AssistantsPlan, code: Record<string, Partial<WebsiteArea<U>>> = {}): { areas: Record<string, WebsiteArea<U>>; problems: string[] } {
  const areas: Record<string, WebsiteArea<U>> = {}; const problems: string[] = [];
  const w = isObj(plan) && isObj(plan.website) ? plan.website : {};
  for (const [name, a] of Object.entries(isObj(w.areas) ? w.areas : {})) {
    // Only the word true offers something: "yes", 1 or "true" are a mistake, and a mistake opens nothing.
    if (!isObj(a) || a.offered !== true) { if (isObj(a) && a.offered !== undefined && a.offered !== false) problems.push(`${name}: "offered" is true or false`); continue; }
    const why = !/^[a-z][a-z0-9_]{0,59}$/.test(name) || name === 'website_sign_in' ? 'its name needs small letters, digits and _'
      : typeof a.title !== 'string' || !a.title.trim() || a.title.length > 100 || typeof a.description !== 'string' || !a.description.trim() || a.description.length > 1000 ? 'it needs a title and a description, which your customer reads before allowing it'
        : !['read', 'write', 'purchase'].includes(String(a.risk)) ? 'its risk is read, write or purchase'
          : !Array.isArray(a.pages) || !a.pages.length || a.pages.some((p) => typeof p !== 'string') ? 'it needs its pages'
            : Array.isArray(a.sensitive) && a.sensitive.length ? `it looks sensitive (${a.sensitive.join(', ')}): empty "sensitive" once you have checked its pages`
              : a.outcome !== undefined && (typeof a.outcome !== 'string' || !OUTCOMES.includes(a.outcome) || a.risk === 'read') ? `its outcome is one of ${OUTCOMES.join(', ')}, for something that changes`
              : a.risk === 'purchase' && typeof code[name]?.terms !== 'function' ? 'a purchase needs terms in code: the price your own server works out' : null;
    if (why) { problems.push(`${name}: ${why}`); continue; }
    const area = { ...code[name], title: a.title as string, description: a.description as string, risk: a.risk as Risk, pages: a.pages as string[], tool: a.tool === false ? false : code[name]?.tool ?? toolOf(a), ...(a.notDone !== undefined && code[name]?.notDone === undefined ? { notDone: a.notDone } : {}), ...(a.outcome !== undefined && code[name]?.outcome === undefined ? { outcome: a.outcome } : {}) } as WebsiteArea<U>;
    const unclear = areaUnclear(area); if (unclear) { problems.push(`${name}: ${unclear}`); continue; }
    // The same reading as createActions does, with the areas accepted so far: a page written wrongly, or in two areas, leaves this one out.
    try { pagePatterns({ ...areas, [name]: area } as Record<string, Pick<WebsiteArea, 'risk' | 'pages'>>); areas[name] = area; } catch (e) { problems.push(`${name}: ${(e as Error).message}`); continue; }
    for (const k of unread(a)) problems.push(`${name}: nothing here reads "${k.slice(0, 60)}", so what it says is not used (is it misspelt, or something that goes into your code?)`);
  }
  return { areas, problems };
}

/** What the plan says about agents' own accounts, without the code that makes one; null when none are offered. A mistake opens nothing. Pure. */
export function plannedAgents(plan: AssistantsPlan, /** The most any permission may allow here, as your code says it. */ most?: GrantLimits): { agents: Omit<AgentAccountOptions, 'open' | 'isAgent'> | null; problem: string | null } {
  const a = isObj(plan) ? plan.agents : undefined;
  if (a === undefined || (isObj(a) && (a.offered === false || a.offered === undefined))) return { agents: null, problem: null };
  if (!isObj(a) || a.offered !== true) return { agents: null, problem: '"offered" is true or false' };
  const agents = { may: a.may, ...(a.accept !== undefined ? { accept: a.accept } : {}), ...(a.limits ? { limits: a.limits } : {}), ...(a.days !== undefined ? { days: a.days } : {}), ...(a.terms ? { terms: a.terms } : {}) } as Omit<AgentAccountOptions, 'open' | 'isAgent'>;
  if (a.accept !== undefined && !Array.isArray(a.accept)) return { agents: null, problem: '"accept" is a list of domains, such as ["agents.example.com"]' };
  try { checkAgentAccounts({ ...agents, open: () => null, isAgent: () => false }, most); return { agents, problem: null }; } catch (e) { return { agents: null, problem: (e as Error).message.replace(/^agentAccounts\.?\s*/, '').replace(/\.$/, '') }; }
}

export function assistants<U, C extends CustomerSource<U> = CustomerSource<U>>(o: AssistantsOptions<U, C>): Assistants<U, C> {
  const problems: string[] = [];
  const route = o.route ?? '/api/actions';
  // Your `log` may throw, or be async and fail later: your website works as before all the same.
  const logs = o.log ?? ((m: string) => { console.warn(`[herewide] ${m}`); });
  const log = (m: string): void => { try { quiet(logs(m)); } catch { /* a log that fails changes nothing */ } };
  const off = (why: string): Assistants<U, C> => { problems.push(why); log(`AI assistants cannot sign in for your customers yet: ${why}. Your website works as before.`); return { on: false, problems, areas: [], agents: false, options: { places: { actions: route } }, http: {}, customers: null }; };
  try {
    const missing = Object.entries(o.settings).filter(([, v]) => typeof v !== 'string' || !v.trim()).map(([k]) => k);
    // A store given here, beside customers(), was taken by nobody and said by nobody: what customers allowed was then kept in memory and gone at a
    // restart (a document of ours had it in the wrong place: found by an independent reader on 24 December 2026).
    if ((o as { store?: unknown }).store !== undefined) log('`store` was given to assistants() itself, where it is not used: it goes into what customers() gives back, customers: () => ({ user, byId, store }). Without one there, what your customers allow is kept in memory and is gone when the server starts again.');
    if (!o.site) missing.unshift('your website\'s address (SITE_HOSTS)');
    if (missing.length) return off(`not set on this server: ${missing.join(', ')}`);
    let origin: string;
    try { origin = new URL(o.site!).origin; } catch { return off('your website\'s address is not an address (SITE_HOSTS holds names only, such as shop.example or shop.example:8443, without http:// or a path)'); }
    if (!origin.startsWith('https://') && !LOCAL.test(origin)) return off('your website\'s address has to be https');
    try { privateKeyOf(o.settings.HEREWIDE_GRANT_KEY!); } catch { return off('HEREWIDE_GRANT_KEY is not a key that npx herewide actions key made'); }
    const signIn = isObj(o.plan) && isObj(o.plan.website) ? o.plan.website.signIn : undefined;
    if (typeof signIn !== 'string' || !/^\/(?![/\\])[^\s\\]*$/.test(signIn)) return off('the plan does not say where your customers sign in ("website": { "signIn": "/login?next={return}" })');
    const said = isObj(o.plan.website) ? o.plan.website.timeZone : undefined; let zone: string | null = null;
    if (said !== undefined) try { new Intl.DateTimeFormat('en-GB', { timeZone: String(said) }); zone = String(said); } catch { const why = `"timeZone" is not one, such as Europe/London: days and times are shown in UTC`; problems.push(why); log(`${why}.`); }
    const { areas, problems: left } = plannedAreas<U>(o.plan, o.code);
    for (const p of left) { problems.push(p); log(Object.hasOwn(areas, p.slice(0, p.indexOf(':'))) ? `In the plan, area ${p}.` : `Left out of what assistants may use: ${p}.`); }
    const customers = o.customers();
    // Signing in with another account is an extra: when it is not set up well, it alone stays off.
    let signInWith = o.signInWith;
    if (signInWith) try { checkSignInWith(signInWith as SignInOptions); } catch (e) { const why = `signing in with another account is off: ${(e as Error).message.replace(/\.$/, '')}`; problems.push(why); log(`${why[0]!.toUpperCase()}${why.slice(1)}.`); signInWith = undefined; }
    // So are agents' own accounts.
    const planned = plannedAgents(o.plan, o.most); let own: AgentAccountOptions | null = null;
    if (planned.agents && o.agentAccount && o.isAgent) {
      const make = o.agentAccount;
      own = { ...planned.agents, isAgent: o.isAgent as (account: never) => boolean | Promise<boolean>, open: async (agent) => { const u = await make(agent); return u === null || u === undefined ? null : idOf(u, customers.userId); } };
    } else if (planned.agents || planned.problem) {
      const why = `accounts for AI agents are off: ${planned.problem ?? (o.agentAccount ? 'your code does not say which accounts are agents\' (isAgent)' : 'your code does not say how one is made (agentAccount)')}`; problems.push(why); log(`${why[0]!.toUpperCase()}${why.slice(1)}.`);
    }
    const login = [...new Set([...(o.loginCookies ?? []), ...(customers.loginCookies ?? [])])];
    return {
      on: true, problems, areas: Object.keys(areas), agents: !!own, customers,
      options: {
        user: customers.user, ...(customers.userId ? { userId: customers.userId } : {}), 
        // Without a store of your own: in memory, shared by every copy of your actions in this process, or what your proxy runs would not know what your routes were told.
        store: customers.store ?? processStore(`assistants|${origin}${route}|${createHash('sha256').update(o.settings.HEREWIDE_GRANT_KEY!).digest('base64url')}`),
        grants: { audience: `${origin}${route}`, signingKey: o.settings.HEREWIDE_GRANT_KEY!, user: customers.byId, ...(o.most ? { most: o.most } : {}) },
        website: areas, places: { actions: route, signIn },
        // How long a request is remembered stays the library's own (rememberDays, one day). A week was tried on 25 December 2026 and taken out again the same
        // day: an identical order placed in the assistant's own browser, or sent without a request id, has no "another" to say that a second one is
        // wanted, and would have been refused for a week (found by the twentieth reader).
      },
      http: { authorizationServer: { signIn, mcpNeedsGrant: 'auto', ...(o.accessTokenSeconds === undefined ? {} : { accessTokenSeconds: o.accessTokenSeconds }), ...(zone ? { timeZone: zone } : {}), ...(own ? { agentAccounts: own } : {}) }, personalAgents: { ...(login.length ? { loginCookies: login } : {}) }, ...(signInWith ? { signInWith: signInWith as SignInOptions } : {}) },
    };
  } catch (e) { return off((e as Error).message.replace(/\.$/, '')); }
}
