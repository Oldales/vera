-- Apply before deploying the hardened Worker. Triggers enforce byte limits inside
-- the same SQLite transaction as writes, including simultaneous requests.
CREATE TRIGGER IF NOT EXISTS vera_sync_insert_quota BEFORE INSERT ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 OR
    COALESCE((SELECT SUM(LENGTH(CAST(v AS BLOB))) FROM entries WHERE account=NEW.account AND k<>NEW.k),0)
      + LENGTH(CAST(NEW.v AS BLOB)) > 1048576
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
-- Protect against a stale plaintext request that passed its checks before a
-- concurrent request enabled encryption. This is in the write transaction.
CREATE TRIGGER IF NOT EXISTS vera_sync_no_downgrade BEFORE UPDATE OF v ON entries
WHEN OLD.k = 'settings' AND (
  (json_extract(OLD.v, '$.tmdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tmdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.mdblistKey.v.enc') = 1 AND json_extract(NEW.v, '$.mdblistKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.tvdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tvdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.veraOpenRouterKey.v.enc') = 1 AND json_extract(NEW.v, '$.veraOpenRouterKey.v.enc') IS NOT 1)
) BEGIN
  SELECT RAISE(ABORT, 'VERA_SYNC_ENCRYPTION');
END;
CREATE TRIGGER IF NOT EXISTS vera_sync_update_quota BEFORE UPDATE OF v ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 OR
    COALESCE((SELECT SUM(LENGTH(CAST(v AS BLOB))) FROM entries WHERE account=NEW.account AND k<>NEW.k),0)
      + LENGTH(CAST(NEW.v AS BLOB)) > 1048576
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
-- Per-account activity timestamp updated throttled on sync reads/writes so idle-account
-- pruning never deletes active accounts that read without writing settings.
CREATE TABLE IF NOT EXISTS account_activity (
  account TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS account_activity_last_seen ON account_activity(last_seen);
