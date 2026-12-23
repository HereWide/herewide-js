import { spawn } from 'node:child_process';

/**
 * Opens an address in the person's default browser, best effort. Never throws and never waits: the printed address is always the fallback.
 * Not used (returns false) with --no-browser, in CI, over SSH, or on a Linux machine with no display.
 */
export function canOpenBrowser(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean {
  if (env.CI && env.CI !== 'false' && env.CI !== '0') return false;
  if (env.HEREWIDE_NO_BROWSER) return false;
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  return true;
}

export function openCommand(url: string, platform: string = process.platform): { cmd: string; args: string[] } {
  if (platform === 'win32') return { cmd: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { cmd: 'open', args: [url] };
  return { cmd: 'xdg-open', args: [url] };
}

/** Only ever opens http(s) addresses. Returns true when the opener was started. */
export function openBrowser(url: string, o: { env?: NodeJS.ProcessEnv; platform?: string; spawnImpl?: typeof spawn } = {}): boolean {
  if (!/^https?:\/\//i.test(url) || !canOpenBrowser(o.env, o.platform)) return false;
  try {
    const { cmd, args } = openCommand(url, o.platform);
    const child = (o.spawnImpl ?? spawn)(cmd, args, { stdio: 'ignore', detached: true });
    child.on?.('error', () => undefined);
    child.unref?.();
    return true;
  } catch { return false; }
}
