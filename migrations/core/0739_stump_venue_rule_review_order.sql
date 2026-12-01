ALTER TABLE stump_venue_rule_reviews ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;

WITH ordered AS (
  SELECT id, row_number() OVER (PARTITION BY venue_id,source_url ORDER BY opened_at,rowid) AS sequence
    FROM stump_venue_rule_reviews
)
UPDATE stump_venue_rule_reviews
SET sequence=(SELECT ordered.sequence FROM ordered WHERE ordered.id=stump_venue_rule_reviews.id);

CREATE UNIQUE INDEX stump_venue_rule_review_order ON stump_venue_rule_reviews(venue_id,source_url,sequence);
CREATE INDEX stump_venue_rule_review_pending ON stump_venue_rule_reviews(venue_id,source_url,sequence)
  WHERE reviewed_at IS NULL;

-- Undo can keep an edited venue after releasing its import provenance.
ALTER TABLE stump_venues ADD COLUMN rule_source_urls TEXT NOT NULL DEFAULT '[]'
  CHECK(json_valid(rule_source_urls) AND json_type(rule_source_urls)='array');
UPDATE stump_venues
SET rule_source_urls=(
  SELECT json_extract(value_json,'$.rules_urls') FROM stump_venue_imports
  WHERE venue_id=stump_venues.id
)
WHERE id IN (SELECT venue_id FROM stump_venue_imports WHERE json_type(value_json,'$.rules_urls')='array');

DROP VIEW stump_venue_rule_sources;
CREATE VIEW stump_venue_rule_sources AS
  SELECT v.id AS venue_id, v.created_by AS owner_id, trim(json_extract(r.value,'$.source_url')) AS source_url
    FROM stump_venues v, json_each(v.rules) r
    WHERE v.archived=0 AND v.status<>'excluded' AND json_type(r.value,'$.source_url')='text'
      AND trim(json_extract(r.value,'$.source_url'))<>''
  UNION
  SELECT v.id, v.created_by, trim(u.value)
    FROM stump_venues v, json_each(v.rule_source_urls) u
    WHERE v.archived=0 AND v.status<>'excluded' AND u.type='text' AND trim(u.value)<>'';
