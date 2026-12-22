-- Share your setup (REV 123): an account's setup offered to other accounts, one-time codes, and who gets it.
-- share_offers.v holds the owner's addon list (its links can hold debrid keys), Home and settings: only accounts
-- with a link to the owner get it. Hourly cleanup drops unused setup data and retains the owner's key choice.
CREATE TABLE IF NOT EXISTS share_offers (
  owner TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  v TEXT NOT NULL,
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL
);
-- A code works once, for 15 minutes. Kept a day after, so a late try hears "ran out", not "doesn't match".
CREATE TABLE IF NOT EXISTS share_codes (
  code TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  made INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  used_by TEXT,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS share_codes_owner ON share_codes(owner);
CREATE INDEX IF NOT EXISTS share_codes_expires ON share_codes(expires);
-- Only codes minted with credentials can grant their member access to live keys.
CREATE TABLE IF NOT EXISTS share_key_codes (
  code TEXT PRIMARY KEY REFERENCES share_codes(code) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
-- Who gets an owner's setup. pulled_rev: the revision the member's Vera last copied in (null: not yet); added: the
-- addon links that copy added to the member's account (theirs from before stay theirs), so whichever of the member's
-- devices opens first can take them off. stopped: when the owner stopped sharing; the row stays until the member's
-- Vera has taken the owner's addons off (it says so with "leave").
CREATE TABLE IF NOT EXISTS share_links (
  owner TEXT NOT NULL,
  member TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  keep INTEGER NOT NULL,
  since INTEGER NOT NULL,
  pulled INTEGER,
  pulled_rev INTEGER,
  added TEXT,
  stopped INTEGER,
  allow_keep INTEGER NOT NULL DEFAULT 0,
  allow_home INTEGER NOT NULL DEFAULT 0,
  allow_settings INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, member)
);
CREATE INDEX IF NOT EXISTS share_links_member ON share_links(member);
-- A link may receive live credentials only if its accepted invitation included keys.
CREATE TABLE IF NOT EXISTS share_key_grants (
  owner TEXT NOT NULL,
  member TEXT NOT NULL,
  since INTEGER NOT NULL,
  PRIMARY KEY (owner, member)
);
-- Remember credentials seen on an incoming share even after rotation or removal (bounded per owner+member).
CREATE TABLE IF NOT EXISTS share_key_history (
  member TEXT NOT NULL,
  field TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  seen_at INTEGER NOT NULL DEFAULT 0,
  owner TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (member, field, fingerprint)
);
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
-- The destination Home profile, and the exact accepted setup until its first successful copy.
CREATE TABLE IF NOT EXISTS share_copy (
  owner TEXT NOT NULL,
  member TEXT NOT NULL,
  viewer TEXT NOT NULL,
  rev INTEGER,
  v TEXT,
  PRIMARY KEY (owner, member)
);
-- Serialize share-related writes to the same Stremio collection across devices.
CREATE TABLE IF NOT EXISTS share_addon_locks (
  member TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  until INTEGER NOT NULL
);
-- Codes typed that didn't work, per account and hour (a code can't be guessed by trying them all)
CREATE TABLE IF NOT EXISTS share_tries (
  account TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (account, hour)
);
