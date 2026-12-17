// Service layer used by API routes and CLI. Signatures are the contract;
// implementations take explicit deps (see ./deps) so tests can inject fakes.

import { searchCatalog } from "@/domain/matching";
import { SourceError } from "@/domain/ports";
import type { AksCatalogEntry, Region, SteamSearchResult } from "@/domain/types";
import { config } from "@/config";
import { scheduleAksHistory, viewedCurrencies } from "./aks";
import { getServiceDeps } from "./deps";
import { getGameDetailWith } from "./detail";
import { getCatalogIndex, storeManualMatch } from "./matching";
import { getOverviewWith } from "./overview";
import { searchGamesWith } from "./search";
import type { GameDetailResponse, OverviewResponse } from "./types";

export type { GameDetailResponse, OverviewResponse, OverviewRow } from "./types";

/** Manual fixes jump ahead of wishlist backfills. */
const MANUAL_MATCH_PRIORITY = -10;

/** Resolve user input to SteamID64. Throws ProfileNotFoundError. */
export async function resolveProfile(input: string): Promise<{ steamId: string }> {
  const { steam } = await getServiceDeps();
  try {
    return { steamId: await steam.resolveSteamId(input.trim()) };
  } catch (e) {
    if (e instanceof SourceError && e.source === "steam" && !config.steamApiKey) {
      throw new SourceError(
        "steam",
        "STEAM_API_KEY is not configured, so vanity names can't be resolved. Use a SteamID64 or /profiles/<id> URL, or set STEAM_API_KEY.",
        e.status,
      );
    }
    throw e;
  }
}

/**
 * Overview for a wishlist. Serves cache; re-fetches wishlist in background when older than 6h
 * (or immediately when opts.refresh). Enqueues AKS jobs for games needing data.
 */
export async function getOverview(
  steamId: string,
  region: Region,
  opts?: { refresh?: boolean },
): Promise<OverviewResponse> {
  return getOverviewWith(await getServiceDeps(), steamId, region, opts);
}

export async function getGameDetail(appid: number, region: Region, editionId?: string): Promise<GameDetailResponse> {
  return getGameDetailWith(await getServiceDeps(), appid, region, editionId);
}

/** Steam store search (any game, wishlisted or not). Throws SourceError when Steam fails. */
export async function searchGames(query: string, region: Region): Promise<SteamSearchResult[]> {
  return searchGamesWith(await getServiceDeps(), query, region);
}

export async function searchAksCatalog(query: string, limit = 20): Promise<AksCatalogEntry[]> {
  const index = await getCatalogIndex((await getServiceDeps()).db);
  return index && query.trim() ? searchCatalog(index, query, limit) : [];
}

/** aksId null clears the manual override. */
export async function setManualMatch(appid: number, aksId: number | null): Promise<void> {
  const { db, now } = await getServiceDeps();
  const match = await storeManualMatch(db, appid, aksId);
  if (!match) return;
  const t = now();
  for (const currency of await viewedCurrencies(db)) {
    const { rows } = await db.query("SELECT fetched_at FROM aks_meta WHERE aks_id = $1 AND currency = $2", [
      match.aksId,
      currency,
    ]);
    await scheduleAksHistory(
      db,
      [{ aksId: match.aksId, priority: MANUAL_MATCH_PRIORITY, fetchedAt: rows[0]?.fetched_at ?? null }],
      currency,
      t,
    );
  }
}

/** Country from the public Steam profile, used as region-detection fallback. */
export async function getProfileCountry(steamId: string): Promise<string | null> {
  return (await getServiceDeps()).steam.getProfileCountry(steamId);
}
