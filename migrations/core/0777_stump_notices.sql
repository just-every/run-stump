-- What each person has been told by mail about posts that need them (src/stump/notices/).
-- Rows hold ids and times only: never a post's words, an address or a mail's text.
CREATE TABLE stump_notices (
  event TEXT NOT NULL,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('failed', 'partly_posted', 'uncertain', 'held', 'reconnect', 'approval')),
  subject_id TEXT NOT NULL,
  mail_id TEXT NOT NULL,
  -- sending: claimed, before the provider answered. A run that ended there never sends it again.
  state TEXT NOT NULL CHECK(state IN ('sending', 'sent', 'unconfirmed')),
  told_at INTEGER NOT NULL,
  PRIMARY KEY(event, person_id)
);
CREATE INDEX stump_notices_mail ON stump_notices(mail_id);

-- A person's own choice about these mails, and when the next one may go. No row: mail is on.
CREATE TABLE stump_notice_people (
  person_id TEXT PRIMARY KEY,
  mail INTEGER NOT NULL DEFAULT 1 CHECK(mail IN (0, 1)),
  last_at INTEGER,
  refusals INTEGER NOT NULL DEFAULT 0,
  refused_code TEXT,
  next_at INTEGER
);
