-- To put a Worker from before 0010_diary_packed.sql back for good: such a Worker doesn't know these tables, so "Delete my
-- data" would leave them. First put the Worker back (npx wrangler rollback <version id>), then run this
-- (npx wrangler d1 execute DB --remote --file rollback/0010_diary_before.sql). Every device keeps its own diary, and sends it
-- again to the tables that a later `npm run deploy` makes: they have a new salt. The tables of 0003_diary.sql don't come
-- back: they were empty, and no Worker needs them.
DROP TABLE IF EXISTS diary_parts;
DROP TABLE IF EXISTS diary_heads;
DELETE FROM d1_migrations WHERE name = '0010_diary_packed.sql';
