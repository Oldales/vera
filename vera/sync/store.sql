-- What each Stremio account syncs, in one row (vera/sync/worker/store.js, SyncStoreSpec.lean): a save writes one row
-- whatever it changed.
CREATE TABLE IF NOT EXISTS sync_accounts (
  account TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  newest INTEGER NOT NULL,
  keys TEXT NOT NULL,
  vals TEXT NOT NULL
);
-- `entries` had a row for each key before this. This empty one is here so that a Worker from before fails on it and says
-- "try again": without the table, or with an empty one of the old kind, it would take every account for an empty one.
CREATE TABLE IF NOT EXISTS entries (moved TEXT);
-- Per-account activity timestamp updated throttled on sync reads/writes so idle-account
-- pruning never deletes active accounts that read without writing settings.
CREATE TABLE IF NOT EXISTS account_activity (
  account TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS account_activity_last_seen ON account_activity(last_seen);
