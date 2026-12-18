import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { batchDelete, batchPut, scanAll, updateItem } from "@/db/dynamo";
import { createTestDb, resetDb, type TestDb } from "@/db/testing";
import type { AksApi, ItadApi, SteamApi } from "@/domain/ports";
import type { AksHistory, AppInfo, ItadShopPrice, WishlistItem } from "@/domain/types";
import { saveAksHistory, handleAksCatalogRefresh } from "@/jobs/handlers";
import type { OverviewResponse } from "./types";

// Simple stand-ins for the domain functions so these tests only exercise the data layer.
vi.mock("@/domain/matching", () => ({
  buildCatalogIndex: (entries: { id: number; name: string }[]) => ({ entries }),
  matchGame: (name: string, index: { entries: { id: number; name: string }[] }) => {
    const e = index.entries.find((x) => x.name.toLowerCase() === name.toLowerCase());
    return e ? { aksId: e.id, aksName: e.name, confidence: "exact", score: 1 } : null;
  },
  searchCatalog: (index: { entries: { id: number; name: string }[] }, q: string, limit = 20) =>
    index.entries.filter((e) => e.name.toLowerCase().includes(q.toLowerCase())).slice(0, limit),
}));
vi.mock("@/domain/regions", () => ({
  compatibleKeyRegionIds: (_r: unknown, regions: Record<string, { id: string; name: string }>) =>
    new Set(Object.values(regions).filter((x) => !x.name.includes("RU")).map((x) => x.id)),
}));
vi.mock("@/domain/series", async (importOriginal) => ({
  // Low arithmetic is real (unit-tested in series.test.ts); only the series builders are stand-ins.
  cents: (await importOriginal<typeof import("@/domain/series")>()).cents,
  previousLow: (await importOriginal<typeof import("@/domain/series")>()).previousLow,
  seriesLowFlags: (await importOriginal<typeof import("@/domain/series")>()).seriesLowFlags,
  lastPeriodAt: (await importOriginal<typeof import("@/domain/series")>()).lastPeriodAt,
  buildResellerSeries: (h: AksHistory, o: { merchantId: number; editionIds: Set<string>; compatibleRegionIds: Set<string>; label: string }) => {
    const recs = h.records
      .filter((r) => r.merchantId === o.merchantId && o.editionIds.has(r.editionId) && o.compatibleRegionIds.has(r.regionId))
      .sort((a, b) => a.start.localeCompare(b.start));
    const events = recs.map((r) => ({ t: r.start, price: r.price }));
    const low = events.reduce<{ t: string; price: number } | null>((m, e) => (!m || e.price < m.price ? e : m), null);
    return { id: `aks:${o.merchantId}`, label: o.label, kind: "reseller", defaultVisible: true, currency: h.currency, events, low };
  },
  historicalLow: (events: { t: string; price: number | null }[]) =>
    events.reduce<{ t: string; price: number } | null>(
      (m, e) => (e.price != null && (!m || e.price < m.price) ? { t: e.t, price: e.price } : m),
      null,
    ),
  priceAt: (events: { t: string; price: number | null }[], at: Date) =>
    events.filter((e) => new Date(e.t) <= at).at(-1)?.price ?? null,
  itadEventsToSeries: (events: { shopId: number }[]) =>
    [...new Set(events.map((e) => e.shopId))].map((id) => ({ id: `itad:${id}`, events: [] })),
}));

const { setServiceDeps } = await import("./deps");
const svc = await import("./index");
const { flushBackground } = await import("./background");
const { clearCatalogCache } = await import("./matching");

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const GB = { country: "GB", currency: "GBP" } as const;
const SID = "76561198000000001";
let now: Date;
let wishlist: WishlistItem[] | "private";
const apps: Record<number, AppInfo> = {
  10: {
    appid: 10,
    name: "Elden Ring",
    type: "game",
    isFree: false,
    isReleased: true,
    releaseDate: null,
    leftEarlyAccess: false,
    capsuleUrl: "https://cdn.test/10/abc/capsule.jpg",
    headerUrl: "https://cdn.test/10/abc/header.jpg",
    review: { label: "Very Positive", percent: 93, count: 843490 },
  },
  20: { appid: 20, name: "Dota 2", type: "game", isFree: true, isReleased: true, releaseDate: null, leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
  30: { appid: 30, name: "Future Game", type: "game", isFree: false, isReleased: false, releaseDate: null, leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
  40: { appid: 40, name: "Obscure Thing", type: "game", isFree: false, isReleased: true, releaseDate: null, leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
};
const steamPrice = (price: number, regular: number, cut: number): ItadShopPrice => ({
  shopId: 61, shopName: "Steam", price, regular, cut, currency: "GBP", url: "https://store.steampowered.com",
});

let steam: SteamApi;
let itad: ItadApi;
let aks: AksApi;

function aksHistory(aksId: number): AksHistory {
  return {
    aksId,
    currency: "GBP",
    merchants: { "9": { id: 9, name: "Loaded" } },
    editions: { "1": { id: "1", name: "Standard" }, "2": { id: "2", name: "Deluxe" } },
    regions: { "1": { id: "1", name: "Steam Global" }, "2": { id: "2", name: "Steam RU" } },
    records: [
      { merchantId: 9, editionId: "1", regionId: "1", price: 30, start: "2026-03-07T00:00:00Z", end: "2026-06-01T00:00:00Z" },
      { merchantId: 9, editionId: "1", regionId: "1", price: 25, start: "2026-06-01T00:00:00Z", end: null },
      { merchantId: 9, editionId: "1", regionId: "2", price: 5, start: "2026-06-01T00:00:00Z", end: null }, // incompatible
      { merchantId: 9, editionId: "2", regionId: "1", price: 45, start: "2026-06-01T00:00:00Z", end: null },
      { merchantId: 7, editionId: "1", regionId: "1", price: 1, start: "2026-06-01T00:00:00Z", end: null }, // other shop
    ],
  };
}

beforeEach(async () => {
  await resetDb(t.db);
  clearCatalogCache();
  now = new Date("2026-12-15T12:00:00Z");
  wishlist = [
    { appid: 10, priority: 1, dateAdded: 1_700_000_000 },
    { appid: 20, priority: 2, dateAdded: 1_700_000_000 },
    { appid: 30, priority: 3, dateAdded: 1_700_000_000 },
    { appid: 40, priority: 4, dateAdded: 1_700_000_000 },
  ];
  steam = {
    resolveSteamId: vi.fn(async () => SID),
    getWishlist: vi.fn(async () => wishlist),
    getProfileCountry: vi.fn(async () => "GB"),
    getAppInfo: vi.fn(async (ids: number[]) => ids.flatMap((id) => (apps[id] ? [apps[id]!] : []))),
    // Matches ITAD's current Steam price for app 10.
    getPrices: vi.fn(async (ids: number[]) => (ids.includes(10) ? [{ appid: 10, price: 40, regular: 50, cut: 20 }] : [])),
    searchApps: vi.fn(async (term: string) => [
      { appid: 99, name: `Result for ${term}`, imageUrl: null, price: 9.99, regular: 9.99, currency: "GBP" },
    ]),
  };
  itad = {
    lookupGameIds: vi.fn(async (ids: number[]) => new Map(ids.filter((id) => id !== 40).map((id) => [id, `itad-${id}`]))),
    getHistory: vi.fn(async (id: string) =>
      id === "itad-10"
        ? [
            { timestamp: "2025-01-01T00:00:00Z", shopId: 61, shopName: "Steam", price: 20, regular: 50, cut: 60, currency: "GBP" },
            { timestamp: "2025-02-01T00:00:00Z", shopId: 61, shopName: "Steam", price: 50, regular: 50, cut: 0, currency: "GBP" },
            { timestamp: "2025-02-01T00:00:00Z", shopId: 35, shopName: "GOG", price: null, regular: null, cut: null, currency: "GBP" },
          ]
        : [],
    ),
    getCurrentPrices: vi.fn(async (ids: string[]) =>
      new Map(ids.filter((id) => id === "itad-10").map((id) => [id, [steamPrice(40, 50, 20)]])),
    ),
    getGameInfo: vi.fn(async () => ({ releaseDate: null })),
  };
  aks = {
    getCatalog: vi.fn(async () => [
      { id: 100, name: "Elden Ring" },
      { id: 300, name: "Future Game" },
      { id: 999, name: "Obscure Thing Remastered" },
    ]),
    getPriceHistory: vi.fn(async (id: number) => aksHistory(id)),
  };
  setServiceDeps({ db: t.db, steam, itad, now: () => now });
});

const loadCatalog = () => handleAksCatalogRefresh({ db: t.db, aks });
const pendingJobs = async () =>
  (await scanAll<{ pk: string; kind: string; key: string; priority: number; status: string; createdAt: string }>(t.db, "jobs"))
    .filter((j) => j.status === "pending")
    .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.pk.localeCompare(b.pk))
    .map(({ kind, key, priority }) => ({ kind, key, priority }));
const row = (ov: OverviewResponse, appid: number) => ov.rows.find((r) => r.appid === appid)!;

describe("getOverview", () => {
  it("returns private status without rows", async () => {
    wishlist = "private";
    const ov = await svc.getOverview(SID, GB);
    expect(ov).toMatchObject({ status: "private", rows: [], progress: { done: 0, total: 0 } });
  });

  it("enqueues a catalog refresh when the catalog is empty and marks rows pending", async () => {
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 10).resellerStatus).toBe("pending");
    expect(row(ov, 20).resellerStatus).toBe("skipped");
    expect(await pendingJobs()).toEqual([{ kind: "aks_catalog_refresh", key: "catalog", priority: -100 }]);
  });

  it("assembles rows from ITAD + AKS caches and enqueues AKS jobs by wishlist priority", async () => {
    await loadCatalog();
    const first = await svc.getOverview(SID, GB);
    expect(first.progress).toEqual({ done: 0, total: 2 });
    expect(await pendingJobs()).toEqual([
      { kind: "aks_history", key: "100:GBP", priority: 1 },
      { kind: "aks_history", key: "300:GBP", priority: 3 },
    ]);

    await saveAksHistory(t.db, aksHistory(100), now);
    const ov = await svc.getOverview(SID, GB);
    expect(ov.status).toBe("ok");
    expect(ov.progress).toEqual({ done: 1, total: 2 });

    expect(row(ov, 10)).toEqual({
      appid: 10,
      name: "Elden Ring",
      imageUrl: "https://cdn.test/10/abc/capsule.jpg",
      priority: 1,
      state: "priced",
      review: { label: "Very Positive", percent: 93, count: 843490 },
      steam: {
        current: 40, regular: 50, cut: 20, low: 20, low2y: 20, atLow: false, matchesLow: false, at2yLow: false,
        historyFrom: "2025-01-01T00:00:00.000Z", currentSince: "2026-12-15T12:00:00.000Z", currentUntil: null, historyPartial: false,
      },
      reseller: { current: 25, shopName: "Loaded", low: 25, atLow: true, matchesLow: false, at2yLow: true }, // was 30
      savingPct: 37.5,
      match: { aksId: 100, aksName: "Elden Ring", confidence: "exact", score: 1 },
      resellerStatus: "ready",
      links: { steam: "https://store.steampowered.com/app/10", steamdb: "https://steamdb.info/app/10/" },
    });
    expect(row(ov, 20)).toMatchObject({ state: "free", resellerStatus: "skipped", reseller: null });
    expect(row(ov, 30)).toMatchObject({ state: "unreleased", resellerStatus: "pending" });
    expect(row(ov, 40)).toMatchObject({ state: "no_data", resellerStatus: "unmatched", steam: null, match: null });
    expect(ov.sourceErrors).toEqual([]);
  });

  it("hides removed items but keeps them tracked", async () => {
    await svc.getOverview(SID, GB);
    wishlist = [{ appid: 10, priority: 1, dateAdded: 1 }];
    const ov = await svc.getOverview(SID, GB, { refresh: true });
    expect(ov.rows.map((r) => r.appid)).toEqual([10]);
    const [stored] = await scanAll<{ pk: string; items: { appid: number; removedAt: string | null }[] }>(t.db, "wishlists");
    expect(stored!.items.filter((i) => i.removedAt).map((i) => i.appid).sort()).toEqual([20, 30, 40]);
  });

  it("serves a fresh wishlist from cache and refreshes in background when older than 6h", async () => {
    await svc.getOverview(SID, GB);
    expect(steam.getWishlist).toHaveBeenCalledTimes(1);
    now = new Date(now.getTime() + 5 * 3_600_000);
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(steam.getWishlist).toHaveBeenCalledTimes(1);

    now = new Date(now.getTime() + 2 * 3_600_000);
    wishlist = [{ appid: 10, priority: 1, dateAdded: 1 }];
    const stale = await svc.getOverview(SID, GB);
    expect(stale.rows).toHaveLength(4); // served from cache
    await flushBackground();
    expect(steam.getWishlist).toHaveBeenCalledTimes(2);
    expect((await svc.getOverview(SID, GB)).rows).toHaveLength(1);
  });

  it("caches ITAD prices for 12h, then fetches history incrementally", async () => {
    await svc.getOverview(SID, GB);
    await svc.getOverview(SID, GB);
    expect(itad.getCurrentPrices).toHaveBeenCalledTimes(1);
    expect(itad.getHistory).toHaveBeenCalledTimes(3); // itad-10, -20, -30
    expect(itad.lookupGameIds).toHaveBeenCalledTimes(1);
    expect(vi.mocked(itad.getHistory).mock.calls[0]![2]!.getUTCFullYear()).toBe(2000);

    now = new Date(now.getTime() + 13 * 3_600_000);
    await svc.getOverview(SID, GB);
    expect(itad.getCurrentPrices).toHaveBeenCalledTimes(2);
    const since = vi.mocked(itad.getHistory).mock.calls[3]![2]!;
    expect(since.toISOString()).toBe("2026-12-14T12:00:00.000Z");
  });

  it("does not re-enqueue AKS jobs for fresh data; does after 24h; skips recently failed", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, aksHistory(100), now);
    await saveAksHistory(t.db, aksHistory(300), now);
    await svc.getOverview(SID, GB);
    expect(await pendingJobs()).toEqual([]);

    now = new Date(now.getTime() + 25 * 3_600_000);
    await svc.getOverview(SID, GB);
    expect((await pendingJobs()).map((j) => j.key)).toEqual(["100:GBP", "300:GBP"]);

    // A permanently failed job without data -> "error", not retried within 24h.
    await batchDelete(t.db, "aks", ["300#GBP"]);
    await updateItem(t.db, "jobs", "aks_history#300:GBP", { status: "failed", updatedAt: now.toISOString() });
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 30).resellerStatus).toBe("error");
    expect(ov.sourceErrors).toEqual(["aks"]);
    expect((await pendingJobs()).map((j) => j.key)).toEqual(["100:GBP"]);
    expect(ov.progress).toEqual({ done: 2, total: 2 });
  });

  it("flags ITAD as a source error and serves cached prices when ITAD throws", async () => {
    await svc.getOverview(SID, GB);
    now = new Date(now.getTime() + 13 * 3_600_000); // ITAD cache stale -> refetch
    const down = async () => {
      throw new Error("ITAD down");
    };
    vi.mocked(itad.getCurrentPrices).mockImplementation(down);
    vi.mocked(itad.getHistory).mockImplementation(down);
    const ov = await svc.getOverview(SID, GB);
    expect(ov.sourceErrors).toEqual(["itad"]);
    expect(row(ov, 10)).toMatchObject({ state: "priced", steam: { current: 40, low: 20 } });
  });

  it("serves the cached wishlist flagged stale when an explicit refresh fails", async () => {
    await svc.getOverview(SID, GB);
    vi.mocked(steam.getWishlist).mockRejectedValue(new Error("Steam down"));
    const ov = await svc.getOverview(SID, GB, { refresh: true });
    expect(ov.status).toBe("ok");
    expect(ov.sourceErrors).toEqual(["steam"]);
    expect(ov.rows).toHaveLength(4);
  });

  it("still throws when the wishlist was never fetched and Steam fails", async () => {
    vi.mocked(steam.getWishlist).mockRejectedValue(new Error("Steam down"));
    await expect(svc.getOverview(SID, GB)).rejects.toThrow("Steam down");
  });

  it("falls back to the legacy capsule URL and fetches images for pre-migration rows once", async () => {
    // Rows cached before images were stored; 50 is no longer returned by Steam.
    const legacy = (appid: number, name: string, isFree: boolean, isReleased: boolean) =>
      ({ pk: String(appid), appid, name, type: "game", isFree, isReleased, updatedAt: now.toISOString() });
    await batchPut(t.db, "apps", [
      legacy(10, "Elden Ring", false, true),
      legacy(20, "Dota 2", true, true),
      legacy(30, "Future Game", false, false),
      legacy(40, "Obscure Thing", false, true),
      legacy(50, "Delisted", false, true),
    ]);
    wishlist = [...(wishlist as WishlistItem[]), { appid: 50, priority: 5, dateAdded: 1_700_000_000 }];
    const ov = await svc.getOverview(SID, GB);
    expect(steam.getAppInfo).toHaveBeenCalledTimes(1);
    expect(vi.mocked(steam.getAppInfo).mock.calls[0]![0]).toEqual([10, 20, 30, 40, 50]);
    expect(row(ov, 10).imageUrl).toBe("https://cdn.test/10/abc/capsule.jpg");
    expect(row(ov, 20).imageUrl).toBe("https://shared.steamstatic.com/store_item_assets/steam/apps/20/capsule_231x87.jpg");
    expect(row(ov, 50).imageUrl).toBe("https://shared.steamstatic.com/store_item_assets/steam/apps/50/capsule_231x87.jpg");

    await svc.getOverview(SID, GB);
    expect(steam.getAppInfo).toHaveBeenCalledTimes(1); // apps without assets are not refetched
  });

  it("works without ITAD (no key)", async () => {
    setServiceDeps({ db: t.db, steam, itad: null, now: () => now });
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 10)).toMatchObject({ steam: null, state: "no_data" });
  });
});

describe("matching precedence", () => {
  it("manual override beats auto match, survives recompute, and can be cleared", async () => {
    await loadCatalog();
    await svc.getOverview(SID, GB);
    await svc.setManualMatch(40, 999);
    expect(await pendingJobs()).toContainEqual({ kind: "aks_history", key: "999:GBP", priority: -10 });

    await updateItem(t.db, "meta", "catalog", { refreshedAt: new Date(Date.now() + 3_600_000).toISOString() }); // force auto re-run
    clearCatalogCache();
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 40).match).toEqual({ aksId: 999, aksName: "Obscure Thing Remastered", confidence: "manual", score: 1 });

    await svc.setManualMatch(10, 999);
    expect(row(await svc.getOverview(SID, GB), 10).match?.confidence).toBe("manual");
    await svc.setManualMatch(10, null);
    expect(row(await svc.getOverview(SID, GB), 10).match).toMatchObject({ aksId: 100, confidence: "exact" });
  });

  it("searchAksCatalog searches the cached catalog", async () => {
    expect(await svc.searchAksCatalog("elden")).toEqual([]);
    await loadCatalog();
    expect(await svc.searchAksCatalog("elden")).toEqual([{ id: 100, name: "Elden Ring" }]);
  });
});

describe("getGameDetail", () => {
  it("combines ITAD and Loaded series with edition selection", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, aksHistory(100), now);
    const d = await svc.getGameDetail(10, GB);
    expect(d.series.map((s) => s.id)).toEqual(["itad:61", "itad:35", "aks:9"]);
    expect(d.editions).toEqual([
      { id: "1", name: "Standard" },
      { id: "2", name: "Deluxe" },
    ]);
    expect(d.selectedEditionId).toBe("1");
    expect(d.series.at(-1)!.events.map((e) => e.price)).toEqual([30, 25]);
    expect(d.links.aks).toContain("Elden%20Ring");
    expect(d.state).toBe("priced");
    expect(d.imageUrl).toBe("https://cdn.test/10/abc/header.jpg");
    expect(d.sourceErrors).toEqual([]);

    const deluxe = await svc.getGameDetail(10, GB, "2");
    expect(deluxe.selectedEditionId).toBe("2");
    expect(deluxe.series.at(-1)!.events.map((e) => e.price)).toEqual([45]);
    expect((await svc.getGameDetail(10, GB, "nope")).selectedEditionId).toBe("1");
  });

  it("enqueues AKS data at high priority when missing", async () => {
    await loadCatalog();
    const d = await svc.getGameDetail(10, GB);
    expect(d.series.map((s) => s.id)).toEqual(["itad:61", "itad:35"]);
    expect(d.match?.aksId).toBe(100);
    expect(await pendingJobs()).toEqual([{ kind: "aks_history", key: "100:GBP", priority: -10 }]);
  });
});

describe("partial ITAD Steam history", () => {
  /** Elden Ring released long before ITAD's Steam log (starts 2025-01-01) + AKS official "Steam" merchant records. */
  function partialSetup() {
    vi.mocked(steam.getAppInfo).mockImplementation(async (ids: number[]) =>
      ids.flatMap((id) => (apps[id] ? [id === 10 ? { ...apps[id]!, releaseDate: "2020-01-01" } : apps[id]!] : [])),
    );
    const h = aksHistory(100);
    return {
      ...h,
      merchants: { ...h.merchants, "1": { id: 1, name: "Steam" } },
      editions: { ...h.editions, "5": { id: "5", name: "Early Access" } },
      records: [
        ...h.records,
        { merchantId: 1, editionId: "1", regionId: "1", price: 15, start: "2021-01-01T00:00:00Z", end: "2021-12-31T00:00:00Z" },
        { merchantId: 1, editionId: "5", regionId: "1", price: 12, start: "2022-01-01T00:00:00Z", end: "2024-12-31T00:00:00Z" },
        { merchantId: 1, editionId: "1", regionId: "2", price: 1, start: "2023-01-01T00:00:00Z", end: null }, // incompatible
        { merchantId: 1, editionId: "1", regionId: "1", price: 45, start: "2025-06-01T00:00:00Z", end: null }, // ITAD covers this
      ],
    } satisfies AksHistory;
  }

  it("flags the overview row partial; lows stay ITAD-only", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, partialSetup(), now);
    await svc.getOverview(SID, GB);
    await flushBackground(); // ITAD history loads in the background on the overview
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 10).steam).toMatchObject({
      low: 20, historyFrom: "2025-01-01T00:00:00.000Z", historyPartial: true, atLow: false,
    });
    expect(row(ov, 30).steam).toBeNull();
  });

  it("detail adds an approximate AKS Steam series, truncated before ITAD's first event", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, partialSetup(), now);
    const d = await svc.getGameDetail(10, GB);
    expect(d.steamHistory).toEqual({ from: "2025-01-01T00:00:00.000Z", partial: true });
    expect(d.series.map((s) => s.id)).toEqual(["itad:61", "aks:steam", "itad:35", "aks:9"]);
    const approx = d.series[1]!;
    expect(approx).toMatchObject({ label: "Steam (approx., AllKeyShop)", kind: "steam", defaultVisible: true, approximate: true });
    // Early Access edition folded into the default edition; ends with null at ITAD's start, nothing after.
    expect(approx.events).toEqual([
      { t: "2021-01-01T00:00:00.000Z", price: 15 },
      { t: "2022-01-01T00:00:00.000Z", price: 12 },
      { t: "2025-01-01T00:00:00.000Z", price: null },
    ]);
    expect(approx.low).toEqual({ t: "2022-01-01T00:00:00.000Z", price: 12 });
    expect(d.series[0]!.approximate).toBeUndefined();
    expect(d.series.filter((s) => s.approximate)).toHaveLength(1);
  });

  it("detail has no approximate series when history covers release", async () => {
    await loadCatalog();
    const h = partialSetup();
    vi.mocked(steam.getAppInfo).mockImplementation(async (ids: number[]) =>
      ids.flatMap((id) => (apps[id] ? [id === 10 ? { ...apps[id]!, releaseDate: "2024-12-20" } : apps[id]!] : [])),
    );
    await saveAksHistory(t.db, h, now);
    const d = await svc.getGameDetail(10, GB);
    expect(d.steamHistory).toEqual({ from: "2025-01-01T00:00:00.000Z", partial: false });
    expect(d.series.some((s) => s.approximate)).toBe(false);
  });
});

describe("Early Access: ITAD release date", () => {
  /**
   * Soulmask-like: Steam's date is 1.0 (2026-04-10), Early Access began 2024-05-30, ITAD's Steam log starts 2026-05-12.
   * A log from 2026-05-01 is within 30 days of 1.0, so only ITAD's date makes it partial.
   */
  function soulmaskSetup(
    itadRelease: string | null = "2024-05-30",
    historyFrom = "2026-05-12T03:15:33Z",
    { steamRelease = "2026-04-10", leftEarlyAccess = true } = {},
  ) {
    vi.mocked(steam.getAppInfo).mockImplementation(async (ids: number[]) =>
      ids.flatMap((id) => (apps[id] ? [id === 10 ? { ...apps[id]!, releaseDate: steamRelease, leftEarlyAccess } : apps[id]!] : [])),
    );
    vi.mocked(itad.getHistory).mockImplementation(async (id: string) =>
      id === "itad-10"
        ? [{ timestamp: historyFrom, shopId: 61, shopName: "Steam", price: 25, regular: 50, cut: 50, currency: "GBP" }]
        : [],
    );
    vi.mocked(itad.getGameInfo).mockImplementation(async (id: string) => ({ releaseDate: id === "itad-10" ? itadRelease : null }));
  }

  it("detail fetches its game's info inline (high) and uses the earlier release date for coverage", async () => {
    soulmaskSetup();
    const d = await svc.getGameDetail(10, GB);
    expect(itad.getGameInfo).toHaveBeenCalledWith("itad-10", { priority: "high" });
    expect(d.steamHistory).toEqual({ from: "2026-05-12T03:15:33.000Z", partial: true });
  });

  it("ITAD's earlier date flags history that Steam's 1.0 date alone would call complete", async () => {
    soulmaskSetup(null, "2026-05-01T00:00:00Z");
    expect((await svc.getGameDetail(10, GB)).steamHistory).toEqual({ from: "2026-05-01T00:00:00.000Z", partial: false });
    await resetDb(t.db);
    soulmaskSetup("2024-05-30", "2026-05-01T00:00:00Z");
    expect((await svc.getGameDetail(10, GB)).steamHistory).toEqual({ from: "2026-05-01T00:00:00.000Z", partial: true });
  });

  it("ignores ITAD's date when the game hasn't left Early Access (ITAD's may be another store's launch)", async () => {
    // Witchfire-like: Epic Early Access 2023-09-20, Steam Early Access 2024-09-23 (Steam's date), log from launch.
    soulmaskSetup("2023-09-20", "2024-09-23T16:03:26Z", { steamRelease: "2024-09-23", leftEarlyAccess: false });
    expect((await svc.getGameDetail(10, GB)).steamHistory).toEqual({ from: "2024-09-23T16:03:26.000Z", partial: false });
  });

  it("overview fetches info in the background (low), then flags the row partial; info is cached permanently", async () => {
    soulmaskSetup();
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(vi.mocked(itad.getGameInfo).mock.calls.map((c) => c[1])).toEqual([
      { priority: "low" }, { priority: "low" }, { priority: "low" },
    ]);
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 10).steam).toMatchObject({ historyFrom: "2026-05-12T03:15:33.000Z", historyPartial: true, atLow: false });

    now = new Date(now.getTime() + 400 * 86_400_000);
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(itad.getGameInfo).toHaveBeenCalledTimes(3); // including itad-20/-30, whose date is null
  });

  it("overview is not blocked by a slow info fetch and doesn't start a second one meanwhile", async () => {
    soulmaskSetup("2024-05-30", "2026-05-01T00:00:00Z");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.mocked(itad.getGameInfo).mockImplementation(async (id: string) => {
      await gate;
      return { releaseDate: id === "itad-10" ? "2024-05-30" : null };
    });
    try {
      await svc.getOverview(SID, GB); // returns while the info fetch is still pending
      await vi.waitFor(async () => expect((await scanAll(t.db, "itad_history")).length).toBeGreaterThan(0));
      const ov = await svc.getOverview(SID, GB);
      expect(row(ov, 10).steam).toMatchObject({ historyFrom: "2026-05-01T00:00:00.000Z", historyPartial: false });
      expect(itad.getGameInfo).toHaveBeenCalledTimes(3); // in-flight guard: no second batch
    } finally {
      release();
    }
    await flushBackground();
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ historyPartial: true });
  });

  it("retries a failed info fetch on the next overview", async () => {
    soulmaskSetup("2024-05-30", "2026-05-01T00:00:00Z");
    vi.mocked(itad.getGameInfo).mockRejectedValueOnce(new Error("ITAD down"));
    await svc.getOverview(SID, GB);
    await flushBackground();
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(vi.mocked(itad.getGameInfo).mock.calls.filter((c) => c[0] === "itad-10")).toHaveLength(2);
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ historyPartial: true });
  });
});

describe("Early Access: AKS editions", () => {
  /** Loaded sold Early Access keys (edition "5") before 1.0, then Standard. */
  function eaHistory(): AksHistory {
    const h = aksHistory(100);
    return {
      ...h,
      editions: { ...h.editions, "5": { id: "5", name: "Early Access" } },
      records: [
        ...h.records,
        { merchantId: 9, editionId: "5", regionId: "1", price: 18, start: "2025-06-01T00:00:00Z", end: "2026-03-06T00:00:00Z" },
      ],
    };
  }

  it("overview's Loaded low includes Early Access records", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, eaHistory(), now);
    expect(row(await svc.getOverview(SID, GB), 10).reseller).toEqual({ current: 25, shopName: "Loaded", low: 18, atLow: false, matchesLow: false, at2yLow: false });
  });

  it("detail folds Early Access into the default edition; other editions stay exact", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, eaHistory(), now);
    const d = await svc.getGameDetail(10, GB);
    expect(d.editions).toEqual([{ id: "1", name: "Standard" }, { id: "2", name: "Deluxe" }]);
    expect(d.selectedEditionId).toBe("1");
    expect(d.series.find((s) => s.id === "aks:9")!.events.map((e) => e.price)).toEqual([18, 30, 25]);
    const deluxe = await svc.getGameDetail(10, GB, "2");
    expect(deluxe.series.find((s) => s.id === "aks:9")!.events.map((e) => e.price)).toEqual([45]);
    // The folded edition isn't selectable on its own: falls back to the default.
    expect((await svc.getGameDetail(10, GB, "5")).selectedEditionId).toBe("1");
  });
});

describe("Steam price snapshots", () => {
  const H = 3_600_000;
  const snapshots = async () =>
    (await scanAll<{ pk: string; events: [string, number | null, number | null, number | null][] }>(t.db, "steam_prices"))
      .flatMap((r) => r.events.map(([ts, price, regular, cut]) => ({ ts, appid: Number(r.pk.split("#")[0]), price, regular, cut })))
      .sort((a, b) => a.ts.localeCompare(b.ts))
      .map(({ ts: _ts, ...e }) => e);

  it("overview checks Steam prices in the background, storing only changes against ITAD's history", async () => {
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(steam.getPrices).toHaveBeenCalledWith([10, 30, 40], "GB"); // free Dota 2 skipped
    // ITAD's last Steam event is 50; Steam says 40. Apps 30/40 have no history and no price: nothing stored.
    expect(await snapshots()).toEqual([{ appid: 10, price: 40, regular: 50, cut: 20 }]);

    now = new Date(now.getTime() + 3 * H); // within STEAM_PRICES_MAX_AGE: no new check
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(steam.getPrices).toHaveBeenCalledTimes(1);

    now = new Date(now.getTime() + 4 * H); // checked again, price unchanged: nothing stored
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(steam.getPrices).toHaveBeenCalledTimes(2);
    expect(await snapshots()).toHaveLength(1);
  });

  it("a newer snapshot sets the current price and lows; a delisting is stored as null", async () => {
    await svc.getOverview(SID, GB);
    await flushBackground();
    now = new Date(now.getTime() + 7 * H); // Steam rechecked, ITAD current (12h) still cached
    vi.mocked(steam.getPrices).mockResolvedValue([{ appid: 10, price: 15, regular: 50, cut: 70 }]);
    await svc.getOverview(SID, GB);
    await flushBackground();
    const ov = await svc.getOverview(SID, GB);
    expect(row(ov, 10).steam).toMatchObject({ current: 15, regular: 50, cut: 70, low: 15, low2y: 15, atLow: true });

    now = new Date(now.getTime() + 7 * H);
    vi.mocked(steam.getPrices).mockResolvedValue([{ appid: 10, price: null, regular: null, cut: null }]);
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect((await snapshots()).at(-1)).toEqual({ appid: 10, price: null, regular: null, cut: null });
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ current: null, low: 15 });
  });

  it("equal to the previous all-time low is a matching low, not an all-time low", async () => {
    await svc.getOverview(SID, GB);
    await flushBackground();
    now = new Date(now.getTime() + 7 * H);
    vi.mocked(steam.getPrices).mockResolvedValue([{ appid: 10, price: 20, regular: 50, cut: 60 }]); // ITAD low: 20
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({
      current: 20, low: 20, atLow: false, matchesLow: true, at2yLow: true,
    });
  });

  it("an ended sale shows the regular price and is rechecked before STEAM_PRICES_MAX_AGE", async () => {
    const ends = new Date(now.getTime() + 2 * H).toISOString();
    vi.mocked(steam.getPrices).mockResolvedValue([{ appid: 10, price: 15, regular: 50, cut: 70, saleEndsAt: ends }]);
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ current: 15, cut: 70 });

    now = new Date(now.getTime() + 3 * H); // sale over; not yet rechecked: regular price
    vi.mocked(steam.getPrices).mockResolvedValue([{ appid: 10, price: 50, regular: 50, cut: 0 }]);
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ current: 50, cut: 0, atLow: false });
    await flushBackground();
    expect(steam.getPrices).toHaveBeenCalledTimes(2);
    expect((await snapshots()).at(-1)).toEqual({ appid: 10, price: 50, regular: 50, cut: 0 });
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ current: 50, cut: 0 });
  });

  it("an app Steam can't price (no clear package) stores nothing and keeps ITAD's current price", async () => {
    vi.mocked(steam.getPrices).mockResolvedValue([]);
    await svc.getOverview(SID, GB);
    await flushBackground();
    expect(await snapshots()).toEqual([]);
    expect(row(await svc.getOverview(SID, GB), 10).steam).toMatchObject({ current: 40, cut: 20 });
  });

  it("detail checks inline; snapshots load as Steam events for the Steam series", async () => {
    await svc.getGameDetail(10, GB);
    expect(steam.getPrices).toHaveBeenCalledWith([10], "GB");
    const { loadSteamPriceEvents } = await import("./steam-prices");
    expect(await loadSteamPriceEvents(t.db, 10, "GB")).toEqual([
      { timestamp: now.toISOString(), shopId: 61, shopName: "Steam", price: 40, regular: 50, cut: 20, currency: "GBP" },
    ]);
  });

  it("a Steam failure is reported and leaves the app unchecked", async () => {
    vi.mocked(steam.getPrices).mockRejectedValueOnce(new Error("Steam down"));
    expect((await svc.getGameDetail(10, GB)).sourceErrors).toEqual(["steam"]);
    await svc.getGameDetail(10, GB);
    expect(steam.getPrices).toHaveBeenCalledTimes(2);
  });
});

describe("searchGames", () => {
  beforeEach(async () => (await import("./search")).clearSearchCache());

  it("searches the region's store, ignoring short queries and normalising whitespace", async () => {
    expect(await svc.searchGames(" e ", GB)).toEqual([]);
    expect(steam.searchApps).not.toHaveBeenCalled();
    const results = await svc.searchGames("  elden   ring ", GB);
    expect(steam.searchApps).toHaveBeenCalledWith("elden ring", "GB");
    expect(results.map((r) => r.name)).toEqual(["Result for elden ring"]);
  });

  it("caches per region and query for 10 minutes", async () => {
    await svc.searchGames("Elden Ring", GB);
    await svc.searchGames("elden ring", GB);
    expect(steam.searchApps).toHaveBeenCalledTimes(1);
    await svc.searchGames("elden ring", { country: "US", currency: "USD" });
    expect(steam.searchApps).toHaveBeenCalledTimes(2);
    now = new Date(now.getTime() + 11 * 60_000);
    await svc.searchGames("elden ring", GB);
    expect(steam.searchApps).toHaveBeenCalledTimes(3);
  });

  it("doesn't cache failures", async () => {
    vi.mocked(steam.searchApps).mockRejectedValueOnce(new Error("Steam down"));
    await expect(svc.searchGames("hades", GB)).rejects.toThrow("Steam down");
    expect(await svc.searchGames("hades", GB)).toHaveLength(1);
  });
});

describe("getGameDetail state + source errors", () => {
  it("derives state the same way as overview rows", async () => {
    await loadCatalog();
    await saveAksHistory(t.db, aksHistory(100), now);
    const ov = await svc.getOverview(SID, GB);
    for (const appid of [10, 20, 30, 40]) {
      expect((await svc.getGameDetail(appid, GB)).state).toBe(row(ov, appid).state);
    }
    expect((await svc.getGameDetail(20, GB)).state).toBe("free");
    expect((await svc.getGameDetail(30, GB)).state).toBe("unreleased");
    expect((await svc.getGameDetail(40, GB)).state).toBe("no_data");
  });

  it("is priced from cached reseller data alone (no ITAD)", async () => {
    setServiceDeps({ db: t.db, steam, itad: null, now: () => now });
    await loadCatalog();
    await saveAksHistory(t.db, aksHistory(100), now);
    expect((await svc.getGameDetail(10, GB)).state).toBe("priced");
  });

  it("reports ITAD in sourceErrors when the fake ITAD throws", async () => {
    vi.mocked(itad.getHistory).mockRejectedValue(new Error("ITAD down"));
    vi.mocked(itad.getCurrentPrices).mockRejectedValue(new Error("ITAD down"));
    const d = await svc.getGameDetail(10, GB);
    expect(d.sourceErrors).toEqual(["itad"]);
    expect(d.state).toBe("priced"); // nothing from ITAD cached yet, but Steam's own price is
    vi.mocked(steam.getPrices).mockResolvedValue([]);
    expect((await svc.getGameDetail(20, GB)).state).toBe("free");
  });

  it("reports AKS in sourceErrors when the reseller job failed without data", async () => {
    await loadCatalog();
    await svc.getGameDetail(10, GB);
    await updateItem(t.db, "jobs", "aks_history#100:GBP", { status: "failed", updatedAt: now.toISOString() });
    expect((await svc.getGameDetail(10, GB)).sourceErrors).toEqual(["aks"]);
  });
});

describe("profile", () => {
  it("resolves profiles and countries", async () => {
    expect(await svc.resolveProfile(" foo ")).toEqual({ steamId: SID });
    expect(steam.resolveSteamId).toHaveBeenCalledWith("foo");
    expect(await svc.getProfileCountry(SID)).toBe("GB");
  });
});
