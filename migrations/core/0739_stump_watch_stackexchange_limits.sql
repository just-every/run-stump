-- One Stack Exchange request stream per installation, even after a watch is removed.
CREATE TABLE stump_stackexchange_limits (
  id INTEGER PRIMARY KEY CHECK(id=1),
  blocked_until INTEGER,
  lease_id TEXT,
  lease_until INTEGER
);

INSERT INTO stump_stackexchange_limits (id, blocked_until)
SELECT 1, MAX(blocked_until) FROM stump_watch_sources WHERE source_key GLOB 'stackexchange:*';

UPDATE stump_watch_sources SET blocked_until=NULL WHERE source_key GLOB 'stackexchange:*';
