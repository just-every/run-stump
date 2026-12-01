-- The import door's Hootsuite targets, separate from Buffer's lineage.
CREATE TABLE stump_hootsuite_imports (
  target_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind = 'ledger_entry'),
  native_id TEXT NOT NULL UNIQUE,
  kit_revision TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  native_marker TEXT NOT NULL
);
