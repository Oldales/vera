// One thing sync can't take never holds up the rest (SyncEndpointSpec.lean 5-8, ViewerSyncSpec.lean 6): an API key this
// device can't open, an account cleared while the device was away, an account with no room left, a time from a clock that
// was ahead, and two devices' places. Two or three devices on the real Worker, or on one without its new answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runWithApiKeys, repoRoot } from "../repo.mjs";
import { syncEnv } from "../sync-env.mjs";

const source = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const pick = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return source.slice(a, b);
};
const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const DAY = 86400000;
const code = [
  pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
  pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
  pick("  const syncMerge = {", "  const cloudSync = {"),
  pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
  pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */"),
  pick("  const viewerProgress = {", "    // What the player and Stremio's own actions say"), "  };",
  "this.viewerProgress = viewerProgress; this.store = store; this.cloudSync = cloudSync; this.viewers = viewers; this.vault = veraVault; this.syncVault = veraSyncVault;",
].join("\n");

// live: the service as it answers a client that doesn't ask for `partial`, with no `reset` or `refused`
async function family({ live = false } = {}, run) {
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const db = d1(), env = syncEnv(db), realFetch = globalThis.fetch, realNow = Date.now, realStart = realNow();
  let passed = 0;
  Date.now = () => realNow() + passed;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), "https://api.strem.io/api/getUser");
    return Response.json({ result: { _id: "u1", email: "u1@example.com" } });
  };
  const post = async (init) => {
    const { partial, ...body } = JSON.parse(init.body);
    const r = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Stremio key-u1", Origin: "https://vera-web-cxg.pages.dev" },
      body: live ? JSON.stringify(body) : init.body,
    }), env);
    if (!live) return r;
    const { reset, refused, ...answer } = await r.json();
    return new Response(JSON.stringify(answer), { status: r.status, headers: r.headers });
  };
  const device = (data = {}) => {
    const local = new Map([["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })], ["dxbi.syncAccount", "u1"]]);
    const noop = () => {};
    const ctx = { offset: 0, alerts: [], sent: [], offline: false };
    class DeviceDate extends Date { static now() { return Date.now() + ctx.offset; } }
    Object.assign(ctx, {
      __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync", PLUGIN_KEY: "dxbi", settings: { profileSync: true },
      window: { location: { hash: "" }, StremioEnhancedAPI: { showAlert: (...a) => { ctx.alerts.push(a); return Promise.resolve(0); } } },
      localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
      viewerLibrary: { switched: noop, forget: noop, refresh: noop }, whoIsWatching: { el: null, render: noop }, hero: { reset: noop },
      restrict: { apply: noop, unlocked: false }, stats: { load: noop, flush: noop, last: 0 }, playback: { applied: null },
      sharedSettings: { apply: noop }, core: () => ({ getState: async () => null, dispatch: () => false }), VIEWER_COLOURS: ["#e50914", "#2f80ff"],
      fetch: async (_, init) => { if (ctx.offline) throw new TypeError("offline"); ctx.sent.push(JSON.parse(init.body)); return post(init); },
      AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error, Uint8Array, atob, btoa, TextEncoder, TextDecoder, crypto,
      Date: DeviceDate, performance: { now: () => Date.now() - realStart }, setTimeout: () => 0, clearTimeout: noop, log: noop, scheduleSync: noop, applyAccent: noop, local,
    });
    runWithApiKeys(code, ctx);
    ctx.window.StremioEnhancedAPI.saveSetting = undefined;
    for (const [k, v] of Object.entries(data)) ctx.store.data[k] = { t: Date.now() - 5000, v: plain(v) };
    // (each exchange a minute and more after the last, past what the service sends twice)
    ctx.sync = async (n = 1) => { for (let i = 0; i < n; i++) { passed += 70000; await ctx.cloudSync.run(); } };
    ctx.key = (f) => ctx.store.get("settings", {})[f]?.v;
    ctx.type = (f, v) => ctx.store.set("settings", { ...ctx.store.get("settings", {}), [f]: { v, at: Date.now() + ctx.offset } });
    return ctx;
  };
  const row = (k) => { const r = db.dump().find((x) => x.k === k); return r && { t: r.t, v: JSON.parse(r.v) }; };
  try {
    await run({ device, row, db, wait: (ms) => { passed += ms; }, cron: () => worker.scheduled({ scheduledTime: Date.now() }, env) });
  } finally { globalThis.fetch = realFetch; Date.now = realNow; }
}
const people = (kids) => ({ list: [{ id: "main", name: "Me" }, { id: "k", name: "Sam", ...(kids ? { kids } : {}) }], current: "main" });
const setKids = (d, age) => { const v = plain(d.store.get("viewers")); v.list.find((x) => x.id === "k").kids = age; d.store.set("viewers", v); };
const kidsOf = (v) => v?.list.find((x) => x.id === "k")?.kids || 0;
const keys = (o) => Object.fromEntries(Object.entries({ tmdbKey: "", mdblistKey: "", tvdbKey: "", ...o }).map(([k, v]) => [k, { v, at: v ? 5 : 0 }]));

test("an account's encrypted API keys never hold up a device without the recovery key, and arrive once it is entered", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: { ...keys({ tmdbKey: "REAL" }), forYou: { v: true, at: 1 } } });
  await a.sync(2);
  const b = device({ settings: { ...keys({ tmdbKey: "B-OWN" }), forYou: { v: true, at: 1 } } });
  await b.sync(2);
  const key = a.vault.generate();
  a.type("tmdbKey", "REAL-2");
  assert.equal((await a.syncVault("save", key, "u1")).saved, true);
  setKids(a, 7);
  a.type("forYou", false);
  await a.sync();
  await b.sync();
  assert.equal(kidsOf(b.store.get("viewers")), 7, "the kids age arrives");
  assert.equal(b.key("forYou"), false, "and so do the other settings");
  assert.equal(b.key("tmdbKey"), "B-OWN", "this device's own key stays");
  assert.match(b.cloudSync.vaultError, /recovery key/);
  const sealed = row("settings").v.tmdbKey;
  b.type("tmdbKey", "B-NEWER");
  await b.sync(2);
  assert.deepEqual(row("settings").v.tmdbKey, sealed, "never sent over the encrypted one");
  assert.match(b.cloudSync.vaultError, /recovery key/, "still said, after other exchanges");
  const fresh = device();
  await fresh.sync(3); // (its cursor has long moved past the keys)
  assert.equal(kidsOf(fresh.store.get("viewers")), 7, "a new device gets the profiles");
  assert.equal((await fresh.syncVault("save", key, "u1")).saved, true);
  assert.equal(fresh.key("tmdbKey"), "REAL-2", "and the key, once it can open it");
  assert.equal(fresh.cloudSync.vaultError, "");
}));

test("API keys never typed are not sealed and sent; one taken out is", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: { ...keys(), forYou: { v: true, at: 1 } } });
  await a.sync(2);
  assert.equal((await a.syncVault("save", a.vault.generate(), "u1")).saved, true);
  assert.deepEqual(Object.keys(row("settings").v), ["forYou"]);
  const b = device();
  await b.sync(2);
  assert.equal(b.cloudSync.vaultError, "", "nothing to enter a key for");
  const key = a.vault.current("u1");
  a.type("tmdbKey", "REAL");
  await a.sync();
  assert.equal((await b.syncVault("save", key, "u1")).saved, true);
  assert.equal(b.key("tmdbKey"), "REAL");
  a.type("tmdbKey", "");
  await a.sync();
  await b.sync(2);
  assert.equal(b.key("tmdbKey"), "", "taken out here, gone there");
  assert.equal(b.cloudSync.dirty.size, 0);
}));

test("an account where an older Vera sealed only empty keys, its recovery key lost: another key is refused, starting over works", () => family({}, async ({ device, row, db }) => {
  const a = device({ viewers: people(), settings: { forYou: { v: true, at: 1 } } });
  await a.sync(2);
  const lost = a.vault.generate();
  a.local.set("vera.syncRecovery:u1", lost);
  const [sealed] = await a.vault.encode("u1", [{ k: "settings", v: { tmdbKey: { v: "", at: 9 }, mdblistKey: { v: "", at: 0 } } }]);
  await db.prepare("UPDATE entries SET v = ?, t = t + 1, s = ? WHERE k = 'settings'").bind(JSON.stringify({ ...row("settings").v, ...sealed.v }), Date.now()).run();
  const b = device({ settings: keys({ tmdbKey: "B-TMDB" }) });
  await b.sync(2);
  assert.equal(b.cloudSync.vaultError, "", "nothing to ask a key for");
  const other = await b.syncVault("save", b.vault.generate(), "u1");
  assert.ok(other.error && other.wrongKey, "it could be another device's key they were sealed with");
  assert.equal(b.vault.current("u1"), "");
  const saved = await b.syncVault("startOver", "", "u1");
  assert.equal(saved.saved, true, saved.error);
  const c = device();
  await c.sync(2);
  assert.equal((await c.syncVault("save", b.vault.current("u1"), "u1")).saved, true);
  assert.equal(c.key("tmdbKey"), "B-TMDB");
}));

test("a lost recovery key: start over replaces the account's keys, and every device can join again", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: keys({ tmdbKey: "A-TMDB", tvdbKey: "ONLY-A" }) });
  await a.sync(2);
  const old = a.vault.generate();
  assert.equal((await a.syncVault("save", old, "u1")).saved, true);
  const b = device({ settings: keys({ tmdbKey: "B-TMDB" }) });
  await b.sync(2);
  const wrong = await b.syncVault("save", b.vault.generate(), "u1");
  assert.ok(wrong.error && wrong.wrongKey, "another key alone is still refused");
  b.offline = true;
  assert.ok((await b.syncVault("startOver", "", "u1")).error);
  assert.equal(b.vault.current("u1"), "", "no answer: nothing changes");
  b.offline = false;
  const done = await b.syncVault("startOver", "", "u1");
  assert.equal(done.saved, true, done.error);
  assert.equal(done.key.length, 43);
  assert.equal(b.cloudSync.vaultError, "");
  assert.ok(!JSON.stringify(row("settings")).includes("B-TMDB"));
  setKids(b, 7);
  await b.sync();
  await a.sync(2);
  assert.equal(kidsOf(a.store.get("viewers")), 7, "the device with the old key still syncs");
  assert.match(a.cloudSync.vaultError, /start over/);
  assert.equal(a.key("tvdbKey"), "ONLY-A");
  assert.equal((await a.syncVault("save", done.key, "u1")).saved, true);
  await a.sync();
  await b.sync(2);
  assert.equal(a.key("tmdbKey"), "B-TMDB");
  assert.equal(b.key("tvdbKey"), "ONLY-A", "a key only the other device still had isn't lost");
}));

test("a key that comes unencrypted is left out on its own", () => family({}, async ({ device, row, db }) => {
  const a = device({ viewers: people(), settings: { ...keys({ tmdbKey: "REAL" }), forYou: { v: true, at: 1 } } });
  await a.sync(2);
  await a.syncVault("save", a.vault.generate(), "u1");
  const v = { ...row("settings").v, mdblistKey: { v: "INJECTED", at: Date.now() + 1000 }, forYou: { v: false, at: Date.now() } };
  const t = row("settings").t + 1;
  await db.prepare("DELETE FROM entries WHERE k = 'settings'").run();
  await db.prepare("INSERT INTO entries(account, k, t, v, s) VALUES ('u1', 'settings', ?, ?, ?)").bind(t, JSON.stringify(v), Date.now() + 70000).run();
  await a.sync();
  assert.notEqual(a.key("mdblistKey"), "INJECTED");
  assert.equal(a.key("forYou"), false);
  assert.match(a.cloudSync.vaultError, /isn't encrypted/);
}));

test("back after the account was cleared: each device sends all it has again and loses nothing", () => family({}, async ({ device, row, wait, cron, db }) => {
  const a = device({ viewers: people(7), "hidden:k": [{ key: "movie:tt1" }], kidsAllow: ["movie:tt2"], "statsShare:main_aaaaaaaaaa": { v: 1, at: 1, days: { "2026-01-01": 60 } } });
  await a.sync(3);
  const b = device({ "statsShare:main_bbbbbbbbbb": { v: 1, at: 1, days: { "2026-01-02": 60 } } });
  await b.sync(3);
  await a.sync();
  const all = db.dump().map((r) => r.k).sort();
  assert.equal(all.length, 5);
  wait(130 * DAY);
  await cron();
  assert.equal(db.dump().length, 0, "cleared");
  await a.sync(2);
  assert.equal(kidsOf(a.store.get("viewers")), 7);
  await b.sync(2);
  assert.deepEqual(db.dump().map((r) => r.k).sort(), all, "the second one back sends its own too");
  assert.equal(kidsOf(row("viewers").v), 7);
  await a.sync(2);
  await b.sync();
  const before = a.sent.length;
  await a.sync();
  assert.deepEqual(a.sent.slice(before).map((x) => x.entries.length), [0], "settled");
}));

test("a new account, and a device that was only away, are not taken for a cleared one", () => family({}, async ({ device, wait }) => {
  const a = device({ viewers: people(), kidsAllow: ["movie:tt2"] });
  await a.sync(4);
  assert.deepEqual(a.sent.map((x) => x.entries.length), [0, 2, 0, 0]);
  const b = device();
  await b.sync(2);
  wait(100 * DAY);
  await a.sync(); // (keeps the account in use)
  const before = b.sent.length;
  await b.sync(2);
  assert.deepEqual(b.sent.slice(before).map((x) => x.entries.length), [0, 0]);
}));

for (const live of [false, true]) test(`a full account still takes viewers, kids titles and hidden titles, and says so (${live ? "the service as it is now" : "answers key by key"})`, () => family({ live }, async ({ device, row, db }) => {
  const a = device({ viewers: people() });
  await a.sync(3);
  for (let i = 0; i < 30; i++) a.store.set(`statsShare:main_dev${String(i).padStart(7, "0")}`, { v: 1, x: "a".repeat(39900) });
  await a.sync(live ? 25 : 2);
  a.cloudSync.retryAt = 0;
  setKids(a, 7);
  a.store.set("kidsAllow", ["movie:tt9"]);
  a.store.set("hidden:k", [{ key: "movie:tt1" }]);
  a.store.set("forYou:main", { x: "a".repeat(39000) });
  await a.sync(live ? 3 : 1);
  assert.equal(kidsOf(row("viewers").v), 7);
  assert.deepEqual(row("kidsAllow").v, ["movie:tt9"]);
  assert.equal(row("hidden:k").v.length, 1);
  assert.ok(db.dump().length > 20, "the copies that fit went");
  assert.ok(!row("forYou:main"), "what grows waits");
  assert.equal(a.alerts.length, 1, "said once");
  assert.match(a.alerts[0][2], /sync space is full/);
  assert.doesNotMatch(a.alerts[0][2], /quota|bytes|entries|server|413/i);
  const waiting = [...a.cloudSync.noRoom];
  assert.ok(waiting.length && waiting.every((k) => a.cloudSync.dirty.has(k)), "kept here, still queued");
  // room again: what a removed viewer leaves goes out, then the rest gets in
  for (let i = 0; i < 30; i++) if (i % 2) a.store.set(`statsShare:main_dev${String(i).padStart(7, "0")}`, null);
  await a.sync(live ? 12 : 3);
  assert.equal(a.cloudSync.noRoom.size, 0);
  assert.equal(a.cloudSync.fullMessage(), "");
  assert.ok(row("forYou:main"));
}));

test("released apps: a request that doesn't fit is still refused whole, so nothing is taken for saved", () => family({}, async ({ device, db }) => {
  const a = device({ viewers: people() });
  await a.sync(3);
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const entries = Array.from({ length: 12 }, (_, i) => ({ k: `forYou:p${i}`, t: Date.now(), v: "x".repeat(95 * 1024) }));
  const r = await worker.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { Authorization: "Stremio key-u1" }, body: JSON.stringify({ protocol: 2, since: 0, entries }) }), syncEnv(db));
  assert.equal(r.status, 413);
  assert.equal(db.dump().length, 1);
}));

test("changes made while the clock was ahead sync once it is right, and later changes elsewhere still win", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: { forYou: { v: true, at: 1 }, ratings: { v: true, at: 1 } }, "homeLayout:main": { order: ["old"] } });
  await a.sync(3);
  const b = device();
  await b.sync(2);
  a.offset = 400 * DAY;
  setKids(a, 7);
  a.type("forYou", false);
  a.store.set("homeLayout:main", { order: ["a"] });
  a.store.set("progress:main", { tt1: { v: "tt1", t: 5, d: 10, at: Date.now() + a.offset } });
  a.store.set("cwDismissed:main", { tt3: Date.now() + a.offset });
  await a.sync();
  assert.equal(kidsOf(row("viewers").v), 0, "refused while it is ahead");
  a.offset = 0;
  a.cloudSync.retryAt = 0;
  await a.sync(2);
  assert.equal(kidsOf(row("viewers").v), 7);
  for (const k of ["viewers", "settings", "progress:main", "cwDismissed:main", "homeLayout:main"]) assert.ok(row(k).t <= Date.now(), k);
  assert.ok(row("settings").v.forYou.at <= Date.now() && row("progress:main").v.tt1.at <= Date.now() && row("cwDismissed:main").v.tt3 <= Date.now());
  assert.ok(a.store.data.viewers.t <= Date.now(), "saved here as sent");
  await b.sync();
  assert.equal(b.key("forYou"), false);
  b.type("forYou", true);
  b.store.set("homeLayout:main", { order: ["b"] });
  b.store.set("progress:main", { ...b.store.get("progress:main"), tt1: { v: "tt1", t: 9, d: 10, at: Date.now() } });
  await b.sync();
  await a.sync(2);
  assert.equal(a.key("forYou"), true, "the later change wins on the device whose clock was ahead");
  assert.deepEqual(plain(a.store.get("homeLayout:main")), { order: ["b"] });
  assert.equal(a.store.get("progress:main").tt1.t, 9);
}));

test("a device that waited to sync adds its places and dismissed rows to the account's, not over them", () => family({}, async ({ device, row }) => {
  const tv = device({ viewers: people() }), phone = device();
  await tv.sync(3);
  await phone.sync(2);
  tv.store.set("progress:main", { tt1: { v: "tt1", t: 100, d: 500, at: Date.now() } });
  tv.store.set("cwDismissed:main", { tt8: Date.now() });
  await tv.sync();
  phone.store.set("progress:main", { tt2: { v: "tt2", t: 5, d: 500, at: Date.now() } });
  phone.store.set("cwDismissed:main", { tt9: Date.now() });
  await phone.sync(2);
  assert.deepEqual(Object.keys(row("progress:main").v).sort(), ["tt1", "tt2"]);
  assert.deepEqual(Object.keys(row("cwDismissed:main").v).sort(), ["tt8", "tt9"]);
  await tv.sync(2);
  assert.deepEqual(Object.keys(tv.store.get("progress:main")).sort(), ["tt1", "tt2"]);
  assert.equal(phone.store.data["progress:main"].base.v, null, "the base keeps no second copy");
  const [a, b] = [tv.sent.length, phone.sent.length];
  await tv.sync(); await phone.sync();
  assert.deepEqual([...tv.sent.slice(a), ...phone.sent.slice(b)].map((x) => x.entries.length), [0, 0], "settled");
  // one device alone: one exchange a change, as before
  phone.store.set("progress:main", { ...phone.store.get("progress:main"), tt2: { v: "tt2", t: 50, d: 500, at: Date.now() } });
  await phone.sync();
  assert.equal(row("progress:main").v.tt2.t, 50);
  assert.equal(phone.cloudSync.dirty.size, 0);
}));

test("started over elsewhere with nothing saved there: the device with the old key says so and stops sending", () => family({}, async ({ device }) => {
  const a = device({ viewers: people(), settings: { ...keys({ tmdbKey: "K1", mdblistKey: "K2" }), forYou: { v: true, at: 1 } } });
  await a.sync(2);
  assert.equal((await a.syncVault("save", a.vault.generate(), "u1")).saved, true);
  await a.sync(2);
  const b = device();
  await b.sync(3);
  const done = await b.syncVault("startOver", "", "u1");
  assert.equal(done.saved, true, done.error);
  await b.sync(2);
  await a.sync(2);
  const before = a.sent.length;
  await a.sync(4);
  assert.deepEqual(a.sent.slice(before).map((x) => x.entries.length), [0, 0, 0, 0], "settled");
  assert.match(a.cloudSync.vaultError, /start over/);
  assert.equal(a.key("tmdbKey"), "K1");
  a.type("tmdbKey", "K1-NEW");
  await a.sync(2);
  await b.sync();
  assert.equal(b.cloudSync.vaultError, "", "nothing under the old key reaches the others");
  assert.equal((await a.syncVault("save", done.key, "u1")).saved, true);
  await a.sync();
  await b.sync(2);
  assert.equal(a.cloudSync.vaultError, "");
  assert.equal(b.key("tmdbKey"), "K1-NEW");
  assert.equal(b.key("mdblistKey"), "K2");
}));

test("starting over takes the place of an older Vera's empty ones, so an API key typed later still syncs", () => family({}, async ({ device, row, db }) => {
  const a = device({ viewers: people(), settings: { forYou: { v: true, at: 1 } } });
  await a.sync(2);
  a.local.set("vera.syncRecovery:u1", a.vault.generate());
  const [sealed] = await a.vault.encode("u1", [{ k: "settings", v: { tmdbKey: { v: "", at: 9 }, mdblistKey: { v: "", at: 0 } } }]);
  await db.prepare("UPDATE entries SET v = ?, t = t + 1, s = ? WHERE k = 'settings'").bind(JSON.stringify({ ...row("settings").v, ...sealed.v }), Date.now()).run();
  const b = device();
  await b.sync(2);
  assert.equal((await b.syncVault("startOver", "", "u1")).saved, true);
  await b.sync(3);
  assert.equal(b.cloudSync.vaultError, "");
  b.type("mdblistKey", "TYPED");
  await b.sync(2);
  assert.equal(b.cloudSync.vaultError, "");
  const c = device();
  await c.sync(2);
  assert.equal((await c.syncVault("save", b.vault.current("u1"), "u1")).saved, true);
  assert.equal(c.key("mdblistKey"), "TYPED");
}));

test("a device with a slow clock takes nothing of the account's for ahead, and its changes go up", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: { forYou: { v: true, at: 1 } } });
  await a.sync(2);
  const seen = Date.now();
  a.store.set("homeLayout:main", { order: ["a"] });
  a.type("forYou", false);
  a.store.set("cwDismissed:main", { tt1: seen });
  await a.sync(2);
  const b = device();
  await b.sync(3);
  for (const again of [false, true]) {
    b.offset = -3 * DAY;
    b.cloudSync.retryAt = 0;
    if (again) b.cloudSync.clock = null; // (as after a restart: only the last answer's time is known)
    await b.sync();
    assert.equal(b.store.get("cwDismissed:main").tt1, seen, "a dismissed row keeps its time");
    b.store.set("homeLayout:main", { order: ["b", again] });
    const s = b.store.get("settings");
    b.store.set("settings", { ...s, forYou: { v: !again, at: Math.max(Date.now() + b.offset, s.forYou.at + 1) } });
    await b.sync(2);
    assert.deepEqual(row("homeLayout:main").v, { order: ["b", again] });
    assert.equal(row("settings").v.forYou.v, !again);
    assert.equal(b.key("forYou"), !again);
  }
}));

test("a device whose clock stays days ahead still syncs, on the service's time", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: { forYou: { v: true, at: 1 } } });
  await a.sync(3);
  const b = device();
  await b.sync(2);
  a.offset = 3 * DAY;
  a.cloudSync.retryAt = 0;
  setKids(a, 7);
  a.type("forYou", false);
  await a.sync(3);
  assert.equal(kidsOf(row("viewers").v), 7);
  assert.ok(row("viewers").t <= Date.now() && row("settings").v.forYou.at <= Date.now());
  setKids(a, 12);
  await a.sync();
  assert.equal(kidsOf(row("viewers").v), 12, "and at once from then on");
  await b.sync();
  b.type("forYou", true);
  await b.sync();
  await a.sync(2);
  assert.equal(a.key("forYou"), true, "a later change elsewhere wins");
  const before = a.sent.length;
  await a.sync(2);
  assert.deepEqual(a.sent.slice(before).map((x) => x.entries.length), [0, 0], "settled");
}));

test("back after the account was cleared, second to a device with an older list: nothing hidden comes back", () => family({}, async ({ device, row, wait, cron, db }) => {
  const a = device({ viewers: people(), "hidden:main": [{ key: "movie:x" }] });
  await a.sync(3);
  const b = device();
  await b.sync(3);
  a.store.set("hidden:main", [{ key: "movie:x" }, { key: "movie:y" }]);
  await a.sync(2);
  wait(130 * DAY);
  await cron();
  assert.equal(db.dump().length, 0);
  b.store.set("hidden:main", [{ key: "movie:x" }, { key: "movie:z" }]);
  await b.sync(2);
  await a.sync(2);
  await b.sync();
  const hidden = (v) => plain(v).map((x) => x.key).sort();
  assert.deepEqual(hidden(a.store.get("hidden:main")), ["movie:x", "movie:y", "movie:z"]);
  assert.deepEqual(hidden(row("hidden:main").v), ["movie:x", "movie:y", "movie:z"]);
  assert.deepEqual(hidden(b.store.get("hidden:main")), ["movie:x", "movie:y", "movie:z"]);
}));

test("an API key taken out stays out: a device that joins later with an old copy doesn't bring it back", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people(), settings: keys({ tmdbKey: "OLD", tvdbKey: "TVDB" }) });
  await a.sync(2);
  const key = a.vault.generate();
  assert.equal((await a.syncVault("save", key, "u1")).saved, true);
  const b = device({ settings: keys({ tmdbKey: "OLD" }) });
  await b.sync(2);
  a.type("tmdbKey", "");
  await a.sync();
  const saved = await b.syncVault("save", key, "u1");
  assert.equal(saved.saved, true, saved.error);
  assert.equal(b.key("tmdbKey"), "");
  assert.equal(b.key("tvdbKey"), "TVDB");
  await a.sync(2);
  assert.equal(a.key("tmdbKey"), "", "and not back where it was taken out");
  // the recovery key is lost after that: still taken out, for a device that was away all along
  const c = device({ settings: keys({ tmdbKey: "OLD", mdblistKey: "ONLY-C" }) });
  const done = await a.syncVault("startOver", "", "u1");
  assert.equal(done.saved, true, done.error);
  assert.equal((await c.syncVault("save", done.key, "u1")).saved, true);
  await c.sync(2);
  await a.sync(2);
  assert.equal(c.key("tmdbKey"), "");
  assert.equal(a.key("tmdbKey"), "");
  assert.equal(a.key("mdblistKey"), "ONLY-C");
  assert.equal(c.cloudSync.dirty.size + a.cloudSync.dirty.size, 0);
}));

test("two recovery keys in use at once: either one is let in, and nothing of the other's is lost", async () => {
  for (const side of ["new key on the old device", "old key on the new one"]) await family({}, async ({ device }) => {
    const a = device({ viewers: people(), settings: keys({ tmdbKey: "A-TMDB" }) });
    await a.sync(2);
    const old = a.vault.generate();
    assert.equal((await a.syncVault("save", old, "u1")).saved, true);
    const b = device({ settings: keys({ tmdbKey: "B-TMDB" }) });
    await b.sync(2);
    const done = await b.syncVault("startOver", "", "u1");
    a.type("mdblistKey", "TYPED"); // (the account has none of it, so it goes up under the old key)
    await a.sync(2);
    await b.sync(2);
    assert.match(b.cloudSync.vaultError, /start over/);
    const third = b.vault.generate();
    assert.ok((await a.syncVault("save", third, "u1")).wrongKey, side);
    const [here, there, key] = side.startsWith("new") ? [a, b, done.key] : [b, a, old];
    const saved = await here.syncVault("save", key, "u1");
    assert.equal(saved.saved, true, `${side}: ${saved.error}`);
    await there.sync(2);
    for (const d of [a, b]) {
      assert.equal(d.cloudSync.vaultError, "", side);
      assert.deepEqual([d.key("tmdbKey"), d.key("mdblistKey")], ["B-TMDB", "TYPED"], side);
      assert.equal(d.cloudSync.dirty.size, 0, side);
    }
    const c = device();
    await c.sync(2);
    assert.equal((await c.syncVault("save", key, "u1")).saved, true, side);
    assert.deepEqual([c.key("tmdbKey"), c.key("mdblistKey")], ["B-TMDB", "TYPED"], side);
  });
});

test("starting over works on a device whose clock is days off, also before it knows the time", async () => {
  for (const days of [3, -3]) for (const known of [true, false]) await family({}, async ({ device, row }) => {
    const label = `${days} days, ${known ? "synced" : "just opened"}`;
    const a = device({ viewers: people(), settings: keys({ tmdbKey: "A", tvdbKey: "ONLY-A" }) });
    await a.sync(2);
    assert.equal((await a.syncVault("save", a.vault.generate(), "u1")).saved, true);
    const b = device({ settings: keys({ tmdbKey: "B" }) });
    b.offset = days * DAY;
    if (known) await b.sync(3);
    const done = await b.syncVault("startOver", "", "u1");
    assert.equal(done.saved, true, `${label}: ${done.error}`);
    const at = row("settings").v.tmdbKey.at;
    assert.ok(Math.abs(at - Date.now()) < DAY / 24, `${label}: on the service's time`);
    assert.equal((await a.syncVault("save", done.key, "u1")).saved, true);
    await b.sync(2);
    assert.deepEqual([a.key("tmdbKey"), b.key("tvdbKey")], ["B", "ONLY-A"], label);
  });
});

test("a place saved on a device with a slow clock isn't lost to the one it was watched on from", () => family({}, async ({ device, row }) => {
  const a = device({ viewers: people() });
  await a.sync(2);
  const play = async (d, time) => {
    d.viewerProgress.playing = { id: "tt1", video: "tt1:1:2", viewer: "main" };
    d.viewerProgress.last = { time, duration: 100000 };
    d.viewerProgress.save(true);
    await d.sync();
  };
  await play(a, 1000);
  const b = device();
  b.offset = -3 * DAY;
  await b.sync(3);
  await play(b, 5000);
  assert.equal(row("progress:main").v.tt1.t, 5000);
  await a.sync();
  assert.equal(a.viewerProgress.get("tt1").t, 5000);
  await play(a, 9000);
  await b.sync();
  assert.equal(b.viewerProgress.get("tt1").t, 9000, "and a later one elsewhere still wins");
  // no answer yet since the app was opened, and no last one either
  b.cloudSync.clock = null;
  b.cloudSync.seenNow = 0;
  b.local.delete("vera.syncSince:u1");
  b.viewerProgress.last = { time: 9500, duration: 100000 };
  b.viewerProgress.save(true);
  assert.ok(b.viewerProgress.get("tt1").at > a.viewerProgress.get("tt1").at);
}));

test("back after the account was cleared: a kids title taken back on another device stays taken back", async () => {
  // later: this device was changed too while it was away, so its list goes up with the exchange that finds the account cleared
  for (const later of [false, true]) await family({}, async ({ device, row, wait, cron, db }) => {
    const a = device({ viewers: people(7), kidsAllow: ["movie:tt1", "movie:tt2"] });
    await a.sync(3);
    const b = device();
    await b.sync(3);
    b.offline = true;
    b.store.set("kidsAllow", ["movie:tt1"]);
    await b.sync();
    b.offline = false;
    wait(60000);
    a.store.set("kidsAllow", ["movie:tt1", "movie:tt2", "movie:tt3"]);
    await a.sync(2);
    wait(130 * DAY);
    await cron();
    assert.equal(db.dump().length, 0);
    b.cloudSync.retryAt = 0;
    b.cloudSync.dirty.add("kidsAllow");
    await b.sync(2);
    if (later) a.store.set("kidsAllow", ["movie:tt1", "movie:tt2", "movie:tt3", "movie:tt4"]);
    await a.sync(3);
    await b.sync(2);
    const want = later ? ["movie:tt1", "movie:tt4"] : ["movie:tt1"];
    for (const [who, v] of [["a", a.store.get("kidsAllow")], ["the account", row("kidsAllow").v], ["b", b.store.get("kidsAllow")]]) assert.deepEqual(plain(v), want, `${who}, ${later}`);
  });
});

test("a change the service keeps refusing is tried less and less often, though asking for the time works", () => family({}, async ({ device }) => {
  const a = device({ viewers: people() });
  await a.sync(3);
  const post = a.fetch;
  a.fetch = async (url, init) => (JSON.parse(init.body).entries.length ? Response.json({ error: "Invalid sync revision." }, { status: 400 }) : post(url, init));
  setKids(a, 7);
  const waits = [];
  for (let i = 0; i < 12; i++) {
    a.cloudSync.retryAt = 0;
    await a.sync();
    if (a.cloudSync.retryAt) waits.push(Math.round((a.cloudSync.retryAt - Date.now()) / 60000));
  }
  assert.deepEqual(waits, [1, 5, 15, 15]);
}));

test("something sealed with a recovery key that is lost: saving the other one says so, and offers to start over", () => family({}, async ({ device }) => {
  const a = device({ viewers: people(), settings: keys({ tmdbKey: "A-TMDB" }) });
  await a.sync(2);
  assert.equal((await a.syncVault("save", a.vault.generate(), "u1")).saved, true);
  const b = device({ settings: keys({ tmdbKey: "B-TMDB" }) });
  await b.sync(2);
  const done = await b.syncVault("startOver", "", "u1");
  a.type("mdblistKey", "TYPED"); // (sealed with the old key, and that device is never seen again)
  await a.sync(2);
  await b.sync(2);
  for (const d of [b, device()]) {
    const saved = await d.syncVault("save", done.key, "u1");
    assert.match(saved.error, /start over/);
    assert.equal(saved.wrongKey, true);
    assert.equal(d.key("tmdbKey"), "B-TMDB", "what it opens arrives all the same");
  }
  assert.equal((await b.syncVault("startOver", "", "u1")).saved, true);
  assert.equal(b.cloudSync.vaultError, "");
}));

test("a clock set right while Vera is open: a place saved before the next exchange isn't dated ahead", () => family({}, async ({ device, wait }) => {
  const a = device({ viewers: people() });
  for (const days of [-7, 7]) {
    a.offset = days * DAY;
    await a.sync(3);
    wait(30000);
    const save = (time) => {
      a.viewerProgress.playing = { id: `tt${days}`, video: "v", viewer: "main" };
      a.viewerProgress.last = { time, duration: 100000 };
      a.viewerProgress.save(true);
      return a.viewerProgress.get(`tt${days}`).at - Date.now();
    };
    assert.ok(Math.abs(save(1000)) < 1000, `${days}: the service's time while the clock is off`);
    a.offset = 0;
    assert.ok(Math.abs(save(2000)) < 1000, `${days}: and this device's own once it is right`);
    await a.sync();
    a.cloudSync.retryAt = 0;
  }
}));

test("moved to another server: a kids title taken back on a device already there stays taken back", () => family({}, async ({ device, row, db }) => {
  const a = device({ viewers: people(7), kidsAllow: ["movie:tt1", "movie:tt2"] });
  await a.sync(3);
  const b = device();
  await b.sync(3);
  for (const r of db.dump()) await db.prepare("DELETE FROM entries WHERE k = ?").bind(r.k).run(); // (the new server has nothing)
  b.cloudSync.setEndpoint("https://other.example/sync");
  await b.sync(2);
  b.store.set("kidsAllow", ["movie:tt1"]);
  await b.sync();
  a.cloudSync.setEndpoint("https://other.example/sync");
  a.store.set("kidsAllow", ["movie:tt1", "movie:tt2", "movie:tt3"]); // (let through here since)
  await a.sync(3);
  await b.sync(2);
  for (const v of [a.store.get("kidsAllow"), row("kidsAllow").v, b.store.get("kidsAllow")]) assert.deepEqual(plain(v), ["movie:tt1", "movie:tt3"]);
}));
