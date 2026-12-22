-- Migration 0004: security hardening for sync row/overhead quota, share link consent scope, and key-history pruning.

DROP TRIGGER IF EXISTS vera_sync_insert_quota;
CREATE TRIGGER vera_sync_insert_quota BEFORE INSERT ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 OR
    (NOT EXISTS (SELECT 1 FROM entries WHERE account=NEW.account AND k=NEW.k)
      AND (SELECT COUNT(*) FROM entries WHERE account=NEW.account) >= 500) OR
    COALESCE((SELECT SUM(LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64) FROM entries WHERE account=NEW.account AND k<>NEW.k),0)
      + LENGTH(CAST(NEW.k AS BLOB)) + LENGTH(CAST(NEW.v AS BLOB)) + 64 > 1048576
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;

DROP TRIGGER IF EXISTS vera_sync_update_quota;
CREATE TRIGGER vera_sync_update_quota BEFORE UPDATE OF v ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 OR
    COALESCE((SELECT SUM(LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64) FROM entries WHERE account=NEW.account AND k<>NEW.k),0)
      + LENGTH(CAST(NEW.k AS BLOB)) + LENGTH(CAST(NEW.v AS BLOB)) + 64 > 1048576
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;

ALTER TABLE share_links ADD COLUMN allow_keep INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN allow_home INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN allow_settings INTEGER NOT NULL DEFAULT 0;
UPDATE share_links SET
  allow_keep = keep,
  allow_home = CASE WHEN COALESCE(
    (SELECT json_type(p.v, '$.home') FROM share_copy p WHERE p.owner = share_links.owner AND p.member = share_links.member),
    (SELECT json_type(o.v, '$.home') FROM share_offers o WHERE o.owner = share_links.owner)
  ) = 'object' THEN 1 ELSE 0 END,
  allow_settings = CASE WHEN COALESCE(
    (SELECT json_type(p.v, '$.settings') FROM share_copy p WHERE p.owner = share_links.owner AND p.member = share_links.member),
    (SELECT json_type(o.v, '$.settings') FROM share_offers o WHERE o.owner = share_links.owner)
  ) = 'object' THEN 1 ELSE 0 END
WHERE stopped IS NULL;

ALTER TABLE share_key_history ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_key_history ADD COLUMN owner TEXT NOT NULL DEFAULT '';
UPDATE share_key_history SET seen_at = CAST(unixepoch() * 1000 AS INTEGER) WHERE seen_at = 0;
CREATE INDEX IF NOT EXISTS share_key_history_member_seen ON share_key_history(member, seen_at);
CREATE INDEX IF NOT EXISTS share_key_history_owner_member ON share_key_history(owner, member, seen_at);
DROP TRIGGER IF EXISTS share_key_history_trim;
CREATE TRIGGER share_key_history_trim AFTER INSERT ON share_key_history
WHEN NEW.owner <> ''
BEGIN
  DELETE FROM share_key_history WHERE (member, field, fingerprint) = (
    SELECT member, field, fingerprint FROM share_key_history WHERE member = NEW.member AND owner = NEW.owner
    ORDER BY seen_at DESC, field DESC, fingerprint DESC LIMIT 1 OFFSET 20
  );
END;
