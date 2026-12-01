CREATE TABLE stump_inbox_saved_replies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  text TEXT NOT NULL
);

ALTER TABLE stump_items ADD COLUMN inbox_template_id TEXT;
