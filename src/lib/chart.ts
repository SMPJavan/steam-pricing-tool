// Pure helpers converting step-series events into ECharts data.
import type { SeriesEvent } from "@/domain/types";

export type ChartPoint = [number, number | null];

/**
 * Convert step events (price holds from t until the next event; null = not listed)
 * into ECharts points for a `step: "end"` line.
 *
 * ECharts drops the segment leading into a null point, so before every null we repeat the
 * previous price at the null's timestamp. The last non-null price is extended to `nowMs`.
 */
export function toStepData(events: SeriesEvent[], nowMs: number): ChartPoint[] {
  const out: ChartPoint[] = [];
  const sorted = [...events].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i]!;
    const t = Date.parse(ev.t);
    if (Number.isNaN(t)) continue;
    const prev = out[out.length - 1];
    if (ev.price === null) {
      if (prev && prev[1] !== null) out.push([t, prev[1]]);
      if (!prev || prev[1] !== null) out.push([t, null]);
      continue;
    }
    out.push([t, ev.price]);
  }
  const last = out[out.length - 1];
  if (last && last[1] !== null && last[0] < nowMs) out.push([nowMs, last[1]]);
  return out;
}

/** Price in effect at `ms` (latest event with t <= ms), or null. */
export function priceAtMs(events: SeriesEvent[], ms: number): number | null {
  let best: SeriesEvent | null = null;
  let bestT = -Infinity;
  for (const ev of events) {
    const t = Date.parse(ev.t);
    if (t <= ms && t >= bestT) {
      best = ev;
      bestT = t;
    }
  }
  return best ? best.price : null;
}

export type RangeKey = "3M" | "1Y" | "All";

/** Start of the visible window for a range button, or null for "All". */
export function rangeStartMs(range: RangeKey, nowMs: number): number | null {
  const d = new Date(nowMs);
  if (range === "3M") d.setUTCMonth(d.getUTCMonth() - 3);
  else if (range === "1Y") d.setUTCFullYear(d.getUTCFullYear() - 1);
  else return null;
  return d.getTime();
}
