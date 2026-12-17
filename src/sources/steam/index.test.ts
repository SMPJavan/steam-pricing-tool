import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ProfileNotFoundError, SourceError } from "@/domain/ports";
import { createSteamApi } from "./index";

const fixture = (name: string) =>
  JSON.parse(readFileSync(path.resolve(__dirname, "../../../test/fixtures/steam", name), "utf8"));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(handler: (url: URL) => Response | Promise<Response>) {
  const calls: URL[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { fn, calls };
}

const ID64 = "76561197960287930";

describe("resolveSteamId", () => {
  const vanity = fakeFetch((url) =>
    url.searchParams.get("vanityurl") === "gabelogannewell"
      ? json(fixture("resolve-vanity-success.json"))
      : json(fixture("resolve-vanity-nomatch.json")),
  );
  const api = createSteamApi({ apiKey: "KEY", fetch: vanity.fn });

  it.each([
    ID64,
    ` ${ID64} `,
    `https://steamcommunity.com/profiles/${ID64}`,
    `https://steamcommunity.com/profiles/${ID64}/wishlist/`,
    `steamcommunity.com/profiles/${ID64}`,
  ])("accepts SteamID64 form %s without a request", async (input) => {
    const before = vanity.calls.length;
    await expect(api.resolveSteamId(input)).resolves.toBe(ID64);
    expect(vanity.calls.length).toBe(before);
  });

  it.each([
    "gabelogannewell",
    "https://steamcommunity.com/id/gabelogannewell",
    "https://steamcommunity.com/id/gabelogannewell/",
    "http://www.steamcommunity.com/id/gabelogannewell/?xml=1",
  ])("resolves vanity form %s", async (input) => {
    await expect(api.resolveSteamId(input)).resolves.toBe(ID64);
    const last = vanity.calls.at(-1)!;
    expect(last.pathname).toBe("/ISteamUser/ResolveVanityURL/v1/");
    expect(last.searchParams.get("key")).toBe("KEY");
    expect(last.searchParams.get("vanityurl")).toBe("gabelogannewell");
  });

  it.each(["nobody-here", "https://steamcommunity.com/profiles/123", "https://example.com/id/x", "", "a b"])(
    "throws ProfileNotFoundError for %j",
    async (input) => {
      await expect(api.resolveSteamId(input)).rejects.toBeInstanceOf(ProfileNotFoundError);
    },
  );

  it("throws SourceError when a vanity needs resolving but no key is configured", async () => {
    const noKey = createSteamApi({ apiKey: "", fetch: vanity.fn });
    await expect(noKey.resolveSteamId("gabelogannewell")).rejects.toBeInstanceOf(SourceError);
  });
});

describe("getWishlist", () => {
  it("maps a public wishlist", async () => {
    const f = fakeFetch(() => json(fixture("wishlist-public.json")));
    const items = await createSteamApi({ apiKey: "", fetch: f.fn }).getWishlist("76561198028121353");
    expect(items).toHaveLength(5);
    expect(items).toContainEqual({ appid: 660, priority: 5793, dateAdded: 1397058887 });
    const url = f.calls[0]!;
    expect(url.pathname).toBe("/IWishlistService/GetWishlist/v1/");
    expect(url.searchParams.get("steamid")).toBe("76561198028121353");
    expect(url.searchParams.has("key")).toBe(false);
  });

  it('returns "private" for an empty response object', async () => {
    const f = fakeFetch(() => json(fixture("wishlist-private.json")));
    await expect(createSteamApi({ apiKey: "", fetch: f.fn }).getWishlist(ID64)).resolves.toBe("private");
  });

  it("throws SourceError on HTTP error", async () => {
    const f = fakeFetch(() => new Response("<html>Bad Request</html>", { status: 400 }));
    const err = await createSteamApi({ apiKey: "", fetch: f.fn }).getWishlist(ID64).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.status).toBe(400);
  });

  it("throws SourceError on schema mismatch", async () => {
    const f = fakeFetch(() => json({ response: { items: [{ appid: "x" }] } }));
    await expect(createSteamApi({ apiKey: "", fetch: f.fn }).getWishlist(ID64)).rejects.toBeInstanceOf(SourceError);
  });
});

describe("getProfileCountry", () => {
  it("returns loccountrycode", async () => {
    const f = fakeFetch(() => json(fixture("player-summaries.json")));
    await expect(createSteamApi({ apiKey: "KEY", fetch: f.fn }).getProfileCountry(ID64)).resolves.toBe("US");
    expect(f.calls[0]!.pathname).toBe("/ISteamUser/GetPlayerSummaries/v2/");
    expect(f.calls[0]!.searchParams.get("steamids")).toBe(ID64);
  });

  it("returns null when the profile has no country", async () => {
    const f = fakeFetch(() => json(fixture("player-summaries-nocountry.json")));
    await expect(createSteamApi({ apiKey: "KEY", fetch: f.fn }).getProfileCountry(ID64)).resolves.toBeNull();
  });

  it("returns null when the player is unknown", async () => {
    const f = fakeFetch(() => json({ response: { players: [] } }));
    await expect(createSteamApi({ apiKey: "KEY", fetch: f.fn }).getProfileCountry(ID64)).resolves.toBeNull();
  });

  it("returns null without a request when no key is configured", async () => {
    const f = fakeFetch(() => json(fixture("player-summaries.json")));
    await expect(createSteamApi({ apiKey: "", fetch: f.fn }).getProfileCountry(ID64)).resolves.toBeNull();
    expect(f.calls).toHaveLength(0);
  });
});

describe("getAppInfo", () => {
  it("maps names, types, free and release state from GetItems", async () => {
    const f = fakeFetch(() => json(fixture("get-items.json")));
    const infos = await createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo(
      [1245620, 730, 2778580, 99999999, 1295660, 5464230],
      "de",
    );
    expect(infos).toEqual([
      { appid: 1245620, name: "ELDEN RING", type: "game", isFree: false, isReleased: true, releaseDate: "2022-02-24", leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
      { appid: 730, name: "Counter-Strike 2", type: "game", isFree: true, isReleased: true, releaseDate: "2012-08-21", leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
      { appid: 2778580, name: "ELDEN RING Shadow of the Erdtree", type: "dlc", isFree: false, isReleased: true, releaseDate: "2024-06-20", leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
      { appid: 1295660, name: "Sid Meier's Civilization VII", type: "game", isFree: false, isReleased: true, releaseDate: "2025-02-10", leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
      { appid: 5464230, name: "Doomsday: M.A.D.", type: "game", isFree: false, isReleased: false, releaseDate: "2026-12-15", leftEarlyAccess: false, capsuleUrl: null, headerUrl: null, review: null },
    ]);
    const url = f.calls[0]!;
    expect(url.pathname).toBe("/IStoreBrowseService/GetItems/v1/");
    const input = JSON.parse(url.searchParams.get("input_json")!);
    expect(input.ids).toHaveLength(6);
    expect(input.context.country_code).toBe("DE");
    expect(input.data_request.include_release).toBe(true);
    expect(input.data_request.include_assets).toBe(true);
  });

  it("maps steam_release_date to an ISO date and flags games that left Early Access (their date is 1.0)", async () => {
    const f = fakeFetch(() => json(fixture("get-items-release.json")));
    const infos = await createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([2646460, 1245620, 3000000, 3156770], "GB");
    expect(infos.map((a) => [a.appid, a.releaseDate, a.leftEarlyAccess])).toEqual([
      [2646460, "2026-04-10", true], // Soulmask: Early Access 2024-05-30, 1.0 on 2026-04-10
      [1245620, "2022-02-24", false],
      [3000000, null, false],
      [3156770, "2024-09-23", false], // Witchfire: still in Early Access (planned 1.0 date), date is the EA start
    ]);
  });

  it("getPrices takes the game's own package, not cheaper bundles or editions; no options = not sold", async () => {
    const f = fakeFetch(() => json(fixture("get-items-prices.json")));
    const prices = await createSteamApi({ apiKey: "", fetch: f.fn }).getPrices([3156770, 305620, 1363080, 570, 578650], "gb");
    expect(prices).toEqual([
      { appid: 3156770, price: 23.45, regular: 33.5, cut: 30 },
      { appid: 305620, price: 6.99, regular: 27.99, cut: 75 }, // not "Survival Mode" (£3.99)
      { appid: 1363080, price: 34.99, regular: 34.99, cut: 0 }, // not the Deluxe bundle (£26.37); undiscounted
      { appid: 570, price: null, regular: null, cut: null }, // free
      { appid: 578650, price: null, regular: null, cut: null }, // delisted
    ]);
    const input = JSON.parse(f.calls[0]!.searchParams.get("input_json")!);
    expect(input.context.country_code).toBe("GB");
    expect(input.data_request).toEqual({ include_all_purchase_options: true });
  });

  it("getPrices leaves out apps whose own package can't be identified", async () => {
    const item = (options: object[]) => ({ id: 1, success: 1, name: "Game", purchase_options: options });
    const pkg = (name: string, cents: number) => ({ packageid: cents, purchase_option_name: name, final_price_in_cents: String(cents) });
    const f = fakeFetch(() =>
      json({ response: { store_items: [item([pkg("Game: Lite", 100), pkg("Game Plus", 200)]), { ...item([pkg("Something", 300)]), id: 2 }] } }),
    );
    expect(await createSteamApi({ apiKey: "", fetch: f.fn }).getPrices([1, 2], "GB")).toEqual([
      { appid: 2, price: 3, regular: 3, cut: 0 }, // the only package
    ]);
  });

  it("getPrices reports when the current discount ends (the earliest of stacked discounts)", async () => {
    const f = fakeFetch(() =>
      json({
        response: {
          store_items: [
            {
              id: 1,
              success: 1,
              name: "Game",
              purchase_options: [
                {
                  packageid: 11,
                  purchase_option_name: "Game",
                  final_price_in_cents: "1299",
                  original_price_in_cents: "2599",
                  discount_pct: 50,
                  active_discounts: [{ discount_end_date: 1797530400 }, { discount_end_date: 1797444000 }],
                },
              ],
            },
          ],
        },
      }),
    );
    expect(await createSteamApi({ apiKey: "", fetch: f.fn }).getPrices([1], "GB")).toEqual([
      { appid: 1, price: 12.99, regular: 25.99, cut: 50, saleEndsAt: new Date(1797444000 * 1000).toISOString() },
    ]);
  });

  it("searchApps maps store search apps with prices (free apps have none)", async () => {
    const f = fakeFetch(() => json(fixture("store-search.json")));
    const results = await createSteamApi({ apiKey: "", fetch: f.fn }).searchApps("elden ring", "gb");
    expect(results[0]).toEqual({
      appid: 1245620,
      name: "ELDEN RING",
      imageUrl: expect.stringContaining("/apps/1245620/capsule_231x87.jpg"),
      price: 49.99,
      regular: 49.99,
      currency: "GBP",
    });
    expect(results.at(-1)).toMatchObject({ appid: 570, name: "Dota 2", price: null, regular: null, currency: null });
    const url = f.calls[0]!;
    expect(url.origin + url.pathname).toBe("https://store.steampowered.com/api/storesearch/");
    expect(url.searchParams.get("term")).toBe("elden ring");
    expect(url.searchParams.get("cc")).toBe("GB");
  });

  it("maps the review summary and requests reviews", async () => {
    const f = fakeFetch(() => json(fixture("get-items-reviews.json")));
    const infos = await createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([1245620, 3159330], "GB");
    const input = JSON.parse(f.calls[0]!.searchParams.get("input_json")!);
    expect(input.data_request.include_reviews).toBe(true);
    expect(infos.map((a) => [a.appid, a.review])).toEqual([
      [1245620, { label: "Very Positive", percent: 93, count: 843490 }],
      [3159330, { label: "Mostly Positive", percent: 74, count: 36503 }],
    ]);
  });

  it("builds capsule and header URLs from asset_url_format, including hashed filenames", async () => {
    const f = fakeFetch(() => json(fixture("get-items-assets.json")));
    const infos = await createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([1245620, 3159330], "US");
    const base = "https://shared.steamstatic.com/store_item_assets/steam/apps";
    expect(infos.map(({ appid, capsuleUrl, headerUrl }) => ({ appid, capsuleUrl, headerUrl }))).toEqual([
      {
        appid: 1245620,
        capsuleUrl: `${base}/1245620/capsule_231x87.jpg?t=1790290043`,
        headerUrl: `${base}/1245620/header.jpg?t=1790290043`,
      },
      {
        appid: 3159330,
        capsuleUrl: `${base}/3159330/fe6c8f40f405c8bb3a05788d1316ebd8e3c31b6a/capsule_231x87.jpg?t=1792778493`,
        headerUrl: `${base}/3159330/header.jpg?t=1792778493`,
      },
    ]);
  });

  it("chunks large requests and dedupes appids", async () => {
    const f = fakeFetch((url) => {
      const ids: { appid: number }[] = JSON.parse(url.searchParams.get("input_json")!).ids;
      return json({
        response: {
          store_items: ids.map(({ appid }) => ({ id: appid, appid, success: 1, name: `App ${appid}`, type: 0 })),
        },
      });
    });
    const appids = Array.from({ length: 250 }, (_, i) => i + 1);
    const infos = await createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([...appids, 1, 2], "US");
    expect(infos).toHaveLength(250);
    expect(f.calls.map((u) => JSON.parse(u.searchParams.get("input_json")!).ids.length)).toEqual([100, 100, 50]);
  });

  it("makes no request for an empty list", async () => {
    const f = fakeFetch(() => json({}));
    await expect(createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([], "US")).resolves.toEqual([]);
    expect(f.calls).toHaveLength(0);
  });

  it("throws SourceError on schema mismatch", async () => {
    const f = fakeFetch(() => json({ response: { store_items: "nope" } }));
    await expect(createSteamApi({ apiKey: "", fetch: f.fn }).getAppInfo([1], "US")).rejects.toBeInstanceOf(SourceError);
  });
});
