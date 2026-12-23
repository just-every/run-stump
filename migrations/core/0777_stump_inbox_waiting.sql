-- stump.outside.list asks every few minutes what arrived since a time and still waits: read by arrival, not by scan.
CREATE INDEX IF NOT EXISTS stump_inbox_items_waiting ON stump_inbox_items(received_at,id) WHERE done_at IS NULL AND kind<>'thread';
