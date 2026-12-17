// pnpm check:sources — live smoke test: hit each source once and validate response shape.
import { z } from "zod";
import { config } from "@/config";
import { createItadApi } from "@/sources/itad";
import { createSteamApi } from "@/sources/steam";
import { createAksApi } from "@/sources/aks";

const STEAM_ID = process.env.CHECK_STEAM_ID ?? "76561197960287930";
const ELDEN_RING = { appid: 1245620, aksId: 29109 };

const wishlist = z.union([
  z.literal("private"),
  z.array(z.object({ appid: z.number().int(), priority: z.number(), dateAdded: z.number() })),
]);
const appInfo = z
  .array(z.object({ appid: z.number(), name: z.string().min(1), type: z.enum(["game", "dlc", "other"]), isFree: z.boolean(), isReleased: z.boolean(), releaseDate: z.string().date().nullable(), capsuleUrl: z.string().url().nullable(), headerUrl: z.string().url().nullable() }))
  .min(1);
const itadEvent = z.object({
  timestamp: z.string().datetime({ offset: true }),
  shopId: z.number(),
  shopName: z.string(),
  price: z.number().nullable(),
  regular: z.number().nullable(),
  cut: z.number().nullable(),
  currency: z.string(),
});
const shopPrice = z.object({ shopId: z.number(), shopName: z.string(), price: z.number(), regular: z.number(), cut: z.number(), currency: z.string(), url: z.string() });
const named = z.record(z.object({ id: z.union([z.string(), z.number()]), name: z.string() }));
const aksHistory = z.object({
  aksId: z.number(),
  currency: z.enum(["EUR", "GBP", "USD"]),
  merchants: named,
  editions: named,
  regions: named,
  records: z
    .array(z.object({ merchantId: z.number(), editionId: z.string(), regionId: z.string(), price: z.number(), start: z.string(), end: z.string().nullable() }))
    .min(1),
});
const catalog = z.array(z.object({ id: z.number(), name: z.string() })).min(1000);

let failures = 0;
async function check<T>(name: string, run: () => Promise<T>, schema: z.ZodType, describe: (v: T) => string) {
  try {
    const value = await run();
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new Error(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    console.log(`PASS ${name}: ${describe(value)}`);
  } catch (e) {
    failures++;
    console.error(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const skip = (name: string, why: string) => console.log(`SKIP ${name}: ${why}`);

const steam = createSteamApi({ apiKey: config.steamApiKey });
await check("steam.getWishlist", () => steam.getWishlist(STEAM_ID), wishlist, (w) => (w === "private" ? "private" : `${w.length} items`));
await check("steam.getAppInfo", () => steam.getAppInfo([ELDEN_RING.appid], "GB"), appInfo, (a) => a[0]!.name);
await check(
  "steam.getPrices",
  () => steam.getPrices([ELDEN_RING.appid], "GB"),
  z.array(z.object({ appid: z.number(), price: z.number().positive(), regular: z.number().positive(), cut: z.number().min(0).max(100) })).length(1),
  (p) => `£${p[0]!.price}`,
);

if (config.itadApiKey) {
  const itad = createItadApi({ apiKey: config.itadApiKey });
  let itadId: string | undefined;
  await check("itad.lookupGameIds", async () => (itadId = (await itad.lookupGameIds([ELDEN_RING.appid])).get(ELDEN_RING.appid)), z.string().min(1), (id) => id!);
  if (itadId) {
    const id = itadId;
    await check("itad.getHistory", () => itad.getHistory(id, "GB", new Date("2024-01-01")), z.array(itadEvent).min(1), (e) => `${e.length} events`);
    await check("itad.getCurrentPrices", async () => (await itad.getCurrentPrices([id], "GB")).get(id), z.array(shopPrice).min(1), (p) => `${p!.length} shops`);
    await check("itad.getGameInfo", () => itad.getGameInfo(id), z.object({ releaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), (i) => i.releaseDate!);
  }
} else skip("itad", "ITAD_API_KEY not set");

const aks = createAksApi({ throttleMs: config.aksThrottleMs });
await check("aks.getPriceHistory", () => aks.getPriceHistory(ELDEN_RING.aksId, "EUR"), aksHistory, (h) => `${h.records.length} records, ${Object.keys(h.merchants).length} merchants`);
await check("aks.getCatalog", () => aks.getCatalog(), catalog, (c) => `${c.length} entries`);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All sources OK");
