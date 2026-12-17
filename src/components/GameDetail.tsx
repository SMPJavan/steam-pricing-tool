"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { GameDetailResponse } from "@/services/types";
import { formatDate, formatPrice, localeForRegion } from "@/lib/format";
import SourceErrorBanner from "./SourceErrorBanner";
import { readWishlistUrl } from "@/lib/wishlist-url";
import { apiFetch } from "@/lib/api-client";

const PriceChart = dynamic(() => import("./PriceChart"), {
  ssr: false,
  loading: () => (
    <div className="chart-box row" style={{ justifyContent: "center" }}>
      <span className="spinner" aria-hidden="true" /> Loading chart…
    </div>
  ),
});

export default function GameDetail({ appid, steamId }: { appid: number; steamId?: string }) {
  const [edition, setEdition] = useState<string | undefined>(undefined);
  const [data, setData] = useState<GameDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read after mount (sessionStorage is client-only) to keep server and client markup identical.
  const [backHref, setBackHref] = useState<string | null>(null);
  useEffect(() => {
    if (steamId) setBackHref(readWishlistUrl(steamId));
  }, [steamId]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    const params = new URLSearchParams({ appid: String(appid) });
    if (edition) params.set("edition", edition);
    if (steamId) params.set("steamId", steamId);
    apiFetch(`/api/game?${params}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setData((await res.json()) as GameDetailResponse);
        setError(null);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(`Could not load price history (${e instanceof Error ? e.message : "error"}).`);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [appid, edition, steamId]);

  const back = steamId ? (
    <Link href={backHref ?? `/u/${steamId}`} className="small">
      ← Back to wishlist
    </Link>
  ) : null;

  if (!data) {
    return (
      <div className="stack">
        {back}
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : (
          <p aria-live="polite">
            <span className="spinner" aria-hidden="true" /> Loading…
          </p>
        )}
      </div>
    );
  }

  const locale = localeForRegion(data.region);
  const hasSeries = data.series.some((s) => s.events.length > 0);
  // Free games never get a chart (SPEC edge cases); unreleased games may still show reseller pre-orders.
  const showChart = hasSeries && data.state !== "free";
  // Approximate (backfilled) series never count as a historical low.
  const lows = data.state === "free" ? [] : data.series.filter((s) => s.low && !s.approximate);
  const approx = showChart && data.steamHistory.partial && data.series.some((s) => s.approximate);

  return (
    <div className="stack">
      {back}
      <div className="detail-head">
        <img
          className="header-img"
          src={data.imageUrl}
          alt=""
          width={460}
          height={215}
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
        <h1>{data.name}</h1>
      </div>
      <SourceErrorBanner sources={data.sourceErrors} />

      <div className="row" style={{ justifyContent: "space-between" }}>
        {data.editions.length > 0 ? (
          <div className="row">
            <label htmlFor="edition-select">Reseller edition</label>
            <select
              id="edition-select"
              value={data.selectedEditionId}
              onChange={(e) => setEdition(e.target.value)}
              disabled={loading}
            >
              {data.editions.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
            {loading && <span className="spinner" aria-label="Loading" />}
          </div>
        ) : (
          <span className="muted small">{data.match ? "" : "No reseller match for this game."}</span>
        )}
        <span className="muted small">Prices in {data.region.currency}</span>
      </div>

      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}

      <div className="card">
        {data.state === "unreleased" && (
          <p style={{ margin: hasSeries ? "0 0 12px" : 0 }}>
            <span className="badge warn">Unreleased</span>{" "}
            {hasSeries ? "Showing reseller pre-order prices." : "This game isn't out yet, so there are no prices to show."}
          </p>
        )}
        {data.steamHistory.partial && data.steamHistory.from && data.state !== "free" && (
          <p className="muted small" style={{ margin: "0 0 12px" }}>
            IsThereAnyDeal has Steam prices only from {formatDate(data.steamHistory.from)}.
            {approx ? " Earlier prices (dashed) are approximate, from AllKeyShop, and may miss sales." : " Earlier lows are unknown."}
          </p>
        )}
        {showChart ? (
          <PriceChart series={data.series} currency={data.region.currency} locale={locale} />
        ) : (
          data.state !== "unreleased" && <StateMessage state={data.state} />
        )}
      </div>

      {lows.length > 0 && (
        <div className="table-wrap">
          <table className="data">
            <caption className="sr-only">Historical lows per store</caption>
            <thead>
              <tr>
                <th scope="col">Store</th>
                <th scope="col" className="num">
                  Current
                </th>
                <th scope="col" className="num">
                  All-time low
                </th>
                <th scope="col" className="wide-only">
                  Low on
                </th>
              </tr>
            </thead>
            <tbody>
              {lows.map((s) => (
                <tr key={s.id}>
                  <th scope="row" style={{ fontWeight: 500 }}>
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener noreferrer">
                        {s.label}
                      </a>
                    ) : (
                      s.label
                    )}
                  </th>
                  <td className="num">{formatPrice(s.events[s.events.length - 1]?.price, s.currency, locale, "Not listed")}</td>
                  <td className="num">
                    {formatPrice(s.low?.price, s.currency, locale)}
                    {s.low && <span className="sub narrow-only">{formatDate(s.low.t)}</span>}
                  </td>
                  <td className="wide-only">{s.low ? formatDate(s.low.t) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="External links">
        <ul className="links">
          <li>
            <a href={data.links.steam} target="_blank" rel="noopener noreferrer">
              Steam store
            </a>
          </li>
          <li>
            <a href={data.links.steamdb} target="_blank" rel="noopener noreferrer">
              SteamDB
            </a>
          </li>
          {data.links.aks && (
            <li>
              <a href={data.links.aks} target="_blank" rel="noopener noreferrer">
                AllKeyShop
              </a>
            </li>
          )}
        </ul>
      </nav>
      {data.match && (
        <p className="muted small">
          Reseller data matched to “{data.match.aksName}” ({data.match.confidence}
          {data.match.confidence === "fuzzy" ? `, ${Math.round(data.match.score * 100)}%` : ""}).
        </p>
      )}
    </div>
  );
}

function StateMessage({ state }: { state: GameDetailResponse["state"] }) {
  const text =
    state === "free"
      ? "This game is free to play — there's nothing to compare."
      : state === "no_data"
        ? "No price data found for this game. It may be delisted or unknown to IsThereAnyDeal and AllKeyShop — try the links below."
        : "No price history available for this game.";
  return (
    <p className="muted" style={{ margin: 0 }}>
      {state === "free" && (
        <>
          <span className="badge neutral">Free</span>{" "}
        </>
      )}
      {text}
    </p>
  );
}
