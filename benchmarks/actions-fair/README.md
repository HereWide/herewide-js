# HereWide Actions compared with the official MCP SDK, mcp-handler, fastmcp and oRPC

You can reproduce the whole comparison on your own machine with one command. Nothing here is a screenshot or a number we ask you to trust: the harness builds this repository's HereWide package, installs the four others from npm at pinned versions, and measures all five the same way.

## Run it

```
npm ci && npm run build        # once, in the repository root
node benchmarks/actions-fair/harness/all.mjs --quick
```

- **Machine:** Node.js 22.18 or later (24 or later recommended; the harness runs TypeScript files directly and uses `node:sqlite`), npm, network access to the npm registry, about 1.5 GB of free disk and 2 GB of free memory, four or more CPU cores, and nothing else heavy running. Windows, macOS and Linux.
- **How long:** `--quick` (one round) takes about 15 to 20 minutes on a desktop PC (17 measured on 21 December 2026), most of it installing. Without `--quick` it runs three rounds in a rotating order and takes about 45 minutes; use that for numbers you intend to publish.
- **Work folder:** `FAIR_DIR` (default: a folder `herewide-actions-fair` under your operating system's temporary folder). Set it to put the install and results elsewhere, for example on a bigger drive.
- **Where results land:** `<FAIR_DIR>/run/SUMMARY.txt` holds every table; `<FAIR_DIR>/run/*.log` and `*.json` hold the raw output of each step (`load.json` has every run, not just the medians).

## What is measured

| Step | File | What it tells you |
|---|---|---|
| Conformance, task 1 | `harness/suite.ts` | Black-box checks of a cabin-booking action over REST and MCP (35 in the current version): what the booking system itself holds is what counts, not what an answer says. Covers sign-in, validation, price changes, repeated and lost requests and owner approval above a limit. |
| Conformance, task 2 | `harness/suite2.ts` | 38 checks on a business's existing REST API brought in as actions, with UCP checkout validated against the official UCP JSON Schemas. |
| Lines of code | `harness/count.ts` | Lines a developer writes to get the same behaviour, split into wiring, the business's own logic and protections. Counted from the source, not estimated. |
| Configuration | `harness/config.ts` | Environment values and files that must exist before it starts. |
| Throughput | `harness/load.ts` | 16 requests in flight for 5 seconds per operation (REST read, REST booking, MCP read, MCP booking): requests a second, and p50, p95 and p99 latency in milliseconds. Medians, with the range across rounds in brackets. |
| Memory | `harness/load.ts` | Resident memory of the server process at rest and its peak under load, in MB. |
| Error rate | `harness/load.ts` | Requests that got a non-2xx answer, failed in transport, or got a 200 without the expected result. |
| Outage recovery | `harness/outage.ts` | The booking system is unreachable for 10 seconds while eight customers keep ordering (each retries with the same request id for up to 12 seconds). Counts failed requests, orders given up, bookings held twice for one order, bookings for an order the customer was told failed, and seconds from the end of the outage to the first booking. |

## Fairness rules

1. **Same protections.** Sign-in, owner approval above a limit, repeat protection and price checks are required of all five. Those that have none built in get the same shared code (`shared/`), copied into each folder and counted in its lines of code; HereWide uses its own.
2. **Same validation.** The same input rules and the same refusals, checked by the same suite.
3. **One server at a time.** Never two implementations running together, so none steals CPU from another; the order rotates each round so nobody is always first.
4. **Same client.** The official MCP client and one plain `node:http` client for every implementation; the harness uses its own fetch on `node:http` so Node's built-in fetch overhead does not hide differences.
5. **Same machine state.** Each run records how busy the machine was before and during it, so a noisy run is visible.
6. **Pinned versions.** Each folder's `package.json` names exact versions. Competitors are installed from npm; HereWide is built from this repository and packed with `npm pack`.

## Known biases

- **The author works for HereWide.** We wrote all five implementations. We tried to write the others as their documentation recommends, but a maintainer of each could do better. Pull requests that improve a competitor's code are welcome, as are pull requests that find a check we got wrong.
- **Memory is partly structural.** HereWide's Actions package loads no MCP SDK and no Zod; the others load both. That explains part of the memory gap and some of the start-up difference. It is a real difference for the developer, but it is not a sign of a faster algorithm.
- **Loopback, one machine, one load shape.** The client and server share a computer, there is no network latency, and the load is a fixed 16 in flight. Real traffic differs.
- **A small business scenario.** One booking site and one existing API. It says nothing about huge schemas or very large tool lists.
- **Quick runs are noisy.** One round has no range. Use the full run before drawing conclusions.
- **Checks reflect our priorities.** We chose what to test (money, repeats, approvals). Another author would choose differently.

## If something fails

The conformance steps do not stop the run when a check fails: read the table, since failing a check is a result. If installing a competitor fails, check your network and registry access; nothing is downloaded except npm packages.
