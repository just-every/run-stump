-- Extend the source-specific author block list without changing existing entries.
CREATE TABLE stump_blocked_authors_next (
  source TEXT NOT NULL DEFAULT '' CHECK(source IN ('', 'hn', 'rss', 'bluesky', 'mastodon', 'discourse')),
  handle TEXT NOT NULL CHECK(length(handle) BETWEEN 1 AND 300),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, handle)
);
INSERT INTO stump_blocked_authors_next SELECT source, handle, created_by, created_at FROM stump_blocked_authors;
DROP TABLE stump_blocked_authors;
ALTER TABLE stump_blocked_authors_next RENAME TO stump_blocked_authors;

-- A forum's Retry-After applies to every watch on that installation.
CREATE TABLE stump_discourse_backoffs (
  origin TEXT PRIMARY KEY,
  retry_at INTEGER NOT NULL
);
