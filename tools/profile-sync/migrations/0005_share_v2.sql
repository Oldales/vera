-- Share your setup v2 migration:
-- 1. Preserve any existing v1 `share_links` rows that still have borrowed addons (`added` non-empty)
--    as `stopped` cleanup records (pruned within 14 days by cron) so member devices can remove legacy
--    borrowed addons cleanly on next sync. Uses a standard staging table (not TEMP TABLE) for Cloudflare D1 compatibility.
-- 2. Purge all legacy plaintext v1 setup offers, copies, and API-key sharing tables/triggers.
-- 3. Install Share v2 E2EE tables (Vaudenay commit-then-reveal codes, immutable link scope, quota-enforced envelopes, scoped tries).

DROP TABLE IF EXISTS _v1_share_links_cleanup;
CREATE TABLE _v1_share_links_cleanup AS
  SELECT owner, member, name, email, since, added,
    COALESCE(stopped, CAST(strftime('%s', 'now') AS INTEGER) * 1000) AS stopped
  FROM share_links
  WHERE added IS NOT NULL AND added <> '[]';

DROP TRIGGER IF EXISTS share_key_history_trim;
DROP TABLE IF EXISTS share_key_codes;
DROP TABLE IF EXISTS share_key_grants;
DROP TABLE IF EXISTS share_key_history;
DROP TABLE IF EXISTS share_offers;
DROP TABLE IF EXISTS share_copy;
DROP TABLE IF EXISTS share_codes;
DROP TABLE IF EXISTS share_links;
DROP TABLE IF EXISTS share_addon_locks;
DROP TABLE IF EXISTS share_tries;
DROP TABLE IF EXISTS share_envelopes;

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

INSERT OR IGNORE INTO share_links(owner, member, name, email, owner_name, viewer, keep, allow_home, allow_settings, since, rev, added, stopped)
  SELECT owner, member, name, email, '', 'main', 0, 0, 0, since, 1, added, stopped
  FROM _v1_share_links_cleanup;
DROP TABLE _v1_share_links_cleanup;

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

CREATE TABLE IF NOT EXISTS share_addon_locks (
  member TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  until INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS share_tries (
  scope TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (scope, hour)
);
