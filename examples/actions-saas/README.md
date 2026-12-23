# Subscription software: what a customer's assistant may do

An invented invoicing app. A signed-in customer's AI assistant can read their plan and usage, change plan, and cancel, through the app's own sign-in. Changing what someone pays waits for the customer's own yes in the app.

```bash
npm install
npm run check     # checks every promise below against the running server
npm start         # http://localhost:3000/api/actions
```

| Checked | Why it matters |
|---|---|
| Nobody signed in sees only the public plans | Nothing of an account is shown to strangers |
| A signed-in customer's assistant sees its own actions, never `export_all_accounts` | An action without `access` is offered to nobody |
| A new price waits for the customer's yes, then the same request goes through, once | Approval is for exactly those terms |
| Each customer acts on their own account only | Your sign-in decides whose account it is |

The sign-in is a demonstration header; your app passes its own session to `user()`. Nothing is sent anywhere (`standalone: true`).
