// When a device talks to the sync service, and how (vera/proofs/SyncPaceSpec.lean): one-device accounts ask once a day,
// what playing makes waits for the pause, packed values, the session in the body, shared setups inside the sync's answer.
// Whole devices from the built plugin on the real Worker, on one clock the test moves.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot, runWithApiKeys } from "../repo.mjs";
import { syncEnv } from "../sync-env.mjs";
import { syncPace } from "../../sync/pace.js";
import { syncPack } from "../../sync/pack.js";

const pluginFile = process.env.VERA_PACE_PLUGIN || resolve(repoRoot, "dxbi.plugin.js");
const source = readFileSync(pluginFile, "utf8").replace(/\r\n/g, "\n");
const pick = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return source.slice(a, b);
};
const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const code = [
  pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
  pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
  pick("  const syncMerge = {", "  const cloudSync = {"),
  pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
  pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */"),
  pick("  const viewerProgress = {", "    // What the player and Stremio's own actions say"), "  };",
  pick("  const veraShare = {", "/* VERA:END vera/sync/share.js */"),
  "this.store = store; this.cloudSync = cloudSync; this.syncMerge = syncMerge; this.viewers = viewers; this.veraShare = veraShare; this.workerTransport = workerTransport; this.sharedSettings = sharedSettings;",
].join("\n");

const turns = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const ENDPOINT = "https://sync.example.test/sync";

// older: the service as it was before api 3 (no session in the body, no packed values)
async function world(run, { older = false, env: extra = {} } = {}) {
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const db = d1(), env = syncEnv(db, extra), realFetch = globalThis.fetch, realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://api.strem.io/api/getUser");
    const id = /^key-(u\d)$/.exec(JSON.parse(init.body).authKey)?.[1];
    return Response.json(id ? { result: { _id: id, email: id + "@example.com" } } : { error: "invalid" });
  };
  const service = { older, worker };
  const post = async (url, init) => {
    if (service.older && !init.headers.Authorization) return Response.json({ error: "Sign in to Stremio to sync profiles." }, { status: 401 });
    const r = await worker.fetch(new Request(url, { method: "POST", headers: { ...init.headers, Origin: "https://web.stremio.com" }, body: init.body }), env);
    if (!service.older || !r.ok || !url.endsWith("/sync")) return r;
    const { api, log, share, ...answer } = await r.json();
    return new Response(JSON.stringify(answer), { status: r.status, headers: r.headers });
  };
  const devices = [];
  const device = ({ account = "u1", data = {}, packs = true, local = new Map() } = {}) => {
    if (!local.has("profile")) local.set("profile", JSON.stringify({ auth: { key: "key-" + account, user: { _id: account } } })).set("dxbi.syncAccount", account);
    const noop = () => {};
    const timers = new Map(), events = {};
    let nextTimer = 1;
    const later = (fn, ms, every) => { timers.set(nextTimer, { at: now + Math.max(0, ms || 0), fn, every }); return nextTimer++; };
    const ctx = { requests: [], offline: false, saved: null, document: { hidden: false, addEventListener: (n, f) => { events[n] = f; }, removeEventListener: noop } };
    class Clock extends Date { static now() { return now; } }
    Object.assign(ctx, {
      __VERA_SYNC_ENDPOINT__: ENDPOINT, PLUGIN_KEY: "dxbi", settings: { profileSync: true, veraBorrowedKey: "" },
      navigator: { userAgent: "test" }, API: null, persistSettings: noop, homeLayout: { data: () => ({ order: [], hidden: [], names: {} }) },
      window: { location: { hash: "" }, addEventListener: (n, f) => { events[n] = f; }, removeEventListener: noop, StremioEnhancedAPI: { showAlert: async () => 0 } },
      localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
      viewerLibrary: { switched: noop, forget: noop, refresh: noop }, whoIsWatching: { el: null, render: noop }, hero: { reset: noop },
      restrict: { apply: noop, unlocked: false, kidsAge: () => 0 }, stats: { load: noop, flush: noop, last: 0 }, playback: { applied: null },
      sharedSettings: { apply: noop, loaded: true, keys: () => [], generation: 0 }, core: () => ({ getState: async () => null, dispatch: () => false }), VIEWER_COLOURS: ["#e50914", "#2f80ff"],
      fetch: async (url, init) => {
        if (ctx.offline) throw new TypeError("offline");
        const body = JSON.parse(init.body);
        const r = await post(url, init);
        ctx.requests.push({ at: now, path: new URL(url).pathname, header: !!init.headers.Authorization, type: init.headers["Content-Type"], keepalive: !!init.keepalive, body, status: r.status });
        return r;
      },
      AbortSignal, Response, Blob, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error, Uint8Array, atob, btoa, TextEncoder, TextDecoder, crypto,
      ...(packs ? { CompressionStream, DecompressionStream } : {}),
      Date: Clock, performance: { now: () => now }, log: process.env.PACE_LOG ? console.log : noop, scheduleSync: noop, applyAccent: noop, local,
      setTimeout: (fn, ms) => later(fn, ms), clearTimeout: (id) => timers.delete(id),
      setInterval: (fn, ms) => later(fn, ms, ms), clearInterval: (id) => timers.delete(id),
    });
    runWithApiKeys(code, ctx);
    ctx.sharedSettings.loaded = true;
    ctx.window.StremioEnhancedAPI.saveSetting = undefined;
    for (const [k, v] of Object.entries(data)) ctx.store.data[k] = { t: now - 5000, v: plain(v) };
    ctx.timers = timers;
    ctx.syncs = (from = 0) => ctx.requests.filter((r) => r.path === "/sync" && r.at >= from).length;
    ctx.hide = () => { ctx.document.hidden = true; events.visibilitychange(); };
    ctx.show = () => { ctx.document.hidden = false; events.visibilitychange(); };
    ctx.player = (action, args) => ctx.cloudSync.observe({ action: "Player", args: { action, args } });
    ctx.open = () => ctx.cloudSync.observe({ action: "Load", args: { model: "Player" } });
    ctx.close = () => ctx.cloudSync.observe({ action: "Unload" }, "player");
    ctx.stop = () => { timers.clear(); devices.splice(devices.indexOf(ctx), 1); };
    devices.push(ctx);
    return ctx;
  };
  // Moves the clock, running each device's timers when they are due
  const pass = async (ms) => {
    const end = now + ms;
    for (;;) {
      let first = null;
      for (const d of devices) for (const [id, t] of d.timers) if (t.at <= end && (!first || t.at < first.t.at)) first = { d, id, t };
      if (!first) break;
      now = Math.max(now, first.t.at);
      if (first.t.every) first.t.at = now + first.t.every; else first.d.timers.delete(first.id);
      first.t.fn();
      await turns(1);
      while (devices.some((d) => d.cloudSync.busy || d.veraShare.keyPull)) await turns(1);
      await turns(2);
    }
    now = end;
    await turns();
  };
  const row = (k, account = "u1") => { const r = db.dump().find((x) => x.k === k && x.account === account); return r && r.v; };
  try {
    await run({ device, pass, row, db, env, service, worker, now: () => now, post });
  } finally { globalThis.fetch = realFetch; Date.now = realNow; }
}

const people = () => ({ list: [{ id: "main", name: "Me" }, { id: "k", name: "Sam" }], current: "main" });
const bigList = (n = 60) => ({ sig: "s", list: Array.from({ length: n }, (_, i) => ({ id: "tt" + (1000000 + i), type: "movie", name: "Film number " + i, poster: "https://images.example/poster/" + i + ".jpg", year: 1990 + (i % 30) })) });

test("the pace's numbers are the proof's", () => {
  const table = (others) => ["start", "back", "open"].flatMap((m) => [syncPace.every(others, m, false), syncPace.every(others, m, true)]);
  assert.deepEqual(table("active"), [15, 15, 15, 15, 180, 900]);
  assert.deepEqual(table("known"), [300, 300, 300, 300, 900, 1800]);
  assert.deepEqual(table("alone"), [900, 900, 86400, 86400, 86400, 86400]);
  assert.equal(syncPace.others(null, false), "alone");
  assert.equal(syncPace.others(null, true), "known", "a shared setup changes too");
  assert.equal(syncPace.others(1800, false), "active");
  assert.equal(syncPace.others(1801, false), "known");
  assert.equal(syncPace.others(30 * 86400, false), "known");
  assert.equal(syncPace.others(30 * 86400 + 1, false), "alone");
  assert.equal(syncPace.others(30 * 86400 + 1, true), "known");
  const wait = (kind) => ["active", "known", "alone"].flatMap((o) => [syncPace.wait(kind, o, false), syncPace.wait(kind, o, true)]);
  assert.deepEqual(wait("settings"), [2, 2, 2, 2, 60, 60]);
  assert.deepEqual(wait("edit"), [20, 20, 20, 20, 60, 60]);
  assert.deepEqual(wait("watching"), [20, 1800, 20, 1800, 60, 10800]);
  assert.deepEqual(wait("made"), [20, 1800, 20, 1800, null, null]);
  assert.deepEqual(["settings", "viewers", "hidden:main", "progress:main", "statsShare:main_a", "watchMarks:main_a", "forYou:main", "forYouSignals:main_a"].map((k) => syncPace.kind(k)),
    ["settings", "edit", "edit", "watching", "watching", "watching", "made", "made"]);
});

test("an account's only device: one exchange a day while open, and what is watched goes once, after it ends", () => world(async ({ device, pass, row, now }) => {
  const a = device({ data: { viewers: people(), statsDevice: "dev0000001" } });
  a.cloudSync.start();
  await pass(5 * MINUTE);
  const settled = a.syncs();
  assert.ok(settled >= 2 && settled <= 3, "it takes the account and sends what it has: " + settled);
  // (its first exchange can't tell its own rows from another device's: three days at the pace of two devices)
  await pass(4 * DAY);
  let from = now();
  await pass(10 * DAY);
  assert.equal(a.syncs(from), 10, "then once a day");
  // a film: a place every 15 seconds, Watch stats every two minutes
  from = now();
  a.open();
  for (let t = 0; t < 100 * MINUTE; t += 15000) {
    a.player("TimeChanged", { time: t });
    a.player("PausedChanged", { paused: false });
    a.store.set("progress:main", { tt1: { v: "tt1", t, d: 100 * MINUTE, at: now() } });
    if (t % (2 * MINUTE) === 0) a.store.set("statsShare:main_dev0000001", { v: 1, at: now() });
    await pass(15000);
  }
  assert.ok(a.syncs(from) <= 1, "nothing but the day's own exchange while it plays: " + a.syncs(from));
  const during = a.syncs(from);
  a.close();
  await pass(2 * MINUTE);
  assert.equal(a.syncs(from), during + 1, "and once at the end");
  assert.equal(JSON.parse(row("progress:main")).tt1.t, 100 * MINUTE - 15000, "with the last place");
  assert.equal(a.cloudSync.dirty.size, 0);
}));

test("what Vera makes by itself never makes a lone device's request, and goes with the next one", () => world(async ({ device, pass, row, now }) => {
  const a = device();
  a.cloudSync.start();
  await pass(4.5 * DAY);
  const from = now();
  a.store.set("forYou:main", bigList());
  await pass(3 * HOUR);
  a.hide();
  await pass(MINUTE);
  assert.equal(a.syncs(from), 0);
  a.show();
  a.store.set("hidden:main", ["movie:tt5"]);
  await pass(2 * MINUTE);
  assert.equal(a.syncs(from), 1, "a hidden title goes within a minute");
  assert.ok(row("forYou:main"), "and the list with it");
}));

test("two devices: a change on one reaches the other as it comes to the front, and the other's changes are quick", () => world(async ({ device, pass, now }) => {
  const a = device({ data: { viewers: people() } });
  a.cloudSync.start();
  await pass(10 * MINUTE);
  const b = device();
  b.cloudSync.start();
  await pass(10 * MINUTE);
  assert.deepEqual(plain(b.store.get("viewers", null)).list.map((v) => v.id), ["main", "k"], "the new device has the profiles");
  assert.equal(a.cloudSync.others(), "alone", "it hasn't written anything yet");
  b.store.set("hidden:main", ["movie:tt9"]);
  await pass(MINUTE);
  a.store.set("homeLayout:main", { order: ["x"] });
  await pass(2 * MINUTE);
  assert.deepEqual(plain(a.store.get("hidden:main", null)), ["movie:tt9"], "the first of it comes with anything sent here");
  b.store.set("hidden:main", ["movie:tt8"]);
  await pass(MINUTE);
  a.hide(); await pass(1000); a.show(); await pass(1000);
  assert.deepEqual(plain(a.store.get("hidden:main", null)), ["movie:tt8"], "from then on as it comes to the front");
  assert.equal(a.cloudSync.others(), "active");
  // both open: within three minutes
  const from = now();
  a.store.set("hidden:main", ["movie:tt9", "movie:tt10"]);
  await pass(4 * MINUTE);
  assert.equal(plain(b.store.get("hidden:main", null)).length, 2);
  assert.ok(now() - from <= 4 * MINUTE);
}));

test("a lone device hears a new one the next time it sends or starts, and at the latest a day on", () => world(async ({ device, pass, now }) => {
  const local = new Map();
  let a = device({ local });
  a.cloudSync.start();
  await pass(4.5 * DAY);
  assert.equal(a.cloudSync.others(), "alone");
  const b = device({ data: { viewers: people() } });
  b.cloudSync.start();
  await pass(5 * MINUTE);
  b.stop();
  assert.equal(a.store.get("viewers", null), null, "not yet");
  // (closed and opened again)
  const kept = plain(a.store.data);
  a.stop();
  await pass(20 * MINUTE);
  a = device({ local });
  Object.assign(a.store.data, kept);
  a.cloudSync.start();
  await pass(5000);
  assert.equal(plain(a.store.get("viewers", null)).list.length, 2);
  assert.notEqual(a.cloudSync.others(), "alone");
}));

test("a device from before this rule knows the account's others by the copies they keep here", () => world(async ({ device, now }) => {
  const a = device({ data: { statsDevice: "mine000001", "statsShare:main_mine000001": { v: 1 } } });
  assert.equal(a.cloudSync.others(), "alone");
  a.store.data["statsShare:main_other00002"] = { t: now() - 2 * DAY, v: { v: 1 } };
  assert.equal(a.cloudSync.others(), "known");
}));

test("a request that failed goes again by itself, on a lone device too", () => world(async ({ device, pass, row }) => {
  const a = device();
  a.cloudSync.start();
  await pass(5 * DAY);
  a.offline = true;
  a.store.set("hidden:main", ["movie:tt5"]);
  await pass(2 * MINUTE);
  assert.ok(a.cloudSync.dirty.has("hidden:main"));
  a.offline = false;
  await pass(5 * MINUTE);
  assert.equal(row("hidden:main"), '["movie:tt5"]');
}));

test("going to the back sends what waits, playing or not", () => world(async ({ device, pass, row }) => {
  const a = device();
  a.cloudSync.start();
  await pass(5 * DAY);
  a.open();
  a.player("PausedChanged", { paused: false });
  a.store.set("progress:main", { tt1: { v: "tt1", t: 5, d: 10, at: 1 } });
  await pass(MINUTE);
  assert.equal(row("progress:main"), undefined, "it waits while it plays");
  a.hide();
  await pass(100);
  assert.ok(row("progress:main"));
  assert.equal(a.requests.at(-1).keepalive, true);
}));

test("big values go up packed, come back as they were, and an app that can't unpack gets them plain", () => world(async ({ device, pass, row }) => {
  const list = bigList();
  const a = device();
  a.cloudSync.start();
  await pass(MINUTE);
  a.store.set("forYou:main", list);
  a.store.set("viewers", people());
  await pass(5 * MINUTE);
  const stored = row("forYou:main");
  assert.match(stored, /^\{"\$z":"/);
  assert.ok(stored.length < JSON.stringify(list).length / 2, `${stored.length} of ${JSON.stringify(list).length}`);
  assert.doesNotMatch(row("viewers"), /\$z/, "what is merged stays readable");
  for (const packs of [true, false]) {
    const b = device({ packs });
    b.cloudSync.start();
    await pass(10000);
    assert.deepEqual(plain(b.store.get("forYou:main", null)), list, packs ? "packs" : "an older app");
    b.stop();
  }
}));

test("an older service: the header, plain values, and shared keys asked for on their own", () => world(async ({ device, pass, row, service }) => {
  const a = device();
  a.cloudSync.start();
  await pass(MINUTE);
  a.store.set("forYou:main", bigList());
  a.store.set("viewers", people());
  await pass(5 * MINUTE);
  assert.ok(a.requests.every((r) => r.header && r.type === "application/json"));
  assert.doesNotMatch(row("forYou:main"), /\$z/);
  assert.ok(a.requests.some((r) => r.path === "/share"));
  // it is updated, then put back
  service.older = false;
  a.store.set("hidden:main", ["movie:tt1"]);
  await pass(5 * MINUTE);
  const before = a.requests.length;
  a.store.set("hidden:main", ["movie:tt1", "movie:tt2"]);
  await pass(5 * MINUTE);
  assert.ok(a.requests.slice(before).length && a.requests.slice(before).every((r) => !r.header && r.type === "text/plain"), "no request asks first");
  service.older = true;
  const from = a.requests.length;
  a.store.set("hidden:main", ["movie:tt3"]);
  await pass(5 * MINUTE);
  assert.deepEqual(a.requests.slice(from, from + 2).map((r) => [r.header, r.status]), [[false, 401], [true, 200]]);
  assert.equal(row("hidden:main"), '["movie:tt3"]');
  assert.equal(a.cloudSync.rejectedKey, "", "never taken for a signed-out session");
}, { older: true }));

test("an account that shares nothing asks nothing of /share; one that takes a setup gets its keys with the sync", () => world(async ({ device, pass, db, now }) => {
  const a = device({ account: "u2" });
  a.cloudSync.start();
  await pass(HOUR);
  const asked = () => a.requests.filter((r) => r.path === "/share").length;
  assert.equal(a.veraShare.told(), "0");
  const before = asked();
  assert.deepEqual(plain(await a.veraShare.sync()), { changed: false });
  await pass(3 * DAY);
  assert.equal(asked(), before, "nothing asked");
  // u1 shares its setup with u2, key included
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  await run("INSERT INTO share_offers(owner,name,v,rev,at) VALUES ('u1','Alex',?,1,?)", JSON.stringify({ v: 1, addons: [], shareKeys: true, keys: { tmdbKey: "k-1" } }), now());
  await run("INSERT INTO share_links(owner,member,name,email,keep,since,pulled_rev,added) VALUES ('u1','u2','B','b',1,5,1,'[]')");
  await run("INSERT INTO share_key_grants(owner,member,since) VALUES ('u1','u2',5)");
  a.store.set("hidden:main", ["movie:tt1"]);
  await pass(2 * MINUTE);
  assert.equal(JSON.parse(a.settings.veraBorrowedKey).tmdbKey.v, "k-1");
  assert.equal(a.veraShare.told(), "1");
  assert.equal(a.cloudSync.others(), "known", "a shared setup is looked at as it opens");
  assert.equal(asked(), before, "it came with the sync");
  // the owner stops
  await run("UPDATE share_links SET stopped = ? WHERE member = 'u2'", now());
  a.hide(); await pass(6 * MINUTE); a.show(); await pass(1000);
  assert.equal(a.settings.veraBorrowedKey, "", "the key goes at the next opening");
}));

test("the sync's shared setups are exactly what /share answers, and an answer from before a change here says nothing", () => world(async ({ device, db, post, now }) => {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  await run("INSERT INTO share_offers(owner,name,v,rev,at) VALUES ('u1','Alex',?,3,?)", JSON.stringify({ v: 1, addons: [{ transportUrl: "https://a.example/manifest.json", manifest: { name: "A" } }], shareKeys: true, keys: { tmdbKey: "k-1" } }), now());
  await run("INSERT INTO share_links(owner,member,name,email,keep,since,pulled_rev,added) VALUES ('u1','u2','B','b',1,5,1,'[\"https://a.example/manifest.json\"]')");
  await run("INSERT INTO share_key_grants(owner,member,since) VALUES ('u1','u2',5)");
  const ask = async (path, who, body) => (await post("https://sync.example.test" + path, { headers: { Authorization: "Stremio key-" + who, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const pull = await ask("/share", "u2", { op: "pull", summary: true, borrowedKeys: true });
  for (const entries of [[], [{ k: "hidden:main", t: now(), v: ["movie:tt1"] }]]) {
    const sync = await ask("/sync", "u2", { protocol: 2, since: 0, entries, share: 1 });
    assert.deepEqual(sync.share, { owner: false, from: pull.from });
  }
  assert.deepEqual((await ask("/sync", "u1", { protocol: 2, since: 0, entries: [], share: 1 })).share, { owner: true, from: [] });
  assert.equal("share" in await ask("/sync", "u2", { protocol: 2, since: 0, entries: [] }), false, "only when asked");
  const a = device({ account: "u2" });
  const turn = a.veraShare.turn;
  a.veraShare.turn++;
  a.veraShare.heard({ owner: false, from: pull.from }, turn);
  await turns();
  assert.equal(a.veraShare.told(), null);
  assert.equal(a.settings.veraBorrowedKey, "");
}));

test("the Worker: a session in the body is taken for every request, and only as the first thing in it", () => world(async ({ worker, env, now }) => {
  const send = (body, { path = "/sync", type = "text/plain", headers = {} } = {}) =>
    worker.fetch(new Request("https://sync.example.test" + path, { method: "POST", headers: { "Content-Type": type, Origin: "https://web.stremio.com", ...headers }, body }), env);
  const good = await send(`{"auth":"key-u1","protocol":2,"since":0,"entries":[{"k":"hidden:main","t":${now()},"v":["x"]}]}`);
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("Access-Control-Allow-Origin"), "https://web.stremio.com");
  assert.equal((await send('{"auth":"key-u1","protocol":2,"since":0}', { type: "text/plain;charset=UTF-8" })).status, 200);
  assert.equal((await send('{"auth":"key-u1","op":"links"}', { path: "/share" })).status, 200);
  assert.equal((await send('{"auth":"key-u1","confirm":"no"}', { path: "/delete" })).status, 400, "read like any other");
  for (const [body, options] of [
    ['{"protocol":2,"auth":"key-u1"}', {}], [' {"auth":"key-u1"}', {}], ["", {}], ['{"auth":""}', {}],
    ['{"auth":"key-u1","protocol":2}', { type: "application/json" }], ['{"auth":"nobody","protocol":2}', {}],
    ['{"auth":"key-u1","protocol":2}', { headers: { Authorization: "Stremio nobody" } }],
  ]) assert.equal((await send(body, options)).status, 401, body + JSON.stringify(options));
  assert.equal((await send('{"auth":"key-u1",not json}')).status, 400);
  assert.equal((await send('{"auth":"key-u1","x":"' + "a".repeat(1600 * 1024) + '"}')).status, 413);
}));

test("the Worker: a packed value must look like one; a damaged one is left out for an app that can't unpack", () => world(async ({ post, now, db }) => {
  const sync = async (body) => { const r = await post("https://sync.example.test/sync", { headers: { Authorization: "Stremio key-u1", "Content-Type": "application/json" }, body: JSON.stringify({ protocol: 2, since: 0, ...body }) }); return { status: r.status, ...(await r.json()) }; };
  const entry = (v, k = "forYou:main") => ({ entries: [{ k, t: now(), v }] });
  for (const v of [{ $z: "not base64!" }, { $z: 5 }, { $z: "AAAAAAAA", more: 1 }]) assert.equal((await sync(entry(v))).status, 400);
  assert.equal((await sync(entry({ $z: "AAAAAAAA" }))).status, 200);
  assert.deepEqual((await sync({ since: 0, pack: 1 })).entries.map((e) => e.v), [{ $z: "AAAAAAAA" }]);
  assert.deepEqual((await sync({ since: 0 })).entries, []);
  // one that would unpack into far more than a value may be
  const bomb = await syncPack.through(new CompressionStream("deflate"), new TextEncoder().encode(JSON.stringify("a".repeat(5e6))), Infinity);
  const packed = { $z: Buffer.from(bomb).toString("base64") };
  await assert.rejects(syncPack.text(packed), /too big/);
  await db.prepare("UPDATE entries SET v = ? WHERE k = 'forYou:main'").bind(JSON.stringify(packed)).run();
  assert.deepEqual((await sync({ since: 0 })).entries, []);
}));

test("packing keeps every value: random ones, small ones, other scripts", async () => {
  const letters = "abc \"\\é漢字🎬\n{}[]:,0123";
  for (let i = 0; i < 300; i++) {
    const n = Math.floor(Math.random() ** 2 * 8000);
    const text = Array.from({ length: n }, () => [...letters][Math.floor(Math.random() * [...letters].length)]).join("");
    const v = { text, i, list: [null, true, { $z: i }] };
    const packed = await syncPack.pack(v);
    const json = JSON.stringify(v);
    if (json.length < 1024) assert.equal(packed, v);
    else {
      assert.ok(syncPack.isPacked(packed) && syncPack.valid(packed));
      assert.equal(await syncPack.text(packed), json);
    }
  }
});

test("a service that keeps no problem logs says so, and nothing is asked of it", () => world(async ({ device, pass }) => {
  const a = device();
  a.cloudSync.start();
  await pass(MINUTE);
  assert.equal(a.cloudSync.service().api, 3);
  assert.equal(a.cloudSync.service().log, false);
  a.cloudSync.activeEndpoint = () => "https://other.example.test/sync";
  assert.deepEqual(plain(a.cloudSync.service()), {}, "of its own address only");
}, { env: { ENABLE_REMOTE_LOG: "false" } }));

test("a lone device's edit on an old copy keeps what a new device changed meanwhile", () => world(async ({ device, pass, row, now }) => {
  const layout = { order: ["r1", "r2"], hidden: ["r9"], names: { r1: "One" }, vera42: true };
  const shelves = { list: [{ id: "c1", name: "Comfort", ids: ["tt1", "tt2"] }] };
  const a = device({ data: { "homeLayout:main": layout, "libraryCategories:main": shelves, "homeLayout:k": { order: ["k1"], hidden: [], names: {} } } });
  a.cloudSync.start();
  await pass(4.5 * DAY);
  assert.equal(a.cloudSync.others(), "alone");
  const b = device();
  b.cloudSync.start();
  await pass(2 * MINUTE);
  b.store.set("homeLayout:main", { order: ["r2", "r1"], hidden: ["r9", "r8"], names: { r1: "One", r2: "Two" }, vera42: true });
  b.store.set("libraryCategories:main", { list: [{ id: "c1", name: "Cosy", ids: ["tt1", "tt2", "tt3"] }, { id: "c2", name: "Late", ids: [] }] });
  b.store.set("homeLayout:k", null);
  await pass(2 * MINUTE);
  await pass(HOUR);
  a.hide(); await pass(1000); a.show(); await pass(30000);
  assert.deepEqual(plain(a.store.get("homeLayout:main", null)), layout, "not asked yet: it still shows its own");
  a.store.set("homeLayout:main", { ...layout, hidden: ["r7"], names: { r1: "First" } });
  a.store.set("libraryCategories:main", { list: [{ id: "c1", name: "Comfort", ids: ["tt2", "tt4"] }] });
  a.store.set("homeLayout:k", { order: ["k1"], hidden: ["k2"], names: {} });
  await pass(5 * MINUTE);
  b.hide(); await pass(6 * MINUTE); b.show(); await pass(5000);
  const want = { order: ["r2", "r1"], hidden: ["r7", "r8"], names: { r1: "First", r2: "Two" }, vera42: true };
  const both = { list: [{ id: "c1", name: "Cosy", ids: ["tt2", "tt4", "tt3"] }, { id: "c2", name: "Late", ids: [] }] };
  const sorted = (v) => v && { ...v, hidden: [...v.hidden].sort() };
  for (const d of [a, b]) {
    assert.deepEqual(sorted(plain(d.store.get("homeLayout:main", null))), want);
    assert.deepEqual(plain(d.store.get("libraryCategories:main", null)), both);
    assert.deepEqual(plain(d.store.get("homeLayout:k", null)), { order: ["k1"], hidden: ["k2"], names: {} }, "both changed all of it: the newer");
  }
  assert.deepEqual(sorted(plain(JSON.parse(row("homeLayout:main") === undefined ? "null" : typeof row("homeLayout:main") === "string" ? row("homeLayout:main") : JSON.stringify(row("homeLayout:main"))))), want);
}));

test("a Home arranged with an older Vera, which kept no base for it, is merged from the first edit on", () => world(async ({ device, pass }) => {
  const local = new Map(), layout = { order: ["r1", "r2"], hidden: [], names: {}, vera42: true };
  const old = device({ local, data: { "homeLayout:main": layout } });
  old.cloudSync.start();
  await pass(4.5 * DAY);
  old.stop();
  const { base, ...without } = old.store.data["homeLayout:main"];
  assert.ok(base);
  const a = device({ local });
  a.store.data["homeLayout:main"] = plain(without);
  a.cloudSync.start();
  const b = device();
  b.cloudSync.start();
  await pass(2 * MINUTE);
  b.store.set("homeLayout:main", { ...layout, order: ["r2", "r1"] });
  await pass(HOUR);
  a.store.set("homeLayout:main", { ...plain(a.store.get("homeLayout:main", null)), hidden: ["r5"] });
  await pass(5 * MINUTE);
  assert.deepEqual(plain(a.store.get("homeLayout:main", null)), { ...layout, order: ["r2", "r1"], hidden: ["r5"] });
}));

test("a run that can't get anywhere doesn't start another at once", () => world(async ({ device, pass }) => {
  // (storage is full, and which account this device holds was never written)
  const a = device({ local: new Map([["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })]]) });
  const set = a.localStorage.setItem;
  a.localStorage.setItem = (k, v) => { if (k === "dxbi.syncAccount") throw new Error("QuotaExceededError"); return set(k, v); };
  let runs = 0;
  const run = a.cloudSync.run.bind(a.cloudSync);
  a.cloudSync.run = (...x) => { if (++runs > 500) a.settings.profileSync = false; return run(...x); };
  a.cloudSync.start();
  a.store.set("hidden:main", ["movie:tt5"]);
  await pass(5 * MINUTE);
  assert.ok(runs >= 1 && runs <= 16, "runs in five minutes: " + runs);
}));

test("shared keys: neither a pull nor a sync read before the owner stopped brings the key back", () => world(async ({ device, pass, db, now }) => {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const a = device({ account: "u2" });
  a.cloudSync.start();
  await pass(HOUR);
  await run("INSERT INTO share_offers(owner,name,v,rev,at) VALUES ('u1','Alex',?,1,?)", JSON.stringify({ v: 1, addons: [], shareKeys: true, keys: { tmdbKey: "k-1" } }), now());
  await run("INSERT INTO share_links(owner,member,name,email,keep,since,pulled_rev,added) VALUES ('u1','u2','B','b',1,5,1,'[]')");
  await run("INSERT INTO share_key_grants(owner,member,since) VALUES ('u1','u2',5)");
  const has = () => !!a.settings.veraBorrowedKey;
  const real = a.fetch;
  const settle = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
  for (const slow of ["/share", "/sync"]) {
    await run("UPDATE share_links SET stopped = NULL WHERE member = 'u2'");
    a.store.set("hidden:main", ["movie:" + slow]);
    await pass(2 * MINUTE);
    a.hide(); await pass(20 * MINUTE); a.show(); await pass(1000);
    assert.ok(has(), "shared again");
    // the slow one goes out first: a pull waits on its way there, a sync on its way back
    let open; const gate = new Promise((r) => { open = r; });
    a.fetch = async (url, init) => {
      const held = String(url).endsWith(slow);
      if (held && slow === "/share") await gate;
      const r = await real(url, init);
      if (held && slow === "/sync") await gate;
      return r;
    };
    const pull = () => a.veraShare.pullKeys(true, a.veraShare.session()), sync = () => { a.store.set("hidden:main", ["movie:x" + slow]); return a.cloudSync.run(); };
    const first = slow === "/share" ? pull() : sync();
    await settle();
    if (slow === "/share") { await sync(); await settle(); }
    await run("UPDATE share_links SET stopped = ? WHERE member = 'u2'", now());
    if (slow === "/sync") { await pull(); await settle(); assert.ok(!has(), "the pull took it off"); }
    open(); await first; await settle();
    a.fetch = real;
    assert.ok(!has(), "gone, and it stays gone: slow " + slow);
  }
}));

test("the Worker: shared setups that can't be read don't fail the sync, and are asked for on their own", () => world(async ({ device, pass, db, row, now }) => {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  await run("INSERT INTO share_offers(owner,name,v,rev,at) VALUES ('u1','Alex','{broken',1,?)", now());
  await run("INSERT INTO share_links(owner,member,name,email,keep,since,pulled_rev,added) VALUES ('u1','u2','B','b',1,5,1,'[]')");
  const a = device({ account: "u2" });
  a.cloudSync.start();
  await pass(MINUTE);
  const error = console.error; let said = 0; console.error = () => { said++; };
  try {
    a.store.set("hidden:main", ["movie:tt1"]);
    await pass(2 * MINUTE);
  } finally { console.error = error; }
  assert.deepEqual(plain(a.store.data["hidden:main"].v), ["movie:tt1"]);
  assert.ok(row("hidden:main", "u2") !== undefined, "saved");
  assert.equal(a.cloudSync.failures, 0);
  assert.ok(said >= 1, "the server's own log has it");
  assert.equal(a.veraShare.told(), null, "not taken for nothing shared");
  assert.ok(a.requests.some((r) => r.path === "/share"), "asked for on its own");
}));

test("the Worker: a body without a session is refused after its first piece, not read whole", () => world(async ({ worker, env }) => {
  let pieces = 0;
  const body = (first) => new ReadableStream({
    pull(c) { pieces++; c.enqueue(new TextEncoder().encode(pieces === 1 ? first : " ".repeat(4096))); if (pieces > 300) c.close(); },
  }, { highWaterMark: 0 });
  const send = (first) => { pieces = 0; return worker.fetch(new Request("https://sync.example/sync", { method: "POST", headers: { "Content-Type": "text/plain" }, body: body(first), duplex: "half" }), env); };
  assert.equal((await send('{"since":0,' + " ".repeat(300))).status, 401);
  assert.ok(pieces <= 2, "read: " + pieces);
  assert.equal((await send('{"auth":"')).status, 401, "a session cut short");
  assert.ok(pieces <= 3, "read: " + pieces);
}));

test("taking out the last thing on an old copy keeps what the other device added", () => world(async ({ device, pass }) => {
  const layout = { order: [], hidden: ["r9"], names: {}, vera42: true };
  const a = device({ data: { "homeLayout:main": layout, "libraryCategories:main": { list: [{ id: "c1", name: "Comfort", ids: ["tt1"] }] } } });
  a.cloudSync.start();
  await pass(4.5 * DAY);
  const b = device();
  b.cloudSync.start();
  await pass(2 * MINUTE);
  b.store.set("homeLayout:main", { ...layout, order: ["r2", "r1"], names: { r1: "One" } });
  b.store.set("libraryCategories:main", { list: [{ id: "c1", name: "Comfort", ids: ["tt1"] }, { id: "c2", name: "Late night", ids: ["tt9"] }] });
  await pass(HOUR);
  a.store.set("homeLayout:main", null);
  a.store.set("libraryCategories:main", null);
  await pass(5 * MINUTE);
  b.hide(); await pass(6 * MINUTE); b.show(); await pass(5000);
  for (const d of [a, b]) {
    assert.deepEqual(plain(d.store.get("homeLayout:main", null)), { order: ["r2", "r1"], hidden: [], names: { r1: "One" }, vera42: true });
    assert.deepEqual(plain(d.store.get("libraryCategories:main", null)), { list: [{ id: "c2", name: "Late night", ids: ["tt9"] }] });
  }
  // both empty it: nothing is left, and nothing goes round
  a.store.set("libraryCategories:main", null); b.store.set("libraryCategories:main", null);
  a.store.set("homeLayout:main", null); b.store.set("homeLayout:main", null);
  await pass(HOUR);
  for (const d of [a, b]) {
    assert.equal(d.store.get("homeLayout:main", null), null);
    assert.equal(d.store.get("libraryCategories:main", null), null);
    assert.equal(d.cloudSync.dirty.size, 0);
  }
}));

test("merging Home rows part by part: random copies agree on both devices, and lose nothing only one changed", () => world(async ({ device }) => {
  const { syncMerge } = device();
  let seed = 5;
  const int = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const some = (list) => list.filter(() => int(2));
  const shape = (d) => (d.order.length || d.hidden.length || Object.keys(d.names).length ? { ...d, vera42: true } : null);
  const make = () => shape({ order: some(["a", "b", "c"]), hidden: some(["x", "y", "z"]), names: Object.fromEntries(some(["a", "b"]).map((n) => [n, "N" + int(3)])) });
  const full = (v) => ({ order: [], hidden: [], names: {}, ...(v || {}) }), tidy = (v) => v && { ...v, hidden: [...v.hidden].sort() };
  for (let i = 0; i < 3000; i++) {
    const base = make(), mine = make(), theirs = make(), newer = !!int(2);
    const got = plain(syncMerge.layout({ t: 5, v: base }, mine, theirs, newer)), other = plain(syncMerge.layout({ t: 5, v: base }, theirs, mine, !newer));
    assert.deepEqual(tidy(got), tidy(other), "both devices end the same");
    const [g, b, m, t] = [got, base, mine, theirs].map(full), eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    if (got) assert.equal(got.vera42, true);
    const parts = [["order", (v) => v.order], ...["x", "y", "z"].map((h) => [h, (v) => v.hidden.includes(h)]), ...["a", "b"].map((n) => ["name " + n, (v) => v.names[n] ?? null])];
    for (const [name, of] of parts) {
      const want = eq(of(m), of(b)) ? of(t) : eq(of(t), of(b)) ? of(m) : newer ? of(t) : of(m);
      assert.deepEqual(of(g), want, name + " " + JSON.stringify({ base, mine, theirs, newer, got }));
    }
  }
}));

test("a shared key here is looked at as before while the sync doesn't say whether it still is shared", () => world(async ({ device, pass, db, now }) => {
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  await run("INSERT INTO share_offers(owner,name,v,rev,at) VALUES ('u1','Alex',?,1,?)", JSON.stringify({ v: 1, addons: [], shareKeys: true, keys: { tmdbKey: "k-1" } }), now());
  await run("INSERT INTO share_links(owner,member,name,email,keep,since,pulled_rev,added) VALUES ('u1','u2','B','b',1,5,1,'[]')");
  await run("INSERT INTO share_key_grants(owner,member,since) VALUES ('u1','u2',5)");
  const a = device({ account: "u2" });
  a.cloudSync.start();
  await pass(HOUR);
  assert.ok(a.settings.veraBorrowedKey);
  // one answer comes without it
  const real = a.fetch;
  a.fetch = async (url, init) => {
    const r = await real(url, init);
    if (!String(url).endsWith("/sync")) return r;
    a.fetch = real;
    const { share, ...rest } = await r.json();
    return Response.json(rest);
  };
  a.store.set("hidden:main", ["movie:tt1"]);
  await pass(2 * MINUTE);
  assert.equal(a.fetch, real);
  assert.equal(a.cloudSync.others(), "known");
  await run("UPDATE share_links SET stopped = ? WHERE member = 'u2'", now());
  await pass(20 * MINUTE);
  assert.equal(a.settings.veraBorrowedKey, "", "gone while the app stayed open");
  assert.equal(a.veraShare.told(), "1", "(a stopped link is kept until its addons are off)");
}));

test("nothing shared is said only once the shared key is off this device", () => world(async ({ device, pass }) => {
  const a = device({ account: "u2" });
  a.settings.veraBorrowedKey = JSON.stringify({ account: "u2", tmdbKey: { v: "k", from: "Alex", owner: "u1" } });
  const save = a.veraShare.saveKeys;
  a.veraShare.saveKeys = async () => { throw new Error("storage"); };
  a.cloudSync.start();
  await pass(10000);
  assert.equal(a.veraShare.told(), null);
  assert.equal(a.cloudSync.others(), "known");
  a.veraShare.saveKeys = save;
  await pass(20 * MINUTE);
  assert.equal(a.settings.veraBorrowedKey, "");
  await pass(20 * MINUTE);
  assert.equal(a.veraShare.told(), "0");
}));

test("a start asks at once while the profiles haven't been given their places here", () => world(async ({ device, pass }) => {
  const local = new Map([["dxbi.progressSeeded", "1"]]);
  const first = device({ local, data: { viewers: people() } });
  first.cloudSync.start();
  await pass(5 * MINUTE);
  first.stop();
  for (const seeded of [true, false]) {
    if (!seeded) local.delete("dxbi.progressSeeded");
    const a = device({ local, data: { viewers: people() } });
    a.cloudSync.start();
    assert.notEqual(a.cloudSync.lastOkAccount, "u1", "no answer yet");
    await pass(10000);
    assert.equal(a.syncs(), seeded ? 0 : 1);
    a.stop();
  }
}));

test("two devices that each make the first Home rows and categories, neither knowing the other: both stay", () => world(async ({ device, pass }) => {
  const a = device(), b = device();
  a.cloudSync.start(); b.cloudSync.start();
  await pass(4.5 * DAY);
  assert.equal(b.cloudSync.others(), "alone");
  b.hide();
  a.store.set("homeLayout:main", { order: [], hidden: ["rowA"], names: {}, vera42: true });
  a.store.set("libraryCategories:main", { list: [{ id: "c1", name: "Comfort", ids: ["tt1"] }] });
  await pass(HOUR);
  b.show();
  await pass(30000);
  assert.equal(b.store.get("libraryCategories:main", null), null, "not asked yet");
  b.store.set("homeLayout:main", { order: [], hidden: ["rowB"], names: {}, vera42: true });
  b.store.set("libraryCategories:main", { list: [{ id: "c2", name: "Late", ids: ["tt2"] }] });
  await pass(2 * MINUTE);
  a.hide(); await pass(DAY); a.show(); await pass(10 * MINUTE);
  for (const d of [a, b]) {
    assert.deepEqual([...d.store.get("homeLayout:main").hidden].sort(), ["rowA", "rowB"]);
    assert.deepEqual(plain(d.store.get("libraryCategories:main")).list.map((c) => c.id).sort(), ["c1", "c2"]);
    assert.equal(d.cloudSync.dirty.size, 0);
  }
}));

test("nothing shared, said by one service, isn't believed of another nor of an older one", () => world(async ({ device, pass, service }) => {
  const a = device({ account: "u2" });
  a.cloudSync.start();
  await pass(MINUTE);
  assert.equal(a.veraShare.told(), "0");
  const kept = a.localStorage.getItem("vera.shareTold:u2");
  a.localStorage.setItem("vera.syncEndpoint", "https://other.example/sync");
  assert.notEqual(a.cloudSync.activeEndpoint(), "https://sync.example/sync", "another service in use");
  a.localStorage.setItem("vera.shareTold:u2", kept);
  a.localStorage.setItem("vera.syncService", JSON.stringify({ at: a.cloudSync.activeEndpoint(), api: 3, log: false }));
  assert.equal(a.veraShare.told(), null);
  a.localStorage.removeItem("vera.syncEndpoint");
  assert.equal(a.veraShare.told(), null, "(the service's own word is kept for one address)");
  // the same service, put back to an older version
  service.older = true;
  await pass(DAY + HOUR);
  a.store.set("hidden:main", ["movie:tt1"]);
  await pass(5 * MINUTE);
  assert.equal(a.veraShare.told(), null);
  assert.ok(a.requests.some((r) => r.path === "/share"), "asked as before");
}));
