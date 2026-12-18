import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { putItem, updateItem } from "@/db/dynamo";
import { createTestDb, resetDb, type TestDb } from "@/db/testing";
import type { ItadPriceEvent } from "@/domain/types";
import { insertItadEvents, loadSteamSummaries } from "./itad";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(() => resetDb(t.db));

const NOW = new Date("2026-12-15T00:00:00Z");
const ev = (timestamp: string, price: number | null): ItadPriceEvent => ({
  timestamp, shopId: 61, shopName: "Steam", price, regular: 60, cut: price == null ? null : Math.round((1 - price / 60) * 100), currency: "GBP",
});

async function current(id: string, price: number, cut: number) {
  await updateItem(t.db, "itad_steam", `${id}#GB`, {
    current: { price, regular: 60, cut },
    currentFetchedAt: new Date().toISOString(),
  });
}

describe("loadSteamSummaries lows", () => {
  it("2-year low counts the price in effect when the window opened, not older lows", async () => {
    await insertItadEvents(t.db, "g", "GB", [
      ev("2023-01-01T00:00:00Z", 10), // all-time low, outside window
      ev("2024-06-01T00:00:00Z", 35), // in effect at window start (2024-12-15)
      ev("2025-11-01T00:00:00Z", 60),
      ev("2026-12-10T00:00:00Z", 30),
    ]);
    await current("g", 30, 50);
    const s = (await loadSteamSummaries(t.db, ["g"], "GB", NOW)).get("g")!;
    expect(s).toMatchObject({ low: 10, low2y: 30, atLow: false, at2yLow: true });
  });

  it("flags an all-time low only when on sale", async () => {
    await insertItadEvents(t.db, "a", "GB", [ev("2024-01-01T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("a", 20, 67);
    await insertItadEvents(t.db, "full", "GB", [ev("2024-01-01T00:00:00Z", 60)]);
    await current("full", 60, 0);
    const m = await loadSteamSummaries(t.db, ["a", "full"], "GB", NOW);
    expect(m.get("a")).toMatchObject({ atLow: true, at2yLow: true });
    expect(m.get("full")).toMatchObject({ low: 60, atLow: false, at2yLow: false });
  });

  it("never flags games whose history isn't cached yet", async () => {
    await current("nohist", 15, 75);
    expect((await loadSteamSummaries(t.db, ["nohist"], "GB", NOW)).get("nohist")).toMatchObject({
      low: 15, low2y: 15, atLow: false, at2yLow: false,
    });
  });
});

describe("loadSteamSummaries history coverage", () => {
  it("never flags an all-time low when history starts long after release, even at the minimum", async () => {
    await insertItadEvents(t.db, "late", "GB", [ev("2026-05-12T03:15:33Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("late", 20, 67);
    const s = (await loadSteamSummaries(t.db, ["late"], "GB", NOW, new Map([["late", "2024-05-30"]]))).get("late")!;
    expect(s).toMatchObject({
      low: 20, atLow: false, historyFrom: "2026-05-12T03:15:33.000Z", historyPartial: true,
    });
    // Released 2024-05-30: the 2-year window (from 2024-12-15) isn't covered either.
    expect(s.at2yLow).toBe(false);
  });

  it("allows up to 30 days between release and the first ITAD event", async () => {
    await insertItadEvents(t.db, "ok", "GB", [ev("2024-02-25T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("ok", 20, 67);
    await insertItadEvents(t.db, "gap", "GB", [ev("2024-03-05T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("gap", 20, 67);
    const m = await loadSteamSummaries(t.db, ["ok", "gap"], "GB", NOW, new Map([["ok", "2024-02-01"], ["gap", "2024-02-01"]]));
    expect(m.get("ok")).toMatchObject({ atLow: true, at2yLow: true, historyPartial: false });
    expect(m.get("gap")).toMatchObject({ atLow: false, at2yLow: true, historyPartial: true });
  });

  it("2-year rule: history must reach back to max(release, now - 2y) + 30 days", async () => {
    // Window opens 2024-12-15; history from 2025-01-10 is within 30 days of it, 2025-02-01 is not.
    await insertItadEvents(t.db, "near", "GB", [ev("2025-01-10T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("near", 20, 67);
    await insertItadEvents(t.db, "far", "GB", [ev("2025-02-01T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("far", 20, 67);
    // Released inside the window: coverage is measured from release instead.
    await insertItadEvents(t.db, "new", "GB", [ev("2025-07-20T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("new", 20, 67);
    const rel = new Map([["near", "2018-01-01"], ["far", "2018-01-01"], ["new", "2025-07-01"]]);
    const m = await loadSteamSummaries(t.db, ["near", "far", "new"], "GB", NOW, rel);
    expect(m.get("near")).toMatchObject({ atLow: false, at2yLow: true, historyPartial: true });
    expect(m.get("far")).toMatchObject({ atLow: false, at2yLow: false, historyPartial: true });
    expect(m.get("new")).toMatchObject({ atLow: true, at2yLow: true, historyPartial: false });
  });

  it("assumes complete history when the release date is unknown", async () => {
    await insertItadEvents(t.db, "u", "GB", [ev("2026-06-01T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 20)]);
    await current("u", 20, 67);
    const m = await loadSteamSummaries(t.db, ["u"], "GB", NOW, new Map([["u", null]]));
    expect(m.get("u")).toMatchObject({ atLow: true, at2yLow: true, historyPartial: false });
    expect((await loadSteamSummaries(t.db, ["u"], "GB", NOW)).get("u")).toMatchObject({ atLow: true });
  });

  it("is not partial without cached history", async () => {
    await current("nohist", 15, 75);
    const m = await loadSteamSummaries(t.db, ["nohist"], "GB", NOW, new Map([["nohist", "2020-01-01"]]));
    expect(m.get("nohist")).toMatchObject({ historyFrom: null, historyPartial: false, atLow: false });
  });
});

describe("loadSteamSummaries current price dates", () => {
  const snapshot = (appid: number, checkedAt: string, saleEndsAt: string | null, events: [string, number, number, number][]) =>
    putItem(t.db, "steam_prices", { pk: `${appid}#GB`, checkedAt, observed: true, saleEndsAt, currency: "GBP", events });

  it("since = first event of the trailing run at the current price; until = Steam's sale end", async () => {
    await insertItadEvents(t.db, "s", "GB", [
      ev("2026-01-01T00:00:00Z", 60),
      ev("2026-12-01T00:00:00Z", 30),
      ev("2026-12-05T00:00:00Z", 30), // same price again: still part of the run
    ]);
    await snapshot(1, "2026-12-14T00:00:00Z", "2026-12-20T00:00:00Z", []);
    const s = (await loadSteamSummaries(t.db, ["s"], "GB", NOW, new Map(), new Map([["s", [1]]]))).get("s")!;
    expect(s).toMatchObject({ current: 30, currentSince: "2026-12-01T00:00:00.000Z", currentUntil: "2026-12-20T00:00:00.000Z" });
  });

  it("no end date at the regular price; since unknown when the history's latest price isn't the current one", async () => {
    await insertItadEvents(t.db, "r", "GB", [ev("2026-01-01T00:00:00Z", 60)]);
    await current("r", 60, 0);
    await insertItadEvents(t.db, "x", "GB", [ev("2026-01-01T00:00:00Z", 60)]);
    await current("x", 20, 67);
    const m = await loadSteamSummaries(t.db, ["r", "x"], "GB", NOW);
    expect(m.get("r")).toMatchObject({ currentSince: "2026-01-01T00:00:00.000Z", currentUntil: null });
    expect(m.get("x")).toMatchObject({ current: 20, currentSince: null, currentUntil: null });
  });

  it("a sale that has ended: back to regular since the sale's end", async () => {
    await insertItadEvents(t.db, "e", "GB", [ev("2026-01-01T00:00:00Z", 60), ev("2026-12-01T00:00:00Z", 30)]);
    await snapshot(2, "2026-12-05T00:00:00Z", "2026-12-10T00:00:00Z", []);
    const s = (await loadSteamSummaries(t.db, ["e"], "GB", NOW, new Map(), new Map([["e", [2]]]))).get("e")!;
    expect(s).toMatchObject({ current: 60, cut: 0, currentSince: "2026-12-10T00:00:00.000Z", currentUntil: null });
  });
});

describe("loadSteamSummaries matching low", () => {
  it("reports when Steam was last at the matched low", async () => {
    await insertItadEvents(t.db, "m", "GB", [
      ev("2025-01-01T00:00:00Z", 60),
      ev("2025-06-01T00:00:00Z", 20),
      ev("2025-06-08T00:00:00Z", 60),
      ev("2026-12-10T00:00:00Z", 20),
    ]);
    await current("m", 20, 67);
    expect((await loadSteamSummaries(t.db, ["m"], "GB", NOW)).get("m")).toMatchObject({
      matchesLow: true,
      matchedLowSeen: { from: "2025-06-01T00:00:00.000Z", to: "2025-06-08T00:00:00.000Z" },
    });
  });
});
