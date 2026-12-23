# An online shop, for people and AI shopping platforms

An invented print shop. `actions.mjs` says once what it sells, at what price, how it delivers and how an order is placed. From that come a REST API, MCP tools, tools for browser agents, and UCP (catalogue search and lookup, checkout with delivery, order status) for AI shopping platforms.

```bash
npm install
npm run check     # starts the shop on a free local port and checks every promise below
npm start         # http://localhost:3000/.well-known/ucp and http://localhost:3000/api/actions
```

| Checked | Why it matters |
|---|---|
| The UCP profile lists catalogue, checkout, delivery and orders, nothing else | A platform is only told what the shop answers |
| The checkout price is the shop's own, though the platform said 1p | Prices come from your code, never from an agent |
| Delivery options come from the shop's delivery action | Nothing is priced by HereWide |
| Completing twice places one order | A retry of the same checkout is recognised |
| Only the agent that placed an order can read it | Orders stay with whoever made them |
| The returns policy is on REST and MCP, not UCP | What is not commerce does not pretend to be |

Payments use HereWide's labelled sandbox provider (`success_token` authorises, `fail_token` declines). Nothing is ever charged; a real provider needs `realPayments: true` and your own payment provider. The agent header is a demonstration: a real shop proves agents with `verifySignatures`. Status: locally tested; not tested with a UCP platform.
