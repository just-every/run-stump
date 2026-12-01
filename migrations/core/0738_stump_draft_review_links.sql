CREATE TABLE stump_draft_review_links (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES stump_items(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  network TEXT,
  allow_comments INTEGER NOT NULL CHECK(allow_comments IN (0,1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
  revoked_at INTEGER,
  FOREIGN KEY (item_id, revision) REFERENCES stump_item_revisions(item_id, revision) ON DELETE CASCADE
);
CREATE INDEX stump_draft_review_links_item ON stump_draft_review_links(item_id, created_at);

CREATE TABLE stump_draft_review_events (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES stump_draft_review_links(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('preview_opened','outside_comment')),
  at INTEGER NOT NULL,
  reviewer_name TEXT,
  comment TEXT,
  CHECK((kind='preview_opened' AND reviewer_name IS NULL AND comment IS NULL)
     OR (kind='outside_comment' AND reviewer_name IS NOT NULL AND comment IS NOT NULL))
);
CREATE INDEX stump_draft_review_events_link ON stump_draft_review_events(link_id, at);
