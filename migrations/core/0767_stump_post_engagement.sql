-- One attempted observation of the publisher's original receipt. An interrupted
-- claim stays visible for reconciliation and cannot dispatch twice.
CREATE TABLE stump_post_engagement (
  entry_id TEXT NOT NULL REFERENCES stump_ledger(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_revision INTEGER NOT NULL,
  network TEXT NOT NULL CHECK(network IN ('x','linkedin')),
  network_id TEXT NOT NULL,
  posted_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  read_at INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  metrics TEXT CHECK(metrics IS NULL OR json_valid(metrics)),
  requests INTEGER NOT NULL DEFAULT 0,
  charge_micro INTEGER,
  retry_at INTEGER,
  PRIMARY KEY(entry_id,sequence)
);
CREATE UNIQUE INDEX stump_engagement_claim ON stump_post_engagement(account_id) WHERE read_at IS NULL;
CREATE INDEX stump_engagement_account ON stump_post_engagement(account_id,started_at);
CREATE INDEX stump_parts_by_network_id ON stump_item_parts(network_id,account_id);

-- Only credentials issued with this tool in the local catalogue include it.
ALTER TABLE stump_agent_credentials ADD COLUMN engagement INTEGER NOT NULL DEFAULT 0;
