/**
 * The products `herewide install` can set up, each with one line of benefit. One installation system: the same command adds any of them,
 * the same record (.herewide/install.json) holds what each changed, and `herewide remove --products …` takes any of them out on its own.
 * The same list feeds the assistant instructions and the install page.
 */
import { INSTALL_PRODUCTS } from '../vendor/contracts/assistant-install';

export const PRODUCT_IDS = ['measurement', 'forms', 'errors', 'commerce', 'mcp', 'assistants'] as const;
export type ProductId = (typeof PRODUCT_IDS)[number];

export interface Product { id: ProductId; name: string; benefit: string; byDefault: boolean; needsKey: boolean; requires: ProductId[] }

/** From the one source the assistant instructions are generated from, so the command and the instructions never disagree. */
export const PRODUCTS: Product[] = INSTALL_PRODUCTS.map((p) => ({ ...p, id: p.id as ProductId, requires: [...p.requires] as ProductId[] }));

const ALIASES: Record<string, ProductId> = { assistant: 'assistants', agents: 'assistants', identity: 'assistants', customers: 'assistants', analytics: 'measurement', web: 'measurement', website: 'measurement', speed: 'measurement', versions: 'measurement', form: 'forms', monitoring: 'errors', error: 'errors', ucp: 'commerce', acp: 'commerce', webmcp: 'mcp' };

/** Parses --products. Returns the list in canonical order (with what each needs), or a message naming what is unknown. */
export function parseProductList(raw: string | undefined, fallback: ProductId[] = ['measurement']): ProductId[] | string {
  if (raw === undefined || raw.trim() === '') return fallback;
  const asked = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const list = raw.trim().toLowerCase() === 'all' ? [...PRODUCT_IDS] : asked.map((p) => ALIASES[p] ?? p);
  const bad = list.filter((p) => !(PRODUCT_IDS as readonly string[]).includes(p));
  if (bad.length) return `Unknown product: ${bad.join(', ')}. Choose from: ${PRODUCT_IDS.join(', ')} (or all).`;
  return withRequirements(list as ProductId[]);
}

export function withRequirements(list: ProductId[]): ProductId[] {
  const set = new Set<ProductId>(list);
  for (const p of list) for (const r of PRODUCTS.find((x) => x.id === p)!.requires) set.add(r);
  return PRODUCT_IDS.filter((p) => set.has(p));
}

/** What else goes when a product is taken out (forms run inside the website line). */
export function withDependents(list: ProductId[]): ProductId[] {
  const set = new Set<ProductId>(list);
  for (const p of PRODUCTS) if (p.requires.some((r) => set.has(r))) set.add(p.id);
  return PRODUCT_IDS.filter((p) => set.has(p));
}

export function productLines(chosen: ProductId[]): string[] {
  return PRODUCTS.map((p) => `  [${chosen.includes(p.id) ? 'x' : ' '}] ${p.id.padEnd(11)} ${p.name}: ${p.benefit}`);
}
