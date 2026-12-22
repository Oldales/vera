-- The watch diary (vera/sync/worker/diary.js; a line's fields are in vera/stats/contract.js). Nothing writes here yet.
-- line: the wire line as JSON. The s… columns are server time, which is what merges and deletes compare. seq is the
-- accept order, per account (diary_accounts.seq), and only a pull cursor. s_start is the start accepted first.
-- s_deleted_at: when the row was deleted. Never cleared, also when a newer opinion brings the row back.
-- made: the id the line was made under, when that viewer was merged into this one since (madeUnder); else NULL.
-- A tombstone has 0 in s_start, s_end and s_edited_at, and stays when a Delete all covers it or its viewer is emptied.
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
  made TEXT,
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
-- refused. Merged ids keep their own row here: a line is checked against the id it was made under, and Delete all
-- names every id it is for. emptied_seq: the row's seq at the last hard delete. Never cleared, so a device that was away
-- until after a restore still learns which of its lines went
CREATE TABLE IF NOT EXISTS diary_viewers (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  state TEXT,
  state_at INTEGER,
  deleted_at INTEGER,
  emptied_seq INTEGER,
  seq INTEGER NOT NULL,
  PRIMARY KEY (account, viewer)
) WITHOUT ROWID;

-- Profiles that were merged: a late upload under the old id goes to the kept one. emptied_seq: the latest hard delete of any
-- viewer this one ended at before, for a device that still has lines under it
CREATE TABLE IF NOT EXISTS diary_alias (
  account TEXT NOT NULL,
  viewer TEXT NOT NULL,
  kept TEXT NOT NULL,
  emptied_seq INTEGER,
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
