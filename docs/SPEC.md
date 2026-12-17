# Steam Pricing Tool — v1 Spec

## Goal

A personal web tool: paste a Steam profile, see your wishlist with Steam price history compared against key reseller (Loaded.com) price history, in one place.

Historical reseller prices are a must-have.

## Scope and deployment

- Personal tool first; built so it could go public later.
- Runs in AWS (S3 + CloudFront static site, API and worker Lambdas, DynamoDB), behind one password; see terraform/README.md. Locally: Next dev server + `pnpm worker` + DynamoDB Local.
- Collection runs on demand (page views hand work to the worker Lambda) plus a daily EventBridge Scheduler refresh.
- No user accounts in v1. Views are shareable URLs: `/u/<steamid64>`.

## Stack

- TypeScript throughout, pnpm.
- Next.js (web UI + API routes).
- DynamoDB (price histories as coarse per-game items, caches, job queue).
- Node worker process (job queue consumer).
- ECharts for charts.
- Vitest for tests.

## User flow

1. User enters a Steam profile URL, vanity name, or SteamID64.
2. Resolve vanity via `ISteamUser/ResolveVanityURL` (Steam Web API key required).
3. Fetch wishlist via `IWishlistService/GetWishlist/v1/?steamid=<id64>` (no key). Returns `appid`, `priority`, `date_added` only — no prices.
   - Private wishlist returns `{"response":{}}` → show a clear "wishlist is private" error with instructions.
4. Redirect to `/u/<steamid64>`; render overview table immediately with whatever data is cached, then fill progressively.

### Wishlist caching

- Cache wishlist per steamid. Serve cached; if older than 6h, re-fetch in background. Manual "Refresh" button.
- Games removed from the wishlist stay tracked (history keeps building) but are hidden from the view.

## Region

- Supported regions: countries using EUR, GBP, or USD only. No currency conversion.
- Detection order: IP geolocation → Steam profile `loccountrycode` (`GetPlayerSummaries`, if public) → default.
- Unsupported detected countries fall back to the nearest supported region.
- Manual region selector; choice persisted in a cookie.
- Data is collected only for regions that have been viewed.

## Data sources

### Steam + official stores — IsThereAnyDeal (ITAD) API

Docs: https://docs.isthereanydeal.com/

- Sole source for Steam current price and history. No self-collected Steam snapshots.
- Also provides history for other official stores (GOG, Humble, Fanatical, GMG, Epic, ...).
- Auth: API key (`key` query param or `ITAD-API-Key` header). Rate limit ~1000 req / 5 min (verified email). Respect `429` + `Retry-After`.
- Endpoints used:
  - `POST /lookup/id/shop/61/v1` — Steam appid → ITAD game UUID (Steam shop id = 61).
  - `GET /games/history/v2?id=&country=&shops=&since=` — price change log. Default window is 3 months; pass `since` for full history.
  - `POST /games/overview/v2` / `POST /games/prices/v3` — current prices and lows (batch, up to 200 ids).
- ToS: private personal use allowed; do not modify data; do not build a competing service.

### Loaded.com (key reseller) — AllKeyShop price history endpoint

- Endpoint (undocumented, unauthenticated):
  `GET https://www.allkeyshop.com/api/price_history_api.php?normalised_name=<aksId>&currency=EUR|GBP|USD&database=allkeyshop.com&v2=1`
- Response: `{ history[], merchants{}, editions{}, regions{}, officialMerchants, lower_official_price, lower_keyshops_price }`.
  - `history[]` record: `{ merchant_id, edition, region, last_price, min_discount_price, best_discount_code, start, end }` — one record = a constant-price interval. Gaps = not listed.
  - `last_price` may be missing on the newest/open record → fall back to `min_discount_price`.
- Loaded = `merchant_id 9`.
- Loaded history begins 2026-03-07. Accepted limitation.
- Catalog (id ↔ name, ~215k entries): `GET https://www.allkeyshop.com/api/v2/vaks.php?action=gameNames&currency=eur`. Cached locally, refreshed weekly.
- Currency: EUR for euro regions, GBP for UK, USD for USD regions.
- Etiquette / risk:
  - AllKeyShop `robots.txt` disallows `/api` with `Crawl-delay: 5`. Accepted grey area for personal, non-redistributed use.
  - Throttle to ≥ 5 s between requests; cache aggressively; never redistribute data.
  - Endpoint is undocumented and has changed before — guarded by `pnpm check:sources`.
- Fetch policy: one full backfill per game, then refresh only when data is older than 24h.

### Reseller source abstraction

All reseller data goes through a `ResellerSource` interface so more shops can be added later. Kinguin, G2A, GAMIVO, etc. are already present in the AllKeyShop response — adding them should be configuration, not new collectors.

### Rejected sources (and why)

| Source | Reason |
|---|---|
| SteamDB | No API, ToS forbids scraping, Cloudflare. Linked out to only. |
| gg.deals free API | Aggregate keyshop low only, no per-store, no time series. Premium is commercial-only. |
| Loaded affiliate feed / affiliate networks | Requires application; current prices only. |
| Scraping loaded.com directly | Cloudflare challenge on all pages; no history. |
| CheapShark | No keyshops. |

### Future enhancement

- Wayback Machine snapshots of `loaded.com` product pages (JSON-LD `Offer` price) to add sparse points for Sep 2025 – Mar 2026. `cdkeys.com` is excluded from Wayback.

## Game matching (Steam appid → AllKeyShop id)

AllKeyShop data has no Steam appid; matching is by name.

1. Normalise both names: lowercase, strip ™/®/©, punctuation, edition suffixes, collapse whitespace.
2. Exact normalised match → high confidence.
3. Else fuzzy match → confidence score; below threshold → unmatched.
4. Manual override: unmatched or low-confidence rows get a "fix match" control to search the cached catalog and pick a product. Stored per appid and takes precedence over automatic matching.
5. Low-confidence matches show a `?` badge in the overview.

Steam appid → ITAD id uses the ITAD lookup endpoint (no name matching).

## Reseller price selection

AllKeyShop history is split by edition and key region (e.g. "Steam Global", "Steam EMEA", "Steam ROW", "Steam EU", "Steam Gift ...").

- Region compatibility: a mapping from user region → set of AllKeyShop key regions that activate there. Incompatible keys are excluded everywhere (never counted as "cheapest").
- Steam-platform keys only. Loaded sometimes sells only GOG/Rockstar/Epic keys for a Steam game (e.g. Cyberpunk 2077 → GOG, RDR2 → Rockstar); those games get an empty Loaded series. Keeps the comparison like-for-like. Future: per-game "include other platforms" toggle (`compatibleKeyRegionIds(..., { steamOnly: false })`).
- Default series: Standard Edition, compatible key regions only, min price across overlapping records per day.
- Game detail page has an edition selector to switch series.

## Views

### 1. Wishlist overview (`/u/<steamid64>`)

Table, one row per game:

- Current Steam price (and discount)
- Cheapest compatible reseller price (+ shop name)
- Steam all-time low
- Reseller all-time low
- % saved vs Steam
- Match-confidence badge / "fix match" where relevant

Sortable. Filters: "on sale", "cheaper at reseller".

### 2. Game detail (`/u/<steamid64>/app/<appid>` or `/app/<appid>`)

- One ECharts step-line chart overlaying all sources.
  - Default visible: Steam, Loaded.
  - Toggleable: other ITAD official stores.
- Range selector: 3M / 1Y / All.
- Crosshair tooltip showing every visible source's price on that date.
- Historical-low markers per source.
- Edition selector (reseller series).
- Links out: Steam store, SteamDB, shop pages.

## Loading and jobs

- Overview renders immediately from cache + ITAD (fast, batchable).
- AllKeyShop work goes through a DynamoDB-backed job queue, processed by the worker with the ≥ 5 s throttle.
- Jobs ordered by wishlist priority.
- UI shows live progress ("Loaded data: 37/100") and rows update as jobs complete (polling or SSE).
- `pnpm sync` CLI warms caches for a given steamid without opening the site.

## Edge cases

| Case | Behaviour |
|---|---|
| Unreleased game | Show "Unreleased"; show reseller pre-order prices if matched. |
| Free-to-play | Show "Free"; no chart; never queued for AllKeyShop. |
| DLC | Matched like any other item; "fix match" covers misses. |
| Delisted / no ITAD or AKS match | Show "No data" with outbound links. |
| Private wishlist | Clear error with instructions. |
| Source down / endpoint changed | Show cached data with a stale indicator; `check:sources` surfaces breakage. |

## Testing

- Test-first (Vitest) on core pure logic:
  - Name normalisation + matching
  - Merging AllKeyShop interval records into a daily series
  - Region-compatibility filtering and cheapest-key selection
  - Edition filtering
  - ITAD history → chart series
- Fixtures: real API responses recorded during implementation (e.g. AllKeyShop responses for Elden Ring `29109`, Cyberpunk 2077 `10539`, RDR2 `18688`, Hogwarts Legacy `51780`).
- `pnpm check:sources`: live smoke test hitting each source once and validating response shape.
- No end-to-end tests in v1.

## Configuration

- `STEAM_API_KEY` — for `ResolveVanityURL` / `GetPlayerSummaries`.
- `ITAD_API_KEY`
- `DATABASE_URL`
- `AKS_THROTTLE_MS` (default 5000)

## Out of scope for v1

- Accounts, price alerts, notifications
- Currencies other than EUR/GBP/USD; currency conversion
- Resellers beyond Loaded (architecture supports them)
- Wayback backfill
- Hosted deployment / Lambda
