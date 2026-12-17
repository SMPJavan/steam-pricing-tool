import { z } from "zod";
import { ProfileNotFoundError, SourceError, type SteamApi } from "@/domain/ports";
import type { AppInfo, AppType, SteamPrice, SteamReview, SteamSearchResult } from "@/domain/types";

const API = "https://api.steampowered.com";
const STORE = "https://store.steampowered.com";
const ITEMS_CHUNK = 100; // GetItems is a GET with input_json; ~300 ids hits 414 URI Too Long
const ID64 = /^7656119\d{10}$/;
const VANITY = /^[A-Za-z0-9_-]{2,32}$/;
const PROFILE_URL = /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^/?#]+)/i;

const vanitySchema = z.object({
  response: z.object({ success: z.number(), steamid: z.string().optional() }),
});

const wishlistSchema = z.object({
  response: z.object({
    items: z
      .array(z.object({ appid: z.number(), priority: z.number(), date_added: z.number() }))
      .optional(),
  }),
});

const summariesSchema = z.object({
  response: z.object({
    players: z.array(z.object({ steamid: z.string(), loccountrycode: z.string().optional() })),
  }),
});

const searchSchema = z.object({
  items: z
    .array(
      z.object({
        type: z.string(),
        id: z.number(),
        name: z.string(),
        tiny_image: z.string().optional(),
        price: z.object({ currency: z.string(), initial: z.number(), final: z.number() }).optional(),
      }),
    )
    .default([]),
});

const purchaseOption = z.object({
  packageid: z.number().optional(),
  bundleid: z.number().optional(),
  purchase_option_name: z.string().optional(),
  final_price_in_cents: z.coerce.number(),
  original_price_in_cents: z.coerce.number().optional(),
  discount_pct: z.number().optional(),
  active_discounts: z.array(z.object({ discount_end_date: z.number().optional() })).optional(),
});

const itemsSchema = z.object({
  response: z.object({
    store_items: z
      .array(
        z.object({
          id: z.number(),
          success: z.number(),
          name: z.string().optional(),
          type: z.number().optional(),
          is_free: z.boolean().optional(),
          is_coming_soon: z.boolean().optional(),
          release: z
            .object({
              is_coming_soon: z.boolean().optional(),
              steam_release_date: z.number().optional(),
              is_early_access: z.boolean().optional(),
              release_from_early_access_date: z.number().optional(),
            })
            .optional(),
          assets: z
            .object({
              asset_url_format: z.string().optional(),
              small_capsule: z.string().optional(),
              header: z.string().optional(),
            })
            .optional(),
          purchase_options: z.array(purchaseOption).optional(),
          reviews: z
            .object({
              summary_filtered: z
                .object({
                  review_count: z.number().optional(),
                  percent_positive: z.number().optional(),
                  review_score_label: z.string().optional(),
                })
                .optional(),
            })
            .optional(),
        }),
      )
      .default([]),
  }),
});

/** Review summary across all languages; null when the game has no reviews yet. */
function review(
  s: { review_count?: number; percent_positive?: number; review_score_label?: string } | undefined,
): SteamReview | null {
  if (!s?.review_count || s.percent_positive == null || !s.review_score_label) return null;
  return { label: s.review_score_label, percent: s.percent_positive, count: s.review_count };
}

const ASSET_BASE = "https://shared.steamstatic.com/store_item_assets/";

/** Store asset URL from GetItems' asset_url_format (filenames may be hashed), or null if absent. */
function assetUrl(assets: { asset_url_format?: string } | undefined, file: string | undefined): string | null {
  if (!assets?.asset_url_format || !file) return null;
  return ASSET_BASE + assets.asset_url_format.replace("${FILENAME}", file);
}

const normName = (s: string) => s.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The game's own package among its purchase options (bundles and cut-down editions are often cheaper, and
 * GetItems' best_purchase_option picks them): the package named like the app, else the only package.
 */
function basePackage(name: string, options: z.infer<typeof purchaseOption>[]) {
  const packages = options.filter((o) => o.packageid != null);
  return packages.find((o) => o.purchase_option_name && normName(o.purchase_option_name) === normName(name)) ??
    (packages.length === 1 ? packages[0] : undefined);
}

/** Unix seconds -> YYYY-MM-DD (UTC); null when absent. */
const isoDate = (secs: number | undefined) => (secs ? new Date(secs * 1000).toISOString().slice(0, 10) : null);

// EStoreAppType: 0 = game, 4 = DLC
const appType = (t: number | undefined): AppType => (t === 0 ? "game" : t === 4 ? "dlc" : "other");

export function createSteamApi(cfg: { apiKey: string; fetch?: typeof fetch }): SteamApi {
  const doFetch = cfg.fetch ?? fetch;

  async function get<T>(
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    const url = `${path.startsWith("https://") ? "" : API}${path}?${new URLSearchParams(params)}`;
    let res: Response;
    try {
      res = await doFetch(url);
    } catch (e) {
      throw new SourceError("steam", `${path}: ${(e as Error).message}`);
    }
    if (!res.ok) throw new SourceError("steam", `${path}: HTTP ${res.status}`, res.status);
    const parsed = schema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new SourceError("steam", `${path}: unexpected response: ${parsed.error.message}`);
    return parsed.data;
  }

  /** GetItems in chunks; `dataRequest` picks the optional blocks (prices come with every request). */
  async function getItems(appids: number[], country: string, dataRequest: Record<string, boolean>) {
    const ids = [...new Set(appids)];
    const out: z.infer<typeof itemsSchema>["response"]["store_items"] = [];
    for (let i = 0; i < ids.length; i += ITEMS_CHUNK) {
      const input = {
        ids: ids.slice(i, i + ITEMS_CHUNK).map((appid) => ({ appid })),
        context: { country_code: country.toUpperCase(), language: "english" },
        data_request: dataRequest,
      };
      const { response } = await get("/IStoreBrowseService/GetItems/v1/", { input_json: JSON.stringify(input) }, itemsSchema);
      out.push(...response.store_items);
    }
    return out;
  }

  async function resolveVanity(vanity: string, input: string): Promise<string> {
    if (!cfg.apiKey) throw new SourceError("steam", "STEAM_API_KEY is required to resolve vanity names");
    const { response } = await get(
      "/ISteamUser/ResolveVanityURL/v1/",
      { key: cfg.apiKey, vanityurl: vanity },
      vanitySchema,
    );
    if (response.success !== 1 || !response.steamid) throw new ProfileNotFoundError(input);
    return response.steamid;
  }

  return {
    async resolveSteamId(input) {
      const s = input.trim();
      if (ID64.test(s)) return s;
      const m = PROFILE_URL.exec(s);
      if (m) {
        const [, kind, value] = m as unknown as [string, string, string];
        if (kind.toLowerCase() === "profiles") {
          if (ID64.test(value)) return value;
          throw new ProfileNotFoundError(input);
        }
        return resolveVanity(value, input);
      }
      if (VANITY.test(s)) return resolveVanity(s, input);
      throw new ProfileNotFoundError(input);
    },

    async getWishlist(steamId) {
      const { response } = await get("/IWishlistService/GetWishlist/v1/", { steamid: steamId }, wishlistSchema);
      if (!response.items) return "private";
      return response.items.map((i) => ({ appid: i.appid, priority: i.priority, dateAdded: i.date_added }));
    },

    async getProfileCountry(steamId) {
      if (!cfg.apiKey) return null;
      const { response } = await get(
        "/ISteamUser/GetPlayerSummaries/v2/",
        { key: cfg.apiKey, steamids: steamId },
        summariesSchema,
      );
      return response.players.find((p) => p.steamid === steamId)?.loccountrycode ?? null;
    },

    async getAppInfo(appids, country) {
      const out: AppInfo[] = [];
      for (const item of await getItems(appids, country, { include_release: true, include_assets: true, include_reviews: true })) {
        if (item.success !== 1 || !item.name) continue;
        out.push({
          appid: item.id,
          name: item.name,
          type: appType(item.type),
          isFree: item.is_free === true,
          isReleased: !(item.release?.is_coming_soon ?? item.is_coming_soon ?? false),
          releaseDate: isoDate(item.release?.steam_release_date),
          // Still-in-EA games carry a planned 1.0 date too; only a past graduation makes steam_release_date the 1.0 date.
          leftEarlyAccess: item.release?.release_from_early_access_date != null && !item.release.is_early_access,
          capsuleUrl: assetUrl(item.assets, item.assets?.small_capsule),
          headerUrl: assetUrl(item.assets, item.assets?.header),
          review: review(item.reviews?.summary_filtered),
        });
      }
      return out;
    },

    async searchApps(term, country) {
      const { items } = await get(
        `${STORE}/api/storesearch/`,
        { term, l: "english", cc: country.toUpperCase() },
        searchSchema,
      );
      return items
        .filter((i) => i.type === "app")
        .map(
          (i): SteamSearchResult => ({
            appid: i.id,
            name: i.name,
            imageUrl: i.tiny_image ?? null,
            price: i.price ? i.price.final / 100 : null,
            regular: i.price ? i.price.initial / 100 : null,
            currency: i.price?.currency ?? null,
          }),
        );
    },

    async getPrices(appids, country) {
      const out: SteamPrice[] = [];
      for (const item of await getItems(appids, country, { include_all_purchase_options: true })) {
        if (item.success !== 1 || !item.name) continue;
        const options = item.purchase_options ?? [];
        if (!options.length) {
          out.push({ appid: item.id, price: null, regular: null, cut: null });
          continue;
        }
        const p = basePackage(item.name, options);
        if (!p) continue;
        const regular = p.original_price_in_cents ?? p.final_price_in_cents;
        const price: SteamPrice = { appid: item.id, price: p.final_price_in_cents / 100, regular: regular / 100, cut: p.discount_pct ?? 0 };
        // Stacked discounts: the price changes when the first one ends.
        const ends = (p.active_discounts ?? []).map((d) => d.discount_end_date).filter((d): d is number => !!d);
        if (ends.length) price.saleEndsAt = new Date(Math.min(...ends) * 1000).toISOString();
        out.push(price);
      }
      return out;
    },
  };
}
