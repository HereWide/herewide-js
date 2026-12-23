/**
 * The quote a connector gives for a checkout, and a postal address in UCP field names: plain types with no imports, so that the checkout engine
 * (checkout.ts) stands on its own and can be used outside the gateway (herewide/actions). adapter.ts re-exports them.
 *
 * Money is always an integer number of minor units (pence, cents) in the stated ISO 4217 currency.
 */
/** A postal address in UCP field names (postal_address.json). */
export interface UcpPostalAddress {
  street_address?: string;
  extended_address?: string;
  address_locality?: string;
  address_region?: string;
  postal_code?: string;
  address_country?: string;
  first_name?: string;
  last_name?: string;
  phone_number?: string;
}

export type AdapterState = Record<string, string | number | boolean | null>;

export interface QuoteLine {
  lineId: string;
  itemId: string;
  quantity: number;
}

export interface QuoteInput {
  /** The currency the checkout is in, once fixed; null on the first quote. */
  currency: string | null;
  lines: QuoteLine[];
  /** The selected shipping destination, when the buyer has chosen one. */
  destination: UcpPostalAddress | null;
  /** The selected fulfilment option, when one was chosen. */
  selectedOptionId: string | null;
  /** Discount codes in the order the platform sent them (case as sent). */
  discountCodes: string[];
  buyerEmail: string | null;
  state: AdapterState;
}

export interface QuotedLine {
  lineId: string;
  itemId: string;
  title: string;
  unitPriceMinor: number;
  quantity: number;
  /** Whether the requested quantity can be sold now. */
  available: boolean;
  imageUrl?: string;
  requiresShipping: boolean;
}

export interface FulfilmentOptionQuote {
  id: string;
  title: string;
  amountMinor: number;
  carrier?: string;
  earliest?: string;
  latest?: string;
}

export interface DiscountQuote {
  /** The code as the merchant stores it (canonical case). */
  code: string;
  applied: boolean;
  title?: string;
  /** Positive magnitude of the reduction, when applied. */
  amountMinor?: number;
  /** Why a code did not apply. */
  reason?: 'unknown' | 'not_applicable' | 'already_applied';
}

export interface Quote {
  currency: string;
  lines: QuotedLine[];
  /** Item ids the merchant does not sell at all. */
  unknownItems: string[];
  /** Options for the selected destination; null when no destination is selected or the merchant does not quote delivery. */
  fulfilment: { options: FulfilmentOptionQuote[] } | null;
  discounts: DiscountQuote[];
  /** Tax to add on top (0 when prices include tax or there is none). */
  taxMinor: number;
  /** Updated backend state, if it changed. */
  state?: AdapterState;
}

/** A product (or one variant of it) as a connector lists it: the catalogue (catalogue.ts) renders these. */
export interface CatalogueItem {
  id: string;
  title: string;
  description?: string;
  priceMinor: number;
  currency: string;
  imageUrl?: string;
  /** False when the merchant cannot sell it now (out of stock, withdrawn). */
  available: boolean;
  /** Units in stock, when the merchant tracks stock; null or absent when it does not. */
  stock?: number | null;
  requiresShipping: boolean;
  /** The product's page on the merchant's own website, when known. */
  url?: string;
  /**
   * Variants: when set, this item is one purchasable variant of the product with this id (items sharing it form one product,
   * the first one listed being its featured variant) and `option` names what distinguishes it (for example Size: Large).
   * When absent, the item is a product with a single variant of the same id.
   */
  productId?: string;
  option?: { name: string; value: string };
}
