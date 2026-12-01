-- The maker's Show HN brief, separate from the words they publish themselves.
ALTER TABLE stump_handoffs ADD COLUMN show_hn TEXT CHECK(show_hn IS NULL OR json_valid(show_hn));
