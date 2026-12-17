import { z } from "zod";
import { SourceError, type ItadApi } from "@/domain/ports";
import { resolveRegion } from "@/domain/regions";
import { ITAD_STEAM_SHOP_ID, type ItadShopPrice } from "@/domain/types";

const API = "https://api.isthereanydeal.com";
const CHUNK = 200;
const MAX_RETRIES = 3;
/** Longest Retry-After a high-priority (user-facing) request will wait before failing. */
const MAX_WAIT_MS = 60_000;
const DEFAULT_MIN_INTERVAL_MS = 400;
const FULL_HISTORY_SINCE = new Date("2010-01-01T00:00:00Z");

const price = z.object({ amount: z.number(), amountInt: z.number(), currency: z.string() });
const shop = z.object({ id: z.number(), name: z.string() });

const lookupSchema = z.record(z.string().nullable());

const historySchema = z.array(
  z.object({
    timestamp: z.string(),
    shop,
    deal: z.object({ price, regular: price, cut: z.number() }).nullable(),
  }),
);

const pricesSchema = z.array(
  z.object({
    id: z.string(),
    deals: z.array(z.object({ shop, price, regular: price, cut: z.number(), url: z.string() })),
  }),
);

const infoSchema = z.object({ releaseDate: z.string().nullish() });

const errorSchema = z.object({ reason_phrase: z.string() });

const chunks = <T>(xs: T[]): T[][] =>
  Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

function retryAfterMs(header: string | null, attempt: number): number {
  const fallback = 1000 * 2 ** attempt;
  if (!header) return fallback;
  const secs = Number(header);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - Date.now();
  return Math.max(Number.isFinite(ms) ? ms : fallback, 0);
}

export type ItadPriority = "high" | "low";

/**
 * All requests share one limiter: at least `minIntervalMs` apart, high priority first, and a
 * 429 pauses everything for the full Retry-After. High-priority requests fail fast (SourceError 429)
 * when the pause is longer than MAX_WAIT_MS; low-priority (background) ones wait it out.
 * `sleep` is optional and only meant for tests: it replaces real waits.
 */
export function createItadApi(cfg: {
  apiKey: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
}): ItadApi {
  const doFetch = cfg.fetch ?? fetch;
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const minIntervalMs = cfg.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;

  const queues: Record<ItadPriority, (() => void)[]> = { high: [], low: [] };
  let nextAt = 0;
  let cooldownUntil = 0;
  let pumping = false;

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queues.high.length || queues.low.length) {
        // Wait first, then pick: a high-priority request arriving during the wait goes next.
        const wait = Math.max(nextAt, cooldownUntil) - Date.now();
        if (wait > 0) await sleep(wait);
        const next = (queues.high.shift() ?? queues.low.shift())!;
        nextAt = Date.now() + minIntervalMs;
        next();
      }
    } finally {
      pumping = false;
    }
  }

  function acquire(priority: ItadPriority): Promise<void> {
    const p = new Promise<void>((resolve) => queues[priority].push(resolve));
    void pump();
    return p;
  }

  async function request<T>(
    path: string,
    params: Record<string, string>,
    body: unknown,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    priority: ItadPriority = "high",
  ): Promise<T> {
    const url = `${API}${path}?${new URLSearchParams({ ...params, key: cfg.apiKey })}`;
    const init: RequestInit =
      body === undefined
        ? { method: "GET" }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };

    for (let attempt = 0; ; attempt++) {
      const pause = cooldownUntil - Date.now();
      if (priority === "high" && pause > MAX_WAIT_MS) {
        throw new SourceError("itad", `${path}: rate limited for ${Math.ceil(pause / 1000)}s`, 429);
      }
      await acquire(priority);
      let res: Response;
      try {
        res = await doFetch(url, init);
      } catch (e) {
        throw new SourceError("itad", `${path}: ${(e as Error).message}`);
      }
      if (res.status === 429 && attempt < MAX_RETRIES) {
        const ms = retryAfterMs(res.headers.get("retry-after"), attempt);
        cooldownUntil = Math.max(cooldownUntil, Date.now() + ms);
        if (priority === "high" && ms > MAX_WAIT_MS) {
          throw new SourceError("itad", `${path}: rate limited for ${Math.ceil(ms / 1000)}s`, 429);
        }
        continue;
      }
      const data: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        const reason = errorSchema.safeParse(data);
        const msg = reason.success ? reason.data.reason_phrase : `HTTP ${res.status}`;
        throw new SourceError("itad", `${path}: ${msg}`, res.status);
      }
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new SourceError("itad", `${path}: unexpected response: ${parsed.error.message}`);
      return parsed.data;
    }
  }

  return {
    async lookupGameIds(appids) {
      const out = new Map<number, string>();
      for (const chunk of chunks([...new Set(appids)])) {
        const data = await request(
          `/lookup/id/shop/${ITAD_STEAM_SHOP_ID}/v1`,
          {},
          chunk.map((id) => `app/${id}`),
          lookupSchema,
        );
        for (const [key, id] of Object.entries(data)) {
          const appid = Number(key.replace(/^app\//, ""));
          if (id && Number.isInteger(appid)) out.set(appid, id);
        }
      }
      return out;
    },

    async getHistory(itadId, country, since = FULL_HISTORY_SINCE, opts) {
      const data = await request(
        "/games/history/v2",
        { id: itadId, country: country.toUpperCase(), since: since.toISOString().replace(/\.\d{3}Z$/, "Z") },
        undefined,
        historySchema,
        opts?.priority,
      );
      // deal === null = delisted at that shop: carry the shop's last known currency, else any currency in the
      // response (ITAD prices in the country's currency), else the country's default.
      const fallback = () =>
        data.find((e) => e.deal)?.deal?.price.currency ?? resolveRegion(country.toUpperCase()).currency;
      const lastCurrency = new Map<number, string>();
      const currencies = new Map<(typeof data)[number], string>();
      for (const e of [...data].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
        const currency = e.deal?.price.currency ?? lastCurrency.get(e.shop.id) ?? fallback();
        lastCurrency.set(e.shop.id, currency);
        currencies.set(e, currency);
      }
      return data.map((e) => ({
        timestamp: e.timestamp,
        shopId: e.shop.id,
        shopName: e.shop.name,
        price: e.deal?.price.amount ?? null,
        regular: e.deal?.regular.amount ?? null,
        cut: e.deal?.cut ?? null,
        currency: currencies.get(e)!,
      }));
    },

    async getCurrentPrices(itadIds, country) {
      const out = new Map<string, ItadShopPrice[]>();
      for (const chunk of chunks([...new Set(itadIds)])) {
        const data = await request("/games/prices/v3", { country: country.toUpperCase() }, chunk, pricesSchema);
        for (const game of data) {
          out.set(
            game.id,
            game.deals.map((d) => ({
              shopId: d.shop.id,
              shopName: d.shop.name,
              price: d.price.amount,
              regular: d.regular.amount,
              cut: d.cut,
              currency: d.price.currency,
              url: d.url,
            })),
          );
        }
      }
      return out;
    },

    async getGameInfo(itadId, opts) {
      const data = await request("/games/info/v2", { id: itadId }, undefined, infoSchema, opts?.priority);
      const date = data.releaseDate?.slice(0, 10);
      return { releaseDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null };
    },
  };
}
