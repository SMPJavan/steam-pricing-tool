"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OverviewResponse, OverviewRow } from "@/services/types";
import { formatCut, formatDate, formatPct, formatPrice, localeForRegion } from "@/lib/format";
import FixMatchDialog from "./FixMatchDialog";
import SourceErrorBanner from "./SourceErrorBanner";
import { saveWishlistUrl } from "@/lib/wishlist-url";
import { apiFetch } from "@/lib/api-client";

const POLL_MS = 3000;

type SortKey =
  | "priority"
  | "name"
  | "review"
  | "steam"
  | "steamSince"
  | "steamUntil"
  | "reseller"
  | "steamLow"
  | "resellerLow"
  | "match";
type SortDir = "asc" | "desc";

const sortValue: Record<SortKey, (r: OverviewRow) => number | string | null> = {
  priority: (r) => r.priority,
  name: (r) => r.name.toLowerCase(),
  review: (r) => r.review?.percent ?? null,
  steam: (r) => (r.state === "free" ? 0 : (r.steam?.current ?? null)),
  steamSince: (r) => r.steam?.currentSince ?? null,
  steamUntil: (r) => r.steam?.currentUntil ?? null,
  reseller: (r) => r.reseller?.current ?? null,
  steamLow: (r) => (r.state === "free" ? 0 : (r.steam?.low ?? null)),
  resellerLow: (r) => r.reseller?.low ?? null,
  // Most trustworthy first: manual, exact, fuzzy, then unmatched.
  match: (r) => (!r.match ? 3 : r.match.confidence === "manual" ? 0 : r.match.confidence === "exact" ? 1 : 2),
};

const REVIEW_FILTERS: [number, string][] = [
  [0, "Any"],
  [95, "95%+ Overwhelmingly Positive"],
  [80, "80%+ Very Positive"],
  [70, "70%+ Mostly Positive"],
  [40, "40%+ Mixed or better"],
];
const DISCOUNT_FILTERS = [0, 25, 50, 75, 90];

const parsePrice = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Current Steam price OR current cheapest reseller price falls within [min, max] (either bound optional). */
function inPriceRange(r: OverviewRow, minText: string, maxText: string): boolean {
  const min = parsePrice(minText);
  const max = parsePrice(maxText);
  if (min == null && max == null) return true;
  const steam = r.state === "free" ? 0 : (r.steam?.current ?? null);
  return [steam, r.reseller?.current ?? null].some(
    (p) => p != null && (min == null || p >= min) && (max == null || p <= max),
  );
}

/**
 * Steam sells it and either beats the reseller or no reseller price exists (not on Loaded / not matched).
 * Reseller data still loading or failed doesn't count.
 */
type LowKind = "atl" | "match" | "2y";
type Lows =
  | { atLow: boolean; matchesLow: boolean; matchedLowSeen?: { from: string; to: string } | null; at2yLow: boolean }
  | null
  | undefined;

/** Which low tag a price gets: one per price, most notable first. */
function lowKindOf(s: Lows): LowKind | null {
  return s?.atLow ? "atl" : s?.matchesLow ? "match" : s?.at2yLow ? "2y" : null;
}

/** The Steam price's low (drives the low filters). */
const lowKind = (r: OverviewRow) => lowKindOf(r.steam);

const LOW_LABELS: Record<LowKind, string> = { atl: "All-time low", match: "Matching low", "2y": "2-year low" };
const LOW_CLASSES: Record<LowKind, string> = { atl: "low-atl", match: "low-match", "2y": "low-2y" };
const LOW_TITLES: Record<LowKind, (where: string) => string> = {
  atl: (where) => `Cheaper than it has ever been ${where}`,
  match: (where) => `Same as its previous all-time low ${where}`,
  "2y": (where) => `Lowest price ${where} in the last 2 years`,
};

/** Matching low: when the price was last at that low, e.g. "; last seen 11 Aug – 18 Aug 2025". */
function lastSeenNote(kind: LowKind, lows: Lows): string {
  const seen = kind === "match" ? lows?.matchedLowSeen : null;
  if (!seen) return "";
  const from = formatDate(seen.from);
  const to = formatDate(seen.to);
  return from === to ? `; last seen ${from}` : `; last seen ${from} – ${to}`;
}

function LowTag({ lows, where }: { lows: Lows; where: string }) {
  const kind = lowKindOf(lows);
  if (!kind) return null;
  return (
    <span className="sub">
      <span className={`badge ${LOW_CLASSES[kind]}`} title={LOW_TITLES[kind](where) + lastSeenNote(kind, lows)}>
        {LOW_LABELS[kind]}
      </span>
    </span>
  );
}

function cheaperOnSteam(r: OverviewRow): boolean {
  if (r.state !== "priced" || r.steam?.current == null) return false;
  if (r.reseller?.current != null) return (r.savingPct ?? 0) < 0;
  return r.resellerStatus === "ready" || r.resellerStatus === "unmatched";
}

/**
 * Reseller's current price is below Steam's all-time low. Needs Steam history that covers the game's
 * lifetime (same rule as the all-time-low tag), otherwise the "low" isn't trustworthy.
 */
function beatsSteamBest(r: OverviewRow): boolean {
  const reseller = r.reseller?.current;
  const s = r.steam;
  if (reseller == null || !s || s.low == null || !s.historyFrom || s.historyPartial) return false;
  return reseller < s.low;
}

/** Larger of Steam's current cut and the reseller's saving against Steam's regular price, in %. */
function bestDiscount(r: OverviewRow): number {
  const steamCut = r.steam?.cut ?? 0;
  const regular = r.steam?.regular;
  const reseller = r.reseller?.current;
  const resellerCut = regular && reseller != null ? (1 - reseller / regular) * 100 : 0;
  return Math.max(steamCut, resellerCut);
}

// ---------- filter state <-> URL query ----------

interface FilterParams {
  q: string;
  pmin: string;
  pmax: string;
  rev: number;
  disc: number;
  sale: boolean;
  cheaper: boolean;
  steamCheaper: boolean;
  beats: boolean;
  atl: boolean;
  mlow: boolean;
  low2y: boolean;
  sort: { key: SortKey; dir: SortDir };
}

/** Sort menu labels (phones, where the column headers are hidden). */
const SORT_LABELS: Record<SortKey, string> = {
  priority: "Wishlist order",
  name: "Name",
  review: "Reviews",
  steam: "Steam price",
  steamSince: "Price since",
  steamUntil: "Sale ends",
  steamLow: "Steam low",
  reseller: "Cheapest reseller",
  resellerLow: "Reseller low",
  match: "Match",
};

const SORT_KEYS: SortKey[] = [
  "priority",
  "name",
  "review",
  "steam",
  "steamSince",
  "steamUntil",
  "reseller",
  "steamLow",
  "resellerLow",
  "match",
];
const DEFAULT_SORT = { key: "priority" as SortKey, dir: "asc" as SortDir };
const FLAGS = ["sale", "cheaper", "steamCheaper", "beats", "atl", "mlow", "low2y"] as const;

function readFilterParams(query: string): FilterParams {
  const p = new URLSearchParams(query);
  const num = (k: string) => (Number.isFinite(Number(p.get(k))) ? Number(p.get(k)) : 0);
  const key = p.get("sort") as SortKey | null;
  const flags = Object.fromEntries(FLAGS.map((f) => [f, p.get(f) === "1"])) as Record<(typeof FLAGS)[number], boolean>;
  return {
    q: p.get("q") ?? "",
    pmin: p.get("pmin") ?? "",
    pmax: p.get("pmax") ?? "",
    rev: num("rev"),
    disc: num("disc"),
    ...flags,
    sort: key && SORT_KEYS.includes(key) ? { key, dir: p.get("dir") === "desc" ? "desc" : "asc" } : DEFAULT_SORT,
  };
}

/** replaceState (not router navigation): no re-render or history entry per keystroke. */
function writeFilterParams(steamId: string, f: FilterParams) {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set("q", f.q);
  if (f.pmin) p.set("pmin", f.pmin);
  if (f.pmax) p.set("pmax", f.pmax);
  if (f.rev) p.set("rev", String(f.rev));
  if (f.disc) p.set("disc", String(f.disc));
  for (const flag of FLAGS) if (f[flag]) p.set(flag, "1");
  if (f.sort.key !== DEFAULT_SORT.key || f.sort.dir !== DEFAULT_SORT.dir) {
    p.set("sort", f.sort.key);
    p.set("dir", f.sort.dir);
  }
  const qs = p.toString();
  const path = `/u/${steamId}`;
  const url = `${path}${qs ? `?${qs}` : ""}`;
  // Right after a link navigation the address bar may still show the previous page; only rewrite it
  // once it's on the wishlist (the link's own href already carries the query).
  if (window.location.pathname === path && url !== `${path}${window.location.search}`) {
    window.history.replaceState(window.history.state, "", url);
  }
  saveWishlistUrl(steamId, url);
}

// Table scroll position, per wishlist, for the current tab only.
const scrollKey = (steamId: string) => `spt:scroll:${steamId}`;

function readScroll(steamId: string): { top: number; left: number } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(scrollKey(steamId)) ?? "null");
    return v && typeof v.top === "number" && typeof v.left === "number" ? v : null;
  } catch {
    return null;
  }
}

function saveScroll(steamId: string, el: HTMLElement) {
  try {
    sessionStorage.setItem(scrollKey(steamId), JSON.stringify({ top: el.scrollTop, left: el.scrollLeft }));
  } catch {
    // storage unavailable: scroll just won't be restored
  }
}

/** Case- and accent-insensitive, punctuation-agnostic text for name search. */
function normaliseQuery(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function compareRows(a: OverviewRow, b: OverviewRow, key: SortKey, dir: SortDir): number {
  const va = sortValue[key](a);
  const vb = sortValue[key](b);
  // Missing values always sort last, regardless of direction.
  if (va === null && vb === null) return a.priority - b.priority;
  if (va === null) return 1;
  if (vb === null) return -1;
  const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
  return (dir === "asc" ? c : -c) || a.priority - b.priority;
}

export default function Overview({ steamId, initialQuery = "" }: { steamId: string; initialQuery?: string }) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Filters/sort live in the URL query so Back from a game page, refresh and shared links restore them.
  const [initial] = useState(() => readFilterParams(initialQuery));
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>(initial.sort);
  const [onSale, setOnSale] = useState(initial.sale);
  // "Cheaper at reseller" and "Cheaper on Steam" are mutually exclusive: ticking one clears the other.
  const [cheaper, setCheaperState] = useState(initial.cheaper);
  const [cheaperSteam, setCheaperSteamState] = useState(initial.steamCheaper && !initial.cheaper);
  const setCheaper = (v: boolean) => {
    setCheaperState(v);
    if (v) setCheaperSteamState(false);
  };
  const setCheaperSteam = (v: boolean) => {
    setCheaperSteamState(v);
    if (v) setCheaperState(false);
  };
  const [query, setQuery] = useState(initial.q);
  const [priceMin, setPriceMin] = useState(initial.pmin);
  const [priceMax, setPriceMax] = useState(initial.pmax);
  const [minReview, setMinReview] = useState(initial.rev);
  const [minDiscount, setMinDiscount] = useState(initial.disc);
  const [beatsBest, setBeatsBest] = useState(initial.beats);
  const [atLow, setAtLow] = useState(initial.atl);
  const [matchLow, setMatchLow] = useState(initial.mlow);
  const [at2yLow, setAt2yLow] = useState(initial.low2y);
  // Phones: filters fold away behind a toggle (always shown on wider screens, see .filters in globals.css).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const tableRef = useRef<HTMLDivElement | null>(null);
  const scrollRestored = useRef(false);

  useEffect(() => {
    writeFilterParams(steamId, {
      q: query, pmin: priceMin, pmax: priceMax, rev: minReview, disc: minDiscount, sale: onSale, cheaper,
      steamCheaper: cheaperSteam, beats: beatsBest, atl: atLow, mlow: matchLow, low2y: at2yLow, sort,
    });
  }, [steamId, query, priceMin, priceMax, minReview, minDiscount, onSale, cheaper, cheaperSteam, beatsBest, atLow, matchLow, at2yLow, sort]);
  const [fixing, setFixing] = useState<OverviewRow | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(
    async (refresh = false) => {
      if (timer.current) clearTimeout(timer.current);
      const seq = ++requestSeq.current;
      try {
        const res = await apiFetch(`/api/overview?steamId=${steamId}${refresh ? "&refresh=1" : ""}`, { cache: "no-store" });
        if (seq !== requestSeq.current) return;
        if (res.status === 404) {
          setError("Steam profile not found.");
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as OverviewResponse;
        if (seq !== requestSeq.current) return;
        setData(json);
        setError(null);
        if (json.status === "ok" && json.progress.done < json.progress.total) {
          timer.current = setTimeout(() => void load(), POLL_MS);
        }
      } catch (e) {
        if (seq !== requestSeq.current) return;
        setError(`Could not load the wishlist (${e instanceof Error ? e.message : "error"}). Retrying…`);
        timer.current = setTimeout(() => void load(), POLL_MS * 3);
      }
    },
    [steamId],
  );

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      requestSeq.current++;
    };
  }, [load]);

  async function onRefresh() {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }

  const rows = useMemo(() => {
    if (!data) return [];
    const terms = normaliseQuery(query).split(" ").filter(Boolean);
    return data.rows
      .filter((r) => {
        if (!terms.length) return true;
        const name = normaliseQuery(r.name);
        return terms.every((t) => name.includes(t));
      })
      .filter((r) => inPriceRange(r, priceMin, priceMax))
      .filter((r) => !minReview || (r.review?.percent ?? -1) >= minReview)
      .filter((r) => !minDiscount || bestDiscount(r) >= minDiscount)
      .filter((r) => !onSale || (r.steam?.cut ?? 0) > 0)
      .filter((r) => !cheaper || (r.savingPct ?? 0) > 0)
      .filter((r) => !cheaperSteam || cheaperOnSteam(r))
      .filter((r) => !beatsBest || beatsSteamBest(r))
      // Low filters match the tags: "2-year low" excludes all-time lows; selecting both shows either.
      .filter((r) => {
        if (!atLow && !matchLow && !at2yLow) return true;
        const kind = lowKind(r);
        return (atLow && kind === "atl") || (matchLow && kind === "match") || (at2yLow && kind === "2y");
      })
      .sort((a, b) => compareRows(a, b, sort.key, sort.dir));
  }, [data, query, priceMin, priceMax, minReview, minDiscount, onSale, cheaper, cheaperSteam, beatsBest, atLow, matchLow, at2yLow, sort]);

  function toggleSort(key: SortKey) {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "review" ? "desc" : "asc" }));
  }

  if (!data) {
    return (
      <div className="stack">
        <h1>Wishlist</h1>
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : (
          <p aria-live="polite">
            <span className="spinner" aria-hidden="true" /> Loading wishlist…
          </p>
        )}
        {error === "Steam profile not found." && <Link href="/">Try another profile</Link>}
      </div>
    );
  }

  if (data.status === "private") return <PrivateWishlist onRetry={onRefresh} busy={refreshing} />;

  const currency = data.region.currency;
  const locale = localeForRegion(data.region);
  const price = (v: number | null | undefined) => formatPrice(v, currency, locale);
  const { done, total } = data.progress;
  const unmatched = data.rows.filter((r) => r.resellerStatus === "unmatched").length;

  const activeFilters = [
    query.trim(), priceMin, priceMax, minReview, minDiscount, onSale, cheaper, cheaperSteam, beatsBest, atLow, matchLow, at2yLow,
  ].filter(Boolean).length;

  const sortHeader = (k: SortKey, label: string, num = false) => {
    const active = sort.key === k;
    return (
      <th key={k} scope="col" className={num ? "num" : undefined} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" className="sort" onClick={() => toggleSort(k)}>
          {label}
          <span aria-hidden="true">{active ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}</span>
        </button>
      </th>
    );
  };

  return (
    <div className="stack fill-viewport">
      <div className="row wishlist-head" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>Wishlist</h1>
        <div className="row">
          <div
            className="progress"
            aria-live="polite"
            title="Games whose Loaded price history has been fetched. Excludes free games and games not found in AllKeyShop's catalogue."
          >
            <label htmlFor="loaded-progress">
              Loaded prices: {done} of {total} matched games{unmatched > 0 && <> · {unmatched} not matched</>}
            </label>
            <progress id="loaded-progress" max={Math.max(total, 1)} value={total ? done : 1} />
          </div>
          <button type="button" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <p className="muted small" style={{ margin: 0 }}>
        SteamID {data.steamId} · {data.rows.length} games · prices in {currency}
        {data.wishlistFetchedAt && <> · wishlist fetched {new Date(data.wishlistFetchedAt).toLocaleString()}</>}
      </p>
      <SourceErrorBanner sources={data.sourceErrors} />
      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}

      <div className="row mobile-controls">
        <button
          type="button"
          className="filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls="wishlist-filters"
          onClick={() => setFiltersOpen((o) => !o)}
        >
          Filters{activeFilters > 0 && <span className="badge neutral">{activeFilters}</span>}
          <span aria-hidden="true">{filtersOpen ? " ▴" : " ▾"}</span>
        </button>
        <label className="row mobile-sort">
          <span className="sr-only">Sort by</span>
          <select value={sort.key} onChange={(e) => setSort({ key: e.target.value as SortKey, dir: sort.dir })}>
            {SORT_KEYS.map((k) => (
              <option key={k} value={k}>
                {SORT_LABELS[k]}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={sort.dir === "asc" ? "Ascending; switch to descending" : "Descending; switch to ascending"}
            onClick={() => setSort({ key: sort.key, dir: sort.dir === "asc" ? "desc" : "asc" })}
          >
            {sort.dir === "asc" ? "▲" : "▼"}
          </button>
        </label>
        {activeFilters > 0 && (
          <span className="muted small">
            {rows.length} of {data.rows.length}
          </span>
        )}
      </div>

      <div id="wishlist-filters" className={`filters stack${filtersOpen ? " open" : ""}`}>
      <fieldset className="row" style={{ border: "none", padding: 0, margin: 0 }}>
        <legend className="sr-only">Filters</legend>
        <input
          type="search"
          className="table-search"
          placeholder="Search games…"
          aria-label="Search games by name"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="row" style={{ gap: 4 }}>
          <input type="checkbox" checked={onSale} onChange={(e) => setOnSale(e.target.checked)} /> On sale
        </label>
        <label className="row" style={{ gap: 4 }}>
          <input type="checkbox" checked={cheaper} onChange={(e) => setCheaper(e.target.checked)} /> Cheaper at reseller
        </label>
        <label className="row" style={{ gap: 4 }} title="Steam's current price is below the cheapest reseller's">
          <input type="checkbox" checked={cheaperSteam} onChange={(e) => setCheaperSteam(e.target.checked)} /> Cheaper on Steam
        </label>
        <label className="row" style={{ gap: 4 }} title="Cheapest reseller price right now is below Steam's all-time low">
          <input type="checkbox" checked={beatsBest} onChange={(e) => setBeatsBest(e.target.checked)} /> Beats Steam&apos;s best
        </label>
        <label className="row" style={{ gap: 4 }} title="On sale on Steam and cheaper than it has ever been">
          <input type="checkbox" checked={atLow} onChange={(e) => setAtLow(e.target.checked)} /> All-time low (Steam)
        </label>
        <label className="row" style={{ gap: 4 }} title="On sale on Steam at the same price as its previous all-time low">
          <input type="checkbox" checked={matchLow} onChange={(e) => setMatchLow(e.target.checked)} /> Matching low (Steam)
        </label>
        <label className="row" style={{ gap: 4 }} title="On sale on Steam at its lowest price in the last 2 years (but not an all-time or matching low)">
          <input type="checkbox" checked={at2yLow} onChange={(e) => setAt2yLow(e.target.checked)} /> 2-year low (Steam)
        </label>
      </fieldset>
      <fieldset className="row" style={{ border: "none", padding: 0, margin: 0 }}>
        <legend className="sr-only">Price, review and discount filters</legend>
        <label className="row" style={{ gap: 4 }} title="Matches if the current Steam price OR the cheapest reseller price is in range">
          Price
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            className="price-input"
            placeholder="min"
            aria-label="Minimum price"
            value={priceMin}
            onChange={(e) => setPriceMin(e.target.value)}
          />
          –
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            className="price-input"
            placeholder="max"
            aria-label="Maximum price"
            value={priceMax}
            onChange={(e) => setPriceMax(e.target.value)}
          />
        </label>
        <label className="row" style={{ gap: 4 }}>
          Reviews
          <select value={minReview} onChange={(e) => setMinReview(Number(e.target.value))}>
            {REVIEW_FILTERS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="row" style={{ gap: 4 }} title="Steam's current discount OR the reseller's saving against Steam's regular price">
          Discount
          <select value={minDiscount} onChange={(e) => setMinDiscount(Number(e.target.value))}>
            {DISCOUNT_FILTERS.map((v) => (
              <option key={v} value={v}>
                {v ? `${v}%+` : "Any"}
              </option>
            ))}
          </select>
        </label>
        {activeFilters > 0 && (
          <span className="muted small desktop-only">
            {rows.length} of {data.rows.length} shown
          </span>
        )}
      </fieldset>
      </div>

      <div
        className="table-wrap"
        ref={(el) => {
          tableRef.current = el;
          // Restore the table's scroll position once, after the first render with rows.
          if (el && !scrollRestored.current && rows.length) {
            scrollRestored.current = true;
            const saved = readScroll(steamId);
            if (saved) el.scrollTo(saved.left, saved.top);
          }
        }}
        onScroll={(e) => saveScroll(steamId, e.currentTarget)}
      >
        <table className="data">
          <caption className="sr-only">Wishlist prices, Steam versus key resellers</caption>
          <thead>
            <tr>
              {sortHeader("name", "Game")}
              {sortHeader("review", "Reviews")}
              {sortHeader("steam", "Steam", true)}
              {sortHeader("steamSince", "Price since")}
              {sortHeader("steamUntil", "Sale ends")}
              {sortHeader("steamLow", "Steam low", true)}
              {sortHeader("reseller", "Cheapest reseller", true)}
              {sortHeader("resellerLow", "Reseller low", true)}
              {sortHeader("match", "Match")}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  {data.rows.length === 0 ? "Your wishlist is empty." : "No games match the filters."}
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <Row key={r.appid} row={r} steamId={data.steamId} price={price} onFix={() => setFixing(r)} />
            ))}
          </tbody>
        </table>
      </div>
      {sort.key !== "priority" && (
        <button type="button" className="link small" onClick={() => setSort({ key: "priority", dir: "asc" })}>
          Reset to wishlist order
        </button>
      )}

      {fixing && (
        <FixMatchDialog
          appid={fixing.appid}
          name={fixing.name}
          current={fixing.match}
          onClose={() => setFixing(null)}
          onSaved={() => {
            setFixing(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function Row({
  row: r,
  steamId,
  price,
  onFix,
}: {
  row: OverviewRow;
  steamId: string;
  price: (v: number | null | undefined) => string;
  onFix: () => void;
}) {
  const noData = r.state === "no_data";
  return (
    <tr className="game-row">
      <th scope="row" style={{ fontWeight: 500 }}>
        <div className="game-cell">
          <img
            className="capsule"
            src={r.imageUrl}
            alt=""
            width={120}
            height={45}
            loading="lazy"
            decoding="async"
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />
          <div>
            {r.state === "free" ? r.name : <Link href={`/u/${steamId}/app/${r.appid}`}>{r.name}</Link>}
            {noData && (
              <span className="sub">
                <a href={r.links.steam} target="_blank" rel="noopener noreferrer">
                  Steam
                </a>{" "}
                ·{" "}
                <a href={r.links.steamdb} target="_blank" rel="noopener noreferrer">
                  SteamDB
                </a>
              </span>
            )}
          </div>
        </div>
      </th>
      <td data-label="Reviews" className="c-review">
        <ReviewCell row={r} />
      </td>
      <td data-label="Steam" className="num c-steam">
        <SteamCell row={r} price={price} />
      </td>
      <td data-label="Price since" className="c-date">
        {r.state === "priced" && r.steam?.currentSince ? formatDate(r.steam.currentSince) : "—"}
      </td>
      <td data-label="Sale ends" className="c-date">
        {r.state === "priced" && r.steam?.currentUntil ? formatDate(r.steam.currentUntil) : "—"}
      </td>
      <td data-label="Steam low" className="num">
        <SteamLowCell row={r} price={price} />
      </td>
      <td data-label="Cheapest reseller" className="num c-reseller">
        <ResellerCell row={r} price={price} />
      </td>
      <td data-label="Reseller low" className="num">
        {r.resellerStatus === "ready" ? price(r.reseller?.low) : "—"}
      </td>
      <td data-label="Match" className="c-match">
        <MatchCell row={r} onFix={onFix} />
      </td>
    </tr>
  );
}

/** Steam review summary: label coloured by sentiment, plus % positive. */
function ReviewCell({ row: r }: { row: OverviewRow }) {
  if (!r.review) return <span className="muted">—</span>;
  const { label, percent, count } = r.review;
  const tone = percent >= 70 ? "good" : percent >= 40 ? "warn" : "bad";
  return (
    <span title={`${percent}% of ${count.toLocaleString()} reviews positive`}>
      <span className={`review ${tone}`}>{label}</span>
      <span className="sub">{percent}%</span>
    </span>
  );
}

function SteamCell({ row: r, price }: { row: OverviewRow; price: (v: number | null | undefined) => string }) {
  if (r.state === "free") return <span className="badge neutral">Free</span>;
  if (r.state === "unreleased") {
    return (
      <>
        <span className="badge warn">Unreleased</span>
        {r.steam?.current != null && <span className="sub">{price(r.steam.current)} pre-order</span>}
      </>
    );
  }
  if (r.state === "no_data" || !r.steam || r.steam.current == null) return <span className="muted">No data</span>;
  const cut = formatCut(r.steam.cut);
  return (
    <>
      {price(r.steam.current)}
      {cut && (
        <>
          {" "}
          <span className="badge sale" title={`Regular ${price(r.steam.regular)}`}>
            {cut}
          </span>
        </>
      )}
      <LowTag lows={r.steam} where="on Steam" />
    </>
  );
}

/** Steam all-time low; marked when ITAD's history starts after release (earlier lows unknown). */
function SteamLowCell({ row: r, price }: { row: OverviewRow; price: (v: number | null | undefined) => string }) {
  if (r.state !== "priced") return <>—</>;
  if (!r.steam?.historyPartial || !r.steam.historyFrom) return <>{price(r.steam?.low)}</>;
  const note = `IsThereAnyDeal history only from ${formatDate(r.steam.historyFrom)}; earlier lows unknown`;
  return (
    <span title={note}>
      {price(r.steam.low)}
      <span className="muted" aria-hidden="true">
        {" "}
        *
      </span>
      <span className="sr-only"> ({note})</span>
    </span>
  );
}

/**
 * Reseller discount against Steam's regular (non-discounted) price, like Steam's own cut:
 * £10 game, Steam -50% (£5), reseller £4 -> "-60%". Tooltip adds the comparison with Steam's current price.
 */
function ResellerDiscount({ row: r, price }: { row: OverviewRow; price: (v: number | null | undefined) => string }) {
  const reseller = r.reseller?.current;
  const regular = r.steam?.regular;
  if (reseller == null || !regular) return null;
  const pct = Math.round((1 - reseller / regular) * 100);
  if (pct === 0) return null;
  const vsCurrent =
    r.savingPct == null || Math.round(r.savingPct) === 0
      ? ""
      : `; ${formatPct(Math.abs(r.savingPct))} ${r.savingPct > 0 ? "cheaper than" : "more than"} Steam's current ${price(r.steam?.current)}`;
  return (
    <>
      {" "}
      <span
        className={`badge ${pct > 0 ? "good" : "bad"}`}
        title={`${formatPct(Math.abs(pct))} ${pct > 0 ? "below" : "above"} Steam's regular ${price(regular)}${vsCurrent}`}
      >
        {pct > 0 ? "-" : "+"}
        {Math.abs(pct)}%
      </span>
    </>
  );
}

function ResellerCell({ row: r, price }: { row: OverviewRow; price: (v: number | null | undefined) => string }) {
  switch (r.resellerStatus) {
    case "pending":
      return (
        <span role="status">
          <span className="spinner" aria-hidden="true" />
          <span className="sr-only">Loading reseller prices</span>
        </span>
      );
    case "skipped":
      return <span className="muted">—</span>;
    case "unmatched":
      return <span className="muted">Not matched</span>;
    case "error":
      return (
        <span className="badge bad" title="Reseller data could not be fetched; showing nothing">
          Error
        </span>
      );
    case "ready":
      if (r.reseller?.current == null) return <span className="muted">Not listed</span>;
      return (
        <>
          {price(r.reseller.current)}
          <ResellerDiscount row={r} price={price} />
          <LowTag lows={r.reseller} where={`at ${r.reseller.shopName ?? "the reseller"}`} />
          {beatsSteamBest(r) && (
            <span className="sub">
              <span className="badge beats" title={`Below Steam's all-time low of ${price(r.steam?.low)}`}>
                Beats Steam&apos;s best
              </span>
            </span>
          )}
          {r.state === "unreleased" && <span className="sub">pre-order</span>}
          {r.reseller.shopName && <span className="sub">{r.reseller.shopName}</span>}
        </>
      );
  }
}

function MatchCell({ row: r, onFix }: { row: OverviewRow; onFix: () => void }) {
  if (r.state === "free" || r.resellerStatus === "skipped") return null;
  const fix = (
    <button type="button" className="link small" onClick={onFix} aria-label={`Fix match for ${r.name}`}>
      fix match
    </button>
  );
  if (!r.match) return fix;
  if (r.match.confidence === "fuzzy") {
    return (
      <span className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
        <span
          className="badge warn"
          title={`Low-confidence match: ${r.match.aksName} (${Math.round(r.match.score * 100)}%)`}
          aria-label={`Low-confidence match: ${r.match.aksName}`}
        >
          ?
        </span>
        {fix}
      </span>
    );
  }
  return (
    <span
      className="badge neutral"
      title={`Matched to ${r.match.aksName}${r.match.confidence === "manual" ? " (manual)" : ""}`}
    >
      {r.match.confidence === "manual" ? "manual" : "✓"}
    </span>
  );
}

function PrivateWishlist({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <div className="card stack" role="alert" style={{ maxWidth: 640 }}>
      <h1>This wishlist is private</h1>
      <p>Steam only shares wishlists of profiles whose game details are public. To make it visible:</p>
      <ol>
        <li>
          Open{" "}
          <a href="https://steamcommunity.com/my/edit/settings" target="_blank" rel="noopener noreferrer">
            Steam → Profile → Edit Profile → Privacy Settings
          </a>
          .
        </li>
        <li>
          Set <strong>My profile</strong> to <strong>Public</strong>.
        </li>
        <li>
          Set <strong>Game details</strong> to <strong>Public</strong>.
        </li>
        <li>Wait a minute, then try again.</li>
      </ol>
      <div className="row">
        <button type="button" className="primary" onClick={onRetry} disabled={busy}>
          {busy ? "Checking…" : "Try again"}
        </button>
        <Link href="/">Use another profile</Link>
      </div>
    </div>
  );
}
