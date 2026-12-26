-- The account's size is checked once a save (vera/sync/quota.sql, SyncQuotaSpec.lean): the triggers added it up for
-- every row of it, several times over.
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
DROP TRIGGER IF EXISTS vera_sync_update_quota;
CREATE TRIGGER vera_sync_update_quota BEFORE UPDATE OF v ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
