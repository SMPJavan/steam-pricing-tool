// In-memory fake service layer for MOCK_DATA=1 (UI development without Postgres / API keys).
// Same signatures as src/services/index.ts. Must not import pg or anything that does.
import { ProfileNotFoundError } from "@/domain/ports";
import { cents, previousLow, seriesLowFlags } from "@/domain/series";
import type { AksCatalogEntry, Currency, GameMatch, PriceSeries, Region, SeriesEvent, SteamSearchResult } from "@/domain/types";
import type { GameDetailResponse, OverviewResponse, OverviewRow, RowState } from "@/services/types";
import type { Services } from "./services";

const DAY = 86_400_000;
const LOADED_HISTORY_START = Date.parse("2026-03-07T00:00:00Z");
const PRIVATE_STEAM_ID = "76561190000000000";
/** Profile "stale": normal wishlist, but ITAD is reported as unreachable (cached prices). */
const STALE_STEAM_ID = "76561190000000002";
/** Seconds between simulated AKS job completions. */
const JOB_SECONDS = 2;

interface MockGame {
  appid: number;
  name: string;
  state: RowState;
  regular: number; // EUR/USD base price
  currentCut: number; // Steam discount right now
  aksId: number | null;
  match: GameMatch | null;
  /** Reseller price as a fraction of the Steam regular price. */
  resellerFactor: number;
  /** Starts pending; becomes ready as the simulated worker progresses. */
  pending?: boolean;
  /** ITAD's Steam history starts this many days ago (long after release): earlier prices come from AKS, approximate. */
  itadFromDays?: number;
}

/** Legacy unhashed store asset path (what the real service falls back to). */
const steamAsset = (appid: number, file: string) =>
  `https://shared.steamstatic.com/store_item_assets/steam/apps/${appid}/${file}`;

const REVIEW_BANDS: [number, string][] = [
  [95, "Overwhelmingly Positive"], [80, "Very Positive"], [70, "Mostly Positive"],
  [40, "Mixed"], [20, "Mostly Negative"], [0, "Very Negative"],
];

/** Deterministic fake review summary; unreleased games have none. */
function mockReview(g: MockGame): OverviewRow["review"] {
  if (g.state === "unreleased") return null;
  const percent = 35 + (g.appid % 63);
  const label = REVIEW_BANDS.find(([min]) => percent >= min)![1];
  return { label, percent, count: 500 + (g.appid % 90_000) };
}

const exact = (aksId: number, aksName: string): GameMatch => ({ aksId, aksName, confidence: "exact", score: 1 });

const GAMES: MockGame[] = [
  { appid: 1245620, name: "ELDEN RING", state: "priced", regular: 59.99, currentCut: 0, aksId: 29109, match: exact(29109, "Elden Ring"), resellerFactor: 0.55 },
  { appid: 1091500, name: "Cyberpunk 2077", state: "priced", regular: 59.99, currentCut: 50, aksId: 10539, match: exact(10539, "Cyberpunk 2077"), resellerFactor: 0.4 },
  { appid: 1174180, name: "Red Dead Redemption 2", state: "priced", regular: 59.99, currentCut: 75, aksId: 18688, match: exact(18688, "Red Dead Redemption 2"), resellerFactor: 0.3, itadFromDays: 200 },
  {
    appid: 990080,
    name: "Hogwarts Legacy",
    state: "priced",
    regular: 59.99,
    currentCut: 0,
    aksId: 51781,
    match: { aksId: 51781, aksName: "Hogwarts Legacy Digital Deluxe", confidence: "fuzzy", score: 0.78 },
    resellerFactor: 0.45,
  },
  { appid: 1086940, name: "Baldur's Gate 3", state: "priced", regular: 59.99, currentCut: 0, aksId: 61234, match: exact(61234, "Baldur's Gate 3"), resellerFactor: 0.75, pending: true },
  { appid: 1716740, name: "Starfield", state: "priced", regular: 69.99, currentCut: 40, aksId: 40112, match: exact(40112, "Starfield"), resellerFactor: 0.5, pending: true },
  { appid: 1145350, name: "Hades II", state: "priced", regular: 29.99, currentCut: 0, aksId: 70321, match: exact(70321, "Hades II"), resellerFactor: 0.8, pending: true },
  { appid: 413150, name: "Stardew Valley", state: "priced", regular: 13.99, currentCut: 0, aksId: 5122, match: exact(5122, "Stardew Valley"), resellerFactor: 0.6 },
  { appid: 2420110, name: "Obscure Pixel Odyssey", state: "priced", regular: 9.99, currentCut: 20, aksId: null, match: null, resellerFactor: 0 },
  { appid: 730, name: "Counter-Strike 2", state: "free", regular: 0, currentCut: 0, aksId: null, match: null, resellerFactor: 0 },
  { appid: 1030300, name: "Hollow Knight: Silksong II", state: "unreleased", regular: 0, currentCut: 0, aksId: 88001, match: exact(88001, "Hollow Knight Silksong II"), resellerFactor: 0 },
  { appid: 2990000, name: "Project Nebula (Unannounced)", state: "unreleased", regular: 0, currentCut: 0, aksId: null, match: null, resellerFactor: 0 },
  { appid: 1000010, name: "Delisted Racing Classic", state: "no_data", regular: 0, currentCut: 0, aksId: null, match: null, resellerFactor: 0 },
];

const CATALOG: AksCatalogEntry[] = [
  ...GAMES.filter((g) => g.match).map((g) => ({ id: g.match!.aksId, name: g.match!.aksName })),
  { id: 51780, name: "Hogwarts Legacy" },
  { id: 51782, name: "Hogwarts Legacy Deluxe Edition" },
  { id: 90001, name: "Obscure Pixel Odyssey" },
  { id: 90002, name: "Pixel Odyssey Remastered" },
  { id: 90003, name: "Delisted Racing Classic" },
  { id: 90004, name: "Elden Ring Nightreign" },
  { id: 90005, name: "Elden Ring Shadow of the Erdtree" },
  { id: 90006, name: "Cyberpunk 2077 Phantom Liberty" },
  { id: 90007, name: "Red Dead Online" },
  { id: 90008, name: "Starfield Shattered Space" },
  { id: 90009, name: "Hades" },
  { id: 90010, name: "Hollow Knight" },
  { id: 90011, name: "Project Nebula" },
];

// ---------- in-memory state ----------

// Kept on globalThis: each Next route bundle gets its own module instance, and dev HMR re-evaluates modules.
const mockState = ((globalThis as { __sptMockState?: MockState }).__sptMockState ??= {
  manualMatches: new Map(),
  overviewStarted: new Map(),
});
interface MockState {
  manualMatches: Map<number, number | null>; // appid -> aksId
  overviewStarted: Map<string, number>; // steamId -> ms when simulated jobs started
}
const { manualMatches, overviewStarted } = mockState;

function effectiveMatch(g: MockGame): GameMatch | null {
  if (manualMatches.has(g.appid)) {
    const id = manualMatches.get(g.appid)!;
    if (id == null) return g.match;
    const entry = CATALOG.find((c) => c.id === id);
    return { aksId: id, aksName: entry?.name ?? `AKS #${id}`, confidence: "manual", score: 1 };
  }
  return g.match;
}

// ---------- deterministic fake series ----------

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const currencyScale: Record<Currency, number> = { EUR: 1, USD: 1, GBP: 0.85 };
const round99 = (v: number) => Math.max(0.49, Math.floor(v) + 0.99);
const round2 = (v: number) => Math.round(v * 100) / 100;
const iso = (ms: number) => new Date(ms).toISOString();
const startOfDay = (ms: number) => Math.floor(ms / DAY) * DAY;

interface CutEvent extends SeriesEvent {
  cut: number;
}

/** Official-store style: regular price with periodic sales of increasing depth. */
function officialEvents(seed: number, regular: number, now: number, finalCut: number): CutEvent[] {
  const r = rng(seed);
  const start = startOfDay(now - 730 * DAY);
  const events: CutEvent[] = [{ t: iso(start), price: regular, cut: 0 }];
  const cuts = [10, 20, 25, 33, 40, 50, 60, 75];
  let t = start + Math.floor(30 + r() * 60) * DAY;
  let depth = 0;
  while (t < now - 21 * DAY) {
    const cut = cuts[Math.min(cuts.length - 1, depth + Math.floor(r() * 3))]!;
    events.push({ t: iso(t), price: round2(regular * (1 - cut / 100)), cut });
    events.push({ t: iso(t + Math.floor(7 + r() * 10) * DAY), price: regular, cut: 0 });
    depth = Math.min(cuts.length - 3, depth + (r() < 0.5 ? 1 : 0));
    t += Math.floor(60 + r() * 70) * DAY;
  }
  if (finalCut > 0) {
    events.push({ t: iso(startOfDay(now - 3 * DAY)), price: round2(regular * (1 - finalCut / 100)), cut: finalCut });
  }
  return events;
}

/** Reseller style: noisy price changes every few days from the Loaded history start, with one gap. */
function resellerEvents(seed: number, base: number, now: number, from = LOADED_HISTORY_START): SeriesEvent[] {
  const r = rng(seed);
  const events: SeriesEvent[] = [];
  let t = from;
  const gapAt = from + Math.floor((now - from) * 0.45);
  let gapDone = false;
  while (t < now) {
    if (!gapDone && t >= gapAt) {
      events.push({ t: iso(t), price: null });
      t += Math.floor(5 + r() * 6) * DAY;
      gapDone = true;
      continue;
    }
    events.push({ t: iso(t), price: round2(base * (0.85 + r() * 0.3)) });
    t += Math.floor(3 + r() * 15) * DAY;
  }
  return events;
}

function lowOf(events: SeriesEvent[]): { t: string; price: number } | null {
  let low: { t: string; price: number } | null = null;
  for (const e of events) if (e.price != null && (!low || e.price < low.price)) low = { t: e.t, price: e.price };
  return low;
}

function lastPrice(events: SeriesEvent[]): number | null {
  return events.length ? (events[events.length - 1]!.price ?? null) : null;
}

const EDITIONS = [
  { id: "1", name: "Standard Edition" },
  { id: "2", name: "Deluxe Edition" },
];

interface MockSteamHistory {
  from: string | null;
  partial: boolean;
}

function buildSeries(
  g: MockGame,
  region: Region,
  editionId: string,
  now: number,
): { series: PriceSeries[]; steamCut: number; steamHistory: MockSteamHistory } {
  const scale = currencyScale[region.currency];
  const currency = region.currency;
  const series: PriceSeries[] = [];
  const match = effectiveMatch(g);
  let steamCut = 0;
  let steamHistory: MockSteamHistory = { from: null, partial: false };

  if (g.state === "priced") {
    const regular = round99(g.regular * scale);
    let steam = officialEvents(g.appid, regular, now, g.currentCut);
    steamCut = steam[steam.length - 1]!.cut;
    const strip = (ev: CutEvent[]): SeriesEvent[] => ev.map(({ t, price }) => ({ t, price }));
    let approx: SeriesEvent[] = [];
    if (g.itadFromDays) {
      // ITAD knows only the tail; AKS "Steam" supplies the (coarse) earlier part, ending where ITAD starts.
      const cutoff = startOfDay(now - g.itadFromDays * DAY);
      const before = steam.filter((e) => Date.parse(e.t) < cutoff);
      const atCutoff = before.at(-1)!;
      approx = [...strip(before), { t: iso(cutoff), price: null }];
      steam = [{ ...atCutoff, t: iso(cutoff) }, ...steam.filter((e) => Date.parse(e.t) > cutoff)];
    }
    steamHistory = { from: steam[0]!.t, partial: approx.length > 0 };
    series.push({
      id: "itad:61",
      label: "Steam",
      kind: "steam",
      defaultVisible: true,
      currency,
      events: strip(steam),
      low: lowOf(steam),
      url: `https://store.steampowered.com/app/${g.appid}/`,
    });
    if (approx.length) {
      series.push({
        id: "aks:steam",
        label: "Steam (approx., AllKeyShop)",
        kind: "steam",
        defaultVisible: true,
        currency,
        events: approx,
        low: lowOf(approx),
        approximate: true,
      });
    }
    const gog = strip(officialEvents(g.appid * 7 + 1, regular, now, 0));
    series.push({ id: "itad:35", label: "GOG", kind: "official", defaultVisible: false, currency, events: gog, low: lowOf(gog), url: "https://www.gog.com/" });
    const humble = strip(officialEvents(g.appid * 13 + 5, round99(regular * 1.02), now, 0));
    series.push({ id: "itad:37", label: "Humble Store", kind: "official", defaultVisible: false, currency, events: humble, low: lowOf(humble), url: "https://www.humblebundle.com/store" });
  }

  const hasReseller = match && (g.state === "priced" || (g.state === "unreleased" && g.aksId != null));
  if (hasReseller) {
    const editionFactor = editionId === "2" ? 1.4 : 1;
    const base = g.state === "unreleased" ? 49.99 * scale * 0.8 : round99(g.regular * scale) * (g.resellerFactor || 0.6);
    const from = g.state === "unreleased" ? startOfDay(now - 60 * DAY) : LOADED_HISTORY_START;
    const ev = resellerEvents(match.aksId + Number(editionId), base * editionFactor, now, from);
    series.push({
      id: "aks:9",
      label: "Loaded",
      kind: "reseller",
      defaultVisible: true,
      currency,
      events: ev,
      low: lowOf(ev),
      url: "https://www.loaded.com/",
    });
  }
  return { series, steamCut, steamHistory };
}

const links = (appid: number) => ({
  steam: `https://store.steampowered.com/app/${appid}/`,
  steamdb: `https://steamdb.info/app/${appid}/`,
});

/** Start of the trailing run of events at the current price (events are change points). */
function sinceOf(events: { t: string; price: number | null }[], current: number | null): string | null {
  let i = events.length;
  while (current != null && i > 0 && events[i - 1]!.price != null && cents(events[i - 1]!.price!) === cents(current)) i--;
  return events[i]?.t ?? null;
}

function mockSteamPrices(
  events: SeriesEvent[],
  current: number | null,
  regular: number | null,
  cut: number | null,
  low: number | null,
  now: number,
  history: MockSteamHistory,
): NonNullable<OverviewRow["steam"]> {
  const since = now - 2 * 365.25 * 86_400_000;
  const before = events.filter((e) => Date.parse(e.t) < since).at(-1);
  const window = [before, ...events.filter((e) => Date.parse(e.t) >= since)]
    .map((e) => e?.price)
    .filter((p): p is number => p != null);
  const low2y = window.length ? Math.min(...window) : low;
  const onSale = current != null && (cut ?? 0) > 0;
  const prev = previousLow(events.map((e) => e.price).reverse(), current);
  return {
    current,
    regular,
    cut,
    low,
    low2y,
    atLow: !history.partial && onSale && (prev == null || cents(current) < cents(prev)),
    matchesLow: !history.partial && onSale && prev != null && cents(current) === cents(prev),
    at2yLow: onSale && low2y != null && current <= low2y && (!history.from || Date.parse(history.from) <= since + 30 * DAY),
    historyFrom: history.from,
    currentSince: sinceOf(events, current),
    currentUntil: onSale ? new Date(now + 5 * DAY).toISOString() : null,
    historyPartial: history.partial,
  };
}

// ---------- service functions ----------

export async function resolveProfile(input: string): Promise<{ steamId: string }> {
  const raw = input.trim();
  if (!raw || /notfound|doesnotexist/i.test(raw)) throw new ProfileNotFoundError(raw);
  const id64 = raw.match(/(\d{17})/);
  if (id64) return { steamId: id64[1]! };
  const vanity = raw.match(/steamcommunity\.com\/id\/([^/?#]+)/i)?.[1] ?? raw;
  if (/^private$/i.test(vanity)) return { steamId: PRIVATE_STEAM_ID };
  if (/^stale$/i.test(vanity)) return { steamId: STALE_STEAM_ID };
  let h = 0;
  for (const ch of vanity.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { steamId: `7656119${String(h).padStart(10, "0").slice(0, 10)}` };
}

export async function getOverview(steamId: string, region: Region, opts?: { refresh?: boolean }): Promise<OverviewResponse> {
  const now = Date.now();
  if (steamId === PRIVATE_STEAM_ID) {
    return { steamId, region, status: "private", wishlistFetchedAt: null, progress: { done: 0, total: 0 }, rows: [], sourceErrors: [] };
  }
  if (opts?.refresh || !overviewStarted.has(steamId)) overviewStarted.set(steamId, now);
  const started = overviewStarted.get(steamId)!;
  const completedJobs = Math.floor((now - started) / 1000 / JOB_SECONDS);

  const queued = GAMES.filter((g) => g.state !== "free" && effectiveMatch(g));
  const pendingOrder = queued.filter((g) => g.pending);
  const total = queued.length;
  const done = Math.min(total, total - pendingOrder.length + completedJobs);

  const rows: OverviewRow[] = GAMES.map((g, i) => {
    const match = effectiveMatch(g);
    const { series, steamHistory } = buildSeries(g, region, "1", now);
    const steamS = series.find((s) => s.kind === "steam" && !s.approximate);
    const loaded = series.find((s) => s.kind === "reseller");
    const isPending = g.pending === true && pendingOrder.indexOf(g) >= completedJobs;

    const resellerStatus: OverviewRow["resellerStatus"] =
      g.state === "free" ? "skipped" : !match ? "unmatched" : isPending ? "pending" : "ready";

    const steamCurrent = steamS ? lastPrice(steamS.events) : null;
    // Highest listed price = regular (the first event may be mid-sale when ITAD's history starts late).
    const listed = steamS?.events.map((e) => e.price).filter((p): p is number => p != null) ?? [];
    const steamRegular = listed.length ? Math.max(...listed) : null;
    const steamCut = steamCurrent != null && steamRegular ? Math.round((1 - steamCurrent / steamRegular) * 100) : null;

    const reseller =
      resellerStatus === "ready" && loaded
        ? {
            current: lastPrice(loaded.events),
            shopName: "Loaded",
            low: loaded.low?.price ?? null,
            ...seriesLowFlags(loaded.events, new Date(now)),
          }
        : resellerStatus === "pending"
          ? { current: null, shopName: null, low: null, atLow: false, matchesLow: false, at2yLow: false }
          : null;

    const savingPct =
      steamCurrent && reseller?.current != null ? ((steamCurrent - reseller.current) / steamCurrent) * 100 : null;

    return {
      appid: g.appid,
      name: g.name,
      imageUrl: steamAsset(g.appid, "capsule_231x87.jpg"),
      review: mockReview(g),
      priority: i,
      state: g.state,
      steam:
        g.state === "free"
          ? { current: 0, regular: 0, cut: 0, low: 0, low2y: 0, atLow: false, matchesLow: false, at2yLow: false, historyFrom: null, currentSince: null, currentUntil: null, historyPartial: false }
          : steamS
            ? mockSteamPrices(steamS.events, steamCurrent, steamRegular, steamCut, steamS.low?.price ?? null, now, steamHistory)
            : null,
      reseller,
      savingPct,
      match,
      resellerStatus,
      links: links(g.appid),
    };
  });

  return {
    steamId,
    region,
    status: "ok",
    wishlistFetchedAt: new Date(started).toISOString(),
    progress: { done, total },
    rows,
    sourceErrors: steamId === STALE_STEAM_ID ? ["itad"] : [],
  };
}

export async function getGameDetail(appid: number, region: Region, editionId?: string): Promise<GameDetailResponse> {
  const g = GAMES.find((x) => x.appid === appid);
  if (!g) {
    return {
      appid,
      name: `App ${appid}`,
      imageUrl: steamAsset(appid, "header.jpg"),
      region,
      state: "no_data",
      series: [],
      steamHistory: { from: null, partial: false },
      editions: [],
      selectedEditionId: "1",
      match: null,
      links: links(appid),
      sourceErrors: [],
    };
  }
  const match = effectiveMatch(g);
  const selected = EDITIONS.some((e) => e.id === editionId) ? editionId! : "1";
  const { series, steamHistory } = buildSeries(g, region, selected, Date.now());
  return {
    appid,
    name: g.name,
    imageUrl: steamAsset(g.appid, "header.jpg"),
    region,
    state: g.state,
    series,
    steamHistory,
    editions: match ? EDITIONS : [],
    selectedEditionId: selected,
    match,
    links: {
      ...links(appid),
      ...(match ? { aks: `https://www.allkeyshop.com/blog/catalogue/search-${encodeURIComponent(match.aksName)}/` } : {}),
    },
    sourceErrors: [],
  };
}

export async function searchAksCatalog(query: string, limit = 20): Promise<AksCatalogEntry[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  return CATALOG.filter((c) => words.every((w) => c.name.toLowerCase().includes(w))).slice(0, limit);
}

export async function setManualMatch(appid: number, aksId: number | null): Promise<void> {
  if (aksId == null) manualMatches.delete(appid);
  else manualMatches.set(appid, aksId);
}

export async function searchGames(query: string, region: Region): Promise<SteamSearchResult[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const scale = currencyScale[region.currency];
  return GAMES.filter((g) => g.name.toLowerCase().includes(q))
    .slice(0, 10)
    .map((g) => {
      const priced = g.state === "priced";
      const regular = priced ? round99(g.regular * scale) : null;
      return {
        appid: g.appid,
        name: g.name,
        imageUrl: steamAsset(g.appid, "capsule_231x87.jpg"),
        price: regular == null ? null : round2(regular * (1 - g.currentCut / 100)),
        regular,
        currency: priced ? region.currency : null,
      };
    });
}

export async function getProfileCountry(steamId: string): Promise<string | null> {
  return steamId.endsWith("1") ? "US" : null;
}

// Compile-time check that the mock matches the real service signatures.
const _contract: Services = {
  resolveProfile,
  getOverview,
  getGameDetail,
  searchGames,
  searchAksCatalog,
  setManualMatch,
  getProfileCountry,
};
void _contract;
