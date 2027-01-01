import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { actionsCheck, codeFiles, frameworkNotRead, namedFiles, recordedProduct, type CheckReport } from './actions-cli';
import { detectArchitecture } from './architecture';
import { ASSISTANTS, olderThan } from './assistants-cli';
import { discover } from './discover-actions';
import { PROPOSAL_FILE } from './discover-plan';
import { detectTarget, NO_KEY } from './install';
import { readManifest, recordedProducts, type InstallManifest } from './manifest';
import { originArg, VERSION } from './origin';
import { PRODUCT_IDS } from './products';
import { projectKeyHere, websiteChecks } from './website-checks';
import { dirArg, nextJson, nextLine, oneLine, shellArg, type Check, type Next, type Report } from './verify';

export { projectKeyHere, websiteChecks, type KeyHere } from './website-checks';

/**
 * `herewide status`: where the installation in this folder stands, at any time, and the one thing to do next. Changes nothing.
 *
 *   installed    HereWide's lines are in this project
 *   configured   it is set up: the project accepts the site and a product is on; the plan has nothing to put right and something is offered
 *   reachable    HereWide answers and your page carries the line; your server answers with what it offers
 *   confirmed    seen working: a visit arrived; assistants are given the actions. For a customer's own assistant only a person can show that
 *                (`herewide actions try … --customer`), so here it is always "not checked".
 *
 * Each is yes, no or not checked: what could not be seen is never called yes, nor no. Nothing here decides anything the doctor and `actions check` do
 * not decide already: it reads their answers. Exit code 0 only when nothing is left to do now: what only matters on the server you go live with
 * (SITE_HOSTS), and what no command can show (that a form was used, that an error was caught), is said and is not a step.
 */
export type State = 'yes' | 'no' | 'not checked';
const STATES = ['installed', 'configured', 'reachable', 'confirmed'] as const;
type StateName = (typeof STATES)[number];
type Answer = { is: State; why: string };
export interface Part extends Record<StateName, Answer> { what: string; next: Next | null; /** Before it goes live: nothing to do here and now. */ later?: string[] }

const yes = (why: string): Answer => ({ is: 'yes', why });
const no = (why: string): Answer => ({ is: 'no', why });
const unknown = (why: string): Answer => ({ is: 'not checked', why });

const LISTS = /^The project lists .*? Use (https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?) for /;

export interface WebsiteInput { siteUrl?: string; origin: string; dir: string; recorded: boolean; hasApiKey: boolean; /** The key given on the command line: the next command needs it too. */ projectKey?: string; /** What is recorded here. */ products?: string[]; /** The page has the line and no file here shows it: the website's own code puts it there. */ byServer?: boolean }

/** What the answers of HereWide show of one product. A visit shows the line and nothing else; a form that was used is never shown. */
const SHOWS: Record<string, RegExp> = { measurement: /\bWeb Analytics \d|\bVisits, sources/, mcp: /\bmcp \d|\byour MCP server/, errors: /\bErrors and which version/ };
const received = (checks: Check[], shows = /./): Check | undefined => checks.find((c) => c.level === 'pass' && /^(?:Events received in the last hour|Working): /.test(c.message) && shows.test(c.message));
const beside = (products: string[] = []): string[] => products.filter((p) => p !== 'commerce' && p !== ASSISTANTS);
/** The website line is part of what is here: of everything but MCP measurement or errors on their own. */
const hasLine = (products?: string[]): boolean => { const p = beside(products); return !p.length || p.includes('measurement') || p.includes('forms'); };
const arrived = (checks: Check[], products?: string[]): Check | undefined => received(checks, hasLine(products) ? SHOWS.measurement : beside(products).includes('mcp') ? SHOWS.mcp : undefined);
const BARE = /^\d+ pages? do(?:es)? not have the line: /;

/** The one next step after `herewide doctor`, from what it found. null: nothing is left. */
export function doctorNext(checks: Check[], o: WebsiteInput & { command?: 'doctor' | 'status' }): Next | null {
  const site = o.siteUrl ? ` --site-url ${shellArg(o.siteUrl)}` : '', tail = `${o.projectKey ? ` --project-key ${shellArg(o.projectKey)}` : ''}${dirArg(o.dir)}${originArg(o.origin)}`;
  const again = `npx herewide ${o.command ?? 'doctor'}${site}${tail}`;
  const bad = checks.find((c) => c.level === 'fail');
  if (bad) {
    const m = bad.message;
    if (m === NO_KEY) return o.recorded ? { command: `npx herewide install --project-key pk_…${tail}`, why: 'the key is on the Install page of this website in HereWide' } : { command: `npx herewide install --list${dirArg(o.dir)}`, why: 'HereWide is not installed here; this says what the site is and what can be added, and changes nothing' };
    if (/^Content-Security-Policy blocks/.test(m)) return { command: `npx herewide install --allow-csp --dry-run${tail}`, why: 'shows what it would add to your security policy; ask the owner of the website first' };
    if (/does not include the script yet/.test(m)) return { command: again, why: 'once your site is published with the new line' };
    const lists = LISTS.exec(m);
    if (lists) return { command: `npx herewide ${o.command ?? 'doctor'} --site-url ${lists[1]}${tail}`, why: 'the name the project lists' };
    if (/^The project does not exist, or does not allow/.test(m)) return { command: again, why: 'signs in to HereWide and adds the address to the project\'s domains (Settings), or corrects the key', person: true };
    if (m === `${o.origin} is not reachable`) return { command: again, why: 'once this computer can reach HereWide: check the connection' };
    return { command: again, why: 'once the first FAIL above is put right' };
  }
  if (checks.some((c) => c.level === 'warn' && BARE.test(c.message))) return { command: `npx herewide install --dry-run${tail}`, why: 'shows the line it would add to the pages that do not have it, and changes nothing' };
  if (hasLine(o.products) && checks.some((c) => c.level === 'warn' && /no HereWide script found/.test(c.message))) return { command: `npx herewide install --dry-run${tail}`, why: 'shows the lines it would add, and changes nothing' };
  if (checks.some((c) => /^No product is on/.test(c.message))) return { command: again, why: 'signs in to HereWide and turns a product on (Products)', person: true };
  if (!o.siteUrl) return { command: `npx herewide ${o.command ?? 'doctor'} --site-url <your site>${tail}`, why: 'to check the live page too' };
  if (arrived(checks, o.products)) return null;
  return o.hasApiKey ? { command: again, why: 'after opening a page of your site: no visit has arrived yet' }
    : { command: again, why: 'opens a page of the site, then the Install page in HereWide, which says when it is connected; or set HEREWIDE_API_KEY and this command sees it', person: true };
}

/** The website line and what needs a project key, from the doctor's checks. */
export function websitePart(checks: Check[], o: WebsiteInput & { products: string[] }): Part {
  const has = (level: Check['level'], re: RegExp) => checks.find((c) => c.level === level && re.test(c.message));
  const offline = checks.find((c) => c.message === `${o.origin} is not reachable`);
  const refused = has('fail', /^The project does not exist|^The project lists |^Configuration answered|^Could not read the project| uses pk_/), accepts = has('pass', /^The project accepts /), none = has('warn', /^No product is on/);
  const missing = (hasLine(o.products) ? has('warn', /no HereWide script found/) : undefined) ?? has('warn', BARE), csp = has('fail', /^Content-Security-Policy blocks/);
  const live = has('pass', / serves the script$/), page = has('fail', /does not include the script yet|is not reachable from here$/), late = has('info', /added by your site after the page loads/);
  const events = has('warn', /^No events received/), seen = arrived(checks, o.products);
  const unseen = o.products.filter((p) => p !== 'measurement' && !(SHOWS[p] && received(checks, SHOWS[p])));
  return {
    what: `Website (${o.products.join(', ') || 'measurement'})`,
    installed: missing ? no(missing.message) : yes(o.byServer ? 'your page has the line; your website\'s own code puts it there' : o.recorded ? 'recorded in .herewide/install.json' : 'the line is in your files, without a record here'),
    configured: checks.some((c) => c.message === NO_KEY) ? no('no project key') : refused ? no(refused.message) : none ? no(none.message) : csp ? no(csp.message) : accepts ? yes(accepts.message) : unknown(offline ? 'HereWide could not be asked' : 'needs your site\'s address: --site-url'),
    reachable: offline ? no(offline.message) : page ? no(page.message) : live ? yes(live.message) : unknown(late ? 'your site adds the line after the page loads, so it is not in the page itself' : 'needs your site\'s address: --site-url'),
    confirmed: seen ? (unseen.length ? unknown(`${seen.message}. That does not show ${unseen.join(', ')} at work`) : yes(seen.message)) : events ? no('no visit or call in the last hour') : unknown(offline ? 'HereWide could not be asked' : 'whether a visit arrived: HEREWIDE_API_KEY is not set, or HereWide did not say'),
    next: doctorNext(checks, { ...o, command: 'status' }),
  };
}

/** What AI agents, and customers' own assistants, may do: from `actions check`. */
export function actionsPart(r: CheckReport | null, code: number, said: string[], customers: boolean, dir = '.', /** herewide.actions.json is here. Without it the actions are in code (or were taken out by hand): seen in the files, and not judged. */ plan = true): Part {
  const what = customers ? 'AI agents and your customers\' assistants' : 'AI agents', check: Next = { command: `npx herewide actions check${dirArg(dir)}`, why: 'says what to put right' };
  const then: Next = r ? { command: r.next[0] ?? null, why: r.nextWhy, ...(r.nextNeedsPerson ? { person: true } : {}) } : check;
  if (r && !r.error && !plan && r.writtenIn?.length) {
    // Written in code: what is offered and to whom is what the text of that file plainly says, and the running server answers for the rest.
    const live = r.running, open = r.offered.filter((a) => a.access), hidden = r.offered.filter((a) => a.access === 'signed-in'), unread = r.offered.filter((a) => !a.access).length;
    const all = r.offered.filter((a) => a.access === 'public').every((a) => live?.offers.includes(a.name)), off = live?.reachable && live.customersAssistants === 'off';
    return {
      what, installed: yes(`written in code, in ${namedFiles(r.writtenIn)}`),
      configured: open.length ? yes(`${open.length} action${open.length === 1 ? '' : 's'} with an access in that code${unread ? ` (${unread} more without one that can be read there)` : ''}`) : unknown('who may use them cannot be read from that code'),
      reachable: !live ? unknown('no address to ask: --url') : !live.reachable ? no(`no actions answer at ${live.address}`) : off ? no('your server answers, and customers\' assistants are not on there: npx herewide actions check says why') : yes(`${live.address} answers`),
      confirmed: !live?.reachable ? unknown(live ? 'your server does not answer' : 'not asked') : !all ? no('the running app does not offer everything that code offers to everybody') : hidden.length ? unknown('a customer has to allow an assistant first, and only a person can do that') : live.offers.length ? yes(`${live.address} offers ${live.offers.length}`) : unknown('it offers nothing to an assistant that is not signed in'),
      next: then,
    };
  }
  if (!r || r.error || !plan) return { what, installed: plan ? yes(`${PROPOSAL_FILE} is here`) : code === 0 ? yes('in your code') : no('recorded in .herewide/install.json, and not in your files any more'), configured: code === 0 ? unknown(said[0] ?? '') : no(said[0] ?? ''), reachable: unknown('not asked'), confirmed: unknown('not asked'), next: then };
  const n = r.offered.length, areas = r.areas.length, some = n || areas;
  const off = r.todo.find((t) => /^HEREWIDE_GRANT_KEY:|customers are not connected|does not serve the actions yet|does not use .* yet: add/.test(t.message));
  const live = r.running, closed = areas > 0 && live?.reachable && live.customersAssistants !== 'on';
  const served = !!live?.reachable && r.offered.every((x) => live.offers.includes(x.name));
  const configured = r.mustFix.length ? no(r.mustFix[0]!.message) : off ? no(off.message) : !some ? no('nothing is offered yet') : yes([n ? `${n} action${n === 1 ? '' : 's'} offered` : '', areas ? `${areas} area${areas === 1 ? '' : 's'} open to customers' assistants` : ''].filter(Boolean).join(', '));
  const confirmed = !live?.reachable ? unknown('your server does not answer') : areas ? unknown('a customer has to allow an assistant first, and only a person can do that') : served && n ? yes(`${live.address} offers ${live.offers.length}`) : no('the running app does not offer everything in the plan');
  // SITE_HOSTS belongs to the server it goes live on and cannot be seen from here; every other line of "Still to configure" is a step.
  const inWords = (t: CheckReport['todo'][number]): string => `${t.operation ? `${t.operation}: ` : ''}${t.message}`;
  const later = r.todo.filter((t) => /^SITE_HOSTS:/.test(t.message)).map(inWords), left = r.todo.filter((t) => !/^SITE_HOSTS:/.test(t.message)).map(inWords);
  return {
    what,
    installed: yes(`${PROPOSAL_FILE} is here`),
    configured,
    reachable: !live ? unknown('no address to ask: --url') : !live.reachable ? no(`no actions answer at ${live.address}`) : closed ? no('your server answers, and customers\' assistants are not on there: npx herewide actions check says why') : yes(`${live.address} answers`),
    confirmed,
    next: configured.is !== 'yes' || confirmed.is !== 'yes' ? then : left.length ? { command: check.command, why: `still to configure: ${left[0]}${left.length > 1 ? ` (and ${left.length - 1} more)` : ''}` } : null,
    ...(later.length ? { later } : {}),
  };
}

/** Products here that an earlier version wrote, and the command that shows what this one would change. null: none. */
export function upgradeOf(m: InstallManifest | null): { from: string | null; to: string; command: string } | null {
  if (!m) return null;
  const of = (p: string) => { const v: unknown = m.versions?.[p]; return typeof v === 'string' && /^\d+\.\d+\.\d+[\w.+-]*$/.test(v) ? v : null; };
  // Only names this command knows: the record is a file in the repository, and these go into a command.
  const old = recordedProducts(m).filter((p) => p === 'actions' || (PRODUCT_IDS as readonly string[]).includes(p)).filter((p) => { const v = of(p); return v === null || olderThan(v, VERSION); });
  if (!old.length) return null;
  const site = old.filter((p) => p !== 'actions' && p !== ASSISTANTS);
  const first = site.length ? site[0]! : old.includes('actions') ? 'actions' : ASSISTANTS;
  const command = first === 'actions' ? 'npx herewide actions init --dry-run' : `npx herewide install --products ${site.length ? site.join(',') : ASSISTANTS} --dry-run`;
  return { from: of(first), to: VERSION, command };
}

export interface StatusOptions { dir: string; origin: string; siteUrl?: string; projectKey?: string; apiKey?: string; /** Your running actions' address. */ url?: string; fetcher?: typeof fetch; env?: NodeJS.ProcessEnv; report?: (r: Report) => void }

export async function status(o: StatusOptions, print: (line: string) => void): Promise<number> {
  const out = (l: string): void => print(oneLine(l));
  const dir = resolve(o.dir);
  if (!existsSync(dir)) { out(`${dir} does not exist.`); return 2; }
  const m = readManifest(dir); // a record that names a path outside the project is refused by name, as everywhere
  const site = detectArchitecture(dir);
  const hasPlan = existsSync(join(dir, PROPOSAL_FILE));
  const products = (m?.products ?? []).filter((p) => p !== ASSISTANTS);
  const byHand = !products.length && ((): boolean => { try { const t = detectTarget(dir); return !!t && /data-project="pk_|dataset\.project = 'pk_/.test(readFileSync(join(dir, t.path), 'utf8')); } catch { return false; } })();
  const parts: Part[] = [];
  const measured = products.filter((p) => p !== 'commerce');
  const here = projectKeyHere(dir, o.projectKey, o.origin, o.env ?? process.env), keySaid = [...here.say];
  const inFiles = measured.length > 0 || byHand;
  if (!inFiles && here.key && !o.siteUrl) keySaid.push('Whether your pages have the website line is not in these files: --site-url <your site> looks at the page');
  if (inFiles || (here.key && o.siteUrl)) {
    const checks = await websiteChecks({ dir, origin: o.origin, projectKey: m?.projectKey ?? undefined, siteUrl: o.siteUrl, apiKey: o.apiKey, fetcher: o.fetcher, files: m?.changes.map((c) => c.path) }, { ...here, say: [] });
    // A key alone installs nothing: the page has to have the line, put there by the website's own code.
    const served = checks.some((c) => c.level === 'pass' && / serves the script$/.test(c.message));
    if (!inFiles && !served) keySaid.push(checks.some((c) => /does not include the script yet/.test(c.message)) ? `${o.siteUrl} does not have the website line, so visits are not measured there (npx herewide install adds it)` : `Whether ${o.siteUrl} has the website line was not checked: ${checks.find((c) => c.level === 'fail')?.message ?? 'the page could not be read'}`);
    else parts.push(websitePart(checks, { dir: o.dir, origin: o.origin, siteUrl: o.siteUrl, recorded: measured.length > 0, ...(inFiles ? {} : { byServer: true }), hasApiKey: !!o.apiKey, ...(o.projectKey ? { projectKey: o.projectKey } : {}), products: measured }));
  }
  // The shop is asked about by a check of its own, with a purchase: nothing the website answers says that it works.
  if (products.includes('commerce')) {
    parts.push({ what: 'Shop for AI assistants (sandbox)', installed: yes('recorded in .herewide/install.json'), configured: unknown('has a check of its own'), reachable: unknown('has a check of its own'), confirmed: unknown('has a check of its own'), next: { command: `npx herewide doctor --commerce${dirArg(o.dir)}${originArg(o.origin)}`, why: 'checks the shop, with one sandbox purchase' } });
  }
  // The plan, the record, or actions a developer defined in code: `actions init --from` writes no plan. (Other libraries have a define() too.)
  if (hasPlan || recordedProduct(dir, 'actions') || recordedProduct(dir, ASSISTANTS) || codeFiles(dir).length) {
    const said: string[] = []; let r: CheckReport | null = null;
    const code = await actionsCheck({ dir: o.dir, ...(o.url ? { url: o.url } : {}), ...(o.fetcher ? { fetcher: o.fetcher } : {}), report: (x) => { r = x; } }, (l) => said.push(l), o.env ?? process.env);
    parts.push(actionsPart(r, code, said, !!m?.changes.some((c) => c.product === ASSISTANTS), o.dir, hasPlan));
  }

  // The weakest answer speaks for all of it.
  const all = (s: StateName): State => (!parts.length ? (s === 'installed' || s === 'configured' ? 'no' : 'not checked') : parts.some((p) => p[s].is === 'no') ? 'no' : parts.some((p) => p[s].is === 'not checked') ? 'not checked' : 'yes');
  const upgrade = upgradeOf(m);
  const step = (): Next => {
    if (!parts.length) return site || existsSync(join(dir, 'package.json')) ? { command: `npx herewide install --list${dirArg(o.dir)}`, why: 'says what this site is and what HereWide can add; changes nothing' } : { command: 'npx herewide status --dir <your website\'s folder>', why: 'no website was found in this folder' };
    // What is broken before what is only unseen; then a newer version of what works.
    for (const bad of ['no', 'not checked'] as State[]) { const p = parts.find((x) => x.next && STATES.some((s) => x[s].is === bad)); if (p) return p.next!; }
    const left = parts.find((p) => p.next);
    if (left) return left.next!;
    return upgrade ? { command: `${upgrade.command}${dirArg(o.dir)}`, why: `shows what version ${upgrade.to} would change in what ${upgrade.from ?? 'an earlier version'} wrote; changes nothing` } : { command: null, why: all('confirmed') === 'yes' ? 'everything here works.' : 'nothing is left to do. What nobody has seen working yet is above.' };
  };
  const next = step();
  const kind = site?.name ?? (existsSync(join(dir, 'package.json')) ? discover(dir).server?.name ?? frameworkNotRead(dir) : undefined) ?? null;
  const code = next.command === null ? 0 : 1;

  const label: Record<StateName, string> = { installed: 'Installed', configured: 'Configured', reachable: 'Reachable', confirmed: 'Seen working' };
  out(`HereWide in this folder: ${kind ?? 'no website found by its files'}${parts.length ? '' : '. Not installed'}`);
  for (const l of keySaid) out(l);
  for (const p of parts) {
    out(''); out(p.what);
    for (const s of STATES) out(`  ${label[s].padEnd(13)} ${p[s].is.padEnd(12)} ${p[s].why}`.trimEnd());
  }
  const later = parts.flatMap((p) => p.later ?? []);
  if (later.length) { out(''); out('Before it goes live:'); for (const l of later) out(`  ${l}`); }
  if (parts.length && upgrade) { out(''); out(`Version ${upgrade.to} is here; what is installed was written by ${upgrade.from ?? 'an earlier version'}. See what would change: ${upgrade.command}`); }
  out('');
  out(nextLine(next));
  o.report?.({
    site: kind, products: m ? recordedProducts(m) : [],
    installed: all('installed'), configured: all('configured'), reachable: all('reachable'), confirmed: all('confirmed'),
    projectKeyFrom: here.key ? here.from : m?.projectKey ? '.herewide/install.json' : null, notes: keySaid,
    parts: parts.map(({ next: _own, later: _later, ...p }) => p), beforeLive: later, upgrade, ...nextJson(next),
  });
  return code;
}
