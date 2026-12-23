/**
 * Catalogue responses (UCP 2026-08-25, shopping/catalog): products with their variants. A connector returns purchasable
 * items; items that name the same `productId` are the variants of one product, the first listed being its featured variant.
 * An item without `productId` is a product with a single variant of the same id, rendered exactly as before variants existed.
 *
 *   search       every variant of each product, featured first;
 *   lookup       per product only the variants a requested id resolved to, each with `inputs` (`exact` for a variant id,
 *                `featured` for a product id, catalog/lookup.md "Client Correlation");
 *   get product  for a variant id that variant first (and only it: the single option fully determines the selection); for a
 *                product id the variant matching `selected`, else the featured one; `options` carry availability signals.
 */
import type { CatalogueItem } from './quote-types';
import { InvalidRequest, type UcpMessage } from './checkout';

type Json = Record<string, unknown>;
type Input = { id: string; match: 'exact' | 'featured' };

export interface ProductGroup { id: string; items: CatalogueItem[] }

/** Group connector items into products, keeping the connector's order (product order, featured variant first). */
export function groupProducts(items: CatalogueItem[]): ProductGroup[] {
  const out: ProductGroup[] = [];
  const byId = new Map<string, ProductGroup>();
  for (const item of items) {
    const key = item.productId ?? item.id;
    let g = byId.get(key);
    if (!g) {
      g = { id: key, items: [] };
      byId.set(key, g);
      out.push(g);
    }
    g.items.push(item);
  }
  return out;
}

const grouped = (g: ProductGroup) => g.items.some((i) => i.productId !== undefined);
const price = (i: CatalogueItem) => ({ amount: i.priceMinor, currency: i.currency });

function variant(i: CatalogueItem, inputs?: Input[]): Json {
  return {
    id: i.id, sku: i.id, title: i.option ? i.option.value : i.title, description: { plain: i.description ?? i.title }, price: price(i),
    availability: { available: i.available, status: i.available ? 'in_stock' : 'out_of_stock' },
    ...(i.option ? { options: [{ name: i.option.name, label: i.option.value }] } : {}),
    ...(i.option && i.imageUrl ? { media: [{ type: 'image', url: i.imageUrl }] } : {}),
    ...(inputs ? { inputs } : {}),
  };
}

function product(g: ProductGroup, variants: Json[], detail?: { selected: CatalogueItem }): Json {
  const featured = g.items[0]!;
  const amounts = g.items.map((i) => i.priceMinor);
  const lo = g.items[amounts.indexOf(Math.min(...amounts))]!;
  const hi = g.items[amounts.indexOf(Math.max(...amounts))]!;
  const out: Json = {
    id: g.id,
    title: featured.title,
    description: { plain: featured.description ?? featured.title },
    ...(featured.url ? { url: featured.url } : {}),
    price_range: { min: price(lo), max: price(hi) },
    ...(featured.imageUrl ? { media: [{ type: 'image', url: featured.imageUrl }] } : {}),
  };
  if (grouped(g)) {
    const name = featured.option?.name ?? 'Option';
    // One option per product, so every value names an existing variant; availability is that variant's.
    out.options = [{ name, values: g.items.map((i) => ({ label: i.option?.value ?? i.id, ...(detail ? { available: i.available, exists: true } : {}) })) }];
    if (detail?.selected.option) out.selected = [{ name, label: detail.selected.option.value }];
  }
  out.variants = variants;
  return out;
}

export interface PriceRange { min: number | null; max: number | null }
export interface ParsedSearch { query: string; price: PriceRange | null; messages: UcpMessage[] }

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Search inputs (catalog/search.md "Search Inputs", types/search_filters.json, common/types/price_filter.json). A search needs a query or a
 * filter: one with neither is refused. The price filter is applied in the shop's own currency; one in another currency, and a category filter
 * (the catalogue holds no categories), are not applied, and the answer says so instead of passing off unfiltered results as filtered.
 */
export function parseSearch(body: Json, currency: string): ParsedSearch {
  const filters = isObj(body.filters) ? body.filters : {};
  if (body.query !== undefined && typeof body.query !== 'string') throw new InvalidRequest('query must be text.', '$.query');
  if (body.query === undefined && Object.keys(filters).length === 0) throw new InvalidRequest('A search needs a query or at least one filter.', '$.query');
  const messages: UcpMessage[] = [];
  let price: PriceRange | null = null;
  if (filters.price !== undefined) {
    if (!isObj(filters.price)) throw new InvalidRequest('filters.price must be an object with min, max or both.', '$.filters.price');
    const bound = (k: 'min' | 'max'): number | null => {
      const v = (filters.price as Json)[k];
      if (v === undefined || v === null) return null;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new InvalidRequest(`filters.price.${k} must be a whole number of minor units.`, `$.filters.price.${k}`);
      return v;
    };
    const range = { min: bound('min'), max: bound('max') };
    const asked = isObj(body.context) && typeof body.context.currency === 'string' ? body.context.currency.toUpperCase() : currency;
    if (asked !== currency) messages.push({ type: 'warning', code: 'filter_not_applied', content: `Prices are in ${currency}: the price filter in ${asked.slice(0, 3)} was not applied.` });
    else if (range.min !== null || range.max !== null) price = range;
  }
  if (Array.isArray(filters.categories) && filters.categories.length) messages.push({ type: 'warning', code: 'filter_not_applied', content: 'This business does not list categories: the category filter was not applied.' });
  return { query: typeof body.query === 'string' ? body.query.slice(0, 200) : '', price, messages };
}

/** Products with at least one variant inside the price range; only those variants are kept. */
export function withinPrice(groups: ProductGroup[], range: PriceRange | null): ProductGroup[] {
  if (!range) return groups;
  const inside = (i: CatalogueItem) => (range.min === null || i.priceMinor >= range.min) && (range.max === null || i.priceMinor <= range.max);
  return groups.map((g) => ({ id: g.id, items: g.items.filter(inside) })).filter((g) => g.items.length > 0);
}

/**
 * Products without any word about stock, for a business that does not show it to agents (agent-rules.ts). `availability` is optional in the schema, so it is
 * left out, never falsified; an item that has sold out is still said to be when somebody tries to buy it. Exact numbers are never shown here: the protocol
 * has no field for them.
 */
export function withoutStock(products: Json[]): Json[] {
  return products.map((p) => ({
    ...p,
    ...(Array.isArray(p.options) ? { options: (p.options as Array<{ values: Json[] }>).map((o) => ({ ...o, values: o.values.map(({ available: _a, ...v }) => v) })) } : {}),
    variants: (p.variants as Json[]).map(({ availability: _a, ...v }) => v),
  }));
}

/** Search: whole products, every variant. */
export function searchProducts(groups: ProductGroup[]): Json[] {
  return groups.map((g) => product(g, g.items.map((i) => variant(i))));
}

/** Lookup: each product once, with only the variants the requested ids resolved to (catalog/lookup.md). */
export function lookupProducts(groups: ProductGroup[], ids: string[]): Json[] {
  const out: Json[] = [];
  for (const g of groups) {
    const inputs = new Map<string, Input[]>();
    const add = (variantId: string, input: Input) => inputs.set(variantId, [...(inputs.get(variantId) ?? []), input]);
    for (const id of ids) {
      const exact = g.items.find((i) => i.id === id);
      if (exact) add(exact.id, { id, match: 'exact' });
      else if (id === g.id) add(g.items[0]!.id, { id, match: 'featured' });
    }
    const variants = g.items.filter((i) => inputs.has(i.id)).map((i) => variant(i, inputs.get(i.id)));
    if (variants.length) out.push(product(g, variants));
  }
  return out;
}

/** Get product: the requested variant first, or for a product id the variant matching `selected`, else the featured one. */
export function detailProduct(groups: ProductGroup[], id: string, selected: unknown): Json | null {
  for (const g of groups) {
    const exact = g.items.find((i) => i.id === id);
    let chosen: CatalogueItem | undefined = exact;
    if (!chosen && id === g.id) {
      const wanted = Array.isArray(selected) ? selected.find((s): s is { name: string; label: string } => typeof s === 'object' && s !== null && typeof (s as Json).label === 'string') : undefined;
      chosen = (wanted && g.items.find((i) => i.option && i.option.value.toLowerCase() === wanted.label.toLowerCase() && (!wanted.name || i.option.name.toLowerCase() === String(wanted.name).toLowerCase()))) || g.items[0];
    }
    if (chosen) return product(g, [variant(chosen)], { selected: chosen });
  }
  return null;
}
