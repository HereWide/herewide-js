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
  'herewide install [': `Finds the website in the folder, asks you to approve in your browser (or takes \`--project-key\`) and adds HereWide: one \`<script>\` line in the site's \`<head>\`, or one new file for Next.js Pages Router, Nuxt and WordPress. Every change is recorded in \`.herewide/install.json\` with the exact earlier contents of each file. Running it again changes nothing. In a folder of several projects, or one whose pages a build writes, it changes nothing and says which command or file to use (exit code 1).

| Option | What it does |
|---|---|
| \`--project-key pk_…\` | Your public project key (\`pk_\` and 24 letters and digits, from the Install page in HereWide). Skips the browser. Never paste an API key here. |
| \`--products <list>\` | What to install: \`measurement\` (default), \`forms\`, \`errors\`, \`commerce\`, \`mcp\`, or \`all\`; or \`assistants\`, on its own (below). Run again with another product to add it later. |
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
  'herewide install --list': 'Says what kind of site this is and what is installed, and the next command (with `npx`): where HereWide is already installed, `npx herewide status`. It does not suggest the assistants install on a framework that install refuses. Changes nothing.',
  'herewide remove': `Undoes exactly what \`install\` recorded: every file it edited goes back byte for byte, every file it added is deleted. If you have edited one of those files since, your edits stay and only HereWide's lines come out. A file it added that your own code uses, such as \`lib/herewide.ts\`, stays as well: the removal names each line that uses it. Where your own lines still need what would be taken out of the actions or assistants, nothing of those is changed: each line is listed as \`file:line\`, and it ends \`Not finished\` with exit code 1. Code you wrote by hand is listed, not removed: take it out before you uninstall the package.

| Option | What it does |
|---|---|
| \`--products <list>\` | Remove only these products. |
| \`--dry-run\` | Shows what would be removed. Changes nothing. |
| \`--offline\` | Uses no network. A sandbox shop made by \`--products commerce\` stays connected; the command prints how to disconnect it later. |
| \`--keep-shop\` | Leaves the sandbox shop connected. |`,
  'herewide doctor [': 'A read-only check that the installation is in place and working. `--wait` waits for a first event to arrive (`--wait-seconds`, default 120); it needs the project key and `HEREWIDE_API_KEY`. Its last line is the one next step.\n\nThe project key is taken from `--project-key`, else from `HEREWIDE_PROJECT_KEY` in the environment, else from `herewide.env`, `.env.local` or `.env` in the folder. It says which it used and never shows the key. Only that key is read from a file: an address there is named, not used. `localhost` and `127.0.0.1` are different names to HereWide: where the project lists one and you give the other, it says which one to use. With your actions on the website it checks those too (`--url`: their running address).',
  'herewide status': `Where the installation in this folder stands, and the one thing to do next. Changes nothing. For each thing installed here it answers four questions with yes, no or not checked:

| | Yes means |
|---|---|
| Installed | HereWide's lines are in this project. |
| Configured | The project in HereWide accepts your site and a product is on; for agents, something is offered and nothing has to be put right. |
| Reachable | HereWide answers and your live page has the line (\`--site-url\`); for agents, your running app answers (\`--url\`). |
| Seen working | A visit has arrived (needs \`HEREWIDE_API_KEY\`); for agents, the running app offers what the plan says. A visit does not show that forms, errors or MCP measurement work: with one of those installed it stays "not checked" until HereWide says it has received something from it (for forms no command can show it). A sandbox shop has a check of its own, \`herewide doctor --commerce\`. A customer's own assistant is only ever seen working with \`herewide actions try … --customer\`, by a person, so for those it stays "not checked". |

The project key is found as \`herewide doctor\` finds it, and the answer says where. Actions that you wrote in code (\`createActions\` in a file of your own, no \`herewide.actions.json\`) count as installed, and the file that holds them is named.

It also says when what is installed was written by an earlier version, and which command shows what this one would change. Exit code 0 only when nothing is left to do now, also in "Still to configure" of \`actions check\`; \`SITE_HOSTS\`, which belongs to the server you go live on, is named under "Before it goes live" and does not count. Exit code 0 does not mean that all four answers are yes: read them. \`--json\`: see [JSON output](#json-output).`,
  'herewide setup': 'Writes the server-side files that more products need, in an existing project, without moving anything the site already has. Next.js is the only server framework it writes code for; for anything else it prints what to add. A file without its marker line (yours) is never overwritten or removed. `--remove` takes its files out again.',
  'herewide add skill': 'Teaches your AI coding assistant to install HereWide: writes the instructions where each assistant reads them (`.claude/skills`, `.agents/skills`, `AGENTS.md`, `.cursor/rules`, `GEMINI.md`). `--remove` takes them out.',
  'herewide add mcp': 'Measures your own MCP server. Needs `@herewide/sdk-mcp`, which is not on npm yet; the command says so before changing anything.',
  'herewide add commerce': 'Makes your shop ready for AI assistants to buy from, in the sandbox only: no real money moves. `--sample` writes a working sample catalogue; `--verify` ends with one sandbox purchase; `--remove` takes out what it wrote.',
  'herewide add order-status': 'Writes the files for one customer feature (order status, returns, changing a booking, subscriptions, an account area) into a Next.js App Router site. You fill in the marked functions over your own data. A file you changed is never overwritten. The files import `@herewide/sdk-server`, which is not on npm yet.',
  'herewide add --check': 'Says what those features still need: the settings, the functions you have not filled in, and, with `--site-url`, whether the webhook answers. Changes nothing.',
  'herewide login --commerce': 'Creates or updates the sandbox shop after the business owner approves one code in their browser. The shop\'s secret goes to `.env`, never to the screen or `.env.example`.',
  'herewide add buyer': 'Gives an AI assistant\'s buying agent its own sandbox key. The owner chooses its budget and limits in the browser; the command cannot. The key is written to `.env` and never printed. `--remove` revokes it.',
  'herewide doctor --commerce': 'Checks the shop set up by `add commerce` and makes one sandbox purchase.',
  'herewide crawlers import': 'Reads a web server access log (Common or Combined format, Vercel log drain JSON, Cloudflare Logpush JSON) and sends only the lines of crawlers and bots to HereWide. People\'s lines are counted and dropped on your machine. `--no-ip` keeps client addresses from leaving it. Needs `HEREWIDE_API_KEY`.',
  'herewide actions init': 'Finds your routes (Next.js, SvelteKit, Nuxt, Astro, Express, Fastify, Hono, Koa, node:http) or your OpenAPI description, reading files only, and writes `herewide.actions.json`: safe reads whose own code plainly answers JSON offered to everybody, everything else to nobody until you give it an access. Then the actions file and the one line that serves it, all recorded for exact removal; a re-run changes only generated blocks. `--dry-run` lists the exact files and lines. With `--from`, every operation of the description is named in the actions file itself. Nothing is sent anywhere. The routes of NestJS, React Router and Remix are not read yet: it says so, names the way that works today, and writes nothing. In a repository root that holds several projects it writes nothing and lists the folders to give to `--dir`. It reads the port your website listens on, and says when that is a guess: then write your address as `apiBaseUrl` in `herewide.actions.json`. With `--dry-run --verbose` it prints every line as a patch, with text of yours hidden. It says when the `herewide` package is not installed in the project yet, and, for a CommonJS server, that Node.js 22.12 or later is needed. Where your customers sign in, it also names the command for their own assistants. See [install-actions.md](install-actions.md).',
  'herewide actions check': 'Checks from the files alone what would be offered: access, risk, input, terms for a purchase, sensitive routes offered to everybody; and lists what is still to configure (`SITE_HOSTS`, `API_BASE_URL`, HereWide keys). `--verbose` lists every operation. Exit code 1 while something must be put right.\n\n`Result: ready` appears only where nothing is left open and the wiring was seen in the simple lines HereWide itself writes. What the files cannot show is listed as `Not checked:` (and as `notChecked` in `--json`), with the command that shows it in your running website. With areas of your website offered: on Express it compares the order of `assistantsFirst`, your session and the line that serves the actions, where each stands there once and plainly; a line in a condition, at an address of its own or below code it cannot read is not checked, nor is anything you wrote by hand on Koa, Fastify or Hono. With `--url` the running server decides: where it does not answer as HereWide does, the result is `not ready`, with exit code 1; where nothing answers at all, the running app is not checked. A missing grant key also keeps it from saying ready, and a plan without `"json": true` for an area where your app answers 415 to anything but JSON is reported as a problem.\n\nWhat it does not see: a grant key in `.env` is accepted even if your server never loads that file (only `--url` against the running server shows that); with nothing offered it says `ready (nothing offered yet)`; request fields declared only in a validation schema (Zod, for example) are not read, and the installer says so. `--url` is the address of your running actions, when it is not the one in the plan. Actions written in code need no plan: it names the file that holds them, lists what can be read there and, with `--url`, asks the running server; what is only for signed-in customers is said to be so, not missing. `--json`: see [JSON output](#json-output).',
  'herewide actions serve': 'For an app in any language, with no code: offers what you allowed in `herewide.actions.json` over REST, MCP and WebMCP from a small server beside your app. Listens on this machine only unless `HOST` says otherwise. Purchases and signed-in access need code, and it says so. See [any language](any-language.md).',
  'herewide actions try': 'Asks your running server what each way in (REST, OpenAPI, MCP, WebMCP, UCP) offers, and calls one read action the way an AI agent does. Never calls an action that changes something. Where your customers can let their own assistants in, it also shows one working from end to end: a test assistant in the terminal asks your website for one area that only looks, you sign in to your own website as a test customer and press Allow, it opens that page as an assistant does and gives the permission back. At a terminal this is offered by itself; `--customer` asks for it, `--no-customer` leaves it out. An AI assistant or a script that runs the command is given the address to pass on and is never asked to allow anything. Until a customer has allowed one, customers\' assistants are listed as "set up and answering, not yet seen working", never as connected. Ends with what is connected and what still needs configuring, including whether the HereWide script is on your page (`--site-url`); `--verbose` adds every `herewide doctor` check. Exit code 0 says that your server answers as it should, not that a customer\'s assistant was seen working. `--json`: see [JSON output](#json-output).',
  'herewide actions remove': 'Takes out exactly what `herewide actions init` wrote, as recorded in `.herewide/install.json`: changed files back byte for byte, added files deleted; files you changed since are kept. `herewide remove` does the same.',
  'herewide install --products assistants': 'Lets your customers\' own AI assistants use your website, on the sign-in it has already (express-session, Passport, Supabase Auth; for another it names what you write). It finds the pages your signed-in customers have and lists them in `herewide.actions.json`, each offered to nobody until you change it. It prints one line for each page it leaves out, with why; a technical address such as `/healthz` is not listed among your customers\' pages. `--dry-run` shows it all and writes nothing; with `--verbose` it shows every line as a patch. It connects Next.js (App Router) and Express by itself; on another framework it writes nothing and names [the lines to add by hand](frameworks.md#koa-fastify-and-hono-by-hand). In a repository root that holds several projects it writes nothing and lists the folders to give to `--dir`. `--json`: see [JSON output](#json-output). `herewide remove --products assistants` takes out exactly what was written, and changes nothing while a line you added by hand still needs it. See [your customers\' own assistants](customers-assistants.md#let-your-customers-own-ai-assistants-use-your-website).',
  'herewide actions connect': "Connects the actions on this website to your HereWide account: then every action, booking and confirmed result is seen there, and your rules decide, without a release. It signs you in through the browser, opens the page where you make a server key with the two permissions it needs, takes the key at the terminal without showing it, checks it with HereWide, writes `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` next to your other secrets and takes `standalone: true` out of your actions file. Where no browser can be opened, or nobody sits at a terminal, there are two ways, and it says both: the owner runs it at their own terminal, or you set `HEREWIDE_ORIGIN`, `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` from the owner's `herewide.env` where your server reads its settings and run it again. Taking `standalone: true` out by hand comes after the settings: without that line, and until the two keys are set, the actions are off (an actions file written by this version), or your server does not start (an earlier version's file, or your own). Actions in a file of your own it does not change; it says what to do there. A key that HereWide does not accept changes nothing. `herewide actions remove` takes the settings out too; revoke the key in HereWide.",
  'herewide actions key': 'Makes the key that signs your customers\' permissions and puts it in `.env` as `HEREWIDE_GRANT_KEY`, never on the screen. A key that is there already is left alone. `--print` shows a new one instead and writes nothing: for your production server, where only you can see it. (Accepted, not listed by `--help`.)',
  'herewide actions schema': 'Prints the one table and two functions in which permissions are kept in a Supabase project. It prints; it runs nothing.',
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
  return `### \`${key === 'herewide add order-status' ? 'herewide add <feature>' : key.replace(/ [[]$/, '')}\`\n\n\`\`\`text\n${usage}\n\`\`\`\n\n${ABOUT[key]}\n`;
});
const unused = Object.keys(ABOUT).filter((k) => !used.has(k));
if (unused.length) { console.error(`These descriptions match no line of --help any more: ${unused.join(', ')}`); process.exit(1); }

const text = `# Command reference

Generated by \`npm run docs:cli\` from the real \`herewide --help\` of version ${version}. Do not edit by hand: change the command or \`scripts/cli-reference.mjs\`, then run it again.

Run every command as \`npx herewide …\` in your website's folder, or as \`herewide …\` once installed (\`npm install herewide@next\` while this version is a preview; in \`dependencies\`, not \`devDependencies\`, where your server's code uses it). Needs Node.js 22.12 or later.

## The ones you need

\`\`\`bash
npx herewide install                          # find the site, approve in your browser, install
npx herewide doctor --site-url <your site>    # check that it works
npx herewide remove                           # undo exactly what install did
npx herewide status                           # at any time: where it stands, and what is next
\`\`\`

## Every command

${sections.join('\n')}
## JSON output

\`herewide status\`, \`herewide actions check\`, \`herewide actions try\` and \`herewide install --products assistants\` take \`--json\`: one JSON object on standard output and nothing else, also when the command fails or an option is mistyped. It may stand before the command or anywhere after it. The exit code is the same as without it. With anything else, \`--json\` is refused (exit code 2) and nothing is changed. Nobody is asked a question; with \`try --customer\` the address a person has to open is on standard error.

| Field | What it is |
|---|---|
| \`command\`, \`version\` | The command, and the version of herewide that ran. |
| \`ok\`, \`exitCode\` | Whether the exit code is 0, and the exit code. |
| \`error\`, \`help\` | Only after a failure: what went wrong, where the command stopped early; and where help is. |
| \`next\`, \`nextWhy\`, \`nextNeedsPerson\` | The next command, or for \`install\` the commands in their order (an empty list: nothing is left, or no command does it), why, and whether only a person can do it. An assistant passes that one on. |
| \`dryRun\`, \`writes\` | \`check\` and \`try\` never write: \`false\` and an empty list. For \`install\`: whether it was a dry run, and each file with \`path\`, \`new\`, \`lines\` (how many) and \`what\`. |
| \`offered\`, \`areas\` | What AI agents may use, and the areas of your website open to a customer's own assistant. \`check\` gives each action's \`name\`, \`access\` and \`risk\` (\`null\` where your code sets it), also without a \`herewide.actions.json\`; \`try\` gives names. For \`install\`, \`areas\` is every area found, each with its pages, and \`offered\` the names of those that are open. |
| \`needsDecision\` | Reads that were found and that only the owner can judge: offered to nobody until then. |
| \`connected\` | What was seen working in this run. |
| \`setUpNotSeen\` | What is set up and has not been seen working: your customers' assistants, until a customer has allowed one. |
| \`todo\`, \`notChecked\` | What is still to configure, and what could not be seen from here. |
| \`mustFix\`, \`areasWaiting\`, \`running\` | \`check\` only: what has to be put right first, how many areas were found and are offered to nobody, and what the running app answered. |
| \`writtenIn\` | \`check\` only, where the actions are written in code: the files that hold them. |
| \`address\` | \`try\` only: the address that was asked. |
| \`signIn\`, \`notOpened\`, \`toAdd\`, \`notes\`, \`keptIn\`, \`settings\`, \`steps\`, \`patch\`, \`canDoNow\` | \`install\` only: the sign-in found, areas asked for and not opened (with why), what you add by hand, notes, where permissions are kept, the names of the settings (never a value), every step in words, every line it would write (\`--dry-run --verbose\`; \`patchApplies\` says whether \`git apply --unidiff-zero\` can take it, \`patchHides\` names the files in which text of yours is hidden), and what works today where assistants cannot. Its \`areas\` and \`needsDecision\` say what was found and what only the owner decides. |
| \`leftOut\` | \`install\` only: each page left out, with why. |
| \`installed\`, \`configured\`, \`reachable\`, \`confirmed\` | \`status\` only: \`yes\`, \`no\` or \`not checked\`, the weakest answer of all \`parts\`. |
| \`projectKeyFrom\`, \`notes\` | \`status\` only: where the project key came from, in words (never the key; \`null\`: none), and what else was found out about it. |
| \`parts\`, \`products\`, \`site\`, \`upgrade\` | \`status\` only: the same four answers with the reason for each thing installed, what is recorded here, the kind of site, and an upgrade that is waiting (or \`null\`). |
| \`beforeLive\` | \`status\` only: what to set on the server you go live on. |

No output holds a secret or what your server answered to a call.

## Settings

Environment variables that the command reads:

| Variable | Used by | What it is |
|---|---|---|
| \`HEREWIDE_ORIGIN\` | every command that talks to HereWide; your actions, where \`HEREWIDE_API_URL\` is not set | The service address, as \`--origin\`. |
| \`HEREWIDE_API_KEY\` | \`status\`, \`doctor\`, \`install --wait\`, \`crawlers import\`, \`mcp\` | A server API key. Keep it in the environment; never paste it into a chat or a command line that others can see. |
| \`HEREWIDE_NO_BROWSER\` | commands that ask for approval | \`1\`: print the address to open on another device instead of opening a browser here. |
| \`HEREWIDE_API_URL\` | the same, after \`HEREWIDE_ORIGIN\` | The service address; it goes first in your running actions. |
| \`HEREWIDE_PROJECT_KEY\` | \`doctor\`, \`status\`, \`actions check\`, \`actions try\`, \`mcp\` | Your public project key (\`pk_…\`). \`doctor\`, \`status\` and \`actions try\` also read it from \`herewide.env\`, \`.env.local\` or \`.env\`. |
| \`HEREWIDE_NPM_REGISTRY\` | commands that need a second package | The npm registry to ask whether it is there. Default: npm's own. |
| \`HEREWIDE_MCP_PACKAGE\` | \`add mcp\`, \`install --products mcp\` | As \`--package\`. |
| \`CI\` | every command | When set, no question is asked and no browser is opened. |

And that your website reads while it runs, where HereWide's code is in it:

| Variable | What it is |
|---|---|
| \`HEREWIDE_PROJECT_KEY\`, \`HEREWIDE_API_KEY\` | Written by \`actions connect\`. The second is secret. |
| \`HEREWIDE_GRANT_KEY\` | Secret. Signs what your customers allow their assistants. Made by \`install --products assistants\` or \`actions key\`. |
| \`HEREWIDE_DATA_DIR\` | The folder where your customers' permissions are kept, when not in a database. Default \`.herewide/data\`. |
| \`SITE_HOSTS\` | The names your site answers to, such as \`shop.example,www.shop.example\`. Set it before you go live. |
| \`API_BASE_URL\` | Where your own app answers, as the server itself reaches it. |
| \`API_AUTHORIZATION\`, \`PORT\`, \`HOST\` | \`actions serve\`: the credential sent to your API (secret), and where it listens. |
| \`HEREWIDE_RELEASE\`, \`HEREWIDE_ENVIRONMENT\` | The version and environment shown in HereWide; \`VITE_HEREWIDE_RELEASE\` with Vite, \`PUBLIC_HEREWIDE_RELEASE\` with Astro. |
| \`CHATGPT_CLIENT_ID\`, \`CLAUDE_CLIENT_ID\` | Only if customers sign in with those accounts; each with its \`…_CLIENT_SECRET\`. |

Files it writes:

| File | What it is |
|---|---|
| \`.herewide/install.json\` | What was changed, for exact removal, and the version that wrote each product. No secret. Commit it, so that a colleague can remove HereWide too. |
| \`.herewide/pending.json\` | Only while files are written: what puts them back after a stop half-way. |
| \`.herewide/saved\`, \`.herewide/removed\` | Copies of your own changes, kept when HereWide's files had to go. |
| \`herewide.actions.json\` | What AI agents and customers' assistants may do. Yours to review. |
| \`herewide.openapi.json\` | Your API's description, for \`actions serve\`. |
| \`actfor.commerce.json\`, \`actfor.buyer.json\` | The sandbox shop and the sandbox buying agent. No secret. |
| \`.env\` or \`.env.local\` | Your secrets, beside your own. Never committed, never printed. |

Settings named \`ACTFOR_…\` instead of \`HEREWIDE_…\` (the product's earlier name) are still read.

## Exit codes

After every failure the output names where help is (\`Help: …\`). \`status\`, \`doctor\` (not \`--commerce\`), \`remove\`, \`actions check\`, \`actions try\` and \`actions remove\` end with one line that starts with \`Next:\`.

| Code | Meaning |
|---|---|
| 0 | Done, or nothing needed doing. |
| 1 | Something is missing or failed: no website found in the folder, a check that failed, an unknown option, or a write that could not finish (every file is put back). \`status\`: something is left to do. |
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
