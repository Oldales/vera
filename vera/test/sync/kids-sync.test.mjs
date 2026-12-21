// REV 106 review (B6, B22, C): kids' age lookups that fail, and profile edits made on two devices at once
// (dxbi.plugin.js ages / restrict, store, syncMerge, cloudSync, viewers; vera/sync/worker.js).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runWithApiKeys, repoRoot } from "../repo.mjs";

const source = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const pick = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return source.slice(a, b);
};

function agesSandbox({ answer, tmdbKey = "" }) {
  const local = new Map();
  const calls = [];
  const ctx = {
    settings: { tmdbKey },
    localStorage: {
      getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k),
      get length() { return local.size; }, key: (i) => [...local.keys()][i] ?? null,
    },
    fetch: async (url) => { calls.push(String(url)); return answer(String(url)); },
    coreMeta: { get: () => ({ genres: ["Family", "Comedy"] }) },
    viewers: { current: () => ({ kids: 7 }), key: (s) => s + ":kid" },
    store: { get: (_k, f) => f },
    getInfo: async () => ({ genres: ["Family"] }),
    AbortSignal, JSON, Date, Map, Set, Promise, Number, String, Math, RegExp, Array, Object, Error,
    setTimeout: (fn) => { queueMicrotask(fn); return 1; }, clearTimeout() {},
  };
  const code = [
    pick("  function isImdb(id) {", "\n  function preload("),
    pick("  const KID_GENRES", "  const restrict = {"),
    pick("  const restrict = {", "    // Works the verdict out") + "\n  };",
  ].join("\n");
  runWithApiKeys(`${code}\nthis.ages = ages; this.restrict = restrict;`, ctx);
  return { ...ctx, local, calls };
}

test("B6: a failed age lookup is not saved as \"no rating\": kept out for a while in memory, then asked again", async () => {
  let down = true;
  const sb = agesSandbox({
    answer: () => down ? new Response("busy", { status: 429 })
      : Response.json({ results: { bindings: [{ imdb: { value: "tt1" }, mpa: { value: "PG-13" } }] } }),
  });
  assert.equal(await sb.ages.get("movie", "tt1"), null);
  assert.equal(sb.local.has("dxbi.age:movie:tt1"), false, "nothing saved for a month");
  assert.equal(sb.ages.failed("movie", "tt1"), true);
  // (a Family title with no rating would be let in on its genres: not while the lookup failed)
  assert.equal(sb.restrict.verdict("movie", "tt1"), false);
  // (later: asked again, and this time the sources answer)
  sb.ages.retry.set("movie:tt1", Date.now() - 1);
  assert.equal(sb.ages.known("movie", "tt1"), undefined, "asked again once the short wait is over");
  down = false;
  assert.equal(await sb.ages.get("movie", "tt1"), 13);
  assert.equal(JSON.parse(sb.local.get("dxbi.age:movie:tt1")).a, 13);
  assert.equal(sb.restrict.verdict("movie", "tt1"), false, "PG-13 is above 7");
  assert.equal(sb.calls.length, 2);
});

test("B6: an answer with no rating is still kept for a month, and decided on its genres", async () => {
  const sb = agesSandbox({ answer: () => Response.json({ results: { bindings: [] } }) });
  assert.equal(await sb.ages.get("movie", "tt2"), null);
  assert.equal(JSON.parse(sb.local.get("dxbi.age:movie:tt2")).a, null);
  assert.equal(sb.ages.failed("movie", "tt2"), false);
  assert.equal(sb.restrict.verdict("movie", "tt2"), true, "a Family title with no rating");
});

// (values from the page's own context: compared as plain JSON)
const eq = (a, b, message) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, message);

// Two devices on one account, each with the page's own store, viewers, syncMerge and cloudSync, syncing through the
// real Worker on SQLite (as tools/sync-older-service-test.mjs does).
async function family() {
  const { pathToFileURL } = await import("node:url");
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const env = { DB: d1(), IP_LIMIT: { limit: async () => ({ success: true }) }, ACCOUNT_LIMIT: { limit: async () => ({ success: true }) } };
  const sent = [];
  // (the Worker asks Stremio who the key is with the global fetch: this file's only other fetches are faked)
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url) === "https://api.strem.io/api/getUser" ? Response.json({ result: { _id: "u1" } }) : real(url, init);
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).entries);
    return worker.fetch(new Request("https://sync.example/sync", { method: "POST", headers: init.headers, body: init.body }), env);
  };
  const code = [
    pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
    pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
    pick("  const syncMerge = {", "  const cloudSync = {"),
    pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
    pick("  const viewers = {", "    anyKids() {") + "\n  };",
  ].join("\n");
  const device = (clock = 0) => {
    const local = new Map([["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })], ["dxbi.syncAccount", "u1"]]);
    const noop = () => {};
    const ctx = {
      __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
      PLUGIN_KEY: "dxbi", settings: { profileSync: true }, window: {},
      localStorage: { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) },
      viewerLibrary: { switched: noop, forget: noop }, whoIsWatching: { el: null, render: noop }, hero: { reset: noop }, restrict: { apply: noop },
      stats: { load: noop, flush: noop }, sharedSettings: { apply: noop },
      VIEWER_COLOURS: ["red", "blue", "green"], VERA_LOOK: ["avatarColour", "icon", "accent", "avatarImage"],
      fetch, AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error, TextEncoder, TextDecoder, crypto,
      Date: class extends Date { static now() { return Date.now() + clock; } },
      setTimeout: () => 0, clearTimeout: noop, log: noop, scheduleSync: noop, applyAccent: noop,
    };
    runWithApiKeys(`${code}\nthis.store = store; this.cloudSync = cloudSync; this.viewers = viewers; this.syncMerge = syncMerge;`, ctx);
    return ctx;
  };
  return { device, sent };
}

test("B22: picking a viewer keeps the list's time and sends nothing, so a kids age set on the other device stays", async () => {
  const { device, sent } = await family();
  const a = device(), b = device();
  a.store.set("viewers", { list: [{ id: "main", name: "Mum" }, { id: "kid", name: "Sam" }], current: "main" });
  await a.cloudSync.run(); // first exchange receives only
  await a.cloudSync.run();
  await b.cloudSync.run();
  eq(b.viewers.list().list.map((x) => x.name), ["Mum", "Sam"]);
  // (B sets an age; A, which hasn't heard yet, picks the kid)
  b.viewers.setKids("kid", 7);
  const t = a.store.data.viewers.t;
  a.viewers.save({ ...a.viewers.list(), current: "kid" });
  assert.equal(a.store.data.viewers.t, t, "the pick keeps the time");
  assert.equal(a.store.data.viewers.v.current, "kid");
  assert.equal(a.cloudSync.dirty.has("viewers"), false, "nothing to send");
  await b.cloudSync.run();
  await a.cloudSync.run();
  assert.equal(a.viewers.list().list.find((x) => x.id === "kid").kids, 7);
  assert.equal(a.viewers.list().current, "kid", "the pick stays this device's");
  // (a real change still goes up)
  const n = sent.length;
  a.viewers.rename("main", "Mother");
  assert.ok(a.store.data.viewers.t > t);
  await a.cloudSync.run();
  assert.ok(sent.slice(n).some((list) => list.some((e) => e.k === "viewers")));
});

test("B22: edits made on two devices at once are merged, not replaced (viewers, kidsAllow, hidden)", async () => {
  const { device, sent } = await family();
  const a = device(), b = device();
  a.store.set("viewers", { list: [{ id: "main", name: "Mum" }, { id: "kid", name: "Sam" }], current: "main" });
  a.store.set("kidsAllow", ["movie:tt1"]);
  a.store.set("hidden:kid", [{ key: "movie:tt9", type: "movie", id: "tt9" }]);
  await a.cloudSync.run();
  await a.cloudSync.run();
  await b.cloudSync.run();
  eq(b.store.get("kidsAllow"), ["movie:tt1"]);
  // (both change things before either hears of the other: B first, so A's copy is the newer one)
  b.viewers.setKids("kid", 7);
  b.store.set("kidsAllow", ["movie:tt1", "movie:tt2"]);
  b.store.set("hidden:kid", []);
  await b.cloudSync.run();
  a.viewers.rename("main", "Mother");
  a.store.set("kidsAllow", ["movie:tt3"]); // tt1 taken out, tt3 let through
  a.store.set("hidden:kid", [{ key: "movie:tt9", type: "movie", id: "tt9" }, { key: "movie:tt8", type: "movie", id: "tt8" }]);
  const n = sent.length;
  await a.cloudSync.run(); // the service keeps B's copies and sends them back
  assert.ok(sent[n].every((e) => typeof e.b === "number"), "each with the revision it was made from");
  assert.ok(a.cloudSync.dirty.has("kidsAllow"), "the merge goes up next");
  await a.cloudSync.run();
  await b.cloudSync.run();
  for (const d of [a, b]) {
    const v = d.viewers.list().list;
    assert.equal(v.find((x) => x.id === "kid").kids, 7, "B's age");
    assert.equal(v.find((x) => x.id === "main").name, "Mother", "A's name");
    eq([...d.store.get("kidsAllow")].sort(), ["movie:tt2", "movie:tt3"]);
    eq(d.store.get("hidden:kid").map((x) => x.key), ["movie:tt8"], "B unhid tt9, A hid tt8");
  }
  assert.equal(a.viewers.list().current, "main");
});

test("C: a change after a copy from a device whose clock is ahead still wins", async () => {
  const { device } = await family();
  const fast = device(30 * 60000), slow = device();
  fast.store.set("kidsAllow", ["movie:tt1"]);
  await fast.cloudSync.run();
  await fast.cloudSync.run();
  await slow.cloudSync.run();
  eq(slow.store.get("kidsAllow"), ["movie:tt1"]);
  slow.store.set("kidsAllow", []);
  assert.ok(slow.store.data.kidsAllow.t > fast.store.data.kidsAllow.t, "after the copy it replaces");
  await slow.cloudSync.run();
  await fast.cloudSync.run();
  eq(fast.store.get("kidsAllow"), []);
});

test("B22: syncMerge.titles and three keep each side's own change", () => {
  const ctx = { JSON, Object, Array, Map, Set, VERA_LOOK: [] };
  runWithApiKeys(pick("  const syncMerge = {", "  const cloudSync = {") + "\nthis.syncMerge = syncMerge;", ctx);
  const { syncMerge } = ctx;
  eq(syncMerge.titles(["a", "b"], ["a", "b", "c"], ["b"], true), ["b", "c"]);
  eq(syncMerge.titles(["a"], ["a"], ["a", "d"], false), ["a", "d"]);
  assert.equal(syncMerge.three(1, 2, 3, true), 3, "both changed it: the newer copy");
  assert.equal(syncMerge.three(1, 2, 3, false), 2);
});

test("REV 106 add-on: the page hands its found ratings to the app: numbers only, newest first, not expired", () => {
  const sb = agesSandbox({ answer: () => new Response("", { status: 500 }) });
  const now = Date.now();
  sb.local.set("dxbi.age:movie:tt1", JSON.stringify({ a: 13, t: now - 1000 }));
  sb.local.set("dxbi.age:series:tt2", JSON.stringify({ a: 7, t: now }));
  sb.local.set("dxbi.age:movie:tt3", JSON.stringify({ a: null, t: now })); // (maybe a failed lookup: asked again)
  sb.local.set("dxbi.age:movie:tt4", JSON.stringify({ a: 18, t: now - 31 * 86400000 })); // (expired)
  sb.local.set("dxbi.age:movie:tt5", "{not json");
  sb.local.set("other", JSON.stringify({ a: 1, t: now }));
  assert.deepEqual(JSON.parse(JSON.stringify(sb.ages.found(10))), [["series:tt2", 7], ["movie:tt1", 13]]);
  assert.deepEqual(JSON.parse(JSON.stringify(sb.ages.found(1))), [["series:tt2", 7]]);
});

test("REV 106 add-on: a TMDB 404 is no rating (saved), a 429 is a failed lookup (not saved)", async () => {
  const wikidataEmpty = () => Response.json({ results: { bindings: [] } });
  const sb404 = agesSandbox({ tmdbKey: "k", answer: (u) => u.includes("wikidata") ? wikidataEmpty() : new Response("nope", { status: 404 }) });
  assert.equal(await sb404.ages.get("movie", "tt9"), null);
  assert.equal(sb404.ages.failed("movie", "tt9"), false);
  assert.equal(JSON.parse(sb404.local.get("dxbi.age:movie:tt9")).a, null);

  const sb429 = agesSandbox({ tmdbKey: "k", answer: (u) => u.includes("wikidata") ? wikidataEmpty() : new Response("slow down", { status: 429 }) });
  assert.equal(await sb429.ages.get("movie", "tt9"), null);
  assert.equal(sb429.ages.failed("movie", "tt9"), true);
  assert.equal(sb429.local.has("dxbi.age:movie:tt9"), false);
});
