-- NULL keeps the original item-id rule, including drafts already approved or in flight.
ALTER TABLE stump_items ADD COLUMN utm_content TEXT;
CREATE UNIQUE INDEX stump_creative_label ON stump_items(utm_content) WHERE utm_content IS NOT NULL;

-- Capture only direct tags and local short codes from the network read-back.
-- Corrections leave this evidence alone. NULL means the record predates capture.
ALTER TABLE stump_ledger ADD COLUMN link_refs TEXT;
ALTER TABLE stump_short_link_versions ADD COLUMN utm_content TEXT;
CREATE INDEX stump_legacy_link_posts ON stump_ledger(route, confirmation) WHERE link_refs IS NULL;
CREATE INDEX stump_legacy_redirects ON stump_short_link_versions(code) WHERE utm_content IS NULL;
