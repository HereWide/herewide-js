# An existing API, offered to AI without rewriting it

An invented inn already has a REST API with an OpenAPI description (`existing-api.mjs`). `run.mjs` imports the operations it names into HereWide Actions, books a room through UCP checkout, asks for the same booking again over REST and over MCP (the official TypeScript SDK), and shows that one booking was made.

```bash
npm install
npm run check     # offline, 127.0.0.1 only, about two seconds
```

Only operations named in `fromOpenAPI` and given an `access` are offered; only fields the description declares are passed on; prices come from the inn's API, never the agent; the same request id is one booking on every interface. The agent's proof is a demonstration header (a real site uses `verifySignatures`), and nothing is charged.
