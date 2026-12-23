/** What an existing API protects is never offered to, or fetched for, somebody it would not let in (fromOpenAPI and `herewide actions init --from`). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsInit } from '../../src/actions-cli';
import { createActions, fromOpenAPI, sqlStoreSchema } from '../../src/actions/index';
import { securityOf } from '../../src/actions/openapi-security';

const ANSWER = { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { v: { type: 'string' } } } } } } };
const SHOP = {
  openapi: '3.1.0', info: { title: 'Shop', version: '1' },
  components: { securitySchemes: { session: { type: 'http', scheme: 'bearer' } } }, security: [{ session: [] }],
  paths: {
    '/catalogue': { get: { operationId: 'catalogue', summary: 'Products', security: [], responses: ANSWER } },
    '/loyalty': { get: { operationId: 'loyalty', summary: 'Points of the person signed in', responses: ANSWER } },
    '/hints': { get: { operationId: 'hints', summary: 'Hints, better when signed in', security: [{}, { session: [] }], responses: ANSWER } },
  },
};
const { security: _global, components: _schemes, ...bare } = SHOP;
const UNDECLARED = { ...bare, paths: { '/loyalty': SHOP.paths['/loyalty'] } };
const KEY = { authorization: 'Bearer app-key' };

function serve(spec: unknown, operations: Parameters<typeof fromOpenAPI>[1]['operations'], headers: Parameters<typeof fromOpenAPI>[1]['headers']) {
  const seen: Array<string | null> = [];
  const api = fromOpenAPI(spec, { baseUrl: 'https://api.shop.example', operations, headers, handler: async (r) => { seen.push(r.headers.get('authorization')); return Response.json({ v: r.headers.get('authorization') ? 'private' : 'public' }); } });
  const actions = createActions({ standalone: true });
  for (const d of api.definitions) actions.define(d);
  const as = (user: unknown) => (name: string) => actions.call(name, {}, { via: 'mcp', agent: 'some-agent', user });
  return { seen, stranger: as(null), person: as({ id: 'u1' }) };
}

describe('fromOpenAPI: your API\'s credential is never lent to a caller your API would not let in', () => {
  it('a protected operation cannot be offered to everybody or to agents, nor to people with one key for all, without your decision', () => {
    for (const access of ['public', 'verified-agent'] as const) expect(() => serve(SHOP, { loyalty: { access } }, KEY)).toThrow(/says it requires bearer auth/);
    expect(() => serve(SHOP, { loyalty: { access: 'signed-in' } }, KEY)).toThrow(/one fixed credential for everybody/);
    expect(() => serve(SHOP, { loyalty: { access: 'public', exposeProtected: true } }, KEY)).not.toThrow();
  });
  it('a description that declares no security does not make your key everybody\'s', () => {
    for (const access of ['public', 'verified-agent', 'signed-in'] as const) expect(() => serve(UNDECLARED, { loyalty: { access } }, KEY)).toThrow(/declares no security/);
  });
  it('where signing in is optional, a stranger is sent without the key and a signed-in person with theirs', async () => {
    const s = serve(SHOP, { hints: { access: 'public' } }, () => KEY);
    expect(await s.stranger('hints')).toMatchObject({ status: 'done', result: { v: 'public' } });
    expect(await s.person('hints')).toMatchObject({ status: 'done', result: { v: 'private' } });
    expect(s.seen).toEqual([null, 'Bearer app-key']);
  });
  it('headers get the call\'s context, so each person is asked for as themselves', async () => {
    const s = serve(SHOP, { loyalty: { access: 'signed-in' } }, (c) => ({ authorization: `Bearer for-${(c?.user as { id: string } | null)?.id}` }));
    await s.person('loyalty');
    expect(s.seen).toEqual(['Bearer for-u1']);
  });
  it('reads security as the specification says, and takes what it cannot read as protected', () => {
    const state = (op: unknown, spec: unknown = SHOP) => securityOf(spec, op).state;
    expect([state({}), state({ security: [] }), state({ security: [{}, { session: [] }] }), state({ security: 'yes' }), state({}, bare)]).toEqual(['required', 'public', 'optional', 'required', 'none']);
  });
});

describe('herewide actions init --from', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
  it('offers what anybody may already call, and leaves the rest to you with the reason', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hw-protected-'));
    const spec = { ...SHOP, paths: { ...SHOP.paths, '/customers': { get: { operationId: 'customers', summary: 'Customers', security: [], responses: ANSWER } } } };
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'shop', type: 'module', dependencies: { herewide: '^0.2.2' } }));
    writeFileSync(join(dir, 'openapi.json'), JSON.stringify(spec));
    const said: string[] = [];
    expect(await actionsInit({ dir, from: 'openapi.json' }, (l) => said.push(l))).toBe(0);
    const file = readFileSync(join(dir, 'herewide-actions.mjs'), 'utf8');
    expect(file).toMatch(/catalogue: \{ access: 'public'/);
    expect(file).toMatch(/loyalty: \{ name: 'loyalty' \/\* , access: 'signed-in' \*\/ \},.*requires bearer auth/);
    expect(file).toMatch(/customers: \{ name: 'customers' \/\*/);
    expect(said.join('\n')).toMatch(/Need your decision: GET \/loyalty \(requires bearer auth/);
  });
});

it('the store\'s table is closed to a database\'s browser-facing roles', () => { expect(sqlStoreSchema()).toMatch(/enable row level security/); });
