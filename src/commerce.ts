import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { safeRecordedPath } from './manifest';
import { bookingAdvice, detectCommerce, describeCommerce, type Adapter, type CommerceDetection } from './commerce-detect';
import { stillUsed, usedLines } from './still-used';
import { COMMERCE_MARK, CONTRACT_BASE_PATH, SECRET_ENV, contractFile, nextRouteFile, storeFile, stubContractFile, type ModuleStyle } from './commerce-templates';
import { localDependencyWarnings, removeEnvBlock } from './commerce-onboard';

/**
 * `herewide add commerce`: gets an existing website ready to be bought from by AI assistants through HereWide Connect (sandbox only).
 *
 *   explains   what it found (framework, databases, payment providers, commerce and booking signs) and which adapter it proposes;
 *   writes     actfor.commerce.json (capabilities, adapter, whether purchasing authority is required), .env.example placeholders,
 *              and for the "own website" adapter a signed handler plus a store file with TODOs (never into a file that is not ours);
 *   removes    (--remove) only what it wrote and is still unchanged, and the shop secret block in .env; lists, with file and line, what you
 *              must delete by hand (your own mount lines, edited files); main.ts then disconnects the sandbox shop after one owner approval;
 *   never      prints or writes a secret, edits your application code, or touches your payment provider.
 */
export const MANIFEST = 'actfor.commerce.json';
const ENV_START = '# actfor-commerce:start';
const ENV_END = '# actfor-commerce:end';
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

export interface CommerceInput { dir: string; origin: string; adapter?: string; slug?: string; siteUrl?: string; storeUrl?: string; authority?: string; remove: boolean; dryRun: boolean; /** Write a working in-memory SAMPLE catalogue instead of TODOs, to prove the path before mapping real data. */ sample?: boolean }
export interface CommerceResult { code: number; lines: string[]; /** --remove: the shop address the removed manifest named (for the remote disconnect). */ merchantSlug?: string | null }

interface Manifest {
  generatedBy: string; version: 1; status: 'sandbox'; adapter: Adapter; origin: string; merchantSlug: string | null; siteUrl: string | null; storeUrl: string | null;
  framework: string; capabilities: string[]; purchasingAuthority: { required: boolean }; contract: { basePath: string; secretEnv: string } | null;
  bookings: { detected: boolean; signs?: string[]; datedBookingsOverUcp?: string; docs: string } | null; files: Record<string, string>; [k: string]: unknown;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const CAPS: Record<Adapter, string[]> = {
  hosted: ['checkout', 'order', 'fulfillment', 'discount', 'catalog.search', 'catalog.lookup'],
  http: ['checkout', 'order', 'fulfillment', 'discount', 'catalog.search', 'catalog.lookup'],
  woocommerce: ['checkout', 'order', 'fulfillment', 'catalog.search', 'catalog.lookup'],
};

interface Planned { path: string; content: string }

function readManifest(root: string): Manifest | null {
  try {
    const m = JSON.parse(readFileSync(resolve(root, MANIFEST), 'utf8')) as Manifest;
    return m && m.generatedBy === 'actfor add commerce' ? m : null;
  } catch { return null; }
}

function plannedFiles(d: CommerceDetection, root: string, sample = false): Planned[] {
  const style: ModuleStyle = d.esm || d.typescript ? 'esm' : 'cjs';
  const ext = d.typescript ? 'ts' : d.esm ? 'js' : 'js';
  if (d.framework === 'next') {
    const src = existsSync(join(root, 'src/app')) || (existsSync(join(root, 'src')) && !existsSync(join(root, 'app')));
    const lib = src ? 'src/lib/actfor' : 'lib/actfor';
    const route = `${src ? 'src/app' : 'app'}/actfor-merchant/v1/[...path]/route.ts`;
    const imp = relative(dirname(join(root, route)), join(root, lib, 'merchant-contract')).split(sep).join('/');
    return [
      { path: `${lib}/merchant-contract.ts`, content: contractFile('esm', true) },
      { path: `${lib}/merchant-store.ts`, content: storeFile('esm', true, sample) },
      { path: route, content: nextRouteFile(imp.startsWith('.') ? imp : `./${imp}`) },
    ];
  }
  return [
    { path: `actfor/merchant-contract.${ext}`, content: contractFile(style, d.typescript) },
    { path: `actfor/merchant-store.${ext}`, content: storeFile(style, d.typescript, sample) },
  ];
}

function envBlock(adapter: Adapter, origin: string): string {
  const l = [ENV_START, `# HereWide commerce (sandbox). Placeholders only: real values go in your host's secret settings, never in a committed file.`, `HEREWIDE_API_URL=${origin}`, 'HEREWIDE_COMMERCE_MERCHANT=   # the shop address (slug): written to .env by herewide login --commerce, or chosen in the dashboard'];
  if (adapter === 'http') l.push(`${SECRET_ENV}=   # the shop's shared secret: herewide login --commerce writes it to .env (shown ONCE in the dashboard otherwise); never commit it`);
  l.push(ENV_END);
  return l.join('\n') + '\n';
}

function withEnvBlock(current: string, block: string): string {
  const s = current.indexOf(ENV_START);
  const e = current.indexOf(ENV_END);
  if (s >= 0 && e > s) return current.slice(0, s) + block.trimEnd() + current.slice(e + ENV_END.length);
  return current + (current && !current.endsWith('\n') ? '\n' : '') + (current ? '\n' : '') + block;
}

function withoutEnvBlock(current: string): string | null {
  const s = current.indexOf(ENV_START);
  const e = current.indexOf(ENV_END);
  if (s < 0 || e < s) return null;
  return (current.slice(0, s).replace(/\n+$/, '\n') + current.slice(e + ENV_END.length).replace(/^\r?\n/, ''));
}

const mountText = (d: CommerceDetection, files: Planned[]): string[] => {
  if (d.framework === 'next') return [`The handler is served by ${files[2]!.path} (nothing to mount). If you use middleware, let ${CONTRACT_BASE_PATH}/ through unauthenticated: it checks its own signature.`];
  const mod = `./${files[0]!.path.replace(/\.(ts|js)$/, d.esm && !d.typescript ? '.js' : '')}`;
  const imp = d.esm || d.typescript ? `import { contractMiddleware } from '${mod}';` : `const { contractMiddleware } = require('${mod}');`;
  if (d.framework === 'express') return [`Mount it BEFORE express.json() or any body parser (the signature covers the raw bytes), in your server file:`, `  ${imp}`, `  app.use('${CONTRACT_BASE_PATH}', contractMiddleware);`, 'Load .env when you start the site, for example: node --env-file=.env server.js (Node 20.6 or later), or your usual loader such as dotenv.'];
  return [`Call it first in your request handler (plain Node):`, `  ${imp}`, `  http.createServer((req, res) => contractMiddleware(req, res, () => yourExistingHandler(req, res)))`];
};

export function addCommerce(input: CommerceInput): CommerceResult {
  const root = resolve(input.dir);
  const lines: string[] = [];
  const say = (s = '') => lines.push(s);
  if (!existsSync(root)) return { code: 2, lines: [`${root} does not exist.`] };
  return input.remove ? removeCommerce(root, input.dryRun) : install(root, input, lines, say);
}

function install(root: string, input: CommerceInput, lines: string[], say: (s?: string) => void): CommerceResult {
  const d = detectCommerce(root);
  const previous = readManifest(root);
  say('What I found (read-only so far):');
  for (const l of describeCommerce(d)) say(`  ${l}`);

  let adapter: Adapter = d.proposed;
  if (input.adapter !== undefined) {
    if (!['hosted', 'http', 'woocommerce'].includes(input.adapter)) return { code: 2, lines: [...lines, `--adapter takes hosted, http or woocommerce, not "${input.adapter}".`] };
    adapter = input.adapter as Adapter;
  } else if (previous) adapter = previous.adapter;
  const authority = input.authority ?? (previous?.purchasingAuthority.required ? 'require' : 'off');
  if (!['off', 'accept', 'require'].includes(authority)) return { code: 2, lines: [...lines, '--authority takes off, accept or require.'] };
  if (input.slug !== undefined && !SLUG.test(input.slug)) return { code: 2, lines: [...lines, '--slug is 3 to 40 lower-case letters, digits and single hyphens (it becomes your shop address).'] };
  const siteUrl = input.siteUrl ?? previous?.siteUrl ?? null;
  let storeUrl = input.storeUrl ?? previous?.storeUrl ?? null;
  for (const [flag, v] of [['--site-url', siteUrl], ['--store-url', storeUrl]] as const) {
    if (v) { try { new URL(v); } catch { return { code: 2, lines: [...lines, `${flag} is not a valid address.`] }; } }
  }
  if (adapter === 'http' && !['next', 'express', 'node'].includes(d.framework)) {
    return { code: 1, lines: [...lines, '', `The "own website" adapter needs a Node server (Next.js, Express or plain Node); this project is ${d.frameworkName}.`, 'Nothing was written. Use --adapter hosted (products added in the dashboard) or --adapter woocommerce for a WooCommerce shop.'] };
  }
  // --sample writes an in-memory catalogue into this project's own Node server. Without one (an empty folder, a static site)
  // the hosted adapter is proposed, whose catalogue starts empty, so a verified test purchase could never pass: say so now.
  if (input.sample === true && adapter !== 'http') {
    return { code: 1, lines: [...lines, '', `--sample needs this project's own Node server (Next.js, Express or plain Node); here the ${adapter} adapter applies, so the sample catalogue has nowhere to live.`, 'Nothing was written. Either run the command inside your Express or Next.js project (or start one: npm init -y && npm install express), or drop --sample and add products in the dashboard for the hosted catalogue.'] };
  }
  if (adapter === 'woocommerce' && !storeUrl) storeUrl = null;
  say();
  const advice = bookingAdvice(d);
  if (advice.length) { say(); for (const l of advice) say(l); }
  say(`Proposed adapter: ${adapter}. ${adapter === d.proposed ? d.why : `You chose it${input.adapter ? ' with --adapter' : ' earlier'}; detection proposed ${d.proposed}.`}`);
  say(`Status: sandbox only. Nothing is charged and no live payment is possible. ${authority === 'off' ? '' : `Purchasing authority: ${authority === 'require' ? 'required' : 'accepted'} (set the same mode in the dashboard).`}`.trim());

  const files = adapter === 'http' ? plannedFiles(d, root, input.sample === true) : [];
  // Refuse before writing anything if one of our target files is somebody else's.
  const refused: string[] = [];
  for (const f of files) {
    const p = resolve(root, f.path);
    if (existsSync(p) && !readFileSync(p, 'utf8').includes(COMMERCE_MARK)) refused.push(f.path);
  }
  if (existsSync(resolve(root, MANIFEST)) && !previous) refused.push(MANIFEST);
  if (refused.length) {
    for (const r of refused) say(`Refusing: ${r} already exists and was not written by actfor. I never overwrite your files.`);
    say('Nothing was written. Move or rename the file(s) above, or merge by hand, then run the command again.');
    return { code: 1, lines };
  }

  const manifest: Manifest = {
    generatedBy: 'actfor add commerce', version: 1, status: 'sandbox', adapter, origin: input.origin, merchantSlug: input.slug ?? previous?.merchantSlug ?? null,
    siteUrl, storeUrl, framework: d.framework, capabilities: CAPS[adapter], purchasingAuthority: { required: authority === 'require' },
    contract: adapter === 'http' ? { basePath: CONTRACT_BASE_PATH, secretEnv: SECRET_ENV } : null,
    bookings: d.bookingSigns.length ? { detected: true, signs: d.bookingSigns, datedBookingsOverUcp: 'not built', docs: 'https://herewide.com/commerce' } : null, files: {},
  };
  manifest.$comment = 'Written by herewide add commerce. No secrets belong in this file. The gateway advertises only the capabilities your adapter really supports.';

  const verb = input.dryRun ? 'would write' : 'wrote';
  say();
  for (const f of files) {
    const p = resolve(root, f.path);
    const existing = existsSync(p) ? readFileSync(p, 'utf8') : null;
    const isStub = existing !== null && (['esm', 'cjs'] as const).some((st) => [true, false].some((t) => existing === stubContractFile(st, t)));
    if (existing !== null && existing !== f.content && !isStub) {
      // Ours but edited: for the store file that is the point; keep it. For the protocol file, keep too and say so.
      say(`kept ${f.path} (yours now: you edited it; not changed)`);
      manifest.files[f.path] = previous?.files[f.path] ?? sha(f.content);
      continue;
    }
    if (existing === f.content) say(`unchanged ${f.path}`);
    else { if (!input.dryRun) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.content); } say(`${verb} ${f.path}`); }
    manifest.files[f.path] = sha(f.content);
  }
  const envPath = resolve(root, '.env.example');
  const envCurrent = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const envNext = withEnvBlock(envCurrent, envBlock(adapter, input.origin));
  if (envNext === envCurrent) say('unchanged .env.example');
  else { if (!input.dryRun) writeFileSync(envPath, envNext); say(`${verb} .env.example (placeholders only)`); }
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  if (existsSync(resolve(root, MANIFEST)) && readFileSync(resolve(root, MANIFEST), 'utf8') === manifestText) say(`unchanged ${MANIFEST}`);
  else { if (!input.dryRun) writeFileSync(resolve(root, MANIFEST), manifestText); say(`${verb} ${MANIFEST}`); }
  if (input.dryRun) { say(); say('Dry run: nothing was changed.'); }

  say();
  say('Next:');
  let n = 1;
  const dashboard = `Create the shop: \`npx herewide login --commerce\` (the owner approves ONE code in the browser; this command does it for you unless --offline), or in the HereWide dashboard (${input.origin}): your business, project, "Sell to AI assistants".`;
  if (adapter === 'hosted') {
    say(`  ${n++}. ${dashboard} Create the shop "HereWide catalogue" (choose a shop address), add products (form or CSV: id,title,price[,description,image_url,stock,requires_shipping]), then Go live (sandbox).`);
  } else if (adapter === 'woocommerce') {
    say(`  ${n++}. ${dashboard} Create the shop "WooCommerce" with your store address (the Store API needs no credentials for catalogue and cart). Payment needs a WooCommerce payment gateway that accepts the HereWide sandbox token; none is bundled, so orders stay at the sandbox stage until you add one.`);
  } else {
    say(`  ${n++}. ${dashboard} Create the shop "On my own website" with the address where this site is reachable by HereWide (an https address; locally http://localhost:<port>${CONTRACT_BASE_PATH}). The shared secret is shown ONCE: put it in your server's environment as ${SECRET_ENV} (never in a file you commit).`);
    say(input.sample
      ? `  ${n++}. ${files[1]!.path} holds a working SAMPLE catalogue (in memory): the checks below pass on it, which proves the connection. Then replace it with your own products, delivery, discounts, orders and order status; doctor says "sample data" until you do.`
      : `  ${n++}. Fill in the TODO functions in ${files[1]!.path}: map products, delivery, discounts, orders and order status onto your own data.`);
    const mount = mountText(d, files);
    say(`  ${n++}. ${mount[0]}`);
    for (const m of mount.slice(1)) say(`     ${m}`);
  }
  say(`  ${n++}. Put the shop address in ${MANIFEST} ("merchantSlug") or pass --merchant to doctor, then check everything, including one sandbox checkout:`);
  say(`       npx herewide doctor --commerce --origin ${input.origin}${adapter === 'http' ? ' --site-url <where this site runs>' : ''}`);
  say('  Credentials: HereWide never needs your payment-provider keys. For HereWide API calls create a project-scoped API key in the dashboard (Developers, Create an API key); do not paste it into chat or commit it.');
  say('  Some HereWide packages (@herewide/sdk-server, @herewide/sdk-buyer, @herewide/sdk-mcp) are not on npm yet. `npx herewide` itself works today. Never put a file: path to a package in package.json: it only works on your machine and breaks everyone else\'s install and CI.');
  for (const w of localDependencyWarnings(root)) say(`  ${w}`);
  say(`  Remove everything this command wrote and disconnect the sandbox shop (one more owner approval): npx herewide add commerce --remove`);
  return { code: 0, lines };
}

/** Lines in the project's own code that still use the handler (an import, a require or the mount): path:line and the text. */
export function handlerReferences(root: string, ignore: Set<string>): string[] {
  const found: string[] = [];
  const skip = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', 'vendor']);
  const walkCode = (dir: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (skip.has(name) || name.startsWith('.') || found.length >= 20) continue;
      const p = join(dir, name);
      const rel = relative(root, p).split(sep).join('/');
      let isDir = false;
      try { isDir = statSync(p).isDirectory(); } catch { continue; }
      if (isDir) { if (depth > 0) walkCode(p, depth - 1); continue; }
      if (!/\.(m|c)?(j|t)sx?$/.test(name) || ignore.has(rel)) continue;
      let text = '';
      try { text = readFileSync(p, 'utf8'); } catch { continue; }
      if (text.length > 500_000 || !/merchant-contract|contractMiddleware|handleContract/.test(text)) continue;
      text.split(/\r?\n/).forEach((line, i) => {
        if (/merchant-contract|contractMiddleware|handleContract/.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`);
      });
    }
  };
  walkCode(root, 5);
  return found;
}

export function removeCommerce(root: string, dryRun: boolean): CommerceResult {
  const lines: string[] = [];
  const manifest = readManifest(root);
  const verb = dryRun ? 'would remove' : 'removed';
  const byHand: string[] = [];
  if (!manifest) {
    lines.push(`No ${MANIFEST} written by HereWide was found here, so there is nothing to remove.`);
    return { code: existsSync(resolve(root, MANIFEST)) ? 1 : 0, lines: existsSync(resolve(root, MANIFEST)) ? [...lines, `${MANIFEST} exists but is not ours: left alone.`] : lines };
  }
  const ours = new Set<string>();
  let removedContract: { path: string; style: ModuleStyle } | null = null;
  const going = new Map<string, string | null>();
  for (const [path, hash] of Object.entries(manifest.files)) {
    // The record is a file in the repository: only a plain relative path inside the project is trusted (another drive or a link is not).
    const p = safeRecordedPath(root, path);
    if (p === null) continue;
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    if (!text.includes(COMMERCE_MARK) || sha(text) !== hash) { byHand.push(`${path} (you edited it: delete it when you no longer need it)`); lines.push(`kept ${path} (edited since it was written)`); ours.add(path); continue; }
    if (/(^|\/)merchant-contract\.[cm]?[jt]s$/.test(path)) removedContract = { path, style: text.includes('module.exports') ? 'cjs' : 'esm' };
    ours.add(path);
    // The handler is replaced by a pass-through where your code still loads it (below), so it no longer needs the files beside it.
    going.set(path, removedContract?.path === path ? stubContractFile(removedContract.style, path.endsWith('.ts')) : null);
  }
  const used = stillUsed(root, going);
  for (const path of going.keys()) {
    const uses = used.get(path);
    if (uses) { lines.push(...usedLines(path, uses, '')); byHand.push(`${path}, once nothing uses it`); continue; }
    const p = resolve(root, path);
    if (!dryRun) { rmSync(p); pruneEmpty(root, dirname(p)); }
    lines.push(`${verb} ${path}`);
  }
  const envPath = resolve(root, '.env.example');
  if (existsSync(envPath)) {
    const next = withoutEnvBlock(readFileSync(envPath, 'utf8'));
    if (next !== null) {
      if (!dryRun) { if (next.trim() === '') rmSync(envPath); else writeFileSync(envPath, next); }
      lines.push(`${verb} the herewide-commerce block from .env.example${next.trim() === '' ? ' (the file is deleted: it held nothing else)' : ''}`);
    }
  }
  // The block `herewide login --commerce` wrote to .env holds the shop secret: it goes too (the rest of .env is left as it is).
  const secretBlock = removeEnvBlock(root, undefined, undefined, dryRun);
  if (secretBlock !== 'absent') lines.push(`${verb} the actfor-commerce-secret block (the shop address and secret) from .env${secretBlock === 'deleted' ? ' (the file is deleted: it held nothing else)' : ''}`);
  if (!dryRun) rmSync(resolve(root, MANIFEST));
  lines.push(`${verb} ${MANIFEST}`);
  lines.push('');
  // HereWide never adds a mount line: you did. Find every line that still uses the handler so you can delete exactly those.
  const refs = manifest.adapter === 'http' ? handlerReferences(root, ours) : [];
  // Their code still loads the handler: leave a marked pass-through in its place so the app starts (we never edit their code).
  const stubbed = refs.length > 0 && removedContract !== null;
  if (stubbed) {
    const c = removedContract!;
    if (!dryRun) { const p = resolve(root, c.path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, stubContractFile(c.style, c.path.endsWith('.ts'))); }
    lines.push(`${dryRun ? 'would leave' : 'left'} ${c.path} as a do-nothing pass-through, so your server still starts.`);
  }
  if (refs.length) lines.push(stubbed ? `These lines of your code still use it (your code is never edited); delete them, then delete ${removedContract!.path}:` : 'IMPORTANT: these lines still use the handler that was just removed; your server will not start until you delete them:');
  for (const r of refs) lines.push(`  - ${r}`);
  const rest: string[] = [...byHand];
  if (manifest.adapter === 'http') rest.push(`${SECRET_ENV}, if you also set it outside .env (your host's secret settings)`);
  rest.push('any API key you created for this shop (Developers page)');
  lines.push(refs.length ? 'Also by hand (HereWide never edits your application code):' : 'Delete by hand, if you still want to (HereWide never edits your application code):');
  for (const b of rest) lines.push(`  - ${b}`);
  lines.push('  Orders already placed in the sandbox stay in your records and HereWide\'s sandbox history; removing the integration does not delete them.');
  if (dryRun) lines.push('Dry run: nothing was changed.');
  return { code: 0, lines, merchantSlug: manifest.merchantSlug };
}

function pruneEmpty(root: string, dir: string): void {
  let cur = dir;
  while (cur.startsWith(root) && cur !== root) {
    try { if (readdirSync(cur).length) return; rmdirSync(cur); } catch { return; }
    cur = dirname(cur);
  }
}
