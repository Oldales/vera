import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { racing, syncEnv } from "../sync-env.mjs";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";
const root = (process.env.VERA_BUILD || _veraRepoRoot);
describe("sync security and family compatibility", { skip: !root && "VERA_BUILD not set" }, () => {
  async function fixture(fn) {
    const { default: worker } = await import(pathToFileURL(resolve(root, "tools/profile-sync/worker.js")));
    const { d1 } = await import(pathToFileURL(resolve(root, "tools/profile-sync/d1-sqlite.mjs")));
    const env = syncEnv(d1()), saved = globalThis.fetch;
    let revoked = false, calls = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "https://api.strem.io/api/getUser"); calls++;
      const key = JSON.parse(init.body).authKey;
      const user = key === "parent" ? { _id: "family" } : key === "child" ? { _id: "kid", parent_id: "family" } : key === "other" ? { _id: "other" } : null;
      return new Response(JSON.stringify(user && !revoked ? { result: user } : { error: "revoked or invalid" }));
    };
    const send = async (entries = [], key = "parent", extra = {}, raw, url = "https://sync.example/sync") => {
      const r = await worker.fetch(new Request(url, { method: "POST", headers: { Authorization: "Stremio " + key, "Content-Type": "application/json" }, body: raw ?? JSON.stringify({ since: 0, entries }) }), { ...env, ...extra });
      return { status: r.status, headers: r.headers, body: await r.json() };
    };
    try { await fn({ worker, env, send, revoke: () => { revoked = true; }, calls: () => calls }); } finally { globalThis.fetch = saved; }
  }
  const entry = (k, v, t = Date.now()) => ({ k, v, t });
  test("a progress write that loses a race gets the winning device's value back", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    const key = "progress:viewer";
    const winner = entry(key, { position: 200 }, now);
    const reply = await send([entry(key, { position: 100 }, now - 1)], "parent", {
      DB: racing(db, async () => assert.equal((await send([winner])).status, 200)),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.entries, [winner]);
  }));
  test("a losing write cannot use quota or abort an unrelated write when a newer value wins the batch race", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    const put = (k, value) => db.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)")
      .bind("family", k, now, JSON.stringify(value), now);
    await db.batch([
      ...Array.from({ length: 10 }, (_, i) => put("progress:fill" + i, "x".repeat(100000))),
      put("progress:fill10", "x".repeat(30000)),
    ]);
    const winner = entry("progress:race", "new", now);
    const independent = entry("progress:other", "keep", now);
    const reply = await send([entry(winner.k, "x".repeat(10000), now - 1), independent], "parent", {
      DB: racing(db, async () => assert.equal((await send([winner, entry("progress:concurrent", "x".repeat(15000), now)])).status, 200)),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.entries.find(e => e.k === winner.k), winner);
    assert.deepEqual((await send()).body.entries.find(e => e.k === independent.k), independent);
  }));
  test("a racing first settings insert retries the merge before charging quota for stale settings", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    const put = (k, length) => db.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)")
      .bind("family", k, now, JSON.stringify("x".repeat(length)), now);
    await db.batch([
      ...Array.from({ length: 10 }, (_, i) => put("progress:fill" + i, 100000)),
      put("progress:fill10", 30000),
    ]);
    const winner = entry("settings", { tmdbKey: { v: "new", at: 2 } }, now);
    const sent = entry("settings", { tmdbKey: { v: "x".repeat(10000), at: 1 }, mdblistKey: { v: "keep", at: 1 } }, now - 1);
    const reply = await send([sent], "parent", {
      DB: racing(db, async () => assert.equal((await send([winner, entry("progress:concurrent", "x".repeat(15000), now)])).status, 200)),
    });
    assert.equal(reply.status, 200);
    const merged = { ...sent.v, ...winner.v };
    assert.deepEqual(reply.body.entries.find(e => e.k === "settings").v, merged);
    assert.deepEqual((await send()).body.entries.find(e => e.k === "settings").v, merged);
  }));
  test("writes superseded after the batch bring the newer progress and settings with the next sync", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    const progress = entry("progress:viewer", { position: 200 }, now);
    const settings = entry("settings", { tmdbKey: { v: "newest", at: 3 } }, now);
    const old = entry("settings", { mdblistKey: { v: "keep", at: 1 } }, now - 2);
    assert.equal((await send([old])).status, 200);
    const reply = await send([
      entry(progress.k, { position: 100 }, now - 1),
      entry("settings", { tmdbKey: { v: "older", at: 2 } }, now - 1),
    ], "parent", {
      DB: { ...db, prepare: sql => {
        const after = s => ({ ...s, bind: (...v) => after(s.bind(...v)), run: async () => {
          const result = await s.run();
          assert.equal((await send([progress, settings])).status, 200);
          return result;
        } });
        return /^UPDATE sync_accounts/.test(sql) ? after(db.prepare(sql)) : db.prepare(sql);
      } },
    });
    assert.equal(reply.status, 200);
    const next = await send([], "parent", {}, JSON.stringify({ since: reply.body.now, entries: [] }));
    assert.deepEqual(next.body.entries.find(e => e.k === progress.k), progress);
    assert.deepEqual(next.body.entries.find(e => e.k === settings.k).v, { ...old.v, ...settings.v });
  }));
  // Every call to D1 costs the Worker processing time (10 ms a request on the free plan).
  test("a read is one call to D1, an upload two, and what was just sent isn't read back", () => fixture(async ({ env, send }) => {
    const calls = [], db = env.DB;
        env.DB = { ...db,
      prepare: sql => ({ ...db.prepare(sql), bind: (...v) => {
        const s = db.prepare(sql).bind(...v);
        return { ...s, all: () => { calls.push("all"); return s.all(); }, run: () => { calls.push("run"); return s.run(); } };
      } }),
      batch: list => { calls.push("batch"); return db.batch(list); },
    };
    const other = entry("hidden:v2", [{ id: "tt1", name: 'L\u00e9o "\u2028" \\ \u754c' }], Date.now() - 5);
    assert.equal((await send([other])).status, 200);
    assert.deepEqual(calls.splice(0), ["batch", "run"]);
    const read = await send([], "parent", {}, JSON.stringify({ protocol: 2, since: 0, entries: [] }));
    assert.deepEqual(read.body.entries, [other]);
    assert.deepEqual(calls.splice(0), ["batch"]);
    const reply = await send([entry("viewers", { list: [] }), entry("settings", { tmdbKey: { v: "a", at: 1 } })]);
    assert.deepEqual(reply.body.entries, [other]);
    assert.deepEqual(calls.splice(0), ["batch", "run"]);
  }));
  test("a server without the account_activity table still syncs and shares", () => fixture(async ({ worker, env, send }) => {
    await env.DB.prepare("DROP TABLE account_activity").run();
    const mine = entry("viewers", { list: [] });
    assert.equal((await send([mine])).status, 200);
    assert.deepEqual((await send()).body.entries, [mine]);
    const pull = await worker.fetch(new Request("https://sync.example/share", { method: "POST", headers: { Authorization: "Stremio parent" }, body: '{"op":"pull"}' }), env);
    assert.deepEqual((await pull.json()).from, []);
  }));
  test("a device still reads when D1 takes no more writes today", () => fixture(async ({ env, send }) => {
    const mine = entry("viewers", { list: [] });
    assert.equal((await send([mine])).status, 200);
    await env.DB.prepare("CREATE TRIGGER full BEFORE INSERT ON account_activity BEGIN SELECT RAISE(ABORT, 'daily write limit'); END").run();
    assert.deepEqual((await send()).body.entries, [mine]);
  }));
  test("a save that fails on its way to D1 isn't sent there twice, and changes nothing", () => fixture(async ({ env, send }) => {
    const db = env.DB;
    let saves = 0;
    const DB = racing(db, async () => { saves++; throw new Error("D1_ERROR: Network connection lost."); });
    assert.equal((await send([entry("viewers", { list: [] })], "parent", { DB })).status, 503);
    assert.equal(saves, 1);
    assert.equal(db.dump().length, 0);
  }));
  test("settings sent again in another key order change nothing", () => fixture(async ({ env, send }) => {
    const v = { tmdbKey: { v: "a", at: 1 }, mdblistKey: { v: "b", at: 2 } };
    assert.equal((await send([entry("settings", v, Date.now() - 10)])).status, 200);
    const before = env.DB.dump();
    const reply = await send([entry("settings", { mdblistKey: { at: 2, v: "b" }, tmdbKey: { at: 1, v: "a" } })]);
    assert.deepEqual(reply.body.entries, []);
    assert.deepEqual(env.DB.dump(), before);
    assert.equal((await send([entry("settings", { tmdbKey: { v: "c", at: 3 } })])).status, 200);
    assert.notDeepEqual(env.DB.dump(), before);
  }));
  test("a losing write at quota returns the winner and saves the rest of the batch", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    assert.equal((await send(Array.from({ length: 10 }, (_, i) => entry("progress:v" + i, "x".repeat(100000), now - 2)))).status, 200);
    const loser = entry("progress:episode", "x".repeat(40000), now - 1);
    const other = entry("progress:other", "x".repeat(5000), now);
    const winner = entry(loser.k, "newer", now);
    const reply = await send([loser, other], "parent", {
      DB: racing(db, async () => assert.equal((await send([winner, entry("progress:extra", "x".repeat(6000), now)])).status, 200)),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.entries.find(e => e.k === winner.k), winner);
    assert.deepEqual((await send()).body.entries.find(e => e.k === other.k), other);
  }));
  test("a device that is up to date is answered without reading the values, by primary key only", () => fixture(async ({ worker, env, send }) => {
    assert.equal((await send([entry("viewers", { list: [] }, Date.now() - 100000)])).status, 200);
    const sql = [], db = env.DB;
    let account;
    env.DB = { ...db, prepare: text => { sql.push(text); return db.prepare(text); }, batch: async list => { const r = await db.batch(list); account = r[0].results; return r; } };
    const ask = async (since) => (await worker.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { Authorization: "Stremio parent" }, body: JSON.stringify({ entries: [], since, protocol: 2 }) }), env)).json();
    assert.deepEqual((await ask(Date.now() + 120000)).entries, []);
    assert.equal(account[0].vals, null);
    assert.equal(sql.length, 3, "the account, what is left in entries, and the throttled activity note");
    assert.match(sql[2], /INSERT INTO account_activity/);
    const plan = new DatabaseSync(":memory:");
    plan.exec(readFileSync(resolve(root, "tools/profile-sync/schema.sql"), "utf8"));
    const detail = (q, ...a) => plan.prepare("EXPLAIN QUERY PLAN " + q).all(...a).map(r => r.detail).join("\n");
    assert.match(detail(sql[0], 0, "a"), /^SEARCH sync_accounts USING INDEX \S+ \(account=\?\)$/);
    assert.match(detail(sql[1], "a"), /^SEARCH entries USING INDEX \S+ \(account=\?\)$/);
    assert.equal((await ask(0)).entries.length, 1);
  }));
  test("family sharing and Vera parental PIN behavior preserved; another family stays isolated", () => fixture(async ({ send }) => {
    assert.equal((await send([entry("settings", { tmdbKey: { v: "synthetic-shared", at: 1 } }), entry("parentPin", "synthetic-pin-hash")])).status, 200);
    const child = await send([], "child");
    assert.equal(child.body.entries.find(e => e.k === "settings").v.tmdbKey.v, "synthetic-shared");
    assert.equal((await send([entry("parentPin", null, Date.now() + 1000)], "child")).status, 200);
    assert.equal((await send()).body.entries.find(e => e.k === "parentPin").v, null);
    assert.equal((await send([], "other")).body.entries.length, 0);
  }));
  test("logout is revalidated, never served from an old account cache", () => fixture(async ({ send, revoke, calls }) => {
    assert.equal((await send()).status, 200); revoke(); assert.equal((await send()).status, 401); assert.equal(calls(), 2);
  }));
  test("HTTPS and private-response headers on success and error", () => fixture(async ({ send }) => {
    for (const r of [await send(), await send([], "invalid")]) {
      assert.equal(r.headers.get("cache-control"), "no-store"); assert.equal(r.headers.get("x-content-type-options"), "nosniff"); assert.match(r.headers.get("strict-transport-security"), /max-age/);
    }
    assert.equal((await send([], "parent", {}, undefined, "http://sync.example/sync")).status, 426);
  }));
  test("both rate-limit bindings required and backend failures fail closed", () => fixture(async ({ send }) => {
    assert.equal((await send([], "parent", { IP_LIMIT: undefined })).status, 503);
    assert.equal((await send([], "parent", { ACCOUNT_LIMIT: undefined })).status, 503);
    const denied = await send([], "parent", { IP_LIMIT: { limit: async () => ({ success: false }) } });
    assert.equal(denied.status, 429); assert.equal(denied.headers.get("retry-after"), "60");
    assert.equal((await send([], "parent", { ACCOUNT_LIMIT: { limit: async () => { throw new Error("unavailable"); } } })).status, 503);
  }));
  test("future/nonnumeric nested revisions rejected before any write", () => fixture(async ({ env, send }) => {
    for (const at of [1e99, -1, "4", null]) assert.equal((await send([entry("settings", { tmdbKey: { v: "x", at } })])).status, 400);
    assert.equal(env.DB.dump().length, 0);
  }));
  test("unknown and prototype fields, duplicate keys and malformed bodies rejected", () => fixture(async ({ env, send }) => {
    for (const settings of [{ evil: { v: "x", at: 1 } }, JSON.parse('{"__proto__":{"v":"x","at":1}}'), { tmdbKey: { v: "x", at: 1, extra: true } }]) assert.equal((await send([entry("settings", settings)])).status, 400);
    assert.equal((await send([entry("parentPin", null), entry("parentPin", "x")])).status, 400);
    for (const raw of ["{", "null", "[]", '{"entries":{}}']) assert.equal((await send([], "parent", {}, raw)).status, 400);
    assert.equal(env.DB.dump().length, 0);
  }));
  test("merged value cap checked without partial writes", () => fixture(async ({ env, send }) => {
    assert.equal((await send([entry("settings", { tmdbKey: { v: "a".repeat(60000), at: 1 } })])).status, 200);
    const before = env.DB.dump();
    assert.equal((await send([entry("parentPin", "do-not-save"), entry("settings", { mdblistKey: { v: "b".repeat(60000), at: 2 } })])).status, 413);
    assert.deepEqual(env.DB.dump(), before);
  }));
  test("limits measure UTF-8 bytes, not string characters", () => fixture(async ({ env, send }) => {
    assert.equal((await send([entry("avatarPhoto:main", "界".repeat(40000))])).status, 413); assert.equal(env.DB.dump().length, 0);
  }));
  // The Worker reads the account before it writes: what another device saves in between counts all the same
  for (const partial of [false, true]) test(`two saves at once can't take an account past its limit (partial: ${partial})`, () => fixture(async ({ env, send }) => {
    const db = env.DB, t = Date.now() - 1000;
    await db.batch(Array.from({ length: 9 }, (_, i) => db.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)").bind("family", "progress:v" + i, t, JSON.stringify("x".repeat(90000)), t)));
    const save = (k) => JSON.stringify({ since: 0, partial, entries: [entry(k, "y".repeat(90000))] });
    const second = await send([], "parent", { DB: racing(db, async () => {
      assert.equal((await send([], "parent", {}, JSON.stringify({ since: 0, entries: [entry("progress:a", "y".repeat(90000)), entry("progress:c", "y".repeat(90000))] }))).status, 200);
    }) }, save("progress:b"));
    if (partial) { assert.equal(second.status, 200); assert.deepEqual(second.body.refused, ["progress:b"]); }
    else assert.equal(second.status, 413);
    assert.deepEqual(db.dump().map(r => r.k).filter(k => /:[abc]$/.test(k)).sort(), ["progress:a", "progress:c"]);
    assert.ok(db.dump().reduce((n, r) => n + Buffer.byteLength(r.k) + Buffer.byteLength(r.v) + 64, 0) <= 1048576);
  }));
  // D1 counts every row that is read or written, and the free plan has 100,000 written rows a day for everybody
  test("a save writes one row, however many things changed", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now(), keys = Array.from({ length: 40 }, (_, i) => "progress:v" + i), saves = [];
    const DB = { ...db, prepare: sql => {
      const counted = s => ({ ...s, bind: (...v) => counted(s.bind(...v)), run: async () => { const r = await s.run(); saves.push([sql.split(" ").slice(0, 3).join(" "), r.meta.changes]); return r; } });
      return counted(db.prepare(sql));
    } };
    assert.equal((await send(keys.map(k => entry(k, 1, now - 5000)), "parent", { DB })).status, 200);
    assert.equal((await send(keys.map(k => entry(k, 2, now)), "parent", { DB })).status, 200);
    assert.deepEqual(saves, [["INSERT INTO sync_accounts(account,", 1], ["UPDATE sync_accounts SET", 1]]);
    assert.equal(db.dump().filter(r => r.v === "2").length, 40);
  }));
  // (REV 106 review: the key was cut to 40 characters, and the page, matching it exactly, never set a long one aside)
  test("the TVDB key syncs like the TMDB and MDBList keys: encrypted, and never replaced by plaintext after", () => fixture(async ({ send }) => {
    const now = Date.now();
    const envelope = { enc: 1, iv: "A".repeat(16), ciphertext: "B".repeat(40) };
    const v2 = list => JSON.stringify({ since: 0, protocol: 2, entries: list });
    assert.equal((await send([], "parent", {}, v2([entry("settings", { tvdbKey: { v: envelope, at: 1 } }, now - 2)]))).status, 200);
    const back = await send([], "parent", {}, v2([entry("settings", { tvdbKey: { v: "plain-tvdb", at: 2 } }, now - 1)]));
    assert.equal(back.status, 409);
    // (a malformed envelope is refused like any bad field)
    assert.equal((await send([], "other", {}, v2([entry("settings", { tvdbKey: { v: { enc: 1, iv: "x", ciphertext: "y" }, at: 3 } }, now)]))).status, 400);
  }));
  test("an unknown key is named in full, so the page can set it aside", () => fixture(async ({ send }) => {
    const k = "newSection:" + "x".repeat(60);
    const reply = await send([entry(k, 1)]);
    assert.equal(reply.status, 400);
    assert.equal(reply.body.error, "Not something dx.bi syncs: " + k);
  }));
  // (REV 106 review: a copy made from an older one than the account has is merged on the page, not written over it)
  test("an entry made from an older revision (b) than stored is not written and comes back, however old", () => fixture(async ({ send }) => {
    const now = Date.now();
    const stored = entry("kidsAllow", ["movie:tt1"], now - 5000);
    assert.equal((await send([stored])).status, 200);
    // (its cursor past the stored row's time: it comes back all the same)
    const stale = await send([], "parent", {}, JSON.stringify({ since: now + 120000, entries: [{ ...entry("kidsAllow", ["movie:tt2"], now), b: now - 9000 }] }));
    assert.equal(stale.status, 200);
    assert.deepEqual(stale.body.entries, [stored]);
    const merged = await send([{ ...entry("kidsAllow", ["movie:tt1", "movie:tt2"], now + 1), b: stored.t }]);
    assert.equal(merged.status, 200);
    assert.deepEqual((await send()).body.entries.find(e => e.k === "kidsAllow").v, ["movie:tt1", "movie:tt2"]);
    assert.equal((await send([{ ...entry("kidsAllow", [], now + 2), b: "x" }])).status, 400);
  }));
  test("quota failure rolls back the entire D1 batch", () => fixture(async ({ env }) => {
    const put = k => env.DB.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)").bind("quota", k, 1, "x".repeat(100000), 1);
    const limit = env.DB.prepare("INSERT INTO vera_sync_limit(account, max_bytes, max_rows) VALUES(?,?,?)").bind("quota", 1048576, 500);
    await assert.rejects(env.DB.batch([...Array.from({ length: 11 }, (_, i) => put("progress:v" + i)), limit]), /VERA_SYNC_QUOTA/);
    assert.equal(env.DB.dump().length, 0);
  }));
  test("a quota-sized sync can grow one row using space freed by another row in the same batch", () => fixture(async ({ env, send }) => {
    const t = Date.now() - 1;
    const put = (k, n) => env.DB.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)")
      .bind("family", k, t, JSON.stringify("x".repeat(n)), t);
    await env.DB.batch([
      ...Array.from({ length: 10 }, (_, i) => put("progress:v" + i, 100000)),
      put("progress:shrink", 40000),
    ]);
    const grow = entry("progress:grow", "y".repeat(20000), t + 1);
    const shrink = entry("progress:shrink", "", t + 1);
    assert.equal((await send([grow, shrink])).status, 200);
    const reply = await send();
    for (const value of [grow, shrink]) assert.deepEqual(reply.body.entries.find(e => e.k === value.k), value);
  }));
  test("without the storage migration the service says so and answers nothing", () => fixture(async ({ env, send }) => {
    env.DB.prepare("DROP TABLE sync_accounts")._run();
    for (const list of [[entry("parentPin", null)], []]) {
      const refused = await send(list);
      assert.equal(refused.status, 503); assert.equal(refused.body.error, "Sync storage migration is required.");
    }
  }));
  test("legacy poisoned setting revision can be repaired by an ordinary update", () => fixture(async ({ env, send }) => {
    env.DB.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)").bind("family", "settings", 1, JSON.stringify({ tmdbKey: { v: "old", at: 1e99 } }), 1)._run();
    assert.equal((await send([entry("settings", { tmdbKey: { v: "new", at: Date.now() } })])).status, 200);
    assert.equal((await send()).body.entries.find(e => e.k === "settings").v.tmdbKey.v, "new");
  }));
  test("streamed request limit enforced even without Content-Length", () => fixture(async ({ send }) => {
    assert.equal((await send([], "parent", {}, " ".repeat(1536 * 1024 + 1))).status, 413);
  }));
  test("no-downgrade SQLite trigger and migration 0002 guard all 4 CREDENTIAL_KEYS including tvdbKey and veraOpenRouterKey", () => fixture(async ({ env }) => {
    const envelope = { enc: 1, iv: "A".repeat(16), ciphertext: "B".repeat(40) };
    for (const field of ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]) {
      const account = "trig-" + field;
      await env.DB.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)")
        .bind(account, "settings", 1, JSON.stringify({ [field]: { v: envelope, at: 1 } }), 1).run();
      await assert.rejects(
        env.DB.prepare("UPDATE entries SET t = 2, v = ?, s = 2 WHERE account = ? AND k = 'settings'")
          .bind(JSON.stringify({ [field]: { v: "plain-downgrade", at: 2 } }), account).run(),
        /VERA_SYNC_ENCRYPTION/,
        `${field} downgrade rejected by trigger`,
      );
    }
    // Verify 0002_no_downgrade_all_keys.sql cleanly upgrades a database with the old 2-key trigger.
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE entries (account TEXT NOT NULL, k TEXT NOT NULL, t INTEGER NOT NULL, v TEXT NOT NULL, s INTEGER NOT NULL, PRIMARY KEY (account, k));
      CREATE TRIGGER vera_sync_no_downgrade BEFORE UPDATE OF v ON entries
      WHEN OLD.k = 'settings' AND (json_extract(OLD.v, '$.tmdbKey.v.enc') = 1 AND json_extract(NEW.v, '$.tmdbKey.v.enc') IS NOT 1)
      BEGIN SELECT RAISE(ABORT, 'VERA_SYNC_ENCRYPTION'); END;`);
    db.exec(readFileSync(resolve(root, "tools/profile-sync/migrations/0002_no_downgrade_all_keys.sql"), "utf8"));
    for (const field of ["tvdbKey", "veraOpenRouterKey"]) {
      db.prepare("INSERT INTO entries(account,k,t,v,s) VALUES(?,?,?,?,?)")
        .run("mig-" + field, "settings", 1, JSON.stringify({ [field]: { v: envelope, at: 1 } }), 1);
      assert.throws(
        () => db.prepare("UPDATE entries SET v = ? WHERE account = ? AND k = 'settings'")
          .run(JSON.stringify({ [field]: { v: "downgrade", at: 2 } }), "mig-" + field),
        /VERA_SYNC_ENCRYPTION/,
      );
    }
  }));
  test("CAS retry loop rejects plaintext credential downgrade when a concurrent request enables encryption mid-race", () => fixture(async ({ env, send }) => {
    const db = env.DB, now = Date.now();
    const envelope = { enc: 1, iv: "A".repeat(16), ciphertext: "B".repeat(40) };
    const v2 = list => JSON.stringify({ since: 0, protocol: 2, entries: list });
    for (const field of ["tvdbKey", "veraOpenRouterKey"]) {
      const key = field === "tvdbKey" ? "parent" : "other";
      assert.equal((await send([], key, {}, v2([entry("settings", { forYou: { v: true, at: 1 } }, now - 10)]))).status, 200);
      const late = await send([], key, {
        // Concurrent request encrypts the credential before our plaintext write lands, causing CAS mismatch + retry.
        DB: racing(db, async () => {
          const win = await send([], key, {}, v2([entry("settings", { [field]: { v: envelope, at: 5 } }, now - 5)]));
          assert.equal(win.status, 200);
        }),
      }, v2([entry("settings", { [field]: { v: "plain-overwrite", at: 10 }, forYou: { v: false, at: 10 } }, now)]));
      assert.equal(late.status, 409, `CAS retry rejected plaintext downgrade for ${field}`);
      const stored = (await send([], key, {}, v2([]))).body.entries.find(e => e.k === "settings").v;
      assert.deepEqual(stored[field].v, envelope, `encrypted ${field} remained intact`);
    }
  }));
  test("/log fails fast with 403 when ENABLE_REMOTE_LOG is disabled without calling api.strem.io", () => fixture(async ({ worker, env, calls }) => {
    const res = await worker.fetch(new Request("https://sync.example/log", {
      method: "POST",
      headers: { Authorization: "Stremio parent", "Content-Type": "application/json" },
      body: JSON.stringify({ app: "Windows", version: "2.38.613", device: "Windows 0123456789ab", entries: [] }),
    }), { ...env, ENABLE_REMOTE_LOG: "false" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).reason, "remoteLogDisabled");
    assert.equal(calls(), 0, "api.strem.io must not be called when remote logging is disabled");
  }));
  test("sync worker normalizes IPv6 addresses to /64 before IP_LIMIT and sets security headers", () => fixture(async ({ worker, env }) => {
    const keys = [];
    const limEnv = { ...env, IP_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: true }; } } };
    const r1 = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { Authorization: "Stremio parent", "CF-Connecting-IP": "2001:0db8:0001:0002:aaaa::1" },
      body: '{"entries":[],"since":0,"protocol":2}',
    }), limEnv);
    const r2 = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { Authorization: "Stremio parent", "CF-Connecting-IP": "2001:db8:1:2:ffff:1234::9" },
      body: '{"entries":[],"since":0,"protocol":2}',
    }), limEnv);
    const r3 = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { Authorization: "Stremio parent", "CF-Connecting-IP": "::ffff:203.0.113.5" },
      body: '{"entries":[],"since":0,"protocol":2}',
    }), limEnv);
    assert.equal(r1.status, 200);
    assert.deepEqual(keys, ["2001:db8:1:2::/64", "2001:db8:1:2::/64", "203.0.113.5"]);
    assert.equal(r1.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
    assert.equal(r1.headers.get("x-frame-options"), "DENY");
    assert.equal(r1.headers.get("referrer-policy"), "no-referrer");
  }));
});
