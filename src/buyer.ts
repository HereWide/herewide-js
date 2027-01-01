import { existsSync, rmSync } from 'node:fs';
import { readFileSync, writeFileSync } from './your-bytes';
import { basename, resolve } from 'node:path';
import { ApiError, apiClient, gitIgnoresEnv, readEnvValue, removeEnvBlock, requestApproval, writeEnvSecret } from './commerce-onboard';

/**
 * `herewide add buyer`: gives an AI assistant's buying agent its own SANDBOX key, without the assistant ever choosing its authority.
 *
 *   1. asks HereWide for a buyer_agent request (only a label is sent: the command cannot propose a budget or limits);
 *   2. the business owner or an admin opens the address, chooses the budget, the most per purchase, a monthly limit, an approval threshold
 *      and how many days it lasts, and approves (recent sign-in);
 *   3. HereWide creates the agent (sandbox only: it can buy only from HereWide sandbox shops), its own budget and policy, and returns the
 *      agent's key ONCE; this command writes it to .env (never printed, never .env.example) and checks it works;
 *   4. `--remove`: the agent revokes itself with its key (permanent; its budget closes and its policy ends), then the block leaves .env.
 *
 * Status: implemented, locally tested; sandbox only.
 */
export const BUYER_MANIFEST = 'actfor.buyer.json';
export const AGENT_KEY_ENV = 'HEREWIDE_AGENT_KEY';
const ENV_START = '# actfor-buyer-key:start';
const ENV_END = '# actfor-buyer-key:end';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface BuyerInput { open?: (url: string) => boolean; dir: string; origin: string; projectId?: string; remove?: boolean; fetchImpl?: typeof fetch; out: (line: string) => void; sleep?: (ms: number) => Promise<void> }

const money = (minor: number | null | undefined, currency: string) => (minor == null ? 'none' : `${(minor / 100).toFixed(2)} ${currency}`);

export async function addBuyer(input: BuyerInput): Promise<number> {
  const out = input.out;
  const root = resolve(input.dir);
  const origin = input.origin.replace(/\/+$/, '');
  const doFetch = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const api = apiClient(doFetch, origin);
  if (!existsSync(root)) { out(`${root} does not exist.`); return 2; }
  if (input.remove) return removeBuyer(root, origin, api, out);

  if (readEnvValue(root, AGENT_KEY_ENV)) {
    out(`${AGENT_KEY_ENV} is already in .env: this project already has a buying agent. Run \`herewide add buyer --remove\` first to revoke it, then run this again.`);
    return 1;
  }
  const approval = await requestApproval({
    open: input.open,
    api, sleep, out,
    body: { client_label: `HereWide CLI (${basename(root)})`.slice(0, 80), purpose: 'buyer_agent', ...(input.projectId ? { project_id: input.projectId } : {}) },
    ask: 'A sandbox buying agent needs the business owner or an admin. Ask them to open this address, check the code, choose the budget and limits, and approve:',
    explain: 'The owner sets the budget, the most per purchase, a monthly limit, when to ask first and how many days it lasts. This command cannot choose or change them. The agent can buy only from HereWide sandbox shops; nothing is charged.',
    refused: 'No agent was created.',
  });
  if (typeof approval === 'number') return approval;
  const key = String(approval.agent_key ?? '');
  if (!/^afk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/.test(key)) { out('HereWide answered without an agent key. Nothing was written; ask the owner to revoke the agent on the Commerce authority page.'); return 1; }
  const l = (approval.limits ?? {}) as Json;
  const w = writeEnvSecret(root, { HEREWIDE_API_URL: origin, [AGENT_KEY_ENV]: key }, ENV_START, ENV_END, 'Written by herewide add buyer (HereWide sandbox buying agent). Secret: keep this file out of version control.');
  out(`wrote ${basename(w.path)} (${AGENT_KEY_ENV}, shown nowhere else; never .env.example)`);
  if (gitIgnoresEnv(root) === false) out('WARNING: .gitignore does not exclude .env. Add a line ".env" before you commit: the file holds the agent\'s key.');
  const manifest = {
    generatedBy: 'actfor add buyer', version: 1, status: 'sandbox', origin, agentId: approval.agent_id, agentName: approval.agent_name, organisationId: approval.organisation_id,
    keyEnv: AGENT_KEY_ENV, expiresAt: approval.expires_at, limits: l,
    $comment: 'Written by herewide add buyer. No secrets belong in this file. The limits were chosen by the owner; change them in the dashboard (Commerce authority).',
  };
  writeFileSync(resolve(root, BUYER_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  out(`recorded the agent (no key) in ${BUYER_MANIFEST}`);
  out(`Agent "${approval.agent_name}" (sandbox only), limits set by the owner: budget ${money(l.budget_minor, l.currency)}, at most ${money(l.per_purchase_minor, l.currency)} per purchase, monthly ${money(l.monthly_minor, l.currency)}, ask first above ${money(l.approval_above_minor, l.currency)}, ends ${String(approval.expires_at).slice(0, 10)}.`);
  try {
    await api('GET', '/v1/commerce/bookings', undefined, key);
    out('key check: the agent key works (HereWide answered as this agent)');
  } catch (e) {
    out(`key check: not yet (${e instanceof ApiError ? `${e.status} ${e.code}` : (e as Error).message}). The key is in .env; try again in a moment.`);
  }
  out('');
  out('Next: ask before every purchase with @herewide/sdk-buyer (see /developers/install, "A buying agent"):');
  out('  const buyer = createBuyerClient({ baseUrl: process.env.HEREWIDE_API_URL, apiKey: process.env.HEREWIDE_AGENT_KEY });');
  out("  const result = await guardedCheckout(buyer, proposal, { supportsAuthority: false, commit: async ({ constraints }) => placeOrder(constraints) });");
  out('Never print the key or paste it into a chat. Revoke: `herewide add buyer --remove`, or the owner revokes it on the Commerce authority page.');
  return 0;
}

async function removeBuyer(root: string, origin: string, api: ReturnType<typeof apiClient>, out: (l: string) => void): Promise<number> {
  const key = readEnvValue(root, AGENT_KEY_ENV);
  let code = 0;
  if (key) {
    try {
      const r = await api('POST', '/v1/commerce/authority/agents/me/revoke', { reason: 'herewide add buyer --remove' }, key);
      out(`${r.already ? 'already revoked' : 'revoked'} the buying agent: its key no longer works${r.released ? `; released ${r.released} held reservation(s)` : ''}; its sandbox budget is closed and its limits ended`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) out('the agent key was already revoked (HereWide no longer accepts it)');
      else { out(`Could not revoke the agent at ${origin} (${(e as Error).message}). The key stays in .env so you can try again; or the owner revokes it on the Commerce authority page.`); return 1; }
    }
  } else out(`No ${AGENT_KEY_ENV} in .env: nothing to revoke here.`);
  const env = removeEnvBlock(root, ENV_START, ENV_END);
  if (env !== 'absent') out(`removed the actfor-buyer-key block from .env${env === 'deleted' ? ' (the file is deleted: it held nothing else)' : ''}`);
  const manifestPath = resolve(root, BUYER_MANIFEST);
  if (existsSync(manifestPath)) {
    try {
      if ((JSON.parse(readFileSync(manifestPath, 'utf8')) as Json).generatedBy === 'actfor add buyer') { rmSync(manifestPath); out(`removed ${BUYER_MANIFEST}`); }
      else { out(`${BUYER_MANIFEST} is not ours: left alone.`); code = 1; }
    } catch { out(`${BUYER_MANIFEST} could not be read: left alone.`); code = 1; }
  }
  out('Purchases already made stay in the business\'s records; revoking stops future purchases only.');
  return code;
}
