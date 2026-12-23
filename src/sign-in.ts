/**
 * `herewide install` without --project-key: sign in through the browser (the device authorisation pattern, RFC 8628).
 * The command asks HereWide for a request, opens the browser where the owner signs in, chooses or creates the website and approves, and
 * receives that website's PUBLIC project key. No secret ever reaches the command or the screen.
 */
export interface SignInResult { projectKey: string; projectName: string; domains: string[]; /** The website's own page in HereWide, when the service said where it is. */ pageUrl?: string }
export interface SignInInput {
  origin: string; siteUrl?: string; projectId?: string; label: string;
  open?: (url: string) => boolean; out: (line: string) => void;
  fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; maxWaitMs?: number;
}

const PROJECT_KEY = /^pk_[A-Za-z0-9]{24}$/;

export async function signInForProjectKey(input: SignInInput, again = false): Promise<SignInResult | null> {
  const f = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await f(`${input.origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, json };
  };
  let start: { status: number; json: Record<string, unknown> };
  try {
    start = await post('/v1/install/requests', { client_label: input.label, ...(input.siteUrl ? { site_url: input.siteUrl } : {}), ...(input.projectId ? { project_id: input.projectId } : {}) });
  } catch {
    input.out(`Could not reach ${input.origin}: the network is down or the address is wrong. Nothing was changed.`);
    input.out('Next: check your connection and run the same command again. If you already have the website\'s key, add --project-key pk_… (Install page) to skip the sign-in.');
    return null;
  }
  if (start.status !== 201) {
    const msg = String((start.json.error as Record<string, unknown> | undefined)?.message ?? `HTTP ${start.status}`);
    input.out(`HereWide did not start the sign-in (${msg}). Nothing was changed.`);
    input.out(start.status === 429 ? 'Next: wait a minute and run the same command again.' : start.status >= 500 ? 'Next: HereWide is having trouble; wait a few minutes and run the same command again.' : 'Next: check --origin (the HereWide address) and run again, or pass --project-key pk_… from the website\'s Install page.');
    return null;
  }
  const code = String(start.json.user_code ?? '');
  const url = String(start.json.verification_uri_complete ?? start.json.verification_uri ?? '');
  // HEREWIDE_POLL_MS is for this tool's own tests only; the service asks for no faster than every 5 seconds.
  const interval = Number(process.env.HEREWIDE_POLL_MS) > 0 ? Number(process.env.HEREWIDE_POLL_MS) : Math.max(5, Number(start.json.interval ?? 5)) * 1000;
  const opened = input.open ? input.open(url) : false;
  input.out(opened ? 'Opened your browser: sign in, choose the website and approve.' : 'Open this address in your browser, sign in, choose the website and approve:');
  input.out(`  ${url}`);
  input.out(`  Code: ${code} (it must match what the browser shows)`);
  const deadline = Date.now() + (input.maxWaitMs ?? Number(start.json.expires_in ?? 600) * 1000);
  let wait = interval;
  let lost = 0;
  while (Date.now() < deadline) {
    await sleep(wait);
    let poll: { status: number; json: Record<string, unknown> };
    // A short break in the connection is ridden out; a long one is said, not waited out for ten minutes.
    try { poll = await post('/v1/install/token', { device_code: start.json.device_code }); lost = 0; } catch {
      if (++lost >= 6) {
        input.out(`Lost the connection to ${input.origin} while waiting for your approval. Nothing was changed.`);
        input.out('Next: reconnect and run the same command again.');
        return null;
      }
      continue;
    }
    const s = String(poll.json.status ?? '');
    if (s === 'pending') continue;
    if (s === 'slow_down') { wait += 5000; continue; }
    if (s === 'approved') {
      const key = String(poll.json.project_key ?? '');
      if (!PROJECT_KEY.test(key)) { input.out('HereWide approved the request but sent no usable project key. Nothing was changed.'); input.out('Next: run the same command again; if it repeats, pass --project-key pk_… from the website\'s Install page.'); return null; }
      input.out(`Approved: ${String(poll.json.project_name ?? 'your website')}.`);
      const org = String(poll.json.organisation_id ?? ''), project = String(poll.json.project_id ?? '');
      const idLike = /^[A-Za-z0-9_-]{1,80}$/;
      return { projectKey: key, projectName: String(poll.json.project_name ?? ''), domains: Array.isArray(poll.json.domains) ? (poll.json.domains as string[]) : [], pageUrl: idLike.test(org) && idLike.test(project) ? `${input.origin}/org/${org}/projects/${project}` : undefined };
    }
    // The answer was taken by an earlier attempt (one that was interrupted, or whose reply was lost): nothing is wrong, so start again once, by itself.
    if (s === 'used' && !again) {
      input.out('An earlier attempt already took that approval (for example one that was interrupted). Nothing is wrong and nothing was changed. Starting a fresh one: approve it once more.');
      return signInForProjectKey(input, true);
    }
    input.out(s === 'denied' ? 'You chose Deny in the browser, so HereWide was not installed. Nothing was changed.' : s === 'expired' ? 'The approval code ran out (it lasts 10 minutes) before it was approved. Nothing was changed.' : 'That approval code was already used, even after a fresh try. Nothing was changed.');
    input.out(s === 'denied' ? 'Next: run the same command again and choose Approve.' : 'Next: run the same command again for a fresh code.');
    return null;
  }
  input.out('Nobody approved in the browser within 10 minutes. Nothing was changed.');
  input.out('Next: run the same command again and approve the page it opens.');
  return null;
}
