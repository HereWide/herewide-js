/**
 * The install record (.herewide/install.json) is a file in the customer's repository: anyone who can change the repository can change it.
 * `herewide remove` must never write or delete outside the project because of what the record says (lead review, 17 December 2026).
 */
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest, safeRecordedPath, undo, UnsafeManifestError, sha256, type Change } from '../../src/manifest';

function project() {
  const base = mkdtempSync(join(tmpdir(), 'hw-manifest-'));
  const root = join(base, 'site');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'index.html'), '<html></html>');
  const outside = join(base, 'outside.txt');
  writeFileSync(outside, 'precious');
  return { root, outside };
}
const record = (root: string, changes: object[], folders: object[] = []) => {
  mkdirSync(join(root, '.herewide'), { recursive: true });
  writeFileSync(join(root, '.herewide', 'install.json'), JSON.stringify({ generatedBy: 'herewide install', changes, folders }));
};

describe('the install record cannot reach outside the project', () => {
  it('accepts plain relative paths inside the project and refuses escapes, absolute paths, other drives, secret files and .git', () => {
    const { root } = project();
    expect(safeRecordedPath(root, 'src/index.html')).not.toBeNull();
    expect(safeRecordedPath(root, 'app/layout.tsx')).not.toBeNull(); // not created yet: still inside
    for (const bad of ['../outside.txt', 'src/../../outside.txt', '/etc/passwd', 'C:/Windows/win.ini', 'C:\\Windows\\win.ini', '\\\\server\\share\\x', '.env', 'config/.env.local', '.git/config', '', './src/index.html', 'src//index.html', 'a\0b']) {
      expect(safeRecordedPath(root, bad), bad).toBeNull();
    }
    expect(safeRecordedPath(root, 42)).toBeNull();
  });

  it('refuses a whole record that names one unsafe path, and changes nothing', () => {
    const { root, outside } = project();
    record(root, [{ product: 'measurement', path: 'src/index.html', action: 'edited', before: Buffer.from('<html></html>').toString('base64'), after: sha256('<html></html>') },
      { product: 'measurement', path: '../outside.txt', action: 'edited', before: Buffer.from('overwritten').toString('base64'), after: sha256('precious') }]);
    expect(() => readManifest(root)).toThrow(UnsafeManifestError);
    expect(readFileSync(outside, 'utf8')).toBe('precious');
  });

  it('undo itself refuses an unsafe path even if handed one directly', () => {
    const { root, outside } = project();
    const c = { product: 'measurement', path: '../outside.txt', action: 'created', after: sha256('precious') } as unknown as Change;
    expect(() => undo(root, c, (s) => s, false)).toThrow(UnsafeManifestError);
    expect(readFileSync(outside, 'utf8')).toBe('precious');
  });

  it('refuses a path that leads outside through a link (where the system allows creating one)', () => {
    const { root, outside } = project();
    let linked = true;
    try { symlinkSync(join(outside, '..'), join(root, 'escape'), 'junction'); } catch { linked = false; }
    if (!linked) return; // Windows without link privileges: nothing to test here
    expect(safeRecordedPath(root, 'escape/outside.txt')).toBeNull();
  });
});
