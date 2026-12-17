// Supported regions (EUR/GBP/USD countries) and AKS key-region compatibility.
import type { AksHistory, Region } from "./types";

const EUR = [
  // Eurozone (BG joined 2026-01-01)
  "AT", "BE", "BG", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK",
  // Other euro users and EU outermost regions
  "AD", "MC", "SM", "VA", "ME", "XK", "AX", "GP", "MQ", "GF", "RE", "YT", "PM", "BL", "MF",
];
const GBP = ["GB", "IM", "JE", "GG"];
const USD = ["US", "PR", "GU", "VI", "AS", "MP", "UM", "EC", "SV", "PA", "TL", "FM", "MH", "PW", "TC", "VG", "BQ", "ZW"];

/** country code -> currency, for every supported country. */
export const SUPPORTED_COUNTRIES: Record<string, Region["currency"]> = Object.fromEntries([
  ...EUR.map((c) => [c, "EUR"] as const),
  ...GBP.map((c) => [c, "GBP"] as const),
  ...USD.map((c) => [c, "USD"] as const),
]);

export const DEFAULT_REGION: Region = { country: "GB", currency: "GBP" };

/** Unsupported European countries: nearest supported region. Everything else falls back to USD. */
const EUROPE_FALLBACK: Record<string, Region> = {
  ...Object.fromEntries(
    ["CH", "LI", "NO", "IS", "SE", "DK", "FO", "GL", "PL", "CZ", "HU", "RO", "AL", "BA", "MK", "RS", "MD", "UA", "BY", "RU", "TR", "GE", "AM", "AZ", "SJ"].map(
      (c) => [c, { country: "DE", currency: "EUR" } as Region],
    ),
  ),
  GI: { country: "GB", currency: "GBP" },
};
const USD_FALLBACK: Region = { country: "US", currency: "USD" };

/** Map any detected country (or null) to a supported region, falling back to the nearest. */
export function resolveRegion(country: string | null | undefined): Region {
  const cc = country?.trim().toUpperCase();
  if (!cc || !/^[A-Z]{2}$/.test(cc)) return DEFAULT_REGION;
  const currency = SUPPORTED_COUNTRIES[cc];
  if (currency) return { country: cc, currency };
  return EUROPE_FALLBACK[cc] ?? USD_FALLBACK;
}

type Scope = "global" | "europe" | "uk" | "na" | "row" | "other";
const SCOPE_TOKENS: Record<string, Scope> = {
  global: "global", worldwide: "global", ww: "global",
  eu: "europe", europe: "europe", emea: "europe",
  uk: "uk", gb: "uk",
  us: "na", usa: "na", na: "na",
  row: "row",
};
const PLATFORMS = ["steam", "gog", "epic", "xbox", "rockstar", "ea", "origin", "ubisoft", "uplay", "battle", "microsoft"];

/** Parses an AKS region name like "Steam Gift EU English Only" into platform / gift / scope. */
export function parseKeyRegion(name: string): { platform: string | null; gift: boolean; scope: Scope | null } {
  const tokens = name.replace(/[﻿ ]/g, " ").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const platform = PLATFORMS.find((p) => tokens[0] === p) ?? null;
  const gift = tokens.includes("gift");
  let scope: Scope | null = null;
  for (const t of tokens.slice(1)) {
    if (t === "gift") continue;
    if (SCOPE_TOKENS[t]) { scope = SCOPE_TOKENS[t]; break; }
    if (["ca", "latam", "asia", "ru", "cis", "in", "tr", "ar", "br", "cn", "lang", "en"].includes(t)) { scope = "other"; break; }
  }
  // No qualifier: a plain key is global; a plain gift is ambiguous (gifts are often price-region locked).
  const unknown = tokens.slice(1).filter((t) => !["pc", "store", "launcher", "app", "key"].includes(t));
  if (scope === null && !gift && unknown.length === 0) scope = "global";
  return { platform, gift, scope };
}

/**
 * AKS region ids in `history.regions` whose keys activate in `region`.
 * Rules: Steam keys only by default (wishlist is Steam). Plain/Global/US/NA keys work everywhere;
 * EU/EMEA keys work in EUR countries and GB; UK keys only in GB; ROW keys never in EUR/GB countries.
 * Gifts follow the same rules but only when region-qualified (plain "Steam Gift" and language-only
 * gifts are excluded). Unknown qualifiers (CA, LATAM, Asia, ...) are excluded.
 */
export function compatibleKeyRegionIds(
  region: Region,
  regions: AksHistory["regions"],
  opts: { steamOnly?: boolean } = {},
): Set<string> {
  const steamOnly = opts.steamOnly ?? true;
  const european = region.currency === "EUR" || region.currency === "GBP";
  const out = new Set<string>();
  for (const [id, r] of Object.entries(regions)) {
    const { platform, scope } = parseKeyRegion(r.name);
    if (!platform || (steamOnly && platform !== "steam") || !scope) continue;
    const ok =
      scope === "global" || scope === "na" ? true
      : scope === "europe" ? european
      : scope === "uk" ? region.currency === "GBP"
      : scope === "row" ? !european
      : false;
    if (ok) out.add(id);
  }
  return out;
}
