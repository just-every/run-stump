-- Keep redirect totals on the destination that received them, without a visitor log.
ALTER TABLE stump_short_link_versions ADD COLUMN clicks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stump_short_link_versions ADD COLUMN preview_hits INTEGER NOT NULL DEFAULT 0;

-- A previously edited link has no trustworthy split. Leave its old totals on
-- the link alone. The reader detects the difference and labels it partial.
UPDATE stump_short_link_versions AS v
SET (clicks, preview_hits) = (SELECT clicks, preview_hits FROM stump_short_links WHERE code=v.code)
WHERE revision=1 AND NOT EXISTS (SELECT 1 FROM stump_short_link_versions WHERE code=v.code AND revision>1);

-- The redirect's UPDATE ... RETURNING selects this same latest revision.
CREATE TRIGGER stump_redirect_revision AFTER UPDATE OF clicks, preview_hits ON stump_short_links
BEGIN
  UPDATE stump_short_link_versions
  SET clicks=clicks+NEW.clicks-OLD.clicks, preview_hits=preview_hits+NEW.preview_hits-OLD.preview_hits
  WHERE code=NEW.code AND revision=(SELECT MAX(revision) FROM stump_short_link_versions WHERE code=NEW.code);
END;

ALTER TABLE stump_stack_connections ADD COLUMN stats_key_sealed TEXT;
ALTER TABLE stump_stack_connections ADD COLUMN signup_goal TEXT;
