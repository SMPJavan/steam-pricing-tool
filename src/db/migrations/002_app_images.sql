-- Store images from GetItems assets. NULL = not fetched yet (rows cached before this
-- migration get refetched once); '' = fetched, Steam returned no assets.
ALTER TABLE apps
  ADD COLUMN capsule_url text,
  ADD COLUMN header_url  text;
