CREATE TABLE stump_short_links (
  code TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  preview_hits INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX stump_short_links_recent ON stump_short_links (created_at DESC, code DESC);

-- The latest revision is the live destination. A revision is appended without
-- rewriting the previous destination or the link's counters.
CREATE TABLE stump_short_link_versions (
  code TEXT NOT NULL REFERENCES stump_short_links(code) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  destination TEXT NOT NULL,
  person_id TEXT NOT NULL,
  agent_id TEXT,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (code, revision)
);
