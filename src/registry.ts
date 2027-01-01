/**
 * Is a package on npm? Asked before a command changes anything that depends on it, so a person is told in plain words instead of meeting a
 * failed `npm install` after their files were edited. Reading the public registry sends only the package name.
 *
 *   true   the registry has it
 *   false  the registry says it does not (404)
 *   null   could not tell (offline, blocked): the command goes on as before
 */
export async function onNpm(name: string, o: { registry?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean | null> {
  const base = (o.registry ?? process.env.HEREWIDE_NPM_REGISTRY ?? 'https://registry.npmjs.org').replace(/\/+$/, '');
  try {
    const res = await (o.fetchImpl ?? fetch)(`${base}/${name.replace('/', '%2f')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(o.timeoutMs ?? 6000) });
    if (res.status === 404) return false;
    return res.ok ? true : null;
  } catch { return null; }
}

/** Said in a dry run, which sends nothing anywhere. */
export const NPM_NOT_ASKED = 'Dry run: npm was not asked whether @herewide/sdk-mcp is there. A real run asks, and changes nothing for it when it is not.';

/** What a person is told when a package their command needs is not on npm yet. One next step. */
export const notOnNpm = (pkg: string, what: string, instead: string): string[] => [
  `${pkg} is not on npm yet, so HereWide cannot ${what} today. Nothing was changed.`,
  instead,
];
