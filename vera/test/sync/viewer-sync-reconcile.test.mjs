// Regression tests for stale-device viewers overwrite prevention & base-checked sync (ViewerSyncSpec.lean):
//   Layer 1: veraStremio.reconcile / putBack / veraHere save via { mirror: true } without bumping t or marking dirty.
//   Layer 2: syncMerge.viewerFields merges newly reconciled viewers (absent from base) without dropping kids/VERA_LOOK.
//   Layer 3: Sync Worker skips behind keys per-key (never fails the rest of the batch), enforces REQUIRE_BASE
//            (viewers, veraMoods:*) even when e.b is omitted, enforces b=0 on all SYNC_BASED keys from REV 151+,
//            preserves REV 106-150 compatibility (no 426 bricking / no dropped unbased kidsAllow/hidden edits),
//            and blocks concurrent unbased races in SQLite atomic CAS.
//   H1/H1′:  Unbased kidsAllow/hidden:* edits merge & recover via b=0 -> behind, while plain receives without base
//            adopt newer server removals and null deletions cleanly (and with-base null deletions stay null).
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
const plain = (x) => JSON.parse(JSON.stringify(x));

async function createCluster({ wrapDb = null } = {}) {
  const { default: worker } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/worker.js")));
  const { d1 } = await import(pathToFileURL(resolve(repoRoot, "tools/profile-sync/d1-sqlite.mjs")));
  const rawDb = d1();
  const db = wrapDb ? wrapDb(rawDb) : rawDb;
  const env = syncEnv(db);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url) === "https://api.strem.io/api/getUser"
      ? Response.json({ result: { _id: "u1", email: "u1@example.com" } })
      : realFetch(url, init);

  const rawPost = async (body) => {
    const res = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://vera-web-cxg.pages.dev",
        Authorization: "Stremio key-u1",
      },
      body: JSON.stringify(body),
    }), env);
    return { status: res.status, json: await res.json() };
  };

  const sent = [];
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).entries);
    return worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { ...init.headers, Origin: "https://vera-web-cxg.pages.dev" },
      body: init.body,
    }), env);
  };

  const code = [
    pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
    pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
    pick("  const syncMerge = {", "  const cloudSync = {"),
    pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
    pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */") + "\n",
  ].join("\n");

  const device = ({ clockOffset = 0, syncedBefore = false, sinceCursor = null, initialViewers = null, initialData = null, customFetch = null } = {}) => {
    const local = new Map([
      ["profile", JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } })],
      ["dxbi.syncAccount", "u1"],
    ]);
    if (sinceCursor != null) local.set("vera.syncSince:u1", String(sinceCursor));
    else if (syncedBefore) local.set("vera.syncSince:u1", String(Date.now() + clockOffset - 86400000));
    const noop = () => {};
    let offset = clockOffset;
    class FakeDate extends Date {
      static now() { return Date.now() + offset; }
    }
    const ctx = {
      __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
      PLUGIN_KEY: "dxbi",
      settings: { profileSync: true },
      window: {},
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
      core: () => ({ getState: async () => null, dispatch: () => false }),
      VIEWER_COLOURS: ["#e50914", "#2f80ff", "#1db954", "#f5a524"],
      fetch: customFetch || fetch,
      AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error,
      TextEncoder, TextDecoder, crypto,
      Date: FakeDate,
      setTimeout: () => 0, clearTimeout: noop,
      log: noop, scheduleSync: noop, applyAccent: noop,
    };
    runWithApiKeys(`${code}\nthis.store = store; this.cloudSync = cloudSync; this.viewers = viewers; this.syncMerge = syncMerge; this.veraStremio = veraStremio;`, ctx);
    if (initialViewers) ctx.store.data.viewers = plain(initialViewers);
    if (initialData) {
      for (const [k, v] of Object.entries(initialData)) ctx.store.data[k] = plain(v);
    }
    return {
      ...ctx,
      local,
      advance(ms) { offset += ms; },
    };
  };

  return {
    device,
    rawPost,
    sent,
    rawDb,
    stored(key) {
      const row = rawDb.dump().find((r) => r.account === "u1" && r.k === key);
      return row ? { t: row.t, s: row.s, v: JSON.parse(row.v) } : null;
    },
    storedViewers() {
      const row = rawDb.dump().find((r) => r.account === "u1" && r.k === "viewers");
      return row ? { t: row.t, v: JSON.parse(row.v) } : null;
    },
    restore() { globalThis.fetch = realFetch; },
  };
}

test("Layer 1: stale device running veraStremio.reconcile before sync cannot overwrite newer server profile pics/accents (with or without base)", async () => {
  for (const withBase of [false, true]) {
    const cluster = await createCluster();
    try {
      const tOld = Date.now() - 3 * 86400000;
      const tNew = Date.now() - 3600000;
      const serverDoc = {
        list: [
          {
            id: "main", name: "Oldales", colour: "#e50914", stremioId: "u1", stremioMaster: "1", stremioAvatar: 10,
            avatarColour: "#e50914", icon: "", accent: "poster", avatarImage: "https://img.example/new-oldales.png",
          },
          {
            id: "p_test", name: "test", colour: "#1db954", stremioId: "p_test", stremioAvatar: 6,
            avatarColour: "#1db954", icon: "", accent: "poster", avatarImage: "https://www.stremio.com/images/avatars/avatar-6.png",
          },
          {
            id: "p_keester", name: "Keester", colour: "#f5a524", stremioId: "p_keester", stremioAvatar: 3,
            kids: 7, avatarImage: "https://img.example/keester.png", accent: "poster",
          },
        ],
        current: "main",
      };
      const seed = await cluster.rawPost({ since: 0, entries: [{ k: "viewers", t: tNew, v: serverDoc }], protocol: 2 });
      assert.equal(seed.status, 200);

      const staleDoc = {
        list: [
          {
            id: "main", name: "Oldales", colour: "#e50914", stremioId: "u1", stremioMaster: "1", stremioAvatar: 10,
            avatarColour: "#f5a524", icon: "", accent: "", avatarImage: "https://img.example/old-oldales.jpg",
          },
          {
            id: "p_test", name: "test", colour: "#2f80ff", stremioId: "p_test", stremioAvatar: 0,
            avatarColour: "#1db954", icon: "", accent: "", avatarImage: "https://www.stremio.com/images/avatars/avatar-0.png",
          },
        ],
        current: "main",
      };
      const staleDevice = cluster.device({
        syncedBefore: true,
        initialViewers: withBase
          ? { t: tOld, v: staleDoc, base: { t: tOld, v: staleDoc } }
          : { t: tOld, v: staleDoc },
      });

      staleDevice.veraStremio.reconcile([
        { _id: "u1", name: "Oldales", isMaster: true, avatar: 10, selected: false },
        { _id: "p_test", name: "test", isMaster: false, avatar: 6, selected: true },
        { _id: "p_keester", name: "Keester", isMaster: false, avatar: 3, selected: false },
      ]);

      assert.equal(staleDevice.store.data.viewers.t, tOld, `withBase=${withBase}: reconcile must preserve stale timestamp`);
      assert.equal(staleDevice.cloudSync.dirty.has("viewers"), false, `withBase=${withBase}: reconcile must not queue upload`);

      await staleDevice.cloudSync.run();
      await staleDevice.cloudSync.run();

      for (const doc of [plain(staleDevice.viewers.list()), cluster.storedViewers().v]) {
        const oldales = doc.list.find((x) => x.id === "main");
        const testV = doc.list.find((x) => x.id === "p_test");
        const keester = doc.list.find((x) => x.id === "p_keester");
        assert.equal(oldales.avatarImage, "https://img.example/new-oldales.png", `withBase=${withBase}`);
        assert.equal(oldales.avatarColour, "#e50914", `withBase=${withBase}`);
        assert.equal(oldales.accent, "poster", `withBase=${withBase}`);
        assert.equal(testV.avatarImage, "https://www.stremio.com/images/avatars/avatar-6.png", `withBase=${withBase}`);
        assert.equal(testV.accent, "poster", `withBase=${withBase}`);
        assert.equal(keester.kids, 7, `withBase=${withBase}`);
        assert.equal(keester.avatarImage, "https://img.example/keester.png", `withBase=${withBase}`);
        assert.equal(keester.accent, "poster", `withBase=${withBase}`);
      }
    } finally {
      cluster.restore();
    }
  }
});

test("Layer 1: fresh reconcile/putBack/veraHere use t=1 and stay clean, while intentional setLook still bumps t and syncs", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ syncedBefore: false });
    dev.veraStremio.reconcile([{ _id: "u1", name: "Oldales", isMaster: true, avatar: 10, selected: true }]);
    assert.equal(dev.store.data.viewers.t, 1, "fresh reconcile uses t=1, not Date.now()");
    assert.equal(dev.cloudSync.dirty.has("viewers"), false);

    dev.store.data.viewers.v.veraOutside = [{ id: "vlocal", name: "Local" }];
    dev.veraStremio.putBack();
    assert.equal(dev.store.data.viewers.t, 1, "putBack preserves t");
    assert.equal(dev.cloudSync.dirty.has("viewers"), false);

    dev.viewers.veraHere("vlocal");
    assert.equal(dev.store.data.viewers.t, 1, "veraHere preserves t");
    assert.equal(dev.cloudSync.dirty.has("viewers"), false);

    await dev.cloudSync.run();
    await dev.cloudSync.run();
    assert.equal(cluster.storedViewers().t, 1);

    dev.viewers.setLook("main", { avatarImage: "https://img.example/picked.png", accent: "poster" });
    assert.ok(dev.store.data.viewers.t > 1, "intentional setLook advances t");
    assert.equal(dev.cloudSync.dirty.has("viewers"), true);
    await dev.cloudSync.run();
    const saved = cluster.storedViewers().v.list.find((x) => x.id === "main");
    assert.equal(saved.avatarImage, "https://img.example/picked.png");
    assert.equal(saved.accent, "poster");
  } finally {
    cluster.restore();
  }
});

test("Layer 2: newly reconciled viewer absent from base keeps server kids/look even when local device edited another viewer concurrently", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device();
    const b = cluster.device();
    const initial = {
      list: [
        { id: "main", name: "Oldales", stremioId: "u1", stremioMaster: "1", avatarImage: "https://img.example/v1.png" },
        { id: "p_sam", name: "Sam", stremioId: "p_sam", avatarImage: "https://img.example/sam.png" },
      ],
      current: "main",
    };
    a.store.set("viewers", initial);
    await a.cloudSync.run();
    await a.cloudSync.run();
    await b.cloudSync.run();

    a.advance(10_000);
    a.veraStremio.reconcile([
      { _id: "u1", name: "Oldales", isMaster: true, selected: true },
      { _id: "p_sam", name: "Sam", isMaster: false, selected: false },
      { _id: "p_keester", name: "Keester", isMaster: false, selected: false },
    ]);
    a.viewers.setKids("p_keester", 7);
    a.viewers.setLook("p_keester", { avatarImage: "https://img.example/keester.png", accent: "poster" });
    await a.cloudSync.run();

    b.advance(60_000);
    b.veraStremio.reconcile([
      { _id: "u1", name: "Oldales", isMaster: true, selected: true },
      { _id: "p_sam", name: "Sam", isMaster: false, selected: false },
      { _id: "p_keester", name: "Keester", isMaster: false, selected: false },
    ]);
    b.viewers.setLook("main", { avatarImage: "https://img.example/v2.png" });

    await b.cloudSync.run();
    await b.cloudSync.run();
    await a.cloudSync.run();

    for (const d of [a, b]) {
      const list = plain(d.viewers.list()).list;
      assert.equal(list.find((x) => x.id === "main").avatarImage, "https://img.example/v2.png", "B's Oldales edit survives");
      const keester = list.find((x) => x.id === "p_keester");
      assert.equal(keester.kids, 7, "A's Keester kids setting survives");
      assert.equal(keester.avatarImage, "https://img.example/keester.png", "A's Keester avatarImage survives");
      assert.equal(keester.accent, "poster", "A's Keester accent survives");
    }

    b.advance(5_000);
    b.viewers.setKids("p_keester", 0);
    await b.cloudSync.run();
    await a.cloudSync.run();
    assert.equal(a.viewers.list().list.find((x) => x.id === "p_keester").kids, undefined, "intentional kids removal propagates");
  } finally {
    cluster.restore();
  }
});

test("H1 + P6: real client without base editing kidsAllow/hidden:main in a mixed batch with progress:main (aged past 60s) writes progress immediately and converges merged lists", async () => {
  const cluster = await createCluster();
  try {
    const oldT = Date.now() - 10 * 60_000;
    await cluster.rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
      .bind("u1", "kidsAllow", oldT, JSON.stringify(["movie:tt_server"]), oldT).run();
    await cluster.rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
      .bind("u1", "hidden:main", oldT, JSON.stringify([{ key: "movie:tt_h1", type: "movie", id: "tt_h1" }]), oldT).run();

    const dev = cluster.device({
      sinceCursor: Date.now() - 1_000,
      initialData: {
        kidsAllow: { t: oldT, v: ["movie:tt_server"] },
        "hidden:main": { t: oldT, v: [{ key: "movie:tt_h1", type: "movie", id: "tt_h1" }] },
      },
    });

    dev.store.set("kidsAllow", ["movie:tt_server", "movie:tt_local"]);
    dev.store.set("hidden:main", [
      { key: "movie:tt_h1", type: "movie", id: "tt_h1" },
      { key: "movie:tt_h2", type: "movie", id: "tt_h2" },
    ]);
    dev.store.set("progress:main", { tt99: { t: 42, d: 100, at: Date.now() } });

    // Run 0: progress:main commits immediately; kidsAllow & hidden:main send b=0 -> behind -> merge & re-queue
    await dev.cloudSync.run();
    const firstSent = cluster.sent.at(-1);
    assert.equal(firstSent.find((e) => e.k === "kidsAllow").b, 0);
    assert.equal(firstSent.find((e) => e.k === "hidden:main").b, 0);
    assert.equal(cluster.stored("progress:main").v.tt99.t, 42, "unrelated progress:main committed in same batch");
    assert.equal(dev.cloudSync.dirty.has("kidsAllow"), true);
    assert.equal(dev.cloudSync.dirty.has("hidden:main"), true);
    assert.equal(dev.store.data.kidsAllow.base.t, oldT);
    assert.equal(dev.store.data["hidden:main"].base.t, oldT);

    // Run 1: sends with b=oldT -> accepted
    await dev.cloudSync.run();
    assert.equal(dev.cloudSync.dirty.size, 0);
    assert.deepEqual(cluster.stored("kidsAllow").v.sort(), ["movie:tt_local", "movie:tt_server"]);
    assert.deepEqual(cluster.stored("hidden:main").v.map((x) => x.key).sort(), ["movie:tt_h1", "movie:tt_h2"]);
  } finally {
    cluster.restore();
  }
});

test("H1′ + P3/P4/P5: plain receive without base adopts newer server removals and null deletions (and with-base null stays null without re-upload)", async () => {
  const cluster = await createCluster();
  try {
    const tOld = Date.now() - 120_000;
    const tNew = Date.now() - 10_000;
    // Server has:
    //  - kidsAllow with movie:b removed by another device (P3)
    //  - hidden:v_del_nobase set to null after viewer deletion (P5)
    //  - hidden:v_del_withbase set to null after viewer deletion (P4)
    await cluster.rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
      .bind("u1", "kidsAllow", tNew, JSON.stringify(["movie:a"]), tNew).run();
    await cluster.rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
      .bind("u1", "hidden:v_del_nobase", tNew, JSON.stringify(null), tNew).run();
    await cluster.rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
      .bind("u1", "hidden:v_del_withbase", tNew, JSON.stringify(null), tNew).run();

    const dev = cluster.device({
      sinceCursor: tOld,
      initialData: {
        kidsAllow: { t: tOld, v: ["movie:a", "movie:b"] }, // NO base, NO local edits
        "hidden:v_del_nobase": { t: tOld, v: [{ key: "movie:x" }] }, // NO base, NO local edits
        "hidden:v_del_withbase": {
          t: tOld,
          v: [{ key: "movie:y" }],
          base: { t: tOld, v: [{ key: "movie:y" }] },
        },
      },
    });

    await dev.cloudSync.run();
    assert.deepEqual(plain(dev.store.get("kidsAllow")), ["movie:a"], "P3: parent removal sticks on unbased device");
    assert.equal(dev.store.get("hidden:v_del_nobase"), null, "P5: null deletion sticks on unbased device");
    assert.equal(dev.store.get("hidden:v_del_withbase"), null, "P4: null deletion stays null (not []) with base");
    assert.equal(dev.cloudSync.dirty.size, 0, "no bogus re-uploads queued");

    // Second run sends nothing and server keeps exact removals & nulls
    const beforeCount = cluster.sent.length;
    await dev.cloudSync.run();
    assert.deepEqual(cluster.sent[beforeCount], [], "nothing re-uploaded");
    assert.deepEqual(cluster.stored("kidsAllow").v, ["movie:a"]);
    assert.equal(cluster.stored("hidden:v_del_nobase").v, null);
    assert.equal(cluster.stored("hidden:v_del_withbase").v, null);
  } finally {
    cluster.restore();
  }
});

test("Layer 3 + M1′ (P1/P2): per-key REQUIRE_BASE protects viewers/veraMoods without blocking progress or breaking REV 106-150 unbased clients", async () => {
  const cluster = await createCluster();
  try {
    const t1 = Date.now() - 10 * 60_000;
    const t2 = Date.now();
    const realViewers = {
      list: [{ id: "main", name: "Oldales", avatarImage: "https://img.example/good.png", accent: "poster" }],
      current: "main",
    };

    // Initial writes without b succeed on empty account
    const init = await cluster.rawPost({
      since: 0,
      protocol: 2,
      entries: [
        { k: "viewers", t: t1, v: realViewers },
        { k: "veraMoods:main", t: t1, v: { custom: [], favorites: ["cozy"], pinnedHome: [] } },
        { k: "hidden:main", t: t1, v: [{ key: "movie:h1" }] },
      ],
    });
    assert.equal(init.status, 200);

    // P1/P2: Simulate a REV 150 client (omits b when local entry has no base) sending a mixed batch
    // containing viewers + hidden:main (both without b) AND progress:main:
    //  - HTTP 200 (never 426!)
    //  - progress:main commits immediately
    //  - viewers is rejected per-key as behind (D1 untouched!) and echoed so REV 106-150 records base & recovers
    //  - hidden:main keeps LWW compat for REV 106-150 (not dropped, not 426)
    const staleViewers = {
      list: [{ id: "main", name: "Oldales", avatarImage: "https://img.example/stale.jpg", accent: "" }],
      current: "main",
    };
    const rev150Mixed = await cluster.rawPost({
      since: t2 + 120_000,
      protocol: 2,
      entries: [
        { k: "viewers", t: t2, v: staleViewers },
        { k: "veraMoods:main", t: t2, v: { custom: [], favorites: [], pinnedHome: [] } },
        { k: "hidden:main", t: t2, v: [{ key: "movie:h1" }, { key: "movie:h2" }] },
        { k: "progress:main", t: t2, v: { tt55: { t: 99, d: 200, at: t2 } } },
      ],
    });
    assert.equal(rev150Mixed.status, 200, "mixed batch must never fail with 426");
    assert.deepEqual(rev150Mixed.json.entries.map((e) => e.k).sort(), ["veraMoods:main", "viewers"], "only REQUIRE_BASE keys echoed as behind");
    assert.equal(cluster.storedViewers().v.list[0].avatarImage, "https://img.example/good.png", "D1 viewers protected from unbased overwrite");
    assert.deepEqual(cluster.stored("veraMoods:main").v.favorites, ["cozy"], "D1 veraMoods protected from unbased overwrite");
    assert.equal(cluster.stored("progress:main").v.tt55.t, 99, "progress:main committed in same batch");
    assert.deepEqual(cluster.stored("hidden:main").v.map((x) => x.key), ["movie:h1", "movie:h2"], "REV 106-150 unbased hidden:* not silently lost");

    // REV 151+ sends b=0 on hidden:main and kidsAllow -> Worker echoes as behind (full merge protection)
    const rev151Zero = await cluster.rawPost({
      since: t2 + 120_000,
      protocol: 2,
      entries: [{ k: "hidden:main", t: t2 + 5, b: 0, v: [{ key: "movie:h3" }] }],
    });
    assert.equal(rev151Zero.status, 200);
    assert.equal(rev151Zero.json.entries.length, 1);
    assert.equal(rev151Zero.json.entries[0].k, "hidden:main");
    assert.deepEqual(cluster.stored("hidden:main").v.map((x) => x.key), ["movie:h1", "movie:h2"], "b=0 did not overwrite hidden:main");

    // Up-to-date base b=t1 on viewers succeeds
    const ok = await cluster.rawPost({
      since: 0,
      protocol: 2,
      entries: [{
        k: "viewers",
        t: t2 + 10,
        b: t1,
        v: { list: [{ id: "main", name: "Oldales", avatarImage: "https://img.example/updated.png", accent: "poster" }], current: "main" },
      }],
    });
    assert.equal(ok.status, 200);
    assert.equal(cluster.storedViewers().v.list[0].avatarImage, "https://img.example/updated.png");
  } finally {
    cluster.restore();
  }
});

test("L3: SQLite atomic CAS race guard blocks concurrent unbased viewers insert and echoes winning row via behind", async () => {
  const tConcurrent = Date.now() - 1_000;
  const concurrentViewers = {
    list: [{ id: "main", name: "Oldales", avatarImage: "https://img.example/winner.png", accent: "poster" }],
    current: "main",
  };
  let injected = false;
  const cluster = await createCluster({
    wrapDb(rawDb) {
      return {
        dump: () => rawDb.dump(),
        prepare: (sql) => rawDb.prepare(sql),
        async batch(stmts) {
          if (!injected) {
            injected = true;
            await rawDb.prepare("INSERT INTO entries(account,k,t,v,s) VALUES (?,?,?,?,?)")
              .bind("u1", "viewers", tConcurrent, JSON.stringify(concurrentViewers), tConcurrent).run();
          }
          return rawDb.batch(stmts);
        },
      };
    },
  });
  try {
    const staleViewers = {
      list: [{ id: "main", name: "Oldales", avatarImage: "https://img.example/racer.jpg", accent: "" }],
      current: "main",
    };
    const res = await cluster.rawPost({
      since: Date.now() + 120_000,
      protocol: 2,
      entries: [{ k: "viewers", t: Date.now(), v: staleViewers }],
    });
    assert.equal(res.status, 200);
    assert.equal(injected, true, "concurrent insert fired before batch");
    assert.equal(cluster.storedViewers().v.list[0].avatarImage, "https://img.example/winner.png", "SQL CAS blocked unbased race overwrite");
    const echoed = res.json.entries.find((e) => e.k === "viewers");
    assert.ok(echoed, "lost race added viewers to behind and echoed winning row");
    assert.equal(echoed.v.list[0].avatarImage, "https://img.example/winner.png");
  } finally {
    cluster.restore();
  }
});

test("Round 3 M1/M2: viewer aliasing (incoming hidden:vb -> hidden:va AND rekey hidden:vb with old base -> hidden:va) unions both hidden lists without losing titles", async () => {
  const cluster = await createCluster();
  try {
    const t1 = Date.now() - 60_000;
    const t2 = Date.now() - 10_000;

    // M1 (Probe E4b): local has va ("Kid") with hidden:va = [q] (clean, not dirty/sent);
    // incoming has vb ("Kid") aliased -> va AND hidden:vb = [r] (newer).
    const devM1 = cluster.device({
      syncedBefore: true,
      initialViewers: { t: t1, v: { list: [{ id: "main", name: "Dad" }, { id: "va", name: "Kid" }], current: "main" } },
      initialData: {
        "hidden:va": { t: t1, v: [{ key: "movie:q", type: "movie", id: "q" }] },
      },
    });
    devM1.cloudSync.merge([
      { k: "viewers", t: t2, v: { list: [{ id: "main", name: "Dad" }, { id: "vb", name: "Kid" }], current: "main" } },
      { k: "hidden:vb", t: t2, v: [{ key: "movie:r", type: "movie", id: "r" }] },
    ]);
    assert.deepEqual(
      plain(devM1.store.get("hidden:va")).map((x) => x.key).sort(),
      ["movie:q", "movie:r"],
      "M1: aliased incoming hidden:vb unions with local hidden:va instead of overwriting",
    );
    assert.equal(devM1.cloudSync.dirty.has("hidden:va"), true, "M1: merged hidden:va queued for upload");

    // M2 (Probe E4): local has vb ("Kid") with hidden:vb = [q] AND base = [q];
    // incoming has va ("Kid") and hidden:va = [r]. rekey must strip vb's old base so q is not treated as deleted!
    const devM2 = cluster.device({
      syncedBefore: true,
      initialViewers: { t: t1, v: { list: [{ id: "main", name: "Dad" }, { id: "vb", name: "Kid" }], current: "main" } },
      initialData: {
        "hidden:vb": {
          t: t1,
          v: [{ key: "movie:q", type: "movie", id: "q" }],
          base: { t: t1, v: [{ key: "movie:q", type: "movie", id: "q" }] },
        },
      },
    });
    devM2.cloudSync.merge([
      { k: "viewers", t: t2, v: { list: [{ id: "main", name: "Dad" }, { id: "va", name: "Kid" }], current: "main" } },
      { k: "hidden:va", t: t2, v: [{ key: "movie:r", type: "movie", id: "r" }] },
    ]);
    assert.deepEqual(
      plain(devM2.store.get("hidden:va")).map((x) => x.key).sort(),
      ["movie:q", "movie:r"],
      "M2: rekey strips vb's base so hidden:va unions q and r instead of dropping q",
    );
    assert.equal(devM2.cloudSync.dirty.has("hidden:va"), true, "M2: merged hidden:va queued for upload");

    // Round 4 M1″ (Probe R1): local has hidden:va = [x, y] with base = [x, y] AND leftover hidden:vb = [z];
    // incoming aliases vb -> va and brings hidden:va = [x] (server unhid y).
    // Preserving va's own base ensures y stays unhidden while z from vb is kept -> [x, z]!
    const devR1 = cluster.device({
      syncedBefore: true,
      initialViewers: { t: t1, v: { list: [{ id: "main", name: "Dad" }, { id: "va", name: "Kid" }], current: "main" } },
      initialData: {
        "hidden:va": {
          t: t1,
          v: [{ key: "movie:x", type: "movie", id: "x" }, { key: "movie:y", type: "movie", id: "y" }],
          base: { t: t1, v: [{ key: "movie:x", type: "movie", id: "x" }, { key: "movie:y", type: "movie", id: "y" }] },
        },
        "hidden:vb": { t: t1, v: [{ key: "movie:z", type: "movie", id: "z" }] },
      },
    });
    devR1.cloudSync.merge([
      { k: "viewers", t: t2, v: { list: [{ id: "main", name: "Dad" }, { id: "vb", name: "Kid" }], current: "main" } },
      { k: "hidden:va", t: t2, v: [{ key: "movie:x", type: "movie", id: "x" }] },
    ]);
    assert.deepEqual(
      plain(devR1.store.get("hidden:va")).map((x) => x.key).sort(),
      ["movie:x", "movie:z"],
      "R1: rekey union preserves target's base so server unhide of y sticks while z from vb survives",
    );
    assert.equal(devR1.cloudSync.dirty.has("hidden:va"), true, "R1: merged [x, z] queued for upload");

    // Round 5 M1‴ (Probes R5/R5b): rekey union when NO incoming hidden:va is in the batch AND moved.t <= existing.t;
    // nextT must advance past existing.t so the Worker accepts [x, z] instead of skipping old.t >= e.t,
    // and a concurrent edit [x, w] from another device merges cleanly into [x, w, z]!
    const r5Cluster = await createCluster();
    try {
      const ts1 = Date.now() - 30_000;
      const baseViewers = { list: [{ id: "main", name: "Dad" }, { id: "va", name: "Kid" }], current: "main" };
      const initHidden = [{ key: "movie:x", type: "movie", id: "x" }];
      await r5Cluster.rawPost({
        since: 0,
        protocol: 2,
        entries: [
          { k: "viewers", t: ts1, v: baseViewers },
          { k: "hidden:va", t: ts1, v: initHidden },
        ],
      });
      const devA = r5Cluster.device({
        sinceCursor: ts1,
        initialViewers: { t: ts1, v: baseViewers, base: { t: ts1, v: baseViewers } },
        initialData: {
          "hidden:va": { t: ts1, v: initHidden, base: { t: ts1, v: initHidden } },
          "hidden:vb": { t: ts1 - 5_000, v: [{ key: "movie:z", type: "movie", id: "z" }] },
        },
      });
      // Incoming batch aliases vb -> va with NO hidden:va in the batch
      devA.cloudSync.merge([
        { k: "viewers", t: ts1 + 1_000, v: { list: [{ id: "main", name: "Dad" }, { id: "vb", name: "Kid" }], current: "main" } },
      ]);
      assert.ok(devA.store.data["hidden:va"].t > ts1, "R5: rekey union advances t past existing.t");
      assert.equal(devA.cloudSync.dirty.has("hidden:va"), true);

      // Upload merged [x, z] -> Worker MUST accept it (not skip via old.t >= e.t)
      await devA.cloudSync.run();
      assert.deepEqual(
        r5Cluster.stored("hidden:va").v.map((x) => x.key).sort(),
        ["movie:x", "movie:z"],
        "R5: server receives z from rekey union",
      );

      // R5b: another device (starting from base [x] at ts1) hides w -> merges with server's [x, z] -> [x, w, z]
      const devB = r5Cluster.device({
        sinceCursor: ts1,
        initialViewers: { t: ts1, v: baseViewers, base: { t: ts1, v: baseViewers } },
        initialData: {
          "hidden:va": { t: ts1, v: initHidden, base: { t: ts1, v: initHidden } },
        },
      });
      devB.advance(5_000);
      devB.store.set("hidden:va", [{ key: "movie:x", type: "movie", id: "x" }, { key: "movie:w", type: "movie", id: "w" }]);
      await devB.cloudSync.run(); // behind -> pulls [x, z] -> merges to [x, w, z]
      await devB.cloudSync.run(); // uploads [x, w, z]
      await devA.cloudSync.run(); // pulls [x, w, z]
      for (const list of [
        r5Cluster.stored("hidden:va").v,
        plain(devA.store.get("hidden:va")),
        plain(devB.store.get("hidden:va")),
      ]) {
        assert.deepEqual(list.map((x) => x.key).sort(), ["movie:w", "movie:x", "movie:z"], "R5b: z survives concurrent edit w");
      }
    } finally {
      r5Cluster.restore();
    }
  } finally {
    cluster.restore();
  }
});
