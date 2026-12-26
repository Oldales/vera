-- dx.bi viewer sync: one row per Stremio account and synced key. Only from before sync_accounts (vera/sync/store.sql).
-- t: when the device changed it (the most recent wins); s: when this server stored it (what a device
-- asks for with "since"); v: the value, as JSON. The Stremio session key is never stored.
CREATE TABLE IF NOT EXISTS entries (
  account TEXT NOT NULL,
  k TEXT NOT NULL,
  t INTEGER NOT NULL,
  v TEXT NOT NULL,
  s INTEGER NOT NULL,
  PRIMARY KEY (account, k)
);
DROP INDEX IF EXISTS entries_since;

-- VERA:BEGIN vera/sync/quota.sql
-- For `entries`, which only a Worker from before 0009_one_row_an_account.sql writes to: the current one checks the limits on
-- the account's own row before it saves (SyncStoreSpec.lean). The limits are checked inside the same SQLite transaction as the writes,
-- including simultaneous requests: one value by the triggers, the whole account by vera_sync_limit.
DROP TRIGGER IF EXISTS vera_sync_insert_quota;
CREATE TRIGGER vera_sync_insert_quota BEFORE INSERT ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
-- The Worker's last write of a save goes in here: it stores nothing, and undoes the save when the account is over the
-- limits it gives (no row limit: NULL). Once a save, because it reads the whole account and D1 counts every row.
DROP VIEW IF EXISTS vera_sync_limit;
CREATE VIEW vera_sync_limit AS SELECT '' AS account, 0 AS max_bytes, 0 AS max_rows WHERE 0;
CREATE TRIGGER vera_sync_limit_check INSTEAD OF INSERT ON vera_sync_limit BEGIN
  SELECT CASE WHEN SUM(LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64) > NEW.max_bytes OR COUNT(*) > NEW.max_rows
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END FROM entries WHERE account = NEW.account;
END;
-- Protect against a stale plaintext request that passed its checks before a
-- concurrent request enabled encryption. This is in the write transaction.
DROP TRIGGER IF EXISTS vera_sync_no_downgrade;
CREATE TRIGGER vera_sync_no_downgrade BEFORE UPDATE OF v ON entries
WHEN OLD.k = 'settings' AND (
  (json_extract(OLD.v, '$.tmdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tmdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.mdblistKey.v.enc') = 1 AND json_extract(NEW.v, '$.mdblistKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.tvdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tvdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.veraOpenRouterKey.v.enc') = 1 AND json_extract(NEW.v, '$.veraOpenRouterKey.v.enc') IS NOT 1)
) BEGIN
  SELECT RAISE(ABORT, 'VERA_SYNC_ENCRYPTION');
END;
DROP TRIGGER IF EXISTS vera_sync_update_quota;
CREATE TRIGGER vera_sync_update_quota BEFORE UPDATE OF v ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
-- Per-account activity timestamp updated throttled on sync reads/writes so idle-account
-- pruning never deletes active accounts that read without writing settings.
CREATE TABLE IF NOT EXISTS account_activity (
  account TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS account_activity_last_seen ON account_activity(last_seen);
INSERT OR IGNORE INTO account_activity(account, last_seen)
  SELECT DISTINCT account, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM entries;
-- VERA:END vera/sync/quota.sql

-- VERA:BEGIN vera/sync/store.sql
-- What each Stremio account syncs, in one row (vera/sync/worker/store.js, SyncStoreSpec.lean): a save writes one row
-- whatever it changed. The table `entries` holds one row a key from before this; the Worker takes them in with an account's
-- next save.
CREATE TABLE IF NOT EXISTS sync_accounts (
  account TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  newest INTEGER NOT NULL,
  keys TEXT NOT NULL,
  vals TEXT NOT NULL
);
-- VERA:END vera/sync/store.sql

-- VERA:BEGIN vera/sync/logs.sql
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  app TEXT NOT NULL,
  version TEXT NOT NULL,
  at INTEGER NOT NULL,
  received INTEGER NOT NULL,
  kind TEXT NOT NULL,
  profile TEXT,
  text TEXT NOT NULL,
  count INTEGER NOT NULL,
  event TEXT,
  first_at INTEGER,
  -- (a SHA-256 of the entry's normalized text: what repeats fold by)
  fingerprint TEXT
);
-- (a report's id is unique: a resent one is stored once. Other entries' ids are only their receipts', round 5 review:
-- a unique id on every row made a retry with a pruned receipt fail its whole batch)
CREATE UNIQUE INDEX IF NOT EXISTS logs_report_event ON logs(account, device, event) WHERE kind = 'report';
CREATE UNIQUE INDEX IF NOT EXISTS logs_fingerprint ON logs(account, device, fingerprint);
CREATE INDEX IF NOT EXISTS logs_account_at ON logs(account, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS logs_at ON logs(at);
CREATE INDEX IF NOT EXISTS logs_reports ON logs(account, received DESC) WHERE kind = 'report';
CREATE INDEX IF NOT EXISTS logs_group_at ON logs(
  account, (CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END), at, id
);

-- Receipts make an additive upsert safe to retry after a lost response.
CREATE TABLE IF NOT EXISTS log_receipts (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  event TEXT NOT NULL,
  received INTEGER NOT NULL,
  PRIMARY KEY (account, device, event)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS log_receipts_received ON log_receipts(received);
CREATE INDEX IF NOT EXISTS log_receipts_account_oldest ON log_receipts(account, received, device, event);

-- At 20 reports per UTC day, eight days of receipts fit within 200 per account.
CREATE TABLE IF NOT EXISTS log_report_receipts (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  event TEXT NOT NULL,
  digest TEXT NOT NULL,
  received INTEGER NOT NULL,
  PRIMARY KEY (account, device, event)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS log_report_receipts_received ON log_report_receipts(received);
CREATE INDEX IF NOT EXISTS log_report_receipts_account_oldest ON log_report_receipts(account, received, device, event);
-- Every trigger is dropped and made again: applying this file again then updates a cap or a rule (IF NOT EXISTS
-- kept the old trigger as it was).
DROP TRIGGER IF EXISTS log_report_receipts_trim;
CREATE TRIGGER log_report_receipts_trim AFTER INSERT ON log_report_receipts
BEGIN
  DELETE FROM log_report_receipts WHERE (account, device, event) = (
    SELECT account, device, event FROM log_report_receipts WHERE account = NEW.account
    ORDER BY received DESC, device DESC, event DESC LIMIT 1 OFFSET 200
  );
END;

-- Rows the log may write a day (UTC day number), per scope: '' for all accounts, an account, or 'report:' and an
-- account. Replaces log_budget (all accounts only), which was only ever applied while testing.
DROP TABLE IF EXISTS log_budget;
CREATE TABLE IF NOT EXISTS log_spend (
  day INTEGER NOT NULL,
  scope TEXT NOT NULL,
  rows INTEGER NOT NULL,
  PRIMARY KEY (day, scope)
) WITHOUT ROWID;

DROP TRIGGER IF EXISTS log_spend_admit_insert;
CREATE TRIGGER log_spend_admit_insert BEFORE INSERT ON log_spend
WHEN NEW.rows < 0
BEGIN
  SELECT RAISE(ABORT, 'vera log admission denied');
END;
DROP TRIGGER IF EXISTS log_spend_admit_update;
CREATE TRIGGER log_spend_admit_update BEFORE UPDATE OF rows ON log_spend
WHEN NEW.rows < 0
BEGIN
  SELECT RAISE(ABORT, 'vera log admission denied');
END;

-- Replace the initial REV 65 counters if the schema was applied during testing.
DROP TRIGGER IF EXISTS logs_account_added;
DROP TRIGGER IF EXISTS logs_account_trim;
DROP TRIGGER IF EXISTS logs_account_removed;
DROP TABLE IF EXISTS log_account_sizes;

CREATE TABLE IF NOT EXISTS log_retention (
  account TEXT NOT NULL,
  bucket TEXT NOT NULL,
  rows INTEGER NOT NULL,
  PRIMARY KEY (account, bucket)
) WITHOUT ROWID;

-- Backfill only buckets whose counters do not already exist. Trim any legacy
-- overflow in this schema step; normal writes need one oldest-row lookup.
DELETE FROM logs WHERE id IN (
  SELECT id FROM (
    SELECT id, kind, ROW_NUMBER() OVER (
      PARTITION BY account, CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END
      ORDER BY at DESC, id DESC
    ) AS position FROM logs
  ) WHERE position > CASE kind WHEN 'crash' THEN 200 WHEN 'report' THEN 30 ELSE 1000 END
);
DELETE FROM log_receipts WHERE (account, device, event) IN (
  SELECT account, device, event FROM (
    SELECT account, device, event, ROW_NUMBER() OVER (
      PARTITION BY account ORDER BY received DESC, device DESC, event DESC
    ) AS position FROM log_receipts
  ) WHERE position > 5000
);
INSERT OR IGNORE INTO log_retention(account, bucket, rows)
  SELECT account, CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END AS bucket,
    COUNT(*) FROM logs GROUP BY account, bucket;
INSERT OR IGNORE INTO log_retention(account, bucket, rows)
  SELECT account, 'receipt', COUNT(*) FROM log_receipts GROUP BY account;

DROP TRIGGER IF EXISTS logs_retention_added;
CREATE TRIGGER logs_retention_added AFTER INSERT ON logs
BEGIN
  INSERT INTO log_retention(account, bucket, rows)
    VALUES (NEW.account, CASE WHEN NEW.kind IN ('crash', 'report') THEN NEW.kind ELSE 'ordinary' END, 1)
    ON CONFLICT(account, bucket) DO UPDATE SET rows = rows + 1;
END;

DROP TRIGGER IF EXISTS logs_retention_trim;
CREATE TRIGGER logs_retention_trim AFTER UPDATE OF rows ON log_retention
WHEN NEW.bucket <> 'receipt' AND NEW.rows >
  CASE NEW.bucket WHEN 'crash' THEN 200 WHEN 'report' THEN 30 ELSE 1000 END
BEGIN
  DELETE FROM logs WHERE id = (
    SELECT id FROM logs WHERE account = NEW.account
      AND (CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END) = NEW.bucket
    ORDER BY at, id LIMIT 1
  );
END;

DROP TRIGGER IF EXISTS logs_retention_removed;
CREATE TRIGGER logs_retention_removed AFTER DELETE ON logs
BEGIN
  UPDATE log_retention SET rows = rows - 1 WHERE account = OLD.account
    AND bucket = CASE WHEN OLD.kind IN ('crash', 'report') THEN OLD.kind ELSE 'ordinary' END;
  DELETE FROM log_retention WHERE account = OLD.account AND rows = 0;
END;

DROP TRIGGER IF EXISTS log_receipts_added;
CREATE TRIGGER log_receipts_added AFTER INSERT ON log_receipts
BEGIN
  INSERT INTO log_retention(account, bucket, rows) VALUES (NEW.account, 'receipt', 1)
    ON CONFLICT(account, bucket) DO UPDATE SET rows = rows + 1;
END;

DROP TRIGGER IF EXISTS log_receipts_trim;
CREATE TRIGGER log_receipts_trim AFTER UPDATE OF rows ON log_retention
WHEN NEW.bucket = 'receipt' AND NEW.rows > 5000
BEGIN
  DELETE FROM log_receipts WHERE (account, device, event) = (
    SELECT account, device, event FROM log_receipts WHERE account = NEW.account
    ORDER BY received, device, event LIMIT 1
  );
END;

DROP TRIGGER IF EXISTS log_receipts_removed;
CREATE TRIGGER log_receipts_removed AFTER DELETE ON log_receipts
BEGIN
  UPDATE log_retention SET rows = rows - 1 WHERE account = OLD.account AND bucket = 'receipt';
  DELETE FROM log_retention WHERE account = OLD.account AND bucket = 'receipt' AND rows = 0;
END;
-- VERA:END vera/sync/logs.sql

-- VERA:BEGIN vera/sync/share.sql
-- Share your setup v2 (Vaudenay commit-then-reveal E2EE + owner approval + SAS verification + immutable link scope + member disconnect + zero API-key sharing).
-- The sync server NEVER sees the raw 8-character pairing code (only a weekly-salted PBKDF2 32-char hex `code` lookup ID),
-- and NEVER stores plaintext addon URLs, debrid tokens, Home layouts, settings, or API keys for v2 links.
-- Owner commits `owner_commit = SHA-256("vera-share-commit-v2|" || ownerPub || ownerNonce)` before `memberPub` is sent,
-- then pins `memberPub` before revealing `(ownerPub, ownerNonce)` so neither side's 6-digit SAS can be ground.
-- Opaque ciphertext envelopes are deleted immediately on delivery (or after 14 days).
-- All v2 `share_links.added` rows store 64-char hex SHA-256 hashes only; legacy v1 migrated cleanup rows (if any) are
-- marked `stopped` during migration and hard-pruned after 14 days if uncollected.
CREATE TABLE IF NOT EXISTS share_codes (
  code TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  made INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  owner_commit TEXT NOT NULL,
  owner_pub TEXT,
  owner_nonce TEXT,
  preview TEXT NOT NULL,
  peeks INTEGER NOT NULL DEFAULT 0,
  used_by TEXT,
  used_at INTEGER,
  member_pub TEXT,
  member_name TEXT,
  member_email TEXT,
  member_viewer TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'claimed', 'revealed', 'approved', 'denied'))
);
CREATE INDEX IF NOT EXISTS share_codes_owner ON share_codes(owner);
CREATE INDEX IF NOT EXISTS share_codes_expires ON share_codes(expires);

-- Active and stopping share links. `keep` is monotonic (1 -> 0 only; never 0 -> 1 on an existing link),
-- and `allow_home` / `allow_settings` are locked immutably to the approved preview.
-- `added` holds a JSON array of 64-char hex SHA-256 hashes of borrowed addon URLs for all v2 links
-- (migrated v1 cleanup rows are pruned within 14 days).
CREATE TABLE IF NOT EXISTS share_links (
  owner TEXT NOT NULL,
  member TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  viewer TEXT NOT NULL DEFAULT 'main',
  keep INTEGER NOT NULL CHECK (keep IN (0, 1)),
  allow_home INTEGER NOT NULL DEFAULT 0 CHECK (allow_home IN (0, 1)),
  allow_settings INTEGER NOT NULL DEFAULT 0 CHECK (allow_settings IN (0, 1)),
  since INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  pulled INTEGER,
  pulled_rev INTEGER,
  added TEXT,
  stopped INTEGER,
  PRIMARY KEY (owner, member)
);
CREATE INDEX IF NOT EXISTS share_links_member ON share_links(member);
CREATE INDEX IF NOT EXISTS share_links_stopped ON share_links(stopped) WHERE stopped IS NOT NULL;

-- Opaque client-encrypted AES-GCM setup envelopes (deleted as soon as the member applies them, or after 14 days).
CREATE TABLE IF NOT EXISTS share_envelopes (
  owner TEXT NOT NULL,
  member TEXT NOT NULL,
  since INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (owner, member)
);
CREATE INDEX IF NOT EXISTS share_envelopes_at ON share_envelopes(at);

CREATE TRIGGER IF NOT EXISTS vera_share_env_insert_quota BEFORE INSERT ON share_envelopes BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.ciphertext AS BLOB)) > 524288 OR
    COALESCE((SELECT SUM(LENGTH(CAST(ciphertext AS BLOB))) FROM share_envelopes WHERE owner = NEW.owner AND member <> NEW.member), 0)
      + LENGTH(CAST(NEW.ciphertext AS BLOB)) > 4194304
    THEN RAISE(ABORT, 'VERA_SHARE_QUOTA') END;
END;
CREATE TRIGGER IF NOT EXISTS vera_share_env_update_quota BEFORE UPDATE OF ciphertext ON share_envelopes BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.ciphertext AS BLOB)) > 524288 OR
    COALESCE((SELECT SUM(LENGTH(CAST(ciphertext AS BLOB))) FROM share_envelopes WHERE owner = NEW.owner AND member <> NEW.member), 0)
      + LENGTH(CAST(NEW.ciphertext AS BLOB)) > 4194304
    THEN RAISE(ABORT, 'VERA_SHARE_QUOTA') END;
END;

-- Serialize share-related writes to the same Stremio collection across devices.
CREATE TABLE IF NOT EXISTS share_addon_locks (
  member TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS share_addon_locks_until ON share_addon_locks(until);

-- Failed code attempts per scope (`acct:<id>` or `ip:<addr>`) and UTC hour.
CREATE TABLE IF NOT EXISTS share_tries (
  scope TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (scope, hour)
);
CREATE INDEX IF NOT EXISTS share_tries_hour ON share_tries(hour);
-- VERA:END vera/sync/share.sql
-- VERA:BEGIN vera/sync/diary.sql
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
-- VERA:END vera/sync/diary.sql
