CREATE TABLE stump_hootsuite_history (
  kind TEXT NOT NULL CHECK (kind IN ('contact','conversation','message')),
  source_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  PRIMARY KEY (kind, source_id)
) WITHOUT ROWID;
