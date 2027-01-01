import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, resolve } from 'node:path';
import { detectSite, rootGenerator } from './architecture';

/**
 * What a project is built with and what it already uses, read from files only (package.json, config files, entry files). Nothing is
 * executed, nothing is sent anywhere. Used by `herewide setup`, `herewide doctor` and the MCP tools so the person (or their AI assistant) sees
 * what HereWide will do before it does it.
 *
 * Support levels are exact and come from this repository's own tests:
 *   run-tested   installed into a real project of that kind and built or run with the script in place;
 *   file-tested  the files HereWide writes are tested on fixture projects, but no real build of that framework was run here;
 *   manual       detected, but HereWide only prints instructions (no automatic change).
 */
export type SupportLevel = 'run-tested' | 'file-tested' | 'manual';
export interface Framework { id: string; name: string; support: SupportLevel; note: string }
export interface Existing { id: string; name: string; advice: string }
export interface Detection { framework: Framework | null; packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun' | null; typescript: boolean; existing: Existing[] }

const FRAMEWORKS: Array<Framework & { test: (d: Deps, f: (p: string) => boolean) => boolean }> = [
  { id: 'next', name: 'Next.js', support: 'run-tested', note: 'Website script in the root layout (App Router) or _document (Pages Router); server client and onRequestError error reporting.', test: (d) => d.has('next') },
  { id: 'nuxt', name: 'Nuxt', support: 'run-tested', note: 'Website script through a generated client plugin (app/plugins/herewide.client in Nuxt 4, plugins/ in Nuxt 3); server client for server routes.', test: (d) => d.has('nuxt') },
  { id: 'sveltekit', name: 'SvelteKit', support: 'run-tested', note: 'Website script in src/app.html; server client for +server and hooks files.', test: (d) => d.has('@sveltejs/kit') },
  { id: 'react-router', name: 'React Router (framework mode) / Remix', support: 'file-tested', note: 'Website script in the <head> of app/root (React Router framework mode was built and run with it; Remix has only file tests).', test: (d) => d.has('@react-router/dev') || d.has('@remix-run/react') },
  { id: 'astro', name: 'Astro', support: 'run-tested', note: 'Website script in each layout with a <head> (src/**/*.astro), version from PUBLIC_HEREWIDE_RELEASE.', test: (d) => d.has('astro') },
  { id: 'vite', name: 'Vite (React, Vue, Svelte or plain)', support: 'run-tested', note: 'Website script in index.html (a vanilla Vite build was run with it); framework plugins are not involved.', test: (d, f) => d.has('vite') && f('index.html') },
  { id: 'vue-cli', name: 'Vue CLI / Create React App', support: 'file-tested', note: 'Website script in public/index.html.', test: (d, f) => (d.has('@vue/cli-service') || d.has('react-scripts')) && f('public/index.html') },
  { id: 'wordpress', name: 'WordPress', support: 'run-tested', note: 'herewide install writes one must-use plugin (wp-content/mu-plugins/herewide.php) that adds the script to every page; herewide remove deletes it.', test: (_d, f) => f('wp-config.php') || f('wp-content') || f('wp-includes') },
  { id: 'node', name: 'Node.js server (Express, Fastify, Koa, Hono, NestJS)', support: 'file-tested', note: 'Server client file; call reportError from your error handler (instructions printed).', test: (d) => ['express', 'fastify', 'koa', 'hono', '@nestjs/core'].some((x) => d.has(x)) },
  { id: 'html', name: 'Static HTML', support: 'run-tested', note: 'Website script before </head> in index.html.', test: (_d, f) => f('index.html') || f('public/index.html') },
];

const EXISTING: Array<Existing & { test: (d: Deps, f: (p: string) => boolean, html: string) => boolean }> = [
  { id: 'supabase', name: 'Supabase', advice: 'Keep Supabase Auth for sign-in; send user.id as customer_ref (never an email) when you identify or sync customers.', test: (d) => d.has('@supabase/supabase-js') || d.has('@supabase/ssr') },
  { id: 'stripe', name: 'Stripe', advice: 'Connect the Stripe connector (Connectors page) with a test-mode signing secret; set metadata.actfor_order_ref on Checkout sessions.', test: (d) => d.has('stripe') || d.has('@stripe/stripe-js') },
  { id: 'vercel', name: 'Vercel', advice: 'Put HEREWIDE_API_KEY in Project → Settings → Environment Variables (server only); record releases from VERCEL_GIT_COMMIT_SHA.', test: (_d, f) => f('vercel.json') || f('.vercel') },
  { id: 'clerk', name: 'Clerk', advice: 'Keep Clerk for sign-in; use its user id as customer_ref.', test: (d) => [...d].some((x) => x.startsWith('@clerk/')) },
  { id: 'next-auth', name: 'Auth.js / NextAuth', advice: 'Keep it for sign-in; use the session user id as customer_ref.', test: (d) => d.has('next-auth') || d.has('@auth/core') },
  { id: 'sentry', name: 'Sentry', advice: 'HereWide error tracking can run alongside Sentry; turn off one of them per environment to avoid double reporting.', test: (d) => [...d].some((x) => x.startsWith('@sentry/')) },
  { id: 'posthog', name: 'PostHog', advice: 'Both can run together; if you replace PostHog, remove its script so visitors are not measured twice.', test: (d, _f, h) => d.has('posthog-js') || h.includes('posthog') },
  { id: 'google-analytics', name: 'Google Analytics', advice: 'Both can run together; with Consent on, HereWide can ask once for both.', test: (d, _f, h) => d.has('@next/third-parties') || /gtag\(|googletagmanager\.com/.test(h) },
  { id: 'cookie-banner', name: 'An existing cookie banner', advice: 'Keep one banner: install with --consent external and call herewide.consent.set({...}) from its callback.', test: (d, _f, h) => d.has('react-cookie-consent') || d.has('vanilla-cookieconsent') || /cookiebot|onetrust|cookieyes|iubenda/i.test(h) },
  { id: 'csp', name: 'A Content-Security-Policy', advice: 'Add the HereWide origin to script-src and connect-src (herewide doctor checks the live page).', test: (_d, f, h) => /Content-Security-Policy/i.test(h) || f('middleware.ts') || f('src/middleware.ts') || f('proxy.ts') },
];

type Deps = Set<string>;

/**
 * Stripe Connect (a marketplace or platform paying others out): the project's own code names it. A Connect sale is partly someone else's
 * money, so connecting the Stripe account here would count the whole amount as the project's own. Read from source files only.
 */
const CONNECT = /\b(?:transfer_data|application_fee_amount|application_fee_percent|on_behalf_of|stripeAccount|stripe_account|accounts\.create|accountLinks\.create|account\.updated|transfer\.created|payout\.paid|capability\.updated)\b/;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|rb|php|go|java|cs|vue|svelte)$/i;
export function usesStripeConnect(dir: string): boolean {
  const root = resolve(dir);
  let seen = 0;
  const go = (at: string, depth: number): boolean => {
    let entries: import('node:fs').Dirent[] = [];
    try { entries = readdirSync(at, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
      if (++seen > 6000) return false;
      const abs = join(at, e.name);
      if (e.isDirectory()) { if (depth < 8 && !/^(node_modules|dist|build|out|coverage|vendor|\..*)$/i.test(e.name) && go(abs, depth + 1)) return true; continue; }
      if (!e.isFile() || !SOURCE.test(e.name) || /\.(?:test|spec)\./.test(e.name)) continue;
      try { if (statSync(abs).size < 300_000 && /stripe/i.test(readFileSync(abs, 'utf8')) && CONNECT.test(readFileSync(abs, 'utf8'))) return true; } catch { /* unreadable */ }
    }
    return false;
  };
  return go(root, 0);
}

export const STRIPE_CONNECT_ADVICE = 'Stripe Connect found in your code (you pay others out). Do not connect Stripe here: it would count each whole sale as yours. Report each sale from your server with own_amount_minor for your commission (Developers, Documentation).';

export function detectProject(dir: string): Detection {
  const root = resolve(dir);
  const f = (p: string) => existsSync(resolve(root, p));
  let deps: Deps = new Set();
  try {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    deps = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  } catch { /* no package.json: static site or WordPress */ }
  // A little of the text that usually reveals third-party scripts and policies (entry HTML, Next config, root layout).
  let html = '';
  for (const p of ['index.html', 'public/index.html', 'src/app.html', 'next.config.js', 'next.config.mjs', 'next.config.ts', 'app/layout.tsx', 'src/app/layout.tsx', 'pages/_document.tsx']) {
    try { html += readFileSync(resolve(root, p), 'utf8').slice(0, 50_000); } catch { /* absent */ }
  }
  let fw: Framework | null = FRAMEWORKS.find((x) => x.test(deps, f)) ?? null;
  // An index.html beside a site generator is often what its last build wrote, so it does not make this a site of plain HTML files.
  if (!fw || fw.id === 'html') {
    const { site, stop } = detectSite(root);
    const generator = rootGenerator(root);
    if (stop?.generator) fw = { id: stop.generator.id, name: stop.generator.name, support: 'manual', note: `Add the website line in ${stop.generator.file} (herewide install prints it).` };
    else if (generator && site) fw = { id: generator, name: site.name, support: 'file-tested', note: `Website script before </head> in ${site.files.join(', ')}.` };
    else if (stop) fw = null;
  }
  const files = (() => { try { return readdirSync(root); } catch { return []; } })();
  const packageManager = files.includes('pnpm-lock.yaml') ? 'pnpm' : files.includes('yarn.lock') ? 'yarn' : files.includes('bun.lockb') || files.includes('bun.lock') ? 'bun' : files.includes('package-lock.json') ? 'npm' : deps.size ? 'npm' : null;
  return {
    framework: fw ? { id: fw.id, name: fw.name, support: fw.support, note: fw.note } : null,
    packageManager, typescript: f('tsconfig.json'),
    existing: EXISTING.filter((x) => x.test(deps, f, html)).map(({ id, name, advice }) => ({ id, name, advice: id === 'stripe' && usesStripeConnect(root) ? STRIPE_CONNECT_ADVICE : advice })),
  };
}

export function describeDetection(d: Detection): string[] {
  const out: string[] = [];
  if (d.framework) out.push(`Detected ${d.framework.name} (${d.framework.support === 'run-tested' ? 'tested by running a real build' : d.framework.support === 'file-tested' ? 'tested on example projects; not yet on a real build' : 'instructions only, no automatic change'}): ${d.framework.note}`);
  else out.push('No known framework detected: HereWide will print the script tag and the server client for you to add.');
  for (const e of d.existing) out.push(`Found ${e.name}: ${e.advice}`);
  return out;
}
