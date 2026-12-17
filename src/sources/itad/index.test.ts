import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SourceError } from "@/domain/ports";
import { createItadApi } from "./index";

vi.mock("@/domain/regions", () => ({
  resolveRegion: (country: string) => ({ country, currency: country === "GB" ? "GBP" : "USD" }),
}));

const fixture = (name: string) =>
  JSON.parse(readFileSync(path.resolve(__dirname, "../../../test/fixtures/itad", name), "utf8"));

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

interface Call {
  url: URL;
  method: string;
  body: unknown;
}

function fakeFetch(handler: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return handler(call, calls.length);
  }) as typeof fetch;
  return { fn, calls };
}

const sleeps: number[] = [];
const sleep = async (ms: number) => {
  sleeps.push(ms);
};
const ELDEN = "018d937f-590c-728b-ac35-38bcff85f086";

describe("lookupGameIds", () => {
  it("posts app/<id> keys and maps found ids", async () => {
    const f = fakeFetch(() => json(fixture("lookup.json")));
    const map = await createItadApi({ apiKey: "K", fetch: f.fn }).lookupGameIds([1245620, 730, 2778580, 99999999, 1295660]);
    expect(map.get(1245620)).toBe(ELDEN);
    expect(map.has(99999999)).toBe(false);
    expect(map.size).toBe(4);
    const call = f.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.pathname).toBe("/lookup/id/shop/61/v1");
    expect(call.url.searchParams.get("key")).toBe("K");
    expect(call.body).toEqual(["app/1245620", "app/730", "app/2778580", "app/99999999", "app/1295660"]);
  });

  it("chunks and skips empty input", async () => {
    const f = fakeFetch(({ body }) => json(Object.fromEntries((body as string[]).map((k) => [k, null]))));
    const api = createItadApi({ apiKey: "K", fetch: f.fn });
    await api.lookupGameIds([]);
    expect(f.calls).toHaveLength(0);
    await api.lookupGameIds(Array.from({ length: 450 }, (_, i) => i + 1));
    expect(f.calls.map((c) => (c.body as string[]).length)).toEqual([200, 200, 50]);
  });
});

describe("getHistory", () => {
  it("requests full history by default and maps events, with delistings as nulls", async () => {
    const f = fakeFetch(() => json(fixture("history.json")));
    const events = await createItadApi({ apiKey: "K", fetch: f.fn }).getHistory(ELDEN, "DE");
    const url = f.calls[0]!.url;
    expect(url.pathname).toBe("/games/history/v2");
    expect(url.searchParams.get("id")).toBe(ELDEN);
    expect(url.searchParams.get("country")).toBe("DE");
    expect(url.searchParams.get("since")).toBe("2010-01-01T00:00:00Z");
    expect(events).toHaveLength(4);
    expect(events[1]).toEqual({
      timestamp: "2024-06-20T17:10:44+02:00",
      shopId: 35,
      shopName: "GOG",
      price: null,
      regular: null,
      cut: null,
      currency: "EUR",
    });
    expect(events[0]).toEqual({
      timestamp: "2024-11-28T19:03:12+01:00",
      shopId: 61,
      shopName: "Steam",
      price: 35.99,
      regular: 59.99,
      cut: 40,
      currency: "EUR",
    });
  });

  it("gives a delisting the shop's last known currency", async () => {
    const ev = (timestamp: string, id: number, currency: string | null) => ({
      timestamp,
      shop: { id, name: `Shop ${id}` },
      deal: currency
        ? { price: { amount: 1, amountInt: 100, currency }, regular: { amount: 2, amountInt: 200, currency }, cut: 50 }
        : null,
    });
    const f = fakeFetch(() =>
      json([
        ev("2024-03-01T00:00:00Z", 1, null),
        ev("2024-02-01T00:00:00Z", 2, "USD"),
        ev("2024-01-01T00:00:00Z", 1, "GBP"),
      ]),
    );
    const events = await createItadApi({ apiKey: "K", fetch: f.fn }).getHistory(ELDEN, "GB");
    expect(events.map((e) => [e.shopId, e.price, e.currency])).toEqual([
      [1, null, "GBP"],
      [2, 1, "USD"],
      [1, 1, "GBP"],
    ]);
  });

  it("falls back to the country's currency when no price is known", async () => {
    const f = fakeFetch(() => json([{ timestamp: "2024-03-01T00:00:00Z", shop: { id: 35, name: "GOG" }, deal: null }]));
    const events = await createItadApi({ apiKey: "K", fetch: f.fn }).getHistory(ELDEN, "gb");
    expect(events).toEqual([
      { timestamp: "2024-03-01T00:00:00Z", shopId: 35, shopName: "GOG", price: null, regular: null, cut: null, currency: "GBP" },
    ]);
  });

  it("passes an explicit since", async () => {
    const f = fakeFetch(() => json([]));
    await createItadApi({ apiKey: "K", fetch: f.fn }).getHistory(ELDEN, "US", new Date("2024-01-01T00:00:00Z"));
    expect(f.calls[0]!.url.searchParams.get("since")).toBe("2024-01-01T00:00:00Z");
  });
});

describe("getCurrentPrices", () => {
  it("maps deals per game", async () => {
    const f = fakeFetch(() => json(fixture("prices.json")));
    const map = await createItadApi({ apiKey: "K", fetch: f.fn }).getCurrentPrices(
      [ELDEN, "018dcc3c-5be6-7113-97c8-380547ec6cc3"],
      "DE",
    );
    const call = f.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.pathname).toBe("/games/prices/v3");
    expect(call.url.searchParams.get("country")).toBe("DE");
    expect(map.get(ELDEN)).toEqual([
      {
        shopId: 61,
        shopName: "Steam",
        price: 35.99,
        regular: 59.99,
        cut: 40,
        currency: "EUR",
        url: "https://itad.link/018d937f-590c-728b-ac35-38bcff85f086/",
      },
      expect.objectContaining({ shopId: 16, price: 59.99, cut: 0 }),
    ]);
    expect(map.get("018dcc3c-5be6-7113-97c8-380547ec6cc3")).toEqual([]);
  });

  it("chunks into batches of 200", async () => {
    const f = fakeFetch(({ body }) =>
      json((body as string[]).map((id) => ({ id, historyLow: { all: null, y1: null, m3: null }, deals: [] }))),
    );
    const ids = Array.from({ length: 401 }, (_, i) => `id-${i}`);
    const map = await createItadApi({ apiKey: "K", fetch: f.fn }).getCurrentPrices(ids, "US");
    expect(f.calls.map((c) => (c.body as string[]).length)).toEqual([200, 200, 1]);
    expect(map.size).toBe(401);
  });
});

describe("getGameInfo", () => {
  const SOULMASK = "018d9801-129f-71e4-bf23-a69d51c66d4e";

  it("maps the release date (Early Access start, not 1.0)", async () => {
    const f = fakeFetch(() => json(fixture("info.json")));
    expect(await createItadApi({ apiKey: "K", fetch: f.fn }).getGameInfo(SOULMASK)).toEqual({ releaseDate: "2024-05-30" });
    const call = f.calls[0]!;
    expect(call.method).toBe("GET");
    expect(call.url.pathname).toBe("/games/info/v2");
    expect(call.url.searchParams.get("id")).toBe(SOULMASK);
  });

  it("returns null when ITAD has no (or an unusable) release date", async () => {
    const f = fakeFetch((_, n) => json({ ...fixture("info.json"), releaseDate: n === 1 ? null : "2024" }));
    const api = createItadApi({ apiKey: "K", fetch: f.fn });
    expect(await api.getGameInfo(SOULMASK)).toEqual({ releaseDate: null });
    expect(await api.getGameInfo(SOULMASK)).toEqual({ releaseDate: null });
    const { releaseDate: _, ...noDate } = fixture("info.json");
    const g = fakeFetch(() => json(noDate));
    expect(await createItadApi({ apiKey: "K", fetch: g.fn }).getGameInfo(SOULMASK)).toEqual({ releaseDate: null });
  });

  it("throws SourceError 404 for unknown ids", async () => {
    const f = fakeFetch(() => json({ status_code: 404, reason_phrase: "Not Found" }, 404));
    const err = await createItadApi({ apiKey: "K", fetch: f.fn }).getGameInfo("nope").catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.status).toBe(404);
  });
});

describe("errors and rate limiting", () => {
  it("retries 429 honouring Retry-After", async () => {
    sleeps.length = 0;
    const f = fakeFetch((_, n) => (n < 3 ? json({}, 429, { "retry-after": "7" }) : json([])));
    await expect(createItadApi({ apiKey: "K", fetch: f.fn, sleep }).getHistory(ELDEN, "US")).resolves.toEqual([]);
    expect(f.calls).toHaveLength(3);
    expect(sleeps).toEqual([7000, 7000]);
  });

  it("backs off exponentially without Retry-After and gives up after bounded retries", async () => {
    sleeps.length = 0;
    const f = fakeFetch(() => json({ status_code: 429, reason_phrase: "Too Many Requests" }, 429));
    const err = await createItadApi({ apiKey: "K", fetch: f.fn, sleep }).getHistory(ELDEN, "US").catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.status).toBe(429);
    expect(f.calls).toHaveLength(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
  });

  it("throws SourceError with status and reason on HTTP errors", async () => {
    const f = fakeFetch(() => json({ status_code: 403, reason_phrase: "Invalid or expired api key" }, 403));
    const err = await createItadApi({ apiKey: "bad", fetch: f.fn }).getHistory(ELDEN, "US").catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.source).toBe("itad");
    expect(err.status).toBe(403);
    expect(err.message).toContain("Invalid or expired api key");
    expect(f.calls).toHaveLength(1);
  });

  it("throws SourceError on schema mismatch", async () => {
    const f = fakeFetch(() => json([{ timestamp: "x", shop: { id: 61 }, deal: null }]));
    await expect(createItadApi({ apiKey: "K", fetch: f.fn }).getHistory(ELDEN, "US")).rejects.toBeInstanceOf(
      SourceError,
    );
  });

  it("wraps network failures in SourceError", async () => {
    const fn = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(createItadApi({ apiKey: "K", fetch: fn }).lookupGameIds([1])).rejects.toBeInstanceOf(SourceError);
  });
});

describe("shared rate limiter", () => {
  // Fake clock: sleeping advances Date.now, so cooldown/interval maths is deterministic.
  function clock() {
    let t = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const waits: number[] = [];
    return { waits, sleep: async (ms: number) => { waits.push(ms); t += ms; } };
  }
  const hist = (id: string) => fixture("history.json").filter(() => id !== "");

  it("spaces requests by minIntervalMs", async () => {
    const c = clock();
    const f = fakeFetch(() => json(hist("x")));
    const api = createItadApi({ apiKey: "k", fetch: f.fn, sleep: c.sleep, minIntervalMs: 400 });
    await Promise.all([api.getHistory("a", "GB"), api.getHistory("b", "GB"), api.getHistory("c", "GB")]);
    expect(f.calls).toHaveLength(3);
    expect(c.waits).toEqual([400, 400]);
    vi.restoreAllMocks();
  });

  it("serves high priority before queued low priority", async () => {
    const c = clock();
    const f = fakeFetch(() => json(hist("x")));
    const api = createItadApi({ apiKey: "k", fetch: f.fn, sleep: c.sleep, minIntervalMs: 400 });
    await Promise.all([
      api.getHistory("low1", "GB", undefined, { priority: "low" }),
      api.getHistory("low2", "GB", undefined, { priority: "low" }),
      api.getHistory("high", "GB"),
    ]);
    expect(f.calls.map((x) => x.url.searchParams.get("id"))).toEqual(["low1", "high", "low2"]);
    vi.restoreAllMocks();
  });

  it("queues low-priority game info behind high-priority requests", async () => {
    const c = clock();
    const f = fakeFetch(({ url }) => json(url.pathname === "/games/info/v2" ? fixture("info.json") : hist("x")));
    const api = createItadApi({ apiKey: "k", fetch: f.fn, sleep: c.sleep, minIntervalMs: 400 });
    await Promise.all([
      api.getGameInfo("info1", { priority: "low" }),
      api.getGameInfo("info2", { priority: "low" }),
      api.getGameInfo("info3"),
      api.getHistory("high", "GB"),
    ]);
    expect(f.calls.map((x) => x.url.searchParams.get("id"))).toEqual(["info1", "info3", "high", "info2"]);
    vi.restoreAllMocks();
  });

  it("pauses every request for the full Retry-After after a 429", async () => {
    const c = clock();
    const f = fakeFetch((_, n) => (n === 1 ? json({}, 429, { "retry-after": "30" }) : json(hist("x"))));
    const api = createItadApi({ apiKey: "k", fetch: f.fn, sleep: c.sleep, minIntervalMs: 0 });
    await Promise.all([api.getHistory("a", "GB"), api.getHistory("b", "GB")]);
    expect(f.calls).toHaveLength(3);
    expect(Math.max(...c.waits)).toBe(30_000);
    vi.restoreAllMocks();
  });

  it("fails high priority fast on a long cooldown but lets low priority wait it out", async () => {
    const c = clock();
    const f = fakeFetch((_, n) => (n === 1 ? json({}, 429, { "retry-after": "257" }) : json(hist("x"))));
    const api = createItadApi({ apiKey: "k", fetch: f.fn, sleep: c.sleep, minIntervalMs: 0 });
    const err = await api.getHistory("a", "GB").catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.status).toBe(429);
    const err2 = await api.getHistory("b", "GB").catch((e) => e);
    expect(err2.status).toBe(429);
    expect(f.calls).toHaveLength(1); // no request sent during the cooldown
    await expect(api.getHistory("c", "GB", undefined, { priority: "low" })).resolves.toBeDefined();
    expect(c.waits).toContain(257_000);
    vi.restoreAllMocks();
  });
});
