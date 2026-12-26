-- To put a Worker from before 0009_one_row_an_account.sql back: every account's entries as rows of `entries` again, which is
-- all such a Worker reads. Run it right after that Worker is deployed (npx wrangler d1 execute DB --remote --file …). A key
-- that has a newer row there keeps it. The current Worker takes the rows in again when it comes back.
INSERT INTO entries(account, k, t, v, s)
  SELECT a.account, m.value ->> 0, m.value ->> 1, ('[' || replace(a.vals, char(10), ',') || ']') -> m.key, m.value ->> 2
  FROM sync_accounts a, json_each(a.keys) m WHERE true
  ON CONFLICT(account, k) DO UPDATE SET t = excluded.t, v = excluded.v, s = excluded.s WHERE excluded.t > entries.t;
DELETE FROM sync_accounts;
