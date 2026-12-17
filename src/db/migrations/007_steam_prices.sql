-- Our own Steam store price observations (GetItems), per app and country. Rows are change points against the
-- merged Steam history (ITAD's Steam events + these rows): a row is added only when Steam's price differs from
-- what that history says at the time. price NULL = Steam doesn't sell the app at that moment.
CREATE TABLE steam_prices (
  appid    integer NOT NULL,
  country  text NOT NULL,
  ts       timestamptz NOT NULL,
  price    numeric,
  regular  numeric,
  cut      integer,
  currency text NOT NULL,
  PRIMARY KEY (appid, country, ts)
);

-- Last time each app's Steam price was checked (whether or not it changed). observed = Steam gave a price (or
-- said it's not sold); false = its own package couldn't be identified, so the check says nothing about the price.
CREATE TABLE steam_price_checks (
  appid      integer NOT NULL,
  country    text NOT NULL,
  checked_at timestamptz NOT NULL,
  observed   boolean NOT NULL,
  PRIMARY KEY (appid, country)
);
