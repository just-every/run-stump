CREATE TABLE stump_ledger_performance (
  entry_id TEXT NOT NULL REFERENCES stump_ledger(id) ON DELETE CASCADE,
  network_id TEXT NOT NULL,
  posted_at INTEGER NOT NULL,
  day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 7),
  read_at INTEGER NOT NULL,
  likes INTEGER CHECK(likes >= 0),
  reposts INTEGER CHECK(reposts >= 0),
  replies INTEGER CHECK(replies >= 0),
  PRIMARY KEY (entry_id, network_id, posted_at, day)
);
