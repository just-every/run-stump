-- The company's own Meta app, which connects both Facebook Pages and Instagram
-- professional accounts. One app, one row; both keys are sealed together and
-- client_id holds the App ID masked for display.
CREATE TABLE stump_meta_app (
  id INTEGER PRIMARY KEY CHECK(id=1),
  client_id TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

-- Which connected accounts each person's Meta consent opened, so removing the
-- app or asking Meta for deletion finds them. Only a digest of Meta's app-scoped
-- user id is kept.
CREATE TABLE stump_meta_grants (
  account_id TEXT PRIMARY KEY,
  user_hash TEXT NOT NULL,
  granted_at INTEGER NOT NULL
);
CREATE INDEX stump_meta_grants_user ON stump_meta_grants(user_hash);

-- The Instagram container an item's post is published from. A container
-- publishes at most once, so the same one is asked again after a lost answer.
CREATE TABLE stump_meta_containers (
  item_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  container_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(item_id,account_id)
);

-- Each deletion or removal Meta asked for, by the code its status page answers.
CREATE TABLE stump_meta_requests (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('data_deletion','deauthorize')),
  request_hash TEXT NOT NULL UNIQUE,
  accounts INTEGER NOT NULL CHECK(accounts>=0),
  at INTEGER NOT NULL
);
