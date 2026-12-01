CREATE TABLE stump_sprout_imports (
  entry_id TEXT PRIMARY KEY,
  kit_revision TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  native_marker TEXT NOT NULL,
  released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0, 1))
);
