// Shared domain types. Owned by the integrator — change only with care,
// every module depends on these.

export type Currency = "EUR" | "GBP" | "USD";

/** A supported viewing region: ISO-3166 alpha-2 country + its currency. */
export interface Region {
  country: string;
  currency: Currency;
}

// ---------- Steam ----------

export interface WishlistItem {
  appid: number;
  priority: number;
  dateAdded: number; // unix seconds
}

export type AppType = "game" | "dlc" | "other";

export interface AppInfo {
  appid: number;
  name: string;
  type: AppType;
  isFree: boolean;
  isReleased: boolean;
  /** Steam release date (YYYY-MM-DD, UTC), null when Steam has none. For Early Access games this is the 1.0 date. */
  releaseDate: string | null;
  /**
   * The game has left Early Access, so `releaseDate` is its 1.0 date and Steam doesn't say when Early Access began.
   * Otherwise `releaseDate` is the first Steam release (still-in-Early-Access games report their EA start).
   */
  leftEarlyAccess: boolean;
  /** Small store capsule (231x87), null when Steam returned no assets. */
  capsuleUrl: string | null;
  /** Store header image (460x215), null when Steam returned no assets. */
  headerUrl: string | null;
  review: SteamReview | null;
}

/**
 * Current Steam store price of the game's own package (major units, in the requested country's currency).
 * All null: Steam doesn't sell the app right now (free, unreleased, delisted). saleEndsAt (ISO): when the current
 * discount ends, if Steam says.
 */
export type SteamPrice =
  | { appid: number; price: number; regular: number; cut: number; saleEndsAt?: string }
  | { appid: number; price: null; regular: null; cut: null };

/** A Steam store search hit (apps only: games, DLC, software). Prices in major units; null when free/unpriced. */
export interface SteamSearchResult {
  appid: number;
  name: string;
  imageUrl: string | null;
  price: number | null;
  regular: number | null;
  currency: string | null;
}

/** Steam's review summary, e.g. "Mostly Positive", 74%. */
export interface SteamReview {
  label: string;
  percent: number;
  count: number;
}

// ---------- ITAD ----------

/** One price-change event from ITAD's history log. Null prices = no longer listed at that shop. */
export interface ItadPriceEvent {
  timestamp: string; // ISO 8601
  shopId: number;
  shopName: string;
  price: number | null;
  regular: number | null;
  cut: number | null; // discount percent 0-100
  currency: string;
}

export interface ItadShopPrice {
  shopId: number;
  shopName: string;
  price: number;
  regular: number;
  cut: number;
  currency: string;
  url: string;
}

export const ITAD_STEAM_SHOP_ID = 61;

// ---------- AllKeyShop ----------

export interface AksCatalogEntry {
  id: number;
  name: string;
}

/** One constant-price interval for a merchant/edition/key-region. */
export interface AksRecord {
  merchantId: number;
  editionId: string;
  regionId: string;
  price: number; // last_price, falling back to min_discount_price
  start: string; // ISO 8601
  end: string | null; // null = still open / current
}

export interface AksHistory {
  aksId: number;
  currency: Currency;
  merchants: Record<string, { id: number; name: string }>;
  editions: Record<string, { id: string; name: string }>;
  regions: Record<string, { id: string; name: string }>;
  records: AksRecord[];
}

export const AKS_LOADED_MERCHANT_ID = 9;
export const AKS_STANDARD_EDITION_ID = "1";

// ---------- Matching ----------

export type MatchConfidence = "exact" | "fuzzy" | "manual";

export interface GameMatch {
  aksId: number;
  aksName: string;
  confidence: MatchConfidence;
  score: number; // 0..1, 1 = exact/manual
}

// ---------- Chart series ----------

/** Step-series event: price holds from `t` until the next event. price null = not listed. */
export interface SeriesEvent {
  t: string; // ISO 8601
  price: number | null;
}

export type SeriesKind = "steam" | "official" | "reseller";

export interface PriceSeries {
  id: string; // e.g. "itad:61", "aks:9"
  label: string;
  kind: SeriesKind;
  defaultVisible: boolean;
  currency: Currency;
  events: SeriesEvent[]; // sorted ascending by t
  low: { t: string; price: number } | null;
  url?: string;
  /** Coarse/backfilled data (e.g. AKS "Steam" before ITAD's history starts): dashed, never a historical low. */
  approximate?: true;
}
