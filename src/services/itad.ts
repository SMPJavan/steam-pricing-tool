// ITAD caching: appid -> ITAD id, current prices, price history, game info (release date).
import { batchGet, batchPut, date, getItem, gz, iso, putItem, ungz, updateItem, type Db, type Item } from "@/db/dynamo";
import { cents, lastPeriodAt, previousLow, type PricePeriod } from "@/domain/series";
import { ITAD_STEAM_SHOP_ID, type ItadPriceEvent } from "@/domain/types";
import type { ServiceDeps } from "./deps";
import {
  itadKey,
  loadItadSteam,
  loadSnapshots,
  steamEvents,
  toStored,
  type ItadSteamRecord,
  type StoredEvent,
} from "./records";
import { chunk, DAY, HOUR, isStale, mapLimit, type SourceErrors } from "./util";

export const ITAD_PRICES_MAX_AGE = 12 * HOUR;
const ITAD_ID_RECHECK = 7 * DAY; // re-lookup appids ITAD didn't know
const FULL_HISTORY_SINCE = new Date("2000-01-01T00:00:00Z");

/** Logs an ITAD failure and records it so the response can flag cached data as stale. */
const onErr = (what: string, errors?: SourceErrors) => (e: unknown) => {
  console.error(`[services] ITAD ${what} failed:`, e);
  errors?.add("itad");
  return null;
};

interface AppItadRecord extends Item {
  /** null = looked up, ITAD doesn't know the app. */
  itadId: string | null;
  checkedAt: string;
}

/** appid -> ITAD id (only known ids). Looks up unknown / stale-missing appids. */
export async function ensureItadIds(
  deps: ServiceDeps,
  appids: number[],
  errors?: SourceErrors,
): Promise<Map<number, string>> {
  const { db } = deps;
  const seen = await batchGet<AppItadRecord>(db, "app_itad", appids.map(String));
  const now = deps.now();
  const out = new Map<number, string>();
  for (const r of seen.values()) if (r.itadId) out.set(Number(r.pk), r.itadId);
  const todo = appids.filter((id) => {
    const r = seen.get(String(id));
    return !r || (!r.itadId && isStale(date(r.checkedAt), ITAD_ID_RECHECK, now));
  });
  if (deps.itad && todo.length) {
    for (const part of chunk(todo, 200)) {
      const found = await deps.itad.lookupGameIds(part).catch(onErr("lookup", errors));
      if (!found) continue;
      await batchPut(
        db,
        "app_itad",
        part.map((id) => ({ pk: String(id), itadId: found.get(id) ?? null, checkedAt: now.toISOString() })),
      );
      for (const [appid, itadId] of found) out.set(appid, itadId);
    }
  }
  return out;
}

/** Only ITAD's Steam deal is kept: the other shops' current prices aren't shown. */
export async function ensureItadCurrent(
  deps: ServiceDeps,
  ids: string[],
  country: string,
  errors?: SourceErrors,
): Promise<void> {
  if (!deps.itad || !ids.length) return;
  const now = deps.now();
  const known = await loadItadSteam(deps.db, ids, country);
  const todo = ids.filter((id) => isStale(date(known.get(id)?.currentFetchedAt), ITAD_PRICES_MAX_AGE, now));
  for (const part of chunk(todo, 200)) {
    const prices = await deps.itad.getCurrentPrices(part, country).catch(onErr("prices", errors));
    if (!prices) continue;
    await mapLimit(part, 10, async (id) => {
      const p = (prices.get(id) ?? []).find((x) => x.shopId === ITAD_STEAM_SHOP_ID);
      await updateItem(deps.db, "itad_steam", itadKey(id, country), {
        currentFetchedAt: now.toISOString(),
        current: p ? { price: p.price, regular: p.regular, cut: Math.round(p.cut) } : null,
        ...(p ? { currency: p.currency } : {}),
      });
    });
  }
}

/** Full history on first fetch, then incremental from the last fetch (minus a day of overlap). */
export async function ensureItadHistory(
  deps: ServiceDeps,
  ids: string[],
  country: string,
  errors?: SourceErrors,
  priority: "high" | "low" = "high",
): Promise<void> {
  const itad = deps.itad;
  if (!itad || !ids.length) return;
  const now = deps.now();
  const known = await loadItadSteam(deps.db, ids, country);
  const todo = ids.filter((id) => isStale(date(known.get(id)?.historyFetchedAt), ITAD_PRICES_MAX_AGE, now));
  await mapLimit(todo, 5, async (id) => {
    const last = date(known.get(id)?.historyFetchedAt);
    const since = last ? new Date(last.getTime() - DAY) : FULL_HISTORY_SINCE;
    const events = await itad.getHistory(id, country, since, { priority }).catch(onErr("history", errors));
    if (!events) return;
    await insertItadEvents(deps.db, id, country, events);
    await updateItem(deps.db, "itad_steam", itadKey(id, country), { historyFetchedAt: now.toISOString() });
  });
}

interface ItadInfoRecord extends Item {
  releaseDate: string | null;
  fetchedAt: string;
}

/**
 * ITAD release dates (first release, including Early Access) for ids never fetched. Cached permanently, even when
 * ITAD has no date; failed fetches are retried on the next call.
 */
export async function ensureItadInfo(
  deps: ServiceDeps,
  ids: string[],
  errors?: SourceErrors,
  priority: "high" | "low" = "high",
): Promise<void> {
  const itad = deps.itad;
  if (!itad || !ids.length) return;
  const known = await batchGet<ItadInfoRecord>(deps.db, "itad_info", ids);
  const todo = [...new Set(ids)].filter((id) => !known.has(id));
  await mapLimit(todo, 5, async (id) => {
    const info = await itad.getGameInfo(id, { priority }).catch(onErr("info", errors));
    if (!info) return;
    await putItem(deps.db, "itad_info", { pk: id, releaseDate: info.releaseDate, fetchedAt: deps.now().toISOString() });
  });
}

/** Earlier of two YYYY-MM-DD dates; either may be null. */
export const earlierDate = (a: string | null | undefined, b: string | null | undefined): string | null =>
  a && b ? (a < b ? a : b) : (a ?? b ?? null);

/** Steam's release date for an ITAD id; `leftEarlyAccess` = it's the 1.0 date (see AppInfo.leftEarlyAccess). */
export interface SteamRelease {
  date: string | null;
  leftEarlyAccess: boolean;
}

/**
 * Release dates for coverage checks, per ITAD id. Steam's date is used as is, unless the game left Early Access
 * (or Steam has no date): then the earlier of it and ITAD's cached date (first release, including Early Access).
 * ITAD's date isn't used otherwise: it may be another store's or platform's launch, before the game reached Steam.
 */
export async function withItadReleaseDates(
  db: Db,
  steam: ReadonlyMap<string, SteamRelease>,
): Promise<Map<string, string | null>> {
  const out = new Map([...steam].map(([id, s]) => [id, s.date]));
  const ids = [...steam].filter(([, s]) => s.leftEarlyAccess || !s.date).map(([id]) => id);
  if (!ids.length) return out;
  for (const r of (await batchGet<ItadInfoRecord>(db, "itad_info", ids)).values()) {
    out.set(r.pk, earlierDate(out.get(r.pk), r.releaseDate));
  }
  return out;
}

/** All shops' history for a game in a country: shop names + compact events [ts, shopId, price, regular, cut]. */
interface ItadHistoryRecord extends Item {
  shops: Record<string, string>;
  currency: string;
  /** gzipped [ts, shopId, price, regular, cut][] oldest first. */
  events: Uint8Array;
}

type HistoryEvent = [string, number, number | null, number | null, number | null];

/** Merge new events into the stored history (existing events win on the same time + shop). */
export async function insertItadEvents(db: Db, id: string, country: string, events: ItadPriceEvent[]) {
  if (!events.length) return;
  const key = itadKey(id, country);
  const prev = await getItem<ItadHistoryRecord>(db, "itad_history", key);
  const shops = { ...prev?.shops };
  const byKey = new Map<string, HistoryEvent>();
  for (const e of ungz<HistoryEvent[]>(prev?.events, [])) byKey.set(`${e[0]}|${e[1]}`, e);
  for (const e of events) {
    const ts = new Date(e.timestamp).toISOString();
    shops[e.shopId] = e.shopName;
    const k = `${ts}|${e.shopId}`;
    if (!byKey.has(k)) byKey.set(k, [ts, e.shopId, e.price, e.regular, e.cut == null ? null : Math.round(e.cut)]);
  }
  const all = [...byKey.values()].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
  const currency = prev?.currency ?? events[0]!.currency;
  await putItem(db, "itad_history", { pk: key, shops, currency, events: gz(all) });
  const steam: StoredEvent[] = all.filter((e) => e[1] === ITAD_STEAM_SHOP_ID).map(([ts, , p, r, c]) => [ts, p, r, c]);
  await updateItem(db, "itad_steam", key, { steam: gz(steam), currency });
}

export async function loadItadEvents(db: Db, id: string, country: string): Promise<ItadPriceEvent[]> {
  const r = await getItem<ItadHistoryRecord>(db, "itad_history", itadKey(id, country));
  if (!r) return [];
  return ungz<HistoryEvent[]>(r.events, []).map(([timestamp, shopId, price, regular, cut]) => ({
    timestamp,
    shopId,
    shopName: r.shops[shopId] ?? String(shopId),
    price,
    regular,
    cut,
    currency: r.currency,
  }));
}

export interface SteamPriceSummary {
  current: number | null;
  regular: number | null;
  cut: number | null;
  low: number | null;
  low2y: number | null;
  /**
   * On sale and at a low. `atLow`: cheaper than ever before (a new all-time low). `matchesLow`: equal to the
   * previous all-time low. `at2yLow`: at (or below) the 2-year low. "Before" = before the current price took
   * effect. False until history is cached, and false when the history doesn't reach back to release
   * (all-time, matching) / the window start (2-year), since earlier lows are unknown.
   */
  atLow: boolean;
  matchesLow: boolean;
  /** With matchesLow: when Steam was last at that low. */
  matchedLowSeen?: PricePeriod | null;
  at2yLow: boolean;
  /** First Steam history event (ITAD or our snapshots, ISO), null when no history is cached. */
  historyFrom: string | null;
  /** When the current price took effect (ISO): start of the history's trailing run at that price; null when unknown. */
  currentSince: string | null;
  /** When the current discount ends (ISO), per Steam at our last check; null when not on sale or unknown. */
  currentUntil: string | null;
  /** History exists but starts more than HISTORY_GRACE_MS after release (release unknown: assumed complete). */
  historyPartial: boolean;
}

const TWO_YEARS_MS = 2 * 365.25 * DAY;
/** ITAD often logs a game's first Steam price a little after launch; allow this much slack. */
export const HISTORY_GRACE_MS = 30 * DAY;

/**
 * Steam current price (ITAD current, or our newer snapshot) + all-time and 2-year lows (min over history and current).
 * `appidsByItad` (ITAD id -> Steam appids mapped to it) finds our snapshots; `releaseDates` (ITAD id -> YYYY-MM-DD)
 * decide whether the history is complete enough to flag lows.
 */
export async function loadSteamSummaries(
  db: Db,
  ids: string[],
  country: string,
  now = new Date(),
  releaseDates: ReadonlyMap<string, string | null> = new Map(),
  appidsByItad: ReadonlyMap<string, number[]> = new Map(),
): Promise<Map<string, SteamPriceSummary>> {
  const since = new Date(now.getTime() - TWO_YEARS_MS);
  const itadRows = await loadItadSteam(db, ids, country);
  const snapshots = await loadSnapshots(db, [...new Set(ids.flatMap((id) => appidsByItad.get(id) ?? []))], country);
  // Steam history = ITAD's Steam events + our own snapshots (change points against that history).
  // Current price: the history's latest price when our last check is newer than ITAD's current prices.
  // 2-year low includes the price already in effect when the window opened.
  const rows = ids.map((id) => {
    const it: ItadSteamRecord | undefined = itadRows.get(id);
    const snaps = (appidsByItad.get(id) ?? []).flatMap((a) => (snapshots.get(a) ? [snapshots.get(a)!] : []));
    const ev = [...steamEvents(it), ...snaps.flatMap((s) => s.events)].sort((a, b) => a[0].localeCompare(b[0]));
    const check = snaps.filter((s) => s.observed).sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
    const prices = ev.map((e) => e[1]).filter((p): p is number => p != null);
    const in2y = ev.filter((e) => e[0] >= since.toISOString());
    const before2y = ev.filter((e) => e[0] < since.toISOString()).at(-1);
    const prices2y = [...in2y, ...(before2y ? [before2y] : [])].map((e) => e[1]).filter((p): p is number => p != null);
    const last = ev.at(-1);
    return {
      id,
      price: it?.current?.price ?? null,
      regular: it?.current?.regular ?? null,
      cut: it?.current?.cut ?? null,
      fetched_at: date(it?.currentFetchedAt),
      last_price: last?.[1] ?? null,
      last_regular: last?.[2] ?? null,
      last_cut: last?.[3] ?? null,
      checked_at: date(check?.checkedAt),
      sale_ends_at: date(check?.saleEndsAt),
      history_from: ev[0] ? new Date(ev[0][0]) : null,
      prices_desc: ev.map((e) => e[1]).reverse(),
      events: ev,
      since: null as Date | null,
      low: prices.length ? Math.min(...prices) : null,
      low2y: prices2y.length ? Math.min(...prices2y) : null,
    };
  });
  for (const r of rows) {
    const checked = r.checked_at;
    const ours = checked != null && (!r.fetched_at || checked >= r.fetched_at);
    if (ours) {
      r.price = r.last_price;
      r.regular = r.last_regular;
      r.cut = r.last_cut;
    }
    // The sale Steam reported has ended and nothing newer has been seen yet: back to the regular price.
    const ends = r.sale_ends_at;
    const asOf = ours ? checked : r.fetched_at;
    if (ends && ends <= now && asOf && asOf < ends && r.price != null && (r.cut ?? 0) > 0) {
      r.price = r.regular;
      r.cut = 0;
      r.since = ends;
    }
    // Events are change points: the current price started at the first event of the trailing run at that price.
    // Unknown when the history's latest price isn't the current one (e.g. ITAD's current is newer than its log).
    if (!r.since && r.price != null) {
      let i = r.events.length;
      for (let p = r.events[i - 1]?.[1]; p != null && cents(p) === cents(r.price); p = r.events[i - 1]?.[1]) i--;
      if (i < r.events.length) r.since = new Date(r.events[i]![0]);
    }
  }
  const out = new Map<string, SteamPriceSummary>();
  const minOf = (...xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x != null);
    return v.length ? Math.min(...v) : null;
  };
  for (const r of rows) {
    if (r.price == null && r.low == null) continue;
    const low = minOf(r.low, r.price);
    const prev = previousLow(r.prices_desc ?? [], r.price);
    const low2y = minOf(r.low2y, r.price);
    const onSale = r.price != null && (r.cut ?? 0) > 0;
    const from = r.history_from as Date | null;
    const release = releaseDates.get(r.id);
    const releaseMs = release ? Date.parse(release) : NaN;
    // Coverage: history must start within the grace period of release (all-time) / of the 2-year window start
    // (or release, if later). Unknown release date: assume the history is complete.
    const coversFrom = (startMs: number) =>
      from != null && (Number.isNaN(startMs) || from.getTime() <= startMs + HISTORY_GRACE_MS);
    const coversAllTime = coversFrom(releaseMs);
    const covers2y = coversFrom(Math.max(releaseMs, since.getTime()));
    out.set(r.id, {
      current: r.price,
      regular: r.regular,
      cut: r.cut,
      low,
      low2y,
      atLow: coversAllTime && onSale && (prev == null || cents(r.price!) < cents(prev)),
      matchesLow: coversAllTime && onSale && prev != null && cents(r.price!) === cents(prev),
      ...(coversAllTime && onSale && prev != null && cents(r.price!) === cents(prev)
        ? { matchedLowSeen: lastPeriodAt(r.events.map((e) => ({ t: e[0], price: e[1] })), r.price!) }
        : {}),
      at2yLow: covers2y && onSale && r.price! <= low2y!,
      historyFrom: from ? from.toISOString() : null,
      currentSince: r.since ? r.since.toISOString() : null,
      currentUntil: onSale && r.sale_ends_at && r.sale_ends_at > now ? r.sale_ends_at.toISOString() : null,
      historyPartial: from != null && !coversAllTime,
    });
  }
  return out;
}
