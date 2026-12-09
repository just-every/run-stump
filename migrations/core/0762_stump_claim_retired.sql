-- A retired claim stays on record with every draft that used it, and backs no new draft (STUMP-BRAND-003.6).
ALTER TABLE stump_claims ADD COLUMN retired_at INTEGER;
ALTER TABLE stump_claims ADD COLUMN retired_by TEXT;
