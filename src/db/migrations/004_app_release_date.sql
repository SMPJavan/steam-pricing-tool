-- Steam release date per app (GetItems release.steam_release_date). NULL = unknown.
-- Used to tell whether ITAD's Steam history covers the game's whole lifetime.
ALTER TABLE apps ADD COLUMN release_date date;

-- Force a one-time refetch of cached apps so they pick up release dates.
UPDATE apps SET updated_at = 'epoch';
