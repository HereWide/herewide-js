# One booking, every way in

`actions.mjs` says once what this invented business can do. From that come the website's own form, a REST API, an MCP server and the tools a browser agent sees (WebMCP).

On its own, with nothing sent anywhere:

```bash
npm install
npm run start:alone      # http://localhost:3000
```

With HereWide: the same file, plus rules the owner changes without a release, approvals, and a record of every decision:

```bash
HEREWIDE_PROJECT_KEY=pk_yours HEREWIDE_API_KEY=your_server_key npm start
```

The API key needs the scopes `activity.write` and `analytics.write` and stays on your server.

| Try | What happens |
|---|---|
| The form on the page | Booked. The rules for AI agents are not for your own visitors. |
| `curl -X POST localhost:3000/api/actions/book_cabin -H 'content-type: application/json' -H 'idempotency-key: ada-5f1c9e7a2b64' -d '{"cabin":"loch","night":"2027-06-05","guest":"Ada"}'` | With HereWide, its rules are asked first. Send it again: the same booking, not a second one. Without an id, or with one that somebody else could come up with, it is sent back, because nobody is signed in here and two customers may want the same night. |
| In HereWide, AI agent rules: "Ask me first above £100", then another night | `waiting`. Approve it there and send the same request again. |
| `npx @modelcontextprotocol/inspector` with `http://localhost:3000/api/actions/mcp` | The same two actions as MCP tools. |
| `http://localhost:3000/api/actions/openapi.json` | The description of the API. |

The bookings are kept in SQLite (`actions.db` on its own, in memory with HereWide) and nothing is charged.
