import { existsSync, readdirSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { resolve } from 'node:path';
import { WEBHOOK_PATH } from './add';
import type { Check } from './verify';

/**
 * `herewide add --check`: a read-only readiness report. Environment set, handlers marked ready, webhook reachable (only when
 * a site URL is given). Changes nothing.
 */
export async function checkReadiness(dir: string, siteUrl: string | undefined): Promise<Check[]> {
  const root = resolve(dir);
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of ['.env', '.env.local']) {
    const file = resolve(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) env[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  const checks: Check[] = [];
  const add = (level: Check['level'], message: string): void => void checks.push({ id: `add-check-${checks.length}`, level, message } as Check);
  for (const [key, needed] of [['HEREWIDE_API_URL', true], ['HEREWIDE_API_KEY', true], ['ACTFOR_WEBHOOK_SECRET', true], ['ACTFOR_ORG_ID', false]] as const) {
    // A set-up from before the product was called HereWide keeps its ACTFOR_ names, and they still work.
    const earlier = key.startsWith('HEREWIDE_') ? key.replace('HEREWIDE_', 'ACTFOR_') : null;
    const found = env[key] ? key : earlier && env[earlier] ? earlier : null;
    add(found ? 'pass' : needed ? 'fail' : 'warn', found === key ? `${key} is set` : found ? `${key} is set (as ${found}, its earlier name)` : `${key} is not set (.env.local or the environment)`);
  }
  const handlersDir = resolve(root, 'lib/actfor/handlers');
  const files = existsSync(handlersDir) ? readdirSync(handlersDir).filter((f) => f.endsWith('.ts')) : [];
  if (files.length === 0) add('fail', 'No handlers found in lib/actfor/handlers: run herewide add <feature> first');
  for (const f of files) {
    const ready = /export\s+const\s+ready\s*=\s*true\b/.test(readFileSync(resolve(handlersDir, f), 'utf8'));
    add(ready ? 'pass' : 'fail', ready ? `${f}: marked ready` : `${f}: not ready yet (fill in the marked functions, set ready = true, restart the server)`);
  }
  if (!existsSync(resolve(root, 'app/api/actfor/webhook/route.ts'))) {
    add('warn', 'No webhook route (fine if you only added account-area)');
  } else if (!siteUrl) {
    add('info', 'Webhook reachability not tried: pass --site-url <your origin> while your server is running');
  } else {
    try {
      const url = new URL(WEBHOOK_PATH, siteUrl).toString();
      const res = await fetch(url, { method: 'POST', body: '{}', signal: AbortSignal.timeout(5000) });
      // An unsigned request must be refused with 400: that proves the route runs and verifies signatures.
      add(res.status === 400 ? 'pass' : 'fail', res.status === 400 ? `${url} is reachable and refuses unsigned requests` : `${url} answered ${res.status} to an unsigned request (expected 400); check the Next.js server log`);
    } catch (error) {
      add('fail', `Webhook not reachable at ${siteUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return checks;
}
