-- The watch diary (vera/sync/worker/diary.js; a line's fields are in vera/stats/contract.js). Nothing writes here yet.
-- line: the wire line as JSON. The s… columns are server time, which is what merges and deletes compare. seq is the
-- accept order, per account (diary_accounts.seq), and only a pull cursor. s_start is the start accepted first.
-- s_deleted_at: when the row was deleted. Never cleared, also when a newer opinion brings the row back.
CREATE TABLE IF NOT EXISTS diary_lines (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  s_start INTEGER NOT NULL,
  s_end INTEGER NOT NULL,
  s_opinion_at INTEGER,
  s_edited_at INTEGER NOT NULL,
  s_deleted_at INTEGER,
  line TEXT NOT NULL,
  PRIMARY KEY (account, viewer, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS diary_lines_seq ON diary_lines(account, seq);

-- One row per account: its salt, its next seq, and the bytes its lines take (the quota)
CREATE TABLE IF NOT EXISTS diary_accounts (
  account TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- state: 'hidden', 'restored' or 'deleted'. deleted_at: Delete all, lines started at or before it are
-- refused. Merged ids keep their own row here: a late upload is checked against the id it was made under
CREATE TABLE IF NOT EXISTS diary_viewers (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  state TEXT,
  state_at INTEGER,
  deleted_at INTEGER,
  seq INTEGER NOT NULL,
  PRIMARY KEY (account, viewer)
) WITHOUT ROWID;

-- Profiles that were merged: a late upload under the old id goes to the kept one
CREATE TABLE IF NOT EXISTS diary_alias (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  kept TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (account, viewer)
) WITHOUT ROWID;

-- What was done once: 'import' and 'opinions' per viewer (device ''), 'cutover' per device
CREATE TABLE IF NOT EXISTS diary_markers (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  name TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (account, viewer, name, device)
) WITHOUT ROWID;
