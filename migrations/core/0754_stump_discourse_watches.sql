-- Preserve every field and rowid so archives made before the CHECK change can still restore.
CREATE TABLE stump_blocked_authors_saved AS
  SELECT rowid AS saved_rowid, source, handle, created_by, created_at FROM stump_blocked_authors;
DROP TABLE stump_blocked_authors;
CREATE TABLE stump_blocked_authors (
  source TEXT NOT NULL DEFAULT '' CHECK(source IN ('', 'hn', 'rss', 'bluesky', 'mastodon', 'discourse')),
  handle TEXT NOT NULL CHECK(length(handle) BETWEEN 1 AND 300),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (source, handle)
);
INSERT INTO stump_blocked_authors(rowid, source, handle, created_by, created_at)
  SELECT saved_rowid, source, handle, created_by, created_at FROM stump_blocked_authors_saved;
DROP TABLE stump_blocked_authors_saved;

-- A forum's Retry-After applies to every watch on that installation.
CREATE TABLE stump_discourse_backoffs (
  origin TEXT PRIMARY KEY,
  retry_at INTEGER NOT NULL
);
