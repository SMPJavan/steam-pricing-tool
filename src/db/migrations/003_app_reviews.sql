-- Steam review summary per app. NULL label = no reviews (or not fetched yet).
ALTER TABLE apps
  ADD COLUMN review_label text,
  ADD COLUMN review_pct integer,
  ADD COLUMN review_count integer;

-- Force a one-time refetch of cached apps so they pick up review data.
UPDATE apps SET updated_at = 'epoch';
