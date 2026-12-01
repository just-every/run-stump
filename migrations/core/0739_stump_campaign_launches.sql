CREATE TABLE stump_campaign_launches (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES stump_campaigns(id),
  name TEXT NOT NULL,
  planned_on TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'planned' CHECK(state IN ('planned','launched','cancelled'))
);
CREATE INDEX stump_campaign_launches_date ON stump_campaign_launches(campaign_id, planned_on, id);

CREATE TABLE stump_campaign_archive_members (
  campaign_id TEXT NOT NULL REFERENCES stump_campaigns(id),
  kind TEXT NOT NULL CHECK(kind IN ('item','handoff')),
  member_id TEXT NOT NULL,
  PRIMARY KEY (campaign_id, kind, member_id)
);

-- Preserve the members of campaigns archived before this migration.
INSERT INTO stump_campaign_archive_members(campaign_id,kind,member_id)
SELECT c.id,w.kind,w.id FROM stump_campaigns c JOIN stump_campaign_work w
  ON w.product_id=c.product_id AND w.campaign=c.utm_campaign
WHERE c.archived_at IS NOT NULL;

CREATE VIEW stump_campaign_members AS
SELECT c.id AS campaign_id,w.* FROM stump_campaigns c JOIN stump_campaign_work w
  ON w.product_id=c.product_id AND w.campaign=c.utm_campaign
WHERE c.archived_at IS NULL
UNION ALL
SELECT a.campaign_id,w.* FROM stump_campaign_archive_members a JOIN stump_campaign_work w
  ON w.id=a.member_id AND w.kind=a.kind;

CREATE INDEX stump_ledger_campaign_item ON stump_ledger(item_id) WHERE handoff_id IS NULL;
