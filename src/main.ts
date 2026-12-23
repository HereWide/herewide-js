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
 *   herewide add commerce [--sample] [--verify [--wait-seconds N]] [--site-url <url>] [--project <id>]  (AI commerce, sandbox; --sample writes a working sample catalogue, --verify ends with a sandbox purchase)
 *   herewide add skill [--assistant claude|codex|cursor|gemini|all] [--dir .] [--remove] [--dry-run]  (instructions for coding assistants: .claude/skills, .agents/skills, AGENTS.md, .cursor/rules, GEMINI.md)
 *   herewide doctor --commerce [--wait-seconds N]  (checks and one sandbox purchase; waits for the site)
 *   herewide init --framework next|express --issuer <url> --client-id <id> --redirect-uri <url> [--scopes "openid profile email"] [--dir .] [--force] [--scaffold] [--starter-session]  (--scaffold and --starter-session: Next.js only)
 *
 * From source: `npx tsx packages/cli/src/main.ts …`. Customers run `npx herewide`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { checkReadiness } from './add-check';
import { isEntryPoint } from './entry';
import { SupabaseConfigError, supabaseAudienceSql, supabaseSelfCheckSql } from '../vendor/sdk-server/index';
import { ACCOUNT_PATH, FEATURES, FILL_IN, WEBHOOK_PATH, isFeature, planAdd } from './add';
import { generate, type Framework, type GeneratedFile } from './generate';
import { checkRedirectUri, failed, verifyIssuer, type Check } from './verify';
import { doctor, waitForNewEvent } from './install';
import { parseProducts, setup } from './setup';
import { serveMcp } from './mcp';
import { importCrawlerLog } from './crawlers';
import { resolveOrigin, setting, VERSION } from './origin';
import { openBrowser } from './browser';
import { addMcp } from './mcp-install';
import { addCommerce } from './commerce';
import { doctorCommerce, doctorCommerceWait } from './commerce-doctor';
import { connectCommerce, disconnectCommerce } from './commerce-onboard';
import { addBuyer } from './buyer';
import { addSkill, type Assistant } from './skill';
import { installSite, removeSite, describeSite } from './site-install';
import { parseProductList, productLines } from './products';
import { readManifest } from './manifest';
import { cspEdits, cspFindings } from './csp';
import { notOnNpm, onNpm } from './registry';
import { actionsCheck, actionsInit, actionsRemove, actionsTry, hasRecordedActions } from './actions-cli';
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

export async function run(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  const [command, ...rest] = argv;
  // `herewide <command> --help` prints the usage instead of failing on an unknown option.
  if (command === '--version' || command === '-v') { out(`herewide ${VERSION}`); return 0; }
  if (command === '--help' || command === '-h' || rest.includes('--help') || rest.includes('-h')) { usage(out); return 0; }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    args: rest,
    options: {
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
    },
    strict: true,
  });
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
  if (command === 'actions' && positionals[0] === 'init') return actionsInit({ dir: values.dir!, from: values.from, dryRun: values['dry-run'], force: values.force }, out);
  if (command === 'actions' && positionals[0] === 'try') return actionsTry(positionals[1], out, fetch, { dir: values.dir!, siteUrl: values['site-url'], verbose: values.verbose, projectKey: values['project-key'], origin: resolveOrigin(values.origin) });
  if (command === 'actions' && positionals[0] === 'check') return actionsCheck({ dir: values.dir!, verbose: values.verbose, url: values.url }, out);
  if (command === 'actions' && positionals[0] === 'serve') return actionsServe({ dir: values.dir!, port: values.port === undefined ? undefined : Number(values.port) }, out);
  if (command === 'actions' && positionals[0] === 'remove') return actionsRemove({ dir: values.dir!, dryRun: values['dry-run'] }, out);
  if (command === 'actions') { out('Usage: herewide actions init [--from openapi.json or its address] [--dir .] [--dry-run] [--force]   |   herewide actions serve [--port 4100]   |   herewide actions check [--verbose] [--url <address of your running actions>]   |   herewide actions try <address of your actions> [--site-url <a page>] [--verbose]   |   herewide actions remove [--dry-run]'); return 2; }
  // `herewide remove` takes out what `actions init` recorded too (it is in the same record, under its own name).
  if ((command === 'remove' || command === 'uninstall' || (command === 'install' && values.remove)) && !values.products && hasRecordedActions(values.dir!)) {
    const code = await actionsRemove({ dir: values.dir!, dryRun: values['dry-run'] }, out);
    if (code !== 0) return code;
    let rest = null;
    try { rest = readManifest(values.dir!); } catch { rest = null; }
    if (!rest?.products.length) return 0; // nothing else was installed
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
      const checks = await doctor({ dir: values.dir!, projectKey: values['project-key'], origin, siteUrl: values['site-url'], apiKey: setting('API_KEY'), files: readManifest(values.dir!)?.changes.map((c) => c.path) });
      print(checks, out);
      if (!values.wait) return failed(checks) ? 1 : 0;
      const apiKey = setting('API_KEY');
      const projectKey = values['project-key'];
      if (!apiKey || !projectKey) { out('--wait needs --project-key and HEREWIDE_API_KEY (a server key for this project) to watch for your event.'); return 1; }
      const seconds = Number(values['wait-seconds'] ?? 120);
      out(''); out(`Waiting up to ${Math.min(Math.max(Number.isFinite(seconds) ? seconds : 120, 5), 600)} s for a NEW event: open a page of your site or call a tool now…`);
      const w = await waitForNewEvent({ origin, projectKey, apiKey, seconds: Number.isFinite(seconds) ? seconds : 120 });
      if (w.arrived) { out(`PASS  Your event arrived (${w.product}) after ${w.afterSeconds} s. Installation confirmed.`); return failed(checks) ? 1 : 0; }
      out(w.error ? `FAIL  ${w.error}` : `FAIL  No new event in ${w.afterSeconds} s. Check that the page loads the script (doctor --site-url), that the site's domain is on the project, that consent is not blocking analytics, or that your server has HEREWIDE_API_KEY set.`);
      return 1;
    }
    if (values.consent !== undefined && values.consent !== 'external' && values.consent !== 'none') {
      out('--consent takes external (HereWide stays silent until your own consent tool says yes) or none (you have decided HereWide needs no link to the consent control found on this site). Leave it out to follow what the site already has.');
      return 2;
    }
    const products = parseProductList(values.products, command === 'install' ? undefined : []);
    if (typeof products === 'string') { out(products); return 2; }
    if (command === 'remove' || command === 'uninstall' || values.remove) {
      return removeSite({ dir: values.dir!, origin, products: values.products ? products : undefined, dryRun: values['dry-run']!, out, offline: values.offline, keepShop: values['keep-shop'], open, projectId: values.project });
    }
    if (values.list) {
      for (const l of describeSite(values.dir!)) out(l);
      out('Products (choose with --products; default: measurement):');
      for (const l of productLines(products)) out(l);
      const m = readManifest(values.dir!);
      out(m ? `Installed here: ${m.products.join(', ')} (${m.changes.length} recorded change${m.changes.length === 1 ? '' : 's'} in .herewide/install.json).` : 'Not installed here yet.');
      out(`Next: herewide install --site-url <your site>   (opens your browser to sign in and choose the website; or add --project-key pk_…)`);
      return 0;
    }
    // A person at the terminal is asked about their security policy here, once, instead of being told to run the command again
    // (a customer trial on 21 December 2026). An assistant or a script is never asked: it gets the same advice as before and must ask the owner.
    let allowCsp = values['allow-csp'];
    if (allowCsp === undefined && !values['dry-run'] && products.includes('measurement') && process.stdin.isTTY && process.stdout.isTTY && !process.env.CI) {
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
    return installSite({
      dir: values.dir!, origin, projectKey: values['project-key'], products, dryRun: values['dry-run']!, out, consent: values.consent as 'external' | 'none' | undefined, allowCsp,
      siteUrl: values['site-url'], verify: !values['no-verify'], wait: values.wait, waitSeconds: values['wait-seconds'] !== undefined ? Number(values['wait-seconds']) || 120 : undefined, apiKey: setting('API_KEY'),
      offline: values.offline, adapter: values.adapter, slug: values.slug ?? values.merchant, storeUrl: values['store-url'], authority: values.authority, sample: values.sample, projectId: values.project, open,
      packageSpec: values.package ?? setting('MCP_PACKAGE'), verbose: values.verbose, forceSite: values['force-site'], includePrivate: values['include-private-pages'],
    });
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
    const sdkAvailable = !values.remove && !spec ? ((await onNpm('@herewide/sdk-mcp')) === false ? false : undefined) : undefined;
    const r = addMcp({ sdkAvailable, dir: values.dir!, projectKey: values['project-key'], origin, remove: values.remove!, dryRun: values['dry-run']!, packageSpec: values.package ?? setting('MCP_PACKAGE') });
    for (const l of r.lines) out(l);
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

/** The shop address recorded by `herewide add commerce`, if any. */
function manifestSlug(dir: string): string | null {
  try { const m = JSON.parse(readFileSync(resolve(dir, 'actfor.commerce.json'), 'utf8')) as { merchantSlug?: unknown }; return typeof m.merchantSlug === 'string' ? m.merchantSlug : null; } catch { return null; }
}

/** `herewide add <feature>`: see add.ts. Idempotent; never overwrites a file the developer has edited. */
function add(feature: string | undefined, dir: string, siteUrl: string | undefined, out: (line: string) => void): number {
  if (!isFeature(feature)) {
    out(`Unknown or missing feature. Choose one of: ${FEATURES.join(', ')}.`);
    return usage(out);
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
  out('HereWide: one command each, and each one undoes exactly what it did.\n\n  See what your website does for the business (visits, results, each release compared):\n  npx herewide install              find the site, sign in in your browser, install\n  npx herewide doctor --site-url <your site>   check that it works\n  npx herewide remove               undo exactly what install did\n\n  Let AI agents use what your app already does (REST, MCP and WebMCP from one definition):\n  npx herewide actions init --dry-run   what it found, what it would offer, what needs your decision\n  npx herewide actions try <address>    after starting your app: what agents see, and what is not connected yet\n\n  Let your coding assistant do it (Claude Code, Codex, Cursor, Gemini):\n  npx herewide add skill\n\nMore:\n  herewide install [--project-key pk_…] [--products measurement,forms,errors,commerce,mcp|all] [--site-url <your site>] [--origin <HereWide origin>] [--consent external|none] [--allow-csp] [--force-site] [--dir .] [--dry-run] [--no-verify] [--verbose] [--wait]\n  herewide install --list           what this site is and what is installed; changes nothing\n  herewide remove [--products <list>] [--dry-run] [--offline] [--keep-shop]\n  herewide doctor [--project-key pk_…] [--site-url <your site>] [--origin <HereWide origin>] [--dir .] [--wait [--wait-seconds 120]]\n  herewide setup --project-key pk_… [--products analytics,speed,consent,monitoring,email,customers,accounts,automations,replay,surveys,flags,operations,ai] [--dir .] [--dry-run]   (or --remove)\n  herewide add skill [--assistant claude|codex|cursor|gemini|all] [--dir .] [--remove] [--dry-run]\n  herewide add mcp --project-key pk_… [--dry-run] [--dir .] [--package <path to a @herewide/sdk-mcp package file>]   (or --remove)\n  herewide add commerce [--adapter hosted|http|woocommerce] [--merchant <shop address>] [--site-url <your site>] [--store-url <woocommerce>] [--authority off|accept|require] [--origin <HereWide origin>] [--project <id>] [--offline] [--sample] [--verify [--wait-seconds N]] [--no-browser] [--dir .] [--dry-run]   (sandbox only; --remove takes out what it wrote, --keep-shop skips disconnecting the shop; --disconnect [--merchant <shop>] only disconnects)\n  herewide login --commerce [--site-url <your site>] [--store-url <woocommerce>] [--slug <shop address>] [--project <id>] [--rotate-secret] [--origin <HereWide origin>]\n  herewide add buyer [--project <id>] [--origin <HereWide origin>] [--dir .]   (a SANDBOX buying agent; or --remove to revoke it)\n  herewide doctor --commerce [--merchant <shop address>] [--site-url <your site>] [--origin <HereWide origin>] [--wait-seconds N]\n  herewide crawlers import <access-log-file> --project-key pk_… [--dry-run] [--no-ip]\n  herewide actions init [--from openapi.json|http://…/openapi.json] [--dir .] [--dry-run] [--force]   (offer what your business does to AI agents: REST, MCP, WebMCP)\n  herewide actions check [--verbose]   (what would be offered, and what is missing, from the files alone)\n  herewide actions try <address of your actions> [--site-url <a page>] [--verbose]   (what agents see there, one read call the way they make it, and what is connected)\n  herewide actions serve [--port 4100]   (for an app in any language: offers what you allowed in herewide.actions.json, no code)\n  herewide actions remove [--dry-run]   (takes out exactly what actions init wrote)\n  herewide mcp                      (Model Context Protocol server on stdio, for AI assistants)\n  herewide verify --issuer <url> [--redirect-uri <url>]\n  herewide supabase --issuer <url> --client-id <id> [--schema public,app] [--supabase-auth-issuer <url>] [--check-only]\n  herewide init --framework next|express --issuer <url> --client-id <id> --redirect-uri <url> [--scopes "openid profile email"] [--dir .] [--force] [--scaffold] [--starter-session]\n  herewide --version');
  return 2;
}

const invoked = isEntryPoint(process.argv[1], import.meta.url);
if (invoked) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}

/** One yes-or-no question on the terminal; anything but y or yes is no. */
async function askYes(question: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^\s*y(?:es)?\s*$/i.test(await rl.question(question));
  } finally {
    rl.close();
  }
}
