<!-- herewide:start -->
## HereWide

Which does the person want?
- Customers' own assistants acting on their account ("let customers' assistants book on my site"): needs herewide 0.3.0-preview.1 or later (a developer preview; 0.2.0 does not have it; not yet for a website that takes real orders). Look first: `npx herewide@next install --products assistants --dry-run`, ask which areas, then the same with `--offer <those>` (never `all` unasked). On their yes `npm install herewide@next`, run it without `--dry-run`, then `npx herewide actions try <site>/api/actions --customer`, where the person signs in and presses Allow themselves.
- AI agents using the site with no customer signed in: `npx herewide@next actions init --dry-run` (the command needs 0.2.2 or later; 0.2.0 does not have it), show the list, and give nothing protected an access without the owner's word.
- Either of these, later: `npx herewide status` (0.3.0-preview.1 or later) says what is installed, reachable and seen working; follow its `Next:` line.

To install measurement on this website: `npx herewide install --list` (changes nothing), then `npx herewide install --project-key pk_… --products measurement --dry-run`, show the changes, and on the person's yes run it without `--dry-run`. Products: `measurement`, `forms`, `errors`, `commerce`, `mcp`, `assistants`. The project key is public; never ask for an API key or other secret in chat (the owner sets `HEREWIDE_API_KEY` in their environment; commerce uses a one-time approval in the owner's browser). Verify with `npx herewide doctor --site-url <site>` and `npx herewide doctor --project-key pk_… --wait` before saying it works. Remove with `npx herewide remove` (or `--products <list>`): it restores exactly what it changed. Full instructions: `.claude/skills/herewide/SKILL.md` or `.agents/skills/herewide/SKILL.md`.
<!-- herewide:end -->
