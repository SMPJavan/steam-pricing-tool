// AllKeyShop: catalog + price history (undocumented endpoints, throttled).
import { z } from "zod";
import { SourceError, type AksApi } from "@/domain/ports";
import type { AksCatalogEntry, AksHistory, AksRecord, Currency } from "@/domain/types";

const BASE = "https://www.allkeyshop.com";
export const CATALOG_URL = `${BASE}/api/v2/vaks.php?action=gameNames&currency=eur`;
// Currency must be uppercase: lowercase returns {"error":"400-2"}.
export const historyUrl = (aksId: number, currency: Currency) =>
  `${BASE}/api/price_history_api.php?normalised_name=${aksId}&currency=${currency}&database=allkeyshop.com&v2=1`;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * A stream's newest record without last_price is the shop's current offer. Loaded's prices can sit unchanged
 * for 50+ days, so anything newer than this window counts as still listed; older is treated as delisted.
 */
export const OPEN_WINDOW_MS = 120 * 86_400_000;

const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);
const id = z.union([z.string(), z.number()]).transform(String);

const catalogSchema = z.object({
  games: z.array(z.object({ id: z.number().int(), name: z.string() })),
});

const recordSchema = z.object({
  merchant_id: z.number().int(),
  edition: id,
  region: id,
  last_price: num.nullish(),
  min_discount_price: num.nullish(),
  start: z.string(),
  end: z.string().nullish(),
});

// Maps can contain null entries (e.g. editions.preorder: null); drop them. A game with no offers at all
// comes back with every map as [] (PHP's empty array), which means an empty map.
const namedEntry = z.object({ id, name: z.string() });
const named = z.union([
  z.array(z.unknown()).length(0).transform((): Record<string, z.infer<typeof namedEntry>> => ({})),
  z
    .record(namedEntry.nullable())
    .transform((m) => Object.fromEntries(Object.entries(m).filter((e): e is [string, NonNullable<(typeof e)[1]>] => e[1] != null))),
]);
const historySchema = z.object({
  history: z.array(z.unknown()),
  merchants: named,
  editions: named,
  regions: named,
});

type RawRecord = z.infer<typeof recordSchema>;

/** "2026-12-14 00:48:27" (UTC) -> "2026-12-14T00:48:27.000Z". */
export function aksTimeToIso(s: string): string {
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s) ? s.replace(" ", "T") + "Z" : s);
  if (Number.isNaN(d.getTime())) throw new SourceError("aks", `bad timestamp: ${s}`);
  return d.toISOString();
}

export function parseCatalog(json: unknown): AksCatalogEntry[] {
  const r = catalogSchema.safeParse(json);
  if (!r.success) throw new SourceError("aks", `catalog shape changed: ${r.error.message.slice(0, 300)}`);
  const seen = new Set<number>();
  const out: AksCatalogEntry[] = [];
  for (const g of r.data.games) {
    const name = decodeEntities(g.name).trim();
    if (!name || seen.has(g.id)) continue;
    seen.add(g.id);
    out.push({ id: g.id, name });
  }
  return out;
}

export function parseHistory(aksId: number, currency: Currency, json: unknown): AksHistory {
  if (json && typeof json === "object" && "error" in json) {
    throw new SourceError("aks", `history error for ${aksId}: ${JSON.stringify((json as { error: unknown }).error)}`);
  }
  const r = historySchema.safeParse(json);
  if (!r.success) throw new SourceError("aks", `history shape changed: ${r.error.message.slice(0, 300)}`);

  const raw: RawRecord[] = [];
  for (const item of r.data.history) {
    if (item === false || item === null) continue; // AKS appends a trailing `false`
    const rec = recordSchema.safeParse(item);
    if (!rec.success) throw new SourceError("aks", `history record shape changed: ${rec.error.message.slice(0, 300)}`);
    raw.push(rec.data);
  }

  const records: (AksRecord & { _open: boolean })[] = [];
  for (const x of raw) {
    const price = x.last_price ?? x.min_discount_price;
    if (price == null || !(price > 0)) continue;
    const start = aksTimeToIso(x.start);
    records.push({
      merchantId: x.merchant_id,
      editionId: x.edition,
      regionId: x.region,
      price: Math.round(price * 100) / 100,
      start,
      end: x.end ? aksTimeToIso(x.end) : null,
      _open: x.last_price == null,
    });
  }
  records.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  // AKS has no explicit "open" marker: the newest record of a stream lacks last_price. Treat it as open
  // (end = null) only if it is recent relative to the newest timestamp in the response.
  const newest = Math.max(...records.map((x) => Date.parse(x.end ?? x.start)));
  const last = new Map<string, (typeof records)[number]>();
  for (const x of records) last.set(`${x.merchantId}|${x.editionId}|${x.regionId}`, x);
  for (const x of last.values()) {
    if (x._open && newest - Date.parse(x.end ?? x.start) <= OPEN_WINDOW_MS) x.end = null;
  }

  const strip = <T extends { id: string; name: string }>(m: Record<string, T>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { id: v.id, name: v.name.replace(/\uFEFF/g, "").trim() }]));

  return {
    aksId,
    currency,
    merchants: Object.fromEntries(
      Object.entries(r.data.merchants).map(([k, v]) => [k, { id: Number(v.id), name: v.name.trim() }]),
    ),
    editions: strip(r.data.editions),
    regions: strip(r.data.regions),
    records: records.map(({ _open, ...rec }) => rec),
  };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

/** Serialises calls so that request starts are at least `ms` apart. */
export function createThrottle(ms: number, now = () => Date.now(), sleep = (t: number) => new Promise<void>((r) => setTimeout(r, t))) {
  let chain: Promise<void> = Promise.resolve();
  let lastStart = -Infinity;
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const slot = chain.then(async () => {
      const wait = lastStart + ms - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
    });
    chain = slot.catch(() => {});
    return slot.then(fn);
  };
}

export function createAksApi(cfg: { throttleMs: number; fetch?: typeof fetch }): AksApi {
  const doFetch = cfg.fetch ?? fetch;
  const throttle = createThrottle(cfg.throttleMs);

  const getJson = (url: string) =>
    throttle(async () => {
      let res: Response;
      try {
        res = await doFetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
      } catch (e) {
        throw new SourceError("aks", `request failed: ${(e as Error).message}`);
      }
      if (!res.ok) throw new SourceError("aks", `HTTP ${res.status} for ${url}`, res.status);
      try {
        return (await res.json()) as unknown;
      } catch {
        throw new SourceError("aks", `invalid JSON from ${url}`, res.status);
      }
    });

  return {
    async getCatalog() {
      return parseCatalog(await getJson(CATALOG_URL));
    },
    async getPriceHistory(aksId, currency) {
      return parseHistory(aksId, currency, await getJson(historyUrl(aksId, currency)));
    },
  };
}
