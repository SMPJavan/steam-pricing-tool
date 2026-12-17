-- ITAD game info per ITAD id, fetched once and kept: a row means "fetched" (release_date may still be NULL).
-- release_date is ITAD's first release, which includes Early Access (Steam's release date is the 1.0 date).
CREATE TABLE itad_info (
  itad_id text PRIMARY KEY,
  release_date date,
  fetched_at timestamptz NOT NULL
);
