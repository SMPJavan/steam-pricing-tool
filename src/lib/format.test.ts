import { describe, expect, it } from "vitest";
import { countryName, formatCut, formatDate, formatPct, formatPrice, localeForRegion } from "./format";

const clean = (s: string) => s.replace(/ | /g, " ");

describe("formatPrice", () => {
  it("formats GBP, EUR and USD with two decimals", () => {
    expect(formatPrice(12.5, "GBP", "en-GB")).toBe("£12.50");
    expect(formatPrice(59.99, "USD", "en-US")).toBe("$59.99");
    expect(formatPrice(9, "EUR", "en-IE")).toBe("€9.00");
  });

  it("respects locale conventions", () => {
    expect(clean(formatPrice(1234.5, "EUR", "de-DE"))).toBe("1.234,50 €");
  });

  it("returns the fallback for missing values", () => {
    expect(formatPrice(null, "GBP")).toBe("—");
    expect(formatPrice(undefined, "GBP")).toBe("—");
    expect(formatPrice(Number.NaN, "GBP", "en-GB", "n/a")).toBe("n/a");
  });

  it("formats zero (free) as a price", () => {
    expect(formatPrice(0, "GBP", "en-GB")).toBe("£0.00");
  });
});

describe("formatCut / formatPct", () => {
  it("formats discount badges", () => {
    expect(formatCut(75)).toBe("-75%");
    expect(formatCut(0)).toBe("");
    expect(formatCut(null)).toBe("");
  });

  it("rounds percentages and keeps sign", () => {
    expect(formatPct(33.333)).toBe("33%");
    expect(formatPct(-12.6)).toBe("-13%");
    expect(formatPct(null)).toBe("—");
  });
});

describe("formatDate / localeForRegion / countryName", () => {
  it("formats ISO dates in UTC", () => {
    expect(formatDate("2026-03-07T23:30:00Z")).toBe("7 Mar 2026");
    expect(formatDate("garbage")).toBe("");
  });

  it("derives an English regional locale", () => {
    expect(localeForRegion({ country: "de" })).toBe("en-DE");
  });

  it("names countries", () => {
    expect(countryName("GB")).toBe("United Kingdom");
    expect(countryName("de")).toBe("Germany");
  });
});
