/** Generated TypeScript names its own files as the project does (packages/cli/src/import-ending.ts): Node finds nothing without an ending, a bundler needs none. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { actionsInit } from '../../src/actions-cli';
import { endingFor } from '../../src/import-ending';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const project = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'hw-ending-')); dirs.push(d); for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const settings = (o: object) => `{\n  // How this project is built.\n  "compilerOptions": ${JSON.stringify(o)}\n}\n`;

describe('the ending of generated imports', () => {
  it('is the file\'s own, else its neighbours\', else what the TypeScript settings need', () => {
    const files = { 'plain/a.ts': "import { b } from './b';\n", 'js/a.ts': "import { b } from './b.js';\nimport data from './data.json';\n", 'ts/a.ts': "import { b } from './b.ts';\n", 'none/a.ts': "import x from 'x';\nimport './site.css';\n" };
    const at = (d: string) => ['plain/a.ts', 'js/a.ts', 'ts/a.ts', 'none/a.ts', 'plain/new.ts', 'js/new.ts', 'folder/new.ts'].map((f) => endingFor(d, f));
    expect(at(project({ ...files, 'tsconfig.json': settings({ module: 'NodeNext' }) }))).toEqual(['', '.js', '.ts', '.js', '', '.js', '.js']);
    expect(at(project({ ...files, 'tsconfig.json': '{ "extends": "@tsconfig/node24/tsconfig.json" }' }))).toEqual(['', '.js', '.ts', '.js', '', '.js', '.js']);
    expect(at(project({ ...files, 'tsconfig.json': settings({ module: 'nodenext', allowImportingTsExtensions: true }) }))).toEqual(['', '.js', '.ts', '.ts', '', '.js', '.ts']);
    expect(at(project({ ...files, 'tsconfig.json': settings({ module: 'esnext', moduleResolution: 'bundler' }) }))).toEqual(['', '.js', '.ts', '', '', '.js', '']);
    expect(at(project(files))).toEqual(['', '.js', '.ts', '', '', '.js', '']);
  });

  it('a server in one TypeScript file that Node runs itself can load what `actions init` wrote', async () => {
    const d = project({
      'package.json': JSON.stringify({ name: 'north-studio', type: 'module', dependencies: { express: '^5.1.0' } }), 'tsconfig.json': settings({ strict: true, module: 'nodenext' }),
      'src/server.ts': "import express from 'express';\n\nconst app = express();\n// Classes, with prices.\napp.get('/api/classes', (_req, res) => { res.json([]); });\napp.listen(3000);\n",
    });
    expect(await actionsInit({ dir: d }, () => {})).toBe(0);
    expect(readFileSync(join(d, 'src/server.ts'), 'utf8')).toContain("from './herewide-actions.js'; // herewide:actions");
  });
});
