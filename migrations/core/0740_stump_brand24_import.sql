-- Import-kit revisions and native snapshots for Brand24 history.
CREATE TABLE stump_brand24_imports (
  target_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('watch','finding')),
  native_id TEXT NOT NULL UNIQUE,
  kit_revision TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  native_snapshot TEXT NOT NULL CHECK(json_valid(native_snapshot))
);
