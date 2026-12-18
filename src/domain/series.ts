// Pure series builders.
import { ITAD_STEAM_SHOP_ID, type AksHistory, type AksRecord, type ItadPriceEvent, type PriceSeries, type Region, type SeriesEvent } from "./types";

const DAY = 86_400_000;

const dayOf = (iso: string) => Math.floor(Date.parse(iso) / DAY);
const dayIso = (d: number) => new Date(d * DAY).toISOString();

/**
 * Reseller step series for one merchant + edition (one or more AKS edition ids, e.g. Standard + Early Access),
 * compatible key regions only, min price across overlapping records.
 *
 * Daily resolution (UTC). AKS records are sparse observation windows: many are zero-length (start == end)
 * change points, sometimes 30-50 days apart. A gap between records means AKS didn't observe, not that the
 * shop stopped selling, so each record holds until the stream's next record. Records with end null are open
 * (hold to now); after a stream's last closed record the price is null (no longer listed).
 */
export function buildResellerSeries(
  history: AksHistory,
  opts: { merchantId: number; editionIds: ReadonlySet<string>; compatibleRegionIds: Set<string>; label: string; defaultVisible: boolean },
): PriceSeries {
  const recs = history.records.filter(
    (r) => r.merchantId === opts.merchantId && opts.editionIds.has(r.editionId) && opts.compatibleRegionIds.has(r.regionId),
  );

  const streams = new Map<string, AksRecord[]>();
  for (const r of recs) {
    const list = streams.get(r.regionId);
    if (list) list.push(r);
    else streams.set(r.regionId, [r]);
  }

  const spans: { s: number; e: number; price: number }[] = [];
  for (const list of streams.values()) {
    list.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    list.forEach((r, i) => {
      const s = dayOf(r.start);
      if (r.end === null) return spans.push({ s, e: Infinity, price: r.price });
      let e = Math.max(s, dayOf(r.end)) + 1;
      const next = list[i + 1];
      if (next) e = Math.max(e, dayOf(next.start));
      spans.push({ s, e, price: r.price });
    });
  }

  const bounds = [...new Set(spans.flatMap((x) => [x.s, x.e]).filter(Number.isFinite))].sort((a, b) => a - b);
  const events: SeriesEvent[] = [];
  for (const b of bounds) {
    let min: number | null = null;
    for (const x of spans) if (x.s <= b && x.e > b && (min === null || x.price < min)) min = x.price;
    if (events.length === 0 && min === null) continue;
    if (events.at(-1)?.price === min) continue;
    events.push({ t: dayIso(b), price: min });
  }

  return {
    id: `aks:${opts.merchantId}`,
    label: opts.label,
    kind: "reseller",
    defaultVisible: opts.defaultVisible,
    currency: history.currency,
    events,
    low: historicalLow(events),
  };
}

/** One series per ITAD shop. Steam (shop 61) kind "steam" + defaultVisible; others "official". */
export function itadEventsToSeries(events: ItadPriceEvent[], region: Region): PriceSeries[] {
  const byShop = new Map<number, ItadPriceEvent[]>();
  for (const e of events) {
    const list = byShop.get(e.shopId);
    if (list) list.push(e);
    else byShop.set(e.shopId, [e]);
  }
  const out: PriceSeries[] = [];
  for (const [shopId, list] of byShop) {
    list.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const evs: SeriesEvent[] = [];
    for (const e of list) {
      const t = new Date(e.timestamp).toISOString();
      const price = e.price ?? null;
      if (evs.at(-1)?.t === t) evs.pop();
      if (evs.length > 0 && evs.at(-1)!.price === price) continue;
      if (evs.length === 0 && price === null) continue;
      evs.push({ t, price });
    }
    const steam = shopId === ITAD_STEAM_SHOP_ID;
    out.push({
      id: `itad:${shopId}`,
      label: steam ? "Steam" : list[0]!.shopName,
      kind: steam ? "steam" : "official",
      defaultVisible: steam,
      currency: region.currency,
      events: evs,
      low: historicalLow(evs),
    });
  }
  return out.sort((a, b) => (a.kind === "steam" ? -1 : b.kind === "steam" ? 1 : a.label.localeCompare(b.label)));
}

export function historicalLow(events: SeriesEvent[]): { t: string; price: number } | null {
  let low: { t: string; price: number } | null = null;
  for (const e of events) {
    if (e.price === null) continue;
    if (!low || e.price < low.price || (e.price === low.price && Date.parse(e.t) < Date.parse(low.t))) low = { t: e.t, price: e.price };
  }
  return low;
}

/** Price in effect at `at` (latest event with t <= at), or null. */
export function priceAt(events: SeriesEvent[], at: Date): number | null {
  const ts = at.getTime();
  let price: number | null = null;
  let best = -Infinity;
  for (const e of events) {
    const t = Date.parse(e.t);
    if (t <= ts && t >= best) {
      best = t;
      price = e.price;
    }
  }
  return price;
}

export const cents = (x: number) => Math.round(x * 100);

/**
 * Lowest price before the current one took effect: skips the newest events while they equal `current` (the
 * current price period), then takes the minimum of the rest. Null when there's no earlier price.
 */
export function previousLow(pricesNewestFirst: (number | null)[], current: number | null): number | null {
  let i = 0;
  while (i < pricesNewestFirst.length && current != null && pricesNewestFirst[i] != null && cents(pricesNewestFirst[i]!) === cents(current)) i++;
  let min: number | null = null;
  for (const p of pricesNewestFirst.slice(i)) if (p != null && (min == null || p < min)) min = p;
  return min;
}

/** The most recent earlier period at a price (ISO start, and the next change's time as its end). */
export interface PricePeriod {
  from: string;
  to: string;
}

/**
 * Last time the price stood at `price` before the current price period (the trailing run at `price`, if any, is
 * skipped). Events are change points, ascending; null when the price was never seen earlier.
 */
export function lastPeriodAt(eventsAsc: SeriesEvent[], price: number): PricePeriod | null {
  const at = (i: number) => eventsAsc[i]?.price != null && cents(eventsAsc[i]!.price!) === cents(price);
  let k = eventsAsc.length;
  while (k > 0 && at(k - 1)) k--;
  let j = k - 1;
  while (j >= 0 && !at(j)) j--;
  if (j < 0) return null;
  let start = j;
  while (start > 0 && at(start - 1)) start--;
  return { from: eventsAsc[start]!.t, to: eventsAsc[j + 1]!.t };
}

export interface LowFlags {
  /** Cheaper than ever before. */
  atLow: boolean;
  /** Equal to the previous all-time low. */
  matchesLow: boolean;
  /** With matchesLow: when the price was last at that low. */
  matchedLowSeen?: PricePeriod | null;
  /** At (or below) the lowest price of the last 2 years. */
  at2yLow: boolean;
}

const NO_LOWS: LowFlags = { atLow: false, matchesLow: false, at2yLow: false };

/**
 * Low flags for a series' price at `now`, against the prices before the current price period (the price in
 * effect at the 2-year window start counts for the 2-year low). Needs an earlier price: a series that has only
 * ever had one price isn't at a low.
 */
export function seriesLowFlags(events: SeriesEvent[], now: Date): LowFlags {
  const ts = now.getTime();
  const past = events.filter((e) => Date.parse(e.t) <= ts).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const current = past.at(-1)?.price ?? null;
  if (current == null) return NO_LOWS;
  let k = past.length;
  while (k > 0 && past[k - 1]!.price != null && cents(past[k - 1]!.price!) === cents(current)) k--;
  const earlier = past.slice(0, k);
  const minPrice = (xs: SeriesEvent[]) =>
    xs.reduce<number | null>((m, e) => (e.price != null && (m == null || e.price < m) ? e.price : m), null);
  const prev = minPrice(earlier);
  if (prev == null) return NO_LOWS;
  const since = ts - 2 * 365.25 * DAY;
  const startIdx = earlier.findIndex((e) => Date.parse(e.t) >= since);
  const inWindow = startIdx === -1 ? earlier.slice(-1) : earlier.slice(Math.max(0, startIdx - 1));
  const prev2y = minPrice(inWindow);
  const matchesLow = cents(current) === cents(prev);
  return {
    atLow: cents(current) < cents(prev),
    matchesLow,
    ...(matchesLow ? { matchedLowSeen: lastPeriodAt(past, current) } : {}),
    at2yLow: prev2y != null && cents(current) <= cents(prev2y),
  };
}
