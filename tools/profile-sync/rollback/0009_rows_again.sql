-- To put a Worker from before 0009_one_row_an_account.sql back: every entry a row of `entries` again, with the rules of that
-- time. First run this (npx wrangler d1 execute DB --remote --file rollback/0009_rows_again.sql), then put the Worker back
-- (npx wrangler rollback <version id>). In between sync answers "try again" (503). Going forward again is `npm run deploy`.
ALTER TABLE sync_accounts RENAME TO sync_accounts_moving;
DROP TABLE entries;
CREATE TABLE entries (
  account TEXT NOT NULL,
  k TEXT NOT NULL,
  t INTEGER NOT NULL,
  v TEXT NOT NULL,
  s INTEGER NOT NULL,
  PRIMARY KEY (account, k)
);
-- (the values are cut out by their size in bytes: SQLite can't read JSON of a thousand levels, which the Worker takes)
INSERT INTO entries(account, k, t, v, s)
  SELECT a.account, e.k, e.t, CAST(substr(CAST(a.vals AS BLOB), e.after - e.size - 1, e.size) AS TEXT), e.s
  FROM (
    SELECT account, m.value ->> 0 AS k, m.value ->> 1 AS t, m.value ->> 2 AS s, m.value ->> 3 AS size,
      1 + SUM(1 + (m.value ->> 3)) OVER (PARTITION BY account ORDER BY m.key) AS after
    FROM sync_accounts_moving, json_each(keys) m
  ) e JOIN sync_accounts_moving a ON a.account = e.account;
DROP TABLE sync_accounts_moving;
CREATE TRIGGER vera_sync_insert_quota BEFORE INSERT ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
CREATE TRIGGER vera_sync_update_quota BEFORE UPDATE OF v ON entries BEGIN
  SELECT CASE WHEN LENGTH(CAST(NEW.v AS BLOB)) > 102400 THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END;
END;
CREATE TRIGGER vera_sync_no_downgrade BEFORE UPDATE OF v ON entries
WHEN OLD.k = 'settings' AND (
  (json_extract(OLD.v, '$.tmdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tmdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.mdblistKey.v.enc') = 1 AND json_extract(NEW.v, '$.mdblistKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.tvdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tvdbKey.v.enc') IS NOT 1) OR
  (json_extract(OLD.v, '$.veraOpenRouterKey.v.enc') = 1 AND json_extract(NEW.v, '$.veraOpenRouterKey.v.enc') IS NOT 1)
) BEGIN
  SELECT RAISE(ABORT, 'VERA_SYNC_ENCRYPTION');
END;
CREATE VIEW vera_sync_limit AS SELECT '' AS account, 0 AS max_bytes, 0 AS max_rows WHERE 0;
CREATE TRIGGER vera_sync_limit_check INSTEAD OF INSERT ON vera_sync_limit BEGIN
  SELECT CASE WHEN SUM(LENGTH(CAST(k AS BLOB)) + LENGTH(CAST(v AS BLOB)) + 64) > NEW.max_bytes OR COUNT(*) > NEW.max_rows
    THEN RAISE(ABORT, 'VERA_SYNC_QUOTA') END FROM entries WHERE account = NEW.account;
END;
DELETE FROM d1_migrations WHERE name = '0009_one_row_an_account.sql';
