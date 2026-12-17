import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compatibleKeyRegionIds, DEFAULT_REGION, parseKeyRegion, resolveRegion, SUPPORTED_COUNTRIES } from "./regions";
import type { AksHistory, Region } from "./types";

const fixtureRegions = (f: string): AksHistory["regions"] =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/aks/${f}`, import.meta.url), "utf8")).regions;

const DE: Region = { country: "DE", currency: "EUR" };
const GB: Region = { country: "GB", currency: "GBP" };
const US: Region = { country: "US", currency: "USD" };

describe("SUPPORTED_COUNTRIES", () => {
  it("maps currencies", () => {
    expect(SUPPORTED_COUNTRIES.DE).toBe("EUR");
    expect(SUPPORTED_COUNTRIES.BG).toBe("EUR");
    expect(SUPPORTED_COUNTRIES.HR).toBe("EUR");
    expect(SUPPORTED_COUNTRIES.GB).toBe("GBP");
    expect(SUPPORTED_COUNTRIES.US).toBe("USD");
    for (const c of ["EC", "SV", "PA", "PR"]) expect(SUPPORTED_COUNTRIES[c]).toBe("USD");
    expect(SUPPORTED_COUNTRIES.CH).toBeUndefined();
  });
});

describe("resolveRegion", () => {
  it("keeps supported countries", () => {
    expect(resolveRegion("FR")).toEqual({ country: "FR", currency: "EUR" });
    expect(resolveRegion("gb")).toEqual(GB);
    expect(resolveRegion(" pr ")).toEqual({ country: "PR", currency: "USD" });
  });
  it("maps unsupported European countries to EUR", () => {
    for (const c of ["CH", "NO", "SE", "DK", "PL", "CZ", "HU", "RO", "IS"]) expect(resolveRegion(c).currency).toBe("EUR");
    expect(resolveRegion("GI")).toEqual(GB);
  });
  it("maps the rest of the world to USD", () => {
    for (const c of ["CA", "MX", "BR", "JP", "AU", "IN"]) expect(resolveRegion(c)).toEqual(US);
  });
  it("defaults on missing / garbage input", () => {
    expect(resolveRegion(null)).toEqual(DEFAULT_REGION);
    expect(resolveRegion(undefined)).toEqual(DEFAULT_REGION);
    expect(resolveRegion("")).toEqual(DEFAULT_REGION);
    expect(resolveRegion("XYZ")).toEqual(DEFAULT_REGION);
  });
});

describe("parseKeyRegion", () => {
  it.each([
    ["Steam", "steam", false, "global"],
    ["Steam EU", "steam", false, "europe"],
    ["Steam EMEA", "steam", false, "europe"],
    ["Steam ROW", "steam", false, "row"],
    ["Steam UK", "steam", false, "uk"],
    ["Steam US", "steam", false, "na"],
    ["STEAM NA", "steam", false, "na"],
    ["STEAM CA", "steam", false, "other"],
    ["Steam Gift", "steam", true, null],
    ["Steam Gift EU", "steam", true, "europe"],
    ["Steam Gift EN lang.", "steam", true, "other"],
    ["Steam Gift EU English Only", "steam", true, "europe"],
    ["﻿Xbox/PC GLOBAL", "xbox", false, "global"],
    ["Epic Store", "epic", false, "global"],
    ["Rockstar Green Gift", "rockstar", true, null],
    ["Origin", null, false, "global"],
  ])("%s", (name, platform, gift, scope) => {
    const p = parseKeyRegion(name);
    expect(p.gift).toBe(gift);
    expect(p.scope).toBe(scope);
    if (platform) expect(p.platform).toBe(platform);
  });
});

describe("compatibleKeyRegionIds", () => {
  const names = (region: Region, regions: AksHistory["regions"], steamOnly = true) =>
    [...compatibleKeyRegionIds(region, regions, { steamOnly })].map((id) => regions[id]!.name).sort();

  it("Elden Ring EUR regions", () => {
    const r = fixtureRegions("history-29109-EUR.json");
    expect(names(DE, r)).toEqual(["Steam", "Steam EMEA", "Steam EU", "Steam Gift EU"]);
  });

  it("Elden Ring GBP regions include UK, exclude ROW", () => {
    const r = fixtureRegions("history-29109-GBP.json");
    expect(names(GB, r)).toEqual(["Steam", "Steam EMEA", "Steam EU", "Steam Gift EU", "Steam UK"]);
  });

  it("Elden Ring USD regions: global, US/NA, ROW; no EU, no CA", () => {
    const r = fixtureRegions("history-29109-USD.json");
    expect(names(US, r)).toEqual(["STEAM NA", "Steam", "Steam Gift NA", "Steam Gift ROW", "Steam ROW", "Steam US"]);
  });

  it("UK keys are not valid in EUR countries", () => {
    const r = fixtureRegions("history-29109-GBP.json");
    expect(names(DE, r)).not.toContain("Steam UK");
  });

  it("ignores non-Steam platforms by default", () => {
    const r = fixtureRegions("history-10539-EUR.json");
    expect(names(DE, r)).toEqual(["Steam", "Steam EU", "Steam Gift EU"]);
    expect(names(DE, r, false)).toEqual(
      ["Epic Store", "GOG EMEA", "GOG EU", "GOG Global", "Steam", "Steam EU", "Steam Gift EU", "XBOX/PC EU", "XBOX/PC EU English Only","﻿Xbox/PC GLOBAL"].sort(),
    );
  });

  it("RDR2: Rockstar keys only with steamOnly=false; lang-only gifts excluded", () => {
    const r = fixtureRegions("history-18688-EUR.json");
    expect(names(DE, r)).toEqual(["Steam", "Steam EU", "Steam Gift EU", "Steam Gift EU English Only"]);
    expect(names(DE, r, false)).toContain("Rockstar");
    expect(names(DE, r, false)).not.toContain("Rockstar ROW");
  });
});
