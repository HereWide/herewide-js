/** `herewide install --products assistants`, its key and its schema: the words around assistant-access.ts, which decides what is written. */
import { appendFileSync, existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { grantKey, type AssistantsPlan } from './actions/index';
import { actionsInit, actionsRemove, onlyForAssistants, packageTooOld, recordedProduct, removeRecorded, writeRecorded } from './actions-cli';
import { accessPlan, isSet, stripCustomers, type AccessPlan } from './assistant-access';
import { byHand, findLogin, localAddress, notWired, siteCode, whatNow, type LocalAddress } from './assistant-login';
import { readJson } from './discover-actions';
import { PROPOSAL_FILE, type Proposal } from './discover-plan';
import { hideSecrets, patchLines, patchOf } from './patch';
import { recoveredLines, recoverPending } from './manifest';
import { couldBeCommitted, forgetPermissions, KEY_NOTE, noteOver, setting } from './forget-permissions';
import { writtenByHand } from './by-hand';
import { nodeNeeded, olderVersion as olderThan, oldestOf, packageStep, placeOf } from './package-step';
import { besideLine, severalProjects, severalLines } from './several-projects';

type Out = (line: string) => void;
export const ASSISTANTS = 'assistants';

/** Every command in a sentence, for a project in another folder: typed as printed, it goes there. One that says where already stays as it is. */
const saysWhere = (text: string, place: string): string => (place ? text.replace(/npx herewide (?:install|remove|actions (?:check|connect|init|key(?! --print)|remove|schema|serve|try))\b(?!(?:(?!npx herewide)[^\n])*--dir )(?: --(?:dry-run|(?:products|offer|from) (?:<[^>]+>|[\w,-]+(?:\.\w+)*)))*/g, (c) => `${c} --dir ${place}`) : text);

/** One line for `herewide install` and its --list: the sign-in that was found, and whether assistants can use it. null: nothing to say. */
export function assistantsLine(dir: string): string | null {
  try {
    if (!existsSync(join(resolve(dir), 'package.json')) || recordedProduct(resolve(dir), ASSISTANTS)) return null;
    const s = siteCode(resolve(dir)), l = findLogin(s);
    if (l.kind === 'none' || l.state === 'not-yet' || notWired(s)) return null;
    return saysWhere(`Customer sign-in found: ${l.name}. To let your customers' AI assistants act for them, with their permission: npx herewide install --products assistants --dry-run`, placeOf(dir));
  } catch { return null; }
}

type Areas = Record<string, { title?: string; risk?: string; pages?: string[]; offered?: boolean; sensitive?: string[]; /** Why only its own name opens it, never "all". */ byName?: string; /** Its address or its code only sounds like money. */ unsure?: boolean }>;
/**
 * Your areas with what your code says about them today: an area found last month may take money by now. What is new here is never weaker than what the plan
 * says, and what nobody can judge from the address is opened by its own name only.
 */
export function asFound(areas: Areas, found: Pick<AccessPlan['found'], 'areas' | 'maybe' | 'unclear' | 'acts' | 'charges'>): Areas {
  const star = (p: string) => p.replace(/\{\w+\}/g, '*'), costs = new Set(found.maybe.map(star)), unclear = new Set(found.unclear.map(star)), acts = new Set(found.acts), fresh = Object.values(found.areas);
  return Object.fromEntries(Object.entries(areas).map(([n, a]) => {
    const pages = a.pages ?? [], now = fresh.filter((x) => x.pages.some((p) => pages.includes(p)));
    const risk = a.risk === 'purchase' || now.some((x) => x.risk === 'purchase') ? 'purchase' : a.risk;
    // An empty "sensitive" in the plan is the owner's answer: they looked.
    const sensitive = a.sensitive ?? [...new Set(now.flatMap((x) => x.sensitive ?? []))];
    const byName = risk === 'read' ? (pages.some((p) => acts.has(p)) ? 'to open its page may already do something, or take money. If it only shows something, open it by its own name' : undefined) : risk !== 'write' ? undefined : pages.some((p) => costs.has(p)) ? 'it may take the customer\'s money, and as it stands it would have no spending limit. If it takes none, open it by its own name'
      : pages.some((p) => unclear.has(p)) || !now.length ? 'HereWide cannot tell what it does. Look at it, then open it by its own name' : undefined;
    return [n, { ...a, ...(risk ? { risk } : {}), ...(sensitive.length ? { sensitive } : {}), ...(byName ? { byName } : {}), ...(risk === 'purchase' && !pages.some((p) => found.charges.includes(p)) ? { unsure: true } : {}) }];
  }));
}
/** Why an area cannot be opened by its name alone, or null. */
const notYet = (a: Areas[string]): string | null => (a.sensitive?.length ? `it looks sensitive (${a.sensitive.join(', ')}). Look at its pages first, then empty its "sensitive" in ${PROPOSAL_FILE}` : a.risk === 'purchase' ? `it ${a.unsure ? 'looks as if it takes' : 'costs'} money, so your own server has to give the price: node_modules/herewide/docs/customers-assistants.md, "Buying"${a.unsure ? `. If you know that it takes none, write "risk": "write" and "offered": true for it in ${PROPOSAL_FILE} yourself` : ''}` : null);
/** The areas the owner names: by name or number, "all" (what HereWide understands, and what needs nothing else first), "looking", or "none". A string: what was not understood. */
export function chosen(said: string, areas: Areas): { open: string[]; held: Array<[string, string]> } | string {
  const all = Object.keys(areas), open: string[] = [], held: Array<[string, string]> = [];
  for (const w of said.toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    if (w === 'none') continue;
    if (w === 'all' || w === 'looking') for (const n of all) { const why = areas[n]!.byName; if (why && !notYet(areas[n]!) && (w === 'all' || areas[n]!.risk === 'read')) held.push([n, `${why}: --offer ${n}`]); }
    const names = w === 'all' ? all.filter((n) => !notYet(areas[n]!) && !areas[n]!.byName) : w === 'looking' ? all.filter((n) => areas[n]!.risk === 'read' && !notYet(areas[n]!) && !areas[n]!.byName) : /^\d+$/.test(w) ? all.slice(Number(w) - 1, Number(w)) : all.filter((n) => n === w);
    if (!names.length && w !== 'all' && w !== 'looking') return `"${w}" is none of them. Choose from: ${all.join(', ')}; or all, looking, none.`;
    for (const n of names) { const why = notYet(areas[n]!); if (why) held.push([n, why]); else if (!open.includes(n)) open.push(n); }
  }
  return { open, held: held.filter(([n]) => !open.includes(n)) };
}
export { olderThan, oldestOf, packageStep, patchOf };
const NO_PACKAGE = ['If your website\'s server code is in another folder: npx herewide install --products assistants --dry-run --dir <that folder>', 'See what people and AI assistants do on your website, whatever it is made with: npx herewide install', 'An app in another language that describes its API in OpenAPI can offer it to assistants: npx herewide actions init --from openapi.json --dry-run'];
const SERVED_APART = ['What you offer there keeps working: npx herewide actions check shows it', 'Paste this to your coding assistant: "HereWide Actions run apart from our website here. Tell me whether our website has server code of its own in JavaScript or TypeScript where customers sign in, and in which folder, then run npx herewide install --products assistants --dry-run --dir <that folder> and show me what it found."'];
/** Never only "no": what works here today. */
const now = (lines: string[], out: Out, facts: Facts): void => { facts.canDoNow = lines; out(''); out('What you can do now:'); for (const l of lines) out(`  • ${l}${/[."]$/.test(l) ? '' : '.'}`); };
const DOES: Record<string, string> = { read: 'only looks', write: 'changes something', purchase: 'costs money' };

/* ------------------------------------------------------------------------------------------------ the whole change, before it is made */

export interface InstallOptions { dir: string; dryRun?: boolean; /** With dryRun: every line it would write. false: only said that it can be asked for. */ show?: boolean; /** Areas to open, as `chosen` reads them. */ offer?: string; /** A question at the terminal, where a person is there to answer. */ ask?: (question: string) => Promise<string>; /** Told the same as data, for --json. Nobody is asked anything then. */ report?: (r: Record<string, unknown>) => void }
/** What the plan is as data. No value of a setting is ever in it. */
interface Facts {
  signIn?: { name: string; state: string; path: string | null };
  areas?: Array<{ name: string; title: string; risk: string; pages: string[]; offered: boolean; /** Why it does not open like the others. */ lookFirst?: string }>;
  offered?: string[]; notOpened?: Array<{ name: string; why: string }>;
  writes?: Array<{ path: string; new: boolean; /** Lines it adds or changes. */ lines: number; what: string }>;
  patch?: string; /** false: text of yours is hidden in it, in these files, so applying it would not give what a real run writes. */ patchApplies?: boolean; patchHides?: string[]; /** Pages that are nobody's to open as a customer. */ leftOut?: Array<{ page: string; why: string }>; needsDecision?: string[]; toAdd?: Array<{ where: string; lines: string[] }>; notes?: string[]; keptIn?: string; settings?: Array<{ name: string; why: string }>;
  steps?: Step[]; canDoNow?: string[];
}
interface Step { do: string; /** The command alone, where one command does it. */ run?: string; /** Only the owner of the website can answer it. */ ask?: 'owner' }

export async function assistantsInstall(o: InstallOptions, out: Out): Promise<number> {
  if (!o.report) return install(o, out, {});
  const facts: Facts = {}, lines: string[] = [], { ask: _nobody, report, ...rest } = o;
  const code = await install({ ...rest, facts: true }, (l) => { lines.push(l); out(l); }, facts);
  // The commands alone, in their order; the first step in words; and whether it is for a person to answer.
  const { patch, ...said } = facts, place = placeOf(o.dir), told = JSON.parse(JSON.stringify(said), (_, v: unknown) => (typeof v === 'string' ? saysWhere(v, place) : v)) as Facts;
  const steps = told.steps ?? [], [first] = steps;
  report({ dryRun: !!o.dryRun, ...told, ...(patch === undefined ? {} : { patch }), next: steps.flatMap((s) => (s.run ? [s.run] : [])), ...(first ? { nextWhy: first.do, nextNeedsPerson: first.ask !== undefined } : {}), ...(code === 0 ? {} : { error: lines.map((l) => l.trim()).filter(Boolean).join('\n') }) });
  return code;
}
async function install(o: Omit<InstallOptions, 'report'> & { /** Whether somebody wants the facts. */ facts?: boolean }, plain: Out, facts: Facts): Promise<number> {
  // Code is shown as it is; every command in the words around it says where, when the project is another folder.
  const dir = resolve(o.dir), place = placeOf(dir), out: Out = (l) => plain(saysWhere(l, place));
  const several = existsSync(join(dir, PROPOSAL_FILE)) ? null : severalProjects(dir);
  if (several) { const { lines, commands } = severalLines(o.dir, several, 'install --products assistants'); for (const l of lines) plain(l); facts.canDoNow = commands; return 1; }
  if (!existsSync(join(dir, 'package.json'))) { out('AI assistants for your customers: this needs your website\'s own server code in JavaScript or TypeScript (Next.js or Express today), and there is no package.json here. Nothing was written.'); now(NO_PACKAGE, out, facts); return 1; }
  const old = packageTooOld(dir), update = old && packageStep(dir, place);
  if (old) { out(old); if (update) facts.steps = [{ do: `${update.why}.`, run: update.run }]; return 1; }
  if (!o.dryRun) { const back = recoverPending(dir); if (back) for (const l of recoveredLines(back)) out(l); }
  const beside = besideLine(o.dir, 'install --products assistants'); if (beside) plain(beside);
  const site = siteCode(dir);
  const login = findLogin(site);
  const other = notWired(site);
  // "No sign-in" would be a guess on a framework this command does not know.
  if (!other || login.kind !== 'none') out(`Your customers sign in with: ${login.name}${login.signIn ? `, at ${login.signIn.path}` : ''}.`);
  facts.signIn = { name: other && login.kind === 'none' ? 'not read' : login.name, state: other ? 'not-yet' : login.state, path: login.signIn?.path ?? null };
  if (other) { out(`This website runs on ${other}, and this command cannot connect customers' sign-in there by itself: today it does that for Next.js (App Router) and Express.`); out('Nothing was written.'); now(byHand(login, other, packageStep(dir, place)?.run ?? null), out, facts); return 1; }
  if (login.state === 'not-yet') { out(`AI assistants cannot act for your customers on this website yet: ${login.why}.`); out('Nothing was written.'); now(whatNow(login), out, facts); return 1; }

  // The actions first, when they are not there: assistants come in through the same route.
  const at = join(dir, PROPOSAL_FILE);
  const overlay = new Map<string, string>();
  // Each file as it was before anything was written, and what was done to it.
  const before = new Map<string, string | null>(), done = new Map<string, string>();
  const seen = (rel: string, what: string) => { if (!before.has(rel)) before.set(rel, existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), 'utf8') : null); done.set(rel, [done.get(rel), what.replace(/:$/, '')].filter(Boolean).join('; ')); };
  if (!existsSync(at)) {
    const said: string[] = [];
    const code = await actionsInit({ dir, dryRun: o.dryRun, forAssistants: true, collect: (w) => { for (const x of w) { overlay.set(x.rel, x.text); seen(x.rel, (x as { what?: string }).what ?? 'for your actions'); } } }, (l) => said.push(l));
    if (code !== 0) { for (const l of said) out(l); return code; }
    out(`${o.dryRun ? 'Would set up' : 'Set up'} HereWide Actions, which assistants come in through (offered to nobody yet): ${[...overlay.keys()].join(', ')}.`);
  }
  let p: Proposal & AssistantsPlan;
  try { const o = overlay.get(PROPOSAL_FILE); p = (o === undefined ? readJson(at) : JSON.parse(o)) as Proposal & AssistantsPlan; } catch { out(`${PROPOSAL_FILE} is not valid JSON: put it right, then run this again. Nothing was written.`); return 1; }
  if (typeof p.generated?.file !== 'string' || p.generated.serve === 'serve') { out('Your actions are served by npx herewide actions serve, apart from your website, so your website\'s own pages cannot be connected through them. Nothing was written.'); now(SERVED_APART, out, facts); return 1; }

  // Where it answers on this computer. What you wrote there yourself stays; a guess of an earlier run is only pointed out.
  const code = localAddress(site), local = /^http:\/\/(?:localhost|127\.0\.0\.1):(\d+)\/?$/.exec(typeof p.apiBaseUrl === 'string' ? p.apiBaseUrl : '')?.[1];
  const address: LocalAddress = !local || (code.from && (before.has(PROPOSAL_FILE) || local === '3000')) || Number(local) === code.port ? code : { port: Number(local), from: (before.has(PROPOSAL_FILE) ? p.generated.mount : null) ?? PROPOSAL_FILE };
  if (before.has(PROPOSAL_FILE) && local) p = { ...p, apiBaseUrl: `http://localhost:${address.port}` };
  let plan = accessPlan(dir, p, siteCode(dir), overlay);
  const areas = asFound((plan.website.areas ?? {}) as Areas, plan.found), closed = Object.keys(areas).filter((n) => areas[n]!.offered !== true);
  let said = o.offer, opened: string[] = [];
  if (said === undefined && o.ask && !o.dryRun && closed.length && closed.length === Object.keys(areas).length) {
    out(''); out('What may an assistant do here, for a customer who allows it? The customer is asked each time, and sees these words:');
    Object.entries(areas).forEach(([n, a], i) => out(`  ${String(i + 1).padStart(2)}  ${(a.title ?? n).padEnd(40)} ${DOES[a.risk ?? ''] ?? ''}${notYet(a) ? ' · not yet: it needs a look first' : a.byName ? ' · only by its number: it may cost money or do something you do not expect' : ''}`));
    said = (await o.ask('Numbers (1,2,4), all, looking, or Enter for none yet: ')).trim() || 'none';
  }
  if (said !== undefined) {
    const c = chosen(said, areas);
    if (typeof c === 'string') { out(c); out('Nothing was written.'); return 2; }
    for (const [n, why] of c.held) out(`Not opened: ${n}. ${why.charAt(0).toUpperCase()}${why.slice(1)}.`);
    opened = c.open; facts.notOpened = c.held.map(([name, why]) => ({ name, why }));
    if (c.open.length) plan = accessPlan(dir, p, siteCode(dir), overlay, new Set(c.open));
  }
  if (!before.has(PROPOSAL_FILE) && local && Number(local) !== address.port) plan.notes.push(`${PROPOSAL_FILE} says your website answers at ${p.apiBaseUrl}, and ${address.from} says port ${address.port}. If your code is right, write "apiBaseUrl": "http://localhost:${address.port}" there.`);
  const server = site.found.mount, node = server && (server.module === 'cjs' || (site.found.typescript && !site.found.esm)) ? nodeNeeded(dir, server.file) : null;
  if (node) plan.notes.unshift(node);
  say(plan, !!o.dryRun, out, plain);
  for (const w of plan.writes) seen(w.rel, w.what);
  const then = new Map([...overlay, ...plan.writes.map((w): [string, string] => [w.rel, w.text])]);
  const hides = new Set<string>(), patched = () => [...then].map(([rel, text]) => ({ rel, patch: patchOf(rel, before.get(rel) ?? null, text, () => hides.add(rel)) }));
  if (o.facts) {
    const patches = patched(), all = asFound((plan.website.areas ?? {}) as Areas, plan.found);
    facts.areas = Object.entries(all).map(([name, a]) => { const look = notYet(a) ?? a.byName; return { name, title: a.title ?? name, risk: a.risk ?? '', pages: a.pages ?? [], offered: a.offered === true, ...(look && a.offered !== true ? { lookFirst: look } : {}) }; });
    facts.offered = facts.areas.filter((a) => a.offered).map((a) => a.name);
    facts.writes = patches.map(({ rel, patch }) => ({ path: rel, new: before.get(rel) === null, lines: patch.slice(2).filter((l) => l.startsWith('+')).length, what: done.get(rel)! }));
    if (o.show && o.dryRun) Object.assign(facts, { patch: patches.map((p) => `${p.patch.join('\n')}\n`).join(''), patchApplies: hides.size === 0, ...(hides.size ? { patchHides: [...hides] } : {}) });
    Object.assign(facts, { leftOut: plan.found.leftOut, needsDecision: plan.decide, toAdd: plan.manual, notes: plan.notes, keptIn: plan.kept, settings: plan.env.filter((e) => e.why !== 'you have it already').map(({ name, why }) => ({ name, why })) });
  }
  if (o.dryRun && plan.writes.length) {
    if (o.show) for (const l of patchLines([...then].map(([rel, now]) => ({ rel, was: before.get(rel) ?? null, now })))) plain(l);
    else if (o.show === false) out('To see every line of it first, new files in full: the same command with --verbose.');
  }
  if (!o.dryRun && plan.writes.length) {
    if (!writeRecorded(dir, plan.writes.map((w) => ({ rel: w.rel, text: w.text })), out, ASSISTANTS)) return 1;
    out('Recorded in .herewide/install.json: npx herewide remove --products assistants takes out exactly this.');
  }
  // The key that signs the permissions, beside the website's other secrets, so that nothing is left to run.
  let key = isSet(dir, 'HEREWIDE_GRANT_KEY'), why: string | null = null;
  if (!key && o.dryRun) { const { file, no } = keyFile(dir); out(no ? `The key that signs permissions cannot be made yet. ${no}` : `Would also make the key that signs permissions, HEREWIDE_GRANT_KEY, in ${file}. Its value is never shown.`); }
  if (!key && !o.dryRun) { const lines: string[] = []; key = actionsKey({ dir }, (l) => lines.push(l)) === 0; if (!key) why = lines[0]?.replace(/ Nothing was written\.$/, '') ?? null; else out(lines[0]!); }
  // Only what this plan showed as opened is named: "all" would be worked out again.
  const elsewhere = place && ` --dir ${place}`;
  const command = `npx herewide install --products assistants${opened.length ? ` --offer ${opened.join(',')}` : ''}${elsewhere}`;
  facts.steps = next(plan, { dir, place, at: elsewhere, address, key, why, apply: o.dryRun && (plan.writes.length || !key) ? command : null, dry: !!o.dryRun }, out);
  return 0;
}

function say(p: AccessPlan, dry: boolean, out: Out, code: Out): void {
  const areas = Object.entries(p.found.areas);
  const yours = Object.values(p.website.areas ?? {}).filter((a) => a.offered === true).flatMap((a) => a.pages ?? []);
  const offered = (a: { pages: string[] }) => a.pages.some((x) => yours.includes(x));
  const n = areas.filter(([, a]) => offered(a)).length;
  out('');
  out(areas.length ? `What your signed-in customers can open or do (${areas.length}). ${n ? `You offer ${n} of them to assistants, each only for a customer who allows it` : 'None of it is open to assistants'}:` : 'No page was found that belongs to a signed-in customer.');
  for (const [n, a] of areas.slice(0, 40)) out(`    ${n.padEnd(28)} ${a.risk.padEnd(9)} ${a.pages.join('  ')}${offered(a) ? '   offered' : ''}${a.sensitive ? `   careful: ${a.sensitive.join(', ')}` : ''}`);
  if (areas.length > 40) out(`    … and ${areas.length - 40} more`);
  if (p.found.staff) out(`  Left out: ${p.found.staff} page${p.found.staff === 1 ? '' : 's'} for your staff.`);
  const none = p.found.leftOut, wide = Math.min(40, Math.max(0, ...none.map((x) => x.page.length)));
  if (!p.found.staff && none.length) out('  Left out:');
  for (const x of none.slice(0, 30)) out(`    ${x.page.padEnd(wide)}   ${x.why}`);
  if (none.length > 30) out(`    and ${none.length - 30} more`);
  out('');
  out(!p.writes.length ? 'Everything is up to date: nothing to write.' : dry ? 'Would write (nothing is written in a dry run):' : 'Wrote:');
  for (const w of p.writes) { out(`  ${w.rel.padEnd(44)} ${w.what}`); for (const l of w.lines ?? []) { const n = /^\s*\d+ \+ /.exec(l)?.[0] ?? ''; code(`    ${n}${hideSecrets(l.slice(n.length))}`); } }
}
function next(p: AccessPlan, now: { dir: string; place: string; address: LocalAddress; /** " --dir …" where the project is another folder. */ at: string; key: boolean; why: string | null; dry: boolean; /** In a dry run with something to write: the command that writes it. */ apply: string | null }, out: Out): Step[] {
  out('');
  if (p.manual.length) { out(`For you to add, because HereWide found no single safe place (${p.manual.length}):`); for (const m of p.manual) { out(`  In ${m.where}:`); for (const l of m.lines) out(`      ${l}`); } out(''); }
  if (p.decide.length) { out(p.decide.length === 1 ? 'One question for you:' : `${p.decide.length} questions for you:`); for (const d of p.decide) out(`  • ${d}`); out(''); }
  if (p.kept) { out(`What your customers allow is kept ${p.kept}.`); }
  if (p.notes.length) { out('Good to know:'); for (const d of p.notes) out(`  • ${d}`); }
  out('People sign in, look and buy exactly as before. An assistant can do nothing for a customer until that customer has allowed it, and only what they allowed.');
  out('');
  const areas = asFound((p.website.areas ?? {}) as Areas, p.found), open = Object.values(areas).some((a) => a.offered === true), ready = Object.keys(areas).filter((n) => areas[n]!.offered !== true && !notYet(areas[n]!));
  const pack = packageStep(now.dir, now.place), here = `http://localhost:${now.address.port}`, tries = `npx herewide actions try ${here}/api/actions${now.at}`;
  if (now.address.from === null) { out(`Your website's address on this computer: ${here} is a guess, as HereWide found no port in your code, package.json or README. If it is another one, write it as "apiBaseUrl" in ${PROPOSAL_FILE}, and use it in place of ${here} below.`); out(''); }
  else if (now.address.from !== 'Next.js') { out(`Your website's address on this computer: ${here} (the port is from ${now.address.from}).`); out(''); }
  if (pack) { out(`First: ${pack.why}.`); out(`  ${pack.run}`); out(''); }
  out('Next:');
  const steps: Step[] = [...(now.apply ? [{ do: `Nothing is written yet. To write it: ${now.apply}`, run: now.apply }] : []),
    ...(now.key || now.dry ? [] : [now.why ? { do: now.why } : { do: `npx herewide actions key${now.at}`, run: `npx herewide actions key${now.at}` }]),
    ...(open || !ready.length ? [] : [{ ask: 'owner' as const, do: `Nothing is open to assistants yet. Ask the owner of the website which of these an assistant may do for a customer who allows it: ${ready.slice(0, 12).map((n) => (areas[n]!.byName ? `${n} (look at it first)` : n)).join(', ')}${ready.length > 12 ? ` and ${ready.length - 12} more, above` : ''}. Then, with the names the owner gave: npx herewide install --products assistants --offer name,name${now.at}` }]),
    ...(now.apply ? [] : [{ run: tries, do: `Start your website, then: ${tries}   It shows what assistants see there, and lets you see one work for a customer of yours from end to end: you sign in to your own website as a test customer and press Allow. (npx herewide actions check says from the files alone what is still open.)` },
    { do: 'Give customers a link to /api/actions/oauth/permissions on their account page. It shows which assistants they allowed, and stops one at once.' }]),
    { do: `When it goes live, set on your server: ${p.env.filter((e) => e.why !== 'you have it already').map((e) => e.name).join(', ')}. What else to look at then: node_modules/herewide/docs/troubleshooting.md, "Going live".` }];
  steps.forEach((x, i) => out(`  ${i + 1}. ${x.do}`));
  for (const e of p.env.filter((e) => e.why !== 'you have it already')) out(`       ${e.name}: ${e.why}`);
  if (p.login.kind === 'express-session' || p.login.kind === 'passport') out('Later, if you want it: customers can sign in with their ChatGPT or Claude account. OpenAI approves each business first; everything else works without it.');
  if (p.login.kind === 'supabase') out('Later, if you want it: Supabase Auth itself takes ChatGPT and Claude as sign-in providers (Authentication, Providers, custom OpenID Connect). Customers who sign in that way are your customers here like all others.');
  return [...(pack ? [{ do: `${pack.why}.`, run: pack.run }] : []), ...steps];
}

export async function assistantsRemove(o: { dir: string; dryRun?: boolean }, plain: Out): Promise<number> {
  const place = placeOf(o.dir), out: Out = (l) => plain(saysWhere(l, place));
  const had = recordedProduct(resolve(o.dir), ASSISTANTS);
  // The actions were set up for the assistants alone: with those gone, nothing of either stays.
  const all = had && onlyForAssistants(resolve(o.dir));
  const code = all ? await actionsRemove(o, out) : removeRecorded(o, out, ASSISTANTS, 'AI assistants for your customers', stripCustomers);
  if (code === 0 && !had && !recordedProduct(resolve(o.dir), 'actions')) { const hand = writtenByHand(resolve(o.dir)); for (const l of hand) out(l); if (hand.length) return 1; }
  if (code === 0 && had && !all && recordedProduct(resolve(o.dir), 'actions')) out('Your HereWide Actions stay as they are. To take them out too: npx herewide actions remove');
  if (code === 0 && had && !all && !o.dryRun) for (const l of forgetPermissions(resolve(o.dir))) out(`  ${l}`);
  if (code === 0 && had && !o.dryRun) out('Every permission your customers gave ends with it: nothing here accepts one any more. If your database has the table herewide_actions, delete it yourself.');
  return code;
}

/** Where the signing key goes, and why it cannot go there yet. */
function keyFile(dir: string): { file: string; next: boolean; no: string | null } {
  let next = false;
  try { const k = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }; next = !!k.dependencies?.next; } catch { /* no project: .env */ }
  const file = next ? '.env.local' : '.env';
  return { file, next, no: couldBeCommitted(dir, file) };
}
/** `herewide actions key`: a new signing key, put where your secrets are. It is shown only when asked for. */
export function actionsKey(o: { dir: string; print?: boolean }, out: Out): number {
  const line = `HEREWIDE_GRANT_KEY=${grantKey().privateKey.replace(/-----[^-]+-----|\s/g, '')}`;
  if (o.print) { out(line); return 0; }
  const dir = resolve(o.dir), { file, next, no } = keyFile(dir), at = join(dir, file);
  // Byte for byte (Latin-1), because the line below is appended as plain bytes whatever the file is saved in: read as UTF-16, a file that Windows
  // PowerShell wrote did not show the key added last time, and every run added another, which ends every permission customers gave (the
  // twenty-fourth reader).
  const was = existsSync(at) ? readFileSync(at, 'latin1') : null, now = was ?? '';
  if (setting(now, 'HEREWIDE_GRANT_KEY') !== null) {
    out(`HEREWIDE_GRANT_KEY is in ${file} already: left as it is. A new one would end every permission your customers gave.`);
    // On the first line of a file that begins with a byte order mark: Next.js and dotenv read that line, `node --env-file` does not. Nothing is
    // written (a second key would end every permission where the first is read); the developer is told (the twenty-sixth reader).
    if (!next && /^(?:\uFEFF|\u00ef\u00bb\u00bf)[ \t]*(?:export[ \t]+)?HEREWIDE_GRANT_KEY[ \t]*=/.test(now)) out(`It is on the first line of ${file}, which begins with a byte order mark: node --env-file does not read a setting there (dotenv does). If your server starts that way, save the file as UTF-8 without the mark, or put an empty line first.`);
    return 0;
  }
  if (no) { out(`${no} Nothing was written.`); return 1; }
  appendFileSync(at, `${now && !now.endsWith('\n') ? '\n' : ''}${noteOver(KEY_NOTE, was)}\n${line}\n`);
  out(`The key that signs permissions is in ${file} (not shown here).${next ? '' : ' If your server does not read that file by itself: node --env-file=.env …'}`);
  out('On your production server set a different one: npx herewide actions key --print, run where only you can see it.');
  return 0;
}
