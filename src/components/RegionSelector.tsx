"use client";

import { useEffect, useMemo, useState } from "react";
import type { Region } from "@/domain/types";
import { countryName } from "@/lib/format";
import type { RegionSource } from "@/lib/region";
import { apiFetch } from "@/lib/api-client";

interface RegionInfo {
  region: Region;
  source: RegionSource;
  supported: { country: string; currency: Region["currency"] }[];
}

const AUTO = "__auto";

/** Region picker; loads the detected region from /api/region (the page itself is static). */
export default function RegionSelector() {
  const [info, setInfo] = useState<RegionInfo | null>(null);
  useEffect(() => {
    apiFetch("/api/region", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<RegionInfo>) : null))
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  if (!info) return null;
  return <RegionSelect current={info.region} source={info.source} supported={info.supported} />;
}

function RegionSelect({ current, source, supported }: { current: Region; source: RegionSource; supported: RegionInfo["supported"] }) {
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => {
    const list = supported.some((s) => s.country === current.country) ? supported : [...supported, current];
    return list
      .map((s) => ({ ...s, label: `${countryName(s.country)} (${s.currency})` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [supported, current]);

  async function onChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const value = e.target.value;
    setBusy(true);
    try {
      await apiFetch("/api/region", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ country: value === AUTO ? null : value }),
      });
      window.location.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="row small">
      <label htmlFor="region-select">Region</label>
      <select
        id="region-select"
        value={source === "cookie" ? current.country : AUTO}
        onChange={onChange}
        disabled={busy}
        aria-describedby="region-hint"
      >
        <option value={AUTO}>
          Auto: {countryName(current.country)} ({current.currency})
        </option>
        {options.map((o) => (
          <option key={o.country} value={o.country}>
            {o.label}
          </option>
        ))}
      </select>
      <span id="region-hint" className="sr-only">
        Prices are shown in the currency of the selected region. Detected via {source}.
      </span>
    </div>
  );
}
