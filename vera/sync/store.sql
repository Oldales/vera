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
