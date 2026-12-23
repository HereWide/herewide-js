# Troubleshooting

Every message below is printed by the command itself, word for word. Find yours with your browser's search. Each message says whether anything was changed; when it says "Nothing was changed", your files are as they were.

Still stuck? Run the same command with `--verbose`, then open an issue with the output (leave out keys), or ask at https://herewide.com/developers/support.

## Installing

### No website found in this folder

```text
No website found in this folder (no framework project, HTML page, template with a <head>, WordPress or Shopify theme). Nothing was changed.
Next: run the command in your website's own folder (the one with package.json or index.html), or pass it: npx herewide install --dir <folder>.
```

You are one folder too high or too low. `cd` into the folder that has your site's `package.json` (or `index.html`), or pass it with `--dir`. In a monorepo, that is the app's own folder, not the repository's root. If your site really is something else, the message goes on to print the one line to add to the `<head>` of every page by hand.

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
Unknown product: everything. Choose from: measurement, forms, errors, commerce, mcp (or all).
```

Use one of the names it lists, separated by commas: `--products measurement,forms`.

### Unknown option

```text
Unknown option '--nonsense'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- "--nonsense"
```

A typo, or an option of another command. `npx herewide --help` lists every option; the [command reference](cli-reference.md) explains them. Exit code 1.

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
--wait needs --project-key and HEREWIDE_API_KEY (a server key for this project) to watch for your event.
```

The first is from `install --wait`, the second from `doctor --wait`, which also needs the project key.

Waiting for the first event reads it from HereWide, which needs a server key. Set `HEREWIDE_API_KEY` in your shell or CI secrets, or leave `--wait` out and check the website's page in HereWide instead.

## Removing

### No record of a HereWide install here

```text
No record of a HereWide install here (.herewide/install.json).
```

There is nothing recorded to undo in this folder. Check that you are in the folder you installed in. If `.herewide/install.json` was deleted, delete by hand the lines between `herewide:start` and `herewide:end`, and any line marked `herewide:import`.

## herewide/actions

### HereWide Actions needs your project key

```text
HereWide Actions needs your project key: set HEREWIDE_PROJECT_KEY (pk_…). Or say createActions({ standalone: true }) to use it without HereWide.
```

Thrown at start-up by `createActions()`. Set `HEREWIDE_PROJECT_KEY` and `HEREWIDE_API_KEY` on the server, or choose standalone on purpose. Missing keys never switch the rules off silently.

### HEREWIDE_API_URL must be https

```text
HEREWIDE_API_URL must be https: your API key is sent there.
```

Only `localhost`, `127.0.0.1`, `[::1]` and `*.localhost` may use `http`.

### Send request_id (or the Idempotency-Key header)

```json
{"status":"invalid","message":"Send request_id (or the Idempotency-Key header): your own id for this request, the same one when you try again and a new one for a new order. Nothing was done.", …}
```

A request that changes something, from someone not signed in, needs an id of its own. Send a random id of at least 16 characters (a UUID), the same one on every retry. See [Idempotency](actions.md#idempotency-each-request-carried-out-once).

### There is no such action

```json
{"status":"invalid","message":"There is no such action."}
```

Either the name is wrong, or the action has no `access` yet: until its definition says who may call it, it is not offered at all.

### The rules of this business could not be checked just now

```json
{"status":"unavailable","message":"The rules of this business could not be checked just now, so nothing was done. Try again in a moment."}
```

HereWide could not be reached, so nothing that changes something ran. Your server log (`onError`) says why. `await actions.check()` at start-up tells you whether the keys are right.

## Node.js

The command needs Node.js 22.12 or later; the actions example needs 22.13 or later. Check with `node --version`, and update from https://nodejs.org or your version manager.
