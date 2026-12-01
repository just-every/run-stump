CREATE TABLE stump_signoff_paths (
  account_id TEXT PRIMARY KEY REFERENCES stump_accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  steps TEXT NOT NULL CHECK(json_valid(steps))
);

CREATE TABLE stump_item_signoff (
  item_id TEXT PRIMARY KEY REFERENCES stump_items(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES stump_accounts(id) ON DELETE CASCADE,
  path_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  id TEXT NOT NULL,
  next_step INTEGER NOT NULL DEFAULT 1,
  signed_by TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(signed_by)),
  comment TEXT
);
