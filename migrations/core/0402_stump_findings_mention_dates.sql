-- The weekly report pages through active findings by publication time, falling back to discovery time.
CREATE INDEX stump_findings_mention_dates ON stump_findings(coalesce(published_at,created_at),id)
  WHERE state<>'dismissed';
