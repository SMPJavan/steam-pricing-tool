"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { AksCatalogEntry, GameMatch } from "@/domain/types";
import { apiFetch } from "@/lib/api-client";

interface Props {
  appid: number;
  name: string;
  current: GameMatch | null;
  onClose: () => void;
  onSaved: () => void;
}

export default function FixMatchDialog({ appid, name, current, onClose, onSaved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const inputId = useId();
  const [query, setQuery] = useState(name);
  const [results, setResults] = useState<AksCatalogEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiFetch(`/api/catalog?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { results: AksCatalogEntry[] };
        setResults(json.results);
        setError(null);
      } catch (e) {
        if (!ctrl.signal.aborted) setError("Search failed. Please try again.");
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  async function save(aksId: number | null) {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch("/api/match", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ appid, aksId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      onSaved();
    } catch {
      setError("Could not save the match.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      <div className="stack">
        <h2 id={titleId}>Fix match: {name}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {current
            ? `Currently matched to “${current.aksName}” (${current.confidence}).`
            : "Not matched to any AllKeyShop product."}
        </p>
        <div>
          <label htmlFor={inputId} style={{ display: "block", fontWeight: 600 }}>
            Search AllKeyShop catalog
          </label>
          <input
            id={inputId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            style={{ width: "100%" }}
          />
        </div>
        <div aria-live="polite" className="small">
          {searching && (
            <span>
              <span className="spinner" aria-hidden="true" /> Searching…
            </span>
          )}
          {!searching && results?.length === 0 && <span className="muted">No products found.</span>}
        </div>
        {results && results.length > 0 && (
          <ul className="result-list" aria-label="Search results">
            {results.map((r) => (
              <li key={r.id}>
                <span>
                  {r.name} <span className="muted small">#{r.id}</span>
                </span>
                <button
                  type="button"
                  onClick={() => save(r.id)}
                  disabled={saving || current?.aksId === r.id}
                  aria-label={`Use ${r.name}`}
                >
                  {current?.aksId === r.id ? "Current" : "Use"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="error small">
            {error}
          </p>
        )}
        <div className="row" style={{ justifyContent: "space-between" }}>
          <button
            type="button"
            className="link small"
            onClick={() => save(null)}
            disabled={saving || current?.confidence !== "manual"}
            title="Remove the manual override and use automatic matching"
          >
            Reset to automatic match
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}
