# Security policy

## Reporting a problem

Please report anything you find **privately by e-mail to security@herewide.com**. That is the contact published at https://herewide.com/security, which is also where any change to it is announced.

Include what you found, how to reproduce it, the version (`npx herewide --version`) and when you saw it. Please do not open a public issue, pull request or discussion for a security problem.

There is no bug bounty. Every report is read.

## Supported versions

Only the latest released version on npm receives fixes.

## What this repository is

The `herewide` command (`npx herewide`) and the `herewide/actions` library. Neither has runtime dependencies. What the command changes in a project, and how each change is undone, is in [docs/security.md](docs/security.md). The same page lists what a connected server and the website script send to HereWide, field by field, how to stop everything, and how to leave.

## Checking a release

Releases are published from this repository by GitHub Actions with npm trusted publishing, so each version carries a provenance statement:

```bash
npm install herewide
npm audit signatures
```

The package page on npmjs.com links each version to the commit and workflow run that built it. To rebuild a release yourself and compare, see "Reproducible builds" in [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/security.md](docs/security.md).
