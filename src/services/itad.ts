// ITAD caching: appid -> ITAD id, current prices, price history, game info (release date).
import type { Queryable } from "@/db/client";
import { cents, previousLow } from "@/domain/series";
import { ITAD_STEAM_SHOP_ID, type ItadPriceEvent } from "@/domain/types";
import type { ServiceDeps } from "./deps";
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

/** appid -> ITAD id (only known ids). Looks up unknown / stale-missing appids. */
export async function ensureItadIds(
  deps: ServiceDeps,
  appids: number[],
  errors?: SourceErrors,
): Promise<Map<number, string>> {
  const { db } = deps;
  const { rows } = await db.query<{ appid: number; itad_id: string | null; checked_at: Date }>(
    "SELECT appid, itad_id, checked_at FROM app_itad WHERE appid = ANY($1)",
    [appids],
  );
  const now = deps.now();
  const out = new Map<number, string>();
  const seen = new Map(rows.map((r) => [r.appid, r]));
  for (const r of rows) if (r.itad_id) out.set(r.appid, r.itad_id);
  const todo = appids.filter((id) => {
    const r = seen.get(id);
    return !r || (!r.itad_id && isStale(r.checked_at, ITAD_ID_RECHECK, now));
  });
  if (deps.itad && todo.length) {
    for (const part of chunk(todo, 200)) {
      const found = await deps.itad.lookupGameIds(part).catch(onErr("lookup", errors));
      if (!found) continue;
      await db.query(
        `INSERT INTO app_itad (appid, itad_id, checked_at) SELECT *, $3::timestamptz FROM unnest($1::int[], $2::text[])
         ON CONFLICT (appid) DO UPDATE SET itad_id = EXCLUDED.itad_id, checked_at = EXCLUDED.checked_at`,
        [part, part.map((id) => found.get(id) ?? null), now],
      );
      for (const [appid, itadId] of found) out.set(appid, itadId);
    }
  }
  return out;
}

async function fetchTimes(db: Queryable, kind: "history" | "current", ids: string[], country: string) {
  const { rows } = await db.query<{ itad_id: string; fetched_at: Date }>(
    "SELECT itad_id, fetched_at FROM itad_fetches WHERE kind = $1 AND country = $2 AND itad_id = ANY($3)",
    [kind, country, ids],
  );
  return new Map(rows.map((r) => [r.itad_id, r.fetched_at]));
}

async function markFetched(db: Queryable, kind: "history" | "current", ids: string[], country: string, at: Date) {
  await db.query(
    `INSERT INTO itad_fetches (itad_id, country, kind, fetched_at) SELECT unnest($1::text[]), $2, $3, $4
     ON CONFLICT (itad_id, country, kind) DO UPDATE SET fetched_at = EXCLUDED.fetched_at`,
    [ids, country, kind, at],
  );
}

export async function ensureItadCurrent(
  deps: ServiceDeps,
  ids: string[],
  country: string,
  errors?: SourceErrors,
): Promise<void> {
  if (!deps.itad || !ids.length) return;
  const now = deps.now();
  const times = await fetchTimes(deps.db, "current", ids, country);
  const todo = ids.filter((id) => isStale(times.get(id), ITAD_PRICES_MAX_AGE, now));
  for (const part of chunk(todo, 200)) {
    const prices = await deps.itad.getCurrentPrices(part, country).catch(onErr("prices", errors));
    if (!prices) continue;
    const rows = part.flatMap((id) => (prices.get(id) ?? []).map((p) => ({ id, ...p })));
    await deps.db.query("DELETE FROM itad_current WHERE country = $1 AND itad_id = ANY($2)", [country, part]);
    if (rows.length) {
      await deps.db.query(
        `INSERT INTO itad_current (itad_id, country, shop_id, shop_name, price, regular, cut, currency, url, fetched_at)
         SELECT u.id, $1, u.shop_id, u.shop_name, u.price, u.regular, u.cut, u.currency, u.url, $2
         FROM unnest($3::text[], $4::int[], $5::text[], $6::numeric[], $7::numeric[], $8::int[], $9::text[], $10::text[])
           AS u(id, shop_id, shop_name, price, regular, cut, currency, url)
         ON CONFLICT (itad_id, country, shop_id) DO NOTHING`,
        [
          country,
          now,
          rows.map((r) => r.id),
          rows.map((r) => r.shopId),
          rows.map((r) => r.shopName),
          rows.map((r) => r.price),
          rows.map((r) => r.regular),
          rows.map((r) => Math.round(r.cut)),
          rows.map((r) => r.currency),
          rows.map((r) => r.url),
        ],
      );
    }
    await markFetched(deps.db, "current", part, country, now);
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
  const times = await fetchTimes(deps.db, "history", ids, country);
  const todo = ids.filter((id) => isStale(times.get(id), ITAD_PRICES_MAX_AGE, now));
  await mapLimit(todo, 5, async (id) => {
    const last = times.get(id);
    const since = last ? new Date(last.getTime() - DAY) : FULL_HISTORY_SINCE;
    const events = await itad.getHistory(id, country, since, { priority }).catch(onErr("history", errors));
    if (!events) return;
    await insertItadEvents(deps.db, id, country, events);
    await markFetched(deps.db, "history", [id], country, now);
  });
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
  const { rows } = await deps.db.query<{ itad_id: string }>("SELECT itad_id FROM itad_info WHERE itad_id = ANY($1)", [ids]);
  const known = new Set(rows.map((r) => r.itad_id));
  const todo = [...new Set(ids)].filter((id) => !known.has(id));
  await mapLimit(todo, 5, async (id) => {
    const info = await itad.getGameInfo(id, { priority }).catch(onErr("info", errors));
    if (!info) return;
    await deps.db.query(
      `INSERT INTO itad_info (itad_id, release_date, fetched_at) VALUES ($1, $2, $3)
       ON CONFLICT (itad_id) DO UPDATE SET release_date = EXCLUDED.release_date, fetched_at = EXCLUDED.fetched_at`,
      [id, info.releaseDate, deps.now()],
    );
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
  db: Queryable,
  steam: ReadonlyMap<string, SteamRelease>,
): Promise<Map<string, string | null>> {
  const out = new Map([...steam].map(([id, s]) => [id, s.date]));
  const ids = [...steam].filter(([, s]) => s.leftEarlyAccess || !s.date).map(([id]) => id);
  if (!ids.length) return out;
  const { rows } = await db.query<{ itad_id: string; release_date: string | null }>(
    "SELECT itad_id, to_char(release_date, 'YYYY-MM-DD') AS release_date FROM itad_info WHERE itad_id = ANY($1)",
    [ids],
  );
  for (const r of rows) out.set(r.itad_id, earlierDate(out.get(r.itad_id), r.release_date));
  return out;
}

export async function insertItadEvents(db: Queryable, id: string, country: string, events: ItadPriceEvent[]) {
  if (!events.length) return;
  await db.query(
    `INSERT INTO itad_events (itad_id, country, ts, shop_id, shop_name, price, regular, cut, currency)
     SELECT $1, $2, * FROM unnest($3::timestamptz[], $4::int[], $5::text[], $6::numeric[], $7::numeric[], $8::int[], $9::text[])
     ON CONFLICT DO NOTHING`,
    [
      id,
      country,
      events.map((e) => e.timestamp),
      events.map((e) => e.shopId),
      events.map((e) => e.shopName),
      events.map((e) => e.price),
      events.map((e) => e.regular),
      events.map((e) => (e.cut == null ? null : Math.round(e.cut))),
      events.map((e) => e.currency),
    ],
  );
}

export async function loadItadEvents(db: Queryable, id: string, country: string): Promise<ItadPriceEvent[]> {
  const { rows } = await db.query(
    `SELECT ts, shop_id, shop_name, price, regular, cut, currency FROM itad_events
     WHERE itad_id = $1 AND country = $2 ORDER BY ts`,
    [id, country],
  );
  return rows.map((r) => ({
    timestamp: (r.ts as Date).toISOString(),
    shopId: r.shop_id,
    shopName: r.shop_name,
    price: r.price,
    regular: r.regular,
    cut: r.cut,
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
  at2yLow: boolean;
  /** First Steam history event (ITAD or our snapshots, ISO), null when no history is cached. */
  historyFrom: string | null;
  /** History exists but starts more than HISTORY_GRACE_MS after release (release unknown: assumed complete). */
  historyPartial: boolean;
}

const TWO_YEARS_MS = 2 * 365.25 * DAY;
/** ITAD often logs a game's first Steam price a little after launch; allow this much slack. */
export const HISTORY_GRACE_MS = 30 * DAY;

/**
 * Steam current price (ITAD current, or our newer snapshot) + all-time and 2-year lows (min over history and current).
 * `releaseDates` (ITAD id -> YYYY-MM-DD) decide whether the history is complete enough to flag lows.
 */
export async function loadSteamSummaries(
  db: Queryable,
  ids: string[],
  country: string,
  now = new Date(),
  releaseDates: ReadonlyMap<string, string | null> = new Map(),
): Promise<Map<string, SteamPriceSummary>> {
  const since = new Date(now.getTime() - TWO_YEARS_MS);
  // Steam history = ITAD's Steam events + our own snapshots (steam_prices, change points against that history).
  // Current price: the history's latest price when our last check is newer than ITAD's current prices.
  // 2-year low includes the price already in effect when the window opened.
  const { rows } = await db.query(
    `WITH ev AS (
       SELECT e.itad_id AS id, e.ts, e.price, e.regular, e.cut FROM itad_events e
       WHERE e.itad_id = ANY($1) AND e.country = $2 AND e.shop_id = $3
       UNION ALL
       SELECT a.itad_id, s.ts, s.price, s.regular, s.cut FROM steam_prices s JOIN app_itad a ON a.appid = s.appid
       WHERE a.itad_id = ANY($1) AND s.country = $2
     )
     SELECT i.id, c.price, c.regular, c.cut, c.fetched_at, l.price AS last_price, l.regular AS last_regular,
            l.cut AS last_cut,
            k.checked_at, k.sale_ends_at,
            (SELECT min(e.ts) FROM ev e WHERE e.id = i.id) AS history_from,
            (SELECT array_agg(e.price ORDER BY e.ts DESC) FROM ev e WHERE e.id = i.id) AS prices_desc,
            (SELECT min(e.price) FROM ev e WHERE e.id = i.id) AS low,
            (SELECT min(p) FROM (
               SELECT e.price AS p FROM ev e WHERE e.id = i.id AND e.ts >= $4
               UNION ALL
               (SELECT e.price FROM ev e WHERE e.id = i.id AND e.ts < $4 ORDER BY e.ts DESC LIMIT 1)
             ) w) AS low2y
     FROM unnest($1::text[]) AS i(id)
     LEFT JOIN itad_current c ON c.itad_id = i.id AND c.country = $2 AND c.shop_id = $3
     LEFT JOIN LATERAL (SELECT e.price, e.regular, e.cut FROM ev e WHERE e.id = i.id ORDER BY e.ts DESC LIMIT 1) l ON true
     LEFT JOIN LATERAL (
       SELECT k.checked_at, k.sale_ends_at FROM steam_price_checks k JOIN app_itad a ON a.appid = k.appid
       WHERE a.itad_id = i.id AND k.country = $2 AND k.observed ORDER BY k.checked_at DESC LIMIT 1
     ) k ON true`,
    [ids, country, ITAD_STEAM_SHOP_ID, since],
  );
  for (const r of rows) {
    const checked = r.checked_at as Date | null;
    const ours = checked != null && (!r.fetched_at || checked >= r.fetched_at);
    if (ours) {
      r.price = r.last_price;
      r.regular = r.last_regular;
      r.cut = r.last_cut;
    }
    // The sale Steam reported has ended and nothing newer has been seen yet: back to the regular price.
    const ends = r.sale_ends_at as Date | null;
    const asOf = (ours ? checked : r.fetched_at) as Date | null;
    if (ends && ends <= now && asOf && asOf < ends && r.price != null && (r.cut ?? 0) > 0) {
      r.price = r.regular;
      r.cut = 0;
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
      atLow: coversAllTime && onSale && (prev == null || cents(r.price) < cents(prev)),
      matchesLow: coversAllTime && onSale && prev != null && cents(r.price) === cents(prev),
      at2yLow: covers2y && onSale && r.price <= low2y!,
      historyFrom: from ? from.toISOString() : null,
      historyPartial: from != null && !coversAllTime,
    });
  }
  return out;
}
