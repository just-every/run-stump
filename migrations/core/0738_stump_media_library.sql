ALTER TABLE stump_media ADD COLUMN rights TEXT CHECK (rights IN ('company', 'licensed', 'third_party'));
ALTER TABLE stump_media ADD COLUMN rights_note TEXT;
ALTER TABLE stump_media ADD COLUMN version TEXT NOT NULL DEFAULT '';

CREATE TABLE stump_item_media (
  item_id TEXT NOT NULL REFERENCES stump_items(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES stump_media(id),
  attached_at INTEGER NOT NULL,
  PRIMARY KEY (item_id, media_id)
);
CREATE INDEX stump_item_media_asset ON stump_item_media(media_id, item_id);

INSERT INTO stump_item_media (item_id, media_id, attached_at)
SELECT i.id,m.id,m.created_at FROM stump_media m JOIN stump_items i ON i.id=m.item_id;

CREATE TABLE stump_ledger_media (
  ledger_id TEXT NOT NULL REFERENCES stump_ledger(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES stump_media(id),
  PRIMARY KEY (ledger_id, media_id)
);
CREATE INDEX stump_ledger_media_asset ON stump_ledger_media(media_id, ledger_id);

INSERT INTO stump_ledger_media (ledger_id, media_id)
SELECT l.id,a.media_id FROM stump_ledger l JOIN stump_item_media a ON a.item_id=l.item_id
WHERE l.route='published' AND l.state IN ('posted','removed','deleted');
