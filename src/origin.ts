/**
 * Which HereWide address the command-line tool talks to, from one place.
 *
 *   1. --origin <url>
 *   2. HEREWIDE_ORIGIN, or HEREWIDE_API_URL
 *   3. the default for this build: the production origin in a published build, the local development origin otherwise.
 *
 * "Published build" is decided by an explicit build-time flag (HEREWIDE_CHANNEL, set by the build, replaced into
 * __HEREWIDE_CHANNEL__), never guessed from the machine. Running from source (tsx, tests) and `npm run pack:local` builds are local.
 */
export const PRODUCTION_ORIGIN = 'https://herewide.com';
export const LOCAL_ORIGIN = 'http://actfor.localhost:4602';

declare const __HEREWIDE_CHANNEL__: string | undefined;
export const BUILD_CHANNEL: 'published' | 'local' = typeof __HEREWIDE_CHANNEL__ !== 'undefined' && __HEREWIDE_CHANNEL__ === 'published' ? 'published' : 'local';

export function defaultOrigin(channel: 'published' | 'local' = BUILD_CHANNEL): string {
  return channel === 'published' ? PRODUCTION_ORIGIN : LOCAL_ORIGIN;
}

/** A setting by its name today, or by the one it had before the product was called HereWide. */
export function setting(name: 'API_KEY' | 'API_URL' | 'PROJECT_KEY' | 'AGENT_KEY' | 'COMMERCE_MERCHANT' | 'MCP_PACKAGE', env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`HEREWIDE_${name}`] || env[`ACTFOR_${name}`] || undefined;
}

export function resolveOrigin(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, channel: 'published' | 'local' = BUILD_CHANNEL): string {
  const pick = [flag, env.HEREWIDE_ORIGIN, setting('API_URL', env)].find((v) => typeof v === 'string' && v.trim() !== '');
  return (pick ?? defaultOrigin(channel)).trim().replace(/\/+$/, '');
}

/** The tool's own version: the same as its package.json. */
export const VERSION = '0.3.0-preview.1';
/** A version with a dash is a preview, and says so. npm gives it only to those who ask for it by name. */
export const PREVIEW = VERSION.includes('-');
/** What to write after `npm install`, so that a preview never turns into the normal version by following its own advice. */
export const PACKAGE = PREVIEW ? `herewide@${VERSION}` : 'herewide';

/** ` --origin <address>` when the person chose an address other than this build's default, so a command we print for them reaches the same service. */
export const originArg = (origin: string, channel: 'published' | 'local' = BUILD_CHANNEL): string => (origin.replace(/\/+$/, '') === defaultOrigin(channel) ? '' : ` --origin ${origin.replace(/\/+$/, '')}`);
