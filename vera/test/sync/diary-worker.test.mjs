// The sync Worker's /diary. Wave 0b: the route is there and answers 503, which a client reads as "not here, keep the
// lines". Stream A replaces this with the real answers.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";
import { repoRoot } from "../repo.mjs";
import { syncEnv } from "../sync-env.mjs";

const load = (rel) => import(pathToFileURL(join(repoRoot, rel)));
const savedFetch = globalThis.fetch;

describe("the sync Worker's /diary", () => {
  let worker, d1;
  before(async () => {
    worker = (await load("tools/profile-sync/worker.js")).default;
    ({ d1 } = await load("tools/profile-sync/d1-sqlite.mjs"));
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "https://api.strem.io/api/getUser");
      const id = JSON.parse(init.body).authKey.replace("key-", "");
      return new Response(JSON.stringify(id === "u1" ? { result: { _id: id, email: "u1@example.test" } } : { error: "invalid" }));
    };
  });
  after(() => { globalThis.fetch = savedFetch; });

  const post = (path, key, env) => worker.fetch(new Request(`https://sync.example.test${path}`, {
    method: "POST",
    headers: { Origin: "https://web.stremio.com", "Content-Type": "application/json", ...(key && { Authorization: `Stremio ${key}` }) },
    body: JSON.stringify({ v: 1, op: "pull", sentAt: 1 }),
  }), env);

  test("answers 503 to a signed-in account, 401 to anyone else, and keeps nothing", async () => {
    const env = syncEnv(d1());
    const answer = await post("/diary", "key-u1", env);
    assert.equal(answer.status, 503);
    assert.match((await answer.json()).error, /diary/);
    assert.equal((await post("/diary", "", env)).status, 401);
    assert.equal((await post("/diary", "key-nobody", env)).status, 401);
    for (const table of ["diary_heads", "diary_parts"]) {
      assert.deepEqual((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results, [], table);
    }
  });

  test("has its own share of the account's request limit", async () => {
    const keys = [];
    const env = syncEnv(d1(), { ACCOUNT_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: false }; } } });
    assert.equal((await post("/diary", "key-u1", env)).status, 429);
    assert.ok(keys.length === 1 && keys[0].startsWith("diary:"), String(keys));
  });
});

test("0010 changes nothing but the diary's tables, and can be taken back and done again", () => {
  const dir = join(repoRoot, "tools/profile-sync/migrations");
  const files = readdirSync(dir).sort();
  const db = new DatabaseSync(":memory:");
  // (wrangler's own list of what was applied)
  db.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
  const apply = (name) => {
    db.exec(readFileSync(join(dir, name), "utf8"));
    db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").run(name);
  };
  const shape = () => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all().map((r) => ({ ...r }));
  const [diary, others] = [(r) => /diary/.test(r.name), (r) => !/diary/.test(r.name)];
  const last = files.indexOf("0010_diary_packed.sql");
  files.slice(0, last).forEach(apply);
  db.prepare("INSERT INTO sync_accounts(account, rev, newest, keys, vals) VALUES ('u1', 1, 5, '[]', '')").run();
  const before = shape();
  apply(files[last]);
  const after = shape();
  assert.deepEqual(after.filter(others), before.filter(others));
  assert.deepEqual(after.filter((r) => diary(r) && r.sql).map((r) => r.name), ["diary_heads_due", "diary_heads", "diary_parts"]);
  db.exec(readFileSync(join(repoRoot, "tools/profile-sync/rollback/0010_diary_before.sql"), "utf8"));
  assert.deepEqual(shape(), before.filter(others));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM d1_migrations WHERE name LIKE '0010%'").get().n, 0, "npm run deploy makes them again");
  apply(files[last]);
  assert.deepEqual(shape(), after);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_accounts").get().n, 1);
});
