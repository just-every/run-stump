CREATE TABLE stump_bio_versions (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES stump_accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  header TEXT NOT NULL,
  entries TEXT NOT NULL CHECK (json_valid(entries)),
  medium TEXT NOT NULL,
  publish_at INTEGER NOT NULL,
  superseded INTEGER NOT NULL DEFAULT 0 CHECK (superseded IN (0, 1)),
  UNIQUE (account_id, revision)
);

-- Standalone short links have no publication gate. Bio links inherit the
-- visibility of the version in which their destination was first published.
ALTER TABLE stump_short_links ADD COLUMN bio_version_id TEXT REFERENCES stump_bio_versions(id) ON DELETE CASCADE;
CREATE INDEX stump_short_links_bio_version ON stump_short_links (bio_version_id);
