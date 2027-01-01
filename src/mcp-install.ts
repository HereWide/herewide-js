import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';
import { sha256 } from './manifest';
import { stillUsed, usedLines } from './still-used';

/**
 * `herewide add mcp`: adds MCP Analytics to an MCP server project in one command.
 *
 *   detects   package.json depends on @modelcontextprotocol/sdk and exactly one entry file contains `new McpServer(` or `new Server(`
 *             (Python: `mcp` in pyproject.toml or requirements*.txt: writes the one-file helper actfor_mcp.py and prints the decorator lines;
 *             the server code itself is never edited);
 *   inserts   one import and ONE instrument(<server>, {...}) call straight after the server's construction, between marker comments;
 *   writes    placeholders to .env.example (never a secret) and installs @herewide/sdk-mcp with the project's package manager;
 *   refuses   when it is not sure (several servers, an unusual construction): nothing is written and the exact lines are printed.
 * The security decision stays with the person: the API key (scope activity.write, bound to the project) is created in the dashboard.
 */
export const MCP_MARK_START = 'herewide:mcp-analytics start';
export const MCP_MARK_END = 'herewide:mcp-analytics end';
/** Markers written before the rename read as today's, so every install stays updatable and removable. */
const asToday = (source: string): string => source.replace(/actfor:mcp-analytics/g, 'herewide:mcp-analytics').replace(/# actfor-mcp:/g, '# herewide-mcp:');
const ENV_START = '# herewide-mcp:start';
const ENV_END = '# herewide-mcp:end';
const PK = /^pk_[A-Za-z0-9]{24}$/;
const SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.next', 'coverage', 'out', 'test', 'tests', '__tests__']);
const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;

export interface McpInstallInput { /** false: @herewide/sdk-mcp is known not to be on npm (registry.ts): nothing is changed in a Node.js project. */ sdkAvailable?: boolean; dir: string; projectKey?: string; origin: string; remove: boolean; dryRun: boolean; installer?: (cmd: string, args: string[], cwd: string) => number; /** Install @herewide/sdk-mcp from here (a local tarball or path) instead of the registry. */ packageSpec?: string }
export interface McpInstallResult { code: number; lines: string[] }

const readJson = (p: string): Record<string, unknown> | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { return null; } };

function sourceFiles(root: string, dir = root, depth = 0, out: string[] = []): string[] {
  if (depth > 4 || out.length > 400) return out;
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    if (SKIP.has(e) || e.startsWith('.')) continue;
    const p = join(dir, e);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) sourceFiles(root, p, depth + 1, out);
    else if (CODE.test(e) && !/\.d\.ts$|\.(test|spec)\./.test(e) && st.size < 400_000) out.push(p);
  }
  return out;
}

/** Index just after the statement that starts at `from` (the first ';' or newline at bracket depth 0 after the opening call's parentheses). */
function statementEnd(src: string, from: number): number {
  let depth = 0; let i = from; let quote = '';
  for (; i < src.length; i++) {
    const c = src[i]!;
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (depth === 0 && (c === ';' || c === '\n')) return c === ';' ? i + 1 : i;
  }
  return src.length;
}

const CONSTRUCTION = /^([ \t]*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>]+\s*)?=\s*new\s+(?:McpServer|Server)\s*\(/gm;
const BARE = /\bnew\s+(?:McpServer|Server)\s*\(/g;

function callFor(name: string, ts: boolean, version: string, indent: string): string[] {
  const bang = ts ? '!' : '';
  return [
    `${indent}// ${MCP_MARK_START} (remove everything up to the end marker with: herewide add mcp --remove)`,
    `${indent}const herewideAnalytics = instrument(${name}, {`,
    `${indent}  projectKey: process.env.HEREWIDE_PROJECT_KEY${bang},`,
    `${indent}  apiKey: process.env.HEREWIDE_API_KEY${bang},`,
    `${indent}  baseUrl: process.env.HEREWIDE_API_URL,`,
    `${indent}  version: process.env.ACTFOR_RELEASE ?? ${JSON.stringify(version)}, // your release id: compare deployments in the dashboard`,
    `${indent}  enabled: Boolean(process.env.HEREWIDE_PROJECT_KEY && process.env.HEREWIDE_API_KEY), // off (and silent) until both are set`,
    `${indent}});`,
    `${indent}// On SIGTERM (containers, process managers) call: await herewideAnalytics.shutdown() before process.exit()`,
    `${indent}// ${MCP_MARK_END}`,
  ];
}

export function addMcp(input: McpInstallInput): McpInstallResult {
  const root = resolve(input.dir);
  const lines: string[] = [];
  const pkgPath = join(root, 'package.json');
  const pkg = readJson(pkgPath);
  const pm = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock')) ? 'bun' : 'npm';
  const run = input.installer ?? ((cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1);

  if (!pkg) return pythonOrNothing(root, input, lines);

  const deps = { ...(pkg.dependencies as Record<string, string> | undefined), ...(pkg.devDependencies as Record<string, string> | undefined) };
  const files = sourceFiles(root);

  if (input.remove) {
    let changed = false;
    for (const f of files) {
      const s = asToday(readFileSync(f, 'utf8'));
      if (!s.includes(MCP_MARK_START)) continue;
      const re = new RegExp(`[ \\t]*// ${MCP_MARK_START}[\\s\\S]*?// ${MCP_MARK_END}[ \\t]*\\r?\\n?`);
      let out = s.replace(re, '');
      out = out.replace(/^[ \t]*import\s*\{\s*instrument\s*\}\s*from\s*'@(?:herewide\/sdk-mcp|actfor\/mcp)';[ \t]*\/\/ herewide:mcp-analytics[ \t]*\r?\n/m, '').replace(/^[ \t]*const\s*\{\s*instrument\s*\}\s*=\s*require\('@(?:herewide\/sdk-mcp|actfor\/mcp)'\);[ \t]*\/\/ herewide:mcp-analytics[ \t]*\r?\n/m, '');
      if (out !== s) { if (!input.dryRun) writeFileSync(f, out); lines.push(`${input.dryRun ? 'would remove' : 'removed'} the HereWide call from ${relative(root, f)}`); changed = true; }
    }
    const env = join(root, '.env.example');
    if (existsSync(env)) {
      const s = asToday(readFileSync(env, 'utf8'));
      const out = s.replace(new RegExp(`\\r?\\n?${ENV_START}[\\s\\S]*?${ENV_END}\\r?\\n?`), '\n').replace(/^\n+/, '');
      if (out !== s) {
        // A file that held only HereWide's entries (the install created it) is removed rather than left empty.
        if (!out.trim()) { if (!input.dryRun) rmSync(env); lines.push(`${input.dryRun ? 'would remove' : 'removed'} .env.example (it held only HereWide entries)`); }
        else { if (!input.dryRun) writeFileSync(env, out); lines.push('updated .env.example (HereWide entries removed)'); }
        changed = true;
      }
    }
    // The package's earlier local name (@actfor/mcp, development builds before 10 December 2026) is removed too.
    for (const name of ['@herewide/sdk-mcp', '@actfor/mcp'].filter((n) => deps[n])) {
      const args = pm === 'npm' ? ['uninstall', name] : ['remove', name];
      if (input.dryRun) lines.push(`would run: ${pm} ${args.join(' ')}`);
      else { const c = run(pm, args, root); lines.push(c === 0 ? `removed the ${name} dependency` : `could not remove the dependency: run ${pm} ${args.join(' ')}`); }
      changed = true;
    }
    lines.push(changed ? 'Removed. Revoke the API key in the dashboard (Developers page) if nothing else uses it.' : 'Nothing from herewide add mcp was found.');
    for (const cli of ['herewide', '@actfor/cli'].filter((n) => deps[n])) lines.push(`${cli} stays in your dependencies (this command runs from it). Remove it too with: ${pm} ${pm === 'npm' ? 'uninstall' : 'remove'} ${cli}`);
    return { code: 0, lines };
  }

  if (!deps['@modelcontextprotocol/sdk']) return pythonOrNothing(root, input, lines, true);
  if (!input.projectKey || !PK.test(input.projectKey)) return { code: 2, lines: ['--project-key is the project key (pk_…) shown at the top of every project page in the HereWide dashboard.'] };
  if (input.sdkAvailable === false && !deps['@herewide/sdk-mcp'] && !input.packageSpec?.trim()) {
    return { code: 1, lines: ['@herewide/sdk-mcp is not on npm yet, so HereWide cannot add MCP analytics to a Node.js server today. Nothing was changed.', 'Next: for a Python MCP server it works now (it needs no package); otherwise ask for the package file at https://herewide.com/contact, then run this again with --package <file>.'] };
  }

  // Exactly one server construction in the project, or we do not guess.
  const found: Array<{ file: string; src: string; index: number; constructed: RegExpExecArray | null }> = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (src.includes(MCP_MARK_START)) { lines.push(`unchanged ${relative(root, f)} (already instrumented)`); return finish(root, input, lines, pkg, deps, pm, run, true); }
    if (!/@modelcontextprotocol\/sdk/.test(src)) continue;
    CONSTRUCTION.lastIndex = 0; BARE.lastIndex = 0;
    const m = CONSTRUCTION.exec(src);
    const bare = [...src.matchAll(BARE)];
    if (m || bare.length) found.push({ file: f, src, index: m?.index ?? bare[0]!.index!, constructed: m });
  }
  const unsure = (why: string): McpInstallResult => {
    const ts = files.some((f) => /\.m?ts$/.test(f));
    return { code: 1, lines: [...lines, `Not changed: ${why}`, 'Add these lines yourself, after the line that creates your server (here called server):', '', "  import { instrument } from '@herewide/sdk-mcp';", ...callFor('server', ts, String(pkg.version ?? '0.0.0'), '  '), '', `Then run: ${pm} ${pm === 'npm' ? 'install' : 'add'} @herewide/sdk-mcp`, 'and set HEREWIDE_PROJECT_KEY, HEREWIDE_API_KEY (scope activity.write) and HEREWIDE_API_URL in your environment.'] };
  };
  if (found.length === 0) return unsure('no `new McpServer(` or `new Server(` was found in your source files');
  if (found.length > 1) return unsure(`${found.length} files create a server (${found.map((x) => relative(root, x.file)).join(', ')}); choose the one your clients start`);
  const hit = found[0]!;
  if (!hit.constructed) return unsure(`the server in ${relative(root, hit.file)} is not created with "const server = new McpServer(...)"`);
  if (hit.src.match(BARE)!.length > 1) return unsure(`${relative(root, hit.file)} creates more than one server`);

  const ts = /\.m?c?ts$/.test(hit.file);
  const name = hit.constructed[2]!;
  const indent = hit.constructed[1] ?? '';
  const endAt = statementEnd(hit.src, hit.index + hit.constructed[0].length - 1);
  const eol = hit.src.includes('\r\n') ? '\r\n' : '\n';
  const call = callFor(name, ts, String(pkg.version ?? '0.0.0'), indent).join(eol);
  // ES modules versus CommonJS: refuse when the file shows neither.
  const esm = /^\s*import\s/m.test(hit.src);
  const cjs = /\brequire\(/.test(hit.src) && !esm;
  if (!esm && !cjs) return unsure(`${relative(root, hit.file)} uses neither import nor require`);
  const importLine = esm ? "import { instrument } from '@herewide/sdk-mcp'; // herewide:mcp-analytics" : "const { instrument } = require('@herewide/sdk-mcp'); // herewide:mcp-analytics";
  let out = `${hit.src.slice(0, endAt)}${eol}${call}${hit.src.slice(endAt)}`;
  // After the last top-level import (or require) before the server construction.
  const head = out.slice(0, hit.index);
  const importRe = esm ? /^import\s[\s\S]*?(?:from\s+)?['"][^'"\n]+['"];?[ \t]*$/gm : /^.*\brequire\([^)]*\).*$/gm;
  let at = 0; for (const m of head.matchAll(importRe)) at = m.index! + m[0].length;
  out = `${out.slice(0, at)}${at ? eol : ''}${importLine}${at ? '' : eol}${out.slice(at)}`;
  const rel = relative(root, hit.file).split('\\').join('/');
  lines.push(`${input.dryRun ? 'would change' : 'changed'} ${rel}: one import and one instrument(${name}, …) call after the server is created`);
  if (input.dryRun) { lines.push('', diff(hit.src, out, rel)); }
  else writeFileSync(hit.file, out);
  return finish(root, input, lines, pkg, deps, pm, run, false);
}

function diff(a: string, b: string, name: string): string {
  const x = a.split(/\r?\n/); const y = b.split(/\r?\n/);
  let s = 0; while (s < x.length && x[s] === y[s]) s++;
  let e = 0; while (e < x.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const out = [`--- ${name}`, `+++ ${name} (after)`];
  for (let i = Math.max(0, s - 2); i < s; i++) out.push(`  ${x[i]}`);
  for (let i = s; i < x.length - e; i++) out.push(`- ${x[i]}`);
  for (let i = s; i < y.length - e; i++) out.push(`+ ${y[i]}`);
  // Insertions at two places (import and call): the two-way trim above shows the span between them, which is fine for review.
  return out.join('\n');
}

function finish(root: string, input: McpInstallInput, lines: string[], _pkg: Record<string, unknown>, deps: Record<string, string>, pm: string, run: (c: string, a: string[], cwd: string) => number, already: boolean): McpInstallResult {
  const env = join(root, '.env.example');
  const block = [ENV_START, `HEREWIDE_PROJECT_KEY=${input.projectKey}`, `HEREWIDE_API_URL=${input.origin}`, 'HEREWIDE_API_KEY=   # project MCP tab > Create an API key for this project (scope activity.write, limited to this project). Server-side only', ENV_END].join('\n');
  const cur = existsSync(env) ? readFileSync(env, 'utf8') : '';
  const upd = cur.includes(ENV_START) ? cur.replace(new RegExp(`${ENV_START}[\\s\\S]*?${ENV_END}`), block) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${block}\n`;
  if (upd !== cur) { if (!input.dryRun) writeFileSync(env, upd); lines.push(`${input.dryRun ? 'would update' : 'updated'} .env.example (placeholders only: no secret is ever written)`); }
  if (!deps['@herewide/sdk-mcp']) {
    const spec = input.packageSpec?.trim() || '@herewide/sdk-mcp';
    const args = pm === 'npm' ? ['install', spec] : ['add', spec];
    if (input.dryRun) lines.push(`would run: ${pm} ${args.join(' ')}`);
    else if (run(pm, args, root) === 0) lines.push(`installed @herewide/sdk-mcp${spec === '@herewide/sdk-mcp' ? '' : ` from ${spec}`}`);
    else {
      // Stop here with one clear instruction: the code change is in place, only the package is missing.
      lines.push('', `Could not install @herewide/sdk-mcp with: ${pm} ${args.join(' ')}`,
        spec === '@herewide/sdk-mcp'
          ? '@herewide/sdk-mcp is not on npm yet. Run this command again with --package <path to herewide-sdk-mcp-0.1.0.tgz> (the package file HereWide gives you), or undo with herewide add mcp --remove.'
          : 'Check the path, then run the command again, or undo with herewide add mcp --remove.');
      return { code: 1, lines };
    }
  }
  if (already && !input.dryRun) lines.push('Already set up.');
  lines.push('', 'Next (one step is yours, on purpose):',
    '  1. In the HereWide dashboard, open this project, MCP tab: Turn on, then "Create an API key for this project" (scope activity.write only, limited to this project). It decides what may write events, so HereWide does not create it silently.',
    '  2. Set HEREWIDE_API_KEY (and HEREWIDE_PROJECT_KEY, HEREWIDE_API_URL) in the environment that starts your server. Not in a committed file.',
    '  3. Start your server once from any MCP client, call a tool, then check:  HEREWIDE_API_KEY=… npx herewide doctor --project-key ' + (input.projectKey ?? 'pk_…') + ' --wait  (it waits until your call arrives; the same key works: doctor accepts any key with activity.write, analytics.write or monitoring.write for this project)',
    '  Undo: herewide add mcp --remove.   Collected: tool names, outcomes, timings, client name and version. Never arguments, results or conversation content.');
  return { code: 0, lines };
}

/** The Python helper shipped with the CLI. */
export const PY_HELPER = 'actfor_mcp.py';
const PY_HEADER = '"""HereWide MCP Analytics helper';
/** The helper as the versions before 0.2.0 wrote it. A helper that is neither this nor today's holds somebody's own work. */
const PY_EARLIER = ['aa35dc91d7faa415e87f8e226ec09f5486474fb3738338fd3a516ece01ff1533'];
const pyHelperSource = (): string => readFileSync(new URL('../templates/python/actfor_mcp.py', import.meta.url), 'utf8');

function pythonOrNothing(root: string, input: McpInstallInput, lines: string[], hasNodePackage = false): McpInstallResult {
  const py = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt'].some((f) => existsSync(join(root, f)) && /(^|["'\s])mcp(\[[^\]]*\])?\s*([<>=~!"',]|$)/m.test(readFileSync(join(root, f), 'utf8')));
  const helper = join(root, PY_HELPER);
  const text = existsSync(helper) ? readFileSync(helper, 'utf8').replace(/\r\n/g, '\n') : '';
  const ours = text.startsWith(PY_HEADER);
  const changed = ours && text !== pyHelperSource().replace(/\r\n/g, '\n') && !PY_EARLIER.includes(sha256(text));
  const env = join(root, '.env.example');
  const verb = (x: string) => (input.dryRun ? `would ${x}` : x.replace(/^(remove|write|update)/, (m) => ({ remove: 'removed', write: 'wrote', update: 'updated' })[m] ?? m));

  if (input.remove) {
    const uses = ours && !changed ? stillUsed(root, new Map([[PY_HELPER, null]])).get(PY_HELPER) : undefined;
    let found = ours;
    if (changed) lines.push(`kept ${PY_HELPER} (you changed it: delete it yourself if you do not need it)`);
    else if (uses) lines.push(...usedLines(PY_HELPER, uses, ''));
    else if (ours) { if (!input.dryRun) rmSync(helper); lines.push(`${verb('remove')} ${PY_HELPER}`); }
    if (existsSync(env)) {
      const cur = readFileSync(env, 'utf8');
      const out = cur.replace(new RegExp(`\\r?\\n?${ENV_START}[\\s\\S]*?${ENV_END}\\r?\\n?`), '\n').replace(/^\n+/, '');
      if (out !== cur) {
        if (!out.trim()) { if (!input.dryRun) rmSync(env); lines.push(`${verb('remove')} .env.example (it held only HereWide entries)`); }
        else { if (!input.dryRun) writeFileSync(env, out); lines.push(`${verb('update')} .env.example (HereWide entries removed)`); }
        found = true;
      }
    }
    if (!py && !found) return { code: 0, lines: [...lines, 'Nothing from herewide add mcp was found.'] };
    lines.push(found ? 'Also delete the lines you added to your server: "from actfor_mcp import …", "analytics = ActForAnalytics(…)", each "@analytics.tool(…)" and "analytics.shutdown()". Python will stop at the import until you do.' : 'Nothing from herewide add mcp was found.',
      'Revoke the API key in the dashboard (Developers page) if nothing else uses it.');
    return { code: 0, lines };
  }

  if (!py) {
    return { code: 1, lines: [...lines, hasNodePackage ? 'This project does not depend on @modelcontextprotocol/sdk, so it does not look like a TypeScript or JavaScript MCP server. Nothing was changed.' : 'No MCP server project found here (no package.json with @modelcontextprotocol/sdk, no Python project with mcp in pyproject.toml or requirements.txt). Run this from your MCP server\'s folder (--dir). Nothing was changed.'] };
  }
  if (!input.projectKey || !PK.test(input.projectKey)) return { code: 2, lines: ['--project-key is the project key (pk_…) shown at the top of every project page in the HereWide dashboard.'] };
  if (existsSync(helper) && !ours) return { code: 1, lines: [...lines, `Not changed: ${PY_HELPER} already exists and was not written by HereWide. Rename yours, or copy the helper in by hand.`] };

  const src = pyHelperSource();
  if (changed) lines.push(`kept ${PY_HELPER} (you changed it: left as it is)`);
  else if (!ours || readFileSync(helper, 'utf8') !== src) { if (!input.dryRun) writeFileSync(helper, src); lines.push(`${verb(ours ? 'update' : 'write')} ${PY_HELPER} (one file, standard library only: no new dependency)`); }
  const block = [ENV_START, `HEREWIDE_PROJECT_KEY=${input.projectKey}`, `HEREWIDE_API_URL=${input.origin}`, 'HEREWIDE_API_KEY=   # project MCP tab > Create an API key for this project (scope activity.write, limited to this project). Server-side only', ENV_END].join('\n');
  const cur = existsSync(env) ? readFileSync(env, 'utf8') : '';
  const upd = cur.includes(ENV_START) ? cur.replace(new RegExp(`${ENV_START}[\\s\\S]*?${ENV_END}`), block) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${block}\n`;
  if (upd !== cur) { if (!input.dryRun) writeFileSync(env, upd); lines.push(`${input.dryRun ? 'would update' : 'updated'} .env.example (placeholders only: no secret is ever written)`); }
  lines.push('', 'Python MCP server detected. Your own code is not edited (Python decorators go on each tool, so you place them). Add:', '',
    '  import os',
    '  from actfor_mcp import ActForAnalytics',
    '  analytics = ActForAnalytics(project_key=os.environ["HEREWIDE_PROJECT_KEY"], api_key=os.environ["HEREWIDE_API_KEY"],',
    '                              base_url=os.environ["HEREWIDE_API_URL"], version="1.0.0", source_id="my-server")',
    '',
    '  @mcp.tool()',
    '  @analytics.tool("search")      # under @mcp.tool(), on each tool you want counted',
    '  async def search(query: str) -> str: ...',
    '',
    '  # and on exit: analytics.shutdown()',
    '',
    'Tested with the official Python SDK over stdio: mcp 1.30 (FastMCP) and 2.3 (MCPServer). Collected: tool names, outcomes and timings; never arguments, results or conversation content.',
    'Next: in the HereWide dashboard, open this project, MCP tab: Turn on, then "Create an API key for this project". Set HEREWIDE_PROJECT_KEY, HEREWIDE_API_KEY and HEREWIDE_API_URL where your server starts, call a tool, then:  HEREWIDE_API_KEY=… npx herewide doctor --project-key ' + input.projectKey + ' --wait',
    'Undo: herewide add mcp --remove');
  return { code: 0, lines };
}
