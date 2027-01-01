import { existsSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';

/**
 * The address a project says it is published at, read from the files it already has (nothing is run, nothing is sent):
 * package.json "homepage", next.config / astro.config / nuxt.config / vite.config (site, siteUrl, metadataBase, basePath-free), vercel.json,
 * netlify.toml (url), wrangler (routes pattern), CNAME, a canonical link or og:url in the entry page, robots.txt Sitemap, and a public site
 * address in .env files (NEXT_PUBLIC_SITE_URL and the like: read for the address only, never copied anywhere).
 * Each finding says where it came from, so the person can see why. localhost and placeholder addresses are not findings.
 */
export interface SiteAddress { host: string; url: string; from: string }

const read = (root: string, p: string): string => { try { return readFileSync(join(root, p), 'utf8').slice(0, 200_000); } catch { return ''; } };
const URL_RE = /https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(?::\d{1,5})?(?:\/[^\s"'`<>)\]},]*)?/;
const IGNORED = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|example\.(com|org|net)$|.*\.localhost$|.*\.local$|yourdomain|your-site|your-domain|www\.example)/i;

export function hostOf(address: string): string | null {
  try {
    const h = new URL(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`).hostname.toLowerCase().replace(/^www\./, '');
    return h && h.includes('.') && !IGNORED.test(h) ? h : null;
  } catch { return null; }
}

export function findSiteAddresses(dir: string): SiteAddress[] {
  const root = resolve(dir);
  const found: SiteAddress[] = [];
  const add = (address: string | undefined | null, from: string) => {
    if (!address) return;
    const m = URL_RE.exec(address);
    const host = hostOf(m ? m[0] : address.trim());
    if (host && !found.some((f) => f.host === host)) found.push({ host, url: `https://${host}`, from });
  };
  try { add((JSON.parse(read(root, 'package.json')) as { homepage?: string }).homepage, 'package.json (homepage)'); } catch { /* none */ }
  for (const f of ['next.config.js', 'next.config.mjs', 'next.config.ts', 'astro.config.mjs', 'astro.config.ts', 'astro.config.js', 'nuxt.config.ts', 'nuxt.config.js', 'svelte.config.js', 'vite.config.ts', 'vite.config.js', 'gatsby-config.js', '_config.yml', 'config.toml', 'hugo.toml', 'docusaurus.config.js', 'docusaurus.config.ts']) {
    const s = read(root, f);
    const m = /\b(?:site|siteUrl|baseURL|baseUrl|metadataBase|url)\s*[:=]\s*(?:new URL\(\s*)?['"`](https?:\/\/[^'"`]+)['"`]/.exec(s);
    if (m) add(m[1], f);
  }
  const vercel = read(root, 'vercel.json');
  if (vercel) { const m = /"(?:alias|url|siteUrl)"\s*:\s*(?:\[\s*)?"([^"]+)"/.exec(vercel); if (m) add(m[1], 'vercel.json'); }
  const netlify = read(root, 'netlify.toml');
  if (netlify) { const m = /^\s*(?:url|URL|site_url)\s*=\s*"([^"]+)"/m.exec(netlify); if (m) add(m[1], 'netlify.toml'); }
  for (const f of ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']) {
    const s = read(root, f);
    const m = /\b(?:pattern|route)\s*[=:]\s*\[?\s*(?:\{[^}]*?pattern\s*[=:]\s*)?["']([A-Za-z0-9*.-]+\.[a-z]{2,}(?:\/\*)?)["']/.exec(s);
    if (m) add(m[1]!.replace(/\/\*$/, '').replace(/^\*\./, ''), f);
  }
  for (const f of ['CNAME', 'public/CNAME', 'static/CNAME']) add(read(root, f).split(/\r?\n/)[0], f);
  for (const f of ['index.html', 'public/index.html', 'src/index.html', 'src/app.html', 'app/layout.tsx', 'src/app/layout.tsx']) {
    const s = read(root, f);
    const m = /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(s) ?? /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(s) ?? /<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)["']/i.exec(s);
    if (m) add(m[1], f);
  }
  for (const f of ['public/robots.txt', 'robots.txt', 'static/robots.txt']) { const m = /^\s*Sitemap:\s*(\S+)/im.exec(read(root, f)); if (m) add(m[1], f); }
  for (const f of ['.env', '.env.local', '.env.production', '.env.example']) {
    if (!existsSync(join(root, f))) continue;
    const m = /^\s*(?:NEXT_PUBLIC_|VITE_|PUBLIC_|NUXT_PUBLIC_|GATSBY_|REACT_APP_)?(?:SITE_URL|SITE_ADDRESS|APP_URL|BASE_URL|PUBLIC_URL|WEBSITE_URL)\s*=\s*["']?(https?:\/\/[^\s"'#]+)/im.exec(read(root, f));
    if (m) add(m[1], `${f} (a public site address; the file is not copied)`);
  }
  return found;
}

/** domain from HereWide's list covers host: same name, or the host is under it (with or without www). */
export function covered(host: string, domains: string[]): boolean {
  const h = host.replace(/^www\./, '');
  return domains.some((d) => { const x = d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/^\*\./, ''); return h === x || h.endsWith(`.${x}`); });
}
