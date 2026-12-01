CREATE TABLE stump_opportunities (
  finding_id TEXT PRIMARY KEY REFERENCES stump_findings(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  route TEXT NOT NULL CHECK(route IN ('publish','handoff_draft','handoff_brief')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

ALTER TABLE stump_handoffs ADD COLUMN opportunity_id TEXT REFERENCES stump_opportunities(finding_id) ON DELETE SET NULL;
CREATE UNIQUE INDEX stump_handoffs_opportunity ON stump_handoffs(opportunity_id) WHERE opportunity_id IS NOT NULL;

ALTER TABLE stump_items ADD COLUMN opportunity_id TEXT REFERENCES stump_opportunities(finding_id) ON DELETE SET NULL;
CREATE UNIQUE INDEX stump_items_opportunity ON stump_items(opportunity_id) WHERE opportunity_id IS NOT NULL;
