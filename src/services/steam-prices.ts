// Our own Steam price snapshots: fill changes ITAD's Steam log misses, from the first check onwards.
import type { Queryable } from "@/db/client";
import { ITAD_STEAM_SHOP_ID, type Currency, type ItadPriceEvent } from "@/domain/types";
import type { ServiceDeps } from "./deps";
import { HOUR, isStale, type SourceErrors } from "./util";

export const STEAM_PRICES_MAX_AGE = 6 * HOUR;

/**
 * Check Steam's current price for apps not checked within STEAM_PRICES_MAX_AGE, or whose discount has ended since
 * the last check. A row is stored only when the
 * price differs from the merged history's latest price (ITAD's Steam events + our rows), so the history stays a
 * list of change points. Apps Steam doesn't sell right now get a null price; apps getPrices leaves out (unknown)
 * are only marked checked. Failures leave apps unchecked.
 */
export async function ensureSteamPrices(
  deps: ServiceDeps,
  appids: number[],
  country: string,
  currency: Currency,
  errors?: SourceErrors,
): Promise<void> {
  const { db } = deps;
  if (!appids.length) return;
  const now = deps.now();
  const { rows: checks } = await db.query<{ appid: number; checked_at: Date; sale_ends_at: Date | null }>(
    "SELECT appid, checked_at, sale_ends_at FROM steam_price_checks WHERE country = $1 AND appid = ANY($2)",
    [country, appids],
  );
  const checked = new Map(checks.map((r) => [r.appid, r]));
  const todo = [...new Set(appids)].filter((id) => {
    const c = checked.get(id);
    return isStale(c?.checked_at, STEAM_PRICES_MAX_AGE, now) || (c?.sale_ends_at != null && c.sale_ends_at <= now);
  });
  if (!todo.length) return;

  let prices;
  try {
    prices = new Map((await deps.steam.getPrices(todo, country)).map((p) => [p.appid, p]));
  } catch (e) {
    console.error("[services] Steam getPrices failed:", e);
    errors?.add("steam");
    return;
  }

  const { rows: latest } = await db.query<{ appid: number; price: number | null }>(
    `SELECT DISTINCT ON (appid) appid, price FROM (
       SELECT appid, ts, price FROM steam_prices WHERE country = $1 AND appid = ANY($2)
       UNION ALL
       SELECT a.appid, e.ts, e.price FROM itad_events e JOIN app_itad a ON a.itad_id = e.itad_id
       WHERE e.country = $1 AND e.shop_id = $3 AND a.appid = ANY($2)
     ) x ORDER BY appid, ts DESC`,
    [country, todo, ITAD_STEAM_SHOP_ID],
  );
  const known = new Map(latest.map((r) => [r.appid, r.price]));
  const changed = todo.filter((id) => {
    if (!prices.has(id)) return false;
    const price = prices.get(id)!.price;
    return known.has(id) ? known.get(id) !== price : price != null;
  });

  if (changed.length) {
    await db.query(
      `INSERT INTO steam_prices (appid, country, ts, price, regular, cut, currency)
       SELECT u.appid, $1, $2, u.price, u.regular, u.cut, $3
       FROM unnest($4::int[], $5::numeric[], $6::numeric[], $7::int[]) AS u(appid, price, regular, cut)
       ON CONFLICT DO NOTHING`,
      [
        country,
        now,
        currency,
        changed,
        changed.map((id) => prices.get(id)!.price),
        changed.map((id) => prices.get(id)!.regular),
        changed.map((id) => {
          const cut = prices.get(id)!.cut;
          return cut == null ? null : Math.round(cut);
        }),
      ],
    );
  }
  await db.query(
    `INSERT INTO steam_price_checks (appid, country, checked_at, observed, sale_ends_at)
     SELECT u.appid, $2, $3, u.observed, u.ends FROM unnest($1::int[], $4::bool[], $5::timestamptz[]) AS u(appid, observed, ends)
     ON CONFLICT (appid, country) DO UPDATE
       SET checked_at = EXCLUDED.checked_at, observed = EXCLUDED.observed, sale_ends_at = EXCLUDED.sale_ends_at`,
    [
      todo,
      country,
      now,
      todo.map((id) => prices.has(id)),
      todo.map((id) => {
        const p = prices.get(id);
        return p?.price != null ? (p.saleEndsAt ?? null) : null;
      }),
    ],
  );
}

/** Our Steam snapshots for an app, shaped as ITAD Steam events so they merge into the Steam series. */
export async function loadSteamPriceEvents(db: Queryable, appid: number, country: string): Promise<ItadPriceEvent[]> {
  const { rows } = await db.query(
    "SELECT ts, price, regular, cut, currency FROM steam_prices WHERE appid = $1 AND country = $2 ORDER BY ts",
    [appid, country],
  );
  return rows.map((r) => ({
    timestamp: (r.ts as Date).toISOString(),
    shopId: ITAD_STEAM_SHOP_ID,
    shopName: "Steam",
    price: r.price,
    regular: r.regular,
    cut: r.cut,
    currency: r.currency,
  }));
}
