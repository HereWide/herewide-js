/** Addresses as they arrive. Each of these takes time in step with the length of what it is given, whatever that is. */

/** Without the slashes at its end. A regular expression for this (/\/+$/) takes the square of the length on an address made of slashes. */
export function noEndSlash(path: string): string {
  let n = path.length;
  while (n > 0 && path.charCodeAt(n - 1) === 47) n -= 1;
  return n === path.length ? path : path.slice(0, n);
}

/** Encoded where nothing needs it: a letter, a digit or one of -._~, a slash or backslash, a control character, or a percent sign that may be decoded twice. */
const NEEDLESS = /%(?:[01][0-9a-f]|2[5def]|3\d|4[1-9a-f]|5[0-9acf]|6[1-9a-f]|7[0-9aef])/i;
/**
 * Whether an address can mean one page only. Your framework may read `/orders/../cards`, `/%6frders`, `/orders//7` or a backslash as another page than the one that
 * is looked up here, so an address written like that is no page of any area.
 */
export function onePage(path: string): boolean {
  if (!path.startsWith('/') || path.includes('//') || path.includes('\\') || NEEDLESS.test(path) || /\/\.{1,2}(?:\/|$)/.test(path)) return false;
  try { decodeURIComponent(path); return true; } catch { return false; }
}
