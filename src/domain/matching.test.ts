import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCatalogIndex, canonicalTitle, matchGame, normaliseTitle, searchCatalog, titleSimilarity } from "./matching";
import type { AksCatalogEntry } from "./types";

const sample: AksCatalogEntry[] = JSON.parse(
  readFileSync(new URL("../../test/fixtures/aks/catalog-sample.json", import.meta.url), "utf8"),
).games.map((g: AksCatalogEntry) => ({ id: g.id, name: g.name.trim() }));
const index = buildCatalogIndex(sample);

describe("normaliseTitle", () => {
  it.each([
    ["ELDEN RING", "elden ring"],
    ["The Witcher® 3: Wild Hunt", "the witcher 3 wild hunt"],
    ["DARK SOULS™ III", "dark souls iii"],
    ["Populous™ II: Trials of the Olympian Gods", "populous ii trials of the olympian gods"],
    ["Baldur's Gate 3", "baldurs gate 3"],
    ["Baldur&#039;s Gate 3", "baldurs gate 3"],
    ["Baldur’s Gate 3", "baldurs gate 3"],
    ["Doom & Destiny", "doom and destiny"],
    ["Pokémon Café Mix", "pokemon cafe mix"],
    ["  Half-Life:   Alyx ", "half life alyx"],
    ["Cyberpunk 2077 - Standard Edition", "cyberpunk 2077"],
    ["Hogwarts Legacy (PC) Steam Key", "hogwarts legacy"],
    ["Hades II", "hades ii"],
    ["0°N 0°W", "0 n 0 w"],
    ["S.T.A.L.K.E.R. 2: Heart of Chornobyl", "stalker 2 heart of chornobyl"],
    ["Sekiro™: Shadows Die Twice - GOTY Edition", "sekiro shadows die twice"],
    ["U.S. Navy Fighters", "us navy fighters"],
    ["Mr. Robot", "mr robot"],
    ["2048­", "2048"],
  ])("%s -> %s", (input, out) => {
    expect(normaliseTitle(input)).toBe(out);
  });

  it("keeps numerals distinct", () => {
    expect(normaliseTitle("Portal 2")).not.toBe(normaliseTitle("Portal"));
    expect(normaliseTitle("Dark Souls II")).not.toBe(normaliseTitle("Dark Souls III"));
  });

  it("does not strip edition names that are not standard", () => {
    expect(normaliseTitle("Elden Ring Deluxe Edition")).toBe("elden ring deluxe edition");
    expect(normaliseTitle("Portal 2 Steam Account")).toBe("portal 2 steam account");
  });
});

describe("canonicalTitle", () => {
  it("maps roman numerals II..XVI to arabic only as whole tokens", () => {
    expect(canonicalTitle("dark souls iii")).toBe("dark souls 3");
    expect(canonicalTitle("final fantasy vii rebirth")).toBe("final fantasy 7 rebirth");
    expect(canonicalTitle("grand theft auto v")).toBe("grand theft auto v");
    expect(canonicalTitle("civilization vi")).toBe("civilization 6");
    expect(canonicalTitle("vivid")).toBe("vivid");
  });
});

describe("titleSimilarity", () => {
  it("is 0 when numerals differ", () => {
    expect(titleSimilarity("dark souls 2 scholar of the first sin", "dark souls 3 scholar of the first sin")).toBe(0);
    expect(titleSimilarity("hades", "hades 2")).toBe(0);
  });
});

describe("matchGame", () => {
  const m = (name: string) => matchGame(name, index);

  it("exact matches recorded games", () => {
    expect(m("ELDEN RING")).toEqual({ aksId: 29109, aksName: "Elden Ring", confidence: "exact", score: 1 });
    expect(m("Cyberpunk 2077")?.aksId).toBe(10539);
    expect(m("Red Dead Redemption 2")?.aksId).toBe(18688);
    expect(m("Hogwarts Legacy")?.aksId).toBe(51780);
    expect(m("The Witcher® 3: Wild Hunt")).toMatchObject({ aksId: 867, confidence: "exact" });
    expect(m("Baldur's Gate 3")).toMatchObject({ aksId: 29331, confidence: "exact" });
  });

  it("does not confuse sequels or spin-offs", () => {
    expect(m("ELDEN RING NIGHTREIGN")?.aksId).toBe(180801);
    expect(m("Portal 2")?.aksId).toBe(158);
    expect(m("Hades II")?.aksName).toBe("Hades 2");
    expect(m("Hades")?.aksName).toBe("Hades");
    expect(m("Red Dead Redemption")?.aksId).toBe(176201);
  });

  it("treats roman/arabic equivalents as exact with slightly lower score", () => {
    expect(m("DARK SOULS™ III")).toMatchObject({ aksName: "Dark Souls 3", confidence: "exact", score: 0.99 });
    expect(m("FINAL FANTASY VII REBIRTH")).toMatchObject({ aksName: "FINAL FANTASY 7 REBIRTH", confidence: "exact" });
  });

  it("prefers the PC entry over console variants", () => {
    expect(m("Dark Souls Remastered")?.aksName).toBe("Dark Souls Remastered");
    expect(m("DOOM")?.aksId).toBe(28623);
  });

  it("matches DLC names with colons", () => {
    expect(m("Cyberpunk 2077: Phantom Liberty")?.aksId).toBe(120869);
    expect(m("The Witcher 3: Wild Hunt - Blood and Wine")?.aksId).toBe(10593);
    expect(m("DARK SOULS™ III - The Ringed City™")?.aksName).toBe("Dark Souls 3 The Ringed City");
  });

  it("fuzzy matches small spelling differences", () => {
    const r = m("Hogwart's Legacey");
    expect(r).toMatchObject({ aksId: 51780, confidence: "fuzzy" });
    expect(r!.score).toBeGreaterThanOrEqual(0.85);
    expect(r!.score).toBeLessThan(1);
    expect(m("Dark Souls Remasterd")).toMatchObject({ aksName: "Dark Souls Remastered", confidence: "fuzzy" });
  });

  it("returns null for unknown or too-different names", () => {
    expect(m("Totally Unknown Game Title 9000")).toBeNull();
    expect(m("Elden")).toBeNull();
    expect(m("")).toBeNull();
    expect(m("Dark Souls 4")).toBeNull();
  });

  it("is fast on a large catalog", () => {
    const big: AksCatalogEntry[] = [...sample];
    const word = (n: number) => (n.toString(36) + "qzx").slice(0, 3 + (n % 5));
    for (let i = 0; i < 215_000; i++) big.push({ id: 1_000_000 + i, name: `${word(i % 4000)} ${word(i)} Game ${i % 9}` });
    // a realistic hot bucket ("the ...")
    for (let i = 0; i < 10_000; i++) big.push({ id: 2_000_000 + i, name: `The ${word(i * 7)} Chronicles` });
    const t0 = performance.now();
    const idx = buildCatalogIndex(big);
    const t1 = performance.now();
    for (let i = 0; i < 100; i++) matchGame(i % 2 ? `The ${word(i)} Chronicels` : `${word(i)} Unknown Gmae`, idx);
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(3000);
    expect((t2 - t1) / 100).toBeLessThan(150);
  });
});

describe("searchCatalog", () => {
  it("ranks exact and prefix matches first, consoles after PC", () => {
    const r = searchCatalog(index, "elden ring", 5).map((e) => e.name);
    expect(r[0]).toBe("Elden Ring");
    expect(r.slice(1).every((n) => /nightreign|elden ring/i.test(n))).toBe(true);
    const pcFirst = searchCatalog(index, "dark souls 3", 3).map((e) => e.name);
    expect(pcFirst[0]).toBe("Dark Souls 3");
    expect(pcFirst.some((n) => /PS4|Xbox/.test(n))).toBe(false);
  });

  it("matches tokens in any order and partial last word", () => {
    const r = searchCatalog(index, "phantom cyberpunk").map((e) => e.id);
    expect(r).toContain(120869);
    expect(searchCatalog(index, "hogwarts leg", 1)[0]?.id).toBe(51780);
  });

  it("handles roman numerals in queries and respects limit", () => {
    expect(searchCatalog(index, "dark souls iii", 1)[0]?.name).toBe("Dark Souls 3");
    expect(searchCatalog(index, "dark", 3)).toHaveLength(3);
    expect(searchCatalog(index, "   ")).toEqual([]);
  });
});
