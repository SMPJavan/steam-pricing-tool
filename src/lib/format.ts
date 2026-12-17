// Display formatting helpers (pure, Intl-based).
import type { Currency, Region } from "@/domain/types";

/** BCP-47 locale used for number formatting in a region (English UI, regional conventions). */
export function localeForRegion(region: Pick<Region, "country">): string {
  return `en-${region.country.toUpperCase()}`;
}

const formatters = new Map<string, Intl.NumberFormat>();

function currencyFormatter(currency: Currency, locale: string): Intl.NumberFormat {
  const key = `${locale}|${currency}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    formatters.set(key, f);
  }
  return f;
}

/** Format a price. null/undefined/NaN -> fallback (default "—"). */
export function formatPrice(
  amount: number | null | undefined,
  currency: Currency,
  locale = "en-GB",
  fallback = "—",
): string {
  if (amount == null || !Number.isFinite(amount)) return fallback;
  return currencyFormatter(currency, locale).format(amount);
}

/** Discount badge text, e.g. 75 -> "-75%". 0/null -> "". */
export function formatCut(cut: number | null | undefined): string {
  if (cut == null || !Number.isFinite(cut) || cut <= 0) return "";
  return `-${Math.round(cut)}%`;
}

/** Saving percentage, e.g. 33.333 -> "33%"; negative values keep their sign. */
export function formatPct(pct: number | null | undefined, fallback = "—"): string {
  if (pct == null || !Number.isFinite(pct)) return fallback;
  return `${Math.round(pct)}%`;
}

/** Short date, e.g. "7 Mar 2026". Accepts ISO string or epoch ms. */
export function formatDate(value: string | number, locale = "en-GB"): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

/** Localised country name, falling back to the code. */
export function countryName(code: string, locale = "en"): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}
