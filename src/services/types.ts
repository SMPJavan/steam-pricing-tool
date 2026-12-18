// DTOs returned by the service layer to API routes / UI.

import type { PricePeriod } from "@/domain/series";
import type { GameMatch, PriceSeries, Region, SteamReview } from "@/domain/types";

export type RowState = "priced" | "free" | "unreleased" | "no_data";
export type ResellerStatus = "pending" | "ready" | "unmatched" | "error" | "skipped";
/** A source whose fetch failed during the request, so cached data was served instead. */
export type SourceName = "steam" | "itad" | "aks";

export interface OverviewRow {
  appid: number;
  name: string;
  /** Small store capsule (231x87). */
  imageUrl: string;
  priority: number;
  state: RowState;
  /** Steam review summary; null when the game has no reviews yet. */
  review: SteamReview | null;
  steam: {
    current: number | null;
    regular: number | null;
    cut: number | null;
    low: number | null;
    low2y: number | null;
    /** On sale and at (or below) the all-time / 2-year low; false until history is cached. */
    atLow: boolean;
    matchesLow: boolean;
    /** With matchesLow: when Steam was last at that low. */
    matchedLowSeen?: PricePeriod | null;
    at2yLow: boolean;
    /** First ITAD Steam history event (ISO), null when no history is cached. */
    historyFrom: string | null;
    /** When the current Steam price took effect (ISO); null when unknown. */
    currentSince: string | null;
    /** When the current Steam discount ends (ISO); null when not on sale or unknown. */
    currentUntil: string | null;
    /** ITAD history starts well after release, so earlier (possibly lower) prices are unknown. */
    historyPartial: boolean;
  } | null;
  reseller: {
    current: number | null;
    shopName: string | null;
    low: number | null;
    /** Current price vs the reseller's own history (see seriesLowFlags). */
    atLow: boolean;
    matchesLow: boolean;
    /** With matchesLow: when the reseller was last at that low. */
    matchedLowSeen?: PricePeriod | null;
    at2yLow: boolean;
  } | null;
  /** (steam.current - reseller.current) / steam.current * 100, or null. */
  savingPct: number | null;
  match: GameMatch | null;
  resellerStatus: ResellerStatus;
  links: { steam: string; steamdb: string };
}

export interface OverviewResponse {
  steamId: string;
  region: Region;
  status: "ok" | "private";
  wishlistFetchedAt: string | null;
  progress: { done: number; total: number };
  rows: OverviewRow[];
  /** Sources that failed during this request (cached data shown). Fixed order: steam, itad, aks. */
  sourceErrors: SourceName[];
}

export interface GameDetailResponse {
  appid: number;
  name: string;
  /** Store header image (460x215). */
  imageUrl: string;
  region: Region;
  /** Same derivation as OverviewRow.state (default reseller edition). */
  state: RowState;
  series: PriceSeries[];
  /** Coverage of ITAD's Steam history; when partial, series may include an approximate AKS "Steam" series. */
  steamHistory: { from: string | null; partial: boolean };
  editions: { id: string; name: string }[];
  selectedEditionId: string;
  match: GameMatch | null;
  links: { steam: string; steamdb: string; aks?: string };
  sourceErrors: SourceName[];
}
