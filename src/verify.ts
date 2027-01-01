import { resolve } from 'node:path';

/**
 * `herewide verify`: the checks live in @actfor/contracts so the developer portal's diagnostics panel runs exactly
 * the same code. Imported from the dependency-free `integration-checks` entry so the published CLI bundles only these checks.
 */
export { checkRedirectUri, checkRegisteredRedirect, verifyIssuer, integrationFailed as failed } from '../vendor/contracts/integration-checks';
export type { IntegrationCheck as Check, IntegrationCheckLevel as CheckLevel } from '../vendor/contracts/integration-checks';

/** What to do next, one thing. command: null when nothing is left. person: only a person can do it (sign in, decide, press Allow): an assistant passes it on. */
export interface Next { command: string | null; why: string; person?: boolean }
/** Text on one line: a file name, a plan or an answer cannot begin a line of its own in what we print. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is taken out
export const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ');
/** One value inside a command we print: as it is while a shell reads it as plain text, else quoted so that no shell runs any of it. */
export const shellArg = (value: string): string => {
  const v = oneLine(value);
  if (/^[\p{L}\p{N}_@%+=:,./\\~-]+$/u.test(v)) return v;
  return /[$`"!]/.test(v) ? `'${v.replace(/'/g, "'\\''")}'` : `"${v}"`;
};
/** ` --dir <folder>` for a command we print, when the person named another folder than the one they are in. */
export const dirArg = (dir: string | undefined): string => (!dir || resolve(dir) === process.cwd() ? '' : ` --dir ${shellArg(dir)}`);
/** The last line of a command: always one line, always the same beginning, so a person and an assistant both find it. */
export const nextLine = (n: Next): string => oneLine(n.command === null ? `Next: nothing; ${n.why}` : `Next: ${n.command}   (${n.person ? 'a person must do this: ' : ''}${n.why})`);
/** The same in --json output. */
export const nextJson = (n: Next): { next: string[]; nextWhy: string; nextNeedsPerson: boolean } => ({ next: n.command === null ? [] : [oneLine(n.command)], nextWhy: oneLine(n.why), nextNeedsPerson: !!n.person });

/** Where help is, printed after every failure. */
export const HELP_URL = 'https://herewide.com/developers/support';
export const HELP_LINE = `Help: ${HELP_URL}`;
/** What a command says with --json, beside command, ok, exitCode and version, which are always there. */
export type Report = Record<string, unknown>;
