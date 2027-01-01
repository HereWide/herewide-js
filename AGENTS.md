# Instructions for AI coding assistants

This repository is the `herewide` package (Apache-2.0): the command line and `herewide/actions`. Adding it to a website is described below. Changing this repository is at the end.

## Which does the person want?

| What the person asks for | First command (writes nothing) | Needs |
|---|---|---|
| "Let my customers' assistants book on my site": customers sign in, and their own assistant (Claude, ChatGPT, Codex and others) acts on their account | `npx herewide@next install --products assistants --dry-run` | herewide 0.3.0-preview.1 or later |
| "Make my website work with AI agents": anybody's agent looks up, asks or books, with no customer account | `npx herewide@next actions init --dry-run` | herewide 0.2.2 or later (not 0.2.0) |
| "Show me what each change does": visits, results and speed | `npx herewide install --list` | a HereWide account |

The first two are free and need no account. `herewide@next` is a developer preview: it may not be on npm yet, and it is not yet for a website that takes real orders. If npm does not have it, tell the person and stop. Do only what the person asked for. If it is not clear which, ask.

## Customers' own assistants

Needs herewide 0.3.0-preview.1 or later. That is a developer preview, and it may not be on npm yet: the normal version there (`npm install herewide`) is 0.2.0, which does not have it. Not yet for a website that takes real orders. Tested with OpenAI's Codex on test websites; not yet tried with the Claude or ChatGPT apps.

It works where your site's own server code is JavaScript or TypeScript and the server checks who is signed in. The installer connects Next.js (App Router) and Express by itself; on another server, such as Koa, Fastify, Hono or NestJS, it writes nothing and names the chapter of the package's framework guide with the lines to add by hand. Some sign-ins need Next.js 16. The installer cannot connect Clerk, Auth0, WorkOS, Kinde or server-side Firebase by itself: it says so, and points to the few lines you add, in the package's framework guide (not tried with a real project of theirs). A sign-in only the browser knows cannot be connected. An assistant that registered itself can look and change what the customer allowed; it cannot buy, which needs an assistant with a key of its own.

1. Look first: `npx herewide@next install --products assistants --dry-run`. It names the sign-in it found, the areas of the site that belong to a signed-in customer and every file it would change. It writes nothing. If it fails, or does not know `assistants`, tell the person and stop. Do not write sign-in or OAuth code by hand in its place. Where it says "not yet", show the person what it prints under "What you can do now" and follow that with their agreement.
2. Show the person the areas in plain words (which only look, which change something, which cost money) and ask which an assistant may use. Never choose for them, and never pass `all` unless they said all. An area that costs money or looks sensitive stays closed until they have done what the command asks.
3. `npx herewide@next install --products assistants --offer <the areas they chose> --dry-run`. Show the changes; with `--verbose` it prints every line as a patch.
4. On their yes, `npm install herewide@next`, then `npx herewide install --products assistants --offer <the areas they chose>`. Then do what it lists under "For you to add", and put its questions to the person. It puts a signing key with the site's other secrets: never print, read out or commit it.
5. Start the site, then `npx herewide actions check` and `npx herewide actions try <the site's address on this computer>/api/actions`.
6. Only a person can show that it works: run `npx herewide actions try <the same address> --customer`, give them the address it prints, and wait while they sign in to their own website as a test customer and press Allow. Never sign in or press Allow for them, and never ask for a password. Say "seen working" only when `try` says so.
7. Tell the person: what a customer can now let an assistant do, as far as `try` showed it; that this preview is not yet for a website that takes real orders; that customers see and stop their assistants at `/api/actions/oauth/permissions`; that it goes live with their next deployment and the server settings the command named, provided `herewide.actions.json` is deployed with the build (without it, or without a setting, assistants are off, the website works as before, and the server's log says why); and that `npx herewide remove --products assistants` takes it out.

More: docs/customers-assistants.md

## Agents with no customer signed in

1. `npx herewide@next actions init --dry-run` (the command needs 0.2.2 or later; npm's 0.2.0 has only the library). Show the person what it would offer and what waits for them.
2. On their yes, `npm install herewide@next`, then `npx herewide actions init`, then `npx herewide actions check` until it reports no problem.
3. Start the site, then `npx herewide actions try <its address>/api/actions`. Say it works only for what `try` shows.
4. `npx herewide actions remove` takes it out.

More: docs/actions.md

## Where it stands, and what is next

At any time, `npx herewide status` (herewide 0.3.0-preview.1 or later; `npx herewide@next status` where the package is not installed) says where it stands and changes nothing. For each thing installed: installed, configured, reachable, seen working, each "yes", "no" or "not checked". "Not checked" is not yes: say it as it is. Exit code 0 means that nothing is left to do now, not four times yes.

- Do what the last line says, `Next: …`. Where it says "a person must do this", ask the person and wait. The same line ends `doctor`, `remove`, `actions check`, `actions try` and `actions remove`.
- `--json` gives one JSON object and the same exit code, with `status`, `actions check`, `actions try` and `install --products assistants` only. Read `ok`, `next` (commands, in order), `nextWhy`, `nextNeedsPerson` and, after a failure, `error`.

Every message, with what to do: docs/troubleshooting.md

## Measurement

`npx herewide install --list`, then `npx herewide install --dry-run`; run without `--dry-run` only on the person's yes. Check with `npx herewide doctor --site-url <their site>`. Undo with `npx herewide remove`.

## Never

- Never give anything the site protects an access, or set `exposeProtected`, without the owner saying so for that operation.
- Never approve, sign in or press Allow for the owner or a customer.
- Never ask for, print or commit a password, API key, token or signing key.
- Never say it works before the command that checks it has shown it.

What the commands write and send: docs/security.md

## Changing this repository

`npm ci`, then `npm run typecheck`, `npm test` and `npm run build`. Every claim in docs/claims.md has a test: keep it true. The package has no runtime dependencies; add none. See CONTRIBUTING.md.
