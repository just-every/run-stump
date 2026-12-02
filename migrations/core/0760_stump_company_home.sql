-- Public information supplied during setup, separate from staff Brand edits.
-- The singleton is also the durable receipt for the installer's first content.
CREATE TABLE stump_company_home (
  id INTEGER PRIMARY KEY CHECK(id=1),
  name TEXT NOT NULL,
  about TEXT,
  website TEXT,
  email TEXT,
  offers TEXT NOT NULL CHECK(json_valid(offers)),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
