/** The project key of a website and the checks of its line, as `doctor`, `status` and `actions try` all read them. Reads files and asks; changes nothing. */
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { setting as settingIn } from './forget-permissions';
import { detectTarget, doctor } from './install';
import { setting } from './origin';
import type { Check } from './verify';

/** The files beside the project that a project key is read from, the strongest first: the owner's herewide.env, then where `actions connect` writes it. */
const KEY_FILES = ['herewide.env', '.env.local', '.env'];
const PROJECT_KEY = /^pk_[A-Za-z0-9]{8,64}$/;
export interface KeyHere { key?: string; /** Where it came from, in words; never the key. */ from?: string; /** It was not given on the command line. */ found: boolean; say: string[] }
/**
 * The project key for a check: the one given, else HEREWIDE_PROJECT_KEY from the environment, else from the files above. Nothing else is taken from a file:
 * an address there is only named, because a server key of yours would go to it.
 */
export function projectKeyHere(dir: string, given: string | undefined, origin: string, env: NodeJS.ProcessEnv = process.env): KeyHere {
  if (given) return { key: given, from: '--project-key', found: false, say: [] };
  const say: string[] = [];
  const take = (value: string | null | undefined, where: string): string | null => {
    const v = value?.trim(); if (!v) return null;
    if (PROJECT_KEY.test(v)) return v;
    say.push(`HEREWIDE_PROJECT_KEY in ${where} is not a project key (pk_ and letters and digits), so it is not used`); return null;
  };
  const own = take(setting('PROJECT_KEY', env), 'the environment');
  if (own) return { key: own, from: 'the environment', found: true, say: ['Project key: HEREWIDE_PROJECT_KEY from the environment (not shown)'] };
  for (const f of KEY_FILES) {
    let text: string; try { text = readFileSync(join(resolve(dir), f), 'utf8'); } catch { continue; }
    const key = take(settingIn(text, 'HEREWIDE_PROJECT_KEY') ?? settingIn(text, 'ACTFOR_PROJECT_KEY'), f); if (!key) continue;
    say.push(`Project key: HEREWIDE_PROJECT_KEY from ${f} (not shown)`);
    const at = settingIn(text, 'HEREWIDE_ORIGIN') ?? settingIn(text, 'HEREWIDE_API_URL');
    if (at && URL.canParse(at) && /^https?:$/.test(new URL(at).protocol) && new URL(at).origin !== new URL(origin).origin) say.push(`${f} names HereWide at ${new URL(at).origin}, and this check asks ${origin}: if yours is the first, add --origin with it`);
    return { key, from: f, found: true, say };
  }
  return { found: false, say };
}

const LOOPBACK = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
/** localhost for 127.0.0.1 and the other way round; null for any other address. */
const otherName = (site: string): string | null => {
  const u = new URL(site), m = LOOPBACK.exec(u.host); if (!m) return null;
  u.hostname = m[1] === 'localhost' ? '127.0.0.1' : 'localhost'; return u.origin;
};
const REFUSED = /^The project does not exist, or does not allow /;
/**
 * `doctor`, with the project key found here and its answers in the words of this folder: where the key came from, never the key itself; that a page has the line
 * although no file here shows it; and that localhost and 127.0.0.1 are two names. Which names HereWide accepts is decided there, and only asked here.
 */
export async function websiteChecks(input: Parameters<typeof doctor>[0], here: KeyHere): Promise<Check[]> {
  const f = input.fetcher ?? fetch, key = here.key ?? input.projectKey;
  let checks = await doctor({ ...input, projectKey: key });
  if (here.found && here.key) checks = checks.map((c) => ({ ...c, message: c.message.split(here.key!).join(`the project key in ${here.from}`) }));
  if (checks.some((c) => c.level === 'pass' && / serves the script$/.test(c.message))) checks = checks.map((c) => (c.level === 'warn' && /no HereWide script found/.test(c.message) ? { ...c, level: 'info' as const, message: `${c.message.split(':')[0]}: not in this file, but your page has the line` } : c));
  const at = checks.findIndex((c) => c.level === 'fail' && REFUSED.test(c.message)), site = input.siteUrl ? new URL(input.siteUrl).origin : null, twin = site && at >= 0 ? otherName(site) : null;
  const used = key ?? keyInFiles(input.dir, input.files);
  if (site && twin && used) {
    let listed = false;
    try { listed = (await f(`${input.origin}/v1/collect/config?key=${encodeURIComponent(used)}`, { headers: { origin: twin }, signal: AbortSignal.timeout(8000) })).ok; } catch { /* could not tell */ }
    const is = new URL(site).host, other = new URL(twin).host;
    checks[at] = { ...checks[at]!, message: listed
      ? `The project lists ${other}, not ${is}: to HereWide, localhost and 127.0.0.1 are different names. Use ${twin} for the website and for --site-url, or add ${is} to the domains in the website's settings in HereWide`
      : `The project does not exist, or does not allow ${site}. To HereWide, localhost and 127.0.0.1 are different names, and ${other} is not listed either: check the key, and add the one you open the website with (${is}) to the domains in the website's settings in HereWide` };
  }
  return [...here.say.map((message, i): Check => ({ id: `key-${i}`, level: / is not a project key /.test(message) ? 'warn' : 'info', message })), ...checks];
}
/** The key in the line that is already in a file here, as `doctor` reads it. */
function keyInFiles(dir: string, files: string[] = []): string | undefined {
  const t = ((): string | undefined => { try { return detectTarget(dir)?.path; } catch { return undefined; } })();
  for (const p of [...files, ...(t ? [t] : [])]) { try { const m = /(?:data-project="|dataset\.project = '|esc_attr\( ')(pk_[A-Za-z0-9]{24})['"]/.exec(readFileSync(resolve(dir, p), 'utf8')); if (m) return m[1]; } catch { /* the next one */ } }
  return undefined;
}
