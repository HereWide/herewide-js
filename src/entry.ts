import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * True when this module is the script node was started with. Compares real paths, so it works for npm's Windows `.cmd`
 * shims (argv[1] is the .js file), symlinked bins (`node_modules/.bin/actfor`), and differently cased Windows paths.
 */
export function isEntryPoint(argv1: string | undefined, moduleUrl: string, platform: string = process.platform): boolean {
  if (!argv1) return false;
  const real = (p: string): string => {
    let r: string;
    try {
      r = realpathSync(p);
    } catch {
      r = resolve(p);
    }
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  try {
    return real(argv1) === real(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
