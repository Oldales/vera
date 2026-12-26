-- Stop the hourly cron from full-scanning `entries` (backfill `account_activity` once here)
-- and add indexes for cron cleanup queries without adding any index on `entries`.
INSERT OR IGNORE INTO account_activity(account, last_seen)
  SELECT DISTINCT account, CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM entries;

CREATE INDEX IF NOT EXISTS share_links_stopped ON share_links(stopped) WHERE stopped IS NOT NULL;
CREATE INDEX IF NOT EXISTS share_tries_hour ON share_tries(hour);
CREATE INDEX IF NOT EXISTS share_addon_locks_until ON share_addon_locks(until);
