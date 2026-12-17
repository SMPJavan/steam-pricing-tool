// Our own Steam price snapshots: fill changes ITAD's Steam log misses, from the first check onwards.
import { batchGet, batchPut, date, type Db, type Item } from "@/db/dynamo";
import { ITAD_STEAM_SHOP_ID, type Currency, type ItadPriceEvent } from "@/domain/types";
import type { ServiceDeps } from "./deps";
import { appKey, asItadEvents, loadItadSteam, loadSnapshots, steamEvents, type SnapshotRecord, type StoredEvent } from "./records";
import { HOUR, isStale, type SourceErrors } from "./util";

export const STEAM_PRICES_MAX_AGE = 6 * HOUR;

/**
 * Check Steam's current price for apps not checked within STEAM_PRICES_MAX_AGE, or whose discount has ended since
 * the last check. A change point is stored only when the price differs from the merged history's latest price
 * (ITAD's Steam events + ours), so the history stays a list of change points. Apps Steam doesn't sell right now
 * get a null price; apps getPrices leaves out (unknown) are only marked checked. Failures leave apps unchecked.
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
  const checked = await loadSnapshots(db, appids, country);
  const todo = [...new Set(appids)].filter((id) => {
    const c = checked.get(id);
    const ends = date(c?.saleEndsAt);
    return isStale(date(c?.checkedAt), STEAM_PRICES_MAX_AGE, now) || (ends != null && ends <= now);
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

  // Latest known price per app: our latest change point or ITAD's latest Steam event, whichever is newer.
  const itadIds = await batchGet<Item & { itadId: string | null }>(db, "app_itad", todo.map(String));
  const itad = await loadItadSteam(db, [...new Set([...itadIds.values()].flatMap((r) => (r.itadId ? [r.itadId] : [])))], country);
  const latest = (id: number): StoredEvent | undefined => {
    const itadId = itadIds.get(String(id))?.itadId;
    return [...(checked.get(id)?.events ?? []), ...(itadId ? steamEvents(itad.get(itadId)) : [])]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .at(-1);
  };

  const ts = now.toISOString();
  await batchPut(
    db,
    "steam_prices",
    todo.map((id): SnapshotRecord => {
      const prev = checked.get(id);
      const events = [...(prev?.events ?? [])];
      const p = prices.get(id);
      if (p) {
        const known = latest(id);
        if (known ? known[1] !== p.price : p.price != null) {
          events.push([ts, p.price, p.regular, p.cut == null ? null : Math.round(p.cut)]);
        }
      }
      return {
        pk: appKey(id, country),
        checkedAt: ts,
        observed: !!p,
        saleEndsAt: p?.price != null ? (p.saleEndsAt ?? null) : null,
        currency,
        events,
      };
    }),
  );
}

/** Our Steam snapshots for an app, shaped as ITAD Steam events so they merge into the Steam series. */
export async function loadSteamPriceEvents(db: Db, appid: number, country: string): Promise<ItadPriceEvent[]> {
  const r = (await loadSnapshots(db, [appid], country)).get(appid);
  return r ? asItadEvents(r.events, { id: ITAD_STEAM_SHOP_ID, name: "Steam" }, r.currency) : [];
}
