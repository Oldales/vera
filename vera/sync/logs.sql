CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  app TEXT NOT NULL,
  version TEXT NOT NULL,
  at INTEGER NOT NULL,
  received INTEGER NOT NULL,
  kind TEXT NOT NULL,
  profile TEXT,
  text TEXT NOT NULL,
  count INTEGER NOT NULL,
  event TEXT,
  first_at INTEGER,
  -- (a SHA-256 of the entry's normalized text: what repeats fold by)
  fingerprint TEXT
);
-- (a report's id is unique: a resent one is stored once. Other entries' ids are only their receipts', round 5 review:
-- a unique id on every row made a retry with a pruned receipt fail its whole batch)
CREATE UNIQUE INDEX IF NOT EXISTS logs_report_event ON logs(account, device, event) WHERE kind = 'report';
CREATE UNIQUE INDEX IF NOT EXISTS logs_fingerprint ON logs(account, device, fingerprint);
CREATE INDEX IF NOT EXISTS logs_account_at ON logs(account, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS logs_at ON logs(at);
CREATE INDEX IF NOT EXISTS logs_reports ON logs(account, received DESC) WHERE kind = 'report';
CREATE INDEX IF NOT EXISTS logs_group_at ON logs(
  account, (CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END), at, id
);

-- Receipts make an additive upsert safe to retry after a lost response.
CREATE TABLE IF NOT EXISTS log_receipts (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  event TEXT NOT NULL,
  received INTEGER NOT NULL,
  PRIMARY KEY (account, device, event)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS log_receipts_received ON log_receipts(received);
CREATE INDEX IF NOT EXISTS log_receipts_account_oldest ON log_receipts(account, received, device, event);

-- At 20 reports per UTC day, eight days of receipts fit within 200 per account.
CREATE TABLE IF NOT EXISTS log_report_receipts (
  account TEXT NOT NULL,
  device TEXT NOT NULL,
  event TEXT NOT NULL,
  digest TEXT NOT NULL,
  received INTEGER NOT NULL,
  PRIMARY KEY (account, device, event)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS log_report_receipts_received ON log_report_receipts(received);
CREATE INDEX IF NOT EXISTS log_report_receipts_account_oldest ON log_report_receipts(account, received, device, event);
-- Every trigger is dropped and made again: applying this file again then updates a cap or a rule (IF NOT EXISTS
-- kept the old trigger as it was).
DROP TRIGGER IF EXISTS log_report_receipts_trim;
CREATE TRIGGER log_report_receipts_trim AFTER INSERT ON log_report_receipts
BEGIN
  DELETE FROM log_report_receipts WHERE (account, device, event) = (
    SELECT account, device, event FROM log_report_receipts WHERE account = NEW.account
    ORDER BY received DESC, device DESC, event DESC LIMIT 1 OFFSET 200
  );
END;

-- Rows the log may write a day (UTC day number), per scope: '' for all accounts, an account, or 'report:' and an
-- account. Replaces log_budget (all accounts only), which was only ever applied while testing.
DROP TABLE IF EXISTS log_budget;
CREATE TABLE IF NOT EXISTS log_spend (
  day INTEGER NOT NULL,
  scope TEXT NOT NULL,
  rows INTEGER NOT NULL,
  PRIMARY KEY (day, scope)
) WITHOUT ROWID;

DROP TRIGGER IF EXISTS log_spend_admit_insert;
CREATE TRIGGER log_spend_admit_insert BEFORE INSERT ON log_spend
WHEN NEW.rows < 0
BEGIN
  SELECT RAISE(ABORT, 'vera log admission denied');
END;
DROP TRIGGER IF EXISTS log_spend_admit_update;
CREATE TRIGGER log_spend_admit_update BEFORE UPDATE OF rows ON log_spend
WHEN NEW.rows < 0
BEGIN
  SELECT RAISE(ABORT, 'vera log admission denied');
END;

-- Replace the initial REV 65 counters if the schema was applied during testing.
DROP TRIGGER IF EXISTS logs_account_added;
DROP TRIGGER IF EXISTS logs_account_trim;
DROP TRIGGER IF EXISTS logs_account_removed;
DROP TABLE IF EXISTS log_account_sizes;

CREATE TABLE IF NOT EXISTS log_retention (
  account TEXT NOT NULL,
  bucket TEXT NOT NULL,
  rows INTEGER NOT NULL,
  PRIMARY KEY (account, bucket)
) WITHOUT ROWID;

-- Backfill only buckets whose counters do not already exist. Trim any legacy
-- overflow in this schema step; normal writes need one oldest-row lookup.
DELETE FROM logs WHERE id IN (
  SELECT id FROM (
    SELECT id, kind, ROW_NUMBER() OVER (
      PARTITION BY account, CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END
      ORDER BY at DESC, id DESC
    ) AS position FROM logs
  ) WHERE position > CASE kind WHEN 'crash' THEN 200 WHEN 'report' THEN 30 ELSE 1000 END
);
DELETE FROM log_receipts WHERE (account, device, event) IN (
  SELECT account, device, event FROM (
    SELECT account, device, event, ROW_NUMBER() OVER (
      PARTITION BY account ORDER BY received DESC, device DESC, event DESC
    ) AS position FROM log_receipts
  ) WHERE position > 5000
);
INSERT OR IGNORE INTO log_retention(account, bucket, rows)
  SELECT account, CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END AS bucket,
    COUNT(*) FROM logs GROUP BY account, bucket;
INSERT OR IGNORE INTO log_retention(account, bucket, rows)
  SELECT account, 'receipt', COUNT(*) FROM log_receipts GROUP BY account;

DROP TRIGGER IF EXISTS logs_retention_added;
CREATE TRIGGER logs_retention_added AFTER INSERT ON logs
BEGIN
  INSERT INTO log_retention(account, bucket, rows)
    VALUES (NEW.account, CASE WHEN NEW.kind IN ('crash', 'report') THEN NEW.kind ELSE 'ordinary' END, 1)
    ON CONFLICT(account, bucket) DO UPDATE SET rows = rows + 1;
END;

DROP TRIGGER IF EXISTS logs_retention_trim;
CREATE TRIGGER logs_retention_trim AFTER UPDATE OF rows ON log_retention
WHEN NEW.bucket <> 'receipt' AND NEW.rows >
  CASE NEW.bucket WHEN 'crash' THEN 200 WHEN 'report' THEN 30 ELSE 1000 END
BEGIN
  DELETE FROM logs WHERE id = (
    SELECT id FROM logs WHERE account = NEW.account
      AND (CASE WHEN kind IN ('crash', 'report') THEN kind ELSE 'ordinary' END) = NEW.bucket
    ORDER BY at, id LIMIT 1
  );
END;

DROP TRIGGER IF EXISTS logs_retention_removed;
CREATE TRIGGER logs_retention_removed AFTER DELETE ON logs
BEGIN
  UPDATE log_retention SET rows = rows - 1 WHERE account = OLD.account
    AND bucket = CASE WHEN OLD.kind IN ('crash', 'report') THEN OLD.kind ELSE 'ordinary' END;
  DELETE FROM log_retention WHERE account = OLD.account AND rows = 0;
END;

DROP TRIGGER IF EXISTS log_receipts_added;
CREATE TRIGGER log_receipts_added AFTER INSERT ON log_receipts
BEGIN
  INSERT INTO log_retention(account, bucket, rows) VALUES (NEW.account, 'receipt', 1)
    ON CONFLICT(account, bucket) DO UPDATE SET rows = rows + 1;
END;

DROP TRIGGER IF EXISTS log_receipts_trim;
CREATE TRIGGER log_receipts_trim AFTER UPDATE OF rows ON log_retention
WHEN NEW.bucket = 'receipt' AND NEW.rows > 5000
BEGIN
  DELETE FROM log_receipts WHERE (account, device, event) = (
    SELECT account, device, event FROM log_receipts WHERE account = NEW.account
    ORDER BY received, device, event LIMIT 1
  );
END;

DROP TRIGGER IF EXISTS log_receipts_removed;
CREATE TRIGGER log_receipts_removed AFTER DELETE ON log_receipts
BEGIN
  UPDATE log_retention SET rows = rows - 1 WHERE account = OLD.account AND bucket = 'receipt';
  DELETE FROM log_retention WHERE account = OLD.account AND bucket = 'receipt' AND rows = 0;
END;
