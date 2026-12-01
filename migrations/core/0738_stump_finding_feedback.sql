CREATE TABLE stump_finding_feedback (
  finding_id TEXT NOT NULL REFERENCES stump_findings(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES stump_people(id) ON DELETE CASCADE,
  useful INTEGER NOT NULL CHECK(useful IN (0,1)),
  PRIMARY KEY (finding_id, person_id)
);
CREATE INDEX stump_finding_feedback_person ON stump_finding_feedback(person_id);
