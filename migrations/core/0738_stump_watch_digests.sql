ALTER TABLE stump_watches ADD COLUMN digest TEXT CHECK(digest IS NULL OR json_valid(digest));
ALTER TABLE stump_watches ADD COLUMN digest_started_at INTEGER;
ALTER TABLE stump_watches ADD COLUMN digest_next_at INTEGER;
CREATE INDEX stump_watches_digest_due ON stump_watches(digest_next_at) WHERE digest_next_at IS NOT NULL;

-- A finding is assigned to a digest once. The digest reads the finding itself,
-- so erasing a finding also removes it from Listening's digest history.
ALTER TABLE stump_findings ADD COLUMN digest_at INTEGER;
CREATE INDEX stump_findings_watch_digest ON stump_findings(watch_id,digest_at,created_at);
