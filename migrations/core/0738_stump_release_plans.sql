-- A changelog entry has one plan per installation. Its drafts and proposals
-- are saved together, and the hand-off queue records each approved proposal.
CREATE TABLE stump_release_plans (
  id TEXT PRIMARY KEY NOT NULL,
  source_url TEXT NOT NULL UNIQUE,
  source_title TEXT,
  product_id TEXT REFERENCES stump_products(id) ON DELETE SET NULL,
  drafts TEXT NOT NULL CHECK(json_valid(drafts)),
  handoffs TEXT NOT NULL CHECK(json_valid(handoffs)),
  skipped TEXT NOT NULL CHECK(json_valid(skipped)),
  created_at INTEGER NOT NULL
);
ALTER TABLE stump_handoffs ADD COLUMN release_plan_id TEXT REFERENCES stump_release_plans(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX stump_handoffs_release_venue ON stump_handoffs(release_plan_id,venue_id) WHERE release_plan_id IS NOT NULL;
