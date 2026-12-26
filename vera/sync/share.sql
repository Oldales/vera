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
