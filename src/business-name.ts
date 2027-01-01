/**
 * The business's own name and sentence, from what its site already says (the page title and description, Next.js metadata, else package.json), for
 * createActions({ business }): AI assistants are told whose tools they are connected to. A suggestion the developer sees and can change.
 */
import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join } from 'node:path';

const PAGES = ['index.html', 'public/index.html', 'src/index.html', 'views/index.html', 'templates/index.html', 'static/index.html', 'src/app.html', 'src/pages/index.astro', 'src/layouts/Layout.astro', 'src/layouts/BaseLayout.astro', 'templates/base.html', 'resources/views/welcome.blade.php', 'resources/views/layouts/app.blade.php', 'app/views/layouts/application.html.erb'];
const CONFIGS = ['nuxt.config.ts', 'nuxt.config.js'];
const LAYOUTS = ['app/layout.tsx', 'src/app/layout.tsx', 'app/layout.jsx', 'src/app/layout.jsx', 'app/layout.js', 'src/app/layout.js', 'app/page.tsx', 'src/app/page.tsx'];
/** Titles a starter template leaves behind say nothing about the business. */
const STARTER = /^(create next app|next\.?js|vite( \+ .*)?|react app|document|home|index|untitled|my app|app|website|welcome.*|hello.*)$/i;
const text = (s: string | undefined, most: number): string | undefined => {
  const t = s?.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&(#39|apos);/g, "'").replace(/&quot;/g, '"').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, most) : undefined;
};
/** "Two Cabins | Holiday cabins by the loch" is a name and a description. */
const split = (title: string): { name: string; rest?: string } => { const [a, ...b] = title.split(/\s+[|–—·:]\s+|\s+-\s+/); return { name: a!.trim(), ...(b.length ? { rest: b.join(', ').trim() } : {}) }; };

export interface GuessedBusiness { name: string; about?: string; from: string }
export function businessFrom(dir: string, pkg: Record<string, unknown> = {}): GuessedBusiness | null {
  for (const f of [...PAGES, ...LAYOUTS, ...CONFIGS]) {
    if (!existsSync(join(dir, f))) continue;
    let src = ''; try { src = readFileSync(join(dir, f), 'utf8').slice(0, 60_000); } catch { continue; }
    const html = PAGES.includes(f);
    const site = html ? text(/<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']+)/i.exec(src)?.[1], 80) : undefined;
    const meta = html || CONFIGS.includes(f) ? src : /\bmetadata\b[^=]*=\s*\{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
    const title = text(html ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(meta)?.[1] : (/\bdefault\s*:\s*(["'`])(.*?)\1/.exec(meta) ?? /\btitle\s*:\s*(["'`])(.*?)\1/.exec(meta))?.[2], 120);
    const said = text(html ? /<meta[^>]+name=["']description["'][^>]*content=(["'])([\s\S]*?)\1/i.exec(meta)?.[2] : /\bdescription\s*:\s*(["'`])(.*?)\1/.exec(meta)?.[2], 240);
    const t = title ? split(title) : null;
    const name = site ?? t?.name;
    // A title filled in by code ({title}, <%= … %>, {{ … }}) is no name.
    if (name && name.length > 1 && !/[{}<>%$]/.test(name) && !STARTER.test(name)) { const about = said ?? t?.rest; return { name: name.slice(0, 80), ...(about ? { about } : {}), from: f }; }
  }
  const own = typeof pkg.name === 'string' ? pkg.name.replace(/^@[^/]+\//, '').replace(/[-_.]+/g, ' ').trim() : '';
  if (!own || STARTER.test(own)) return null;
  const said = text(typeof pkg.description === 'string' ? pkg.description : undefined, 240);
  return { name: own.replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 80), ...(said ? { about: said } : {}), from: 'package.json' };
}
/** The line for the actions file. */
export function businessLines(b: GuessedBusiness | null): string[] {
  const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  return [
    `  // Whose tools these are: AI assistants are told this when they connect, so they know to use them for your business.${b ? ` Taken from ${b.from}: check it.` : ''}`,
    `  ${b ? '' : '// '}business: { name: ${q(b?.name ?? 'Your business name')}, about: ${q(b?.about ?? (b ? '' : 'What you sell or do, and where, in one sentence'))} },`.replace(", about: ''", ''),
  ];
}
