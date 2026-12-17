import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourceError } from "@/domain/ports";
import { AKS_LOADED_MERCHANT_ID } from "@/domain/types";
import { aksTimeToIso, createAksApi, createThrottle, historyUrl, parseCatalog, parseHistory } from "./index";

const fixture = (f: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../test/fixtures/aks/${f}`, import.meta.url), "utf8"));

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("aksTimeToIso", () => {
  it("treats AKS timestamps as UTC", () => {
    expect(aksTimeToIso("2026-12-14 00:48:27")).toBe("2026-12-14T00:48:27.000Z");
  });
  it("rejects garbage", () => {
    expect(() => aksTimeToIso("nope")).toThrow(SourceError);
  });
});

describe("historyUrl", () => {
  it("uses uppercase currency", () => {
    expect(historyUrl(29109, "EUR")).toBe(
      "https://www.allkeyshop.com/api/price_history_api.php?normalised_name=29109&currency=EUR&database=allkeyshop.com&v2=1",
    );
  });
});

describe("parseCatalog", () => {
  it("parses the recorded sample, trims names, decodes entities, dedupes ids", () => {
    const entries = parseCatalog(fixture("catalog-sample.json"));
    expect(entries.length).toBeGreaterThan(500);
    expect(entries).toContainEqual({ id: 29109, name: "Elden Ring" });
    expect(entries.every((e) => e.name === e.name.trim())).toBe(true);
    expect(entries.some((e) => e.name.includes("&#039;"))).toBe(false);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });
  it("throws SourceError on shape change", () => {
    expect(() => parseCatalog({ status: "success", games: [{ id: "x" }] })).toThrow(SourceError);
  });
});

describe("parseHistory", () => {
  const er = parseHistory(29109, "EUR", fixture("history-29109-EUR.json"));

  const raw = (history: unknown[], editions: Record<string, unknown> = { "1": { id: "1", name: "Standard" } }) => ({
    history,
    merchants: { "9": { id: "9", name: "Loaded" } },
    editions,
    regions: { "2": { id: "2", name: "Steam" } },
  });
  const rawRec = (start: string, last_price: number | null, region = "2") => ({
    merchant_id: 9, edition: "1", region, last_price, min_discount_price: 6.49, start, end: start,
  });

  it("treats a game with no offers (every map is []) as empty history", () => {
    const h = parseHistory(223975, "GBP", { officialMerchants: "1,2", history: [], editions: [], regions: [], merchants: [], lower_official_price: null });
    expect(h).toMatchObject({ merchants: {}, editions: {}, regions: {}, records: [] });
  });

  it("drops null entries in the editions/regions maps", () => {
    const h = parseHistory(1, "GBP", raw([rawRec("2026-12-01 00:00:00", null)], { "1": { id: "1", name: "Standard" }, preorder: null }));
    expect(Object.keys(h.editions)).toEqual(["1"]);
  });

  it("keeps a stream's current offer open even when its price hasn't changed for weeks", () => {
    // Loaded's Standard offer last changed 53 days before the newest data point: still listed.
    const h = parseHistory(1, "GBP", raw([
      rawRec("2026-10-23 03:58:56", null),
      rawRec("2026-12-15 12:00:00", 9.99, "7"),
    ]));
    expect(h.records.find((r) => r.regionId === "2")).toMatchObject({ price: 6.49, end: null });
  });

  it("treats a stream's last offer as delisted once it is older than the open window", () => {
    const h = parseHistory(1, "GBP", raw([
      rawRec("2026-03-01 00:00:00", null),
      rawRec("2026-12-15 12:00:00", 9.99, "7"),
    ]));
    expect(h.records.find((r) => r.regionId === "2")?.end).not.toBeNull();
  });

  it("maps maps and currency", () => {
    expect(er.aksId).toBe(29109);
    expect(er.currency).toBe("EUR");
    expect(er.merchants["9"]).toEqual({ id: 9, name: "Loaded" });
    expect(er.editions["1"]).toEqual({ id: "1", name: "Standard Edition" });
    expect(er.regions.steamemea).toEqual({ id: "steamemea", name: "Steam EMEA" });
  });

  it("maps records with ISO times and price fallback", () => {
    const loaded = er.records.filter((r) => r.merchantId === AKS_LOADED_MERCHANT_ID && r.editionId === "1");
    expect(loaded.length).toBe(18);
    expect(loaded[0]).toEqual({
      merchantId: 9,
      editionId: "1",
      regionId: "steamemea",
      price: 32.19,
      start: "2026-03-07T09:30:45.000Z",
      end: "2026-03-26T07:50:50.000Z",
    });
    // newest Loaded record has no last_price -> min_discount_price, and is open
    expect(loaded.at(-1)).toMatchObject({ price: 32.99, start: "2026-11-27T12:33:03.000Z", end: null });
    expect(er.records.every((r) => r.price > 0)).toBe(true);
  });

  it("records are sorted by start", () => {
    const starts = er.records.map((r) => r.start);
    expect([...starts].sort()).toEqual(starts);
  });

  it("does not mark stale stream tails as open", () => {
    // Kinguin Steam-global record from 2024 lacks last_price but is long stale
    const old = er.records.filter((r) => r.merchantId === 47 && r.start < "2024-03-01");
    expect(old.length).toBeGreaterThan(0);
    expect(old.every((r) => r.end !== null)).toBe(true);
  });

  it("only open records have end = null, one per stream max", () => {
    const open = er.records.filter((r) => r.end === null);
    const keys = open.map((r) => `${r.merchantId}|${r.editionId}|${r.regionId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("parses all recorded fixtures", () => {
    for (const [f, id, cur] of [
      ["history-29109-GBP.json", 29109, "GBP"],
      ["history-29109-USD.json", 29109, "USD"],
      ["history-10539-EUR.json", 10539, "EUR"],
      ["history-18688-EUR.json", 18688, "EUR"],
    ] as const) {
      const h = parseHistory(id, cur, fixture(f));
      expect(h.records.length).toBeGreaterThan(50);
    }
  });

  it("strips BOM from region names", () => {
    const cp = parseHistory(10539, "EUR", fixture("history-10539-EUR.json"));
    expect(cp.regions["306"]!.name).toBe("Xbox/PC GLOBAL");
  });

  it("skips records with no usable price", () => {
    const h = parseHistory(1, "EUR", {
      history: [
        { merchant_id: 9, edition: "1", region: "2", start: "2026-01-01 00:00:00", end: "2026-01-02 00:00:00" },
        { merchant_id: 9, edition: "1", region: "2", last_price: 5, start: "2026-01-03 00:00:00", end: "2026-01-04 00:00:00" },
        false,
      ],
      merchants: {},
      editions: {},
      regions: {},
    });
    expect(h.records).toHaveLength(1);
  });

  it("throws SourceError on API error payload (e.g. lowercase currency)", () => {
    expect(() => parseHistory(1, "EUR", fixture("history-error-lowercase-currency.json"))).toThrow(/400-2/);
  });

  it("throws SourceError on shape change", () => {
    expect(() => parseHistory(1, "EUR", { history: "x" })).toThrow(SourceError);
    expect(() =>
      parseHistory(1, "EUR", { history: [{ merchant_id: "9" }], merchants: {}, editions: {}, regions: {} }),
    ).toThrow(SourceError);
  });
});

describe("createThrottle", () => {
  afterEach(() => vi.useRealTimers());

  it("spaces request starts by at least ms, in order", async () => {
    vi.useFakeTimers();
    const throttle = createThrottle(5000);
    const starts: number[] = [];
    const t0 = Date.now();
    const job = (n: number) => throttle(async () => { starts.push(Date.now() - t0); return n; });
    const all = Promise.all([job(1), job(2), job(3)]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await all).toEqual([1, 2, 3]);
    expect(starts).toEqual([0, 5000, 10000]);
  });

  it("keeps going after a failure", async () => {
    vi.useFakeTimers();
    const throttle = createThrottle(1000);
    const a = throttle(async () => { throw new Error("boom"); });
    const b = throttle(async () => "ok");
    await expect(a).rejects.toThrow("boom");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await b).toBe("ok");
  });
});

describe("createAksApi", () => {
  it("fetches history with browser UA and parses", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(fixture("history-29109-EUR.json")));
    const api = createAksApi({ throttleMs: 0, fetch: fetchMock as unknown as typeof fetch });
    const h = await api.getPriceHistory(29109, "EUR");
    expect(h.records.length).toBeGreaterThan(0);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(historyUrl(29109, "EUR"));
    expect((init.headers as Record<string, string>)["User-Agent"]).toMatch(/Mozilla/);
  });

  it("fetches the catalog", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(fixture("catalog-sample.json")));
    const api = createAksApi({ throttleMs: 0, fetch: fetchMock as unknown as typeof fetch });
    expect((await api.getCatalog()).length).toBeGreaterThan(500);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain("action=gameNames");
  });

  it("throws SourceError with status on HTTP error", async () => {
    const api = createAksApi({ throttleMs: 0, fetch: (async () => jsonResponse({}, 503)) as unknown as typeof fetch });
    await expect(api.getPriceHistory(1, "GBP")).rejects.toMatchObject({ name: "SourceError", source: "aks", status: 503 });
  });

  it("throws SourceError on network failure", async () => {
    const api = createAksApi({ throttleMs: 0, fetch: (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch });
    await expect(api.getCatalog()).rejects.toBeInstanceOf(SourceError);
  });

  it("throttles across getCatalog and getPriceHistory", async () => {
    vi.useFakeTimers();
    const times: number[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      times.push(Date.now());
      return jsonResponse(url.includes("gameNames") ? fixture("catalog-sample.json") : fixture("history-29109-EUR.json"));
    });
    const api = createAksApi({ throttleMs: 5000, fetch: fetchMock as unknown as typeof fetch });
    const p = Promise.all([api.getCatalog(), api.getPriceHistory(29109, "EUR")]);
    await vi.advanceTimersByTimeAsync(6000);
    await p;
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(5000);
    vi.useRealTimers();
  });
});
