// Subscription software (an invented invoicing app, Ledgerly): what a signed-in customer's assistant may do, and what needs the customer's own yes.
// Written once; offered to the app's own pages, a REST API, MCP clients and browser agents. Nothing is sent anywhere (standalone).
import { createActions, NotDone } from 'herewide/actions';

export const PLANS = { starter: { title: 'Starter', priceMinor: 900, invoices: 20 }, team: { title: 'Team', priceMinor: 2900, invoices: 500 } };
// The app's own records. A real app has these already, in its own database.
export const accounts = new Map([
  ['acct_ada', { owner: 'ada', plan: 'starter', invoicesThisMonth: 14, cancelled: false }],
  ['acct_bo', { owner: 'bo', plan: 'team', invoicesThisMonth: 210, cancelled: false }],
]);
// Approvals the customer gave in the app, by the exact terms they saw (termsHash). A real app keeps these in its database.
export const approved = new Set();
export const asked = [];

export const actions = createActions({
  business: { name: 'Invoicing App', about: 'Invoicing software by subscription (an invented app)' },
  standalone: true,
  // Who is signed in, by the app's own sign-in (here a demonstration header; a real app reads its session cookie or token).
  user: (request) => { const who = request.headers.get('x-demo-user'); return who ? { id: who } : null; },
  // Changing what someone pays waits for their own yes in the app; everything else that is theirs is allowed.
  policy: (q) => { if (q.risk !== 'purchase') return 'allow'; if (approved.has(q.termsHash)) return 'allow'; asked.push(q.termsHash); return 'wait'; },
  onEvent: (e) => console.log(`[actions] ${e.via} · ${e.agent ?? 'unnamed'} · ${e.action} · ${e.status}${e.reason ? ` (${e.reason})` : ''}`),
});

const mine = (user) => [...accounts.entries()].find(([, a]) => a.owner === user.id);

actions.define({
  name: 'plans', title: 'Plans and prices', description: 'The plans of Ledgerly, their monthly price and how many invoices each includes.',
  risk: 'read', access: 'public', input: {},
  run: () => ({ result: Object.entries(PLANS).map(([id, p]) => ({ id, title: p.title, price_minor: p.priceMinor, currency: 'GBP', invoices_a_month: p.invoices })) }),
});

actions.define({
  name: 'my_usage', title: 'My plan and usage', description: 'The signed-in customer\'s plan and how many invoices they sent this month.',
  risk: 'read', access: 'signed-in', input: {},
  run: (_input, { user }) => { const m = mine(user); if (!m) throw new NotDone('No account for you here.'); const [, a] = m; return { result: { plan: a.plan, invoices_this_month: a.invoicesThisMonth, included: PLANS[a.plan].invoices, cancelled: a.cancelled } }; },
});

actions.define({
  name: 'change_plan', title: 'Change plan', description: 'Moves the signed-in customer to another plan. The customer approves the new price in the app first.',
  risk: 'purchase', access: 'signed-in', input: { plan: { type: 'string', enum: Object.keys(PLANS) } },
  terms: ({ plan }) => ({ amountMinor: PLANS[plan].priceMinor, currency: 'GBP', quantity: 1, summary: `${PLANS[plan].title}, monthly` }),
  run: ({ plan }, { user }) => { const m = mine(user); if (!m) throw new NotDone('No account for you here.'); m[1].plan = plan; return { reference: `${m[0]}:${plan}`, result: { plan } }; },
});

actions.define({
  name: 'cancel_subscription', title: 'Cancel my subscription', description: 'Cancels the signed-in customer\'s subscription at the end of the month.',
  risk: 'write', access: 'signed-in', input: {}, rule: 'cancel',
  run: (_input, { user }) => { const m = mine(user); if (!m) throw new NotDone('No account for you here.'); m[1].cancelled = true; return { reference: `${m[0]}:cancelled` }; },
});

// Never offered to anyone outside: no access. Only the app's own code can call it.
actions.define({ name: 'export_all_accounts', description: 'Every account, for the owner of Ledgerly.', risk: 'read', input: {}, run: () => ({ result: [...accounts.keys()] }) });
