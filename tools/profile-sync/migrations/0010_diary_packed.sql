-- The watch diary in few rows (vera/sync/diary.sql, vera/proofs/DiaryStoreSpec.lean). Nothing has written to the tables of
-- 0003_diary.sql, so they go as they are. A Worker from before runs on without them. The way back is
-- ../rollback/0010_diary_before.sql.
DROP TABLE IF EXISTS diary_lines;
DROP TABLE IF EXISTS diary_accounts;
DROP TABLE IF EXISTS diary_viewers;
DROP TABLE IF EXISTS diary_alias;
DROP TABLE IF EXISTS diary_markers;

-- The watch diary (vera/sync/worker/diary.js, DiaryStoreSpec.lean; a line's fields are in vera/stats/contract.js). Nothing
-- writes here yet. D1 counts written rows, and a row for each line would cost 240 of them for one film. So the lines are
-- packed (vera/sync/pack.js) into few rows, and a save writes one: what it changed goes into `recent`. When that is past
-- some 60 lines, a save also moves the ones of a single part into it.
-- A pack is [{ id, seq, lines }, ...]: all lines of an id together, whichever viewer they are under, and the seq of the save
-- that changed them last. An id that `recent` has is an older copy in its part, and one with no lines there has none left.
--
-- One row per account. rev: another number after every save; a save goes in only when it is still the one that was read, and
-- a part only together with its head (SyncStoreSpec, save_on_what_is_there). seq: how many saves there were, the pull
-- cursor. info: JSON with the viewers' records, the aliases, the markers, the number of lines, and `jobs`: what was done to every
-- line (Delete all, a merge of viewers, emptying one after 30 days) and hasn't reached every part yet, with all it needs.
-- The number of lines counts a part as it is stored, so it can be too high while a job waits (contract.js, LINES).
-- due: when the hourly job has something to do here (a hidden viewer to empty, jobs waiting), else NULL
CREATE TABLE IF NOT EXISTS diary_heads (
  account TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  salt TEXT NOT NULL,
  seq INTEGER NOT NULL,
  due INTEGER,
  info TEXT NOT NULL,
  recent TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS diary_heads_due ON diary_heads(due) WHERE due IS NOT NULL;

-- The other lines, by the first five bits of their id (partOf), so 32 rows an account at most. seq: the highest in it.
-- done: the seq of the last job it has had
CREATE TABLE IF NOT EXISTS diary_parts (
  account TEXT NOT NULL,
  part INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  done INTEGER NOT NULL,
  lines TEXT NOT NULL,
  PRIMARY KEY (account, part)
) WITHOUT ROWID;
