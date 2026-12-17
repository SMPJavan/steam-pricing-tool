// Game title matching: Steam app name -> AllKeyShop catalog entry.
import { distance } from "fastest-levenshtein";
import type { AksCatalogEntry, GameMatch } from "./types";

export interface CatalogIndex {
  entries: AksCatalogEntry[];
  /** normalised[i] belongs to entries[i]. */
  normalised: string[];
  /** numeral-canonical form (roman -> arabic) for each entry. */
  canonical: string[];
  exact: Map<string, number>;
  canonicalExact: Map<string, number>;
  /** first canonical token -> entry indices (PC entries only), for fuzzy candidates. */
  byFirstToken: Map<string, number[]>;
  /** true when the AKS name is a console / account variant (e.g. "... PS5", "... Steam Account"). */
  isVariant: boolean[];
}

export const FUZZY_THRESHOLD = 0.85;

const TRAILING_SUFFIXES = ["goty edition", "goty", "game of the year edition", "standard edition", "standard", "pc", "steam", "cd key", "key", "pc dvd", "digital download"];
const VARIANT_RE =
  /\b(ps[1-5]|playstation [1-5]|xbox( one| series( x s)?| 360)?|nintendo switch( 2)?|switch2?|wii u?|3ds|account|epic account|steam account|mac|android|ios)$/;

/** Lowercase, strip ™®©, punctuation, edition suffixes, collapse whitespace. */
export function normaliseTitle(title: string): string {
  let s = title
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/[™®©­﻿]/g, "")
    .replace(/(?<![\p{L}\p{N}])(?:\p{L}\.){2,}\p{L}?(?![\p{L}\p{N}])/gu, (m) => m.replace(/\./g, "")) // S.T.A.L.K.E.R. -> STALKER
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  for (let changed = true; changed; ) {
    changed = false;
    for (const suf of TRAILING_SUFFIXES) {
      if (s.endsWith(" " + suf)) {
        s = s.slice(0, -suf.length - 1);
        changed = true;
      }
    }
  }
  return s;
}

const ROMAN: Record<string, string> = {
  ii: "2", iii: "3", iv: "4", vi: "6", vii: "7", viii: "8", ix: "9", xi: "11", xii: "12", xiii: "13", xiv: "14", xv: "15", xvi: "16",
};

/** Normalised title with roman numerals II..XVI mapped to arabic (I, V and X are too ambiguous). */
export function canonicalTitle(normalised: string): string {
  return normalised
    .split(" ")
    .map((t) => ROMAN[t] ?? t)
    .join(" ");
}

export function buildCatalogIndex(entries: AksCatalogEntry[]): CatalogIndex {
  const normalised = entries.map((e) => normaliseTitle(e.name));
  const canonical = normalised.map(canonicalTitle);
  const isVariant = normalised.map((n) => VARIANT_RE.test(n));
  const exact = new Map<string, number>();
  const canonicalExact = new Map<string, number>();
  const byFirstToken = new Map<string, number[]>();
  const better = (a: number, b: number | undefined) =>
    b === undefined || (isVariant[b] && !isVariant[a]) || (isVariant[a] === isVariant[b] && entries[a]!.id < entries[b]!.id);
  normalised.forEach((n, i) => {
    if (!n) return;
    if (better(i, exact.get(n))) exact.set(n, i);
    const c = canonical[i]!;
    if (better(i, canonicalExact.get(c))) canonicalExact.set(c, i);
    if (isVariant[i]) return;
    const first = c.split(" ")[0]!;
    const list = byFirstToken.get(first);
    if (list) list.push(i);
    else byFirstToken.set(first, [i]);
  });
  return { entries, normalised, canonical, exact, canonicalExact, byFirstToken, isVariant };
}

const numbers = (s: string) => s.split(" ").filter((t) => /^\d+$/.test(t)).join(" ");

/** Similarity 0..1 between canonical titles, penalising differing token counts and numerals. */
export function titleSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (numbers(a) !== numbers(b)) return 0;
  const sim = 1 - distance(a, b) / Math.max(a.length, b.length);
  const tokenDiff = Math.abs(a.split(" ").length - b.split(" ").length);
  return Math.max(0, sim - 0.08 * tokenDiff);
}

/** Best match, or null when below confidence threshold. Never returns "manual". */
export function matchGame(steamName: string, index: CatalogIndex): GameMatch | null {
  const n = normaliseTitle(steamName);
  if (!n) return null;
  const hit = (i: number, confidence: "exact" | "fuzzy", score: number): GameMatch => ({
    aksId: index.entries[i]!.id,
    aksName: index.entries[i]!.name,
    confidence,
    score,
  });

  const exact = index.exact.get(n);
  if (exact !== undefined) return hit(exact, "exact", 1);
  const c = canonicalTitle(n);
  const canon = index.canonicalExact.get(c);
  if (canon !== undefined) return hit(canon, "exact", 0.99);

  let best = -1;
  let bestScore = 0;
  for (const i of index.byFirstToken.get(c.split(" ")[0]!) ?? []) {
    const cand = index.canonical[i]!;
    if (Math.abs(cand.length - c.length) > Math.max(c.length, cand.length) * (1 - FUZZY_THRESHOLD)) continue;
    const score = titleSimilarity(c, cand);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best >= 0 && bestScore >= FUZZY_THRESHOLD ? hit(best, "fuzzy", Math.round(bestScore * 1000) / 1000) : null;
}

/** Free-text search for the manual "fix match" picker. */
export function searchCatalog(index: CatalogIndex, query: string, limit = 20): AksCatalogEntry[] {
  const q = canonicalTitle(normaliseTitle(query));
  if (!q) return [];
  const qTokens = q.split(" ");
  const scored: { i: number; rank: number }[] = [];
  for (let i = 0; i < index.entries.length; i++) {
    const name = index.canonical[i]!;
    if (!name) continue;
    const tokens = name.split(" ");
    // every query token must prefix some name token
    if (!qTokens.every((qt) => tokens.some((t) => t.startsWith(qt)))) continue;
    let rank = name === q ? 0 : name.startsWith(q) ? 1 : 2;
    rank = rank * 1000 + (index.isVariant[i] ? 500 : 0) + (tokens.length - qTokens.length) * 10 + Math.min(9, name.length / 10);
    scored.push({ i, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || index.entries[a.i]!.id - index.entries[b.i]!.id);
  return scored.slice(0, limit).map((s) => index.entries[s.i]!);
}
