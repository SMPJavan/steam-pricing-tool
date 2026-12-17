import { describe, expect, it } from "vitest";
import type { AksHistory } from "@/domain/types";
import { approxSteamSeries } from "./detail";
import { editionIdsFor, loadedSeries } from "./overview";

const GB = { country: "GB", currency: "GBP" } as const;

// Shape of Soulmask's AKS data: official "Steam" merchant, coarse yearly records, Early Access as its own edition.
const history: AksHistory = {
  aksId: 165860,
  currency: "GBP",
  merchants: { "1": { id: 1, name: "Steam" }, "9": { id: 9, name: "Loaded" } },
  editions: { "1": { id: "1", name: "Standard Edition" }, "5": { id: "5", name: "Early Access" } },
  regions: { "2": { id: "2", name: "Steam" } },
  records: [
    { merchantId: 1, editionId: "1", regionId: "2", price: 22.49, start: "2024-05-31T00:00:00Z", end: "2024-12-31T00:00:00Z" },
    { merchantId: 1, editionId: "5", regionId: "2", price: 19.99, start: "2025-01-01T00:00:00Z", end: "2025-12-31T00:00:00Z" },
    { merchantId: 1, editionId: "5", regionId: "2", price: 17.49, start: "2026-01-01T00:00:00Z", end: "2026-04-09T00:00:00Z" },
    { merchantId: 1, editionId: "5", regionId: "2", price: 22.49, start: "2026-04-10T00:00:00Z", end: "2026-06-11T00:00:00Z" },
    { merchantId: 1, editionId: "1", regionId: "2", price: 9.99, start: "2026-06-12T00:00:00Z", end: null },
    { merchantId: 9, editionId: "1", regionId: "2", price: 5, start: "2024-06-01T00:00:00Z", end: null },
  ],
};

describe("approxSteamSeries", () => {
  it("covers only the time before ITAD's first Steam event and ends with a null there", () => {
    const s = approxSteamSeries(history, GB, "2026-05-12T03:15:33.000Z")!;
    expect(s).toMatchObject({ id: "aks:steam", kind: "steam", label: "Steam (approx., AllKeyShop)", approximate: true });
    expect(s.events).toEqual([
      { t: "2024-05-31T00:00:00.000Z", price: 22.49 },
      { t: "2025-01-01T00:00:00.000Z", price: 19.99 },
      { t: "2026-01-01T00:00:00.000Z", price: 17.49 },
      { t: "2026-04-10T00:00:00.000Z", price: 22.49 },
      { t: "2026-05-12T03:15:33.000Z", price: null },
    ]);
    // Later (ITAD-covered) and other-merchant prices don't leak into the approximate low.
    expect(s.low).toEqual({ t: "2026-01-01T00:00:00.000Z", price: 17.49 });
  });

  it("returns null without a Steam merchant or without earlier prices", () => {
    expect(approxSteamSeries({ ...history, merchants: { "9": { id: 9, name: "Loaded" } } }, GB, "2026-05-12T00:00:00Z")).toBeNull();
    expect(approxSteamSeries(history, GB, "2024-05-01T00:00:00Z")).toBeNull();
  });
});

describe("editionIdsFor / loadedSeries", () => {
  const withEa: AksHistory = {
    ...history,
    editions: { ...history.editions, "3": { id: "3", name: "Deluxe" } },
    records: [
      ...history.records,
      // Loaded sold Early Access keys before 1.0 (Soulmask: edition "5" in April 2026).
      { merchantId: 9, editionId: "5", regionId: "2", price: 4, start: "2024-01-01T00:00:00Z", end: "2024-05-31T00:00:00Z" },
      { merchantId: 9, editionId: "3", regionId: "2", price: 30, start: "2024-06-01T00:00:00Z", end: null },
    ],
  };

  it("folds Early Access editions into the default edition only", () => {
    expect(editionIdsFor(withEa, "1")).toEqual(new Set(["1", "5"]));
    expect(editionIdsFor(withEa, "3")).toEqual(new Set(["3"]));
    expect(editionIdsFor(withEa, "5")).toEqual(new Set(["5"]));
  });

  it("Loaded's default series includes Early Access records", () => {
    expect(loadedSeries(withEa, GB, "1").events).toEqual([
      { t: "2024-01-01T00:00:00.000Z", price: 4 },
      { t: "2024-06-01T00:00:00.000Z", price: 5 },
    ]);
    expect(loadedSeries(withEa, GB, "3").events.map((e) => e.price)).toEqual([30]);
  });
});
