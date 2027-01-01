import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFileSync } from './your-bytes';
import { join, relative, resolve, sep } from 'node:path';
import { detectProject, type Detection } from './detect';

/**
 * Read-only look at a project for `herewide add commerce`: framework, databases, payment providers, commerce and booking signs.
 * Files only; nothing is executed or sent. .env files are read for variable NAMES only: a value is never stored, printed or returned.
 */
export type Adapter = 'hosted' | 'http' | 'woocommerce';
export type CommerceFramework = 'next' | 'express' | 'node' | 'woocommerce' | 'wordpress' | 'other' | 'none';

export interface CommerceDetection {
  base: Detection;
  framework: CommerceFramework;
  frameworkName: string;
  esm: boolean;
  typescript: boolean;
  databases: string[];
  envNames: string[];
  payments: string[];
  commerceSigns: string[];
  bookingSigns: string[];
  woocommerce: boolean;
  proposed: Adapter;
  why: string;
}

const ORMS: Record<string, string> = { prisma: 'Prisma', '@prisma/client': 'Prisma', 'drizzle-orm': 'Drizzle', sequelize: 'Sequelize', knex: 'Knex', typeorm: 'TypeORM', mongoose: 'Mongoose (MongoDB)' };
const DRIVERS: Record<string, string> = { pg: 'PostgreSQL (pg)', postgres: 'PostgreSQL (postgres)', mysql: 'MySQL (mysql)', mysql2: 'MySQL (mysql2)', 'better-sqlite3': 'SQLite (better-sqlite3)', sqlite3: 'SQLite (sqlite3)', mongodb: 'MongoDB' };
const PAYMENTS = ['stripe', 'paypal', 'braintree', 'square', 'mollie'];
const SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.next', 'coverage', 'out', '.turbo', 'vendor', 'test', 'tests', '__tests__', 'actfor']);
const CODE = /\.(ts|tsx|mts|js|mjs|cjs|jsx|php|py|sql)$/;
const COMMERCE_NAME = /^(products?|orders?|carts?|baskets?|checkout|catalog(ue)?|inventory|shop)([-_.]|$)/i;
const BOOKING_NAME = /^(bookings?|availability|appointments?|reservations?|slots?|hires?|rentals?)([-_.]|$)/i;
const COMMERCE_MODEL = /^(product|order|cart|basket|orderitem|lineitem|sku|variant|inventory)s?$/i;
const BOOKING_MODEL = /^(booking|appointment|availability|reservation|slot|timeslot|hire|rental)s?$/i;
const COMMERCE_ROUTE = /['"`]\/(?:api\/)?(?:v\d\/)?(products?|orders?|cart|basket|checkout)\b/;
const BOOKING_ROUTE = /['"`]\/(?:api\/)?(?:v\d\/)?(bookings?|availability|appointments?|hires?|rentals?|reservations?)\b/;
/** A period with a start and an end (hire from/to, check-in/out, booking start/end): the shape of a booking, whatever it is called. */
const DATE_START = /\b(start_?(date|at|time)|starts_?at|from_?date|date_?from|check_?in|pickup_?(date|at)|collection_?date|hire_?start|rental_?start)\b/i;
const DATE_END = /\b(end_?(date|at|time)|ends_?at|to_?date|date_?to|until|check_?out|return_?(date|at)|delivery_?return|hire_?end|rental_?end)\b/i;
const SQL_BOOKING = /create\s+table\s+(if\s+not\s+exists\s+)?["`]?(\w+\.)?(bookings?|availability|reservations?|hires?|rentals?|appointments?)\b/i;

function walk(root: string, depth: number, out: string[] = [], dir = root): string[] {
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) { if (depth > 0 && !name.startsWith('.')) walk(root, depth - 1, out, p); } else out.push(p);
    if (out.length > 3000) break;
  }
  return out;
}

/** Variable NAMES from .env-style files. Values are never read into the result. */
export function envVariableNames(dir: string): string[] {
  const names = new Set<string>();
  for (const f of ['.env', '.env.local', '.env.development', '.env.example', '.env.sample']) {
    let text = '';
    try { text = readFileSync(resolve(dir, f), 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (m) names.add(m[1]!);
    }
  }
  return [...names].sort();
}

export function detectCommerce(dirInput: string): CommerceDetection {
  const root = resolve(dirInput);
  const base = detectProject(root);
  let deps = new Set<string>();
  let esm = false;
  try {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    deps = new Set([...Object.keys((pkg.dependencies as object) ?? {}), ...Object.keys((pkg.devDependencies as object) ?? {})]);
    esm = pkg.type === 'module';
  } catch { /* no package.json */ }
  const typescript = existsSync(resolve(root, 'tsconfig.json'));
  const rel = (p: string) => relative(root, p).split(sep).join('/');
  const files = walk(root, 4);

  const woocommerce = files.length >= 0 && (existsSync(resolve(root, 'wp-content/plugins/woocommerce')) || existsSync(resolve(root, 'plugins/woocommerce')) || existsSync(resolve(root, 'woocommerce.php')) || files.some((f) => /woocommerce\.php$/.test(f)));

  const databases = new Set<string>();
  for (const d of deps) {
    if (ORMS[d]) databases.add(ORMS[d]);
    if (DRIVERS[d]) databases.add(DRIVERS[d]);
  }
  if (existsSync(resolve(root, 'prisma/schema.prisma'))) databases.add('Prisma');
  const envNames = envVariableNames(root);
  for (const n of envNames) {
    if (/^(DATABASE_URL|POSTGRES|PG(HOST|URL|DATABASE)|PG_|MYSQL|MONGO|DB_(HOST|NAME|URL))/i.test(n)) databases.add(`env ${n}`);
  }
  const payments = [...new Set([...deps].filter((d) => PAYMENTS.some((p) => d === p || d.startsWith(`@${p}/`) || d.startsWith(`${p}-`))))].sort();
  for (const n of envNames) if (/^(STRIPE|PAYPAL|BRAINTREE|SQUARE|MOLLIE)_/i.test(n)) payments.push(`env ${n}`);

  const commerceSigns = new Set<string>();
  const bookingSigns = new Set<string>();
  // Prisma models.
  try {
    for (const m of readFileSync(resolve(root, 'prisma/schema.prisma'), 'utf8').matchAll(/^\s*model\s+(\w+)/gm)) {
      if (COMMERCE_MODEL.test(m[1]!)) commerceSigns.add(`Prisma model ${m[1]}`);
      if (BOOKING_MODEL.test(m[1]!)) bookingSigns.add(`Prisma model ${m[1]}`);
    }
  } catch { /* no schema */ }
  // File names, and route strings in the first few code files.
  let scanned = 0;
  for (const f of files) {
    const name = f.slice(f.lastIndexOf(sep) + 1);
    const stem = name.replace(/\.[^.]+$/, '');
    if (COMMERCE_NAME.test(stem)) commerceSigns.add(rel(f));
    if (BOOKING_NAME.test(stem)) bookingSigns.add(rel(f));
    // Next.js route folders: app/api/products/route.ts
    const parts = rel(f).split('/');
    for (const part of parts.slice(0, -1)) {
      if (COMMERCE_NAME.test(part)) commerceSigns.add(rel(f));
      if (BOOKING_NAME.test(part)) bookingSigns.add(rel(f));
    }
    if (CODE.test(name) && scanned < 60) {
      scanned++;
      let text = '';
      try { text = readFileSync(f, 'utf8').slice(0, 100_000); } catch { continue; }
      if (COMMERCE_ROUTE.test(text)) commerceSigns.add(`${rel(f)} (routes)`);
      if (BOOKING_ROUTE.test(text)) bookingSigns.add(`${rel(f)} (routes)`);
      if (SQL_BOOKING.test(text)) bookingSigns.add(`${rel(f)} (booking table)`);
      if (DATE_START.test(text) && DATE_END.test(text) && (BOOKING_NAME.test(stem) || /\b(book|hire|rent|reserv|availab)/i.test(text))) bookingSigns.add(`${rel(f)} (date ranges)`);
    }
  }
  if (woocommerce) commerceSigns.add('WooCommerce plugin');

  let framework: CommerceFramework = 'none';
  let frameworkName = 'No framework detected';
  if (woocommerce) { framework = 'woocommerce'; frameworkName = 'WordPress with WooCommerce'; }
  else if (base.framework?.id === 'wordpress') { framework = 'wordpress'; frameworkName = 'WordPress (no WooCommerce found)'; }
  else if (deps.has('next')) { framework = 'next'; frameworkName = 'Next.js'; }
  else if (deps.has('express')) { framework = 'express'; frameworkName = 'Express'; }
  else if (deps.size || existsSync(resolve(root, 'package.json'))) { framework = base.framework?.id === 'node' ? 'node' : deps.size ? 'node' : 'other'; frameworkName = base.framework?.id === 'node' ? base.framework.name : 'Plain Node.js'; }
  else if (base.framework) { framework = 'other'; frameworkName = base.framework.name; }

  let proposed: Adapter = 'hosted';
  let why = 'No product, order or cart code was found, so the simplest start is the hosted catalogue: you add products in the dashboard (form or CSV) and nothing runs on your server.';
  const canHandle = framework === 'next' || framework === 'express' || framework === 'node';
  if (woocommerce) { proposed = 'woocommerce'; why = 'WooCommerce is installed, so HereWide reads your catalogue and prices from its Store API. No code runs in your shop.'; }
  else if (commerceSigns.size && canHandle) { proposed = 'http'; why = 'Your project has its own products or orders, so HereWide will call a small signed handler on your own site (the "own website" contract) and your catalogue stays where it is.'; }
  else if (bookingSigns.size && canHandle) { proposed = 'http'; why = 'Your project manages its own hire or booking items and availability, so HereWide will call a small signed handler on your own site: your items and your availability check stay where they are. Dated bookings over UCP are not built yet; see the booking note below.'; }
  else if (commerceSigns.size) why = 'Products or orders were found, but this project type cannot host the handler (no Node server). The hosted catalogue is proposed; run with --adapter http inside a Node project if your shop is one.';

  return {
    base, framework, frameworkName, esm, typescript, databases: [...databases].sort(), envNames, payments: [...new Set(payments)].sort(),
    commerceSigns: [...commerceSigns].sort().slice(0, 12), bookingSigns: [...bookingSigns].sort().slice(0, 12), woocommerce, proposed, why,
  };
}

/** Lines for the person (or assistant) to read BEFORE anything is changed. Variable names only, never values. */
export function describeCommerce(d: CommerceDetection): string[] {
  const out = [`Framework: ${d.frameworkName}${d.typescript ? ' (TypeScript)' : ''}`];
  out.push(`Databases and ORMs: ${d.databases.length ? d.databases.join(', ') : 'none found'}`);
  out.push(`Payment providers: ${d.payments.length ? d.payments.join(', ') : 'none found'}${d.payments.length ? ' (not touched: the sandbox never charges and never sees your provider keys)' : ''}`);
  const interesting = d.envNames.filter((n) => /DATABASE|POSTGRES|PG_|MYSQL|MONGO|STRIPE|PAYPAL|BRAINTREE|SQUARE|MOLLIE|WOO/i.test(n));
  out.push(`Environment variable names of interest (values never read): ${interesting.length ? interesting.join(', ') : 'none'}`);
  out.push(`Commerce signs: ${d.commerceSigns.length ? d.commerceSigns.join(', ') : 'none found'}`);
  out.push(`Booking or hire signs: ${d.bookingSigns.length ? d.bookingSigns.join(', ') : 'none found'}`);
  return out;
}

/** What HereWide supports today for a hire or booking app, honestly (printed when booking signs are found). */
export function bookingAdvice(d: CommerceDetection): string[] {
  if (!d.bookingSigns.length) return [];
  return [
    'This looks like a hire or booking app (availability, bookings or date ranges). What HereWide supports today (sandbox):',
    '  1. Sell to AI assistants (HereWide Connect, UCP): works for items with a fixed period, for example "Pressure washer, 1 day hire". Your placeOrder',
    '     checks your own availability and takes the booking. The UCP checkout carries no dates yet, so the hire period must be part of the item.',
    '  2. HereWide Bookings (/v1/commerce/bookings; implemented, locally tested): dated holds, no double-booking, buffers, staff and delivery slots,',
    '     with purchasing authority. Today its stock lives in HereWide and is set up in the Commerce Control Centre sandbox (a simulated hire',
    '     supplier); there is no self-service way yet to load your own stock or keep it in step with your app\'s availability.',
    '  Not built: another business\'s AI assistant booking dated hire from your site through UCP.',
    '  Hire and bookings: https://herewide.com/commerce. Start the Bookings API from GET /v1/commerce/bookings.',
  ];
}
