# Getting started

You will put HereWide on your website, check that it works, and know how to take it off again. About five minutes, most of it your deploy.

**You need:** Node.js 22.12 or later (`node --version`), your website's source folder, and a HereWide account for step 2 (step 1 needs none). You do not need to install anything else.

## 1. Preview the change

Open a terminal in your website's folder: the one with `package.json`, or `index.html` for a plain HTML site.

```bash
npx herewide install --dry-run
```

You will see the kind of site it found and the exact lines it would add. Nothing is written, and nothing is sent: no sign-in, no account.

```text
HereWide 0.2.0: Static HTML (dry run: nothing is written)
  No sign-in and nothing is created in HereWide. The key shown is a placeholder (pk_XXXX…); a real run asks you to approve in the browser and writes the real one.

  would update index.html (Static HTML)
      + <!-- herewide:start -->
      + <script defer src="https://herewide.com/herewide.js" data-project="pk_XXXXXXXXXXXXXXXXXXXXXXXX"></script>
      + <!-- herewide:end -->

Dry run: nothing was changed. Run again without --dry-run to make these changes.
```

On a Next.js App Router project the first line says `Next.js (App Router)` and the change is a `<Script>` in `app/layout.tsx`; on Vite it is a line in `index.html`. If it says **No website found in this folder**, you are in the wrong folder: see [Troubleshooting](troubleshooting.md#no-website-found-in-this-folder).

## 2. Install

```bash
npx herewide install
```

Your browser opens on HereWide. Sign in, choose the website (or create one) and approve. Nothing is typed into the terminal and no credential is stored on disk. The terminal then ends with:

```text
  updated index.html (Static HTML)
  Recorded in .herewide/install.json. Undo any time: npx herewide remove

Done. HereWide is in your code; it is live once you deploy.
```

No browser on this machine (SSH, a container)? Run `HEREWIDE_NO_BROWSER=1 npx herewide install` and open the printed address on another device. Already have the project key from the Install page? `npx herewide install --project-key pk_…` skips the browser.

## 3. Deploy and check

Commit and deploy the change as you would any other, then open any page. Your first visit appears on the website's page in HereWide. To check from the terminal:

```bash
npx herewide doctor --site-url https://your-site.example
```

Each line starts with `ok`, `info`, `warn` or `FAIL`. Exit code 0 means no check failed. A `FAIL` names what to fix; the common ones are in [Troubleshooting](troubleshooting.md).

## Choose what to install

Measurement is the default. Add others at any time; running `install` again only adds what is new.

```bash
npx herewide install --list                # what this site is, and what is installed; writes nothing
npx herewide install --products forms      # forms and where people give up
npx herewide install --products errors     # browser and server errors, tied to the release that caused them
npx herewide remove --products errors      # take one product off again
```

`--list` shows the kind of site, each product with one line on what it gives you, and what is installed here.

## Consent and private pages

- If your site already has a consent tool or its own analytics, HereWide follows it: it stays silent until your tool says yes. `--consent external` makes that explicit.
- Sign-in, account and admin pages are kept off unless you add `--include-private-pages`. Pages your analytics already avoids stay off too.

## Undo

```bash
npx herewide remove
```

Every file HereWide edited goes back byte for byte, and every file it added is deleted. If you have edited one of those files since, your edits stay and only HereWide's lines come out. You will see:

```text
HereWide remove: measurement
  restored index.html (exactly as it was before)
  deleted .herewide/install.json

Removed. Every file HereWide changed is back exactly as it was, and every file it added is gone.
```

Data already collected stays in HereWide until you delete the project there; removing the line stops new data.

## Next

- [Command reference](cli-reference.md): every command and option.
- [Add Actions to an app you already have](install-actions.md): `npx herewide actions init` finds your routes and proposes what AI agents may do; you review one file.
- [Actions](actions.md): let AI agents act on your site under your rules.
- [Security](security.md): what the command touches and sends.
