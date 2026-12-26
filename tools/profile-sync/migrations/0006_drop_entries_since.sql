-- Reads of an account go by its primary key (account, k): an account has a few dozen rows. The index only made every
-- save write twice.
DROP INDEX IF EXISTS entries_since;
