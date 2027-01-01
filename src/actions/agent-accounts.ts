/**
 * An agent that acts for itself has an account of its own with your business: opened once, under your rules, and used again without a person in between.
 *
 *   authorizationServer: { signIn, agentAccounts: { may: ['find_offers', 'request_quote'], open: (agent) => accounts.createForAgent(agent), isAgent: (account) => account.kind === 'agent' } }
 *
 * This is the other kind of agent. One kind acts for a customer you have: the customer signs in and allows it (oauth.ts). This kind has no customer behind it. It
 * proves itself with its own key (OAuth 2.1 client_credentials with private_key_jwt, RFC 7523; the client is an https address whose document names its keys), your
 * code makes an account in YOUR accounts, and from then on it is the same thing: a grant (grants.ts), for that account, with the same limits, the same counts, the
 * same owner's rules and the same withdrawal, whatever way it comes in. context.grant.own is true for it, so that your code can tell the two apart.
 *
 * Who may have one: the hosts in `accept` at once; everybody else only after the owner has agreed in HereWide ("Open an account of its own" under AI agent rules), or not at all.
 * A key proves which domain an agent is from. It does not prove who runs that domain.
 *
 * What a bearer token can do and what it cannot: buying and the website's own pages need the agent's signature on every request (personal-agents.ts). For the rest a
 * token that lasts minutes is enough, which is what standard MCP clients send.
 *
 * Kept in your store, per agent: its address, name and host, a hash of the account's id and the id sealed, when it was opened and last seen, and its grants' ids.
 */
import { randomUUID } from 'node:crypto';
import type { GrantIssuer, GrantLimits, GrantSummary } from './grants';
import type { Store } from './store';

/** An agent asking for an account. What it says about itself is not checked, but for the host, which its key proves. */
export interface AgentApplicant {
  /** Its address (client_id): the same agent has the same one, always. Keep it with the account. */
  id: string;
  /** The domain it proved it is from; for one that signed in with an identity from elsewhere (sign-in.ts), the domain of that provider. */
  host: string;
  /** What it calls itself. */
  name: string | null;
  /** An e-mail address its operator gives for questions. Not checked: never look an account up by it, nor keep it as an address somebody can sign in with. */
  contact: string | null;
  /** The address of your terms that it sent back as accepted, when you have some. */
  acceptedTerms: string | null;
}
export interface AgentAccountOptions {
  /** What an agent's own account may use here: names of your actions and of areas of your website. Nothing else, whatever it asks for. */
  may: string[];
  /**
   * Makes an account in your accounts and answers its id (what your userId gives), or null for no. Mark it as an agent's, and never give a customer's account.
   * Asked again for the same agent only when an answer was lost: then give the account you made.
   */
  open: (agent: AgentApplicant) => string | number | null | undefined | Promise<string | number | null | undefined>;
  /**
   * Whether an account of yours is an agent's, by the mark that `open` gave it: (account) => account.kind === 'agent'. Asked before an agent is let in to one, each time,
   * and before a person is signed in with another account of theirs: so an agent never gets a customer's account, whatever `open` answers, and no customer an agent's.
   */
  isAgent: (account: never) => boolean | Promise<boolean>;
  /** Agents that get an account at once, by the host of their address, such as ['agents.example.com']. */
  accept?: string[];
  /** Everybody else: 'ask' (the owner decides in HereWide, the default when connected) or 'refuse' (the default without HereWide). */
  others?: 'ask' | 'refuse';
  /** How often, in seconds, HereWide is asked again for an agent that waits for the owner's answer. 1 to 3600, default 60. */
  askEverySeconds?: number;
  /** The most an agent's own account may do and spend, in each period of `days`: one count for all of its permissions. Needed before `may` can name something that costs money. */
  limits?: GrantLimits;
  /** After how many days its limits begin again. 1 to 365, default 30, never longer than grants.most.lifetimeSeconds. */
  days?: number;
  /** Your terms for agents, an https address. An account is opened only for one that sends this address back as accepted. */
  terms?: string;
  /** How many open accounts agents may have here in all, 1 to 1000, default 500, and one host's agents, default 20. The agents of a provider that speaks for many operators may have half of all. */
  most?: { all?: number; host?: number };
}
export interface AgentAccount { /** The agent's address. */ id: string; host: string; name: string | null; openedAt: string; lastSeenAt: string; status: 'open' | 'closed' }
/** For your own account administration. */
export interface AgentAccounts {
  list(): Promise<AgentAccount[]>;
  /** Ends what this agent may do from its next request on, and keeps it out. The account itself, and what it did, stay yours. */
  close(id: string): Promise<boolean>;
  /** Lets a closed one in again, to the same account. */
  reopen(id: string): Promise<boolean>;
}

/** The owner's answer, asked in HereWide. "yes" comes with how to say how it ended. */
export type OwnerAnswer = { status: 'yes'; ended(how: 'done' | 'failed'): Promise<void> } | { status: 'waiting' } | { status: 'unavailable' } | { status: 'refused'; message: string };
export type AskOwner = (agent: { id: string; host: string; name: string | null }) => Promise<OwnerAnswer>;
export interface AgentAccountDeps {
  store: Store;
  grants: GrantIssuer<unknown>;
  tokenSeconds: number;
  key(kind: string, id: string): string;
  seal: { hide(id: string): string; open(v: string): string | null };
  userKey(user: unknown): { id: string; hash: string };
  byId(id: string): unknown;
  /** The grants of one account. */
  grantsOf(id: string): Promise<GrantSummary[]>;
  revoke(id: string): Promise<boolean>;
  /** Whether a person signs in to this account with an account from elsewhere. */
  signsIn(user: unknown): Promise<boolean>;
  /** Null without HereWide: then there is nobody to ask. */
  ask: AskOwner | null;
  counted(kind: 'opened' | 'closed', host: string): void;
  /** The scope as names of what is offered, and as it was asked for; a string: what is wrong with it. */
  named(scope: string | undefined): { names: string[]; asked: string[] } | string;
  offered(): Array<{ name: string; risk: 'read' | 'write' | 'purchase'; pages?: readonly string[] | undefined }>;
  scopeOf(names: string[]): string;
  nameOf(a: { name: string; pages?: readonly string[] | undefined }): string;
  /** The scope that lets an assistant's own browser in: it opens nothing by itself. */
  browser: string;
  error(code: string, why: string, status?: number, headers?: Record<string, string>, more?: Record<string, unknown>): Response;
  answer(token: { token: string; tokenExpiresAt: number }, scope: string, names: string[], limits: GrantLimits, more: Record<string, unknown>): Response;
  note(error: unknown): void;
}
/** Who asks. `agent`: the name its grants go by, where that is not its host. `many`: a provider that speaks for many operators, so its host is not one of them. */
export interface AgentClient { id: string; host: string; name: string | null; contact: string | null; agent?: string; many?: boolean }
export interface AgentAccountRuntime {
  api: AgentAccounts;
  /** What the server's metadata says about it. */
  metadata(): Record<string, unknown> | null;
  /** grant_type=client_credentials, for a client that proved itself with its key. */
  token(client: AgentClient, q: { scope: string | undefined; terms: string | null; resource: string | undefined }): Promise<Response>;
  /** Whether this account of yours is an agent's: then no person is ever signed in to it. */
  owns(user: unknown): Promise<boolean>;
  /** For an agent whose identity a provider vouches for: its permission for the website itself, or why there is none. */
  website(client: AgentClient, terms: string | null): Promise<{ grant: string; account: string; areas: string[]; ends: number; isNew: boolean } | { error: string; why: string }>;
}

/** The owner's rule about these accounts in HereWide (1050). Kept for this: no action can have this name. */
/** The owner's rule for assistants that act for a customer who let them in. */
export const CUSTOMERS_ASSISTANTS = 'customers_assistants';
export const OWN_ACCOUNT = 'agents_own_account';

interface Kept { u: string; h: string; at: number; last: number; closed?: true; /** Its grant for signed requests, and the one for a bearer token. */ key?: string; bearer?: string }
interface Entry { i: string; o: string; n: string | null; h: string; at: number; last: number; closed?: true; /** Its account is being made. */ p?: 1 }
/** Waits for the owner. `q`: when HereWide was last asked about it. */
interface Waits { i: string; o: string; at: number; q: number; h: string; n: string | null }
const DAY = 86_400;
/** An agent that was not here for this long is a new one. Its account stays with you. */
const KEEP = 800 * DAY;
const HOST = /^(?:[a-z0-9-]+\.)*[a-z0-9-]+(?::\d{1,5})?$/;
const whole = (v: unknown, from: number, to: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= from && v <= to;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Names below these are anybody's. */
const SHARED = new Set(['amazonaws.com', 'azurewebsites.net', 'cloudfront.net', 'firebaseapp.com', 'fly.dev', 'github.io', 'herokuapp.com', 'netlify.app', 'ngrok-free.app', 'ngrok.app', 'pages.dev', 'railway.app', 'replit.app', 'run.app', 'trycloudflare.com', 'vercel.app', 'web.app', 'workers.dev']);
/** The part of a host that somebody registered: whoever has it can make any number of names below it. */
export function registeredPart(host: string): string {
  const l = host.replace(/:\d+$/, '').split('.');
  return l.slice(l.length > 2 && l.at(-1)!.length === 2 && /^(?:ac|co|com|edu|go|gob|gov|gv|ltd|me|ne|net|nhs|nom|or|org|plc|sch)$/.test(l.at(-2)!) ? -3 : -2).join('.');
}

/** Says what is wrong with the options, by throwing. What depends on the server it runs on is looked at when it is made. */
export function checkAgentAccounts(o: AgentAccountOptions, /** grants.most, where it is known. */ cap?: GrantLimits): void {
  const bad = (why: string): never => { throw new Error(`agentAccounts${why}`); };
  if (!Array.isArray(o.may) || !o.may.length || o.may.some((n) => typeof n !== 'string' || !/^[a-z][a-z0-9_]{0,59}$/.test(n))) bad('.may names what an agent\'s own account may use, such as [\'find_offers\'].');
  if (typeof o.open !== 'function') bad(' needs open: your code that makes an account for an agent and answers its id.');
  if (typeof o.isAgent !== 'function') bad(' needs isAgent: how your code knows that an account is an agent\'s, such as (account) => account.kind === \'agent\'.');
  if (o.askEverySeconds !== undefined && !whole(o.askEverySeconds, 1, 3600)) bad('.askEverySeconds is a whole number from 1 to 3600.');
  for (const h of o.accept ?? []) if (typeof h !== 'string' || !HOST.test(h)) bad(`.accept: "${String(h)}" is not a host name, such as agents.example.com.`);
  if (o.terms !== undefined && !(typeof o.terms === 'string' && o.terms.length <= 500 && /^https:\/\/[\x21-\x7e]+$/.test(o.terms))) bad('.terms is the https address of your terms for agents.');
  if (o.days !== undefined && !whole(o.days, 1, 365)) bad('.days is a whole number from 1 to 365.');
  if (!whole(o.most?.all ?? 500, 1, 1000) || !whole(o.most?.host ?? 20, 1, 1000)) bad('.most: whole numbers from 1 to 1000.');
  if (o.limits !== undefined && (typeof o.limits !== 'object' || o.limits === null || Array.isArray(o.limits))) bad('.limits is an object, such as { currency: \'GBP\', maxAmountMinor: 5000 }.');
  for (const k of ['maxAmountMinor', 'maxTotalMinor', 'maxCalls'] as const) if (o.limits?.[k] !== undefined && !whole(o.limits[k], 1, 1e12)) bad(`.limits.${k} is a whole number above 0.`);
  if (o.limits?.currency !== undefined && !/^[A-Z]{3}$/.test(String(o.limits.currency))) bad('.limits.currency is three capital letters, such as GBP.');
  if ((o.limits?.maxAmountMinor !== undefined || o.limits?.maxTotalMinor !== undefined) && !o.limits.currency) bad('.limits: an amount needs its currency.');
  if (cap?.currency && o.limits?.currency && cap.currency !== o.limits.currency) bad(`.limits.currency is ${o.limits.currency}, but grants.most allows ${cap.currency} only.`);
}

export function agentAccounts(o: AgentAccountOptions, d: AgentAccountDeps): AgentAccountRuntime {
  const bad = (why: string): never => { throw new Error(`agentAccounts${why}`); };
  checkAgentAccounts(o, d.grants.cap);
  const others = o.others ?? (d.ask ? 'ask' : 'refuse');
  if (others !== 'ask' && others !== 'refuse') bad('.others is \'ask\' or \'refuse\'.');
  if (others === 'ask' && !d.ask) bad(': others: \'ask\' needs HereWide, where the owner answers. Without it, list the hosts you accept.');
  const seconds = Math.min((o.days ?? 30) * DAY, d.grants.lifetime);
  const all = o.most?.all ?? 500, each = o.most?.host ?? 20, askEvery = o.askEverySeconds ?? 60;
  const isAgent = async (user: unknown): Promise<boolean> => (await (o.isAgent as (u: unknown) => boolean | Promise<boolean>)(user)) === true;
  const accepted = new Set(o.accept ?? []);
  const spends = !!o.limits?.currency && (o.limits.maxAmountMinor !== undefined || o.limits.maxTotalMinor !== undefined);
  const told = new Set<string>();
  const once = (text: string) => { if (!told.has(text)) { told.add(text); d.note(new Error(text)); } };

  /** What of `may` is offered now, and may be used: read each time, because actions may be defined after the route is made. */
  function mine(): { names: string[]; strong: Set<string> } {
    const list = d.offered(), names: string[] = [], strong = new Set<string>();
    for (const n of o.may) {
      const a = list.find((x) => x.name === n);
      if (!a) { once(`agentAccounts.may names ${n}, which is not offered to agents here. It is left out.`); continue; }
      if (a.risk === 'purchase' && !spends) { once(`agentAccounts.may names ${n}, which costs money: give limits with a currency and maxAmountMinor or maxTotalMinor. It is left out.`); continue; }
      names.push(n);
      if (a.risk === 'purchase' || a.pages) strong.add(n);
    }
    if (names.some((n) => list.find((x) => x.name === n)?.pages) && list.some((x) => x.name === d.browser)) { names.push(d.browser); strong.add(d.browser); }
    return { names, strong };
  }
  const limitsFor = (buys: boolean): GrantLimits => {
    // A permission that cannot buy has nothing to spend, but how often it is used counts for the account.
    const l: GrantLimits = buys ? { ...o.limits } : o.limits?.maxCalls !== undefined ? { maxCalls: o.limits.maxCalls } : {}, cap = d.grants.cap;
    for (const k of ['maxAmountMinor', 'maxTotalMinor', 'maxCalls'] as const) if (cap[k] !== undefined) l[k] = Math.min(l[k] ?? cap[k]!, cap[k]!);
    if ((l.maxAmountMinor !== undefined || l.maxTotalMinor !== undefined) && !l.currency && cap.currency) l.currency = cap.currency;
    return l;
  };

  const scopesOf = (names: string[]): string[] => { const l = d.offered(); return names.map((n) => d.nameOf(l.find((x) => x.name === n) ?? { name: n })); };

  const at = (id: string) => d.key('own', id);
  const indexAt = d.key('own', 'index'), waitingAt = d.key('own', 'waiting');
  async function read<T>(k: string): Promise<{ raw: string; v: T } | null> {
    const probe = `probe:${randomUUID()}`;
    const v = await d.store.claim(k, probe, 60);
    if (v === null) { await d.store.swap(k, probe, null, 0).catch((e: unknown) => d.note(e)); return null; }
    return v.startsWith('probe:') ? null : { raw: v, v: JSON.parse(v) as T };
  }
  /** Changes one value where nobody else has changed it in between. */
  async function change<T>(k: string, first: T | null, f: (now: T) => T | null): Promise<T | null> {
    for (let i = 0; i < 200; i += 1) {
      const got = await read<T>(k);
      if (!got && first === null) return null;
      const next = f(got ? got.v : first!);
      if (next === null) return null;
      const text = JSON.stringify(next);
      if (got ? text === got.raw || await d.store.swap(k, got.raw, text, KEEP) : (await d.store.claim(k, text, KEEP)) === null) return next;
      await pause(Math.random() * Math.min(2 + i, 20));
    }
    throw new Error('agentAccounts: too many at once.');
  }
  const list = async (): Promise<Entry[]> => ((await read<Entry[]>(indexAt))?.v ?? []).filter((e) => !e.p);
  /** Whether one more account may be open. One that was being made ten minutes ago never was. */
  const room = (l: Entry[], c: AgentClient): boolean => {
    const open = l.filter((e) => !e.closed && e.i !== c.id && !(e.p && e.at < Date.now() / 1000 - 600));
    return open.length < all && open.filter((e) => e.o === c.host).length < (c.many ? Math.max(1, Math.floor(all / 2)) : each);
  };

  async function open(c: AgentClient, terms: string | null): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    // Its place first, for everybody in one step: many at the same moment never make one account more than you allow. Closed ones are kept in the list, the newest thousand.
    let closed = 0;
    if (!(await change<Entry[]>(indexAt, [], (l) => { closed = 0; return room(l, c) ? [{ i: c.id, o: c.host, n: c.name, h: '', at: now, last: now, p: 1 as const }, ...l.filter((e) => e.i !== c.id && (!e.closed || (closed += 1) <= 1000))] : null; }))) throw new Declined();
    try { await make(c, terms, now); } catch (e) { await change<Entry[]>(indexAt, null, (l) => l.filter((x) => !(x.i === c.id && x.p))).catch((x: unknown) => d.note(x)); throw e; }
  }
  async function make(c: AgentClient, terms: string | null, now: number): Promise<void> {
    const made = await o.open({ id: c.id, host: c.host, name: c.name, contact: c.contact, acceptedTerms: terms });
    if (made === null || made === undefined || made === '') throw new Declined();
    const who = d.userKey(String(made));
    const user = await d.byId(who.id);
    if (!user) throw new Error('agentAccounts.open answered an id that grants.user does not know.');
    if (!(await isAgent(user))) throw new Error('agentAccounts.open answered an account that isAgent does not say is an agent\'s. Nobody was let in: it may be a customer\'s.');
    if (await d.signsIn(user)) throw new Error('agentAccounts.open answered an account that a person signs in to.');
    // One agent, one account; and never one that a customer has: what an agent does for itself must not be done in somebody's name.
    if ((await list()).some((e) => e.h === who.hash && e.i !== c.id)) throw new Error('agentAccounts.open answered the account of another agent.');
    if ((await d.grantsOf(who.id)).some((g) => !g.own)) throw new Error('agentAccounts.open answered an account whose customer has allowed an assistant here: that is a person\'s.');
    await change<Kept>(at(c.id), { u: d.seal.hide(who.id), h: who.hash, at: now, last: now }, (k) => k);
    await change<Entry[]>(indexAt, [], (l) => [{ i: c.id, o: c.host, n: c.name, h: who.hash, at: now, last: now }, ...l.filter((e) => e.i !== c.id)]);
  }
  class Declined extends Error {}

  /* ---------------- waiting for the owner */
  interface Asked { at: number; no?: string }
  const askedAt = (id: string) => d.key('own-asked', id), yesAt = (id: string) => d.key('own-yes', id);
  const questions = { at: 0, n: 0 };
  /** HereWide's limits are shared with your customers' orders: strangers get a small part of them. */
  const mayAsk = (): boolean => { const now = Math.floor(Date.now() / 60_000); if (questions.at !== now) Object.assign(questions, { at: now, n: 0 }); return (questions.n += 1) <= 60; };
  const free = (id: string) => change<Waits[]>(waitingAt, null, (l) => l.filter((x) => x.i !== id)).catch((e: unknown) => d.note(e));
  const remembered = async (id: string, v: Asked) => { const k = askedAt(id), got = await read<Asked>(k), text = JSON.stringify(v); if (got) await d.store.swap(k, got.raw, text, 7 * DAY); else await d.store.claim(k, text, 7 * DAY); };
  async function question(c: { id: string; host: string; name: string | null }): Promise<OwnerAnswer> {
    if (!mayAsk()) return { status: 'unavailable' };
    const a = await d.ask!(c);
    if (a.status === 'waiting' || a.status === 'refused') await remembered(c.id, { at: Math.floor(Date.now() / 1000), ...(a.status === 'refused' ? { no: a.message } : {}) });
    if (a.status === 'refused') await free(c.id);
    return a;
  }
  /**
   * The owner's list stays one that somebody can read: few of one operator, not too many in all, and nobody who already waits is turned away. When there is no room,
   * those the owner has answered since make some, also when they never came back to hear it.
   */
  async function place(c: AgentClient): Promise<boolean> {
    const now = Math.floor(Date.now() / 1000), op = c.many ? c.host : registeredPart(c.host), most = c.many ? 20 : SHARED.has(op) ? 10 : 3;
    const take = () => change<Waits[]>(waitingAt, [], (l) => { const w = l.filter((x) => x.at > now - DAY); return w.some((x) => x.i === c.id) ? w : w.length >= 50 || w.filter((x) => x.o === op).length >= most ? null : [...w, { i: c.id, o: op, at: now, q: now, h: c.agent ?? c.host, n: c.name }]; });
    if (await take()) return true;
    const old = ((await read<Waits[]>(waitingAt))?.v ?? []).filter((x) => now - x.q >= askEvery).sort((x, y) => x.q - y.q).slice(0, 5);
    if (!old.length) return false;
    await change<Waits[]>(waitingAt, null, (l) => l.map((x) => (old.some((y) => y.i === x.i) ? { ...x, q: now } : x)));
    for (const x of old) {
      const a = await question({ id: x.i, host: x.h, name: x.n });
      if (a.status === 'yes') { await d.store.claim(yesAt(x.i), '1', 7 * DAY); await a.ended('done'); await free(x.i); }
    }
    return !!(await take());
  }

  type Opened = { status: 'open' } | { status: 'waiting' | 'busy' | 'crowded' } | { status: 'refused'; message: string };
  /** One at a time for one agent: the owner's answer when it is needed, then your code, once. */
  async function opening(c: AgentClient, terms: string | null): Promise<Opened> {
    const lock = d.key('own-opening', c.id), me = randomUUID(), yes = yesAt(c.id);
    if ((await d.store.claim(lock, me, 120)) !== null) return { status: 'busy' };
    try {
      if ((await read<Kept>(at(c.id))) !== null) return { status: 'open' };
      let ended: ((how: 'done' | 'failed') => Promise<void>) | null = null;
      // A yes is kept until the account is there: when your code fails, the owner is not asked a second time.
      if (!accepted.has(c.host) && !(await read<1>(yes))) {
        // Asked a moment ago: the same answer, from here.
        const was = (await read<Asked>(askedAt(c.id)))?.v ?? null;
        if (was && Date.now() / 1000 - was.at < askEvery) return was.no !== undefined ? { status: 'refused', message: was.no } : { status: 'waiting' };
        // One that was asked about before needs no place to hear the answer.
        if (!was && !(await place(c))) return { status: 'crowded' };
        const a = await question({ id: c.id, host: c.agent ?? c.host, name: c.name });
        if (a.status === 'refused') return { status: 'refused', message: a.message };
        if (a.status !== 'yes') return { status: a.status === 'waiting' ? 'waiting' : 'busy' };
        ended = a.ended;
        await d.store.claim(yes, '1', 7 * DAY);
      }
      try { await open(c, terms); } catch (e) {
        const no = e instanceof Declined;
        if (!no) d.note(e);
        await ended?.('failed');
        return no ? { status: 'refused', message: 'This business did not open an account.' } : { status: 'busy' };
      }
      await ended?.('done');
      await d.store.swap(yes, '1', null, 0).catch((e: unknown) => d.note(e));
      await free(c.id);
      d.counted('opened', c.host);
      return { status: 'open' };
    } finally { await d.store.swap(lock, me, null, 0).catch((e: unknown) => d.note(e)); }
  }

  const CLOSED = 'This account is closed. Only the business can open it again.';
  return {
    metadata: () => {
      const { names, strong } = mine();
      return names.length ? { scopes_supported: scopesOf(names), opens: others === 'ask' ? 'after_approval' : 'known_agents', signed_requests: names.some((n) => strong.has(n)) ? scopesOf(names.filter((n) => strong.has(n))) : [], ...(o.terms ? { terms_uri: o.terms } : {}) } : null;
    },
    async token(c, q) {
      const r = await admitted(c, q);
      return r instanceof Response ? r : d.answer(r.minted, d.scopeOf(r.minted.actions), r.minted.actions, r.minted.limits, { account: r.account, needs_signed_requests: r.needsKey });
    },
    owns: async (user) => (await isAgent(user)) || (await list()).some((e) => e.h === d.userKey(user).hash),
    async website(c, terms) {
      const { names } = mine();
      if (!names.includes(d.browser)) return { error: 'invalid_scope', why: 'This business offers agents nothing on its website itself.' };
      const r = await admitted(c, { scope: scopesOf(names).join(' '), terms, resource: undefined });
      if (r instanceof Response) { const b = await r.json() as { error: string; error_description: string }; return { error: b.error, why: b.error_description }; }
      const g = await d.grants.inspect(r.minted.token);
      if (typeof g === 'string') return { error: 'temporarily_unavailable', why: 'Try again in a moment.' };
      return { grant: g.jti, account: r.id, areas: r.minted.actions.filter((n) => n !== d.browser), ends: g.grantEnd ?? g.exp, isNew: r.account === 'new' };
    },
    api: {
      list: async () => (await list()).map((e) => ({ id: e.i, host: e.o, name: e.n, openedAt: new Date(e.at * 1000).toISOString(), lastSeenAt: new Date(e.last * 1000).toISOString(), status: e.closed ? 'closed' as const : 'open' as const })),
      close,
      async reopen(id) {
        // A close that was cut short is finished first: what it held before must not come back with it.
        const had = (await read<Kept>(at(id)))?.v;
        if (!had?.closed) return false;
        for (const g of [had.key, had.bearer]) if (g) await d.revoke(g);
        const k = await change<Kept>(at(id), null, (x) => { if (!x.closed) return null; const { closed: _c, key: _k, bearer: _b, ...rest } = x; return rest; });
        if (!k) return false;
        await change<Entry[]>(indexAt, null, (l) => l.map((e) => { if (e.i !== id) return e; const { closed: _c, ...rest } = e; return rest; }));
        return true;
      },
    },
  };

  type Minted = Exclude<Awaited<ReturnType<GrantIssuer<unknown>['mint']>>, string>;
  /** The account of this agent, opened now when it has none and may have one, and a short-lived token of its permission. Or why not. */
  async function admitted(c: AgentClient, q: { scope: string | undefined; terms: string | null; resource: string | undefined }): Promise<Response | { minted: Minted; id: string; account: 'new' | 'returning'; needsKey: boolean }> {
    const { names: allowed, strong } = mine();
    const asked = d.named(q.scope);
    if (typeof asked === 'string') return d.error('invalid_scope', asked);
    // What it names itself is given or refused; of a group (actions:read) it gets what its account covers, and the answer says which.
    const beyond = asked.asked.filter((s) => !s.startsWith('actions:') && !scopesOf(allowed).includes(s));
    if (beyond.length) return d.error('invalid_scope', `An agent's own account here does not cover ${beyond.join(', ').slice(0, 200)}. A customer can allow it for theirs.`);
    // Without a scope: what a short-lived token alone is enough for, and all of it only where that is nothing.
    const plain = allowed.filter((n) => !strong.has(n));
    const names = asked.asked.length ? asked.names.filter((n) => allowed.includes(n)) : plain.length ? plain : allowed;
    if (!names.length) return d.error('invalid_scope', 'Nothing asked for is offered to an agent\'s own account here.');

    let kept = (await read<Kept>(at(c.id)))?.v ?? null;
    let account: 'new' | 'returning' = 'returning';
    if (!kept) {
      if (!accepted.has(c.host) && others === 'refuse') return d.error('access_denied', 'This business opens accounts only for agents it knows.');
      if (o.terms && q.terms !== o.terms) return d.error('terms_not_accepted', `An account needs its operator's agreement to ${o.terms}: send terms_accepted with that address.`, 400, {}, { terms_uri: o.terms });
      if (!room((await read<Entry[]>(indexAt))?.v ?? [], c)) { once(`agentAccounts: no more accounts are opened, or none for agents of ${c.host} (most).`); return d.error('access_denied', 'This business opens no more accounts for agents just now.'); }
      const r = await opening(c, q.terms);
      if (r.status === 'waiting') return d.error('authorization_pending', 'The business has been asked to open this account. Send the same request again later; nothing else is needed.', 400, { 'retry-after': String(askEvery) });
      if (r.status === 'refused') return d.error('access_denied', r.message);
      if (r.status === 'crowded') return d.error('access_denied', 'Too many agents are waiting for this business to answer. Try again tomorrow.');
      kept = r.status === 'open' ? (await read<Kept>(at(c.id)))?.v ?? null : null;
      if (!kept) return d.error('temporarily_unavailable', 'The account could not be opened just now. Try again in a moment.', 503, { 'retry-after': '5' });
      account = 'new';
    }
    if (kept.closed) return d.error('access_denied', CLOSED);
    const id = d.seal.open(kept.u);
    if (id === null) return d.error('temporarily_unavailable', 'This account cannot be read just now.', 503, { 'retry-after': '60' });
    // Your account is what counts: one you have deleted or closed ends here too, and is not made again by itself.
    const user = await d.byId(id);
    if (!user) { await close(c.id); return d.error('access_denied', CLOSED); }
    if (!(await isAgent(user))) { d.note(new Error(`agentAccounts: isAgent does not say that the account of ${c.id} is an agent's, so it was not let in.`)); return d.error('access_denied', 'This account is not an agent\'s.'); }

    const needsKey = names.some((n) => strong.has(n)), slot = needsKey ? 'key' as const : 'bearer' as const;
    const actions = needsKey ? allowed : plain;
    const later = () => d.error('temporarily_unavailable', 'Try again in a moment.', 503, { 'retry-after': '1' });
    const lock = d.key('own-permit', c.id), me = randomUUID();
    let minted: Minted | null = null;
    for (let i = 0; i < 40 && !minted; i += 1) {
      if (i) { await pause(20 + Math.random() * 60); kept = (await read<Kept>(at(c.id)))?.v ?? null; }
      if (!kept || kept.closed) return d.error('access_denied', CLOSED);
      // Withdrawn by the business: it stays so, and both of its permissions with it, whichever was withdrawn. One that another took the place of was not.
      const states = await Promise.all([kept.key, kept.bearer].map((g) => (g ? d.grants.state(g) : 'none')));
      if (states.includes('replaced')) continue;
      if (states.includes('revoked')) { await close(c.id); return d.error('access_denied', CLOSED); }
      const old = kept[slot], ready = old ? await d.grants.mint(old, id, { actions: names, tokenSeconds: d.tokenSeconds, resource: q.resource }) : 'grant_expired';
      if (typeof ready !== 'string') { minted = ready; break; }
      if (ready === 'grants_off') return d.error('access_denied', 'This business accepts no agents just now.');
      if (ready === 'grant_revoked') continue;
      // A period that has run out, or a wider `may`, begins a new permission: one at a time, so that many requests at once leave one behind and not one each.
      if ((await d.store.claim(lock, me, 60)) !== null) continue;
      try {
        if ((await read<Kept>(at(c.id)))?.v[slot] !== old) continue;
        const made = await d.grants.create({ user: id, agent: c.agent ?? c.host, actions, limits: limitsFor(actions.some((n) => d.offered().find((x) => x.name === n)?.risk === 'purchase')), expiresIn: seconds, proof: needsKey ? 'key' : 'client', clientId: c.id, tokenSeconds: d.tokenSeconds, resource: q.resource, own: true });
        // Closed at this moment: this permission was never given to anybody.
        if (!(await change<Kept>(at(c.id), null, (k) => (k.closed || k[slot] !== old ? null : { ...k, [slot]: made.id })))) { await d.grants.replaced(made.id); continue; }
        if (old) await d.grants.replaced(old).catch((e: unknown) => d.note(e));
        const first = await d.grants.mint(made.id, id, { actions: names, tokenSeconds: d.tokenSeconds, resource: q.resource });
        if (typeof first !== 'string') minted = first;
      } catch (e) { d.note(e); return later(); } finally { await d.store.swap(lock, me, null, 0).catch((e: unknown) => d.note(e)); }
    }
    if (!minted || !kept) return later();
    const today = Math.floor(Date.now() / 1000);
    if (today - kept.last > 3600) {
      await change<Kept>(at(c.id), null, (k) => ({ ...k, last: today })).catch((e: unknown) => d.note(e));
      await change<Entry[]>(indexAt, null, (l) => l.map((e) => (e.i === c.id ? { ...e, last: today, n: c.name } : e))).catch((e: unknown) => d.note(e));
    }
    return { minted, id, account, needsKey };
  }

  async function close(id: string): Promise<boolean> {
    // Marked first, so that no new grant is given while the old ones are being withdrawn.
    let was = false;
    const k = await change<Kept>(at(id), null, (x) => { was = x.closed === true; return { ...x, closed: true }; });
    if (!k) return false;
    // Also when it was closed before: a close that was cut short has to be finished by the next one, not taken for done.
    await change<Entry[]>(indexAt, null, (l) => l.map((e) => (e.i === id ? { ...e, closed: true } : e)));
    for (const g of [k.key, k.bearer]) if (g) await d.revoke(g);
    if (!was) d.counted('closed', new URL(id).host);
    return true;
  }
}
