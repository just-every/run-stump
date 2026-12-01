CREATE TABLE stump_changelog_feeds (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT,
  connected INTEGER NOT NULL DEFAULT 1,
  etag TEXT,
  last_modified TEXT,
  content_hash TEXT,
  next_poll_at INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  last_error TEXT
);

CREATE INDEX stump_changelog_feeds_due ON stump_changelog_feeds(connected, next_poll_at);

CREATE TABLE stump_changelog_releases (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL REFERENCES stump_changelog_feeds(id),
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  text TEXT NOT NULL,
  published_at TEXT,
  sha256 TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  UNIQUE (feed_id, guid)
);
