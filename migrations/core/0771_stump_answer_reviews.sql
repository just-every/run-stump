-- Native decisions only. Keep earlier decisions for audit, never as a fallback.
CREATE TABLE stump_answer_reviews (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  venue_id TEXT NOT NULL,
  venue_revision INTEGER NOT NULL,
  context_hash TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('noncommercial','promotion','withdrawn')),
  reason TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  reviewer_revision INTEGER NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE(item_id,sequence)
);

-- A pre-existing hand-off never inherits a later decision.
ALTER TABLE stump_handoffs ADD COLUMN answer_review_id TEXT;
