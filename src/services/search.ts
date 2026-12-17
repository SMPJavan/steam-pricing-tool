// Steam store search for the header search box, with a short in-memory cache (typing repeats prefixes).
import type { Region, SteamSearchResult } from "@/domain/types";
import type { ServiceDeps } from "./deps";

export const SEARCH_MIN_LENGTH = 2;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;

const cache = new Map<string, { at: number; results: SteamSearchResult[] }>();

export function clearSearchCache(): void {
  cache.clear();
}

/** Steam store matches for `query` in the region's store (prices in its currency). Short queries return []. */
export async function searchGamesWith(deps: ServiceDeps, query: string, region: Region): Promise<SteamSearchResult[]> {
  const term = query.trim().replace(/\s+/g, " ");
  if (term.length < SEARCH_MIN_LENGTH) return [];
  const key = `${region.country}:${term.toLowerCase()}`;
  const now = deps.now().getTime();
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.results;
  const results = await deps.steam.searchApps(term, region.country);
  cache.delete(key);
  cache.set(key, { at: now, results });
  // Map keeps insertion order: drop the oldest entries.
  for (const k of cache.keys()) {
    if (cache.size <= CACHE_MAX) break;
    cache.delete(k);
  }
  return results;
}
