// REV 195 regressions for vera/proofs/ViewerSafetySpec.lean, on the real plugin code (dxbi.plugin.js slices: store,
// sync, viewers, Stremio's profiles, the parental PIN and the phone's profile bridge) and the real Sync Worker over SQLite:
//   1. A viewer locked with "Ask for the PIN" is locked at start (one viewer, or Who's watching off) until opened with it
//   2. One name, one viewer on a device; two of one name side by side stay two through sync; cross-device aliasing and
//      distinct Stremio profiles behave as before
//   3. Edits that couldn't go up survive a restart (per account), mirror reads queue nothing, sync off → on sends them
//   4. Two devices deleting a different one of the last two keep the same restricted viewer, whatever the order
//   5. A PIN check that lands after an account switch (or after its viewer went) changes nothing
//   6. A profile with a Stremio PIN while Stremio's profiles aren't loaded opens only with the parental PIN
//   7. Removing the parental PIN (computer, TV) takes "Ask for the PIN" off; a leftover lock is inert
//   8. A deleted viewer's own data is cleared everywhere once the deletion is synced, and nothing else
//   9. veraStremio.create returns the new profile's id, never one another device made at the same moment
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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
const plain = (x) => JSON.parse(JSON.stringify(x));
const bridge = pick("/* VERA:BEGIN vera/phone/profiles-bridge.js */", "/* VERA:END vera/phone/profiles-bridge.js */");
const code = [
  pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
  pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
  pick("  const syncMerge = {", "  const cloudSync = {"),
  pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
  pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */") + "\n",
  pick("  const parentPin = {", "\n  // ---------------------------------------------------------------------------\n  // Report a problem"),
  `  const phone = ({\n${bridge}\n  });`,
  pick("/* VERA:BEGIN vera/profiles/library-categories.js */", "/* VERA:END vera/profiles/library-categories.js */"),
].join("\n");
const profileOf = (user) => JSON.stringify({ auth: { key: "key-" + user, user: { _id: user } } });
const ctxOf = (user, profiles = null) => ({
  profile: { auth: user ? { key: "key-" + user, user: { _id: user } } : null, hasPremium: !!profiles, features: { profiles: true } },
  userProfiles: profiles || [],
});
const held = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const sha = async (pin) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("dxbi-pin:" + pin)))]
  .map((b) => b.toString(16).padStart(2, "0")).join("");

async function createCluster() {
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const rawDb = d1();
  const env = syncEnv(rawDb);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "https://api.strem.io/api/getUser") return realFetch(url, init);
    const user = /^key-(u\d)$/.exec(JSON.parse(init.body).authKey)?.[1];
    return Response.json({ result: user ? { _id: user, email: user + "@example.com" } : null });
  };
  const cluster = { offline: false };
  // offline: what a phone without a connection gets (fetch fails)
  const fetch = async (url, init) => {
    if (cluster.offline) throw new TypeError("Failed to fetch");
    return worker.fetch(new Request("https://sync.example/sync", {
      method: "POST", headers: { ...init.headers, Origin: "https://vera-web-cxg.pages.dev" }, body: init.body,
    }), env);
  };
  const rawPost = async (user, body) => {
    const res = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://vera-web-cxg.pages.dev", Authorization: "Stremio key-" + user },
      body: JSON.stringify(body),
    }), env);
    return { status: res.status, json: await res.json() };
  };

  // local: a device's localStorage (pass the same Map again for a restart); dispatch: Stremio's core dispatch
  const device = ({ user = "u1", marker = user, syncedBefore = false, profileSync = true, whoIsWatching = true, initialData = null, local = null, dispatch = () => false, coreEvents = null } = {}) => {
    const restart = !!local;
    local = local || new Map();
    if (!restart) {
      if (user) local.set("profile", profileOf(user));
      if (marker) local.set("dxbi.syncAccount", marker);
      if (marker && syncedBefore) local.set("vera.syncSince:" + marker, String(Date.now() - 86400000));
    }
    const noop = () => {};
    let getState = async () => null;
    const ctx = {
      __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
      PLUGIN_KEY: "dxbi",
      settings: { profileSync, whoIsWatching },
      // coreEvents: an array to collect the core-event listeners into (Stremio's CoreEvent stream)
      window: coreEvents ? { __veraOnCoreEvent: (fn) => coreEvents.push(fn) } : {},
      localStorage: {
        getItem: (k) => (local.has(k) ? local.get(k) : null),
        setItem: (k, v) => local.set(k, String(v)),
        removeItem: (k) => local.delete(k),
      },
      viewerLibrary: { switched: noop, forget: noop, refresh: noop },
      whoIsWatching: { el: null, render: noop },
      hero: { reset: noop },
      restrict: { apply: noop, unlocked: false },
      stats: { load: noop, flush: noop, last: 0 },
      playback: { applied: null },
      sharedSettings: { apply: noop },
      core: () => ({ getState: (k) => getState(k), dispatch: (a) => dispatch(a) }),
      VIEWER_COLOURS: ["#e50914", "#2f80ff", "#1db954", "#f5a524"],
      // the phone bridge's look helpers (not what these tests are about)
      KID_LEVELS: [{ age: 7, label: "up to 7" }, { age: 12, label: "up to 12" }, { age: 15, label: "up to 15" }],
      ACCENTS: { amber: "#e5a93c" }, VERA_COLOURS: [], VERA_PICTURES: [],
      veraHex: () => true, veraImageOk: () => true, veraPhotoOk: () => true, veraAccentKey: (x) => x || "", veraAccentLabel: (x) => x,
      veraColour: () => "#e5a93c", veraPicture: () => null, veraImage: () => null, stremioLibrary: () => [],
      fetch,
      AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error,
      TextEncoder, TextDecoder, crypto, Date, queueMicrotask,
      setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
      log: noop, scheduleSync: noop, applyAccent: noop, veraLog: { add: noop },
    };
    runWithApiKeys(`${code}\nthis.store = store; this.cloudSync = cloudSync; this.viewers = viewers; this.syncMerge = syncMerge; this.veraStremio = veraStremio; this.accountSession = accountSession; this.parentPin = parentPin; this.phone = phone; this.libraryCategories = libraryCategories;`, ctx);
    if (restart) ctx.store.load();
    for (const [k, v] of Object.entries(initialData || {})) ctx.store.data[k] = plain(v);
    if (initialData) ctx.store.saveLocal();
    return {
      ...ctx,
      ctx,
      local,
      answer(fn) { getState = fn; },
      signIn(u) { local.set("profile", profileOf(u)); },
      v() { return plain(ctx.viewers.list()); },
      names() { return plain(ctx.viewers.list().list.map((x) => x.name)); },
      hidden(id) { const e = ctx.store.data["hidden:" + id]; return e && Array.isArray(e.v) ? plain(e.v.map((x) => x.key)) : []; },
      queue() { const q = local.get("vera.syncQueue:" + (local.get("dxbi.syncAccount") || "")); return q ? JSON.parse(q) : []; },
      // two exchanges: the first only receives, the second sends what this device has
      async sync() { await ctx.cloudSync.run(); await ctx.cloudSync.run(); },
    };
  };

  Object.assign(cluster, {
    device,
    rawPost,
    stored(user, key) {
      const row = rawDb.dump().find((r) => r.account === user && r.k === key);
      return row && row.v != null && row.v !== "null" ? { t: row.t, v: JSON.parse(row.v) } : null;
    },
    restore() { globalThis.fetch = realFetch; },
  });
  return cluster;
}

const seed = async (cluster, user, entries) => {
  const t = Date.now() - 3600000;
  const res = await cluster.rawPost(user, { since: 0, protocol: 2, entries: entries.map(([k, v]) => ({ k, t, v })) });
  assert.equal(res.status, 200, JSON.stringify(res.json));
};

// -------------------------------------------------------------------------------------------------
// 1. Locked at start
// -------------------------------------------------------------------------------------------------

for (const shape of ["one viewer", "Who's watching off"]) {
  test(`a viewer locked with "Ask for the PIN" is locked at start (${shape}) until opened with the parental PIN`, async () => {
    const cluster = await createCluster();
    try {
      const hash = await sha("1234");
      const list = shape === "one viewer"
        ? [{ id: "main", name: "Me", veraPin: "1" }]
        : [{ id: "main", name: "Me", veraPin: "1" }, { id: "v2", name: "Two" }];
      const data = { viewers: { t: 5, v: { list, current: "main" } }, parentPin: { t: 5, v: hash } };
      const dev = cluster.device({ whoIsWatching: false, initialData: data });
      const who = (await dev.phone.veraWho());
      assert.equal(who.show, true);
      assert.equal(who.mustChoose, true);
      const p = await dev.phone.veraProfiles();
      assert.equal(p.show, true);
      assert.equal(p.mustChoose, true);
      assert.equal(p.instantHomeSafe, false);
      // no PIN, a wrong one: still locked
      assert.equal((await dev.phone.veraChooseViewer("main")).needPin, true);
      assert.equal((await dev.phone.veraChooseViewer("main", "9999")).wrongPin, true);
      assert.equal((await dev.phone.veraWho()).mustChoose, true);
      // the right one opens it (for this page), and it stays open
      assert.deepEqual(plain(await dev.phone.veraChooseViewer("main", "1234")), { ok: true });
      assert.equal((await dev.phone.veraWho()).mustChoose, false);
      assert.equal((await dev.phone.veraWho()).show, false);
      assert.equal(dev.viewers.lockedNow(), false);
      // another account epoch (a switch of account, even back to this one) locks it again
      dev.accountSession.reset({ reason: "test" });
      for (const [k, v] of Object.entries(data)) dev.store.data[k] = plain(v);
      assert.equal(dev.viewers.lockedNow(), true);
      assert.equal((await dev.phone.veraWho()).mustChoose, true);
    } finally {
      cluster.restore();
    }
  });
}

test("an unlocked single viewer still goes straight in; Who's watching on with two still shows without mustChoose", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ whoIsWatching: false, initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }], current: "main" } } } });
    assert.deepEqual(plain(await dev.phone.veraWho()).show, false);
    assert.equal((await dev.phone.veraProfiles()).instantHomeSafe, true);
    const two = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }], current: "main" } } } });
    assert.equal((await two.phone.veraWho()).show, true);
    assert.equal((await two.phone.veraWho()).mustChoose, false);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 2. One name, one viewer
// -------------------------------------------------------------------------------------------------

test("adding or renaming to a name a viewer here has is refused (any case, any spaces)", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v_sam", name: "Sam" }], current: "main" } } } });
    assert.match(dev.phone.veraAddViewer(" sam ").error, /already/);
    assert.equal(dev.viewers.add("SAM"), null);
    assert.match((await dev.phone.veraSaveProfile("main", { name: " sAm" })).error, /already/);
    assert.equal(dev.viewers.rename("main", "Sam"), false);
    assert.deepEqual(dev.names(), ["Me", "Sam"]);
    // its own name (another case) and a new name still work
    assert.equal(dev.viewers.rename("v_sam", "SAM"), true);
    assert.equal(dev.phone.veraAddViewer("Alex").ok, true);
    assert.deepEqual(dev.names(), ["Me", "SAM", "Alex"]);
  } finally {
    cluster.restore();
  }
});

test("Sam and ' sam ' side by side on one device (made before REV 195) stay two through sync: their watch history never mixes", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v_a", name: "Sam" }, { id: "v_b", name: " sam " }], current: "main" } },
      "hidden:v_a": { t: 5, v: [{ key: "movie:tt1" }] },
      "hidden:v_b": { t: 5, v: [{ key: "movie:tt2" }] },
    } });
    await a.sync();
    assert.deepEqual(cluster.stored("u1", "viewers").v.list.map((x) => x.id), ["main", "v_a", "v_b"]);
    const b = cluster.device();
    await b.sync();
    assert.deepEqual(b.v().list.map((x) => x.id), ["main", "v_a", "v_b"]);
    assert.deepEqual(b.hidden("v_a"), ["movie:tt1"]);
    assert.deepEqual(b.hidden("v_b"), ["movie:tt2"]);
    await a.sync();
    assert.deepEqual(a.v().list.map((x) => x.id), ["main", "v_a", "v_b"]);
    assert.deepEqual(a.hidden("v_a"), ["movie:tt1"]);
  } finally {
    cluster.restore();
  }
});

test("the same person added on two devices apart is still joined (cross-device aliasing); distinct Stremio profiles of one name stay apart", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "va", name: "Kid", kids: 7 }], current: "main" } },
      "hidden:va": { t: 5, v: [{ key: "movie:tt1" }] },
    } });
    await a.sync();
    const b = cluster.device({ initialData: {
      viewers: { t: 6, v: { list: [{ id: "main", name: "Me" }, { id: "vb", name: "kid " }], current: "vb" } },
      "hidden:vb": { t: 6, v: [{ key: "movie:tt2" }] },
    } });
    await b.sync();
    const ids = b.v().list.map((x) => x.id);
    assert.deepEqual(ids, ["main", "va"]);
    assert.equal(b.v().current, "va");
    assert.deepEqual(b.hidden("va").sort(), ["movie:tt1", "movie:tt2"]);
    // Premium: two Sams with their own Stremio profiles, one on each side, stay two
    const { value } = a.syncMerge.viewers(
      { list: [{ id: "x1", name: "Sam", stremioId: "p1" }], current: "x1" },
      { list: [{ id: "x2", name: "Sam", stremioId: "p2" }], current: "x2" }, true);
    assert.deepEqual(plain(value.list.map((x) => x.id)).sort(), ["x1", "x2"]);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 3. Pending edits survive a restart
// -------------------------------------------------------------------------------------------------

test("offline: a kids age, a new and a deleted viewer that failed to go up are sent after a restart, and a new device sees them", async () => {
  const cluster = await createCluster();
  try {
    await seed(cluster, "u1", [["viewers", { list: [{ id: "main", name: "Me" }, { id: "v_kid", name: "Kid", kids: 7 }, { id: "v_old", name: "Old" }], current: "main" }]]);
    const a = cluster.device();
    await a.sync();
    assert.deepEqual(a.names(), ["Me", "Kid", "Old"]);
    // a minute later, offline
    cluster.offline = true;
    a.viewers.setKids("v_kid", 12);
    assert.ok(a.viewers.add("New"));
    a.viewers.remove("v_old");
    assert.deepEqual(a.queue(), ["viewers"]);
    await a.cloudSync.run();
    assert.ok(a.cloudSync.retryAt > 0);
    assert.equal(cluster.stored("u1", "viewers").v.list.length, 3);
    // the app is closed and opened again, online
    cluster.offline = false;
    const again = cluster.device({ local: a.local });
    assert.deepEqual(again.names(), ["Me", "Kid", "New"]);
    await again.cloudSync.run();
    const server = cluster.stored("u1", "viewers").v;
    assert.deepEqual(server.list.map((x) => [x.name, x.kids]), [["Me", undefined], ["Kid", 12], ["New", undefined]]);
    assert.deepEqual(server.removed, ["v_old"]);
    assert.deepEqual(again.queue(), []);
    const fresh = cluster.device();
    await fresh.sync();
    assert.deepEqual(fresh.v().list.map((x) => [x.name, x.kids]), [["Me", undefined], ["Kid", 12], ["New", undefined]]);
  } finally {
    cluster.restore();
  }
});

test("a mirror read (Stremio's profiles) and another device's change queue nothing", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }], current: "main" } } } });
    await a.sync();
    assert.deepEqual(a.queue(), []);
    a.viewers.save({ list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }, { id: "v3", name: "Three" }], current: "main" }, { mirror: true });
    a.store.put("hidden:v2", { t: Date.now(), v: [{ key: "movie:tt5" }] });
    assert.deepEqual(a.queue(), []);
    const again = cluster.device({ local: a.local });
    again.cloudSync.loadQueue();
    assert.equal(again.cloudSync.dirty.size, 0);
  } finally {
    cluster.restore();
  }
});

for (const how of ["in the same session", "after a restart"]) {
  test(`profile sync off, an edit, then on again (${how}): the edit is sent`, async () => {
    const cluster = await createCluster();
    try {
      const a = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v_kid", name: "Kid", kids: 7 }], current: "main" } } } });
      await a.sync();
      a.settings.profileSync = false;
      a.viewers.setKids("v_kid", 15);
      await a.cloudSync.run();
      assert.equal(cluster.stored("u1", "viewers").v.list[1].kids, 7);
      assert.deepEqual(a.queue(), ["viewers"]);
      let dev = a;
      if (how === "after a restart") dev = cluster.device({ local: a.local, profileSync: true });
      else a.settings.profileSync = true;
      await dev.cloudSync.run();
      assert.equal(cluster.stored("u1", "viewers").v.list[1].kids, 15);
    } finally {
      cluster.restore();
    }
  });
}

test("another account's queued edits are never sent (sign-out, another signs in on the device)", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }], current: "main" } } } });
    await a.sync();
    cluster.offline = true;
    a.viewers.add("Secret");
    await a.cloudSync.run();
    assert.deepEqual(a.queue(), ["viewers"]);
    cluster.offline = false;
    // restart signed in as u2
    a.local.set("profile", profileOf("u2"));
    const b = cluster.device({ local: a.local });
    b.cloudSync.reconcileAccount(); // (what cloudSync.start does first)
    b.cloudSync.loadQueue();
    assert.equal(a.local.has("vera.syncQueue:u1"), false);
    await b.sync();
    const up = cluster.stored("u2", "viewers");
    assert.ok(!up || !up.v.list.some((x) => x.name === "Secret"));
    assert.ok(!cluster.stored("u1", "viewers").v.list.some((x) => x.name === "Secret"));
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 4. Two devices delete the last two
// -------------------------------------------------------------------------------------------------

for (const order of [["a", "b"], ["b", "a"]]) {
  test(`two devices each delete a different one of the last two (${order.join(" then ")} first): the same restricted viewer stays everywhere`, async () => {
    const cluster = await createCluster();
    try {
      await seed(cluster, "u1", [
        ["viewers", { list: [{ id: "v_ann", name: "Ann" }, { id: "v_ben", name: "Ben", kids: 7 }], current: "v_ann" }],
        ["hidden:v_ben", [{ key: "movie:tt7" }]],
      ]);
      const devs = { a: cluster.device(), b: cluster.device() };
      await devs.a.sync();
      await devs.b.sync();
      devs.a.viewers.remove("v_ben");
      devs.b.viewers.remove("v_ann");
      for (const k of order) await devs[k].cloudSync.run();
      // (then both sync until settled: each hears of the other's deletion)
      for (const k of [...order, ...order]) await devs[k].sync();
      const server = cluster.stored("u1", "viewers").v;
      assert.deepEqual(server.list.map((x) => [x.id, x.kids]), [["v_ben", 7]]);
      assert.ok(!(server.removed || []).includes("v_ben"));
      for (const d of Object.values(devs)) {
        assert.deepEqual(d.v().list.map((x) => [x.id, x.kids]), [["v_ben", 7]]);
        assert.equal(d.v().current, "v_ben");
      }
      // the one kept keeps its own data (its deletion on a was overruled, so nothing of it is cleared)
      assert.deepEqual(cluster.stored("u1", "hidden:v_ben").v.map((x) => x.key), ["movie:tt7"]);
    } finally {
      cluster.restore();
    }
  });
}

// -------------------------------------------------------------------------------------------------
// 5. An answer that lands after the account changed
// -------------------------------------------------------------------------------------------------

test("a PIN check held across a sign-out and B's sign-in (B's viewer is also 'main') writes nothing into B", async () => {
  const cluster = await createCluster();
  try {
    const hashA = await sha("1234");
    await seed(cluster, "u2", [["viewers", { list: [{ id: "main", name: "Bkid", kids: 7 }], current: "main" }], ["parentPin", await sha("5555")]]);
    const dev = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "A" }, { id: "k", name: "Kid", kids: 7 }], current: "main" } },
      parentPin: { t: 5, v: hashA },
    } });
    const slow = held();
    dev.parentPin.hash = () => slow.p;
    const saving = dev.phone.veraSaveProfile("main", { name: "A rename", kids: 0 }, "1234");
    dev.cloudSync.onSignOut();
    dev.signIn("u2");
    dev.cloudSync.claim();
    await dev.sync();
    assert.deepEqual(dev.v().list.map((x) => [x.id, x.name, x.kids]), [["main", "Bkid", 7]]);
    slow.open(hashA);
    const r = await saving;
    assert.match(r.error, /account changed/);
    assert.deepEqual(dev.v().list.map((x) => [x.id, x.name, x.kids]), [["main", "Bkid", 7]]);
    await dev.sync();
    assert.deepEqual(cluster.stored("u2", "viewers").v.list.map((x) => [x.name, x.kids]), [["Bkid", 7]]);
  } finally {
    cluster.restore();
  }
});

test("a PIN check held while its viewer is deleted, and a choice held across a switch, change nothing", async () => {
  const cluster = await createCluster();
  try {
    const hash = await sha("1234");
    const data = {
      viewers: { t: 5, v: { list: [{ id: "main", name: "A" }, { id: "k", name: "Kid", kids: 7 }, { id: "L", name: "Locked", veraPin: "1" }], current: "main" } },
      parentPin: { t: 5, v: hash },
    };
    const dev = cluster.device({ initialData: data });
    const slow = held();
    dev.parentPin.hash = () => slow.p;
    const saving = dev.phone.veraSaveProfile("k", { kids: 0 }, "1234");
    dev.viewers.remove("k");
    slow.open(hash);
    assert.match((await saving).error, /isn't there/);
    assert.equal(dev.v().list.some((x) => x.id === "k"), false);
    // choosing the locked viewer, its PIN check held across an account switch (back to the same account)
    const slow2 = held();
    dev.parentPin.hash = () => slow2.p;
    const choosing = dev.phone.veraChooseViewer("L", "1234");
    dev.accountSession.reset({ reason: "test" });
    for (const [k, v] of Object.entries(data)) dev.store.data[k] = plain(v);
    slow2.open(hash);
    assert.match((await choosing).error, /account changed/);
    assert.equal(dev.v().current, "main");
    assert.notEqual(dev.viewers.opened, "L");
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 6. A Stremio PIN that can't be checked here
// -------------------------------------------------------------------------------------------------

for (const why of ["Premium ended", "Stremio's page has no profiles for a moment"]) {
  test(`kid selected, owner has a Stremio PIN, ${why}: the owner opens only with the parental PIN, never directly`, async () => {
    const cluster = await createCluster();
    try {
      const dev = cluster.device({ initialData: { viewers: { t: 5, v: { list: [
        { id: "u1", name: "Owner", stremioId: "u1", stremioMaster: "1", stremioPin: "1" },
        { id: "k", name: "Kid", stremioId: "pk", kids: 7 },
      ], current: "k" } } } });
      dev.answer(async () => ctxOf("u1", why === "Premium ended" ? null : []));
      assert.equal(dev.veraStremio.on(), false);
      // no parental PIN: closed (and no PIN can be made from the kid's profile to open it)
      const r = await dev.phone.veraChooseViewer("u1");
      assert.match(r.error, /Stremio PIN/);
      assert.match((await dev.phone.veraChooseViewer("u1", "0000")).error, /Stremio PIN/);
      assert.equal(dev.v().current, "k");
      assert.match((await dev.phone.veraSetParentPin("1111")).error, /Owner/);
      assert.equal(dev.parentPin.isSet(), false);
      // a parental PIN made on the owner's device arrives: it opens the owner, nothing else does
      dev.store.data.parentPin = { t: Date.now(), v: await sha("4321") };
      assert.equal((await dev.phone.veraChooseViewer("u1")).needPin, true);
      assert.equal((await dev.phone.veraChooseViewer("u1", "0000")).wrongPin, true);
      assert.equal(dev.v().current, "k");
      assert.deepEqual(plain(await dev.phone.veraChooseViewer("u1", "4321")), { ok: true });
      assert.equal(dev.v().current, "u1");
    } finally {
      cluster.restore();
    }
  });
}

// The owner already selected, with a Stremio PIN, on a fresh device (the persisted viewer record) while Stremio's
// profiles are away: guarded exactly like a switch to it (ViewerSafetySpec: current_guarded_like_switch)
const ownerList = () => [
  { id: "u1", name: "Owner", stremioId: "u1", stremioMaster: "1", stremioPin: "1" },
  { id: "k", name: "Kid", stremioId: "pk", kids: 7 },
  { id: "p2", name: "Sam", stremioId: "p2", stremioPin: "1" },
];
for (const premium of [null, []]) {
  for (const withPin of [false, true]) {
    test(`owner selected, Stremio PIN, Premium ${premium === null ? "ended" : "with no profiles"}, Who's watching off, ${withPin ? "a" : "no"} parental PIN: locked at start like a switch`, async () => {
      const cluster = await createCluster();
      try {
        const data = { viewers: { t: 5, v: { list: ownerList(), current: "u1" } } };
        if (withPin) data.parentPin = { t: 5, v: await sha("4321") };
        const dev = cluster.device({ whoIsWatching: false, initialData: data });
        dev.answer(async () => ctxOf("u1", premium));
        const who = await dev.phone.veraWho();
        assert.equal(dev.veraStremio.readOnce, true, "Stremio's page was read before deciding");
        assert.equal(dev.veraStremio.on(), false);
        assert.equal(who.show, true);
        assert.equal(who.mustChoose, true);
        const p = await dev.phone.veraProfiles();
        assert.equal(p.show, true);
        assert.equal(p.mustChoose, true);
        assert.equal(p.instantHomeSafe, false);
        assert.equal(dev.viewers.lockedNow(), true);
        // the profile in use is checked just as a switch to it: never by its Stremio PIN, never with nothing
        if (!withPin) {
          const r = await dev.phone.veraChooseViewer("u1");
          assert.equal(r.away, true);
          assert.match(r.error, /Stremio PIN/);
          assert.match(r.error, /sign out/i, "the owner is told the way back");
          assert.equal((await dev.phone.veraChooseViewer("u1", "1234")).away, true, "a typed Stremio PIN isn't checked here");
          assert.equal(dev.viewers.lockedNow(), true);
          // no credential can be made from the locked profile to open it
          assert.match((await dev.phone.veraSetParentPin("1111")).error, /Open Owner first/);
          assert.equal(dev.parentPin.isSet(), false);
          // nothing is edited or deleted from it either
          assert.match((await dev.phone.veraSaveProfile("u1", { name: "Mine" })).error, /Open a profile first/);
          assert.match((await dev.phone.veraSaveProfile("u1", { accent: "amber" })).error, /Open a profile first/);
          assert.match((await dev.phone.veraRemoveProfile("k")).error, /Open a profile first/);
          assert.deepEqual(dev.names(), ["Owner", "Kid", "Sam"]);
          // another profile with its own Stremio PIN is closed the same way
          assert.equal((await dev.phone.veraChooseViewer("p2")).away, true);
          // a way on: another profile that has no PIN
          assert.deepEqual(plain(await dev.phone.veraChooseViewer("k")), { ok: true });
          assert.equal(dev.v().current, "k");
          assert.equal(dev.viewers.lockedNow(), false);
          assert.equal((await dev.phone.veraWho()).mustChoose, false);
        } else {
          const r = await dev.phone.veraChooseViewer("u1");
          assert.equal(r.needPin, true);
          assert.notEqual(r.stremioPin, true, "the parental PIN is asked for, not Stremio's");
          assert.equal((await dev.phone.veraChooseViewer("u1", "0000")).wrongPin, true);
          assert.equal(dev.viewers.lockedNow(), true);
          assert.equal((await dev.phone.veraWho()).mustChoose, true);
          // editing while locked asks for the parental PIN
          assert.equal((await dev.phone.veraSaveProfile("u1", { name: "Mine" })).needPin, true);
          assert.deepEqual(plain(await dev.phone.veraChooseViewer("u1", "4321")), { ok: true });
          assert.equal(dev.v().current, "u1");
          assert.equal(dev.viewers.lockedNow(), false);
          assert.equal((await dev.phone.veraWho()).mustChoose, false);
          assert.equal((await dev.phone.veraWho()).show, false, "opened: Who's watching off goes straight in");
          // a new account epoch locks it again
          dev.accountSession.reset({ reason: "test" });
          for (const [k, v] of Object.entries(data)) dev.store.data[k] = plain(v);
          assert.equal(dev.viewers.lockedNow(), true);
        }
      } finally {
        cluster.restore();
      }
    });
  }
}

test("negative controls: Stremio's profiles on, a viewer with no PIN, or one already opened is never forced to choose", async () => {
  const cluster = await createCluster();
  try {
    // Stremio on: its own PIN decides (needsPin), not the away lock
    const on = cluster.device({ whoIsWatching: false, initialData: { viewers: { t: 5, v: { list: ownerList(), current: "u1" } } } });
    on.answer(async () => ctxOf("u1", [{ _id: "u1", name: "Owner", isMaster: true, hasPin: true }, { _id: "pk", name: "Kid" }, { _id: "p2", name: "Sam", hasPin: true }]));
    await on.phone.veraWho();
    assert.equal(on.veraStremio.on(), true);
    assert.equal(on.viewers.stremioLockedAway(on.viewers.current()), false);
    assert.equal((await on.phone.veraWho()).mustChoose, false);
    // the same record with the owner's PIN off: goes straight in
    const noPin = cluster.device({ whoIsWatching: false, initialData: { viewers: { t: 5, v: { list: [{ id: "u1", name: "Owner", stremioId: "u1", stremioMaster: "1" }], current: "u1" } } } });
    noPin.answer(async () => ctxOf("u1", null));
    const w = await noPin.phone.veraWho();
    assert.equal(w.mustChoose, false);
    assert.equal(w.show, false);
    // opened in this run (markOpened): stays open
    const opened = cluster.device({ whoIsWatching: false, initialData: { viewers: { t: 5, v: { list: ownerList(), current: "u1" } } } });
    opened.answer(async () => ctxOf("u1", null));
    await opened.phone.veraWho();
    assert.equal(opened.viewers.lockedNow(), true);
    opened.viewers.markOpened("u1");
    assert.equal(opened.viewers.lockedNow(), false);
    assert.equal((await opened.phone.veraWho()).mustChoose, false);
  } finally {
    cluster.restore();
  }
});

test("signing in again (UserAuthenticated) opens the main profile only, for that account only, until sign-out; a restored session proves nothing", async () => {
  const cluster = await createCluster();
  try {
    const coreEvents = [];
    const emit = (event) => { for (const fn of coreEvents) fn({ name: "CoreEvent", args: { event } }); };
    const dev = cluster.device({ whoIsWatching: false, coreEvents, initialData: { viewers: { t: 5, v: { list: ownerList(), current: "u1" } } } });
    assert.ok(coreEvents.length > 0, "the core-event listener was registered");
    dev.answer(async () => ctxOf("u1", null));
    // a session restored from storage: no UserAuthenticated, nothing proven
    await dev.veraStremio.read();
    assert.equal(dev.viewers.provenId, "");
    assert.equal(dev.viewers.lockedNow(), true);
    // a sign-in typed now: proven once Stremio's page shows that account
    emit("UserAuthenticated");
    assert.equal(dev.viewers.lockedNow(), true, "not before the page shows the account");
    await dev.veraStremio.read();
    assert.equal(dev.viewers.provenId, "u1");
    assert.equal(dev.viewers.lockedNow(), false);
    assert.equal((await dev.phone.veraWho()).mustChoose, false);
    assert.deepEqual(plain(await dev.phone.veraChooseViewer("u1")), { ok: true });
    // only the main profile: another one with a Stremio PIN stays closed
    assert.equal(dev.viewers.proven(dev.viewers.list().list.find((x) => x.id === "p2")), false);
    assert.equal((await dev.phone.veraChooseViewer("p2")).away, true);
    // the opened owner may make the parental PIN
    assert.equal(dev.parentPin.mayCreate(), true);
    // only that account: another one signed in on the page proves nothing for this record
    dev.signIn("u2");
    assert.equal(dev.viewers.proven(dev.viewers.current()), false);
    dev.signIn("u1");
    assert.equal(dev.viewers.proven(dev.viewers.current()), true);
    // sign-out ends it
    emit("UserLoggedOut");
    assert.equal(dev.viewers.provenId, "");
    assert.equal(dev.viewers.proven(dev.viewers.current()), false);
    // a UserAuthenticated for another account binds to that one, never to this record's
    emit("UserAuthenticated");
    dev.signIn("u2");
    dev.answer(async () => ctxOf("u2", null));
    await dev.veraStremio.read();
    assert.notEqual(dev.viewers.provenId, "u1");
  } finally {
    cluster.restore();
  }
});

test("the owner (with a Stremio PIN) can set the parental PIN while Premium is off once opened, never while locked", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ initialData: { viewers: { t: 5, v: { list: [
      { id: "u1", name: "Owner", stremioId: "u1", stremioMaster: "1", stremioPin: "1" },
      { id: "k", name: "Kid", stremioId: "pk", kids: 7 },
    ], current: "u1" } } } });
    dev.answer(async () => ctxOf("u1", null));
    await dev.veraStremio.read();
    assert.match((await dev.phone.veraSetParentPin("1111")).error, /Open Owner first/);
    assert.equal(dev.parentPin.isSet(), false);
    // opened (a sign-in, or Stremio unlocked it before Premium went): may make it
    dev.viewers.signedInNow();
    await dev.veraStremio.read();
    assert.deepEqual(plain(await dev.phone.veraSetParentPin("1111")), { ok: true });
    const storedPin = dev.store.get("parentPin", null);
    assert.match(String(storedPin), /^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.equal((await dev.parentPin.verify("1111", storedPin)).ok, true);
    assert.equal((await dev.parentPin.verify("2222", storedPin)).ok, false);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 7. No lock left without a PIN
// -------------------------------------------------------------------------------------------------

test("removing the parental PIN on the computer takes 'Ask for the PIN' off everywhere; the other device can open that viewer", async () => {
  const cluster = await createCluster();
  try {
    const hash = await sha("1234");
    const data = {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "L", name: "Locked", veraPin: "1" }], current: "main" } },
      parentPin: { t: 5, v: hash },
    };
    const desk = cluster.device({ initialData: data });
    const tv = cluster.device({ initialData: data });
    await desk.sync();
    await tv.sync();
    desk.ctx.window.StremioEnhancedAPI = { showPrompt: async () => "", showAlert: async () => {} };
    assert.equal(await desk.parentPin.set(), true);
    assert.equal(desk.parentPin.isSet(), false);
    assert.equal(desk.v().list.find((x) => x.id === "L").veraPin, "");
    await desk.sync();
    await tv.sync();
    assert.equal(tv.parentPin.isSet(), false);
    assert.equal(tv.parentPin.removed(), true);
    assert.equal(tv.viewers.pinLocked(tv.v().list.find((x) => x.id === "L")), false);
    assert.deepEqual(plain(await tv.phone.veraChooseViewer("L")), { ok: true });
    assert.deepEqual(plain(await tv.phone.veraSaveProfile("L", { name: "Open" })), { ok: true });
  } finally {
    cluster.restore();
  }
});

test("a lock an older client left after the PIN was removed is inert; a new PIN over no PIN clears stale locks", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "L", name: "Locked", veraPin: "1" }], current: "L" } },
      parentPin: { t: 9, v: null },
    } });
    assert.equal(dev.viewers.lockedNow(), false);
    assert.equal((await dev.phone.veraWho()).mustChoose, false);
    assert.deepEqual(plain(await dev.phone.veraChooseViewer("main")), { ok: true });
    assert.deepEqual(plain(await dev.phone.veraSetParentPin("2468")), { ok: true });
    assert.equal(dev.v().list.find((x) => x.id === "L").veraPin, "");
    // the TV's Remove PIN goes through parentPin.put too
    const manage = readFileSync(resolve(repoRoot, "vera/tv2/who/manage.js"), "utf8");
    assert.match(manage, /parentPin\.put\(hash\)[^]*?if \(!clean\) \{[^]*?put\(null\)/);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 8. A deleted viewer's own data
// -------------------------------------------------------------------------------------------------

test("a deleted viewer's progress, hidden, dismissed and Home are cleared on every device once synced; nothing else is", async () => {
  const cluster = await createCluster();
  try {
    await seed(cluster, "u2", [["hidden:v_del", [{ key: "movie:tt42" }]]]); // another account's viewer of that id
    const own = (id) => ({
      [`hidden:${id}`]: { t: 5, v: [{ key: "movie:" + id }] },
      [`progress:${id}`]: { t: 5, v: { "tt1": { at: 10 } } },
      [`cwDismissed:${id}`]: { t: 5, v: { tt1: 1 } },
      [`homeLayout:${id}`]: { t: 5, v: { rows: ["a"] } },
      [`libraryCategories:${id}`]: { t: 5, v: { list: [{ id: "c1", name: "Comfort", ids: ["tt1"] }] } },
    });
    const a = cluster.device({ initialData: {
      viewers: { t: 5, v: {
        list: [{ id: "main", name: "Me" }, { id: "v_del", name: "Del" }, { id: "v_keep", name: "Keep" }],
        veraOutside: [{ id: "v_aside", name: "Aside" }], current: "main",
      } },
      ...own("v_del"), ...own("v_keep"), ...own("v_aside"), ...own("main"),
      "watchMarks:v_del_devA": { t: 5, v: { tt1: 1 } },
      "watchMarks:v_keep_devA": { t: 5, v: { tt1: 1 } },
    } });
    await a.sync();
    assert.ok(cluster.stored("u1", "progress:v_del"));
    const b = cluster.device();
    await b.sync();
    assert.deepEqual(b.hidden("v_del"), ["movie:v_del"]);
    a.viewers.remove("v_del");
    // not confirmed yet (the deletion hasn't gone up): nothing cleared
    assert.deepEqual(plain(a.cloudSync.purgeDeleted()), []);
    assert.deepEqual(a.hidden("v_del"), ["movie:v_del"]);
    await a.cloudSync.run(); // the deletion goes up, then its data is cleared here
    assert.deepEqual(a.hidden("v_del"), []);
    await a.cloudSync.run(); // the cleared keys go up
    for (const k of ["hidden:v_del", "progress:v_del", "cwDismissed:v_del", "homeLayout:v_del", "libraryCategories:v_del", "watchMarks:v_del_devA"]) {
      assert.equal(cluster.stored("u1", k), null, k);
    }
    for (const id of ["main", "v_keep", "v_aside"]) {
      assert.deepEqual(cluster.stored("u1", "hidden:" + id).v.map((x) => x.key), ["movie:" + id], id);
      assert.ok(cluster.stored("u1", "progress:" + id), id);
      assert.ok(cluster.stored("u1", "libraryCategories:" + id), id);
    }
    assert.ok(cluster.stored("u1", "watchMarks:v_keep_devA"));
    assert.deepEqual(cluster.stored("u2", "hidden:v_del").v.map((x) => x.key), ["movie:tt42"]);
    // the device that had it, and a fresh one
    await b.cloudSync.run();
    assert.deepEqual(b.hidden("v_del"), []);
    assert.deepEqual(b.hidden("v_keep"), ["movie:v_keep"]);
    const fresh = cluster.device();
    await fresh.sync();
    assert.deepEqual(fresh.hidden("v_del"), []);
    assert.equal(fresh.store.get("progress:v_del", null), null);
    assert.deepEqual(fresh.hidden("v_keep"), ["movie:v_keep"]);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 8b. Library categories (main quest Phase 4): one synced key a viewer
// -------------------------------------------------------------------------------------------------

test("Library categories are each viewer's own: saved for one, never seen by another, and synced to the same viewer only", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }], current: "main" } },
    } });
    await a.sync();
    const saved = plain(a.libraryCategories.save([{ id: "c1", name: "  Comfort   films ", ids: ["tt1", "tt2", "tt1"] }, { id: "c1", name: "Twin" }, { id: "bad id!", name: "x" }, { id: "c2", name: "" }]));
    assert.deepEqual(saved, [{ id: "c1", name: "Comfort films", ids: ["tt1", "tt2"] }], "cleaned: trimmed name, unique ids, bad and repeated entries out");
    assert.deepEqual(plain(a.libraryCategories.list("main")), saved);
    assert.deepEqual(plain(a.libraryCategories.list("v2")), [], "another viewer on the same device has none");
    a.viewers.select("v2");
    assert.equal(a.viewers.current().id, "v2");
    assert.deepEqual(plain(a.libraryCategories.list()), [], "the current viewer's list follows the switch");
    a.libraryCategories.save([{ id: "k1", name: "Cartoons", ids: ["tt9"] }]);
    await a.sync();
    assert.deepEqual(cluster.stored("u1", "libraryCategories:main").v.list.map((c) => c.name), ["Comfort films"]);
    assert.deepEqual(cluster.stored("u1", "libraryCategories:v2").v.list.map((c) => c.name), ["Cartoons"]);
    const b = cluster.device();
    await b.sync();
    assert.deepEqual(plain(b.libraryCategories.list("main")), saved, "another device gets Me's under Me");
    assert.deepEqual(plain(b.libraryCategories.list("v2")).map((c) => c.ids), [["tt9"]], "and Two's under Two");
    // emptied: the key is cleared everywhere (null), not left as an empty list
    b.libraryCategories.save([], "v2");
    await b.sync();
    await a.sync();
    assert.equal(cluster.stored("u1", "libraryCategories:v2"), null);
    assert.deepEqual(plain(a.libraryCategories.list("v2")), []);
  } finally {
    cluster.restore();
  }
});

test("Library categories never cross accounts: another account signing in on the device neither sees nor uploads them", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v2", name: "Two" }], current: "main" } } } });
    await a.sync();
    a.libraryCategories.save([{ id: "c1", name: "Secret shelf", ids: ["tt1"] }]);
    cluster.offline = true;
    await a.cloudSync.run(); // (still queued: never reached u1's service)
    cluster.offline = false;
    // u2 signs in on the same device (its viewer is also "main")
    a.local.set("profile", profileOf("u2"));
    const b = cluster.device({ local: a.local });
    b.cloudSync.reconcileAccount();
    b.cloudSync.loadQueue();
    await b.sync();
    assert.equal(cluster.stored("u2", "libraryCategories:main"), null, "u1's categories never reach u2's account");
    assert.deepEqual(plain(b.libraryCategories.list("main")), [], "and u2's main doesn't see them");
  } finally {
    cluster.restore();
  }
});

test("purge spares a viewer in the list (renamed), one set aside, and one joined to another id: never confirmed deletions", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v1", name: "One" }, { id: "v3", name: "Kid" }], veraOutside: [{ id: "v2", name: "Two" }], current: "main" } },
      "hidden:v1": { t: 5, v: [{ key: "movie:1" }] },
      "hidden:v2": { t: 5, v: [{ key: "movie:2" }] },
      "hidden:v3": { t: 5, v: [{ key: "movie:3" }] },
    } });
    a.viewers.rename("v1", "Uno");
    await a.sync();
    // another device made the same Kid apart, with a smaller id: v3 is joined to it (its data moves there)
    const b = cluster.device({ initialData: { viewers: { t: Date.now(), v: { list: [{ id: "main", name: "Me" }, { id: "v0", name: "kid" }], current: "main" } } } });
    await b.sync();
    a.cloudSync.notePurge("v1");
    a.cloudSync.notePurge("v2");
    a.cloudSync.notePurge("v3");
    await a.sync();
    assert.deepEqual(plain(a.cloudSync.purgeDeleted()), []);
    assert.ok(a.v().list.some((x) => x.id === "v1" && x.name === "Uno"));
    assert.deepEqual(a.hidden("v1"), ["movie:1"]);
    assert.deepEqual(a.hidden("v2"), ["movie:2"]);
    assert.deepEqual(a.hidden("v0"), ["movie:3"]);
    assert.deepEqual(plain(a.cloudSync.pendingPurge()), []);
    assert.deepEqual(cluster.stored("u1", "hidden:v1").v.map((x) => x.key), ["movie:1"]);
    assert.deepEqual(cluster.stored("u1", "hidden:v2").v.map((x) => x.key), ["movie:2"]);
  } finally {
    cluster.restore();
  }
});

test("signed out (a guest's device): a deleted viewer's data is cleared at once, nothing waits for a sync", async () => {
  const cluster = await createCluster();
  try {
    const g = cluster.device({ user: null, initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }, { id: "v1", name: "One" }], current: "main" } },
      "hidden:v1": { t: 5, v: [{ key: "movie:1" }] },
      "hidden:main": { t: 5, v: [{ key: "movie:0" }] },
    } });
    g.viewers.remove("v1");
    assert.deepEqual(g.hidden("v1"), []);
    assert.deepEqual(g.hidden("main"), ["movie:0"]);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 9. veraStremio.create
// -------------------------------------------------------------------------------------------------

const OWNER = { _id: "u1", name: "Owner", isMaster: true, selected: true };

for (const twin of [false, true]) {
  test(twin
    ? "veraStremio.create: two new profiles named New (another device too) can't be told apart: no id, nothing edited"
    : "veraStremio.create: 'Other' from another device lands first: the id returned is New's", async () => {
    const cluster = await createCluster();
    try {
      let step = 0;
      const dev = cluster.device({ dispatch: () => { step = 1; } });
      const other = { _id: "p_other", name: "Other" };
      const made = { _id: "p_new", name: "New" };
      dev.answer(async () => ctxOf("u1", step === 0 ? [OWNER] : step++ === 1 ? [OWNER, other] : [OWNER, other, made, ...(twin ? [{ _id: "p_new2", name: "new" }] : [])]));
      await dev.veraStremio.read();
      assert.equal(dev.veraStremio.on(), true);
      dev.ctx.setTimeout = (f, ms) => { if (ms === 300) queueMicrotask(f); return 0; };
      const r = plain(await dev.veraStremio.create("New"));
      assert.equal(r.ok, true);
      if (twin) assert.equal(r.id, null);
      else {
        const x = dev.v().list.find((y) => y.id === r.id);
        assert.ok(x, JSON.stringify(r));
        assert.equal(x.stremioId, "p_new");
        assert.equal(x.name, "New");
      }
    } finally {
      cluster.restore();
    }
  });
}

// -------------------------------------------------------------------------------------------------
// The iPhone's tests hold what the page really answers
// -------------------------------------------------------------------------------------------------

test("the iPhone's unit tests and made-up accounts say who's watching just as the page does", async () => {
  const cluster = await createCluster();
  try {
    const adult = { id: "main", name: "Sam", colour: "#3f7a68" };
    const other = { id: "two", name: "Alexandria", colour: "#7a4a3f" };
    const answers = async (list, extra = {}, options = {}) => {
      const dev = cluster.device({ ...options, initialData: { viewers: { t: 5, v: { list, current: list[0].id } }, ...extra } });
      if (list[0].kids) dev.ctx.restrict.kidsAge = () => list[0].kids;
      return { who: plain(await dev.phone.veraWho()), profiles: plain(await dev.phone.veraProfiles()) };
    };
    const pin = { parentPin: { t: 5, v: await sha("1234") } };
    const real = {
      alone: await answers([adult]),
      pin: await answers([adult], pin),
      locked: await answers([{ ...adult, veraPin: "1" }], pin),
      kids: await answers([{ ...adult, kids: 7 }]),
      two: await answers([adult, other]),
      twoUnasked: await answers([adult, other], {}, { whoIsWatching: false }),
    };
    // (what may open offline next time: an adult alone, without a PIN)
    assert.deepEqual(Object.entries(real).filter(([, a]) => a.profiles.instantHomeSafe).map(([name]) => name), ["alone"]);
    for (const { who } of Object.values(real)) assert.equal("instantHomeSafe" in who, false, "veraWho never says it");

    const swift = readFileSync(resolve(repoRoot, "ios/Tests/Unit/SettingsTests.swift"), "utf8");
    for (const [name, { who, profiles }] of Object.entries(real)) {
      for (const [method, answer] of [["veraWho", who], ["veraProfiles", profiles]]) {
        const text = JSON.stringify(answer);
        assert.ok(swift.includes(`#"""\n        ${text}\n        """#`), `SettingsTests.swift needs phone.${method}'s answer (${name}):\n${text}`);
      }
    }

    const folder = resolve(repoRoot, "ios/Tests/Fixtures");
    const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);
    const merge = (a, b) => {
      const out = { ...a };
      for (const [k, v] of Object.entries(b)) out[k] = isObject(v) && isObject(a[k]) ? merge(a[k], v) : v;
      return out;
    };
    const load = (file) => {
      const { from, ...own } = JSON.parse(readFileSync(resolve(folder, file), "utf8"));
      return from ? merge(load(from), own) : own;
    };
    const keys = (o) => Object.keys(o).filter((k) => !k.startsWith("$")).sort();
    let seen = 0;
    for (const file of readdirSync(folder)) {
      const { dx = {} } = load(file);
      const viewers = dx["phone.viewers"], who = dx["phone.veraWho"], profiles = dx["phone.veraProfiles"];
      if (!viewers || viewers.$error) continue;
      seen++;
      assert.ok(who && profiles, `${file}: the start asks phone.veraProfiles`);
      assert.deepEqual(keys(who), keys(real.alone.who), file);
      assert.deepEqual(keys(profiles), keys(real.alone.profiles), file);
      for (const p of profiles.list) {
        assert.deepEqual(keys(p), keys(real.alone.profiles.list[0]), `${file}: ${p.name}`);
        assert.ok([0, 7, 12, 15].includes(p.kids), `${file}: ${p.name}'s age`);
      }
      for (const key of keys(who)) assert.equal(profiles[key], who[key], `${file}: ${key}`);
      assert.equal(profiles.current, viewers.current, file);
      assert.deepEqual(profiles.list.map((p) => [p.id, p.name, p.colour, p.kids > 0]), viewers.list.map((v) => [v.id, v.name, v.colour, v.kids]), file);
      const alone = profiles.list.length === 1 && profiles.list.every((p) => !p.pinToOpen && !p.stremioPin && !p.kids);
      assert.equal(profiles.instantHomeSafe, !profiles.show && !profiles.pinSet && alone, file);
    }
    assert.ok(seen > 50, String(seen));
  } finally {
    cluster.restore();
  }
});
