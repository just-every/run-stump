-- The follower count a request to post states: the network's own count, held
-- still until it has moved a real step (src/stump/publish/audience.ts). Null
-- until the network reports a count again, and follower_count speaks for it.
ALTER TABLE stump_accounts ADD COLUMN audience INTEGER;
