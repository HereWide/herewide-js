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
HereWide 0.3.0-preview.1: Static HTML (dry run: nothing is written)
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

Each line starts with `ok`, `info`, `warn` or `FAIL`. Exit code 0 means no check failed. A `FAIL` names what to fix; the common ones are in [Troubleshooting](troubleshooting.md). The last line, `Next: …`, is the one thing to do now.

Later, at any time:

```bash
npx herewide status
```

It says for each thing installed whether it is installed, configured, reachable and seen working (yes, no or not checked), and what to do next. It changes nothing. It is new in 0.3.0-preview.1: while that is a preview, `npx herewide@next status`.

## Choose what to install

Measurement is the default. Add others at any time; running `install` again only adds what is new.

```bash
npx herewide install --list                # what this site is, and what is installed; writes nothing
npx herewide install --products forms      # forms and where people give up
npx herewide install --products errors     # browser and server errors, tied to the release that caused them
npx herewide@next install --products assistants --dry-run   # your customers' own AI assistants (a preview); needs no account
npx herewide remove --products errors      # take one product off again
```

`--list` shows the kind of site, each product with one line on what it gives you, and what is installed here.

## Consent and private pages

- If your site already has a consent tool or its own analytics, HereWide follows it: it stays silent until your tool says yes. `--consent external` makes that explicit.
- Sign-in, account and admin pages are kept off unless you add `--include-private-pages`. Pages your analytics already avoids stay off too.

## Pages your code builds

A server that makes its HTML from strings in code (Hono's `html`, template literals, JSX on the server) has no page file for `install` to write to. Put the line into the one function that every page goes through, just before `</head>`:

```js
const key = process.env.HEREWIDE_PROJECT_KEY;   // pk_…, from the website's Install page. Public: every visitor's browser sees it
const measured = key ? `<script defer src="https://herewide.com/herewide.js" data-project="${key}" data-exclude="/login,/account,/account/*,/admin,/admin/*"></script>` : '';

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>${measured}</head><body>${body}</body></html>`;
```

- **`data-exclude` leaves pages out:** nothing is sent from them. Addresses are separated by commas and match exactly; a `*` at the end matches everything that starts that way. `/account/*` does not cover `/account` itself, so name both. Name every page where people sign in, pay or see their own things.
- A helper that makes text safe would print the line as text. In Hono write `${raw(measured)}`, with `raw` from `hono/html`.
- `data-visitor-cookie` in the same line lets your server tie an enquiry to the visit: [below](#from-an-enquiry-to-a-payment).
- `npx herewide remove` does not know a line you wrote yourself: take it out by hand.
- After you deploy: `npx herewide doctor --site-url https://your-site.example --project-key pk_…`

## From an enquiry to a payment

A business that works from enquiries has three moments. Only your server knows them, so it reports them, each with the same `reference`: your own enquiry number. That is what joins them.

| When | `type` | The amount |
|---|---|---|
| An enquiry is saved | `enquiry_submitted` | none |
| Your staff find it worth a quote (leave this out if nobody decides that) | `enquiry_qualified` | none |
| The customer accepts your quote | `quote_accepted` | the quote, with `paymentDue: true`: agreed, not received |
| Money arrives | `payment_confirmed` | what arrived. A deposit and the rest are two payments, each with a key of its own |

There is no type for a quote you sent: it is not yet a result.

```js
// herewide-results.js, on your server
import { reportOutcome, visitorFrom } from 'herewide/actions';

const send = async (outcome) => {
  if (!process.env.HEREWIDE_PROJECT_KEY || !process.env.HEREWIDE_API_KEY) return;   // your own computer: nothing is sent
  try {
    const answer = await reportOutcome(outcome);
    if (!answer.recorded) console.warn(`HereWide did not record ${outcome.type} (status ${answer.status})`);
  } catch (error) { console.warn(`HereWide was not told of ${outcome.type}: ${error.message}`); }   // never in the customer's way
};

export const enquirySaved = (request, enquiry) => send({ type: 'enquiry_submitted', reference: enquiry.number, idempotencyKey: `enquiry-${enquiry.number}`, attribution: { visitorId: visitorFrom(request) } });
export const quoteAccepted = (enquiry, quote) => send({ type: 'quote_accepted', reference: enquiry.number, idempotencyKey: `accepted-${enquiry.number}`, amountMinor: quote.pence, currency: 'GBP', paymentDue: true });
export const paymentArrived = (enquiry, payment) => send({ type: 'payment_confirmed', reference: enquiry.number, idempotencyKey: `payment-${payment.id}`, amountMinor: payment.pence, currency: 'GBP' });

// It was a mistake, or did not hold. Taking something back needs no amount, whatever its type.
export const quoteCancelled = (enquiry) => send({ type: 'quote_accepted', state: 'void', correction: 'cancelled', idempotencyKey: `accepted-${enquiry.number}` });
export const paymentWrong = (payment) => send({ type: 'payment_confirmed', state: 'void', correction: 'reported_in_error', idempotencyKey: `payment-${payment.id}` });
```

- Call each after your own database has saved the thing. The same `idempotencyKey` on every retry: it is counted once. It is 8 to 200 visible characters without spaces, so a short number wants a word before it, as here: anything else is refused before it is sent. Taking something back uses the key it was reported with.
- A payment you gave back is not a mistake: report `refund_recorded` with the same `reference`, the amount, and a key of its own.
- `request` can be Node's request (Express, Koa's `ctx.req`) or a web `Request`. Without `data-visitor-cookie` on the measurement line `visitorFrom` gives `null`, and the enquiry counts without a known source.
- `HEREWIDE_API_KEY` needs the scope `analytics.write`. Never put it in a page.
- **Where customers' assistants use the same route** (a website area in `herewide.actions.json` that has `outcome`), the package already tells HereWide of what an assistant did there, with the assistant's name. A route that reports it as well counts it twice, under two keys. Leave your own report out for an assistant: `if (await actions.website.agent(request)) return;` before `send(…)`, where `actions` is what your `herewide-actions` file exports. It gives `null` for a person's browser, so people's bookings are reported as before.

**Your website keeps no record of payment.** Then do not report one: an accepted quote is not money, and HereWide shows it as still to be paid. Report the payment where somebody or something does know: your payment provider's webhook, or a "paid" button for your staff that calls `paymentArrived`. Until there is such a place, stop at `quote_accepted`.

## Upgrading

From 0.2.0 or an earlier 0.3.0 preview. Commit first. Your own edits are kept, and `--dry-run` shows each change before it is made.

1. While this version is a developer preview it is published under `next`. If `herewide` is in your website's `package.json`, update it: `npm install herewide@next`. If it is not, run the commands below as `npx herewide@next`. `latest` is the normal version: it is older than the preview and cannot connect customers' assistants, so do not use it on a project that has them.
2. With measurement: `npx herewide install --dry-run`, then without `--dry-run`. With actions: `npx herewide actions init --dry-run`, then without `--dry-run`. Run it once even if nothing is new: a file it wrote turns the actions off, with a line in your log, where a key or the plan is missing, and no longer stops the server. New routes are added offered to nobody. Only the `herewide:generated` blocks are rewritten; what you wrote is not changed, and a route file that differs is left as it is.
3. With customers' assistants: `npx herewide install --products assistants --dry-run` shows what would change before anything does. A `HEREWIDE_GRANT_KEY` you already have is kept.
4. If your coding assistant has HereWide's instructions, write them again: `npx herewide add skill`.
5. `npx herewide actions check` (with actions or assistants). `npx herewide status` says when something here was written by an earlier version, and which command shows what this one would change.
6. Deploy, then `npx herewide doctor --site-url https://your-site.example` (measurement), or `npx herewide actions check --url https://your-site.example/api/actions`.

The measurement line loads the script from herewide.com, so it needs no change.

**What carries over from 0.2.3.** The table `herewide_actions` is the same. A request the old version carried out is answered the same way and not carried out again, grants you switched off stay off, and `herewide remove` still takes out what the old version recorded. HereWide's own tests (not in the public repository) show these three, with rows written by 0.2.3 and a record of its shape. Other things, such as each customer's own permission, are not tested across versions yet.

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
In the dashboard you can revoke API keys this site used. Data already collected stays until you delete the project; removing the line stops new data.
Next: nothing; nothing HereWide recorded is left here.
```

What other commands added, such as `add skill`, is listed with the command that takes it out.

Data already collected stays in HereWide until you delete the project there; removing the line stops new data.

## Next

- [Customers' AI assistants](customers-assistants.md): let your customers' own assistants use your website, on the account they have with you.
- [Command reference](cli-reference.md): every command and option.
- [Add Actions to an app you already have](install-actions.md): `npx herewide actions init` finds your routes and proposes what AI agents may do; you review one file.
- [Actions](actions.md): let AI agents act on your site under your rules.
- [Security](security.md): what the command touches and sends.
