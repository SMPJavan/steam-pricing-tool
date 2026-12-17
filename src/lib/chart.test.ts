import { describe, expect, it } from "vitest";
import { priceAtMs, rangeStartMs, toStepData } from "./chart";

const T = (d: string) => Date.parse(`${d}T00:00:00Z`);

describe("toStepData", () => {
  it("extends the last price to now", () => {
    expect(toStepData([{ t: "2026-01-01T00:00:00Z", price: 10 }], T("2026-02-01"))).toEqual([
      [T("2026-01-01"), 10],
      [T("2026-02-01"), 10],
    ]);
  });

  it("holds the price until a gap and breaks the line", () => {
    const pts = toStepData(
      [
        { t: "2026-01-01T00:00:00Z", price: 10 },
        { t: "2026-01-10T00:00:00Z", price: null },
        { t: "2026-01-20T00:00:00Z", price: 8 },
      ],
      T("2026-01-20"),
    );
    expect(pts).toEqual([
      [T("2026-01-01"), 10],
      [T("2026-01-10"), 10],
      [T("2026-01-10"), null],
      [T("2026-01-20"), 8],
    ]);
  });

  it("sorts input, collapses consecutive nulls and leaves trailing gap open", () => {
    const pts = toStepData(
      [
        { t: "2026-01-05T00:00:00Z", price: null },
        { t: "2026-01-01T00:00:00Z", price: 5 },
        { t: "2026-01-06T00:00:00Z", price: null },
      ],
      T("2026-02-01"),
    );
    expect(pts).toEqual([
      [T("2026-01-01"), 5],
      [T("2026-01-05"), 5],
      [T("2026-01-05"), null],
    ]);
  });

  it("handles empty input", () => {
    expect(toStepData([], 0)).toEqual([]);
  });
});

describe("priceAtMs", () => {
  const ev = [
    { t: "2026-01-01T00:00:00Z", price: 10 },
    { t: "2026-01-10T00:00:00Z", price: null },
    { t: "2026-01-20T00:00:00Z", price: 8 },
  ];
  it("returns the price in effect", () => {
    expect(priceAtMs(ev, T("2025-12-31"))).toBeNull();
    expect(priceAtMs(ev, T("2026-01-05"))).toBe(10);
    expect(priceAtMs(ev, T("2026-01-15"))).toBeNull();
    expect(priceAtMs(ev, T("2026-01-20"))).toBe(8);
  });
});

describe("rangeStartMs", () => {
  it("computes window starts", () => {
    const now = T("2026-12-15");
    expect(rangeStartMs("3M", now)).toBe(T("2026-09-15"));
    expect(rangeStartMs("1Y", now)).toBe(T("2025-12-15"));
    expect(rangeStartMs("All", now)).toBeNull();
  });
});
