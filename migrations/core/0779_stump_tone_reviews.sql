-- One independent decision per requested revision. The text stays in the
-- revision ledger. A later save cannot inherit a release.
CREATE TABLE stump_tone_reviews (
  item_id TEXT NOT NULL REFERENCES stump_items(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE,
  requested_by TEXT NOT NULL,
  agent_id TEXT,
  requested_at INTEGER NOT NULL,
  reviewer_id TEXT,
  decision TEXT CHECK(decision IN ('approved','changes_requested')),
  comment TEXT,
  decided_at INTEGER,
  released_by TEXT,
  released_at INTEGER,
  PRIMARY KEY (item_id, revision),
  FOREIGN KEY (item_id, revision) REFERENCES stump_item_revisions(item_id, revision) ON DELETE CASCADE,
  CHECK(reviewer_id IS NULL OR reviewer_id <> requested_by),
  CHECK(released_at IS NULL OR (decision IS 'approved' AND released_by IS NOT NULL))
);
