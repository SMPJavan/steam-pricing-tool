// Interfaces between modules. Source modules export factories implementing these:
//   src/sources/steam/index.ts -> export function createSteamApi(cfg: { apiKey: string; fetch?: typeof fetch }): SteamApi
//   src/sources/itad/index.ts  -> export function createItadApi(cfg: { apiKey: string; fetch?: typeof fetch }): ItadApi
//   src/sources/aks/index.ts   -> export function createAksApi(cfg: { throttleMs: number; fetch?: typeof fetch }): AksApi

import type {
  AksCatalogEntry,
  AksHistory,
  AppInfo,
  Currency,
  ItadPriceEvent,
  ItadShopPrice,
  SteamPrice,
  SteamSearchResult,
  WishlistItem,
} from "./types";

export class ProfileNotFoundError extends Error {
  constructor(input: string) {
    super(`Steam profile not found: ${input}`);
    this.name = "ProfileNotFoundError";
  }
}

export class SourceError extends Error {
  constructor(
    public readonly source: "steam" | "itad" | "aks",
    message: string,
    public readonly status?: number,
  ) {
    super(`[${source}] ${message}`);
    this.name = "SourceError";
  }
}

export interface SteamApi {
  /** Accepts profile URL (/id/<vanity> or /profiles/<id64>), vanity name, or SteamID64. */
  resolveSteamId(input: string): Promise<string>;
  /** "private" when the wishlist is private or empty-response. */
  getWishlist(steamId: string): Promise<WishlistItem[] | "private">;
  /** Public loccountrycode, or null. */
  getProfileCountry(steamId: string): Promise<string | null>;
  getAppInfo(appids: number[], country: string): Promise<AppInfo[]>;
  /**
   * Current store prices (null when Steam doesn't sell the app). Apps Steam didn't return, or whose own package
   * can't be told apart from bundles/editions, are absent.
   */
  getPrices(appids: number[], country: string): Promise<SteamPrice[]>;
  /** Steam store search (store.steampowered.com/api/storesearch), best matches first. */
  searchApps(term: string, country: string): Promise<SteamSearchResult[]>;
}

export interface ItadApi {
  /** Steam appid -> ITAD game UUID. Missing appids are absent from the map. */
  lookupGameIds(appids: number[]): Promise<Map<number, string>>;
  /** Full price-change log (pass `since` far back for full history). Background callers pass priority "low". */
  getHistory(itadId: string, country: string, since?: Date, opts?: { priority?: "high" | "low" }): Promise<ItadPriceEvent[]>;
  /** Current prices per game, keyed by ITAD id. */
  getCurrentPrices(itadIds: string[], country: string): Promise<Map<string, ItadShopPrice[]>>;
  /**
   * Game metadata. `releaseDate` (YYYY-MM-DD) is the first release, including Early Access (Steam's own date is
   * the 1.0 date). Null when ITAD has none. Background callers pass priority "low".
   */
  getGameInfo(itadId: string, opts?: { priority?: "high" | "low" }): Promise<{ releaseDate: string | null }>;
}

export interface AksApi {
  getCatalog(): Promise<AksCatalogEntry[]>;
  /** Throttled: at most one request per throttleMs. */
  getPriceHistory(aksId: number, currency: Currency): Promise<AksHistory>;
}
