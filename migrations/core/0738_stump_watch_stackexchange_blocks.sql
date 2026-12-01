-- Keep existing author blocks and allow the new watch source.
CREATE TABLE stump_blocked_authors_next (
  source TEXT NOT NULL DEFAULT '' CHECK(source IN ('', 'hn', 'rss', 'bluesky', 'mastodon', 'stackexchange')),
  handle TEXT NOT NULL CHECK(length(handle) BETWEEN 1 AND 300),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, handle)
);

INSERT INTO stump_blocked_authors_next (source, handle, created_by, created_at)
SELECT source, handle, created_by, created_at FROM stump_blocked_authors;

DROP TABLE stump_blocked_authors;
ALTER TABLE stump_blocked_authors_next RENAME TO stump_blocked_authors;
