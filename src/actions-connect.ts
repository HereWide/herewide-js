/**
 * `npx herewide actions connect`: the website's assistants and actions, seen and ruled in HereWide. One command in place of a key made by hand, three settings and a
 * line taken out: it signs in through the browser as `install` does, opens the page where the owner makes the server key with the right boxes ticked, takes the key
 * at the terminal without showing it, checks it, writes the settings next to the project's other secrets and says to the actions file that it is connected.
 *
 * The key is never an argument (other programs can read those), never printed, and never sent anywhere but to HereWide. Without a person at a terminal it is
 * read from the settings file or the environment, so an assistant that runs this never sees it. Everything written is taken out again by a removal.
 */
import { appendFileSync, existsSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { codeFiles } from './actions-cli';
import { blankComments } from './discover-actions';
import { couldBeCommitted, noteOver, setting, SETTINGS_NOTE } from './forget-permissions';
import { startsAnyway } from './discover-plan';
import { isAsLeft, lf, readManifest, safeRecordedPath, sha256, writeManifest } from './manifest';
import { PRODUCTION_ORIGIN } from './origin';
import { stripCustomers } from './own-lines';
import { signInForProjectKey, type SignInResult } from './sign-in';
import { dirArg, nextLine } from './verify';

type Out = (line: string) => void;
const API_KEY = /^afk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{40,50}$/, PROJECT_KEY = /^pk_[A-Za-z0-9]{8,64}$/;
export const CONNECT_SCOPES = ['activity.write', 'analytics.write'];
/** The two lines that `actions init` writes over it. */
const GENERATED = /[ \t]*\/\/ Nothing is sent anywhere\. To see every call in HereWide[^\n]*\n[ \t]*\/\/[^\n]*HEREWIDE_API_KEY[^\n]*\n$/;
const SAYS = (safe: boolean): string => `  // Connected to HereWide: its rules decide, and every call is seen there. Your server needs HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY${safe ? ': without them the actions are off, and your log says so' : ', and does not start without them'}.\n`;

/** The one `createActions({ … })` of a file: where its own properties are, comments and texts blanked; null when it is not written out there, so that nobody can say from the file alone what it is given. */
function options(text: string): { bare: string; own: (i: number) => boolean; rest: boolean } | null {
  const bare = blankComments(text, true), calls = [...bare.matchAll(/(?<![\w$.])createActions\s*(?:<[^(]*>)?\s*\(\s*/g)]; if (calls.length !== 1) return null;
  const at = calls[0]!.index + calls[0]![0].length; if (bare[at] === ')') return { bare, own: () => false, rest: false }; if (bare[at] !== '{') return null;
  const level = new Map<number, number>(); let depth = 0, end = -1;
  for (let i = at; i < bare.length; i++) { const c = bare[i]!; if ('{(['.includes(c)) depth++; else if ('})]'.includes(c) && --depth === 0) { end = i; break; } level.set(i, depth); }
  if (end < 0) return null;
  // What is spread in could say anything; HereWide's own line for your customers' assistants does not say this.
  const rest = [...bare.slice(at, end).matchAll(/\.\.\.(?!access\.options\b)|[{,]\s*\[/g)].some((m) => (level.get(at + m.index) ?? 0) === 1);
  return { bare, own: (i) => i > at && i < end && level.get(i) === 1, rest };
}
/**
 * The actions file without the words that keep HereWide out, and nothing else taken with them; null when it plainly does not have them. 'unclear' when the file
 * alone does not say (options from somewhere else, a variable, twice): a person has to look, and nobody is told that it is connected.
 */
export function connected(code: string): string | null | 'unclear' {
  const text = code.replace(/\r\n/g, '\n'), it = options(text); if (!it || it.rest) return 'unclear';
  const at = [...text.matchAll(/(['"]?)\bstandalone\b\1/g)].filter((m) => it.own(m.index) && (m[1] ? /^\s*:/.test(it.bare.slice(m.index + m[0].length)) : it.bare[m.index] === 's'));
  if (!at.length) return null;
  const from = at[0]!.index, said = at.length === 1 ? /^\s*:\s*(true|false)(?:[ \t]*,|(?=\s*\}))/.exec(it.bare.slice(from + at[0]![0].length)) : null;
  if (!said || !/[{,]\s*$/.test(it.bare.slice(0, from))) return 'unclear';
  if (said[1] === 'false') return null;
  let start = text.lastIndexOf('\n', from - 1) + 1, end = from + at[0]![0].length + said[0].length, put = '';
  const line = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
  // On a line of its own, with nothing after it but a remark: the line goes. Among others: only the property.
  if (!text.slice(start, from).trim() && !text.slice(from, end).includes('\n') && !it.bare.slice(end, line).trim()) { end = Math.min(line + 1, text.length); const over = GENERATED.exec(text.slice(0, start)); if (over) { start = over.index; put = SAYS(startsAnyway(text)); } }
  else { start = from; while (text[end] === ' ') end += 1; }
  const next = text.slice(0, start) + put + text.slice(end);
  return code.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next;
}

/** Whether HereWide takes this key for this website, with both permissions. Nothing is recorded: the second request is refused for what it says, after the key was looked at. */
export async function tryKey(origin: string, projectKey: string, apiKey: string, f: typeof fetch): Promise<string | null> {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' }, at = { signal: AbortSignal.timeout(15_000), redirect: 'error' as const };
  let rules: number, results: number;
  try {
    rules = (await f(`${origin}/v1/agent-actions/rules?project_key=${encodeURIComponent(projectKey)}`, { headers, ...at })).status;
    results = rules === 200 ? (await f(`${origin}/v1/analytics/outcomes`, { method: 'POST', headers, body: JSON.stringify({ project_key: projectKey, type: 'connection_check', idempotency_key: 'connection-check' }), ...at })).status : 0;
  } catch { return `HereWide could not be reached at ${origin}. Check your connection and run this again.`; }
  if (rules === 401) return 'HereWide does not know this key, or it was revoked. Make a new one and run this again.';
  if (rules === 404) return 'This key belongs to another website or business. Make one for this website and run this again.';
  if (rules === 403 || results === 403) return `This key may not do both things it is for. Make one with ${CONNECT_SCOPES.join(' and ')} ticked and run this again.`;
  if (rules !== 200 || results >= 500 || results === 429) return `HereWide answered ${rules === 200 ? results : rules}. Wait a minute and run this again.`;
  return null;
}

export interface ConnectInput {
  dir: string; origin: string; projectKey?: string; dryRun?: boolean; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch;
  open?: (url: string) => boolean; /** Asks at the terminal and shows nothing of the answer; absent without a person there. */ secret?: (question: string) => Promise<string>;
  signIn?: () => Promise<SignInResult | null>;
}

export async function actionsConnect(o: ConnectInput, out: Out): Promise<number> {
  const dir = resolve(o.dir), env = o.env ?? process.env, f = o.fetchImpl ?? fetch;
  const stop = (why: string): number => { out(why); out('Nothing was changed.'); return 1; };
  if (!/^https:\/\/|^http:\/\/(?:[a-z0-9-]+\.)*localhost(?::|$)|^http:\/\/127\.0\.0\.1(?::|$)/.test(o.origin)) return stop(`${o.origin} is not an https address, so the key could be read on its way.`);
  // 1. Which file says it. Its own name first; a file you named yourself is found in the record.
  const m = readManifest(dir), names = [...new Set([...(m?.changes ?? []).map((c) => c.path).filter((p) => /(?:^|\/)herewide-actions\.[cm]?[jt]s$/.test(p) && safeRecordedPath(dir, p) !== null), ...['', 'src/', 'lib/', 'src/lib/', 'app/'].flatMap((d) => ['ts', 'mts', 'js', 'mjs', 'cjs'].map((x) => `${d}herewide-actions.${x}`)), ...codeFiles(dir).filter((p) => /(?:^|\/)herewide-actions\.[cm]?[jt]s$/.test(p))])].filter((p) => existsSync(join(dir, p)));
  if (!names.length) return stop('No HereWide Actions file was found here. Looked for in this folder and every folder below it, but not in node_modules, tests or what a build writes (dist, build, out): a file named herewide-actions, or one that calls createActions of herewide/actions. If yours is in another project folder, run this again with --dir <that folder>. If there is none yet, start with npx herewide install --products assistants (for your customers\' own assistants) or npx herewide actions init (for what your app already does)');
  const file = names[0]!, code = readFileSync(join(dir, file), 'latin1'), next = connected(code); // byte for byte, whatever it is written in
  if (next === 'unclear') return stop(`${file} does not say in one plain place whether your actions run on their own (standalone: more than once, from a variable, or options from another file). Set HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY first. Take it out yourself where you mean it, only once both are set, then run: npx herewide actions check`);
  // 2. Where your secrets are, and that nobody commits them.
  let framework = false; try { framework = !!(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies?.next; } catch { /* no package.json: .env */ }
  // Byte for byte, as in `actions key`: what is added below is appended as plain bytes, and a file read in its own encoding (UTF-16 from Windows
  // PowerShell) did not show them the next time, so every run wrote both keys again (the twenty-fifth reader).
  const secrets = framework ? '.env.local' : '.env', at = join(dir, secrets), now = existsSync(at) ? readFileSync(at, 'latin1') : '';
  const no = couldBeCommitted(dir, secrets); if (no) return stop(no);
  // The files your server reads here, the strongest first.
  const files = (framework ? ['.env.development.local', '.env.local', '.env.development', '.env'] : ['.env']).flatMap((f) => { try { return [readFileSync(join(dir, f), 'latin1')]; } catch { return []; } });
  const has = (n: string): string | null => files.map((t) => setting(t, n)).find((v) => v !== null) ?? (env[n]?.trim() || null);
  // What is saved here is what your server will use: it has to be what is checked and signed in to now, or the key would go somewhere else than you were told.
  const origin = (u: string): string => { try { return new URL(u).origin; } catch { return u; } }, other = has('HEREWIDE_PROJECT_KEY');
  // HEREWIDE_API_URL goes before HEREWIDE_ORIGIN there, and what the code itself says before both.
  const its = options(code), inCode = (name: string): string | undefined => [...code.matchAll(new RegExp(`\\b${name}\\s*:\\s*(['"\`])([^'"\`$]*)\\1`, 'g'))].find((x) => its?.own(x.index) && its.bare[x.index] === name[0])?.[2]; // createActions' own, not one of your API's address
  // The strongest of these settings is the one that counts, in the files and, where it is set there, in this terminal.
  const strongest = (n: string): string | null => files.map((t) => setting(t, n)).find((v) => v !== null) ?? null, used = (of: (n: string) => string | null | undefined) => ['HEREWIDE_API_URL', 'HEREWIDE_ORIGIN'].map((n) => [n, of(n)] as const).find(([, v]) => v);
  for (const [name, is] of [used(strongest), used((n) => env[n]?.trim()), [`baseUrl in ${file}`, inCode('baseUrl')] as const].filter((x) => x !== undefined))
    if (is && origin(is) !== origin(o.origin)) return stop(`${name} is ${origin(is)} here, and this run is for ${origin(o.origin)}. Run it again with --origin ${origin(is)}, or take that setting out first.`);
  const coded = inCode('projectKey'); if ((o.projectKey && other && other !== o.projectKey) || (coded && coded !== (o.projectKey ?? other ?? coded))) return stop(`There is another website's HEREWIDE_PROJECT_KEY here${coded ? `, or in ${file},` : ''} than the one this run is for. Take it out first, or leave --project-key away.`);
  if (o.dryRun) { out(`Would sign in to ${o.origin}, ask for a server key, write HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY to ${secrets}${next === null ? '' : ` and take standalone: true out of ${file}`}. Nothing is written in a dry run.`); return 0; }
  // 3. The website and its server key: what is set already, or the owner's own hands in the browser.
  let projectKey = o.projectKey ?? has('HEREWIDE_PROJECT_KEY'), apiKey = has('HEREWIDE_API_KEY'), page: string | null = null;
  if (!projectKey || !apiKey) {
    const signed = await (o.signIn ?? (() => signInForProjectKey({ origin: o.origin, label: 'HereWide Actions', out, fetchImpl: f, ...(o.open ? { open: o.open } : {}) })))(); if (!signed) return 1;
    if ((projectKey && projectKey !== signed.projectKey) || (coded && coded !== signed.projectKey)) return stop(`HEREWIDE_PROJECT_KEY here is another website's than the one you chose (${signed.projectName}). Choose the same one, or take the setting out first.`);
    projectKey = signed.projectKey;
    const where = /^(https?:\/\/[^/]+)\/org\/([A-Za-z0-9_-]+)\/projects\/([A-Za-z0-9_-]+)/.exec(signed.pageUrl ?? ''); if (where) page = `${where[1]}/org/${where[2]}/developers?project=${where[3]}&scope=${CONNECT_SCOPES.join(',')}#h-keys`;
  }
  if (!PROJECT_KEY.test(projectKey)) return stop('HEREWIDE_PROJECT_KEY is not a project key (pk_…).');
  if (!apiKey) {
    const url = page ?? `${o.origin}/developers`;
    out(''); out('Your server needs a key of its own. The right boxes are ticked: choose "Create key" and copy it.'); if (!(o.secret && o.open?.(url))) out(`  ${url}`);
    if (!o.secret) { out(`Then put it in ${secrets} yourself, as HEREWIDE_API_KEY=…, and run this again. Never paste it into a chat.`); out('Nothing was changed.'); return 1; }
    apiKey = (await o.secret('Paste the key here (it is not shown): ')).trim();
  }
  if (!API_KEY.test(apiKey)) return stop('That is not a server key: it starts with afk_ and is shown once, when it is made.');
  const wrong = await tryKey(o.origin, projectKey, apiKey, f); if (wrong) return stop(wrong);
  // 4. The settings, then the file: a server that starts in between has what it needs.
  const add = [...(setting(now, 'HEREWIDE_PROJECT_KEY') ? [] : [`HEREWIDE_PROJECT_KEY=${projectKey}`]), ...(setting(now, 'HEREWIDE_API_KEY') ? [] : [`HEREWIDE_API_KEY=${apiKey}`]), ...(o.origin === PRODUCTION_ORIGIN || setting(now, 'HEREWIDE_ORIGIN') ? [] : [`HEREWIDE_ORIGIN=${o.origin}`])];
  if (add.length) { const ended = !now || now.endsWith('\n'); appendFileSync(at, `${ended ? '' : '\n'}${noteOver(SETTINGS_NOTE, existsSync(at) ? now : null)}\n${add.join('\n')}\n`, { mode: 0o600 }); }
  if (next !== null) {
    writeFileSync(join(dir, file), next, 'latin1');
    // The record: this is HereWide's own change, so a removal stays exact; and what it puts back for another part is connected too, never quietly on its own again.
    if (m) { for (const c of m.changes.filter((x) => x.path === file)) { // The record of the actions is of the file without what giving your customers to them put in (writeRecorded).
      for (const as of c.product === 'actions' ? [stripCustomers, (t: string) => t] : [(t: string) => t]) if (isAsLeft(Buffer.from(as(code), 'latin1'), c)) { const b = Buffer.from(as(next), 'latin1'); c.after = sha256(b); c.afterLf = sha256(lf(b)); break; } if (c.before) { const was = connected(Buffer.from(c.before, 'base64').toString('latin1')); if (was !== null && was !== 'unclear') c.before = Buffer.from(was, 'latin1').toString('base64'); } } writeManifest(dir, m); }
  }
  out('');
  out('Connected. What assistants do here is in HereWide from the next start of your website: AI results, and the rules under AI agent rules.');
  out(`  ${secrets.padEnd(28)} ${add.length ? `${add.map((l) => l.slice(0, l.indexOf('='))).join(', ')} (not shown here)` : 'had everything already'}`);
  out(`  ${file.padEnd(28)} ${next === null ? 'was connected already' : 'no longer runs on its own'}`);
  out(''); out(startsAnyway(next ?? code) ? 'When it goes live, set the same settings on your server. Without both of them the actions are off there, and your log says so; your website works as before.'
    : `Set the same settings on your server before you release it: ${file} is from an earlier version of HereWide or your own, and with it your website does not start without both. Where HereWide wrote it, npx herewide actions init brings it up to date first, so that only the actions are off then.`);
  out(nextLine({ command: `npx herewide actions check${dirArg(o.dir)}`, why: 'after starting your website again' }));
  return 0;
}
