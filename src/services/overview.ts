import { compatibleKeyRegionIds } from "@/domain/regions";
import { buildResellerSeries, priceAt, seriesLowFlags } from "@/domain/series";
import { AKS_LOADED_MERCHANT_ID, AKS_STANDARD_EDITION_ID, type AksHistory, type Region } from "@/domain/types";
import { loadAksHistories, markRegionViewed, scheduleAksHistory } from "./aks";
import { runInBackground } from "./background";
import type { ServiceDeps } from "./deps";
import {
  ensureItadCurrent,
  ensureItadHistory,
  ensureItadIds,
  ensureItadInfo,
  loadSteamSummaries,
  withItadReleaseDates,
  type SteamRelease,
} from "./itad";
import { resolveMatches } from "./matching";
import { ensureSteamPrices } from "./steam-prices";
import type { OverviewResponse, OverviewRow, ResellerStatus, RowState } from "./types";
import { isStale, sortSourceErrors, steamImages, steamLinks, type SourceErrors } from "./util";
import {
  ensureApps,
  getWishlistState,
  loadApps,
  loadWishlistItems,
  markWishlistRegion,
  refreshWishlist,
  WISHLIST_MAX_AGE,
  type AppRow,
} from "./wishlist";

/** Standard edition if Loaded lists it, else the first edition with Loaded records. */
export function pickEdition(history: AksHistory, preferred = AKS_STANDARD_EDITION_ID): string {
  const ids = new Set(history.records.map((r) => r.editionId));
  if (ids.has(preferred)) return preferred;
  return Object.keys(history.editions).find((id) => ids.has(id)) ?? [...ids][0] ?? preferred;
}

const isEarlyAccess = (name: string) => /early access/i.test(name);

/**
 * AKS edition ids that make up `editionId`'s series. The default edition (pickEdition) also includes every
 * "Early Access" edition: AKS files pre-1.0 keys of the same product there, and Early Access pricing is part of
 * the game's price history. Any other edition is exact.
 */
export function editionIdsFor(history: AksHistory, editionId: string): Set<string> {
  const ids = new Set([editionId]);
  if (editionId !== pickEdition(history)) return ids;
  for (const e of Object.values(history.editions)) if (isEarlyAccess(e.name)) ids.add(e.id);
  return ids;
}

/** Loaded's series for an edition (the default edition includes Early Access, see editionIdsFor). */
export function loadedSeries(history: AksHistory, region: Region, editionId: string) {
  return buildResellerSeries(history, {
    merchantId: AKS_LOADED_MERCHANT_ID,
    editionIds: editionIdsFor(history, editionId),
    compatibleRegionIds: compatibleKeyRegionIds(region, history.regions),
    label: history.merchants[String(AKS_LOADED_MERCHANT_ID)]?.name ?? "Loaded",
    defaultVisible: true,
  });
}

/** Loaded's price right now for the default edition, its all-time low, and whether it's at a low now. */
export function resellerSummary(history: AksHistory, region: Region, now: Date) {
  const series = loadedSeries(history, region, pickEdition(history));
  return {
    series,
    current: priceAt(series.events, now),
    low: series.low?.price ?? null,
    ...seriesLowFlags(series.events, now),
  };
}

/** Shared by overview rows and the detail page. */
export function rowState(
  app: Pick<AppRow, "isFree" | "isReleased"> | undefined,
  steamCurrent: number | null | undefined,
  resellerCurrent: number | null | undefined,
): RowState {
  if (app?.isFree) return "free";
  if (app && !app.isReleased) return "unreleased";
  if (steamCurrent != null || resellerCurrent != null) return "priced";
  return "no_data";
}

/** ITAD id -> earliest known Steam release of the appids mapped to it (date null when none is known). */
export function releaseDatesByItadId(
  itadIds: Map<number, string>,
  apps: Map<number, Pick<AppRow, "releaseDate" | "leftEarlyAccess">>,
) {
  const out = new Map<string, SteamRelease>();
  for (const [appid, itadId] of itadIds) {
    const app = apps.get(appid);
    const d = app?.releaseDate ?? null;
    const prev = out.get(itadId);
    if (prev?.date && (!d || prev.date < d)) continue;
    out.set(itadId, { date: d, leftEarlyAccess: app?.leftEarlyAccess ?? false });
  }
  return out;
}

/** ITAD id -> the appids mapped to it (finds our Steam snapshots). */
export function appidsByItad(itadIds: Map<number, string>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [appid, id] of itadIds) out.set(id, [...(out.get(id) ?? []), appid]);
  return out;
}

const historyInFlight = new Set<string>();
const infoInFlight = new Set<string>();
const steamPricesInFlight = new Set<string>();

const savingPct = (steam: number | null | undefined, reseller: number | null | undefined) =>
  steam && reseller != null ? Math.round(((steam - reseller) / steam) * 1000) / 10 : null;

export async function getOverviewWith(
  deps: ServiceDeps,
  steamId: string,
  region: Region,
  opts: { refresh?: boolean } = {},
): Promise<OverviewResponse> {
  const { db } = deps;
  const now = deps.now();
  const errors: SourceErrors = new Set();
  let wl = await getWishlistState(db, steamId);
  if (!wl) wl = await refreshWishlist(deps, steamId);
  else if (opts.refresh) {
    try {
      wl = await refreshWishlist(deps, steamId);
    } catch (e) {
      // Explicit refresh failed but we have a cached wishlist: serve it, flagged stale.
      console.error("[services] wishlist refresh failed, serving cache:", e);
      errors.add("steam");
    }
  }
  const refreshStale = !opts.refresh && isStale(wl.fetchedAt, WISHLIST_MAX_AGE, now);
  const base = { steamId, region, wishlistFetchedAt: wl.fetchedAt.toISOString() };
  if (wl.status === "private") {
    if (refreshStale) runInBackground(`wishlist ${steamId}`, () => refreshWishlist(deps, steamId));
    return { ...base, status: "private", progress: { done: 0, total: 0 }, rows: [], sourceErrors: sortSourceErrors(errors) };
  }

  await markRegionViewed(db, region.currency, now);
  await markWishlistRegion(db, steamId, region);
  const items = await loadWishlistItems(db, steamId);
  // Start the refresh only after reading the cached items, so this response is the cached view.
  if (refreshStale) runInBackground(`wishlist ${steamId}`, () => refreshWishlist(deps, steamId));
  const appids = items.map((i) => i.appid);
  await ensureApps(deps, appids, region.country, errors);
  const apps = await loadApps(db, appids);

  // ITAD: ids, current prices, history (inline; failures fall back to cache).
  const itadIds = await ensureItadIds(deps, appids, errors);
  const ids = [...new Set(itadIds.values())];
  await ensureItadCurrent(deps, ids, region.country, errors);
  // History (for all-time lows) can be hundreds of requests on a big wishlist: never block on it.
  const historyKey = `${steamId}:${region.country}`;
  if (!historyInFlight.has(historyKey)) {
    historyInFlight.add(historyKey);
    runInBackground(`itad history ${historyKey}`, () =>
      ensureItadHistory(deps, ids, region.country, undefined, "low").finally(() => historyInFlight.delete(historyKey)),
    );
  }
  // ITAD release dates (Early Access start) are fetched once per game; until then Steam's date alone is used.
  if (!infoInFlight.has(steamId)) {
    infoInFlight.add(steamId);
    runInBackground(`itad info ${steamId}`, () =>
      ensureItadInfo(deps, ids, undefined, "low").finally(() => infoInFlight.delete(steamId)),
    );
  }
  // Our own Steam price snapshots: one GetItems call per 100 apps, shown from the next load.
  if (!steamPricesInFlight.has(historyKey)) {
    steamPricesInFlight.add(historyKey);
    const priced = appids.filter((id) => !apps.get(id)?.isFree);
    runInBackground(`steam prices ${historyKey}`, () =>
      ensureSteamPrices(deps, priced, region.country, region.currency).finally(() => steamPricesInFlight.delete(historyKey)),
    );
  }
  const releaseDates = await withItadReleaseDates(db, releaseDatesByItadId(itadIds, apps));
  const steam = await loadSteamSummaries(db, ids, region.country, now, releaseDates, appidsByItad(itadIds));

  // Matching + AKS scheduling.
  const named = [...apps.values()].filter((a): a is typeof a & { name: string } => !!a.name);
  const { matches, catalogReady } = await resolveMatches(db, named);
  const wanted = items.filter((i) => matches.get(i.appid) && !apps.get(i.appid)?.isFree);
  const aksIds = [...new Set(wanted.map((i) => matches.get(i.appid)!.aksId))];
  const aks = await loadAksHistories(db, aksIds, region.currency);
  const jobs = await scheduleAksHistory(
    db,
    wanted.map((i) => {
      const aksId = matches.get(i.appid)!.aksId;
      return { aksId, priority: i.priority, fetchedAt: aks.get(aksId)?.fetchedAt ?? null };
    }),
    region.currency,
    now,
  );

  const rows = items.map((item): OverviewRow => {
    const app = apps.get(item.appid);
    const itadId = itadIds.get(item.appid);
    const s = itadId ? steam.get(itadId) : undefined;
    const match = matches.get(item.appid) ?? null;
    const cached = match ? aks.get(match.aksId) : undefined;

    let reseller: OverviewRow["reseller"] = null;
    if (cached && !app?.isFree) {
      const { series, current, low, atLow, matchesLow, matchedLowSeen, at2yLow } = resellerSummary(cached.history, region, now);
      if (current != null || low != null) {
        reseller = { current, shopName: series.label, low, atLow, matchesLow, matchedLowSeen, at2yLow };
      }
    }

    let resellerStatus: ResellerStatus;
    if (app?.isFree) resellerStatus = "skipped";
    else if (!match) resellerStatus = catalogReady && app?.name ? "unmatched" : "pending";
    else if (cached) resellerStatus = "ready";
    else resellerStatus = jobs.get(match.aksId) === "failed" ? "error" : "pending";

    const steamPrices = s
      ? {
          current: s.current,
          regular: s.regular,
          cut: s.cut,
          low: s.low,
          low2y: s.low2y,
          atLow: s.atLow,
          matchesLow: s.matchesLow,
          matchedLowSeen: s.matchedLowSeen,
          at2yLow: s.at2yLow,
          historyFrom: s.historyFrom,
          currentSince: s.currentSince,
          currentUntil: s.currentUntil,
          historyPartial: s.historyPartial,
        }
      : null;
    const state = rowState(app, steamPrices?.current, reseller?.current);

    return {
      appid: item.appid,
      name: app?.name ?? `App ${item.appid}`,
      imageUrl: steamImages(item.appid, app).capsule,
      review: app?.review ?? null,
      priority: item.priority,
      state,
      steam: steamPrices,
      reseller,
      savingPct: savingPct(steamPrices?.current, reseller?.current),
      match,
      resellerStatus,
      links: steamLinks(item.appid),
    };
  });

  const tracked = rows.filter((r) => r.match && r.state !== "free");
  const done = tracked.filter((r) => r.resellerStatus === "ready" || r.resellerStatus === "error").length;
  if (rows.some((r) => r.resellerStatus === "error")) errors.add("aks");
  return { ...base, status: "ok", progress: { done, total: tracked.length }, rows, sourceErrors: sortSourceErrors(errors) };
}
