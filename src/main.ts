#!/usr/bin/env node
/**
 * HereWide developer CLI.
 *
 *   herewide verify --issuer <url> [--redirect-uri <url>]
 *   herewide supabase --issuer <url> --client-id <id> [--schema public,app] [--supabase-auth-issuer <url>] [--check-only]
 *   herewide add order-status|returns|booking-change|subscription|account-area [--dir .] [--site-url <url>]  (Next.js App Router)
 *   herewide add --check [--dir .] [--site-url <url>]  (read-only readiness report)
 *   herewide install [--list] [--project-key pk_…, or sign in through the browser] [--products measurement,forms,errors,commerce,mcp] [--site-url <url>] [--dry-run] [--no-verify] [--wait]  (any website: detects the architecture, records every change)
 *   herewide remove [--products <list>] [--dry-run]  (reverses exactly what install recorded; also: herewide install --remove)
 *   herewide doctor [--project-key pk_…] [--site-url <url>] [--origin <url>]  (read-only install check)
 *   herewide status [--site-url <url>] [--url <running actions>] [--json]  (read-only: installed, configured, reachable, seen working, and one next step)
 *   herewide add commerce [--sample] [--verify [--wait-seconds N]] [--site-url <url>] [--project <id>]  (AI commerce, sandbox; --sample writes a working sample catalogue, --verify ends with a sandbox purchase)
 *   herewide add skill [--assistant claude|codex|cursor|gemini|all] [--dir .] [--remove] [--dry-run]  (instructions for coding assistants: .claude/skills, .agents/skills, AGENTS.md, .cursor/rules, GEMINI.md)
 *   herewide doctor --commerce [--wait-seconds N]  (checks and one sandbox purchase; waits for the site)
 *   herewide init --framework next|express --issuer <url> --client-id <id> --redirect-uri <url> [--scopes "openid profile email"] [--dir .] [--force] [--scaffold] [--starter-session]  (--scaffold and --starter-session: Next.js only)
 *
 * From source: `npx tsx packages/cli/src/main.ts …`. Customers run `npx herewide`.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { checkReadiness } from './add-check';
import { isEntryPoint } from './entry';
import { SupabaseConfigError, supabaseAudienceSql, supabaseSelfCheckSql } from '../vendor/sdk-server/index';
import { ACCOUNT_PATH, FEATURES, FILL_IN, WEBHOOK_PATH, isFeature, planAdd } from './add';
import { generate, type Framework, type GeneratedFile } from './generate';
import { checkRedirectUri, dirArg, failed, HELP_LINE, HELP_URL, nextLine, shellArg, verifyIssuer, type Check, type Report } from './verify';
import { doctorNext, projectKeyHere, status, websiteChecks } from './status';
import { NO_KEY, waitForNewEvent } from './install';
import { PROPOSAL_FILE, startsAnyway } from './discover-plan';
import { settingsLeft } from './by-hand';
import { parseProducts, setup } from './setup';
import { serveMcp } from './mcp';
import { importCrawlerLog } from './crawlers';
import { originArg, PREVIEW, resolveOrigin, setting, VERSION } from './origin';
import { canOpenBrowser, openBrowser } from './browser';
import { addMcp } from './mcp-install';
import { addCommerce } from './commerce';
import { doctorCommerce, doctorCommerceWait } from './commerce-doctor';
import { connectCommerce, disconnectCommerce } from './commerce-onboard';
import { addBuyer } from './buyer';
import { addSkill, type Assistant } from './skill';
import { installSite, removeSite, describeSite, nextStep } from './site-install';
import { parseProductList, productLines } from './products';
import { MANIFEST_FILE, readManifest, recordedProducts, stampVersions } from './manifest';
import { cspEdits, cspFindings } from './csp';
import { notOnNpm, NPM_NOT_ASKED, onNpm } from './registry';
import { actionsCheck, actionsInit, actionsRemove, codeFiles, actionsTry, frameworkNotRead, hasRecordedActions } from './actions-cli';
import { actionsConnect, connected as withoutStandalone } from './actions-connect';
import { isSet } from './assistant-access';
import { actionsKey, assistantsInstall, assistantsLine, assistantsRemove } from './assistants-cli';
import { siteCode } from './assistant-login';
import { blankComments } from './discover-actions';
import { sqlStoreSchema, supabaseStoreSchema } from './actions/index';
import { actionsServe } from './actions-serve';

const MARK: Record<Check['level'], string> = { pass: 'ok  ', fail: 'FAIL', warn: 'warn', info: 'info' };

export function print(checks: Check[], out: (line: string) => void = console.log): void {
  for (const c of checks) out(`${MARK[c.level]}  ${c.message}`);
}

/** Writes generated files under dir. Refuses to overwrite anything unless force is set, and never writes outside dir. */
export function writeFiles(dir: string, files: GeneratedFile[], force = false): string[] {
  const root = resolve(dir);
  const targets = files.map((f) => ({ f, path: resolve(root, f.path) }));
  for (const { path } of targets) {
    if (relative(root, path).startsWith('..')) throw new Error(`Refusing to write outside ${root}: ${path}`);
    if (existsSync(path) && !force) throw new Error(`${relative(root, path)} already exists. Re-run with --force to overwrite.`);
  }
  for (const { f, path } of targets) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.content);
  }
  return targets.map(({ path }) => relative(root, path));
}

/** Every option the command takes. */
const OPTIONS = {
  port: { type: 'string' },
  issuer: { type: 'string' },
  'redirect-uri': { type: 'string' },
  'client-id': { type: 'string' },
  framework: { type: 'string' },
  scopes: { type: 'string' },
  dir: { type: 'string', default: '.' },
  force: { type: 'boolean', default: false },
  'starter-session': { type: 'boolean', default: false },
  scaffold: { type: 'boolean', default: false },
  schema: { type: 'string' },
  'supabase-auth-issuer': { type: 'string' },
  'check-only': { type: 'boolean', default: false },
  'site-url': { type: 'string' },
  customer: { type: 'boolean' },
  'no-customer': { type: 'boolean', default: false },
  url: { type: 'string' },
  check: { type: 'boolean', default: false },
  'project-key': { type: 'string' },
  package: { type: 'string' },
  wait: { type: 'boolean', default: false },
  'wait-seconds': { type: 'string' },
  origin: { type: 'string' },
  consent: { type: 'string' },
  'allow-csp': { type: 'boolean' },
  remove: { type: 'boolean', default: false },
  for: { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  'source-id': { type: 'string' },
  'site-version': { type: 'string' },
  'no-ip': { type: 'boolean', default: false },
  products: { type: 'string' },
  offer: { type: 'string' },
  commerce: { type: 'boolean', default: false },
  adapter: { type: 'string' },
  slug: { type: 'string' },
  merchant: { type: 'string' },
  'store-url': { type: 'string' },
  authority: { type: 'string' },
  country: { type: 'string' },
  'platform-profile': { type: 'string' },
  project: { type: 'string' },
  offline: { type: 'boolean', default: false },
  'keep-shop': { type: 'boolean', default: false },
  'rotate-secret': { type: 'boolean', default: false },
  disconnect: { type: 'boolean', default: false },
  sample: { type: 'boolean', default: false },
  verify: { type: 'boolean', default: false },
  'no-browser': { type: 'boolean', default: false },
  list: { type: 'boolean', default: false },
  'no-verify': { type: 'boolean', default: false },
  assistant: { type: 'string' },
  verbose: { type: 'boolean', default: false },
  'force-site': { type: 'boolean', default: false },
  'include-private-pages': { type: 'boolean', default: false },
  from: { type: 'string' },
  print: { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
} as const;
const COMMANDS = ['install', 'doctor', 'status', 'remove', 'uninstall', 'setup', 'add', 'login', 'crawlers', 'actions', 'mcp', 'verify', 'supabase', 'init'];
/** The commands that answer in JSON with --json. */
const IN_JSON = ['status', 'actions check', 'actions try', 'install'];
const JSON_WORKS_WITH = '--json works with: status, actions check, actions try, and install --products assistants. Nothing was changed.';

/** The nearest known word to one that was mistyped, or null when nothing is near. */
export function nearest(typed: string, known: readonly string[]): string | null {
  const plain = (x: string) => x.toLowerCase().replace(/[-_]/g, '');
  const distance = (a: string, b: string): number => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const now = [i]; for (let j = 1; j <= b.length; j++) now[j] = Math.min(row[j]! + 1, now[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)); row = now; }
    return row[b.length]!;
  };
  const best = known.map((k) => ({ k, d: distance(plain(typed), plain(k)) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(1, Math.floor(plain(typed).length / 4)) ? best.k : null;
}
const didYouMean = (word: string | null, before = ''): string => (word ? ` Did you mean ${before}${word}?` : '');

/**
 * Connecting without a browser, in words: the settings first, then the one line of the actions file, because without that line and without the settings the
 * actions are off, or, with a file that is not of this version, the server does not start. own: the actions are in a file that `actions connect` does not look for,
 * or that does not say in one plain place whether they run on their own.
 */
function connectByHand(dir: string): { file: string | null; own: boolean; lines: string[] } {
  const files = codeFiles(dir), theirs = files.find((f) => /(?:^|\/)herewide-actions\.[cm]?[jt]s$/.test(f)), file = theirs ?? files[0] ?? null;
  if (!file) return { file, own: false, lines: [] };
  const code = readFileSync(join(dir, file), 'latin1'), next = withoutStandalone(code), unclear = next === 'unclear', alone = next !== null && (!unclear || /\bstandalone\b/.test(blankComments(code)));
  // Without the settings: a file of this version turns the actions off, any other stops the server.
  const safe = startsAnyway(code), stops = safe ? 'the actions are off' : 'your server does not start';
  const own = !theirs || unclear, secrets = Object.keys(siteCode(dir).deps).includes('next') ? '.env.local' : '.env';
  const lines = [`Take HEREWIDE_ORIGIN, HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY from the owner's herewide.env (HereWide gives it to them) and set all three where your server reads its settings (${secrets}, never committed; on the server itself when it is live).`];
  if (unclear && !alone) lines.push(`The options of createActions in ${file} come from somewhere else. If "standalone" is true among them, nothing is sent to HereWide. Change that only after the settings are set: once it is not true, ${stops} until HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set.`);
  else if (unclear) lines.push(`${file} says "standalone" in a way this command does not change by itself. While it comes out as true, nothing is sent to HereWide. Change it only after the settings are set: once it is not true, ${stops} until HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set.`);
  else if (own) lines.push(alone ? `Only then take "standalone: true" out of ${file}. Without that line ${stops} until HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set.` : `${file} has no "standalone: true", so there is no line to change: your actions are connected once those settings are set, and without them ${stops}.`);
  else lines.push(alone ? `Then run this command again: with the settings there it needs no browser, and takes "standalone: true" out of ${file} itself. By hand, take that line out only after the settings are set: without it ${stops} until HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set.` : `${file} has no "standalone: true", so there is no line to change: ${stops} until HEREWIDE_PROJECT_KEY and HEREWIDE_API_KEY are set.`);
  return { file, own, lines };
}

/** What a mistyped option is told, in place of Node's own words about positional arguments. null: another kind of error. */
function optionProblem(error: unknown): string[] | null {
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string' || !code.startsWith('ERR_PARSE_ARGS')) return null;
  const said = (error as Error).message, name = /'(?:-\w, )?(--?[^\s'=]+)/.exec(said)?.[1] ?? '';
  const type = (OPTIONS as Record<string, { type: string }>)[name.replace(/^-+/, '')]?.type;
  const first = code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || !type ? `Unknown option: ${name}.${didYouMean(nearest(name, Object.keys(OPTIONS)), '--')}` : type === 'boolean' ? `${name} takes no value: write it on its own.` : `${name} needs a value after it.`;
  return [first, 'Nothing was changed. Every option: npx herewide --help'];
}

/**
 * Runs one command. After a failure the last lines say where help is and, where the command says one, what to do next ("Next: …" stays the last line).
 * With --json: one JSON object and nothing else, whatever happens.
 */
export async function run(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const isJson = (a: string): boolean => a === '--json' || a.startsWith('--json=');
  const plain = argv.filter((a) => !isJson(a)), [command, ...rest] = plain;
  if (argv.some(isJson) && !argv.includes('--help') && !argv.includes('-h')) {
    // The step of `actions` is its first word that is no option and no option's value, wherever the options stand.
    const second = command === 'actions' ? parseArgs({ allowPositionals: true, args: rest, options: OPTIONS, strict: false }).positionals[0] : undefined;
    const name = command === 'actions' ? `actions ${second ?? ''}`.trim() : command ?? '';
    const lines: string[] = []; let report: Report | null = null, code: number;
    if (!IN_JSON.includes(name)) { code = 2; lines.push(JSON_WORKS_WITH); }
    else try { code = await dispatch([command!, '--json', ...rest], (l) => lines.push(l), (r) => { report = r; }); } catch (error) { code = 1; lines.push(error instanceof Error ? error.message : String(error)); }
    out(JSON.stringify({ command: name, ok: code === 0, exitCode: code, version: VERSION, ...(report ?? (code === 0 ? {} : { error: lines.filter(Boolean).join('\n') })), ...(code === 0 ? {} : { help: HELP_URL }) }, null, 2));
    return code;
  }
  let held: string | null = null;
  const release = (): void => { if (held !== null) { const l = held; held = null; out(l); } };
  let code: number;
  try { code = await dispatch(plain, (l) => { release(); if (/^Next: \S/.test(l)) held = l; else out(l); }); } catch (error) { release(); throw error; }
  if (code !== 0) out(HELP_LINE);
  release();
  return code;
}

async function dispatch(argv: string[], out: (line: string) => void, report?: (r: Report) => void): Promise<number> {
  const [command, ...rest] = argv;
  // `herewide <command> --help` prints the usage instead of failing on an unknown option.
  if (command === '--version' || command === '-v') { out(`herewide ${VERSION}`); return 0; }
  if (command === '--help' || command === '-h' || rest.includes('--help') || rest.includes('-h')) { usage(out); return 0; }
  if (command !== undefined && !COMMANDS.includes(command)) {
    out(`Unknown command: ${command}.${didYouMean(nearest(command, COMMANDS))}`);
    out('Nothing was changed. Every command: npx herewide --help');
    return 2;
  }
  let parsed;
  try { parsed = parseArgs({ allowPositionals: true, args: rest, options: OPTIONS, strict: true }); } catch (error) {
    const said = optionProblem(error);
    if (!said) throw error;
    for (const l of said) out(l);
    return 1;
  }
  const { values, positionals } = parsed;
  // Opens the approval page and the control centre unless --no-browser (CI, SSH and display-less machines never open one).
  const open = values['no-browser'] ? undefined : (url: string) => openBrowser(url);
  if (command === 'verify') {
    if (!values.issuer) return usage(out);
    const checks = [...(await verifyIssuer(values.issuer)), ...(values['redirect-uri'] ? checkRedirectUri(values['redirect-uri']) : [])];
    print(checks, out);
    return failed(checks) ? 1 : 0;
  }
  if (command === 'supabase') {
    // Prints the SQL that pins a Supabase project to this one HereWide client (fail closed), or only its self-check.
    const issuer = values.issuer ?? process.env.ACTFOR_ISSUER;
    const clientId = values['client-id'] ?? process.env.ACTFOR_CLIENT_ID;
    if (!issuer || !clientId) {
      out('Missing: --issuer and --client-id (or ACTFOR_ISSUER and ACTFOR_CLIENT_ID).');
      return usage(out);
    }
    const options = { issuer, clientId, schemas: values.schema?.split(',').map((x) => x.trim()).filter(Boolean), supabaseAuthIssuer: values['supabase-auth-issuer'] };
    try {
      out(values['check-only'] ? supabaseSelfCheckSql(options) : supabaseAudienceSql(options));
    } catch (error) {
      if (!(error instanceof SupabaseConfigError)) throw error;
      out(error.message);
      return 1;
    }
    return 0;
  }
  if (command === 'mcp') return serveMcp();
  if (command === 'status') {
    const origin = resolveOrigin(values.origin);
    if (!/^https?:\/\//.test(origin) || !URL.canParse(origin)) { out('--origin is the HereWide web origin, for example https://herewide.com (or set HEREWIDE_ORIGIN).'); return 2; }
    if (values['site-url'] !== undefined && !/^https?:\/\//.test(values['site-url'])) { out('--site-url is your site\'s address, for example https://shop.example or http://localhost:3000.'); return 2; }
    return status({ dir: values.dir!, origin, siteUrl: values['site-url'], projectKey: values['project-key'], apiKey: setting('API_KEY'), url: values.url, ...(report ? { report } : {}) }, out);
  }
  if (command === 'actions' && positionals[0] === 'init') {
    const code = await actionsInit({ dir: values.dir!, from: values.from, dryRun: values['dry-run'], verbose: values.verbose, force: values.force }, out);
    if (code !== 0) return code;
    if (!values['dry-run'] && hasRecordedActions(values.dir!)) stampVersions(values.dir!, VERSION, ['actions']);
    // The same website may have customers who sign in: their own assistants are the next thing to offer the owner.
    const customers = assistantsLine(values.dir!);
    if (customers) { out(''); out(customers); }
    return 0;
  }
  if (command === 'actions' && positionals[0] === 'try') return actionsTry(positionals[1], out, fetch, { dir: values.dir!, siteUrl: values['site-url'], verbose: values.verbose, projectKey: values['project-key'], origin: resolveOrigin(values.origin), ...(values['no-customer'] ? { customer: false } : values.customer ? { customer: true } : {}), somebody: !values.json && somebodyThere(), ...(report ? { report } : {}), show: (url) => {
    // Beside the JSON, never in it: the address a person has to open.
    if (values.json) console.error(`A person must open this address, sign in to the website as a test customer and press Allow (three minutes): ${url}`);
    if (!process.env.HEREWIDE_NO_BROWSER && somebodyThere()) openBrowser(url);
  } });
  if (command === 'actions' && positionals[0] === 'check') return actionsCheck({ dir: values.dir!, verbose: values.verbose, url: values.url, ...(report ? { report } : {}) }, out);
  if (command === 'actions' && positionals[0] === 'serve') return actionsServe({ dir: values.dir!, port: values.port === undefined ? undefined : Number(values.port) }, out);
  if (command === 'actions' && positionals[0] === 'remove') {
    const code = await actionsRemove({ dir: values.dir!, dryRun: values['dry-run'] }, out);
    out(removeNext(values, code, 'npx herewide actions remove'));
    return code;
  }
  if (command === 'actions' && positionals[0] === 'connect') {
    const dir = resolve(values.dir!), by = connectByHand(dir), set = (n: string): boolean => !!process.env[n]?.trim() || isSet(dir, n);
    const again = `npx herewide actions connect${dirArg(values.dir)}${originArg(resolveOrigin(values.origin))}`;
    // Actions in a file of another name: connect changes only its own, and says what is true of this one.
    if (by.own) {
      out(`Your actions are written in ${by.file}, in a way of your own that this command does not change. Nothing was changed. By hand:`);
      for (const l of by.lines) out(l);
      out(nextLine({ command: `npx herewide actions check${dirArg(values.dir)} --url <address of your running website>`, why: 'once the settings are set and your server has started again' }));
      return 1;
    }
    const alone = !(open && canOpenBrowser() && somebodyThere()) && !(set('HEREWIDE_API_KEY') && (values['project-key'] || set('HEREWIDE_PROJECT_KEY')));
    if (alone && by.file) {
      out('This needs a person: they sign in to HereWide in a browser and make a server key. Here no browser can be opened, or nobody is at the terminal. Two ways forward:');
      out(`  1. Where there is a browser: the owner runs, in this folder at their own terminal: ${again}`);
      out('  2. Without a browser here:');
      for (const l of by.lines) out(`     ${l}`);
      out('');
    }
    const code = await actionsConnect({ dir: values.dir!, origin: resolveOrigin(values.origin), dryRun: values['dry-run'], ...(values['project-key'] ? { projectKey: values['project-key'] } : {}), ...(open ? { open } : {}), ...(somebodyThere() ? { secret: askHidden } : {}) }, out);
    if (alone && by.file) out(nextLine({ command: again, why: 'at a terminal with a browser, or here once the three settings are set', person: true }));
    return code;
  }
  if (command === 'actions' && positionals[0] === 'key') return actionsKey({ dir: values.dir!, print: values.print }, out);
  if (command === 'actions' && positionals[0] === 'schema') { out((Object.keys(siteCode(resolve(values.dir!)).deps).some((d) => d.startsWith('@supabase/')) ? supabaseStoreSchema() : sqlStoreSchema()).trimEnd()); return 0; }
  if (command === 'actions') {
    const steps = ['init', 'check', 'try', 'serve', 'connect', 'key', 'schema', 'remove'];
    if (positionals[0]) out(`Unknown command: actions ${positionals[0]}.${didYouMean(nearest(positionals[0], steps), 'actions ')}`);
    out('Usage: herewide actions init [--from openapi.json or its address] [--dir .] [--dry-run [--verbose]] [--force]   |   herewide actions serve [--port 4100]   |   herewide actions check [--verbose] [--url <address of your running actions>] [--json]   |   herewide actions try <address of your actions> [--customer|--no-customer] [--site-url <a page>] [--verbose] [--json]   |   herewide actions connect [--dry-run] [--no-browser]   |   herewide actions key [--print]   |   herewide actions schema   |   herewide actions remove [--dry-run]');
    return 2;
  }
  let byHandSaid: number | null = null;
  // `herewide remove` takes out what `actions init` recorded too (it is in the same record, under its own name).
  if ((command === 'remove' || command === 'uninstall' || (command === 'install' && values.remove)) && !values.products && hasRecordedActions(values.dir!)) {
    const code = await actionsRemove({ dir: values.dir!, dryRun: values['dry-run'] }, out);
    // Taken out, and code of the developer's own still needs the package: the rest is taken out all the same.
    if (code !== 0 && hasRecordedActions(values.dir!)) { out(removeNext(values, code)); return code; }
    let rest = null;
    try { rest = readManifest(values.dir!); } catch { rest = null; }
    if (!rest?.products.length) { out(removeNext(values, code)); return code; } // nothing else was installed
    byHandSaid = code;
    out('');
  }
  if (command === 'crawlers') {
    if (positionals[0] !== 'import' || !positionals[1]) { out('Usage: herewide crawlers import <access-log-file> --project-key pk_… [--origin <HereWide origin>] [--source-id www] [--site-version 1.0.0] [--no-ip] [--dry-run]   (API key from HEREWIDE_API_KEY, scope activity.write)'); return 2; }
    const origin = resolveOrigin(values.origin);
    return importCrawlerLog({ file: positionals[1], projectKey: values['project-key'], apiKey: setting('API_KEY'), origin, sourceId: values['source-id'] ?? 'logs', version: values['site-version'] ?? 'import', sendIp: !values['no-ip'], dryRun: values['dry-run']! }, out);
  }
  if (command === 'install' || command === 'doctor' || command === 'setup' || command === 'remove' || command === 'uninstall') {
    const origin = resolveOrigin(values.origin);
    try {
      if (!/^https?:\/\//.test(origin)) throw new Error('x');
      new URL(origin);
    } catch {
      out('--origin is the HereWide web origin, for example https://herewide.com (or set HEREWIDE_ORIGIN).');
      return 2;
    }
    if (command === 'setup') {
      const products = parseProducts(values.products);
      if (typeof products === 'string') { out(products); return 2; }
      const r = setup(values.dir!, { projectKey: values['project-key'], origin, products, remove: values.remove!, dryRun: values['dry-run'] });
      for (const l of r.lines) out(l);
      return r.code;
    }
    if (command === 'doctor' && values.commerce) {
      const input = { dir: values.dir!, origin, merchant: values.merchant ?? values.slug, siteUrl: values['site-url'], storeUrl: values['store-url'], country: values.country, platformProfile: values['platform-profile'] };
      if (values['wait-seconds'] !== undefined) return doctorCommerceWait(input, Number(values['wait-seconds']) || 0, out);
      const r = await doctorCommerce(input);
      for (const l of r.lines) out(l);
      return r.code;
    }
    if (command === 'doctor') {
      const here = projectKeyHere(values.dir!, values['project-key'], origin);
      let checks = await websiteChecks({ dir: values.dir!, origin, siteUrl: values['site-url'], apiKey: setting('API_KEY'), files: readManifest(values.dir!)?.changes.map((c) => c.path) }, here);
      const actionsHere = existsSync(join(values.dir!, PROPOSAL_FILE)) || codeFiles(values.dir!).length > 0;
      // Assistants for the site's customers need no HereWide account: a project with only those has nothing to say about a key, and its own check to run.
      const keyless = checks.findIndex((x) => x.message === NO_KEY);
      if (keyless >= 0 && !values.wait && actionsHere) {
        checks.splice(keyless, 1); const said = checks.filter((x) => x.level === 'fail');
        print(said, out); out('Visits are not measured here (npx herewide install adds that). What AI agents may do on this website:'); out('');
        const code = await actionsCheck({ dir: values.dir!, ...(values.url ? { url: values.url } : {}) }, out);
        return said.length ? 1 : code;
      }
      // A key that is there for the actions does not say that the website line was ever added: its absence is said, and is no fault. The actions are checked too.
      const line = checks.some((c) => c.level === 'pass' && / serves the script$|: the HereWide script is installed$/.test(c.message));
      if (here.found && here.key && !values.wait && actionsHere && !line && !readManifest(values.dir!)?.products.some((p) => p !== 'assistants')) {
        checks = checks.map((c) => (/no HereWide script found|does not include the script yet/.test(c.message) ? { ...c, level: 'info' as const, message: `${/does not include/.test(c.message) ? values['site-url'] : c.message.split(':')[0]} does not have the website line: visits are not measured there (npx herewide install adds it)` } : c));
        print(checks, out);
        if (!failed(checks)) { out(''); out('What AI agents may do on this website:'); out(''); return actionsCheck({ dir: values.dir!, ...(values.url ? { url: values.url } : {}) }, out); }
      } else print(checks.map((c) => (c.message === NO_KEY ? { ...c, message: `${NO_KEY}, or set HEREWIDE_PROJECT_KEY in the environment or in herewide.env (looked there, in .env.local and in .env)` } : c)), out);
      const next = (list = checks): string => nextLine(doctorNext(list, { dir: values.dir!, origin, siteUrl: values['site-url'], recorded: !!readManifest(values.dir!)?.products.length, hasApiKey: !!setting('API_KEY'), projectKey: values['project-key'], products: readManifest(values.dir!)?.products }) ?? { command: null, why: 'your website is connected.' });
      if (!values.wait) { out(''); out(next()); return failed(checks) ? 1 : 0; }
      const apiKey = setting('API_KEY');
      const projectKey = here.key;
      if (!apiKey || !projectKey) { out('--wait needs the project key (--project-key, or HEREWIDE_PROJECT_KEY in the environment or herewide.env) and HEREWIDE_API_KEY (a server key for this project) to watch for your event.'); out(nextLine({ command: 'npx herewide doctor --project-key pk_… --wait', why: 'with HEREWIDE_API_KEY set in the environment' })); return 1; }
      const seconds = Number(values['wait-seconds'] ?? 120);
      out(''); out(`Waiting up to ${Math.min(Math.max(Number.isFinite(seconds) ? seconds : 120, 5), 600)} s for a NEW event: open a page of your site or call a tool now…`);
      const w = await waitForNewEvent({ origin, projectKey, apiKey, seconds: Number.isFinite(seconds) ? seconds : 120 });
      if (w.arrived) { out(`PASS  Your event arrived (${w.product}) after ${w.afterSeconds} s. Installation confirmed.`); out(failed(checks) ? next() : nextLine({ command: null, why: 'your website is connected.' })); return failed(checks) ? 1 : 0; }
      out(w.error ? `FAIL  ${w.error}` : `FAIL  No new event in ${w.afterSeconds} s. Check that the page loads the script (doctor --site-url), that the site's domain is on the project, that consent is not blocking analytics, or that your server has HEREWIDE_API_KEY set.`);
      out(failed(checks) ? next() : nextLine({ command: `npx herewide doctor --site-url ${values['site-url'] ? shellArg(values['site-url']) : '<your site>'}${here.found ? '' : ` --project-key ${shellArg(projectKey)}`}${dirArg(values.dir)}${originArg(origin)}`, why: 'checks the live page itself' }));
      return 1;
    }
    if (values.consent !== undefined && values.consent !== 'external' && values.consent !== 'none') {
      out('--consent takes external (HereWide stays silent until your own consent tool says yes) or none (you have decided HereWide needs no link to the consent control found on this site). Leave it out to follow what the site already has.');
      return 2;
    }
    // Opening something to assistants is about nothing else, so it needs no --products.
    const products = parseProductList(values.products ?? (values.offer !== undefined ? 'assistants' : undefined), command === 'install' ? undefined : []);
    if (typeof products === 'string') { out(products); return 2; }
    if (values.json && (products.join() !== 'assistants' || values.remove || values.list)) { out(JSON_WORKS_WITH); return 2; }
    // Assistants for the site's own customers change its server code, through its actions: a step of its own, before or after the others.
    const removing = command === 'remove' || command === 'uninstall' || values.remove;
    const at = values.list ? -1 : products.indexOf('assistants');
    if (at >= 0) {
      products.splice(at, 1);
      const own = { dir: values.dir!, dryRun: values['dry-run'], show: values.verbose, ...(values.offer !== undefined ? { offer: values.offer } : {}), ...(report ? { report } : somebodyThere() ? { ask } : {}) };
      if (PREVIEW && !removing) out(`HereWide ${VERSION}, a developer preview: for trying out, not yet for a website that takes real orders.\n`);
      const code = await (removing ? assistantsRemove(own, out) : assistantsInstall(own, out));
      // Alone, or with `all`: a website whose customers do not sign in still gets everything else.
      // The actions are stamped where they are written (writeRecorded): ones already here from an earlier version were left as they are.
      if (code === 0 && !removing && !values['dry-run']) stampVersions(values.dir!, VERSION, ['assistants']);
      if (!products.length || (code !== 0 && removing)) { if (removing) out(removeNext(values, code)); return code; }
      out('');
    }
    if (removing) {
      const code = await removeSite({ dir: values.dir!, origin, products: values.products ? products : undefined, dryRun: values['dry-run']!, out, offline: values.offline, keepShop: values['keep-shop'], open, projectId: values.project, byHandSaid: byHandSaid !== null });
      const all = code || (byHandSaid ?? 0);
      out(removeNext(values, all));
      return all;
    }
    if (values.list) {
      const unread = frameworkNotRead(values.dir!);
      for (const l of unread ? [`Server: ${unread}. HereWide does not read its routes yet, but it reads an OpenAPI description of them. No website pages in this folder: for the website line, run this in the folder that has them.`] : describeSite(values.dir!)) out(l);
      out('Products (choose with --products; default: measurement):');
      for (const l of productLines(products)) out(l);
      const customers = assistantsLine(values.dir!);
      if (customers) out(customers);
      const m = readManifest(values.dir!);
      out(m ? `Installed here: ${recordedProducts(m).join(', ')} (${m.changes.length} recorded change${m.changes.length === 1 ? '' : 's'} in .herewide/install.json).` : 'Not installed here yet.');
      out(nextStep(values.dir!, origin));
      return 0;
    }
    // A person at the terminal is asked about their security policy here, once, instead of being told to run the command again
    // (a customer trial on 21 December 2026). An assistant or a script is never asked: it gets the same advice as before and must ask the owner.
    let allowCsp = values['allow-csp'];
    if (allowCsp === undefined && !values['dry-run'] && products.includes('measurement') && somebodyThere()) {
      // Only what --allow-csp can change and undo exactly; a _headers or .htaccess policy is named by the install itself, to edit by hand.
      const edits = cspEdits(resolve(values.dir!), origin);
      const left = new Set(edits.left.map((f) => `${f.file}:${f.directive}`));
      const blocked = cspFindings(resolve(values.dir!), origin).filter((f) => !left.has(`${f.file}:${f.directive}`));
      if (blocked.length && edits.writes.length) {
        out(`This site's Content-Security-Policy would block HereWide:`);
        for (const f of blocked) out(`  ${f.file}:${f.line}  add ${f.missing} to ${f.directive}`);
        allowCsp = await askYes(`Add ${new URL(origin).origin} there (only that address; remove takes it out)? [y/N] `);
      }
    }
    const record = (): string => { try { return readFileSync(join(resolve(values.dir!), MANIFEST_FILE), 'utf8'); } catch { return ''; } };
    const wasRecorded = record();
    const done = await installSite({
      dir: values.dir!, origin, projectKey: values['project-key'], products, dryRun: values['dry-run']!, out, consent: values.consent as 'external' | 'none' | undefined, allowCsp,
      siteUrl: values['site-url'], verify: !values['no-verify'], wait: values.wait, waitSeconds: values['wait-seconds'] !== undefined ? Number(values['wait-seconds']) || 120 : undefined, apiKey: setting('API_KEY'),
      offline: values.offline, adapter: values.adapter, slug: values.slug ?? values.merchant, storeUrl: values['store-url'], authority: values.authority, sample: values.sample, projectId: values.project, open,
      packageSpec: values.package ?? setting('MCP_PACKAGE'), verbose: values.verbose, forceSite: values['force-site'], includePrivate: values['include-private-pages'],
    });
    // Written now, or found up to date: either way it is this version's work. (The check at the end may fail without undoing anything.)
    if (!values['dry-run'] && (done === 0 || record() !== wasRecorded)) stampVersions(values.dir!, VERSION, (readManifest(values.dir!)?.products ?? []).filter((p) => p !== 'assistants'));
    const customers = done === 0 && at < 0 ? assistantsLine(values.dir!) : null;
    if (customers && !values.products && !values['dry-run'] && somebodyThere()) {
      out('');
      if (await askYes('Your customers sign in here. Let their own AI assistants act for them too, each only as far as that customer allows? [y/N] ')) return assistantsInstall({ dir: values.dir!, ask }, out);
    }
    if (customers) { out(''); out(customers); }
    return done;
  }
  if (command === 'add' && values.check) {
    const checks = await checkReadiness(values.dir!, values['site-url']);
    print(checks, out);
    return failed(checks) ? 1 : 0;
  }
  if (command === 'login') {
    // Command-line onboarding (RFC 8628 pattern): the owner approves one code; see commerce-onboard.ts.
    if (!values.commerce) { out('Usage: herewide login --commerce [--site-url <your site>] [--store-url <woocommerce>] [--slug <shop address>] [--project <project id>] [--origin <HereWide origin>] [--dir .]'); return 2; }
    const origin = resolveOrigin(values.origin);
    return connectCommerce({ dir: values.dir!, origin, open, projectId: values.project, slug: values.slug ?? values.merchant, siteUrl: values['site-url'], storeUrl: values['store-url'], rotateSecret: values['rotate-secret'], out });
  }
  if (command === 'add' && positionals[0] === 'skill') {
    const asked = (values.assistant ?? values.for ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const assistants = asked.includes('all') ? ['claude', 'codex', 'cursor', 'gemini'] : asked;
    const unknown = assistants.filter((x) => !['claude', 'codex', 'cursor', 'gemini'].includes(x));
    if (unknown.length) { out(`Unknown assistant: ${unknown.join(', ')}. Use claude, codex, cursor, gemini or all.`); return 2; }
    const r = addSkill({ dir: values.dir!, remove: values.remove!, dryRun: values['dry-run']!, for: assistants as Assistant[] });
    for (const l of r.lines) out(l);
    return r.code;
  }
  if (command === 'add' && positionals[0] === 'buyer') {
    // A sandbox buying agent whose limits the owner chooses on the approval page; the key goes to .env only (buyer.ts).
    const origin = resolveOrigin(values.origin);
    // The package that uses this agent is not on npm yet: said now, before an owner is asked to approve anything.
    if (!values.remove && (await onNpm('@herewide/sdk-buyer')) === false) {
      for (const l of notOnNpm('@herewide/sdk-buyer', 'add a buying agent to your project', 'Next: nothing to do yet. For selling to AI assistants, `npx herewide install --products commerce` works now.')) out(l);
      return 1;
    }
    return addBuyer({ open, dir: values.dir!, origin, projectId: values.project, remove: values.remove, out });
  }
  if (command === 'add' && positionals[0] === 'commerce' && values.disconnect) {
    const origin = resolveOrigin(values.origin);
    const slug = values.merchant ?? values.slug ?? manifestSlug(values.dir!);
    if (!slug) { out('Name the shop: --merchant <shop address>.'); return 2; }
    return disconnectCommerce({ open, origin, slug, projectId: values.project, dir: values.dir!, out });
  }
  if (command === 'add' && positionals[0] === 'commerce') {
    const origin = resolveOrigin(values.origin);
    const r = addCommerce({ dir: values.dir!, origin, adapter: values.adapter, slug: values.slug ?? values.merchant, siteUrl: values['site-url'], storeUrl: values['store-url'], authority: values.authority, remove: values.remove!, dryRun: values['dry-run']!, sample: values.sample });
    for (const l of r.lines) out(l);
    if (values.remove && r.code === 0 && !values['dry-run'] && r.merchantSlug) {
      if (values.offline || values['keep-shop']) {
        out(''); out(`The sandbox shop "${r.merchantSlug}" is still live. Disconnect it later with \`herewide add commerce --disconnect --merchant ${r.merchantSlug}\` (one owner approval), or pause it in the dashboard.`);
        return 0;
      }
      out(''); out(`Disconnecting the sandbox shop "${r.merchantSlug}" (skip with --keep-shop):`);
      return disconnectCommerce({ open, origin, slug: r.merchantSlug, projectId: values.project, dir: values.dir!, out });
    }
    if (r.code !== 0 || values.remove || values['dry-run'] || values.offline) return r.code;
    // The one step that needs the owner: one approval click, then the sandbox shop is created and its secret written to .env.
    out('');
    out('Creating the sandbox shop (skip with --offline):');
    const connected = await connectCommerce({ dir: values.dir!, origin, open, projectId: values.project, slug: values.slug ?? values.merchant, siteUrl: values['site-url'], storeUrl: values['store-url'], out, quiet: values.verify });
    if (connected !== 0 || !values.verify) return connected;
    // --verify: one command from detection to a sandbox purchase. Waits for the site to come up (mount the handler and start it meanwhile).
    const wait = Number(values['wait-seconds'] ?? 120) || 120;
    out(''); out(`Verifying with one sandbox purchase (waiting up to ${Math.min(wait, 600)} s for your site to answer; mount the handler and start the site now if you have not):`);
    return doctorCommerceWait({ dir: values.dir!, origin, merchant: values.slug ?? values.merchant, siteUrl: values['site-url'], storeUrl: values['store-url'], country: values.country, platformProfile: values['platform-profile'] }, wait, out);
  }
  if (command === 'add' && positionals[0] === 'mcp') {
    const origin = resolveOrigin(values.origin);
    const spec = values.package ?? setting('MCP_PACKAGE');
    const sdkAvailable = !values.remove && !spec && !values['dry-run'] ? ((await onNpm('@herewide/sdk-mcp')) === false ? false : undefined) : undefined;
    const r = addMcp({ sdkAvailable, dir: values.dir!, projectKey: values['project-key'], origin, remove: values.remove!, dryRun: values['dry-run']!, packageSpec: values.package ?? setting('MCP_PACKAGE') });
    for (const l of r.lines) out(l);
    if (values['dry-run'] && !values.remove && !spec) out(NPM_NOT_ASKED);
    return r.code;
  }
  if (command === 'add') return add(positionals[0], values.dir!, values['site-url'], out);
  if (command === 'init') {
    const framework = values.framework as Framework | undefined;
    const issuer = values.issuer ?? process.env.ACTFOR_ISSUER;
    const missing = [!framework || !['next', 'express'].includes(framework) ? '--framework next|express' : '', !issuer ? '--issuer (or set ACTFOR_ISSUER)' : '', !values['client-id'] ? '--client-id' : '', !values['redirect-uri'] ? '--redirect-uri' : ''].filter(Boolean);
    if (missing.length) {
      out(`Missing: ${missing.join(', ')}. Copy the issuer, client ID and redirect address from the Quick start page in the HereWide developer portal.`);
      return usage(out);
    }
    const redirect = checkRedirectUri(values['redirect-uri']!);
    if (failed(redirect)) {
      print(redirect, out);
      return 1;
    }
    let files: GeneratedFile[];
    try {
      files = generate({ framework: framework!, issuer: issuer!, clientId: values['client-id']!, redirectUri: values['redirect-uri']!, scopes: values.scopes?.split(/\s+/).filter(Boolean), starterSession: values['starter-session'], scaffold: values.scaffold });
    } catch (error) {
      out(`${(error as Error).message}`);
      return 1;
    }
    const written = writeFiles(values.dir!, files, values.force);
    for (const w of written) out(`wrote ${w.split(sep).join('/')}`);
    const redirectUrl = new URL(values['redirect-uri']!);
    out('');
    out('Next:');
    out(`  1. Put these in .env.local (Next.js) or your environment. Paste the client secret shown once when you registered the client:`);
    out(`       ACTFOR_ISSUER=${issuer}`);
    out(`       ACTFOR_CLIENT_ID=${values['client-id']}`);
    out(`       ACTFOR_CLIENT_SECRET=<paste it here>`);
    out(`       ACTFOR_REDIRECT_URI=${values['redirect-uri']}`);
    if (values.scaffold) out(`  2. npm install   then   npm run dev   and open ${redirectUrl.origin}`);
    else out(`  2. Start your app so it serves ${redirectUrl.origin}${redirectUrl.pathname}, and link a "Continue with HereWide" button to /auth/actfor.`);
    out(values['starter-session'] ? '  3. A starter session is included: after sign-in you land on /welcome. Replace it with your own accounts (see ACTFOR_INTEGRATION.md).' : '  3. Implement onSignedIn (see ACTFOR_INTEGRATION.md): until then the callback answers 501 on purpose.');
    out(`  4. Check the whole set-up any time: herewide verify --issuer ${issuer} --redirect-uri ${values['redirect-uri']}`);
    return 0;
  }
  return usage(out);
}

/** The last line of a removal. */
function removeNext(values: { dir?: string; products?: string; 'dry-run'?: boolean; offline?: boolean; 'keep-shop'?: boolean; project?: string; origin?: string }, code: number, command = 'npx herewide remove'): string {
  // Everything the person said about this removal: without it the printed command would do more than what they were shown.
  const said = command === 'npx herewide remove' ? `${values.offline ? ' --offline' : ''}${values['keep-shop'] ? ' --keep-shop' : ''}${values.project ? ` --project ${shellArg(values.project)}` : ''}${originArg(resolveOrigin(values.origin))}` : '';
  const dir = values.dir!, same = `${command}${values.products ? ` --products ${shellArg(values.products)}` : ''}${dirArg(dir)}${said}`;
  if (code !== 0) return nextLine({ command: `${same}${values['dry-run'] ? ' --dry-run' : ''}`, why: 'once what is said above is put right' });
  let left: string[] = [];
  try { const m = readManifest(dir); left = m ? recordedProducts(m) : []; } catch { /* said above */ }
  if (values['dry-run'] && left.length) return nextLine({ command: same, why: 'takes out what is listed above' });
  if (left.length) return nextLine({ command: `npx herewide status${dirArg(dir)}`, why: `still installed: ${left.join(', ')}` });
  const stay = values['dry-run'] ? [] : [PROPOSAL_FILE, '.herewide/removed'].filter((f) => existsSync(resolve(dir, f)));
  if (stay.length) return `Next: look at ${stay.join(' and ')}: ${stay.length === 1 ? 'it holds' : 'they hold'} what you changed or wrote, so no command deletes ${stay.length === 1 ? 'it' : 'them'}. Delete ${stay.length === 1 ? 'it' : 'them'} when you no longer need ${stay.length === 1 ? 'it' : 'them'}${settingsLeft(resolve(dir)).length ? ', and the HereWide settings named above, here and on your server' : ''}.`;
  return settingsLeft(resolve(dir)).length ? 'Next: delete the HereWide settings named above, here and on your server.' : nextLine({ command: null, why: values['dry-run'] ? 'nothing is recorded here.' : 'nothing HereWide recorded is left here.' });
}

/** The shop address recorded by `herewide add commerce`, if any. */
function manifestSlug(dir: string): string | null {
  try { const m = JSON.parse(readFileSync(resolve(dir, 'actfor.commerce.json'), 'utf8')) as { merchantSlug?: unknown }; return typeof m.merchantSlug === 'string' ? m.merchantSlug : null; } catch { return null; }
}

/** `herewide add <feature>`: see add.ts. Idempotent; never overwrites a file the developer has edited. */
function add(feature: string | undefined, dir: string, siteUrl: string | undefined, out: (line: string) => void): number {
  if (!isFeature(feature)) {
    const kinds = ['skill', 'mcp', 'commerce', 'buyer', ...FEATURES];
    out(feature ? `Unknown feature: add ${feature}.${didYouMean(nearest(feature, kinds), 'add ')}` : 'Unknown or missing feature.');
    out(`Choose one of: ${kinds.join(', ')}. Nothing was changed. Every command: npx herewide --help`);
    return 2;
  }
  let origin: string | null = null;
  if (siteUrl) {
    try {
      origin = new URL(siteUrl).origin;
    } catch {
      out('--site-url is not a valid address (for example https://shop.example).');
      return 2;
    }
  }
  const plan = planAdd(dir, feature);
  if (plan.refused.length) {
    for (const r of plan.refused) out(`Refusing: ${r.path}: ${r.why}.`);
    out('Nothing was written. Move or rename the file(s) above (or merge by hand), then run the command again.');
    return 1;
  }
  const root = resolve(dir);
  writeFiles(root, plan.create);
  for (const f of plan.update) writeFileSync(resolve(root, f.path), f.content);
  for (const f of plan.create) out(`wrote ${f.path}`);
  for (const f of plan.update) out(`updated ${f.path} (generated list of features)`);
  for (const f of plan.kept) out(`kept ${f} (yours: not changed)`);
  for (const f of plan.unchanged) out(`unchanged ${f}`);
  const url = `${origin ?? 'http://localhost:3000'}${feature === 'account-area' ? ACCOUNT_PATH : WEBHOOK_PATH}`;
  out('');
  if (!origin) out('The address below assumes a local dev server on http://localhost:3000. Pass --site-url <your origin> (http for localhost, https when deployed) to print yours.');
  out('Next:');
  out('  1. Install the SDK: npm install @herewide/sdk-server   (not on npm yet: until it is, the generated files cannot import it)');
  out('  2. Set these in .env.local (server-side only; never commit them):');
  out('       HEREWIDE_API_URL=<the HereWide web origin, e.g. https://herewide.com>');
  out('       HEREWIDE_API_KEY=<your organisation API key>');
  if (feature !== 'account-area') {
    out('       ACTFOR_WEBHOOK_SECRET=<the signing secret shown once when you register the endpoint>');
    out('       ACTFOR_ORG_ID=<your organisation id> (recommended: refuses deliveries addressed to anyone else)');
  }
  out('  3. In the HereWide developer dashboard: give the API key the scope interactions.manage.');
  if (feature !== 'account-area') out(`     Register this webhook endpoint for interaction.requested: ${url}`);
  out(`  4. Fill in the marked functions in: ${FILL_IN[feature].join(', ')}.`);
  if (feature === 'account-area') out(`  5. Open ${url}. It shows the signed-in customer's own requests and outcomes.`);
  else out('     Then set ready = true in the handlers file and restart the server: actions are registered at start-up.');
  return 0;
}

function usage(out: (line: string) => void): number {
  out('HereWide: one command each, and each one undoes exactly what it did.\n\n  Let AI agents use what your app already does (REST, MCP and WebMCP from one definition):\n  npx herewide actions init --dry-run   what it found, what it would offer, what needs your decision (--verbose: every line it would write)\n  npx herewide actions try <address>    after starting your app: what agents see, and what is not connected yet\n\n  Let your customers\' own AI assistants use your website, within what each customer allows:\n  npx herewide install --products assistants --dry-run   your sign-in, your customers\' pages, and what it would write\n\n  See what your website does for the business (visits, results, each release compared):\n  npx herewide install              find the site, sign in in your browser, install\n  npx herewide doctor --site-url <your site>   check that it works\n  npx herewide remove               undo exactly what install did\n\n  Let your coding assistant do it (Claude Code, Codex, Cursor, Gemini):\n  npx herewide add skill\n\n  Where does it stand, and what is next?\n  npx herewide status\n\nMore:\n  herewide install [--project-key pk_…] [--products measurement,forms,errors,commerce,mcp|all] [--site-url <your site>] [--origin <HereWide origin>] [--consent external|none] [--allow-csp] [--force-site] [--dir .] [--dry-run] [--no-verify] [--verbose] [--wait]\n  herewide install --list           what this site is and what is installed; changes nothing\n  herewide remove [--products <list>] [--dry-run] [--offline] [--keep-shop]\n  herewide doctor [--project-key pk_…] [--site-url <your site>] [--origin <HereWide origin>] [--dir .] [--wait [--wait-seconds 120]]   (the project key: from the option, else HEREWIDE_PROJECT_KEY in the environment, herewide.env, .env.local or .env; never shown)\n  herewide status [--site-url <your site>] [--url <address of your running actions>] [--project-key pk_…] [--origin <HereWide origin>] [--dir .] [--json]   (installed, configured, reachable, seen working, and the one next step; changes nothing)\n  herewide setup --project-key pk_… [--products analytics,speed,consent,monitoring,email,customers,accounts,automations,replay,surveys,flags,operations,ai] [--dir .] [--dry-run]   (or --remove)\n  herewide add skill [--assistant claude|codex|cursor|gemini|all] [--dir .] [--remove] [--dry-run]\n  herewide add mcp --project-key pk_… [--dry-run] [--dir .] [--package <path to a @herewide/sdk-mcp package file>]   (or --remove)\n  herewide add commerce [--adapter hosted|http|woocommerce] [--merchant <shop address>] [--site-url <your site>] [--store-url <woocommerce>] [--authority off|accept|require] [--origin <HereWide origin>] [--project <id>] [--offline] [--sample] [--verify [--wait-seconds N]] [--no-browser] [--dir .] [--dry-run]   (sandbox only; --remove takes out what it wrote, --keep-shop skips disconnecting the shop; --disconnect [--merchant <shop>] only disconnects)\n  herewide add order-status|returns|booking-change|subscription|account-area [--dir .] [--site-url <your site>]   (Next.js App Router: files for one customer feature; you fill in your own data. Needs @herewide/sdk-server, not on npm yet)\n  herewide add --check [--dir .] [--site-url <your site>]   (what is still missing for those features; changes nothing)\n  herewide login --commerce [--site-url <your site>] [--store-url <woocommerce>] [--slug <shop address>] [--project <id>] [--rotate-secret] [--origin <HereWide origin>]\n  herewide add buyer [--project <id>] [--origin <HereWide origin>] [--dir .]   (a SANDBOX buying agent; or --remove to revoke it)\n  herewide doctor --commerce [--merchant <shop address>] [--site-url <your site>] [--origin <HereWide origin>] [--wait-seconds N]\n  herewide crawlers import <access-log-file> --project-key pk_… [--dry-run] [--no-ip]\n  herewide actions init [--from openapi.json|http://…/openapi.json] [--dir .] [--dry-run] [--force]   (offer what your business does to AI agents: REST, MCP, WebMCP)\n  herewide actions check [--verbose] [--url <address of your running actions>] [--json]   (what would be offered, and what is missing, from the files alone; with --url, what the running server answers too)\n  herewide actions try <address of your actions> [--customer|--no-customer] [--site-url <a page>] [--verbose] [--json]   (what agents see there, one read call the way they make it, one assistant of a customer from end to end, and what is connected)\n  herewide actions serve [--port 4100]   (for an app in any language: offers what you allowed in herewide.actions.json, no code)\n  herewide actions remove [--dry-run]   (takes out exactly what actions init wrote)\n  herewide install --products assistants [--offer all|looking|<areas>] [--dir .] [--dry-run [--verbose]] [--json]   (customers let their own assistant use your website, in the areas you choose. Or: remove --products assistants)\n  herewide actions connect [--dir .] [--dry-run] [--no-browser]   (see what assistants do here in your HereWide account, and rule on it there: signs in, takes your server key without showing it, writes the settings)\n  herewide actions key   (makes HEREWIDE_GRANT_KEY, which signs those permissions, and puts it with your other secrets)\n  herewide actions schema   (the table permissions are kept in: for Supabase, or where your website may not make it itself)\n  herewide mcp                      (Model Context Protocol server on stdio, for AI assistants)\n  herewide verify --issuer <url> [--redirect-uri <url>]\n  herewide supabase --issuer <url> --client-id <id> [--schema public,app] [--supabase-auth-issuer <url>] [--check-only]\n  herewide init --framework next|express --issuer <url> --client-id <id> --redirect-uri <url> [--scopes "openid profile email"] [--dir .] [--force] [--scaffold] [--starter-session]\n  herewide --version');
  return 2;
}

const invoked = isEntryPoint(process.argv[1], import.meta.url);
if (invoked) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      console.error(HELP_LINE);
      process.exit(1);
    },
  );
}

/** Whether a person is at the terminal. An assistant or a script is never asked: it is told what to ask the owner. */
function somebodyThere(): boolean { return !!process.stdin.isTTY && !!process.stdout.isTTY && !process.env.CI; }
/** One question on the terminal. */
async function ask(question: string): Promise<string> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}
/** An answer that is not shown and not kept: the key of a server. Ctrl+C stops the command as it does everywhere. */
async function askHidden(question: string): Promise<string> {
  const { stdin, stdout } = process; stdout.write(question); stdin.setRawMode(true); stdin.setEncoding('utf8'); stdin.resume();
  return await new Promise<string>((ok) => {
    let said = '';
    const end = (): void => { stdin.off('data', on); stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); };
    const on = (chunk: string): void => {
      // eslint-disable-next-line no-control-regex -- the marks a terminal puts round pasted text begin with the escape character
      for (const ch of chunk.replace(/\x1b\[20[01]~/g, '')) {
        if (ch === '\r' || ch === '\n') { end(); ok(said); return; }
        if (ch === '\x03' || ch === '\x04') { end(); process.exit(130); }
        said = ch === '\x7f' || ch === '\b' ? said.slice(0, -1) : said + ch;
      }
    };
    stdin.on('data', on);
  });
}
/** One yes-or-no question; anything but y or yes is no. */
async function askYes(question: string): Promise<boolean> { return /^\s*y(?:es)?\s*$/i.test(await ask(question)); }
