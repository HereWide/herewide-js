/**
 * `npm run docs:cli` writes docs/cli-reference.md from the real `herewide --help` of dist/main.js (build first).
 * `npm run docs:cli -- --check` fails when the file is out of date, when the help names a command that has no
 * description below, or when a description below belongs to no command any more. CI runs the check.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const file = join(root, 'docs', 'cli-reference.md');

/** One description per usage line of `--help`, keyed by the start of that line. Facts only: what the source does. */
const ABOUT = {
  'herewide install [': `Finds the website in the folder, asks you to approve in your browser (or takes \`--project-key\`) and adds HereWide: one \`<script>\` line in the site's \`<head>\`, or one new file for Next.js Pages Router, Nuxt and WordPress. Every change is recorded in \`.herewide/install.json\` with the exact earlier contents of each file. Running it again changes nothing.

| Option | What it does |
|---|---|
| \`--project-key pk_…\` | Your public project key (\`pk_\` and 24 letters and digits, from the Install page in HereWide). Skips the browser. Never paste an API key here. |
| \`--products <list>\` | What to install: \`measurement\` (default), \`forms\`, \`errors\`, \`commerce\`, \`mcp\`, or \`all\`. Run again with another product to add it later. |
| \`--site-url <url>\` | Your site's public address, used to choose the website in HereWide and for the check at the end. |
| \`--origin <url>\` | The HereWide service to use. Default \`https://herewide.com\`. Also read from \`HEREWIDE_ORIGIN\`. |
| \`--consent external\\|none\` | \`external\`: HereWide stays silent until your own consent tool says yes. \`none\`: you have decided HereWide needs no link to the consent control found on the site. Left out, it follows what the site already has. |
| \`--allow-csp\` | You agree that HereWide's address is added to your site's own Content-Security-Policy. Without it the policy is never changed; the command names what to add. |
| \`--force-site\` | Install even when the website you chose in HereWide does not list this site's address. |
| \`--dir <folder>\` | The website's folder. Default: the current folder. |
| \`--dry-run\` | Shows the exact lines it would write. No sign-in, nothing created, no file changed. |
| \`--no-verify\` | Skips the check (\`herewide doctor\`) at the end. |
| \`--verbose\` | The full account of what was found and changed. |
| \`--wait\` | Waits for your first event to arrive. Needs \`HEREWIDE_API_KEY\` (a server key for this project) in the environment. |
| \`--include-private-pages\` | Also measures sign-in, account and admin pages, which are otherwise kept off. (Accepted, not listed by \`--help\`.) |`,
  'herewide install --list': 'Says what kind of site this is and what is installed. Changes nothing.',
  'herewide remove': `Undoes exactly what \`install\` recorded: every file it edited goes back byte for byte, every file it added is deleted. If you have edited one of those files since, your edits stay and only HereWide's lines come out. A file it added that your own code uses, such as \`lib/herewide.ts\`, stays as well: the removal names each line that uses it.

| Option | What it does |
|---|---|
| \`--products <list>\` | Remove only these products. |
| \`--dry-run\` | Shows what would be removed. Changes nothing. |
| \`--offline\` | Uses no network. A sandbox shop made by \`--products commerce\` stays connected; the command prints how to disconnect it later. |
| \`--keep-shop\` | Leaves the sandbox shop connected. |`,
  'herewide doctor [': 'A read-only check that the installation is in place and working. `--wait` waits for a first event to arrive (`--wait-seconds`, default 120).',
  'herewide setup': 'Writes the server-side files that more products need, in an existing project, without moving anything the site already has. Next.js is the only server framework it writes code for; for anything else it prints what to add. A file without its marker line (yours) is never overwritten or removed. `--remove` takes its files out again.',
  'herewide add skill': 'Teaches your AI coding assistant to install HereWide: writes the instructions where each assistant reads them (`.claude/skills`, `.agents/skills`, `AGENTS.md`, `.cursor/rules`, `GEMINI.md`). `--remove` takes them out.',
  'herewide add mcp': 'Measures your own MCP server. Needs `@herewide/sdk-mcp`, which is not on npm yet; the command says so before changing anything.',
  'herewide add commerce': 'Makes your shop ready for AI assistants to buy from, in the sandbox only: no real money moves. `--sample` writes a working sample catalogue; `--verify` ends with one sandbox purchase; `--remove` takes out what it wrote.',
  'herewide login --commerce': 'Creates or updates the sandbox shop after the business owner approves one code in their browser. The shop\'s secret goes to `.env`, never to the screen or `.env.example`.',
  'herewide add buyer': 'Gives an AI assistant\'s buying agent its own sandbox key. The owner chooses its budget and limits in the browser; the command cannot. The key is written to `.env` and never printed. `--remove` revokes it.',
  'herewide doctor --commerce': 'Checks the shop set up by `add commerce` and makes one sandbox purchase.',
  'herewide crawlers import': 'Reads a web server access log (Common or Combined format, Vercel log drain JSON, Cloudflare Logpush JSON) and sends only the lines of crawlers and bots to HereWide. People\'s lines are counted and dropped on your machine. `--no-ip` keeps client addresses from leaving it. Needs `HEREWIDE_API_KEY`.',
  'herewide actions init': 'Finds your routes (Next.js, SvelteKit, Nuxt, Astro, Express, Fastify, Hono, Koa, node:http) or your OpenAPI description, reading files only, and writes `herewide.actions.json`: safe reads offered to everybody, everything else to nobody until you give it an access. Then the actions file and the one line that serves it, all recorded for exact removal; a re-run changes only generated blocks. `--dry-run` lists the exact files and lines. With `--from`, every operation of the description is named in the actions file itself. Nothing is sent anywhere. See [install-actions.md](install-actions.md).',
  'herewide actions check': 'Checks from the files alone what would be offered: access, risk, input, terms for a purchase, sensitive routes offered to everybody; and lists what is still to configure (`SITE_HOSTS`, `API_BASE_URL`, HereWide keys). `--verbose` lists every operation. Exit code 1 while something must be put right.',
  'herewide actions serve': 'For an app in any language, with no code: offers what you allowed in `herewide.actions.json` over REST, MCP and WebMCP from a small server beside your app. Listens on this machine only unless `HOST` says otherwise. Purchases and signed-in access need code, and it says so. See [any language](any-language.md).',
  'herewide actions try': 'Asks your running server what each way in (REST, OpenAPI, MCP, WebMCP, UCP) offers, and calls one read action the way an AI agent does. Never calls an action that changes something. Ends with what is connected and what still needs configuring, including whether the HereWide script is on your page (`--site-url`); `--verbose` adds every `herewide doctor` check.',
  'herewide actions remove': 'Takes out exactly what `herewide actions init` wrote, as recorded in `.herewide/install.json`: changed files back byte for byte, added files deleted; files you changed since are kept. `herewide remove` does the same.',
  'herewide mcp': 'A Model Context Protocol server on stdio, so an AI coding assistant can install and check HereWide in the project it is working on. Every tool that writes files does a dry run unless the assistant passes `apply: true`.',
  'herewide verify': 'Checks a "Continue with HereWide" sign-in issuer and, with `--redirect-uri`, your redirect address.',
  'herewide supabase': 'Prints the SQL that pins a Supabase project to one HereWide sign-in client, or with `--check-only` only its self-check. It prints; it runs nothing.',
  'herewide init': 'Writes "Continue with HereWide" sign-in files for Next.js or Express. `--scaffold` and `--starter-session` are for Next.js only.',
  'herewide --version': 'Prints the version.',
};

const r = spawnSync(process.execPath, [join(root, 'dist', 'main.js'), '--help'], { encoding: 'utf8' });
if (r.status !== 0) { console.error('dist/main.js --help failed. Run `npm run build` first.'); process.exit(1); }
const help = r.stdout.replace(/\r\n/g, '\n').trimEnd();
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

const lines = help.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('herewide '));
const used = new Set();
const sections = lines.map((line) => {
  const key = Object.keys(ABOUT).filter((k) => line.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  if (!key) { console.error(`No description for: ${line}\nAdd one to ABOUT in scripts/cli-reference.mjs.`); process.exit(1); }
  used.add(key);
  const usage = line.replace(/\s{2,}\(/, '\n  (');
  return `### \`${key.replace(/ [[]$/, '')}\`\n\n\`\`\`text\n${usage}\n\`\`\`\n\n${ABOUT[key]}\n`;
});
const unused = Object.keys(ABOUT).filter((k) => !used.has(k));
if (unused.length) { console.error(`These descriptions match no line of --help any more: ${unused.join(', ')}`); process.exit(1); }

const text = `# Command reference

Generated by \`npm run docs:cli\` from the real \`herewide --help\` of version ${version}. Do not edit by hand: change the command or \`scripts/cli-reference.mjs\`, then run it again.

Run every command as \`npx herewide …\` in your website's folder, or as \`herewide …\` once installed (\`npm install --save-dev herewide\`). Needs Node.js 22.12 or later.

## The three you need

\`\`\`bash
npx herewide install                          # find the site, approve in your browser, install
npx herewide doctor --site-url <your site>    # check that it works
npx herewide remove                           # undo exactly what install did
\`\`\`

## Every command

${sections.join('\n')}
## Environment variables

| Variable | Used by | What it is |
|---|---|---|
| \`HEREWIDE_ORIGIN\` | every command that talks to HereWide | The service address, as \`--origin\`. |
| \`HEREWIDE_API_KEY\` | \`install --wait\`, \`doctor --wait\`, \`crawlers import\` | A server API key. Keep it in the environment; never paste it into a chat or a command line that others can see. |
| \`HEREWIDE_NO_BROWSER\` | commands that ask for approval | \`1\`: print the address to open on another device instead of opening a browser here. |

Settings named \`ACTFOR_…\` instead of \`HEREWIDE_…\` (the product's earlier name) are still read.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done, or nothing needed doing. |
| 1 | Nothing was changed because something is missing or failed: no website found in the folder, a check that failed, an unknown option, or a write that could not finish (every file is put back). |
| 2 | The input was refused before anything ran: a folder that does not exist, a project key that is not valid, an unknown product, assistant or command. |

## The full \`--help\` output

\`\`\`text
${help}
\`\`\`
`;

if (process.argv.includes('--check')) {
  let current = '';
  try { current = readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch { /* missing counts as out of date */ }
  if (current !== text) { console.error('docs/cli-reference.md is out of date: run `npm run docs:cli`.'); process.exit(1); }
  console.log('docs/cli-reference.md matches `herewide --help`.');
} else {
  writeFileSync(file, text);
  console.log('Wrote docs/cli-reference.md.');
}
