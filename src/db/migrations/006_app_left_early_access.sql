-- True when the app has left Early Access: apps.release_date is then the 1.0 date, and ITAD's release date
-- (first release, including Early Access) is needed for coverage checks. Otherwise Steam's date is trusted:
-- ITAD's may be another platform's launch (e.g. Epic or Switch before Steam).
ALTER TABLE apps ADD COLUMN left_early_access boolean NOT NULL DEFAULT false;

-- Force a one-time refetch of cached apps so they pick up the flag.
UPDATE apps SET updated_at = 'epoch';
