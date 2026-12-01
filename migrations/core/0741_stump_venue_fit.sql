-- Fit is computed on read; only company weights and reasoned editor overrides are stored.
ALTER TABLE stump_venue_products ADD COLUMN fit_override TEXT CHECK(fit_override IS NULL OR json_valid(fit_override));

CREATE TABLE stump_venue_fit_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  weights TEXT NOT NULL CHECK(json_valid(weights)),
  revision INTEGER NOT NULL
);

CREATE INDEX stump_findings_fit_recent ON stump_findings(COALESCE(published_at,created_at)) WHERE state<>'dismissed';
