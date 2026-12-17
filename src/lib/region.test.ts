import { describe, expect, it, vi } from "vitest";

// resolveRegion is owned by the domain layer; stub it so these tests cover precedence only.
vi.mock("@/domain/regions", () => ({
  resolveRegion: (c: string | null | undefined) =>
    c === "US" ? { country: "US", currency: "USD" } : c === "DE" ? { country: "DE", currency: "EUR" } : { country: "GB", currency: "GBP" },
}));

import {
  acceptLanguageCountry,
  detectRegion,
  ipCountry,
  needsProfileCountry,
  normaliseCountry,
  pickCountry,
} from "./region";

const h = (rec: Record<string, string>) => new Headers(rec);

describe("pickCountry precedence", () => {
  it("cookie beats everything", () => {
    const r = pickCountry({
      cookie: "de",
      headers: h({ "cf-ipcountry": "US", "accept-language": "fr-FR" }),
      profileCountry: "SE",
    });
    expect(r).toEqual({ country: "DE", source: "cookie" });
  });

  it("IP header beats profile and Accept-Language", () => {
    const r = pickCountry({ headers: h({ "x-vercel-ip-country": "US", "accept-language": "fr-FR" }), profileCountry: "SE" });
    expect(r).toEqual({ country: "US", source: "ip" });
  });

  it("checks IP headers in order cf > vercel > x-country-code", () => {
    expect(ipCountry(h({ "cf-ipcountry": "FR", "x-vercel-ip-country": "US" }))).toBe("FR");
    expect(ipCountry(h({ "x-country-code": "IE" }))).toBe("IE");
    expect(ipCountry({ "X-Country-Code": "it" })).toBe("IT");
  });

  it("ignores placeholder IP codes (XX / Tor T1)", () => {
    const r = pickCountry({ headers: h({ "cf-ipcountry": "XX" }), profileCountry: "US" });
    expect(r.source).toBe("profile");
    expect(pickCountry({ headers: h({ "cf-ipcountry": "T1" }) }).source).toBe("default");
  });

  it("profile beats Accept-Language", () => {
    const r = pickCountry({ headers: h({ "accept-language": "fr-FR" }), profileCountry: "us" });
    expect(r).toEqual({ country: "US", source: "profile" });
  });

  it("falls back to Accept-Language, then default", () => {
    expect(pickCountry({ headers: h({ "accept-language": "de-AT,de;q=0.9" }) })).toEqual({
      country: "AT",
      source: "accept-language",
    });
    expect(pickCountry({ headers: h({ "accept-language": "de" }) })).toEqual({ country: null, source: "default" });
    expect(pickCountry({})).toEqual({ country: null, source: "default" });
  });

  it("invalid cookie is ignored", () => {
    expect(pickCountry({ cookie: "nope", profileCountry: "DE" }).source).toBe("profile");
  });
});

describe("acceptLanguageCountry", () => {
  it("uses q weights and skips tags without a region", () => {
    expect(acceptLanguageCountry("en;q=1, fr-CA;q=0.5, en-US;q=0.8")).toBe("US");
    expect(acceptLanguageCountry("zh-Hant-TW")).toBe("TW");
    expect(acceptLanguageCountry("es-419, es-ES;q=0.5")).toBe("ES");
    expect(acceptLanguageCountry("en-GB;q=0")).toBeNull();
    expect(acceptLanguageCountry(null)).toBeNull();
  });
});

describe("normaliseCountry", () => {
  it("uppercases valid codes and rejects junk", () => {
    expect(normaliseCountry(" gb ")).toBe("GB");
    expect(normaliseCountry("GBR")).toBeNull();
    expect(normaliseCountry("ZZ")).toBeNull();
    expect(normaliseCountry(undefined)).toBeNull();
  });
});

describe("needsProfileCountry", () => {
  it("is true only without cookie or IP signal", () => {
    expect(needsProfileCountry({ headers: h({ "accept-language": "en-US" }) })).toBe(true);
    expect(needsProfileCountry({ cookie: "DE" })).toBe(false);
    expect(needsProfileCountry({ headers: h({ "cf-ipcountry": "US" }) })).toBe(false);
  });
});

describe("detectRegion", () => {
  it("always resolves through resolveRegion", () => {
    expect(detectRegion({ cookie: "US" })).toEqual({ region: { country: "US", currency: "USD" }, source: "cookie" });
    expect(detectRegion({})).toEqual({ region: { country: "GB", currency: "GBP" }, source: "default" });
  });
});
