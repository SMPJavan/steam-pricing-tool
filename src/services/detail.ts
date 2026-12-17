import { compatibleKeyRegionIds } from "@/domain/regions";
import { buildResellerSeries, historicalLow, itadEventsToSeries } from "@/domain/series";
import { ITAD_STEAM_SHOP_ID, type AksHistory, type PriceSeries, type Region, type SeriesEvent } from "@/domain/types";
import { loadAksHistories, markRegionViewed, scheduleAksHistory } from "./aks";
import type { ServiceDeps } from "./deps";
import {
  ensureItadCurrent,
  ensureItadHistory,
  ensureItadIds,
  ensureItadInfo,
  loadItadEvents,
  loadSteamSummaries,
  withItadReleaseDates,
} from "./itad";
import { resolveMatches } from "./matching";
import { ensureSteamPrices, loadSteamPriceEvents } from "./steam-prices";
import { editionIdsFor, loadedSeries, pickEdition, resellerSummary, rowState } from "./overview";
import type { GameDetailResponse } from "./types";
import { sortSourceErrors, steamImages, steamLinks, type SourceErrors } from "./util";
import { ensureApps, loadApps } from "./wishlist";

/** Detail-page AKS fetches jump ahead of wishlist backfills. */
const DETAIL_PRIORITY = -10;

export const aksSearchLink = (name: string) => `https://www.allkeyshop.com/blog/?s=${encodeURIComponent(name)}`;

/** AllKeyShop's id for the official Steam store (varies per game), or null if it doesn't list Steam. */
export const aksSteamMerchantId = (merchants: AksHistory["merchants"]) =>
  Object.values(merchants).find((m) => m.name.trim().toLowerCase() === "steam")?.id ?? null;

/**
 * Steam prices from AllKeyShop's official "Steam" merchant (`history` must hold its records), for the period
 * before ITAD's Steam history starts. Default edition (including Early Access, see editionIdsFor), truncated to
 * strictly before `historyFrom` and closed with a null event there so it never overlaps ITAD. Coarse: its low is informational only and never feeds lows/flags. Null when AKS has no Steam
 * merchant or no earlier prices.
 */
export function approxSteamSeries(history: AksHistory, region: Region, historyFrom: string): PriceSeries | null {
  const merchantId = aksSteamMerchantId(history.merchants);
  if (merchantId == null) return null;
  const full = buildResellerSeries(history, {
    merchantId,
    editionIds: editionIdsFor(history, pickEdition(history)),
    compatibleRegionIds: compatibleKeyRegionIds(region, history.regions),
    label: "Steam (approx., AllKeyShop)",
    defaultVisible: true,
  });
  const cutoff = Date.parse(historyFrom);
  const events: SeriesEvent[] = full.events.filter((e) => Date.parse(e.t) < cutoff);
  if (!events.some((e) => e.price != null)) return null;
  if (events.at(-1)!.price !== null) events.push({ t: new Date(cutoff).toISOString(), price: null });
  return {
    ...full,
    id: "aks:steam",
    label: "Steam (approx., AllKeyShop)",
    kind: "steam",
    defaultVisible: true,
    events,
    low: historicalLow(events),
    approximate: true,
  };
}

export async function getGameDetailWith(
  deps: ServiceDeps,
  appid: number,
  region: Region,
  editionId?: string,
): Promise<GameDetailResponse> {
  const { db } = deps;
  const now = deps.now();
  const errors: SourceErrors = new Set();
  await markRegionViewed(db, region.currency, now);
  await ensureApps(deps, [appid], region.country, errors);
  const app = (await loadApps(db, [appid])).get(appid);
  const name = app?.name ?? `App ${appid}`;

  const itadId = (await ensureItadIds(deps, [appid], errors)).get(appid);
  const series: PriceSeries[] = [];
  let steamCurrent: number | null = null;
  let steamHistory: GameDetailResponse["steamHistory"] = { from: null, partial: false };
  if (itadId) {
    await ensureItadCurrent(deps, [itadId], region.country, errors);
    await ensureItadHistory(deps, [itadId], region.country, errors);
    await ensureItadInfo(deps, [itadId], errors);
    if (!app?.isFree) await ensureSteamPrices(deps, [appid], region.country, region.currency, errors);
    const events = [
      ...(await loadItadEvents(db, itadId, region.country)),
      ...(await loadSteamPriceEvents(db, appid, region.country)),
    ];
    series.push(...itadEventsToSeries(events, region));
    const releaseDates = await withItadReleaseDates(db, new Map([[itadId, { date: app?.releaseDate ?? null, leftEarlyAccess: app?.leftEarlyAccess ?? false }]]));
    const summary = (await loadSteamSummaries(db, [itadId], region.country, now, releaseDates)).get(itadId);
    steamCurrent = summary?.current ?? null;
    if (summary) steamHistory = { from: summary.historyFrom, partial: summary.historyPartial };
  }

  const match = app?.name ? ((await resolveMatches(db, [{ appid, name: app.name }])).matches.get(appid) ?? null) : null;
  let editions: GameDetailResponse["editions"] = [];
  let selectedEditionId = editionId ?? "1";
  let resellerCurrent: number | null = null;
  if (match && !app?.isFree) {
    const cached = (await loadAksHistories(db, [match.aksId], region.currency)).get(match.aksId);
    const jobs = await scheduleAksHistory(
      db,
      [{ aksId: match.aksId, priority: DETAIL_PRIORITY, fetchedAt: cached?.fetchedAt ?? null }],
      region.currency,
      now,
    );
    if (!cached && jobs.get(match.aksId) === "failed") errors.add("aks");
    if (cached) {
      const h = cached.history;
      // Editions folded into the default one (Early Access) aren't separately selectable.
      const defaultId = pickEdition(h);
      const folded = editionIdsFor(h, defaultId);
      folded.delete(defaultId);
      const listed = new Set(h.records.map((r) => r.editionId).filter((id) => !folded.has(id)));
      editions = Object.values(h.editions).filter((e) => listed.has(e.id));
      if (!editions.length) editions = Object.values(h.editions).filter((e) => !folded.has(e.id));
      selectedEditionId = editionId && listed.has(editionId) ? editionId : defaultId;
      series.push(loadedSeries(h, region, selectedEditionId));
      const steamMerchant = aksSteamMerchantId(h.merchants);
      if (steamHistory.partial && steamHistory.from && steamMerchant != null) {
        const steamAks = (await loadAksHistories(db, [match.aksId], region.currency, steamMerchant)).get(match.aksId);
        const approx = steamAks && approxSteamSeries(steamAks.history, region, steamHistory.from);
        // Right after ITAD's Steam series, so the legend keeps both Steam entries together.
        if (approx) series.splice(series.findIndex((x) => x.id === `itad:${ITAD_STEAM_SHOP_ID}`) + 1, 0, approx);
      }
      // State uses the default edition, like the overview row, so both pages agree.
      resellerCurrent = resellerSummary(h, region, now).current;
    }
  }

  return {
    appid,
    name,
    imageUrl: steamImages(appid, app).header,
    region,
    state: rowState(app, steamCurrent, resellerCurrent),
    series,
    steamHistory,
    editions,
    selectedEditionId,
    match,
    links: { ...steamLinks(appid), ...(match ? { aks: aksSearchLink(match.aksName || name) } : {}) },
    sourceErrors: sortSourceErrors(errors),
  };
}
