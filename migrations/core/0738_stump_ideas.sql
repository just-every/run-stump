CREATE TABLE stump_ideas (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(links)),
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
  product_id TEXT,
  campaign TEXT,
  owner_id TEXT NOT NULL,
  finding_id TEXT,
  state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','shaping','ready','drafted','dropped')),
  drop_reason TEXT,
  draft_kind TEXT CHECK(draft_kind IN ('item','master')),
  draft_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((state='drafted')=(draft_id IS NOT NULL)),
  CHECK((draft_kind IS NULL)=(draft_id IS NULL)),
  CHECK((state='dropped')=(drop_reason IS NOT NULL))
);
CREATE INDEX stump_ideas_updated ON stump_ideas(updated_at DESC,id);
CREATE INDEX stump_ideas_finding ON stump_ideas(finding_id);

CREATE TABLE stump_idea_history (
  idea_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  from_state TEXT,
  to_state TEXT NOT NULL,
  reason TEXT,
  person_id TEXT NOT NULL,
  agent_id TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY(idea_id,revision)
);

CREATE TABLE stump_idea_media (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL,
  alt TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX stump_idea_media_idea ON stump_idea_media(idea_id,created_at,id);
