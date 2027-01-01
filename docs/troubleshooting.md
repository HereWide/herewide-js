# Troubleshooting

Every message below is printed by the command itself, word for word. Find yours with your browser's search. Each message says whether anything was changed; when it says "Nothing was changed", your files are as they were.

After a command that failed, a line says where help is (`Help: https://herewide.com/developers/support`). `status`, `doctor`, `remove`, `actions check`, `actions try` and `actions remove` end with one line that starts with `Next:`: the command to run now, and why. "A person must do this" means that a script or a coding assistant cannot.

**Not sure where it stands?** `npx herewide status` (0.3.0-preview.1 or later) changes nothing and says it: see [below](#where-does-it-stand).

Still stuck? Run the same command with `--verbose`, then open an issue with the output (leave out keys), or ask at https://herewide.com/developers/support.

## Where does it stand

```text
HereWide in this folder: Express

AI agents
  Installed     yes          herewide.actions.json is here
  Configured    yes          1 action offered
  Reachable     no           no actions answer at http://localhost:3000/api/actions
  Seen working  not checked  your server does not answer
```

This is `npx herewide status`, here with a server that is not running. Give it your site's address with `--site-url`, and your running actions with `--url` where they are not at the address in the plan.

- "Not checked" means that nobody has seen it. It is neither yes nor no: whether a customer's own assistant works, only a person can show (`npx herewide actions try <address> --customer`).
- Exit code 1 means that something is left to do; 0 that nothing is, which is not the same as four times yes.
- For a script: `--json`, also with `actions check`, `actions try` and `install --products assistants`. See [JSON output](cli-reference.md#json-output). Any other command answers `--json works with: status, actions check, actions try, and install --products assistants. Nothing was changed.`

## Installing

### No website found in this folder

```text
No website found in this folder (no framework project, HTML page, template with a <head>, WordPress or Shopify theme). Nothing was changed.
Next: run the command in your website's own folder (the one with package.json or index.html), or pass it: npx herewide install --dir <folder>.
```

You are one folder too high or too low. `cd` into the folder that has your site's `package.json` (or `index.html`), or pass it with `--dir`. If your site really is something else, the message goes on to print the one line to add to the `<head>` of every page by hand.

### This folder holds more than one project

```text
This folder holds more than one project, and HereWide installs into one website at a time. Nothing was changed. Websites found:
  sites/shop (Vite)
  sites/web (Vite)
Next: run the command for the website you want, for example:
  npx herewide install --dir sites/shop
```

You are at the root of a repository with several projects. Run one of the commands it prints. `actions init` and `install --products assistants` write nothing there either: they say `This folder holds more than one project, and HereWide goes into one at a time. Nothing was written.` and list each folder with its command. "This folder holds several projects, and it is not certain which files are your website's" means the same: give your website's own folder with `--dir`. `doctor` says "This folder holds several projects" and takes `--dir` as well.

### … site found. Its pages are written again by every build

A site generator (Jekyll, Docusaurus and others) makes the pages anew each time, so a line in them would be lost. Nothing was changed. Put the text it prints into the file it names, yourself.

### Only emails, PDFs and the like were found

`Only emails, PDFs and the like were found (…), not a page that visitors open. Nothing was changed.` A tracking line does not belong in those files. Run the command in the folder that has your pages. When some files are pages and others are not, the install goes on and names what it left out: `Left out (emails, PDFs and the like, not pages visitors open): …`. If one of them is a page after all, add the line to it by hand.

### The only pages found are ones your build writes

`The only pages found are ones your build writes (…), so a line put there would be lost. Nothing was changed.` Run the command where the source of your pages is, not in the output folder. When it says that the pages have `their <head> inside PHP code`, add the line it prints to that code yourself.

### … found, but no website pages in this folder

```text
Express found, but no website pages in this folder. Nothing was changed.
Next: npx herewide actions init --dry-run   (what AI agents could do on this server; changes nothing yet)
```

This is your server, and the website line belongs in pages. Run `install` in the folder that has them, or go on with the `Next:` line if AI agents are what you came for.

### … does not exist, so nothing was installed

```text
<folder> does not exist, so nothing was installed.
Next: run the command inside your website's folder, or pass its folder with --dir <folder>.
```

The `--dir` you gave is wrong. Check it with `ls` (or `dir` on Windows). Exit code 2.

### That project key is not valid

```text
That project key is not valid. It is the public key from the HereWide dashboard (Install page): pk_ followed by 24 letters and digits. Never paste an API key.
```

Copy the key again from the website's Install page in HereWide, or leave `--project-key` out and approve in the browser instead. The project key starts with `pk_`. If you pasted something else (a server API key), treat that key as exposed: revoke it in HereWide and make a new one.

### This folder looks like … but the website you chose … is for …

```text
This folder looks like shop.example (…), but the website you chose, "Other site", is for other.example. Nothing was changed.
Next: run the command again and choose the website for shop.example, or add shop.example to "Other site" in HereWide (Settings). To install anyway: add --force-site.
```

You approved a different website in the browser. Run `npx herewide install` again and choose the right one. If the site really has a new address, add it to the website's Settings in HereWide first.

### Unknown product

```text
Unknown product: everything. Choose from: measurement, forms, errors, commerce, mcp, assistants (or all).
```

Use one of the names it lists, separated by commas: `--products measurement,forms`.

### Unknown option, or unknown command

```text
Unknown option: --dryrun. Did you mean --dry-run?
Nothing was changed. Every option: npx herewide --help
```

A typo, or an option that does not exist. The [command reference](cli-reference.md) explains each one.

| It says | What it is | Exit code |
|---|---|---|
| `Unknown option: …` | No such option. | 1 |
| `--dir needs a value after it.` | The option stands alone. Write its value after it. | 1 |
| `--dry-run takes no value: write it on its own.` | `--dry-run`, not `--dry-run=yes`. | 1 |
| `Unknown command: instal. Did you mean install?` | No such command. The same for a step of `actions`. | 2 |
| `Unknown feature: add skil. Did you mean add skill?` | The names after `add` are listed on the next line. | 2 |

`Unknown product: assistants`, or the whole help where you asked for `status` or `actions`: an older version ran. See which with `npx herewide --version`, and use `npx herewide@next` while this version is a preview.

### HereWide could not finish writing to your project

```text
HereWide could not finish writing to your project (…). Every file was put back exactly as it was, so nothing is changed.
Next: check that the folder and its files can be written (not read-only, disk not full, not open in another program), then run the same command again.
```

Close editors or build watchers that lock files (common on Windows), check the disk, then run the same command again.

### An earlier install here was stopped half-way

```text
An earlier install here was stopped half-way. HereWide put its file back exactly as it was and is starting again.
```

Nothing to do: a run was interrupted (Ctrl+C, a closed terminal) and this run tidied up first.

### The site's Content-Security-Policy blocks HereWide

```text
  IMPORTANT: this site sets a Content-Security-Policy that blocks HereWide until https://herewide.com is added (your security headers are yours to decide):
     _headers:2  add https://herewide.com to script-src
     _headers:2  add https://herewide.com to connect-src
```

The command never edits your security headers on its own. Add the address to the file and line it names, or run the install again with `--allow-csp` to let it add exactly that address (recorded, and taken out by `remove`). `--allow-csp` edits a policy set in your code, such as `next.config`; a policy in `_headers` or `.htaccess` you change yourself.

### The browser does not open

On SSH, in a container or without a desktop, run `HEREWIDE_NO_BROWSER=1 npx herewide install` and open the printed address on another device. Or skip the browser with `--project-key pk_…` from the website's Install page.

## Checking

`npx herewide doctor` prints one line per check, starting `ok`, `info`, `warn` or `FAIL`.

### no HereWide script found

```text
warn  index.html: no HereWide script found (run herewide install, or ignore if you add it another way)
```

Run `npx herewide install` in this folder. If you added the line another way (a tag manager, a theme setting), ignore it.

### … is not reachable

```text
FAIL  http://127.0.0.1:9 is not reachable
```

The command could not reach HereWide (shown here with an address that cannot be reached). Check your connection or proxy. If you set `--origin` or `HEREWIDE_ORIGIN`, check the address; leave both out to use https://herewide.com.

### Content-Security-Policy blocks the script

```text
FAIL  Content-Security-Policy blocks the script: add https://herewide.com to script-src
```

Your live site sends a policy that does not allow HereWide. Add the address to `script-src` (and `connect-src`) where your headers are set, or see the Content-Security-Policy entry above.

### --wait needs HEREWIDE_API_KEY

```text
--wait needs HEREWIDE_API_KEY (a server key for this project) set in the environment, never pasted in chat.
--wait needs the project key (--project-key, or HEREWIDE_PROJECT_KEY in the environment or herewide.env) and HEREWIDE_API_KEY (a server key for this project) to watch for your event.
```

The first is from `install --wait`, the second from `doctor --wait`, which also needs the project key.

Waiting for the first event reads it from HereWide, which needs a server key. Set `HEREWIDE_API_KEY` in your shell or CI secrets, or leave `--wait` out and check the website's page in HereWide instead.

### Trying it without test figures in the owner's dashboard

- **Nothing sent at all:** start your server without `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY`. Actions then need `standalone: true` in `createActions`: without it they are off in a file written by this version of `actions init`, and a file of your own stops the server at start-up; `reportOutcome` throws without the keys, so skip it as in [From an enquiry to a payment](getting-started.md#from-an-enquiry-to-a-payment). Leave the measurement line out when there is no project key.
- **To see it arrive:** make a second website in HereWide for trying things, and use its project key and its API key on your computer and on your test server. This is the sure way: its figures are its own.
- `data-environment="staging"` on the measurement line marks visits as a test site's, so that they stay out of comparisons between versions and of business results. It does not cover what your server reports: an outcome or an action sent with the owner's keys counts as real.
- Something was reported by mistake: send it again with its own `idempotencyKey`, `state: 'void'` and `correction: 'reported_in_error'`; no amount is needed.

### 127.0.0.1 is not one of the project's domains

In HereWide:

```text
127.0.0.1:3000 sent data and was refused: it is not one of this project’s domains.
```

From `doctor`:

```text
The project does not exist, or does not allow http://127.0.0.1:3000: check the key, and add 127.0.0.1:3000 to the project's domains (Settings)
```

A website in HereWide takes data only from the addresses in its Settings. `localhost:3000`, `127.0.0.1:3000` and `localhost:4000` are three different ones, port included. Open your site at the address that is listed. To try things on your own computer, add that address to the second website you made for it, not to the owner's.

## Removing

### No record of a HereWide install here

```text
No record of a HereWide install here (.herewide/install.json).
```

There is nothing recorded to undo in this folder. Check that you are in the folder you installed in. If `.herewide/install.json` was deleted, delete by hand the lines between `herewide:start` and `herewide:end`, and any line marked `herewide:import`.

The record stays on the computer HereWide was installed on, unless your repository keeps `.herewide/install.json`. In a colleague's copy, `herewide remove --products assistants` and `herewide actions remove` change nothing and name each line and file to take out by hand.

### `remove` changes nothing: your own code still needs HereWide

Where a line you wrote uses what HereWide would take out, nothing is changed: each such line is listed as `file:line`, and the command ends `Not finished` with exit code 1. Take those lines out, then run it again. Code you wrote by hand is listed, not removed: take it out before you uninstall the package, or your website does not start. Settings in `.env` that HereWide did not write are named, for you to delete.

### Still here, added by other HereWide commands

`remove` takes out what `install` and `actions init` recorded. What `setup`, `add skill` and the other `add` commands wrote stays, and is listed under this line with the command that takes it out. Files that `add <feature>` wrote have no such command: delete them by hand if you no longer use them.

## Letting AI agents in: `actions init`

### HereWide does not read … routes yet

```text
Found: NestJS, TypeScript.
HereWide does not read NestJS routes yet, so it cannot say what they do. Nothing was written.
```

The same for React Router and Remix. It goes on with the way that works today: see [frameworks](frameworks.md#nestjs-react-router-and-remix).

## herewide/actions

### Actions are off

```text
[herewide] Actions are off: <why>. Your website works as before.
```

The plan file (`herewide.actions.json`, or the OpenAPI file it names) is missing or wrong, or a key is: put right what `<why>` names and restart. An actions file written by an earlier version has no such line and stops the server instead: after upgrading, run `npx herewide actions init` once, and `npx herewide install --products assistants` again where customers' assistants are set up.

### HereWide Actions needs your project key

```text
HereWide Actions needs your project key: set HEREWIDE_PROJECT_KEY (pk_…). Or say createActions({ standalone: true }) to use it without HereWide.
```

Thrown at start-up by `createActions()` in a file of your own (in a file `actions init` wrote it is part of the `Actions are off` line above). Set `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` on the server, or choose standalone on purpose. Missing keys never switch the rules off silently.

### HereWide's address (HEREWIDE_API_URL or HEREWIDE_ORIGIN) must be https

```text
HereWide's address (HEREWIDE_API_URL or HEREWIDE_ORIGIN) must be https: your API key is sent there.
```

Only `localhost`, `127.0.0.1`, `[::1]` and `*.localhost` may use `http`.

### Send request_id (or the Idempotency-Key header)

```json
{"status":"invalid","message":"Send request_id (or the Idempotency-Key header): your own id for this request, the same one when you try again and a new one for a new order. Nothing new was done by this call.", …}
```

A request that changes something, from someone not signed in, needs an id of its own. Send a random id of at least 16 characters (a UUID), the same one on every retry. See [Idempotency](actions.md#idempotency-each-request-carried-out-once).

### There is no such action

```json
{"status":"invalid","message":"There is no such action."}
```

Either the name is wrong, or the action has no `access` yet: until its definition says who may call it, it is not offered at all.

### The rules of this business could not be checked just now

```json
{"status":"unavailable","message":"The rules of this business could not be checked just now, so nothing new was done by this call. Send exactly the same request again in a moment, with the same id."}
```

HereWide could not be reached, so nothing that changes something ran. Your server log (`onError`) says why. `await actions.check()` at start-up tells you whether the keys are right.

### AI assistants cannot act for your customers on this website yet

`npx herewide install --products assistants` says this when it cannot connect your customers' sign-in safely. It writes nothing, and ends with `What you can do now:`.

| It says | What to do |
|---|---|
| `it needs Next.js 16 or later` | Upgrade Next.js, rename `middleware` to `proxy`, then run it again. |
| `a sign-in kept in the browser only` | Keep the session in an httpOnly cookie that your server checks, then run it again. |
| `Clerk`, `Auth0`, `WorkOS`, `Kinde`, `Firebase` or `@fastify/session` | Use HereWide Actions, with `user` taken from that service's own check: [Clerk (and the other providers above)](frameworks.md#clerk-and-the-other-providers-above). |
| `no customer sign-in` | Offer what anybody may do: `npx herewide actions init --dry-run`. |
| `This website runs on Koa, and this command cannot connect customers' sign-in there by itself` | The same for Fastify, Hono, NestJS and others: only Next.js (App Router) and Express are connected for you. Add the lines by hand: [frameworks](frameworks.md#koa-fastify-and-hono-by-hand). |
| `there is no package.json here` | Run it in the folder of your website's server code: `--dir <that folder>`. |

### A CommonJS server needs Node.js 22.12

`… loads HereWide with require(), so your server needs Node.js 22.12 or later`: check the version your server runs before you release, or say it in `"engines"` in `package.json`.

### The package is not installed yet

`actions init` says when `herewide` is not in this project yet, and what to run: the code it writes imports it, so your website does not start without it.

### First: your website needs the herewide package

Before `Next:` the assistants' install may print a line that starts with `First:`, with a command under it. The code it writes imports `herewide/actions`, so without the package, or with an older one, your website does not start. Run that command first.

## Customers' assistants: going live, and "assistants are off"

### Going live

The install prints what your server needs once. Here it is again.

0. `herewide.actions.json`, and your OpenAPI file if the plan names one, go out with your build. Without them the actions are off.
1. `SITE_HOSTS`: your website's names, such as `shop.example,www.shop.example`: names only. The first is the address assistants use. In production assistants are off until it is set.
2. `HEREWIDE_GRANT_KEY`: a different key from the one on your computer. Make it with `npx herewide actions key --print`, where only you can see it. A new key later ends every permission your customers gave.
3. A place that keeps what customers allowed, that survives a release and is shared by all your servers. The small file in `.herewide/data` suits one server with a disk that stays (set `HEREWIDE_DATA_DIR` to a folder that survives releases). Serverless hosts and several servers need a shared database: [Stores](actions.md). With Supabase, apply the migration `herewide_actions`. The installer asks about this when it finds `vercel.json`, `.vercel`, `netlify.toml`, a wrangler or serverless file (these hosts keep no files: give `store` a database), or `fly.toml`, `render.yaml`, `railway.json`, `railway.toml`, `Procfile` or `Dockerfile` (each release usually starts from a clean copy: give `store` a database, or attach a disk and set `HEREWIDE_DATA_DIR` to a folder on it).
4. `herewide` in your website's `dependencies`, so that the server installs it.
5. If connected to HereWide: `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY`.
6. After deploying: `npx herewide actions check --url https://your-site.example/api/actions`, from your project's folder.

When assistants are off, your website works as before and your server's log says why, once, as your actions file is first loaded. The lines start with `[herewide]`.

### `actions try` or `actions check --url`: not reached, 421, or another address

| It says | What to do |
|---|---|
| `not reached: /.well-known/poppy.json, …` | Your server or a proxy answers that address itself. Pass `/.well-known/` on as you pass `/api/actions`. |
| `… answered 421: the server refuses that name, …` | The name you asked under is not in `SITE_HOSTS` where the server runs. Use one of those, or add this one there and restart. |
| `they are sent to another address: your website tells them that it is …` | The discovery document names another origin than the one you tried, for instance port 3000 from the plan while the site runs elsewhere. It comes from `SITE_HOSTS`, else from `PORT` and `apiBaseUrl` in `herewide.actions.json`: correct that and restart, or use the address it names. |

### AI assistants cannot sign in for your customers yet

The line reads `[herewide] AI assistants cannot sign in for your customers yet: <reason>. Your website works as before.`

| Reason | What to do |
|---|---|
| `not set on this server: …` | Set each name it lists on that server: `HEREWIDE_GRANT_KEY`, or `your website's address (SITE_HOSTS)`. |
| `your website's address is not an address` | The first name in `SITE_HOSTS` cannot be read as a host: it has `http://`, a path or a space in it. Write only the name, such as `shop.example`. |
| `your website's address has to be https` | Serve the site over https. Plain http works only for this computer. |
| `HEREWIDE_GRANT_KEY is not a key that npx herewide actions key made` | Make one with that command. Copy the whole line. |
| `the plan does not say where your customers sign in` | In `herewide.actions.json`, set `"website": { "signIn": "/login?next={return}" }` to your sign-in page. |
| Anything else | It is the error from your own code or settings, such as your customers file. Fix it and restart. |

### `SITE_HOSTS` is not read as your name

`https://shop.example` is read as `shop.example`. With `http://` (but for this computer's own names), a path or a space, assistants are off and the log says `your website's address is not an address (SITE_HOSTS holds names only, …)`. Write the name alone, such as `shop.example` or `shop.example:8443`.

### Parts that are left off

| Line | What to do |
|---|---|
| `Left out of what assistants may use: <area>: …` | Put that area right in `herewide.actions.json`, as it says. The others still work. |
| `In the plan, area <area>: nothing here reads "…", so what it says is not used` | A misspelt word in that area (or one that belongs in your code). The area is still offered. Correct or remove it. |
| `Signing in with another account is off: …` | Only that sign-in is off. Fix the `signInWith` settings. |
| `Accounts for AI agents are off: …` | Only agents' own accounts are off. Fix what it names. |
| `"timeZone" is not one, such as Europe/London: days and times are shown in UTC.` | Correct `timeZone` in the plan. |
| `\`store\` was given to assistants() itself, where it is not used: …` | Return `store` from `customers()` instead. |

### An assistant was asked to sign in although its customer had allowed it

The log names the area: `website.<area>: <page> asked an assistant to sign in, although its customer had allowed it.` Most likely a sign-in check in front of the handler answered first: put `connect()` before that check ([pages behind a sign-in check](frameworks.md#your-pages-behind-a-sign-in-check)). If the page is not wired up at all, wire it, or take it out of the area.

### What your customers allow is kept in this process only

`[herewide] What your customers allow is kept in this process only: <why>. A restart ends it.`

The reason is a host that keeps no files between requests (Vercel, Netlify, AWS Lambda, Cloud Run, Azure Functions, Cloudflare Pages), a Node.js without SQLite (22.13 or later has it), or a folder that cannot be written. Give `customers()` a database `store`, or on one server set `HEREWIDE_DATA_DIR` to a writable folder that stays. The installer takes `HEREWIDE_DATA_DIR` as an answer only when it gives a full path, such as `/data/herewide`, in `.env`, `.env.production` or your host's own file; `.env.local` is for this computer only.

### The file that keeps what your customers allow is there and cannot be opened

No assistant is let in until it opens, so that nothing you or a customer stopped comes back. Bring the file back from a copy. If it came along with a release, leave `.herewide/data` out of the release and point `HEREWIDE_DATA_DIR` at a folder that stays.

### This Redis may push entries out when it is full

Set `maxmemory-policy` to `noeviction` for the Redis that `redisStore` uses. A request whose entry is pushed out can be carried out a second time.

### Assistants are told: This business does not accept grants just now

Your code called `grants.disable()`. `grants.enable()` turns them on again.

### Behind a proxy that ends https

Your server gets plain `http` from nginx, a load balancer or a tunnel. HereWide learns your public address in two ways:

- **From your settings, never from a request:** the address assistants are given for the sign-in and the permission. It is `grants.audience` in `createActions`, or, in the files the installer wrote, `https://` and the first name in `SITE_HOSTS`. Set it to what customers type, not to the inner address.
- **From the request's headers:** whether a browser's request comes from your own pages, and whether it is for your website.

| It answers | Why | What to do |
|---|---|---|
| 421, `This host is not served here.` | `Host` is not in `hosts` (`SITE_HOSTS`). The proxy put its own name there. `X-Forwarded-Host` is not used for this check. Your server's log names it once: `A request came for "…", which is not one of this website's names` | Let the proxy pass on the visitor's `Host`, or add the name the log gives to `SITE_HOSTS` |
| 403, `Requests from other websites are not accepted here.` | The browser says `https://…` and your server believes it is `http://…` | Let the proxy send `X-Forwarded-Proto` |

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

The proxy must set these two itself, as here, so that a visitor cannot choose them. The `/.well-known` addresses have to reach your server as well: a proxy that passes on `/api` alone hides the sign-in from assistants. The two answers above are tested; this nginx file itself was not run.

## Node.js

The command needs Node.js 22.12 or later; the actions example needs 22.13 or later. Check with `node --version`, and update from https://nodejs.org or your version manager.
