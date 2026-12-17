-- Wishlists ------------------------------------------------------------------
CREATE TABLE wishlists (
  steam_id   text PRIMARY KEY,
  status     text NOT NULL CHECK (status IN ('ok', 'private')),
  fetched_at timestamptz NOT NULL
);

CREATE TABLE wishlist_items (
  steam_id   text NOT NULL REFERENCES wishlists (steam_id) ON DELETE CASCADE,
  appid      integer NOT NULL,
  priority   integer NOT NULL,
  date_added timestamptz,
  removed_at timestamptz, -- still tracked, hidden from view
  PRIMARY KEY (steam_id, appid)
);

-- Steam apps -----------------------------------------------------------------
CREATE TABLE apps (
  appid       integer PRIMARY KEY,
  name        text NOT NULL,
  type        text NOT NULL,
  is_free     boolean NOT NULL,
  is_released boolean NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Steam appid -> ITAD id. itad_id null = looked up, not found.
CREATE TABLE app_itad (
  appid      integer PRIMARY KEY,
  itad_id    text,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- AllKeyShop catalog ---------------------------------------------------------
CREATE TABLE aks_catalog (
  id   integer PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE catalog_meta (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  refreshed_at timestamptz NOT NULL,
  entry_count  integer NOT NULL
);

-- appid -> AKS id. Manual rows are never overwritten by auto matching.
-- aks_id null = auto matching found nothing.
CREATE TABLE game_matches (
  appid      integer PRIMARY KEY,
  aks_id     integer,
  aks_name   text,
  confidence text CHECK (confidence IN ('exact', 'fuzzy', 'manual')),
  score      real,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ITAD -----------------------------------------------------------------------
CREATE TABLE itad_events (
  itad_id   text NOT NULL,
  country   text NOT NULL,
  ts        timestamptz NOT NULL,
  shop_id   integer NOT NULL,
  shop_name text NOT NULL,
  price     numeric(12, 2), -- null = delisted at that shop
  regular   numeric(12, 2),
  cut       integer,
  currency  text NOT NULL,
  PRIMARY KEY (itad_id, country, ts, shop_id)
);

CREATE TABLE itad_current (
  itad_id    text NOT NULL,
  country    text NOT NULL,
  shop_id    integer NOT NULL,
  shop_name  text NOT NULL,
  price      numeric(12, 2) NOT NULL,
  regular    numeric(12, 2) NOT NULL,
  cut        integer NOT NULL,
  currency   text NOT NULL,
  url        text NOT NULL,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (itad_id, country, shop_id)
);

-- Last successful fetch per (game, country, kind), so empty results are cached too.
CREATE TABLE itad_fetches (
  itad_id    text NOT NULL,
  country    text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('history', 'current')),
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (itad_id, country, kind)
);

-- AllKeyShop history ---------------------------------------------------------
CREATE TABLE aks_records (
  aks_id      integer NOT NULL,
  currency    text NOT NULL,
  merchant_id integer NOT NULL,
  edition_id  text NOT NULL,
  region_id   text NOT NULL,
  price       numeric(12, 2) NOT NULL,
  start_ts    timestamptz NOT NULL,
  end_ts      timestamptz,
  PRIMARY KEY (aks_id, currency, merchant_id, edition_id, region_id, start_ts)
);

CREATE TABLE aks_meta (
  aks_id     integer NOT NULL,
  currency   text NOT NULL,
  editions   jsonb NOT NULL,
  regions    jsonb NOT NULL,
  merchants  jsonb NOT NULL,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (aks_id, currency)
);

-- Currencies that have been viewed (data is only collected for these).
CREATE TABLE region_views (
  currency       text PRIMARY KEY,
  last_viewed_at timestamptz NOT NULL
);

-- Job queue ------------------------------------------------------------------
CREATE TABLE jobs (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL,
  key          text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}',
  priority     integer NOT NULL DEFAULT 0, -- lower runs first
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX jobs_active_key ON jobs (kind, key) WHERE status IN ('pending', 'running');
CREATE INDEX jobs_claim ON jobs (priority, id) WHERE status = 'pending';
CREATE INDEX jobs_kind_key ON jobs (kind, key, updated_at DESC);
