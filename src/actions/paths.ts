/**
 * An address without the slashes at its end, in one pass. A regular expression for this (/\/+$/) takes the square of the length on an address made of slashes,
 * and anybody can send one.
 */
export function noEndSlash(path: string): string {
  let n = path.length;
  while (n > 0 && path.charCodeAt(n - 1) === 47) n -= 1;
  return n === path.length ? path : path.slice(0, n);
}
