# What HereWide Actions claims, and how to check it yourself

Every claim below is a test in this repository. Clone it and run:

```sh
npm ci
npm test                                           # everything (about half a minute)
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
| The AI platform's payment token never reaches your order action (sandbox) | `actions-hosted-commerce.test.ts` | `never a token` |
| Hosted commerce is off unless you say `sandbox: true`, and never runs in production | `actions-hosted-commerce.test.ts` | `off by default` |

## Customers' assistants and agents of their own (0.3.0)

| Claim | Test file | Test name contains |
|---|---|---|
| A customer's assistant can do only what that customer ticked, and nothing once they withdraw it | `page-tools.test.ts` | `is limited to what the customer ticked` |
| It opens that customer's pages and nobody else's | `page-tools.test.ts` | `opens its own pages only` |
| The same change sent ten times at once is made once | `page-tools.test.ts` | `ten at once are ten answers` |
| An assistant that lost the answer, or began a new conversation, and asks ten times at once under new ids makes one booking | `page-tools.test.ts` | `ten of the same at once, each under an id of its own` |
| While you have not answered, the same thing under a new id is the same request: you are asked once and it is booked once | `page-tools.test.ts` | `while the owner has not answered` |
| The same on two servers that share a store: the same new request at the same moment, under two ids, makes one booking | `actions-grants.test.ts` | `on a second server, as long as they share a store` |
| Stopped and allowed again, an assistant does not repeat a request without asking the person | `actions-oauth.test.ts` | `stopped and allowed again it does not repeat a request unasked` |
| An assistant that does not prove who it is can never be allowed to buy | `actions-oauth.test.ts` | `can never be allowed to buy` |
| A copied refresh token ends the permission, for the thief and for the assistant | `actions-oauth.test.ts` | `used twice withdraws the whole family` |
| An assistant cannot open the page where customers allow and stop assistants | `page-tools.test.ts` | `an assistant never gets in` |
| The install offers nothing by itself: every area waits for the owner | `assistants-install.test.ts` | `every area it found waits for the owner` |
| No agent has an account of its own until you switch that on | `agent-accounts.test.ts` | `nobody does until it is switched on` |
| An agent with an account comes back later with its own key, with nobody in between | `agent-accounts.test.ts` | `comes back a day later` |
| An agent never gets a person's account, whatever address it gives | `agent-accounts.test.ts` | `never gets the account of the customer` |
| Somebody who signs in with ChatGPT or another provider cannot take an account by its address alone | `actions-sign-in.test.ts` | `does not take an unchecked address for proof` |

The four rows on new ids are about one assistant asking over MCP or a customer's pages. The same thing asked by two different assistants, or once over REST and once over MCP, is not joined: each is its own request. A person who wants a second one says so, and it is then made.

## The merchant contract (actfor-merchant-v1)

HereWide signs every request to your hosted-commerce endpoint with your secret (`amc_…`, shown once):

```
canonical = "actfor-merchant-v1" \n timestamp \n nonce \n METHOD \n path-and-query \n sha256-hex(body)
ActFor-Signature: v1=<hex HMAC-SHA-256(secret, canonical)>
```

with `ActFor-Merchant`, `ActFor-Timestamp` (seconds; 300-second window) and `ActFor-Nonce` (used once). The test file signs its requests from this description alone.

## What these tests do not show

- **Not tested with the Claude or ChatGPT apps, a live AI shopping platform or a payment provider.** Hosted commerce runs in sandbox only, and no real payment is possible. In these tests assistants, AgentID and the sign-in of ChatGPT and Claude are simulated.
- **One real assistant so far.** OpenAI's Codex used a test shop on one computer: signed in, read, booked, came back in a new conversation, cancelled, renewed its access, waited for the owner, and was stopped. That was done by hand and is not among these tests.
- **UCP documents:** HereWide also checks them against the official UCP JSON Schemas. That check runs in HereWide's own repository; it is not part of this one yet.
- **Speed:** HereWide measures throughput separately. These tests check behaviour only.
