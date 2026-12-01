CREATE TABLE stump_campaigns (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES stump_products(id),
  name TEXT NOT NULL,
  goal TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL CHECK(ends_on >= starts_on),
  utm_campaign TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE INDEX stump_items_campaign ON stump_items(product_id, campaign);
CREATE INDEX stump_campaigns_product ON stump_campaigns(product_id);
CREATE INDEX stump_handoffs_campaign ON stump_handoffs(product_id, campaign);
CREATE INDEX stump_handoffs_item ON stump_handoffs(item_id);

-- A hand-off's backing draft appears once, as the hand-off.
CREATE VIEW stump_campaign_work AS
SELECT i.id, 'item' AS kind, i.product_id, i.campaign, i.format, i.state,
  COALESCE(i.subject, i.text, json_extract(i.parts, '$[0]'), i.format) AS label,
  i.text, i.parts, i.network AS source, i.scheduled_at AS planned_at, i.updated_at
FROM stump_items i
WHERE NOT EXISTS (SELECT 1 FROM stump_handoffs h WHERE h.item_id=i.id)
UNION ALL
SELECT h.id, 'handoff', h.product_id, h.campaign, 'handoff', h.state,
  COALESCE(v.name, 'Hand-off'), h.draft_text, NULL, COALESCE(v.platform, v.name),
  h.due_at, h.updated_at
FROM stump_handoffs h LEFT JOIN stump_venues v ON v.id=h.venue_id;
