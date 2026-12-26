-- Every account's entries become one row (vera/sync/store.sql, vera/proofs/SyncStoreSpec.lean). From here on until the
-- Worker of this version is deployed, sync answers "try again" (503) and the apps do; `npm run deploy` does both at once.
-- The way back is ../rollback/0009_rows_again.sql.
DROP TRIGGER IF EXISTS vera_sync_limit_check;
DROP VIEW IF EXISTS vera_sync_limit;
-- (moved out of the way first: a save of the Worker from before is in it, or fails)
ALTER TABLE entries RENAME TO entries_moving;
-- What each Stremio account syncs, in one row (vera/sync/worker/store.js, SyncStoreSpec.lean): a save writes one row
-- whatever it changed.
CREATE TABLE sync_accounts (
  account TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  newest INTEGER NOT NULL,
  keys TEXT NOT NULL,
  vals TEXT NOT NULL
);
-- keys: [[k, t, s, bytes of the value], ...]; vals: the values in the same order, one a line (JSON has no line breaks in it)
INSERT INTO sync_accounts(account, rev, newest, keys, vals)
  SELECT account, random() & 9007199254740991, MAX(s),
    json_group_array(json_array(k, t, s, LENGTH(CAST(v AS BLOB)))), group_concat(v, char(10))
  FROM (SELECT account, k, t, s, CASE WHEN instr(v, char(10)) THEN json(v) ELSE v END AS v FROM entries_moving ORDER BY account, k)
  GROUP BY account;
DROP TABLE entries_moving;
-- `entries` had a row for each key before this. This empty one is here so that a Worker from before fails on it and says
-- "try again": without the table, or with an empty one of the old kind, it would take every account for an empty one.
CREATE TABLE entries (moved TEXT);
