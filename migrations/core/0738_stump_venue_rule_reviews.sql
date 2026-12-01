CREATE TABLE stump_venue_rule_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  check_every_hours INTEGER NOT NULL DEFAULT 24 CHECK(check_every_hours BETWEEN 1 AND 720),
  max_rule_age_days INTEGER NOT NULL DEFAULT 30 CHECK(max_rule_age_days BETWEEN 1 AND 365)
);
INSERT INTO stump_venue_rule_settings(id) VALUES(1);

CREATE TABLE stump_venue_rule_pages (
  venue_id TEXT NOT NULL REFERENCES stump_venues(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  version TEXT NOT NULL,
  page_text TEXT,
  checked_at INTEGER NOT NULL,
  succeeded_at INTEGER,
  error TEXT,
  review_id TEXT,
  PRIMARY KEY (venue_id, source_url)
);

CREATE TABLE stump_venue_rule_reviews (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES stump_venues(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT
);

-- A source can cover several structured rules, or come from a venue list before any rule is set.
CREATE VIEW stump_venue_rule_sources AS
  SELECT v.id AS venue_id, v.created_by AS owner_id, trim(json_extract(r.value,'$.source_url')) AS source_url
    FROM stump_venues v, json_each(v.rules) r
    WHERE v.archived=0 AND v.status<>'excluded' AND json_type(r.value,'$.source_url')='text'
      AND trim(json_extract(r.value,'$.source_url'))<>''
  UNION
  SELECT v.id, v.created_by, trim(u.value)
    FROM stump_venues v JOIN stump_venue_imports i ON i.venue_id=v.id, json_each(i.value_json,'$.rules_urls') u
    WHERE v.archived=0 AND v.status<>'excluded' AND u.type='text' AND trim(u.value)<>'';
