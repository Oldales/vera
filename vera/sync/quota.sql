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
