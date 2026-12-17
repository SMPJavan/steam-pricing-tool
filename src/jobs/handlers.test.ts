import { describe, expect, it } from "vitest";
import type { AksRecord } from "@/domain/types";
import { dedupeAksRecords, dedupeCatalog } from "./handlers";

const rec = (o: Partial<AksRecord>): AksRecord => ({
  merchantId: 9, editionId: "1", regionId: "2", price: 30,
  start: "2026-03-07T00:00:00Z", end: "2026-03-08T00:00:00Z", ...o,
});

describe("dedupeAksRecords", () => {
  it("collapses records sharing merchant/edition/region/start", () => {
    const out = dedupeAksRecords([rec({}), rec({ price: 28 }), rec({ regionId: "3" })]);
    expect(out).toHaveLength(2);
    expect(out.find((r) => r.regionId === "2")?.price).toBe(28);
  });

  it("prefers the longer interval, open records first", () => {
    const out = dedupeAksRecords([rec({ price: 10 }), rec({ price: 40, end: null }), rec({ price: 20, end: "2026-04-01T00:00:00Z" })]);
    expect(out).toEqual([rec({ price: 40, end: null })]);
  });

  it("treats equivalent timestamp strings as the same start", () => {
    expect(dedupeAksRecords([rec({}), rec({ start: "2026-03-07T00:00:00.000Z" })])).toHaveLength(1);
  });
});

describe("dedupeCatalog", () => {
  it("keeps one entry per id", () => {
    expect(dedupeCatalog([{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 1, name: "A2" }])).toEqual([
      { id: 1, name: "A2" },
      { id: 2, name: "B" },
    ]);
  });
});
