"use client";

// Client-only (loaded via next/dynamic with ssr:false): ECharts step-line price history.
import ReactECharts from "echarts-for-react";
import type { EChartsOption, LineSeriesOption } from "echarts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Currency, PriceSeries } from "@/domain/types";
import { priceAtMs, rangeStartMs, toStepData, type RangeKey } from "@/lib/chart";
import { formatDate, formatPrice } from "@/lib/format";

const RANGES: RangeKey[] = ["3M", "1Y", "All"];
const OFFICIAL_COLORS = ["#16a34a", "#a855f7", "#eab308", "#14b8a6", "#ec4899", "#64748b"];

function useDarkMode(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

function colorFor(s: PriceSeries, officialIdx: number): string {
  if (s.kind === "steam") return s.approximate ? "#60a5fa" : "#3b82f6";
  if (s.kind === "reseller") return "#f97316";
  return OFFICIAL_COLORS[officialIdx % OFFICIAL_COLORS.length]!;
}

interface Props {
  series: PriceSeries[];
  currency: Currency;
  locale: string;
}

export default function PriceChart({ series, currency, locale }: Props) {
  const dark = useDarkMode();
  const [range, setRange] = useState<RangeKey>("All");
  // Legend selection survives option rebuilds (range / edition changes).
  const selectedRef = useRef<Record<string, boolean>>({});
  const nowMs = useMemo(() => Date.now(), [series]);

  const option = useMemo<EChartsOption>(() => {
    const selected: Record<string, boolean> = {};
    for (const s of series) selected[s.label] = selectedRef.current[s.label] ?? s.defaultVisible;
    selectedRef.current = selected;

    const fmt = (v: number | null | undefined) => formatPrice(v, currency, locale);
    let officialIdx = 0;
    const lines: LineSeriesOption[] = series.map((s) => {
      const color = colorFor(s, s.kind === "official" ? officialIdx++ : 0);
      return {
        id: s.id,
        name: s.label,
        type: "line",
        step: "end",
        showSymbol: false,
        connectNulls: false,
        color,
        lineStyle: { width: s.kind === "official" ? 1.5 : 2.25, type: s.approximate ? "dashed" : "solid" },
        emphasis: { focus: "series" },
        data: toStepData(s.events, nowMs),
        // Approximate series are too coarse to claim a historical low.
        markPoint: s.low && !s.approximate
          ? {
              symbol: "pin",
              symbolSize: 34,
              label: { fontSize: 9, formatter: () => Math.round(s.low!.price).toString() },
              tooltip: { formatter: () => `${s.label} low: ${fmt(s.low!.price)}<br/>${formatDate(s.low!.t)}` },
              data: [{ name: `${s.label} low`, coord: [Date.parse(s.low.t), s.low.price], value: s.low.price }],
            }
          : undefined,
      };
    });

    const start = rangeStartMs(range, nowMs);
    const text = dark ? "#e6e8ec" : "#16181d";
    const muted = dark ? "#9aa1ad" : "#5b6270";

    return {
      backgroundColor: "transparent",
      animation: false,
      textStyle: { color: text },
      grid: { left: 8, right: 16, top: 48, bottom: 64, containLabel: true },
      legend: { type: "scroll", top: 0, selected, textStyle: { color: text } },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross", label: { show: false } },
        confine: true,
        formatter: (raw: unknown) => {
          const params = (Array.isArray(raw) ? raw : [raw]) as { axisValue?: number | string }[];
          const at = Number(params[0]?.axisValue);
          if (!Number.isFinite(at)) return "";
          const rows = series
            .filter((s) => selectedRef.current[s.label] !== false)
            .flatMap((s) => {
              const p = priceAtMs(s.events, at);
              if (p == null && s.approximate) return []; // outside the backfilled period
              const color = lines[series.indexOf(s)]?.color ?? "#888";
              return `<div style="display:flex;justify-content:space-between;gap:16px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px"></span>${s.label}</span><b>${p == null ? "not listed" : fmt(p)}</b></div>`;
            })
            .join("");
          return `<div style="margin-bottom:4px">${formatDate(at)}</div>${rows}`;
        },
      },
      xAxis: { type: "time", axisLabel: { color: muted, hideOverlap: true }, max: nowMs },
      yAxis: {
        type: "value",
        scale: false,
        min: 0,
        axisLabel: { color: muted, formatter: (v: number) => fmt(v) },
        splitLine: { lineStyle: { color: dark ? "#2c313c" : "#e5e7eb" } },
      },
      dataZoom: [
        { type: "inside", xAxisIndex: 0, filterMode: "none", ...(start != null ? { startValue: start, endValue: nowMs } : { start: 0, end: 100 }) },
        { type: "slider", xAxisIndex: 0, filterMode: "none", height: 20, bottom: 8, ...(start != null ? { startValue: start, endValue: nowMs } : { start: 0, end: 100 }) },
      ],
      series: lines,
    };
  }, [series, currency, locale, range, dark, nowMs]);

  return (
    <div>
      <div className="row" style={{ justifyContent: "flex-end", marginBottom: 8 }}>
        <div className="segmented" role="group" aria-label="Chart range">
          {RANGES.map((r) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <div role="img" aria-label={`Price history chart: ${series.map((s) => s.label).join(", ")}. Lows are listed in the table below.`}>
        <ReactECharts
          className="chart-box"
          style={{ height: undefined }}
          option={option}
          notMerge
          theme={dark ? "dark" : undefined}
          onEvents={{
            legendselectchanged: (e: { selected: Record<string, boolean> }) => {
              selectedRef.current = { ...e.selected };
            },
          }}
        />
      </div>
    </div>
  );
}
