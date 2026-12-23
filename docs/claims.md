# What HereWide Actions claims, and how to check it yourself

Every claim below is a test in this repository. Clone it and run:

```sh
npm ci
npm test                                           # everything (about 15 seconds)
npx vitest run tests/unit/actions-unified.test.ts  # one file
npx vitest run -t "one order"                      # one claim, by words in its name
```

No account, key, network or database is needed: each test starts its own invented business in memory.

| Claim | Test file | Test name contains |
|---|---|---|
| An existing REST API is offered to AI agents from its OpenAPI description, without rewriting it | `actions-unified.test.ts` | `imports the named operations only` |
| Nothing is offered that you did not name and give an access to | `actions-unified.test.ts` | `without access is invisible on every interface` |
| Only what the description declares is sent on or passed back; your API key is never the caller's | `actions-unified.test.ts` | `sends on only what is declared` |
| A booking cut off by a timeout is never made twice when retried | `actions-unified.test.ts` | `trying again never books a second time` |
| UCP checkout comes from the same two actions (price, order) | `actions-unified.test.ts` | `prices with the business's own action` |
| Completing a checkout places one order, however often it is completed | `actions-unified.test.ts` | `Complete books once` |
| A price that moved since the buyer saw it is never charged | `actions-unified.test.ts` | `price that moved` |
| The same request over REST and over UCP is one order | `actions-unified.test.ts` | `is one order, with one record shape` |
| An approval covers exactly the terms approved, on every interface | `actions-unified.test.ts` | `applies through UCP to exactly those terms` |
| Access is the same over REST, MCP and UCP | `actions-unified.test.ts` | `access is the same everywhere` |
| Twenty simultaneous requests with one request id make one order | `actions.test.ts`, `actions-safety.test.ts` | `Promise.all` in the file |
| HereWide's hosted commerce reaches your actions only with a valid signature, once | `actions-hosted-commerce.test.ts` | `refuses a wrong secret` |
| The AI platform's payment token never reaches your order action (sandbox) | `actions-hosted-commerce.test.ts` | `token never reaches the order action` |
| Hosted commerce is off unless you say `sandbox: true`, and never runs in production | `actions-hosted-commerce.test.ts` | `off by default` |

## The merchant contract (actfor-merchant-v1)

HereWide signs every request to your hosted-commerce endpoint with your secret (`amc_…`, shown once):

```
canonical = "actfor-merchant-v1" \n timestamp \n nonce \n METHOD \n path-and-query \n sha256-hex(body)
ActFor-Signature: v1=<hex HMAC-SHA-256(secret, canonical)>
```

with `ActFor-Merchant`, `ActFor-Timestamp` (seconds; 300-second window) and `ActFor-Nonce` (used once). The test file signs its requests from this description alone.

## What these tests do not show

- **Not tested with a real AI platform or payment provider.** Hosted commerce runs in sandbox only, and no real payment is possible.
- **UCP documents:** HereWide also checks them against the official UCP JSON Schemas. That check runs in HereWide's own repository; it is not part of this one yet.
- **Speed:** HereWide measures throughput separately. These tests check behaviour only.
