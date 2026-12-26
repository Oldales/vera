import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { repoRoot } from "../repo.mjs";
import { createWatch } from "../../reco/watch.js";
import { createTestHost } from "../../reco/host.js";

const DAY = 86400000;
const HOUR = 3600000;

async function loadWorker() {
  const { default: worker } = await import(pathToFileURL(join(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(join(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const db = d1();
  const env = {
    DB: db,
    IP_LIMIT: { limit: async () => ({ success: true }) },
    ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://api.strem.io/api/getUser") {
      const body = JSON.parse(init.body);
      const id = String(body.authKey || "").replace(/^key-/, "") || "u1";
      return new Response(JSON.stringify({ result: { _id: id, email: `${id}@example.com` } }), { status: 200 });
    }
    return realFetch(url, init);
  };
  const sync = async (account, entries, opts = {}) => {
    const res = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { Authorization: `Stremio key-${account}`, "Content-Type": "application/json", Origin: "https://web.stremio.com" },
      body: JSON.stringify({ protocol: 2, partial: true, since: opts.since ?? 0, entries }),
    }), env);
    return { status: res.status, body: await res.json() };
  };
  const restore = () => { globalThis.fetch = realFetch; };
  return { worker, db, env, sync, restore };
}

describe("Priority 1: sync cron gating, backfill guard, and migration 0008", () => {
  test("hourly cron skips daily maintenance outside 03:00Z, runs it at 03:00Z, and manual triggers always run it", async () => {
    const fx = await loadWorker();
    try {
      // 2026-12-26 14:00:00Z (not 03:00Z)
      const nonDailyTime = Date.UTC(2026, 11, 26, 14, 0, 0);
      const dailyTime = Date.UTC(2026, 11, 26, 3, 0, 0);

      // Seed expired short-TTL lock & try, plus expired log & idle account
      await fx.db.prepare("INSERT INTO share_addon_locks(member, token, until) VALUES ('m1', 'tok', ?)").bind(nonDailyTime - 1000).run();
      await fx.db.prepare("INSERT INTO share_tries(scope, hour, n) VALUES ('ip:1.2.3.4', ?, 3)").bind(Math.floor(nonDailyTime / HOUR) - 5).run();
      await fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('idle1', 'viewers', ?, '{\"list\":[]}', ?)").bind(nonDailyTime - 150 * DAY, nonDailyTime - 150 * DAY).run();
      await fx.db.prepare("INSERT INTO account_activity(account, last_seen) VALUES ('idle1', ?)").bind(nonDailyTime - 150 * DAY).run();
      await fx.db.prepare("INSERT INTO log_spend(day, scope, rows) VALUES (?, '', 10)").bind(Math.floor(nonDailyTime / DAY) - 10).run();

      // Hourly cron at 14:00Z: ONLY short-TTL share locks/tries cleaned
      await fx.worker.scheduled({ scheduledTime: nonDailyTime, cron: "0 * * * *" }, fx.env);
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM share_addon_locks").all()).results[0].n, 0, "expired lock cleaned hourly");
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM share_tries").all()).results[0].n, 0, "old try bucket cleaned hourly");
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE account = 'idle1'").all()).results[0].n, 1, "idle account untouched on non-daily hour");
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM log_spend").all()).results[0].n, 1, "log_spend untouched on non-daily hour");

      // Hourly cron at 03:00Z: daily retention runs
      await fx.worker.scheduled({ scheduledTime: dailyTime + DAY, cron: "0 * * * *" }, fx.env);
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE account = 'idle1'").all()).results[0].n, 0, "idle account pruned at 03:00Z");
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM log_spend").all()).results[0].n, 0, "old log_spend pruned at 03:00Z");

      // Manual trigger (no event.cron) at 14:00Z also runs daily retention
      await fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('idle2', 'viewers', ?, '{\"list\":[]}', ?)").bind(nonDailyTime - 150 * DAY, nonDailyTime - 150 * DAY).run();
      await fx.db.prepare("INSERT INTO account_activity(account, last_seen) VALUES ('idle2', ?)").bind(nonDailyTime - 150 * DAY).run();
      await fx.worker.scheduled({ scheduledTime: nonDailyTime }, fx.env);
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE account = 'idle2'").all()).results[0].n, 0, "manual trigger runs daily retention");
    } finally {
      fx.restore();
    }
  });

  test("non-empty account_activity skips scanning entries; empty account_activity backfills once without pruning legacy rows", async () => {
    const fx = await loadWorker();
    try {
      const now = Date.UTC(2026, 11, 26, 3, 0, 0);
      const oldTs = now - 200 * DAY;

      // 1. Empty account_activity with legacy entry -> backfilled once with `now`, never pruned
      await fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('legacy1', 'viewers', ?, '{\"list\":[]}', ?)").bind(oldTs, oldTs).run();
      await fx.worker.scheduled({ scheduledTime: now, cron: "0 * * * *" }, fx.env);
      const act1 = (await fx.db.prepare("SELECT account, last_seen FROM account_activity").all()).results.map((r) => ({ ...r }));
      assert.deepEqual(act1, [{ account: "legacy1", last_seen: now }]);
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE account = 'legacy1'").all()).results[0].n, 1);

      // 2. Now account_activity is non-empty: insert another untracked row and run daily cron
      // Because NOT EXISTS (SELECT 1 FROM account_activity) short-circuits, entries is NOT scanned,
      // and legacy2 is neither backfilled nor pruned until it syncs.
      await fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('legacy2', 'viewers', ?, '{\"list\":[]}', ?)").bind(oldTs, oldTs).run();
      await fx.worker.scheduled({ scheduledTime: now, cron: "0 * * * *" }, fx.env);
      const act2 = (await fx.db.prepare("SELECT account FROM account_activity ORDER BY account").all()).results.map((r) => r.account);
      assert.deepEqual(act2, ["legacy1"], "non-empty account_activity does not scan entries");
      assert.equal((await fx.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE account = 'legacy2'").all()).results[0].n, 1, "untracked account is never pruned");
    } finally {
      fx.restore();
    }
  });

  test("migrations 0001..0008 apply cleanly, backfill account_activity, add zero indexes on entries, and index cron/PK queries", () => {
    const raw = new DatabaseSync(":memory:");
    const migDir = join(repoRoot, "tools/profile-sync/migrations");
    const files = [
      "0001_initial.sql",
      "0002_no_downgrade_all_keys.sql",
      "0003_diary.sql",
      "0004_security_hardening.sql",
      "0005_share_v2.sql",
      "0006_drop_entries_since.sql",
      "0007_size_once.sql",
    ];
    for (const f of files) raw.exec(readFileSync(join(migDir, f), "utf8"));

    // Seed a legacy entry with no account_activity row before applying 0008
    raw.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('u_pre', 'viewers', 1000, '{\"list\":[]}', 1000)").run();
    raw.exec(readFileSync(join(migDir, "0008_cron_and_prune.sql"), "utf8"));

    const backfilled = raw.prepare("SELECT account, last_seen FROM account_activity WHERE account = 'u_pre'").all();
    assert.equal(backfilled.length, 1);
    assert.ok(backfilled[0].last_seen > 1_700_000_000_000, "migration 0008 backfilled ms timestamp");

    // Guardrail #1: entries must have ONLY its PK autoindex (zero secondary indexes)
    const entryIndexes = raw.prepare("PRAGMA index_list('entries')").all();
    assert.equal(entryIndexes.length, 1, "entries has only its PRIMARY KEY autoindex");
    assert.equal(entryIndexes[0].origin, "pk");

    // Query plan checks: exact cron deletes (including the real 3-branch share_links query) and PK-range prune use indexes
    const planText = (sql, ...args) => raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(" | ");
    const shareLinksPlan = planText(
      "DELETE FROM share_links WHERE stopped IS NOT NULL AND stopped < ? AND (" +
      "stopped < ? OR (stopped < ? AND added LIKE '%://%') OR (stopped < ? AND (added IS NULL OR added = '[]')))",
      1, 1, 1, 1,
    );
    assert.match(shareLinksPlan, /share_links_stopped/);
    assert.doesNotMatch(shareLinksPlan, /\bSCAN share_links\b/);
    assert.match(planText("DELETE FROM share_tries WHERE hour < ?", 1), /share_tries_hour/);
    assert.match(planText("DELETE FROM share_addon_locks WHERE until <= ?", 1), /share_addon_locks_until/);
    const pkPlan = planText(
      "DELETE FROM entries WHERE account = ? AND k >= ? AND k < ? AND length(k) > ? AND instr(substr(k, ?), '_') = 0 AND v = 'null' AND s < ?",
      "u1", "statsShare:main_", "statsShare:main`", 16, 17, 1,
    );
    assert.match(pkPlan, /SEARCH entries USING INDEX sqlite_autoindex_entries_1/);
    assert.doesNotMatch(pkPlan, /\bSCAN entries\b/);
  });
});

describe("Priority 3: server-side per-device sync key pruning", () => {
  test("forYouSignals prunes expired (>65d) rows, enforces 10-device cap active-first over newer tombstones, and isolates underscore viewer IDs", async () => {
    const fx = await loadWorker();
    try {
      const now = Date.now();
      const ins = fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");

      // Expired forYouSignals for viewer `v1` (70d old)
      await ins.bind("u1", "forYouSignals:v1_expired001", now - 70 * DAY, '{"items":{}}', now - 70 * DAY).run();
      await ins.bind("u1", "forYouSignals:v1_expired002", now - 80 * DAY, '{"items":{}}', now - 80 * DAY).run();
      // 11 fresh non-null devices for `v1` (d01 oldest .. d11 newest)
      for (let i = 1; i <= 11; i++) {
        const ts = now - (20 - i) * DAY;
        await ins.bind("u1", `forYouSignals:v1_dev${String(i).padStart(7, "0")}`, ts, `{"items":{"tt${i}":["m",1,${ts},0,0,0,""]}}`, ts).run();
      }
      // 4 NEWER 'null' tombstones for `v1` (written 1 hour ago) — must NOT evict active devices!
      for (let i = 1; i <= 4; i++) {
        const ts = now - HOUR;
        await ins.bind("u1", `forYouSignals:v1_tomb00000${i}`, ts, "null", ts).run();
      }
      // Different viewer `v1_2` (shares prefix `v1_`), empty-device key `v1_`, other key kinds, and another account `u2`
      await ins.bind("u1", "forYouSignals:v1_2_old0000001", now - 90 * DAY, '{"items":{}}', now - 90 * DAY).run();
      await ins.bind("u1", "forYouSignals:v1_", now - 90 * DAY, '{"items":{}}', now - 90 * DAY).run();
      await ins.bind("u1", "statsShare:v1_old0000001", now - 200 * DAY, '{"v":1,"days":{"2025-01-01":600}}', now - 200 * DAY).run();
      await ins.bind("u1", "watchMarks:v1_old0000001", now - 200 * DAY, '{"tt1":[1,1,1,0,0,0]}', now - 200 * DAY).run();
      await ins.bind("u2", "forYouSignals:v1_old0000001", now - 90 * DAY, '{"items":{}}', now - 90 * DAY).run();

      // Write a 12th fresh device for `u1` viewer `v1`
      const res = await fx.sync("u1", [{ k: "forYouSignals:v1_dev0000012", t: now, v: { items: { tt12: ["m", 1, now, 0, 0, 0, ""] } } }]);
      assert.equal(res.status, 200);

      const u1V1 = fx.db.dump().filter((r) => r.account === "u1" && r.k.startsWith("forYouSignals:v1_") && r.k.length > "forYouSignals:v1_".length && !r.k.slice("forYouSignals:v1_".length).includes("_"));
      assert.equal(u1V1.length, 10, "capped at exactly 10 rows for v1");
      assert.ok(u1V1.every((r) => r.v !== "null"), "all 10 surviving rows are active non-null devices (tombstones evicted first)");
      assert.deepEqual(
        u1V1.map((r) => r.k).sort(),
        [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => `forYouSignals:v1_dev${String(i).padStart(7, "0")}`),
        "newest 10 active devices kept; expired, tombstones, and dev01/dev02 pruned",
      );

      // Strict isolation checks
      const keys = new Set(fx.db.dump().map((r) => `${r.account}|${r.k}`));
      assert.ok(keys.has("u1|forYouSignals:v1_2_old0000001"), "viewer v1_2 untouched");
      assert.ok(keys.has("u1|forYouSignals:v1_"), "empty-device key untouched");
      assert.ok(keys.has("u1|statsShare:v1_old0000001"), "statsShare untouched");
      assert.ok(keys.has("u1|watchMarks:v1_old0000001"), "watchMarks untouched");
      assert.ok(keys.has("u2|forYouSignals:v1_old0000001"), "other account u2 untouched");
    } finally {
      fx.restore();
    }
  });

  test("forYouSignals pruning runs BEFORE vera_sync_limit so freeing stale rows allows a save near quota", async () => {
    const fx = await loadWorker();
    try {
      const now = Date.now();
      const ins = fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");
      const big = JSON.stringify({ items: { tt1: ["m", 1, now - 70 * DAY, 0, 0, 0, "x".repeat(40)] }, pad: "a".repeat(85000) });
      // Fill account to ~935 KB with 11 expired (>65d) forYouSignals rows (above ordinary reserve 896 KB)
      for (let i = 1; i <= 11; i++) {
        await ins.bind("u1", `forYouSignals:main_old${String(i).padStart(7, "0")}`, now - 70 * DAY, big, now - 70 * DAY).run();
      }
      // Without pre-limit pruning, writing an 85 KB row would fail vera_sync_limit (>896 KB ordinary limit)
      const res = await fx.sync("u1", [{ k: "forYouSignals:main_fresh00001", t: now, v: { pad: "b".repeat(85000) } }]);
      assert.equal(res.status, 200);
      assert.equal(res.body.refused, undefined, "write accepted because expired rows were pruned before vera_sync_limit");
      const remaining = fx.db.dump().filter((r) => r.account === "u1" && r.k.startsWith("forYouSignals:main_"));
      assert.deepEqual(remaining.map((r) => r.k), ["forYouSignals:main_fresh00001"]);
    } finally {
      fx.restore();
    }
  });

  test("careful-mode retry reclaims expired forYouSignals after VERA_SYNC_QUOTA rollback instead of deadlocking", async () => {
    const fx = await loadWorker();
    try {
      const now = Date.now();
      const ins = fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");
      // 820 KB of durable rows (9 x ~91 KB) + 120 KB of expired (>65d) forYouSignals (2 x ~60 KB) = ~940 KB (> 896 KB ordinary limit)
      const durableVal = JSON.stringify({ v: 1, pad: "d".repeat(91000) });
      for (let i = 1; i <= 9; i++) {
        await ins.bind("u1", `statsShare:main_dur000000${i}`, now - DAY, durableVal, now - DAY).run();
      }
      const expVal = JSON.stringify({ pad: "e".repeat(60000) });
      await ins.bind("u1", "forYouSignals:main_exp0000001", now - 70 * DAY, expVal, now - 70 * DAY).run();
      await ins.bind("u1", "forYouSignals:main_exp0000002", now - 70 * DAY, expVal, now - 70 * DAY).run();

      // Batch adds 50 KB + 50 KB = 100 KB; after pruning 120 KB, 820 + 100 = 920 KB > 896 KB -> attempt 0 rolls back,
      // reclaims the 120 KB expired rows, and attempt 1 (careful) admits one 50 KB write (870 KB <= 896 KB) and refuses the second!
      const res = await fx.sync("u1", [
        { k: "forYouSignals:main_new0000001", t: now, v: { pad: "n".repeat(50000) } },
        { k: "forYou:main", t: now, v: { pad: "f".repeat(52000) } },
      ]);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.refused, ["forYou:main"], "only the second overflowing key refused; smaller key admitted after post-rollback prune");
      const keys = new Set(fx.db.dump().filter((r) => r.account === "u1").map((r) => r.k));
      assert.ok(keys.has("forYouSignals:main_new0000001"), "new forYouSignals admitted");
      assert.ok(!keys.has("forYouSignals:main_exp0000001") && !keys.has("forYouSignals:main_exp0000002"), "expired rows reclaimed");
    } finally {
      fx.restore();
    }
  });

  test("statsShare and watchMarks NEVER delete live rows of any age, preserve recent tombstones (<90d), and prune expired tombstones (>90d)", async () => {
    const fx = await loadWorker();
    try {
      const now = Date.now();
      const ins = fx.db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES (?, ?, ?, ?, ?)");

      // Live rows from 250 days ago (MUST survive forever while account is active)
      await ins.bind("u1", "statsShare:main_ancient001", now - 250 * DAY, '{"v":1,"days":{"2025-05-01":3600}}', now - 250 * DAY).run();
      await ins.bind("u1", "watchMarks:main_ancient001", now - 250 * DAY, '{"tt1":[1000,1,1,0,0,10]}', now - 250 * DAY).run();
      // Recent tombstones (45 days old, < 90d -> MUST survive so offline devices receive null)
      await ins.bind("u1", "statsShare:main_recentnul1", now - 45 * DAY, "null", now - 45 * DAY).run();
      await ins.bind("u1", "watchMarks:main_recentnul1", now - 45 * DAY, "null", now - 45 * DAY).run();
      // Expired tombstones (95 days old, > 90d -> MUST be pruned)
      await ins.bind("u1", "statsShare:main_oldnull001", now - 95 * DAY, "null", now - 95 * DAY).run();
      await ins.bind("u1", "watchMarks:main_oldnull001", now - 95 * DAY, "null", now - 95 * DAY).run();
      // Underscore viewer `main_2` expired tombstone -> MUST be isolated
      await ins.bind("u1", "statsShare:main_2_oldnull01", now - 95 * DAY, "null", now - 95 * DAY).run();

      const res = await fx.sync("u1", [
        { k: "statsShare:main_active0001", t: now, v: { v: 1, days: { "2026-12-26": 300 } } },
        { k: "watchMarks:main_active0001", t: now, v: { tt2: [now, 1, 1, 0, 0, 8] } },
      ]);
      assert.equal(res.status, 200);

      const keys = new Set(fx.db.dump().filter((r) => r.account === "u1").map((r) => r.k));
      assert.ok(keys.has("statsShare:main_ancient001"), "250d live statsShare preserved");
      assert.ok(keys.has("watchMarks:main_ancient001"), "250d live watchMarks preserved");
      assert.ok(keys.has("statsShare:main_recentnul1"), "45d statsShare tombstone preserved");
      assert.ok(keys.has("watchMarks:main_recentnul1"), "45d watchMarks tombstone preserved");
      assert.ok(!keys.has("statsShare:main_oldnull001"), "95d statsShare tombstone pruned");
      assert.ok(!keys.has("watchMarks:main_oldnull001"), "95d watchMarks tombstone pruned");
      assert.ok(keys.has("statsShare:main_2_oldnull01"), "viewer main_2 tombstone untouched");
    } finally {
      fx.restore();
    }
  });
});

describe("Priority 3: client-side lossless two-phase watchMarks compaction", () => {
  test("folds stale (>60d) watchMarks in Phase 1, waits until own key is synced, then clears stale key at old.t + 1 so offline edits still win", async () => {
    const now = Date.now();
    const oldT = now - 70 * DAY;
    const recentT = now - 20 * DAY;
    const ownKey = "watchMarks:v1_aaaaaaaaaa";
    const staleKey = "watchMarks:v1_bbbbbbbbbb";
    const freshKey = "watchMarks:v1_cccccccccc";
    const otherViewerKey = "watchMarks:v1_2_bbbbbbbbbb";

    const host = createTestHost({ viewer: { id: "v1" }, device: "aaaaaaaaaa" });
    const data = host.storage.data();
    data[ownKey] = { t: now - DAY, v: { tt1: [now - DAY, 1, 1, 0, 0, 10] } };
    host._store.set(ownKey, data[ownKey].v);
    data[staleKey] = { t: oldT, v: { tt2: [oldT, 1, 2, 0, 0, 12], tt1: [oldT, 1, 1, 0, 0, 5] } };
    host._store.set(staleKey, data[staleKey].v);
    data[freshKey] = { t: recentT, v: { tt3: [recentT, 1, 1, 0, 0, 6] } };
    host._store.set(freshKey, data[freshKey].v);
    data[otherViewerKey] = { t: oldT, v: { tt9: [oldT, 1, 1, 0, 0, 4] } };
    host._store.set(otherViewerKey, data[otherViewerKey].v);

    const watch = createWatch({ host });

    // Phase 1: folds tt2 into ownKey (keeping newer tt1), marks ownKey dirty, does NOT clear staleKey yet
    assert.equal(watch.compactMarks("v1", now), true);
    assert.deepEqual(host.storage.get(ownKey).tt2, [oldT, 1, 2, 0, 0, 12], "unique stale mark folded into ownKey");
    assert.deepEqual(host.storage.get(ownKey).tt1, [now - DAY, 1, 1, 0, 0, 10], "newer own mark preserved");
    assert.equal(host.storage.isSynced(ownKey), false, "ownKey not yet synced after fold");
    assert.notEqual(data[staleKey].v, null, "staleKey NOT cleared while ownKey is still dirty");

    // Repeating compactMarks while ownKey is still dirty, in-flight (busy), or signed out must fail closed
    assert.equal(watch.compactMarks("v1", now), false);
    assert.notEqual(data[staleKey].v, null);
    host._dirty.delete(ownKey);
    host._setSyncBusy(true);
    assert.equal(watch.compactMarks("v1", now), false, "in-flight sync blocks Phase 2 clear");
    assert.notEqual(data[staleKey].v, null);
    host._setSyncBusy(false);
    host._setSynced(false);
    assert.equal(watch.compactMarks("v1", now), false, "signed-out / unconfirmed account blocks Phase 2 clear");
    assert.notEqual(data[staleKey].v, null);

    // Once ownKey is durably synced (signed in, not busy, not dirty) -> Phase 2 clears staleKey at oldT + 1
    host._setSynced(true);
    assert.equal(watch.compactMarks("v1", now), true);
    assert.equal(data[staleKey].v, null, "staleKey cleared to null once ownKey is synced");
    assert.equal(data[staleKey].t, oldT + 1, "clear uses minimal revision oldT + 1");
    assert.notEqual(data[freshKey].v, null, "fresh (<60d) device untouched");
    assert.notEqual(data[otherViewerKey].v, null, "viewer v1_2 untouched");

    // Merged view still has tt1, tt2, tt3 identically
    const merged = watch.marks("v1");
    assert.deepEqual([...merged.keys()].sort(), ["tt1", "tt2", "tt3"]);

    // Verify against real Worker that an offline edit on staleKey at oldT + 5000 beats the oldT + 1 clear!
    const fx = await loadWorker();
    try {
      await fx.sync("u1", [{ k: staleKey, t: oldT, v: { tt2: [oldT, 1, 2, 0, 0, 12] } }]);
      const clearRes = await fx.sync("u1", [{ k: staleKey, t: data[staleKey].t, v: null }]);
      assert.equal(clearRes.status, 200);
      assert.equal(fx.db.dump().find((r) => r.k === staleKey).v, "null");

      const offlineEditT = oldT + 5000;
      const offlineRes = await fx.sync("u1", [{ k: staleKey, t: offlineEditT, v: { tt2: [oldT, 1, 2, 0, 0, 12], ttNew: [offlineEditT, 1, 1, 0, 0, 3] } }]);
      assert.equal(offlineRes.status, 200);
      const saved = JSON.parse(fx.db.dump().find((r) => r.k === staleKey).v);
      assert.ok(saved && saved.ttNew, "offline edit at oldT + 5000 strictly beat oldT + 1 clear");
    } finally {
      fx.restore();
    }
  });

  test("_boundMarks cap eviction never causes an infinite write/sync loop or clears uncovered stale marks", () => {
    const now = Date.now();
    const oldT = now - 70 * DAY;
    const ownKey = "watchMarks:v1_aaaaaaaaaa";
    const staleKey = "watchMarks:v1_bbbbbbbbbb";

    const host = createTestHost({ viewer: { id: "v1" }, device: "aaaaaaaaaa" });
    const watch = createWatch({ host });
    const data = host.storage.data();

    // Fill ownKey with CLEARED_MAX (300) cleared marks all newer than oldT
    const fullCleared = {};
    for (let i = 0; i < watch.CLEARED_MAX; i++) {
      fullCleared[`tt${1000000 + i}`] = [now - (i + 1) * 1000, 0, 0, 0, 0, 0];
    }
    const ownInitialT = now - DAY;
    data[ownKey] = { t: ownInitialT, v: fullCleared };
    host._store.set(ownKey, fullCleared);
    // Stale key has an older cleared mark that _boundMarks will drop
    data[staleKey] = { t: oldT, v: { ttOldCleared: [oldT, 0, 0, 0, 0, 0] } };
    host._store.set(staleKey, data[staleKey].v);

    assert.equal(watch.compactMarks("v1", now), false, "evicted mark causes no write and no clear");
    assert.equal(data[ownKey].t, ownInitialT, "ownKey timestamp untouched (no sync loop)");
    assert.equal(host._dirty.has(ownKey), false, "ownKey not dirtied");
    assert.notEqual(data[staleKey].v, null, "uncovered staleKey preserved (no mark loss)");
  });
});
