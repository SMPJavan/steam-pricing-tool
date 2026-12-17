"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { Currency, SteamSearchResult } from "@/domain/types";
import { formatCut, formatPrice } from "@/lib/format";
import { apiFetch } from "@/lib/api-client";

const MIN_LENGTH = 2;
const DEBOUNCE_MS = 250;
const CURRENCIES = new Set<string>(["EUR", "GBP", "USD"]);

/** Game page for an app; inside a wishlist (/u/<id>/...) it keeps the wishlist context and back link. */
export function gameHref(pathname: string, appid: number): string {
  const steamId = /^\/u\/(\d{17})(?:\/|$)/.exec(pathname)?.[1];
  return steamId ? `/u/${steamId}/app/${appid}` : `/app/${appid}`;
}

function Price({ r }: { r: SteamSearchResult }) {
  if (r.price == null || !r.currency || !CURRENCIES.has(r.currency)) return null;
  const currency = r.currency as Currency;
  const cut = r.regular && r.regular > r.price ? Math.round((1 - r.price / r.regular) * 100) : 0;
  return (
    <span className="search-price">
      {cut > 0 && <span className="badge sale">{formatCut(cut)}</span>} {formatPrice(r.price, currency)}
    </span>
  );
}

export default function GameSearch() {
  const router = useRouter();
  const pathname = usePathname();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SteamSearchResult[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = query.trim();
    if (term.length < MIN_LENGTH) {
      setResults([]);
      setStatus("idle");
      return;
    }
    const ctrl = new AbortController();
    setStatus("loading");
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/search?${new URLSearchParams({ q: term })}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { results: SteamSearchResult[] };
        setResults(body.results);
        setActive(-1);
        setStatus("done");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setStatus("error");
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  // Close on outside click.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  function reset() {
    setQuery("");
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!results.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const pick = results[active >= 0 ? active : 0];
      if (pick) {
        router.push(gameHref(pathname, pick.appid));
        reset();
      }
    }
  }

  const term = query.trim();
  const showList = open && term.length >= MIN_LENGTH;
  const optionId = (i: number) => `${listId}-opt-${i}`;

  return (
    <div className="game-search" ref={boxRef}>
      <input
        type="search"
        role="combobox"
        aria-label="Search Steam games"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
        placeholder="Search any Steam game…"
        value={query}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <div className="search-results">
          {status === "loading" && !results.length && <p className="search-note muted small">Searching…</p>}
          {status === "error" && <p className="search-note error small">Steam search failed. Try again.</p>}
          {status === "done" && !results.length && <p className="search-note muted small">No games found.</p>}
          {results.length > 0 && (
            <ul id={listId} role="listbox" aria-label="Search results">
              {results.map((r, i) => (
                <li key={r.appid} id={optionId(i)} role="option" aria-selected={i === active}>
                  <Link
                    href={gameHref(pathname, r.appid)}
                    className={i === active ? "active" : undefined}
                    onMouseEnter={() => setActive(i)}
                    onClick={reset}
                    tabIndex={-1}
                  >
                    {r.imageUrl ? <img src={r.imageUrl} alt="" width={92} height={34} loading="lazy" /> : <span className="thumb" />}
                    <span className="search-name">{r.name}</span>
                    <Price r={r} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
