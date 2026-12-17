import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseHistory } from "@/sources/aks";
import { compatibleKeyRegionIds } from "./regions";
import { buildResellerSeries, historicalLow, itadEventsToSeries, priceAt } from "./series";
import type { AksHistory, AksRecord, ItadPriceEvent } from "./types";

const rec = (p: Partial<AksRecord> & Pick<AksRecord, "price" | "start" | "end">): AksRecord => ({
  merchantId: 9,
  editionId: "1",
  regionId: "a",
  ...p,
});
const hist = (records: AksRecord[]): AksHistory => ({
  aksId: 1,
  currency: "EUR",
  merchants: { "9": { id: 9, name: "Loaded" } },
  editions: { "1": { id: "1", name: "Standard Edition" } },
  regions: { a: { id: "a", name: "Steam" }, b: { id: "b", name: "Steam EU" }, c: { id: "c", name: "Steam ROW" } },
  records,
});
const opts = { merchantId: 9, editionIds: new Set(["1"]), compatibleRegionIds: new Set(["a", "b"]), label: "Loaded", defaultVisible: true };
const D = (d: string) => `${d}T00:00:00.000Z`;

describe("buildResellerSeries", () => {
  it("builds step events with closing null and metadata", () => {
    const s = buildResellerSeries(hist([rec({ price: 10, start: "2026-01-01T10:00:00Z", end: "2026-01-03T09:00:00Z" })]), opts);
    expect(s).toMatchObject({ id: "aks:9", label: "Loaded", kind: "reseller", defaultVisible: true, currency: "EUR" });
    expect(s.events).toEqual([{ t: D("2026-01-01"), price: 10 }, { t: D("2026-01-04"), price: null }]);
    expect(s.low).toEqual({ t: D("2026-01-01"), price: 10 });
  });

  it("open record has no closing null", () => {
    const s = buildResellerSeries(hist([rec({ price: 10, start: "2026-01-01T10:00:00Z", end: null })]), opts);
    expect(s.events).toEqual([{ t: D("2026-01-01"), price: 10 }]);
  });

  it("takes the min across overlapping compatible regions and ignores incompatible ones", () => {
    const s = buildResellerSeries(
      hist([
        rec({ price: 20, start: "2026-01-01T00:00:00Z", end: "2026-01-10T00:00:00Z" }),
        rec({ regionId: "b", price: 15, start: "2026-01-03T00:00:00Z", end: "2026-01-05T00:00:00Z" }),
        rec({ regionId: "c", price: 1, start: "2026-01-01T00:00:00Z", end: "2026-01-10T00:00:00Z" }),
      ]),
      opts,
    );
    expect(s.events).toEqual([
      { t: D("2026-01-01"), price: 20 },
      { t: D("2026-01-03"), price: 15 },
      { t: D("2026-01-06"), price: 20 },
      { t: D("2026-01-11"), price: null },
    ]);
    expect(s.low?.price).toBe(15);
  });

  it("filters by merchant and edition", () => {
    const s = buildResellerSeries(
      hist([
        rec({ merchantId: 47, price: 1, start: "2026-01-01T00:00:00Z", end: null }),
        rec({ editionId: "7", price: 2, start: "2026-01-01T00:00:00Z", end: null }),
      ]),
      opts,
    );
    expect(s.events).toEqual([]);
    expect(s.low).toBeNull();
  });

  it("combines several edition ids into one series (e.g. Standard + Early Access), min price per day", () => {
    const s = buildResellerSeries(
      hist([
        rec({ editionId: "5", price: 18, start: "2026-01-01T00:00:00Z", end: "2026-01-09T00:00:00Z" }),
        rec({ editionId: "1", price: 25, start: "2026-01-10T00:00:00Z", end: null }),
        rec({ editionId: "7", price: 2, start: "2026-01-01T00:00:00Z", end: null }),
      ]),
      { ...opts, editionIds: new Set(["1", "5"]) },
    );
    expect(s.events).toEqual([{ t: D("2026-01-01"), price: 18 }, { t: D("2026-01-10"), price: 25 }]);
    expect(s.low).toEqual({ t: D("2026-01-01"), price: 18 });
  });

  it("holds each record until the next one however far apart, then null after the last closed record", () => {
    const s = buildResellerSeries(
      hist([
        rec({ price: 45, start: "2026-09-04T07:00:00Z", end: "2026-09-04T07:00:00Z" }),
        rec({ price: 44, start: "2026-09-18T07:00:00Z", end: "2026-09-18T07:00:00Z" }),
        rec({ price: 40, start: "2026-12-01T07:00:00Z", end: "2026-12-01T07:00:00Z" }),
      ]),
      opts,
    );
    expect(s.events).toEqual([
      { t: D("2026-09-04"), price: 45 },
      { t: D("2026-09-18"), price: 44 },
      { t: D("2026-12-01"), price: 40 },
      { t: D("2026-12-02"), price: null },
    ]);
  });

  it("merges consecutive equal prices", () => {
    const s = buildResellerSeries(
      hist([
        rec({ price: 10, start: "2026-01-01T00:00:00Z", end: "2026-01-01T23:00:00Z" }),
        rec({ price: 10, start: "2026-01-02T00:10:00Z", end: "2026-01-02T23:00:00Z" }),
        rec({ price: 12, start: "2026-01-03T00:10:00Z", end: null }),
      ]),
      opts,
    );
    expect(s.events).toEqual([{ t: D("2026-01-01"), price: 10 }, { t: D("2026-01-03"), price: 12 }]);
  });

  it("works on the recorded Elden Ring fixture (Loaded, standard edition, DE)", () => {
    const json = JSON.parse(readFileSync(new URL("../../test/fixtures/aks/history-29109-EUR.json", import.meta.url), "utf8"));
    const h = parseHistory(29109, "EUR", json);
    const ids = compatibleKeyRegionIds({ country: "DE", currency: "EUR" }, h.regions);
    const s = buildResellerSeries(h, { ...opts, compatibleRegionIds: ids });
    expect(s.events[0]).toEqual({ t: D("2026-03-07"), price: 32.19 });
    expect(s.events.at(-1)).toEqual({ t: D("2026-11-27"), price: 32.99 });
    expect(s.low).toEqual({ t: D("2026-04-03"), price: 26.09 });
    for (let i = 1; i < s.events.length; i++) {
      expect(s.events[i]!.t > s.events[i - 1]!.t).toBe(true);
      expect(s.events[i]!.price).not.toBe(s.events[i - 1]!.price);
    }
  });
});

const ev = (p: Partial<ItadPriceEvent> & Pick<ItadPriceEvent, "timestamp" | "price">): ItadPriceEvent => ({
  shopId: 61,
  shopName: "Steam",
  regular: 60,
  cut: 0,
  currency: "EUR",
  ...p,
});

describe("itadEventsToSeries", () => {
  const region = { country: "DE", currency: "EUR" } as const;

  it("groups by shop, Steam first and visible", () => {
    const s = itadEventsToSeries(
      [
        ev({ shopId: 35, shopName: "GOG", timestamp: "2026-02-01T00:00:00Z", price: 30 }),
        ev({ timestamp: "2026-02-01T00:00:00Z", price: 30 }),
        ev({ timestamp: "2026-01-01T00:00:00Z", price: 60 }),
        ev({ shopId: 16, shopName: "Epic Game Store", timestamp: "2026-01-01T00:00:00Z", price: 50 }),
      ],
      region,
    );
    expect(s.map((x) => [x.id, x.label, x.kind, x.defaultVisible])).toEqual([
      ["itad:61", "Steam", "steam", true],
      ["itad:16", "Epic Game Store", "official", false],
      ["itad:35", "GOG", "official", false],
    ]);
    expect(s[0]!.events).toEqual([
      { t: "2026-01-01T00:00:00.000Z", price: 60 },
      { t: "2026-02-01T00:00:00.000Z", price: 30 },
    ]);
    expect(s[0]!.low).toEqual({ t: "2026-02-01T00:00:00.000Z", price: 30 });
    expect(s.every((x) => x.currency === "EUR")).toBe(true);
  });

  it("emits null events for delisting (price null) and keeps low over listed prices", () => {
    const s = itadEventsToSeries(
      [
        ev({ timestamp: "2026-01-01T00:00:00Z", price: 60 }),
        ev({ timestamp: "2026-02-01T00:00:00Z", price: null, regular: null, cut: null }),
        ev({ timestamp: "2026-03-01T00:00:00Z", price: null, regular: null, cut: null }),
        ev({ timestamp: "2026-04-01T00:00:00Z", price: 40 }),
      ],
      region,
    );
    expect(s[0]!.events).toEqual([
      { t: "2026-01-01T00:00:00.000Z", price: 60 },
      { t: "2026-02-01T00:00:00.000Z", price: null },
      { t: "2026-04-01T00:00:00.000Z", price: 40 },
    ]);
    expect(s[0]!.low).toEqual({ t: "2026-04-01T00:00:00.000Z", price: 40 });
  });

  it("drops leading nulls and handles empty input", () => {
    expect(itadEventsToSeries([], region)).toEqual([]);
    const s = itadEventsToSeries([ev({ timestamp: "2026-01-01T00:00:00Z", price: null }), ev({ timestamp: "2026-02-01T00:00:00Z", price: 5 })], region);
    expect(s[0]!.events).toEqual([{ t: "2026-02-01T00:00:00.000Z", price: 5 }]);
  });
});

describe("historicalLow", () => {
  it("returns min non-null, earliest on ties", () => {
    expect(
      historicalLow([
        { t: "2026-01-01T00:00:00Z", price: 10 },
        { t: "2026-01-02T00:00:00Z", price: null },
        { t: "2026-01-03T00:00:00Z", price: 5 },
        { t: "2026-01-04T00:00:00Z", price: 5 },
      ]),
    ).toEqual({ t: "2026-01-03T00:00:00Z", price: 5 });
    expect(historicalLow([{ t: "2026-01-01T00:00:00Z", price: null }])).toBeNull();
    expect(historicalLow([])).toBeNull();
  });
});

describe("priceAt", () => {
  const events = [
    { t: "2026-01-01T00:00:00.000Z", price: 10 },
    { t: "2026-01-05T00:00:00.000Z", price: null },
    { t: "2026-01-10T00:00:00.000Z", price: 8 },
  ];
  it("returns the price in effect", () => {
    expect(priceAt(events, new Date("2025-12-31T00:00:00Z"))).toBeNull();
    expect(priceAt(events, new Date("2026-01-01T00:00:00Z"))).toBe(10);
    expect(priceAt(events, new Date("2026-01-04T23:59:59Z"))).toBe(10);
    expect(priceAt(events, new Date("2026-01-06T00:00:00Z"))).toBeNull();
    expect(priceAt(events, new Date("2027-01-01T00:00:00Z"))).toBe(8);
    expect(priceAt([], new Date())).toBeNull();
  });
});
