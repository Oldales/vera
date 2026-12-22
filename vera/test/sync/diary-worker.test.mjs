// The sync Worker's /diary. Wave 0b: the route is there and answers 503, which a client reads as "not here, keep the
// lines". Stream A replaces this with the real answers.
import assert from "node:assert/strict";
import { join } from "node:path";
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
    for (const table of ["diary_lines", "diary_accounts", "diary_viewers", "diary_alias", "diary_markers"]) {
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
