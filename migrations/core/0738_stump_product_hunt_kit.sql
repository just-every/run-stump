ALTER TABLE stump_handoffs ADD COLUMN launch_kit TEXT CHECK(launch_kit IS NULL OR json_valid(launch_kit));
