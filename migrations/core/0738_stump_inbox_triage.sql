ALTER TABLE stump_inbox_items ADD COLUMN assignee_id TEXT REFERENCES stump_people(id) ON DELETE SET NULL;
ALTER TABLE stump_inbox_items ADD COLUMN assignment_unread_at INTEGER;
ALTER TABLE stump_inbox_items ADD COLUMN labels TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(labels));
ALTER TABLE stump_inbox_items ADD COLUMN snoozed_until INTEGER;
ALTER TABLE stump_inbox_items ADD COLUMN done_at INTEGER;

CREATE INDEX stump_inbox_items_assignee ON stump_inbox_items(assignee_id, assignment_unread_at) WHERE assignee_id IS NOT NULL;
