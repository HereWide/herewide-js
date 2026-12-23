<!-- herewide:start -->
## HereWide

To install HereWide on this website: `npx herewide install --list` (changes nothing), then `npx herewide install --project-key pk_… --products measurement --dry-run`, show the changes, and on the person's yes run it without `--dry-run`. Products: `measurement`, `forms`, `errors`, `commerce`, `mcp`. The project key is public; never ask for an API key or other secret in chat (the owner sets `HEREWIDE_API_KEY` in their environment; commerce uses a one-time approval in the owner's browser). Verify with `npx herewide doctor --site-url <site>` and `npx herewide doctor --wait` before saying it works. Remove with `npx herewide remove` (or `--products <list>`): it restores exactly what it changed. Full instructions: `.claude/skills/herewide/SKILL.md` or `.agents/skills/herewide/SKILL.md`.
<!-- herewide:end -->
