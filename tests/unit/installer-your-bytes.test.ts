/**
 * A file of yours is never left with one byte changed that HereWide did not mean to change (packages/cli/src/your-bytes.ts, own-lines.ts).
 * The twenty-second independent reader (27 December 2026) showed on the seventh candidate that `install` turned every é, à and £ of a page saved in
 * ISO-8859-1 into the replacement mark and reported success, that removal could not put them back once the page had been edited, and that a file
 * with both kinds of line ending came back with one. The first two tests here are that reader's cases, run on the installer itself.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { expressEdit } from '../../src/assistant-access';
import { actionsConnect } from '../../src/actions-connect';
import { actionsKey } from '../../src/assistants-cli';
import { setting } from '../../src/forget-permissions';
import { mountEdit, stripMount, type Mount } from '../../src/discover-plan';
import { recoverPending, writePending } from '../../src/manifest';
import { relined, stripCustomers } from '../../src/own-lines';
import { installSite, removeSite } from '../../src/site-install';
import { NotYourEncoding, bytesOf, canTake, keepEndings, readFileSync as readYours, textOf, writeFileSync as writeYours } from '../../src/your-bytes';

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'hw-bytes-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) try { rmSync(d, { recursive: true, force: true }); } catch { /* still open on Windows */ } });

const KEY = `pk_${'A1b2'.repeat(6)}`, ORIGIN = 'https://herewide.com';
/** "Café à £5" and a page around it, in ISO-8859-1: é is the one byte E9, à is E0, £ is A3. None of them is UTF-8. */
const latin = (text: string) => Buffer.from(text, 'latin1');
const PAGE = '<!doctype html>\r\n<html lang="fr">\r\n<head>\n<meta charset="iso-8859-1">\n<title>Caf\u00e9 du Lac</title>\r\n</head>\r\n<body>\n<h1>Caf\u00e9 \u00e0 \u00a35</h1>\r\n<p>Ouvert tous les jours, m\u00eame le dimanche.</p>\n</body>\r\n</html>\r\n';
const install = async (dir: string) => { const said: string[] = []; const code = await installSite({ dir, origin: ORIGIN, projectKey: KEY, products: ['measurement'], dryRun: false, verify: false, out: (l) => said.push(l) }); return { code, said: said.join('\n') }; };
const remove = async (dir: string) => { const said: string[] = []; const code = await removeSite({ dir, origin: ORIGIN, dryRun: false, offline: true, out: (l) => said.push(l) }); return { code, said: said.join('\n') }; };
/** The bytes of a file without the lines HereWide put in (between its two marks), whatever else stands there. */
const withoutOurs = (b: Buffer) => b.toString('latin1').replace(/[ \t]*<!--\s*herewide:start\s*-->[\s\S]*?<!--\s*herewide:end\s*-->[ \t]*\r?\n?/g, '');

describe('a page that is not saved as UTF-8', () => {
  it('is given the line and keeps every other byte: its accented letters, its pound sign, and both kinds of line ending', async () => {
    const d = temp(), was = latin(PAGE);
    writeFileSync(join(d, 'index.html'), was); writeFileSync(join(d, 'package.json'), '{"name":"cafe","private":true}\n');
    const r = await install(d);
    expect(r.code, r.said).toBe(0);
    const now = readFileSync(join(d, 'index.html'));
    expect(now.equals(was), 'the page was changed').toBe(false);
    expect(now.toString('latin1')).toMatch(/herewide\.js/);
    // Not one replacement mark (EF BF BD), and every byte that is not HereWide's own is where it was.
    expect(now.includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false);
    expect([0xe9, 0xe0, 0xa3, 0xea].map((byte) => [...now].filter((x) => x === byte).length)).toEqual([0xe9, 0xe0, 0xa3, 0xea].map((byte) => [...was].filter((x) => x === byte).length));
    expect(withoutOurs(now)).toBe(was.toString('latin1'));
    // Removal: exactly the bytes of before.
    const x = await remove(d);
    expect(x.code, x.said).toBe(0);
    expect(readFileSync(join(d, 'index.html')).equals(was)).toBe(true);
  });

  it('edited by its owner after the install, and then HereWide removed: the owner\'s own bytes, old and new, are all there', async () => {
    const d = temp(), was = latin(PAGE);
    writeFileSync(join(d, 'index.html'), was); writeFileSync(join(d, 'package.json'), '{"name":"cafe","private":true}\n');
    expect((await install(d)).code).toBe(0);
    const mine = latin('<!-- ferm\u00e9 le 1er mai -->\n');
    writeFileSync(join(d, 'index.html'), Buffer.concat([readFileSync(join(d, 'index.html')), mine]));
    const x = await remove(d);
    expect(x.code, x.said).toBe(0);
    expect(readFileSync(join(d, 'index.html')).equals(Buffer.concat([was, mine]))).toBe(true);
  });

  it('saved as UTF-16 by Windows PowerShell: the line goes in as UTF-16, and removal gives the file back', async () => {
    const d = temp(), was = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<!doctype html>\r\n<html>\r\n<head>\r\n<title>Caf\u00e9 \u20ac5</title>\r\n</head>\r\n<body>\r\n<p>Bonjour</p>\r\n</body>\r\n</html>\r\n', 'utf16le')]);
    writeFileSync(join(d, 'index.html'), was); writeFileSync(join(d, 'package.json'), '{"name":"cafe","private":true}\n');
    const r = await install(d);
    expect(r.code, r.said).toBe(0);
    const now = readFileSync(join(d, 'index.html'));
    expect([now[0], now[1]]).toEqual([0xff, 0xfe]);
    expect(now.toString('utf16le')).toContain('herewide.js');
    expect(now.toString('utf16le')).toContain('Caf\u00e9 \u20ac5');
    expect((await remove(d)).code).toBe(0);
    expect(readFileSync(join(d, 'index.html')).equals(was)).toBe(true);
  });
});

describe('text and bytes of a file of yours', () => {
  it('come back as they were: UTF-8, UTF-8 with its mark, ISO-8859-1, UTF-16', () => {
    for (const bytes of [Buffer.from('Caf\u00e9 \u20ac5 \u2019\n'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Caf\u00e9\r\n')]), latin('Caf\u00e9 \u00e0 \u00a35\r\n'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Caf\u00e9 \u20ac5\r\n', 'utf16le')]), Buffer.from([0x80, 0x81, 0xfe, 0xff, 0x00, 0x41])]) {
      expect(bytesOf(textOf(bytes), bytes).equals(bytes), bytes.toString('hex')).toBe(true);
      // With a plain line added, everything that was there is still there, byte for byte.
      const more = bytesOf(`${textOf(bytes)}added by HereWide\n`, bytes);
      expect(more.subarray(0, bytes.length).equals(bytes), bytes.toString('hex')).toBe(true);
    }
  });
  it('a character the file\'s own encoding does not have is refused before anything is written, never written as another one', () => {
    const d = temp(), at = join(d, 'app.js'), was = latin('// Caf\u00e9\nconst a = 1;\n');
    writeFileSync(at, was);
    expect(() => bytesOf('// Caf\u00e9 \u2019\n', was, at)).toThrow(NotYourEncoding);
    expect(canTake(at, `${readYours(at, 'utf8')}// it\u2019s ours\n`)).toBe(false);
    expect(() => writeYours(at, `${readYours(at, 'utf8')}// it\u2019s ours\n`)).toThrow(/not saved as UTF-8/);
    expect(readFileSync(at).equals(was)).toBe(true);
    // Plain text goes in, and a new file is UTF-8.
    writeYours(at, `${readYours(at, 'utf8')}const b = 2;\n`);
    expect(readFileSync(at).equals(Buffer.concat([was, Buffer.from('const b = 2;\n')]))).toBe(true);
    writeYours(join(d, 'new.txt'), 'Caf\u00e9 \u2019\n');
    expect(readFileSync(join(d, 'new.txt')).equals(Buffer.from('Caf\u00e9 \u2019\n', 'utf8'))).toBe(true);
  });
});

describe('lines taken out of a file with both kinds of line ending', () => {
  it('leave every other line with the ending it has', () => {
    const source = 'one\r\ntwo\nOURS\r\nthree\nfour\r\n';
    expect(relined(source, (l) => (l === 'OURS' ? null : l))).toBe('one\r\ntwo\nthree\nfour\r\n');
    expect(relined('one\ntwo\r\nOURS', (l) => (l === 'OURS' ? null : l))).toBe('one\ntwo'); // the last line taken: as a join gives it, no ending after "two"
    expect(relined('one\r\ntwo\n', (l) => l)).toBe('one\r\ntwo\n');
    expect(relined('', (l) => l)).toBe('');
  });
  it('the two lines that serve the actions go into a server file with both kinds of ending, and every line of yours keeps the bytes it has; taken out again, the file is as it was', () => {
    const mark = '// herewide:actions';
    for (const yours of [
      "import express from 'express';\r\nconst app = express();\napp.get('/', (q, a) => a.send('hi'));\r\napp.listen(3000);\n",
      "import express from 'express';\nconst app = express();\r\napp.get('/', (q, a) => a.send('hi'));\napp.listen(3000);", // no ending after the last line
      "import express from 'express';\r\nconst app = express();\r\napp.listen(3000);\r\n",
      "import express from 'express';\nconst app = express();\napp.listen(3000);\n",
    ]) {
      const e = mountEdit(yours, { file: 'app.js', line: 2, kind: 'express', ident: 'app', module: 'esm' } as Mount, './herewide-actions.mjs');
      expect(e, JSON.stringify(yours)).not.toBeNull();
      expect(e!.added).toHaveLength(2);
      // Without the two marked lines (each with its own ending), what is left is the file as it was, byte for byte.
      expect(e!.text.split(/(?<=\n)/).filter((l) => !l.trimEnd().endsWith(mark)).join(''), JSON.stringify(yours)).toBe(yours);
      expect(stripMount(e!.text), JSON.stringify(yours)).toBe(yours);
      // A line of the developer's own added later, with the other kind of ending, stays as it is when HereWide is taken out.
      expect(stripMount(`${e!.text}${e!.text.endsWith('\n') ? '' : '\n'}// mine\r\n`)).toBe(`${yours}${yours.endsWith('\n') ? '' : '\n'}// mine\r\n`);
    }
  });

  it('a line of the installer\'s among mixed endings is taken out, and nothing else moves', () => {
    const mark = '// herewide:customers';
    const yours = "import express from 'express';\r\nconst app = express();\napp.listen(3000);\r\n";
    const withOurs = yours.replace('const app = express();\n', `const app = express();\nimport { access } from './herewide-customers.mjs'; ${mark}\r\n`);
    expect(stripCustomers(withOurs)).toBe(yours);
  });
});

describe('any step that rewrites a file with both kinds of line ending', () => {
  const random = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const parts = (text: string) => { const p = text.split(/(\r?\n)/), out: Array<[string, string]> = []; for (let i = 0; i < p.length; i += 2) out.push([p[i]!, p[i + 1] ?? '']); return out; };

  it('leaves every line that was there with the ending it had, whatever was put in, taken out or changed around it (300 files)', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed), n = 3 + Math.floor(r() * 40);
      // A file of yours: every line its own text, each with one of the two endings, and with or without one after the last line.
      const was = Array.from({ length: n }, (_, i) => `line ${i} of mine${i === n - 1 && r() < 0.5 ? '' : r() < 0.5 ? '\r\n' : '\n'}`).join('');
      if (!/\r\n/.test(was) || !/(?:^|[^\r])\n/.test(was)) continue;
      // An edit as the installer's steps make it: lines taken out, changed and put in, and the whole joined again with one ending.
      const lines = was.split(/\r?\n/), edited: string[] = [];
      lines.forEach((l, i) => { if (r() < 0.1) edited.push(`put in before ${i}`); if (r() < 0.1) return; edited.push(r() < 0.1 ? `${l} // changed` : l); });
      const now = keepEndings(was, edited.join(r() < 0.5 ? '\r\n' : '\n'));
      const before = new Map(parts(was).map(([l, e]) => [l, e])), after = parts(now);
      expect(after.map(([l]) => l), `file ${seed}`).toEqual(edited); // no line is lost, added or changed by it
      after.forEach(([l, e], j) => {
        const had = before.get(l);
        // A line that stood there keeps its ending; only where it had none (it was the last) or has none now (it is the last) can that differ.
        if (had !== undefined && had !== '' && j < after.length - 1) expect(e, `file ${seed}, ${JSON.stringify(l)}`).toBe(had);
        if (j < after.length - 1) expect(e === '\r\n' || e === '\n', `file ${seed}, ${JSON.stringify(l)}`).toBe(true);
      });
    }
  });
  it('a file with one kind of ending is left to the step that wrote it, and nothing at all changes where nothing was edited', () => {
    expect(keepEndings('a\r\nb\r\n', 'a\r\nnew\r\nb\r\n')).toBe('a\r\nnew\r\nb\r\n');
    expect(keepEndings('a\nb\n', 'a\nnew\nb\n')).toBe('a\nnew\nb\n');
    expect(keepEndings('a\r\nb\nc', 'a\r\nb\nc')).toBe('a\r\nb\nc');
    // Both kinds: the line put in takes the ending of the line above it, and the two that were there keep theirs.
    expect(keepEndings('a\r\nb\nc\n', 'a\r\nnew\r\nb\r\nc\r\n')).toBe('a\r\nnew\r\nb\nc\n');
    expect(bytesOf('a\r\nnew\r\nb\r\nc\r\n', Buffer.from('a\r\nb\nc\n')).toString()).toBe('a\r\nnew\r\nb\nc\n');
  });
});

// The twenty-fourth independent reader, on the corrections above (27 December 2026): each of these was a fault those corrections had opened or left.
describe('what the corrections themselves had opened', () => {
  const SERVER = ["import express from 'express';", "import session from 'express-session';", 'const app = express();', "app.use(session({ secret: 's', resave: false, saveUninitialized: false }));", "app.get('/', (q, a) => a.send('hi'));", 'app.listen(3000);', ''];
  const shaped = (ending: (line: string, i: number) => string) => SERVER.map((l, i) => (i === SERVER.length - 1 ? l : l + ending(l, i))).join('');
  const both = (source: string): string => {
    const served = mountEdit(source, { file: 'app.js', line: 3, kind: 'express', ident: 'app', module: 'esm' } as Mount, './herewide-actions.mjs');
    expect(served).not.toBeNull();
    // What is written is the text in the file's own line endings (bytesOf), and that is what the next step reads.
    const onDisk = bytesOf(served!.text, Buffer.from(source)).toString();
    const after = expressEdit(onDisk, { customers: './herewide-customers.mjs', actions: './herewide-actions.mjs' }, false);
    expect(after).not.toBeNull();
    return bytesOf(after!, Buffer.from(onDisk)).toString();
  };
  const uses = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /\.use\(/.test(l)).map((l) => l.replace(/\s*\/\/ herewide:\w+$/, ''));

  it('Express with a session, in a server file with both kinds of line ending: the actions are served once, after the session, exactly as in a file with one kind', () => {
    const plain = uses(both(shaped(() => '\n')));
    expect(plain).toEqual(['app.use(assistantsFirst(herewide));', "app.use(session({ secret: 's', resave: false, saveUninitialized: false }));", 'app.use(herewideActions);']);
    // The line that makes the app ends otherwise than the rest; every third line; all of one kind.
    for (const ending of [(l: string) => (/express\(\)/.test(l) ? '\n' : '\r\n'), (l: string) => (/express\(\)/.test(l) ? '\r\n' : '\n'), (_: string, i: number) => (i % 3 ? '\n' : '\r\n'), () => '\r\n']) {
      const source = shaped(ending), text = both(source);
      expect(uses(text), JSON.stringify(source)).toEqual(plain);
      // And every line of the developer's own is still there with the ending it had.
      for (const [i, line] of SERVER.entries()) if (line && i < SERVER.length - 1) expect(text.includes(line + ending(line, i)), `${JSON.stringify(line)} in ${JSON.stringify(source)}`).toBe(true);
    }
  });

  it('a settings file saved as UTF-16 by Windows PowerShell gets one signing key, however often the command is run', () => {
    const d = temp(), at = join(d, '.env');
    writeFileSync(join(d, 'package.json'), '{"name":"x"}\n'); writeFileSync(join(d, '.gitignore'), '.env\n');
    writeFileSync(at, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('A=1\r\n', 'utf16le')]));
    const said: string[] = [];
    expect(actionsKey({ dir: d }, (l) => said.push(l))).toBe(0);
    const once = readFileSync(at);
    expect(once.toString('latin1').match(/^HEREWIDE_GRANT_KEY=/gm)).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) expect(actionsKey({ dir: d }, (l) => said.push(l))).toBe(0);
    expect(readFileSync(at).equals(once), 'a second key was added').toBe(true);
    expect(said.join('\n')).toMatch(/already: left as it is/);
    // What was there is there, byte for byte, before what was added.
    expect(once.subarray(0, 10).equals(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('A=1\r', 'utf16le')]))).toBe(true);
  });

  // The twenty-fifth reader, on the corrections just above.
  it('the line that serves the actions is taken where it stands: a comment that holds its words, or a commented-out copy of it, is left alone', () => {
    const plain = uses(both(shaped(() => '\n')));
    const withAbove = (comment: string, ending: string) => {
      const source = shaped(() => ending), served = mountEdit(source, { file: 'app.js', line: 3, kind: 'express', ident: 'app', module: 'esm' } as Mount, './herewide-actions.mjs')!;
      const onDisk = bytesOf(served.text, Buffer.from(source)).toString().replace(/^const app/m, () => `${comment}${ending}const app`);
      const after = expressEdit(onDisk, { customers: './herewide-customers.mjs', actions: './herewide-actions.mjs' }, false);
      expect(after, comment).not.toBeNull();
      return bytesOf(after!, Buffer.from(onDisk)).toString();
    };
    for (const ending of ['\n', '\r\n']) for (const comment of ['// app.use(herewideActions); // herewide:actions (moved, see below)', '// app.use(herewideActions); // herewide:actions', '/* app.use(herewideActions); // herewide:actions', '// see app.use(herewideActions); // herewide:actions and more']) {
      const text = withAbove(comment, ending);
      expect(uses(text).filter((l) => !/^\/[/*]/.test(l)), comment).toEqual(plain);
      // The comment is where it was, as it was.
      expect(text.includes(`${comment}${ending}const app = express();`), comment).toBe(true);
    }
  });

  it('your session on the last line of a file without a final line ending: the actions get a line of their own, and removal gives the file back', () => {
    for (const ending of ['\n', '\r\n']) {
      const source = SERVER.slice(0, 4).join(ending), served = mountEdit(source, { file: 'app.js', line: 3, kind: 'express', ident: 'app', module: 'esm' } as Mount, './herewide-actions.mjs')!;
      const onDisk = bytesOf(served.text, Buffer.from(source)).toString(), after = expressEdit(onDisk, { customers: './herewide-customers.mjs', actions: './herewide-actions.mjs' }, false);
      expect(after).not.toBeNull();
      const text = bytesOf(after!, Buffer.from(onDisk)).toString();
      expect(uses(text)).toEqual(['app.use(assistantsFirst(herewide));', "app.use(session({ secret: 's', resave: false, saveUninitialized: false }));", 'app.use(herewideActions);']);
      expect(text.endsWith('\n')).toBe(false);
      expect(stripMount(stripCustomers(text))).toBe(source);
    }
  });

  it('a key on the first line of a file that begins with a byte order mark is seen: no second one is written', () => {
    expect(setting('\uFEFFHEREWIDE_GRANT_KEY=old\nA=1\n', 'HEREWIDE_GRANT_KEY')).toBe('old');
    expect(setting(Buffer.from('\uFEFFHEREWIDE_GRANT_KEY=old\nA=1\n').toString('latin1'), 'HEREWIDE_GRANT_KEY')).toBe('old');
    const d = temp(), at = join(d, '.env.local'), had = Buffer.from('\uFEFFHEREWIDE_GRANT_KEY=old\nA=1\n');
    writeFileSync(join(d, 'package.json'), '{"name":"x","dependencies":{"next":"16.0.0"}}\n'); writeFileSync(join(d, '.gitignore'), '.env.local\n'); writeFileSync(at, had);
    const said: string[] = [];
    for (let i = 0; i < 2; i += 1) expect(actionsKey({ dir: d }, (l) => said.push(l))).toBe(0);
    expect(readFileSync(at).equals(had)).toBe(true);
    expect(said.join('\n')).not.toMatch(/byte order mark/); // Next.js reads that line
    // A server started with node --env-file does not read the first line of such a file: nothing is written there either, and the developer is told.
    const e = temp(), plain = join(e, '.env'); writeFileSync(join(e, 'package.json'), '{"name":"x"}\n'); writeFileSync(join(e, '.gitignore'), '.env\n'); writeFileSync(plain, had);
    const told: string[] = []; expect(actionsKey({ dir: e }, (l) => told.push(l))).toBe(0);
    expect(readFileSync(plain).equals(had)).toBe(true);
    expect(told.join('\n')).toMatch(/first line of \.env, which begins with a byte order mark: node --env-file does not read a setting there/);
    // Not on the first line: nothing to say.
    writeFileSync(plain, Buffer.from('\uFEFFA=1\nHEREWIDE_GRANT_KEY=old\n')); told.length = 0; expect(actionsKey({ dir: e }, (l) => told.push(l))).toBe(0);
    expect(told.join('\n')).not.toMatch(/byte order mark/);
  });

  it('connecting to HereWide writes its two settings once into a UTF-16 settings file, however often it is run', async () => {
    const d = temp(), at = join(d, '.env'), had = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('A=1\r\n', 'utf16le')]);
    writeFileSync(join(d, 'package.json'), '{"name":"x"}\n'); writeFileSync(join(d, '.gitignore'), '.env\n'); writeFileSync(at, had);
    writeFileSync(join(d, 'herewide-actions.mjs'), "import { createActions } from 'herewide/actions';\nexport const actions = createActions({\n  standalone: true,\n});\n");
    const answer = (async (u: string | URL | Request) => new Response('{}', { status: String(u).includes('/rules') ? 200 : 400 })) as typeof globalThis.fetch;
    const run = () => actionsConnect({ dir: d, origin: 'https://herewide.com', env: {}, fetchImpl: answer, signIn: async () => ({ projectKey: `pk_${'a'.repeat(24)}`, projectName: 'x', pageUrl: 'https://herewide.com/org/a/projects/b' }), secret: async () => `afk_abcd1234_${'k'.repeat(43)}`, open: () => true } as never, () => undefined);
    expect(await run()).toBe(0);
    const once = readFileSync(at), count = (b: Buffer, name: string) => b.toString('latin1').split(`${name}=`).length - 1;
    expect([count(once, 'HEREWIDE_PROJECT_KEY'), count(once, 'HEREWIDE_API_KEY')]).toEqual([1, 1]);
    expect(once.subarray(0, had.length).equals(had)).toBe(true);
    for (let i = 0; i < 2; i += 1) expect(await run()).toBe(0);
    expect(readFileSync(at).equals(once), 'the settings were written again').toBe(true);
  });

  it('a line HereWide changes keeps the ending it had; a large file keeps its endings; the mark at the start of a file stays at the start', () => {
    // One line changed among both kinds of ending.
    expect(keepEndings('a\r\nserver(app)\nc\r\n', 'a\r\nserver(wrap(app))\r\nc\r\n')).toBe('a\r\nserver(wrap(app))\nc\r\n');
    // 6,000 lines with both kinds, and edits far apart (an import at the top, a line near the end): only those two are new.
    const big = Array.from({ length: 6000 }, (_, i) => `line ${i}${i % 2 ? '\r\n' : '\n'}`).join(''), lines = big.split(/\r?\n/);
    lines.splice(5990, 0, 'near the end'); lines.splice(1, 0, 'at the top');
    const kept = keepEndings(big, lines.join('\r\n'));
    expect(kept.replace('at the top\r\n', '').replace('near the end\r\n', '').replace('near the end\n', '').replace('at the top\n', '')).toBe(big);
    // Two texts with nothing in common are answered at once, with every line still there.
    const other = Array.from({ length: 30000 }, (_, i) => `other ${i}`).join('\n'), began = Date.now();
    expect(keepEndings(big, other).split(/\r?\n/)).toEqual(other.split('\n'));
    expect(Date.now() - began).toBeLessThan(5000);
    // The mark: UTF-8 and UTF-16. A line put in at the very top goes after it.
    for (const [mark, kind] of [[Buffer.from([0xef, 0xbb, 0xbf]), 'utf8'], [Buffer.from([0xff, 0xfe]), 'utf16le']] as const) {
      const file = Buffer.concat([mark, Buffer.from('const a = 1;\r\n', kind)]), text = textOf(file);
      expect(text).toBe('const a = 1;\r\n');
      const now = bytesOf(`import x from 'y';\r\n${text}`, file);
      expect(now.subarray(0, mark.length).equals(mark)).toBe(true);
      expect(now.subarray(mark.length).toString(kind)).toBe("import x from 'y';\r\nconst a = 1;\r\n");
      expect(bytesOf(text, file).equals(file)).toBe(true);
    }
    // In a file that is neither, the same three bytes at its start are text, and stay.
    const odd = Buffer.from([0xef, 0xbb, 0xbf, 0xe9, 0x0a]);
    expect(bytesOf(`${textOf(odd)}x\n`, odd).equals(Buffer.concat([odd, Buffer.from('x\n')]))).toBe(true);
  });
});

describe('a run that was stopped half-way, in a project whose line endings were turned since', () => {
  it('is still put right by the next run: the record with other line endings is the same record', () => {
    // git with autocrlf rewrites .herewide/install.json on a checkout. The stopped step then looked finished, the originals kept for putting back
    // were thrown away, and a file cut short in the middle of its writing stayed (the twenty-second reader: the website did not start).
    const d = temp();
    mkdirSync(join(d, '.herewide'));
    writeFileSync(join(d, '.herewide/install.json'), '{\n  "products": [],\n  "changes": []\n}\n');
    writeFileSync(join(d, 'plan.json'), '{"whole": true}\n');
    writePending(d, [{ path: 'plan.json', content: '{"whole": true, "more": 1}\n' }]);
    writeFileSync(join(d, 'plan.json'), '{"whole": true, "mo'); // the write that was cut
    writeFileSync(join(d, '.herewide/install.json'), '{\r\n  "products": [],\r\n  "changes": []\r\n}\r\n');
    const r = recoverPending(d);
    expect(r?.restored).toEqual(['plan.json']);
    expect(readFileSync(join(d, 'plan.json'), 'utf8')).toBe('{"whole": true}\n');
    expect(existsSync(join(d, '.herewide/pending.json'))).toBe(false);
  });
  it('a record that truly is another one means the step was finished: nothing is put back', () => {
    const d = temp();
    mkdirSync(join(d, '.herewide'));
    writeFileSync(join(d, '.herewide/install.json'), '{"products": [], "changes": []}\n');
    writeFileSync(join(d, 'plan.json'), 'before\n');
    writePending(d, [{ path: 'plan.json', content: 'after\n' }]);
    writeFileSync(join(d, 'plan.json'), 'after\n');
    writeFileSync(join(d, '.herewide/install.json'), '{"products": ["actions"], "changes": []}\n');
    expect(recoverPending(d)).toBeNull();
    expect(readFileSync(join(d, 'plan.json'), 'utf8')).toBe('after\n');
  });
});
