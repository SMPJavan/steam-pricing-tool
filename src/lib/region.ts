// Region detection precedence (pure). Server helpers live in request-region.ts.
//   cookie `region` > IP country headers > Steam profile country > Accept-Language > default
// The chosen country is always passed through resolveRegion().
import { resolveRegion } from "@/domain/regions";
import type { Region } from "@/domain/types";

export const REGION_COOKIE = "region";

/** Headers checked (in order) for an edge/IP-geolocated country. */
export const IP_COUNTRY_HEADERS = ["cloudfront-viewer-country", "cf-ipcountry", "x-vercel-ip-country", "x-country-code"] as const;

export type RegionSource = "cookie" | "ip" | "profile" | "accept-language" | "default";

export type HeaderLike =
  | { get(name: string): string | null }
  | Record<string, string | string[] | undefined>;

export interface RegionSignals {
  cookie?: string | null;
  headers?: HeaderLike | null;
  profileCountry?: string | null;
}

function getHeader(headers: HeaderLike | null | undefined, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get(n: string): string | null }).get(name);
  }
  const rec = headers as Record<string, string | string[] | undefined>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  const v = key ? rec[key] : undefined;
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

/** Uppercased ISO alpha-2 code, or null for junk / placeholder codes (XX, T1, ZZ). */
export function normaliseCountry(value: string | null | undefined): string | null {
  if (!value) return null;
  const c = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return null;
  if (c === "XX" || c === "ZZ") return null;
  return c;
}

/** Region subtag of the highest-weighted Accept-Language tag that has one. */
export function acceptLanguageCountry(header: string | null | undefined): string | null {
  if (!header) return null;
  const tags = header
    .split(",")
    .map((part, idx) => {
      const [tag = "", ...params] = part.trim().split(";");
      const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const q = qParam ? Number(qParam.slice(2)) : 1;
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, idx };
    })
    .filter((t) => t.tag && t.q > 0)
    .sort((a, b) => b.q - a.q || a.idx - b.idx);
  for (const { tag } of tags) {
    // e.g. en-US, zh-Hant-TW, es-419 (numeric regions are ignored)
    const subtags = tag.split(/[-_]/).slice(1);
    for (const s of subtags) {
      const c = normaliseCountry(s);
      if (c && s.length === 2) return c;
    }
  }
  return null;
}

export function ipCountry(headers: HeaderLike | null | undefined): string | null {
  for (const h of IP_COUNTRY_HEADERS) {
    const c = normaliseCountry(getHeader(headers, h));
    if (c) return c;
  }
  return null;
}

/** Pick the raw country by precedence, without resolving to a supported region. */
export function pickCountry(signals: RegionSignals): { country: string | null; source: RegionSource } {
  const cookie = normaliseCountry(signals.cookie);
  if (cookie) return { country: cookie, source: "cookie" };
  const ip = ipCountry(signals.headers);
  if (ip) return { country: ip, source: "ip" };
  const profile = normaliseCountry(signals.profileCountry);
  if (profile) return { country: profile, source: "profile" };
  const lang = acceptLanguageCountry(getHeader(signals.headers, "accept-language"));
  if (lang) return { country: lang, source: "accept-language" };
  return { country: null, source: "default" };
}

/** True when the Steam profile country could change the outcome (no cookie / IP signal). */
export function needsProfileCountry(signals: Omit<RegionSignals, "profileCountry">): boolean {
  const { source } = pickCountry({ ...signals, profileCountry: null });
  return source === "accept-language" || source === "default";
}

export function detectRegion(signals: RegionSignals): { region: Region; source: RegionSource } {
  const { country, source } = pickCountry(signals);
  return { region: resolveRegion(country), source };
}
