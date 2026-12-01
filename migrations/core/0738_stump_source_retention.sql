ALTER TABLE stump_findings ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE stump_findings ADD COLUMN source_checked_at INTEGER;
ALTER TABLE stump_findings ADD COLUMN source_deleted_at INTEGER;

CREATE INDEX stump_findings_bluesky_id ON stump_findings(json_extract(raw, '$.source_id')) WHERE source='bluesky';
CREATE INDEX stump_findings_bluesky_check ON stump_findings(watch_id, source_key, source_checked_at, id)
  WHERE source='bluesky' AND source_deleted_at IS NULL;
CREATE INDEX stump_watch_deliveries_finding ON stump_watch_deliveries(finding_id);

CREATE TABLE stump_source_terms (
  source_key TEXT PRIMARY KEY,
  terms TEXT NOT NULL,
  reviewed_on TEXT NOT NULL,
  terms_url TEXT
);
