/**
 * `actfor setup` and `actfor mcp`: products select what is written; Next.js gets the server client and onRequestError reporting; secrets
 * are never written; a file you wrote yourself is never overwritten or removed; running twice changes nothing; --remove restores the
 * project; the MCP server lists its tools, answers JSON-RPC, and its write tools are dry runs unless apply is true.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/main';
import { CATALOGUE, handleMessage, SNIPPETS } from '../../src/mcp';

const made: string[] = [];
const tmp = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'actfor-cli-setup-')); // outside the repository
  made.push(dir);
  for (const [p, c] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), c); }
  return dir;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const cli = async (args: string[]) => { const lines: string[] = []; const code = await run(args, (l) => lines.push(l)); return { code, text: lines.join('\n') }; };
const KEY = 'pk_' + 'c'.repeat(24);
const LAYOUT = "export default function L({ children }: { children: React.ReactNode }) {\n  return (\n    <html>\n      <body>\n        {children}\n      </body>\n    </html>\n  );\n}\n";

describe('actfor setup', () => {
  it('writes what the chosen products need, never secrets, and removes it cleanly', async () => {
    // The server SDK is installed (setup writes the full client only then; see cli-install-fixes.test.ts for the other case).
    const dir = tmp({ 'app/layout.tsx': LAYOUT, 'tsconfig.json': '{}', '.env.example': 'DATABASE_URL=\n', 'node_modules/@herewide/sdk-server/package.json': '{}' });
    const r = await cli(['setup', '--project-key', KEY, '--products', 'analytics,monitoring,email', '--dir', dir]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toContain(`data-project="${KEY}"`);
    expect(readFileSync(join(dir, 'lib/herewide.ts'), 'utf8')).toContain('createHerewideClient');
    expect(readFileSync(join(dir, 'instrumentation.ts'), 'utf8')).toContain('onRequestError');
    const env = readFileSync(join(dir, '.env.example'), 'utf8');
    expect(env).toMatch(/^DATABASE_URL=\n/);
    expect(env).toContain(`NEXT_PUBLIC_HEREWIDE_PROJECT_KEY=${KEY}`);
    expect(env).toMatch(/HEREWIDE_API_KEY=\s+#/); // a placeholder, never a value
    expect((await cli(['setup', '--project-key', KEY, '--products', 'analytics,monitoring,email', '--dir', dir])).text).toContain('unchanged lib/herewide.ts');
    expect((await cli(['setup', '--remove', '--dir', dir])).code).toBe(0);
    expect(existsSync(join(dir, 'lib/herewide.ts'))).toBe(false);
    expect(existsSync(join(dir, 'instrumentation.ts'))).toBe(false);
    expect(readFileSync(join(dir, 'app/layout.tsx'), 'utf8')).toBe(LAYOUT);
    expect(readFileSync(join(dir, '.env.example'), 'utf8')).toBe('DATABASE_URL=\n');
  });

  it('keeps your own files and refuses unknown products', async () => {
    const mine = 'export function register() { /* mine */ }\n';
    const dir = tmp({ 'app/layout.tsx': LAYOUT, 'instrumentation.ts': mine });
    expect((await cli(['setup', '--project-key', KEY, '--products', 'monitoring', '--dir', dir])).text).toContain('kept instrumentation.ts');
    expect(readFileSync(join(dir, 'instrumentation.ts'), 'utf8')).toBe(mine);
    await cli(['setup', '--remove', '--dir', dir]);
    expect(readFileSync(join(dir, 'instrumentation.ts'), 'utf8')).toBe(mine);
    expect((await cli(['setup', '--project-key', KEY, '--products', 'analytics,telepathy', '--dir', dir])).code).toBe(2);
  });
});

describe('actfor mcp', () => {
  it('speaks JSON-RPC, lists tools, and writes only with apply', async () => {
    expect(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).toMatchObject({ result: { protocolVersion: expect.any(String), capabilities: { tools: {} } } });
    expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const tools = (await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as { result: { tools: Array<{ name: string }> } };
    expect(tools.result.tools.map((t) => t.name)).toEqual(['herewide_doctor', 'herewide_install_script', 'herewide_setup', 'herewide_products', 'herewide_snippet', 'herewide_status', 'herewide_findings', 'herewide_improvement_note']);
    const dir = tmp({ 'index.html': '<html><head></head><body></body></html>' });
    const dry = (await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'herewide_install_script', arguments: { dir, project_key: KEY } } })) as { result: { content: Array<{ text: string }> } };
    expect(dry.result.content[0]!.text).toContain('dry run');
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).not.toContain(KEY);
    await handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'herewide_install_script', arguments: { dir, project_key: KEY, apply: true } } });
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain(KEY);
    expect(await handleMessage({ jsonrpc: '2.0', id: 5, method: 'nope' })).toMatchObject({ error: { code: -32601 } });
  });

  it('describes products and gives secret-free snippets', async () => {
    const call = async (name: string, args: Record<string, unknown>) => { const r = ((await handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } })) as { result: { content: Array<{ text: string }>; isError: boolean } }).result; return { text: r.content[0]!.text, isError: r.isError }; };
    const all = await call('herewide_products', {});
    expect(all.text).toContain('replay:');
    expect(all.text).toContain('not provider-tested');
    expect((await call('herewide_products', { product: 'nope' })).isError).toBe(true);
    for (const task of Object.keys(SNIPPETS)) {
      const r = await call('herewide_snippet', { task, project_key: KEY });
      expect(r.isError).toBe(false);
      expect(r.text).not.toMatch(/afk_[A-Za-z0-9]{8,}|sk_(live|test)_|whsec_/); // never a secret
    }
    expect((await call('herewide_snippet', { task: 'x' })).isError).toBe(true);
    expect(Object.keys(CATALOGUE)).toEqual(expect.arrayContaining(['replay', 'surveys', 'flags', 'observability', 'ai', 'operations']));
  });
});
