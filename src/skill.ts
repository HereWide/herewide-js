import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { canTake, readFileSync, writeFileSync } from './your-bytes';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDependencyWarnings } from './commerce-onboard';
import { cursorRule } from '../vendor/contracts/assistant-install';
import { sha256 } from './manifest';

/**
 * `herewide add skill`: puts HereWide's instructions where AI coding assistants look for them (locations checked in each tool's own documentation,
 * 15 December 2026):
 *   .claude/skills/<name>/SKILL.md   Claude Code (Cursor reads it too)
 *   .agents/skills/<name>/SKILL.md   the open Agent Skills location: Codex, Cursor, and Gemini CLI where enabled
 *   AGENTS.md                        Codex, Cursor and others: short marked blocks pointing at the skills (appended, never replaced)
 *   GEMINI.md                        Gemini CLI's always-loaded file: the same blocks, written only when the project already uses Gemini CLI
 *                                    (a GEMINI.md or a .gemini folder) or `--assistant gemini` asks for it
 *   .cursor/rules/herewide.mdc       Cursor's project rule (agent-requested), written when the project has a .cursor folder or `--assistant cursor`
 * `--assistant` (or `--for`) chooses: claude (.claude/skills), codex (.agents/skills, AGENTS.md), cursor (the rule), gemini (.agents/skills, GEMINI.md),
 * all. Without it, everything the project's assistants read is written.
 * Two skills: `herewide` (install, check, findings, remove) and `herewide-commerce` (selling to AI assistants, sandbox). Writes nothing outside the project,
 * never a secret, and `--remove` takes out exactly these things, under today's names and the earlier ones. Status: implemented, locally tested.
 */
export const SKILL_NAMES = ['herewide', 'herewide-commerce'] as const;
export const SKILL_NAME = 'herewide-commerce';
export const SKILL_DIRS = ['.claude/skills', '.agents/skills'] as const;
export type Assistant = 'claude' | 'codex' | 'cursor' | 'gemini';
/** Folder and block names used before the product was called HereWide: recognised and removed, never written. */
const EARLIER = [{ name: 'actfor-commerce', block: 'actfor-skill' }];
const BLOCKS: Record<(typeof SKILL_NAMES)[number], string> = { herewide: 'herewide', 'herewide-commerce': 'herewide-commerce' };

const packagedFile = (name: string, file: string): string | null => {
  try { return readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'skills', name, file), 'utf8').replace(/\r\n/g, '\n'); } catch { return null; }
};
/** The packaged skill: skills in the repository and next to dist/ in the npm package. */
export function packagedSkill(name: string = SKILL_NAME): { skill: string; snippet: string } | null {
  const skill = packagedFile(name, 'SKILL.md');
  const snippet = packagedFile(name, 'AGENTS.snippet.md');
  return skill && snippet ? { skill, snippet } : null;
}

function withoutBlock(text: string, block: string): string | null {
  const start = `<!-- ${block}:start -->`;
  const end = `<!-- ${block}:end -->`;
  const s = text.indexOf(start);
  const e = text.indexOf(end);
  if (s < 0 || e < s) return null;
  return text.slice(0, s).replace(/\n+$/, '\n') + text.slice(e + end.length).replace(/^\r?\n/, '');
}
/**
 * SHA-256 of every SKILL.md and Cursor rule HereWide has written until now (line endings as \n), from the history of this repository: so an untouched one from
 * an earlier version is updated and removed as ours. When either text changes, add its new sum here: tests/unit/night-cli-skill.test.ts prints it.
 */
export const WRITTEN_BEFORE: ReadonlySet<string> = new Set([
  // .claude/skills/herewide/SKILL.md, 14 to 25 December 2026
  'a3a895d1f12668c97c3cf9a4e8d18503644e07c8166b5b5e13e7921e91478cc0',
  '2a63b8d5cf5a766d9d8ea586915a9bb02bec8ec86da67490e6c77e763ffa74cc',
  'c41b3d2dd81827544715f6a811c6171435e630d41988a9ded8dfaef9cc8be6e3',
  '756ea397c2e48fd4be76a8de459efacf9c4b99460293cea30d69ba4dd779d35f',
  '78a6d4d4bafd611898e6b8208043f6f4e99d12ac12eccc50cf0f6eb7c779d0c5',
  '613191e99fb3dbd7eff2374b2e35c84ffa49767dab8afe33aed1728e0f7b7768',
  'bc1b4d55d02474026971d4b47b5f18ac8e2354e42d338b5592d1950657d8ef7a',
  'efe6a215614b1ed3b30ced2a11834079942725c39027e183f5414009e4a91ce0',
  'd002c7fade0bfa24569b3a50c56737041671079901ac517afe89f66b67e1826f',
  '51666d8ff585c9b3b4206b0299b46e08c26e36cc7d62825a760141014c010b3a',
  'd6623e8a3488404676e92fbaddcc3725669b28f540c7090ec3bf835b0d737513',
  '6ba52232374bea1b5e7c1134d0d3e3da29cabe77f3a517c3e13dd456f784680d',
  '467e345e6c31061752f813fbe5caefbd8afc4e9ad16fa4427730aa7a62e18764',
  'f0b79aee0200585ca90bac9317483476b02f5c130586728d982209bace1767d3',
  '1a7d90ed545b8d68ba82bf20402cc526f29c0e4b1899eb838970c91f333028d0',
  '459c593a13f8ffb5c558f3b72640e5d9ddb716c8c22c186e8dc7d19e69c24e94',
  '9832ac3f48542105925aefe317950bbe2d93c4a03049f5f86aaac63f51b02cbb',
  '8d76326d0747a9710be02a196029ea95e8bce26dff07f693298089cec6a1f5a0',
  'b9ee474ea2a0600fb5013f37b920625a6f852c5da78dbb25d8c6d4601a928aa4',
  '6debe26cae096245af80d5e7ae73e2f4d2e0fd39ebd9db211c62eb460440e396',
  // .claude/skills/herewide-commerce/SKILL.md
  'b849bedff795316c7ffc728dfc9e99bfac07e3f8029e9759fde0a7749c954713',
  '7e2a60b9f83d67bc2da5c2d926098bc225cb404b46abd2c6994f9b9c49b7cdad',
  '0c4a867d991e24d4ad174735ac0c046a0224fa7ba12edc4a8170a10691ad2ba0',
  '30df64d7e475a25669fb991e133060c858df2bf97475a81de3361d345b28cea2',
  // .cursor/rules/herewide.mdc
  '648f49cb1a56ae1dca56e01058ac3231b93b770003aeee3fc1dfdcabc9e27989',
  '66d72099ebdf1c1e6da56230cf1ced37963703a59552a5531c259a6dd480d221',
  'b6b390b21086cb5fd18317ea654d76da4df44efc097dfeefbb17660c0075c105',
  '32abf0149e2725ab2b6d06a7674a2b617b34be78b6702bc8c75aef8dcc162ecc',
  'f3475ebcba3854ea182e430f7970260bd651e4fa4ff26853a17fd7b5e0c60283',
  '33972c7a87216e2833e75e3a8ccd9df1006ece872ca5a50302f24ce4b485294c',
  'd77e498c5b085efd77950c199b587dee1939656bc9052c9e62cf005b5ccd22ff',
  '47620e6b5a157fc319afaf53ce99e6d5efb24be24c536ecdae83f0af307e5433',
  '17b47b3fdbd57b7f8dc897d24010bb6d8d7a562c87a03d0825eaa7f80710ac0c',
  'c6b36490d8bb7c28e1fe7254a6cdc081c8915d226b07a9aaa06d027f82553bd6',
  'cf47b2fb1260f35bf0fa78cf8c41f7173038e65d165cd9eb7f955495d72cbadc',
  '84e4fbad112efa74667be4ca6d5d056a58096d205665380f28de5468007c0dab',
  '5d6d5c2006bd08daa0e8c5ad2ef173a78c9079ccf42475a8198145b0910272a4',
  'b4bbf53bd8fbda1a1f7e26d2be566bc3bc0a14fb1b3aadb9b9def8491ce2381f',
  'da55147afafc88085ac266dfc7f1d55e0b82dac729060676065759393f9598ce',
]);
const plain = (text: string): string => text.replace(/\r\n/g, '\n');
/**
 * Ours when it is the file we ship, or exactly one an earlier version wrote. An edited file is the person's. Only under the name from before HereWide,
 * which no published version ever wrote, is a file still known by the line that says what generated it.
 */
const isOurs = (name: string, content: string): boolean => plain(content) === packagedFile(name, 'SKILL.md') || WRITTEN_BEFORE.has(sha256(plain(content)))
  || (EARLIER.some((e) => e.name === name) && /Generated by scripts\/gen-actfor-skill\.ts/.test(content));

export function addSkill(input: { dir: string; remove: boolean; dryRun: boolean; for?: Assistant[] }): { code: number; lines: string[] } {
  const root = resolve(input.dir);
  const lines: string[] = [];
  const verb = input.dryRun ? (input.remove ? 'would remove' : 'would write') : input.remove ? 'removed' : 'wrote';
  if (!existsSync(root)) return { code: 2, lines: [`${root} does not exist.`] };
  const pathOf = (dir: string, name: string) => resolve(root, ...dir.split('/'), name, 'SKILL.md');
  const drop = (dir: string, name: string): void => {
    const path = pathOf(dir, name);
    if (!existsSync(path)) return;
    if (!isOurs(name, readFileSync(path, 'utf8'))) { lines.push(`kept ${dir}/${name}/SKILL.md (you edited it)`); return; }
    if (!input.dryRun) { rmSync(path); for (let d = dirname(path); d !== root && readdirSync(d).length === 0; d = dirname(d)) rmdirSync(d); }
    lines.push(`${input.dryRun ? 'would remove' : 'removed'} ${dir}/${name}/SKILL.md`);
  };
  /** A context file (AGENTS.md, GEMINI.md) without our blocks: today's names and the earlier ones. */
  const bareOf = (file: string) => {
    const current = existsSync(resolve(root, file)) ? readFileSync(resolve(root, file), 'utf8') : '';
    let bare = current;
    for (const block of [...Object.values(BLOCKS), ...EARLIER.map((e) => e.block)]) bare = withoutBlock(bare, block) ?? bare;
    return { current, bare };
  };
  const wanted = input.for?.length ? input.for : null;
  const gemini = wanted ? wanted.includes('gemini') : existsSync(resolve(root, 'GEMINI.md')) || existsSync(resolve(root, '.gemini'));
  const cursor = wanted ? wanted.includes('cursor') : existsSync(resolve(root, '.cursor'));
  const agentsMd = !wanted || wanted.includes('codex');
  const skillDirs = SKILL_DIRS.filter((d) => !wanted || (d === '.claude/skills' ? wanted.includes('claude') : wanted.includes('codex') || wanted.includes('gemini')));
  const contextFiles: Array<[string, string]> = [...(agentsMd ? [['AGENTS.md', 'Codex, Cursor and others'] as [string, string]] : []), ...(gemini ? [['GEMINI.md', 'Gemini CLI'] as [string, string]] : [])];
  const RULE = '.cursor/rules/herewide.mdc';
  const rule = cursorRule();
  const ruleIsOurs = (text: string): boolean => plain(text) === rule || WRITTEN_BEFORE.has(sha256(plain(text)));
  const dropRule = (): void => {
    const path = resolve(root, RULE);
    if (!existsSync(path)) return;
    if (!ruleIsOurs(readFileSync(path, 'utf8'))) { lines.push(`kept ${RULE} (you edited it)`); return; }
    if (!input.dryRun) { rmSync(path); for (let d = dirname(path); d !== root && readdirSync(d).length === 0; d = dirname(d)) rmdirSync(d); }
    lines.push(`${input.dryRun ? 'would remove' : 'removed'} ${RULE}`);
  };

  if (input.remove) {
    for (const dir of SKILL_DIRS) for (const name of [...SKILL_NAMES, ...EARLIER.map((e) => e.name)]) drop(dir, name);
    dropRule();
    for (const file of ['AGENTS.md', 'GEMINI.md']) {
      const { current, bare } = bareOf(file);
      if (bare === current) continue;
      if (!input.dryRun) { if (bare.trim() === '') rmSync(resolve(root, file)); else writeFileSync(resolve(root, file), bare); }
      lines.push(`${verb} the HereWide blocks from ${file}${bare.trim() === '' ? ' (the file is deleted: it held nothing else)' : ''}`);
    }
    if (!lines.length) lines.push('Nothing to remove: no HereWide skill found here.');
    return { code: 0, lines };
  }
  const packaged = SKILL_NAMES.map((name) => ({ name, files: packagedSkill(name) }));
  if (packaged.some((p) => !p.files)) return { code: 1, lines: ['The skill files are missing from this copy of the command-line tool (skills). Reinstall it.'] };
  for (const dir of skillDirs) for (const { name } of packaged) {
    if (existsSync(pathOf(dir, name)) && !isOurs(name, readFileSync(pathOf(dir, name), 'utf8'))) return { code: 1, lines: [`Refusing: ${dir}/${name}/SKILL.md exists and was not written by HereWide. Move it or merge by hand, then run this again.`] };
  }
  for (const dir of SKILL_DIRS) for (const e of EARLIER) drop(dir, e.name);
  const who: Record<string, string> = { '.claude/skills': 'Claude Code; Cursor reads it too', '.agents/skills': 'Codex, Cursor, and Gemini CLI where skills are enabled' };
  for (const dir of skillDirs) for (const { name, files } of packaged) {
    const now = existsSync(pathOf(dir, name)) ? plain(readFileSync(pathOf(dir, name), 'utf8')) : null;
    if (now === files!.skill) { lines.push(`unchanged ${dir}/${name}/SKILL.md`); continue; }
    if (!input.dryRun) { mkdirSync(dirname(pathOf(dir, name)), { recursive: true }); writeFileSync(pathOf(dir, name), files!.skill); }
    lines.push(now === null ? `${verb} ${dir}/${name}/SKILL.md (${who[dir]})` : `${input.dryRun ? 'would update' : 'updated'} ${dir}/${name}/SKILL.md from an earlier version (${who[dir]})`);
  }
  if (cursor) {
    const path = resolve(root, RULE);
    const current = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
    if (current !== null && !ruleIsOurs(current)) lines.push(`kept ${RULE} (yours: not changed)`);
    else if (current === rule) lines.push(`unchanged ${RULE}`);
    else { if (!input.dryRun) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, rule); } lines.push(current === null ? `${verb} ${RULE} (Cursor)` : `${input.dryRun ? 'would update' : 'updated'} ${RULE} from an earlier version (Cursor)`); }
  }
  for (const [file, readers] of contextFiles) {
    const { current, bare } = bareOf(file);
    const base = bare && !bare.endsWith('\n') ? `${bare}\n` : bare;
    const next = `${base}${base ? '\n' : ''}${packaged.map((p) => p.files!.snippet.trimEnd()).join('\n\n')}\n`;
    if (next !== current && !canTake(resolve(root, file), next)) lines.push(`${file} is not saved as UTF-8, and the lines for it cannot be written in its own encoding: left as it is. Save it as UTF-8 and run this again.`);
    else if (next !== current) { if (!input.dryRun) writeFileSync(resolve(root, file), next); lines.push(`${verb} marked blocks in ${file} (${readers}; the rest of the file is untouched)`); }
    else lines.push(`unchanged ${file}`);
  }
  lines.push('', 'Now ask your assistant: "Install HereWide on my website", or "Connect this project to AI shopping assistants with HereWide" (sandbox only).');
  lines.push(...localDependencyWarnings(root));
  if (input.dryRun) lines.push('Dry run: nothing was changed.');
  return { code: 0, lines };
}
