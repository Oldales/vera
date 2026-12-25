// REV 194 regressions for vera/proofs/ProfileIsolationSpec.lean, on the real plugin code (dxbi.plugin.js slices) and the
// real Sync Worker over SQLite:
//   1. Guest → account (cloudSync.reconcileAccount / noteGuest / enterGuest): a guest's viewers and hidden titles never
//      become the account's that signs in (whichever of storage, watch, run, the sign-in event or a profile read comes
//      first); a cancelled sign-in keeps them; a legit first sync, a restart and an upgrade behave as before; choosing
//      "Continue without an account" over a cold start that lost the account forgets that account only when Stremio's
//      page confirms no one is signed in.
//   2. Stale profile reads (veraStremio.read): a ctx from before an account switch, an older read overtaken by a newer
//      one, and a ctx of another account are never applied.
//   3. Profile matching (veraStremio.reconcile): exact ids and names before the main profile's "main" fallback, a viewer
//      set aside comes back with its kids age and hidden titles, a bare viewer minted on another device gives way to
//      the one set aside after sync, an intentional existing viewer is not taken over, distinct Stremio ids stay apart.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { runWithApiKeys, repoRoot } from "../repo.mjs";
import { syncEnv } from "../sync-env.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

const source = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const pick = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return source.slice(a, b);
};
const plain = (x) => JSON.parse(JSON.stringify(x));
const code = [
  pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
  pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
  pick("  const syncMerge = {", "  const cloudSync = {"),
  pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
  pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */") + "\n",
].join("\n");
const profileOf = (user) => JSON.stringify({ auth: { key: "key-" + user, user: { _id: user } } });
const ctxOf = (user, profiles = null) => ({
  profile: { auth: user ? { key: "key-" + user, user: { _id: user } } : null, hasPremium: !!profiles, features: { profiles: true } },
  userProfiles: profiles || [],
});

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
  const fetch = async (url, init) => worker.fetch(new Request("https://sync.example/sync", {
    method: "POST", headers: { ...init.headers, Origin: "https://vera-web-cxg.pages.dev" }, body: init.body,
  }), env);
  const rawPost = async (user, body) => {
    const res = await worker.fetch(new Request("https://sync.example/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://vera-web-cxg.pages.dev", Authorization: "Stremio key-" + user },
      body: JSON.stringify(body),
    }), env);
    return { status: res.status, json: await res.json() };
  };

  // user: who Stremio's storage says is signed in (null: no one); marker: dxbi.syncAccount; guestMark: vera.guestData
  const device = ({ user = "u1", marker = user, guestMark = false, syncedBefore = false, profileSync = true, initialData = null } = {}) => {
    const local = new Map();
    if (user) local.set("profile", profileOf(user));
    if (marker) local.set("dxbi.syncAccount", marker);
    if (guestMark) local.set("vera.guestData", "1");
    if (marker && syncedBefore) local.set("vera.syncSince:" + marker, String(Date.now() - 86400000));
    const noop = () => {};
    let getState = async () => null;
    const ctx = {
      __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
      PLUGIN_KEY: "dxbi",
      settings: { profileSync },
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
      core: () => ({ getState: (k) => getState(k), dispatch: () => false }),
      VIEWER_COLOURS: ["#e50914", "#2f80ff", "#1db954", "#f5a524"],
      fetch,
      AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error,
      TextEncoder, TextDecoder, crypto, Date,
      setTimeout: () => 0, clearTimeout: noop,
      log: noop, scheduleSync: noop, applyAccent: noop, veraLog: {},
    };
    runWithApiKeys(`${code}\nthis.store = store; this.cloudSync = cloudSync; this.viewers = viewers; this.syncMerge = syncMerge; this.veraStremio = veraStremio; this.accountSession = accountSession;`, ctx);
    for (const [k, v] of Object.entries(initialData || {})) ctx.store.data[k] = plain(v);
    return {
      ...ctx,
      local,
      // what the page's ctx answers (a function: a promise held open models a slow read)
      answer(fn) { getState = fn; },
      signIn(u) { local.set("profile", profileOf(u)); },
      signOutStorage() { local.delete("profile"); },
      v() { return plain(ctx.viewers.list()); },
      hidden(id) { const e = ctx.store.data["hidden:" + id]; return e && Array.isArray(e.v) ? plain(e.v.map((x) => x.key)) : []; },
    };
  };

  return {
    device,
    rawPost,
    stored(user, key) {
      const row = rawDb.dump().find((r) => r.account === user && r.k === key);
      return row && row.v != null ? { t: row.t, v: JSON.parse(row.v) } : null;
    },
    restore() { globalThis.fetch = realFetch; },
  };
}

// The account u1 already has its main viewer, a kids profile, on the server
const seedAccount = async (cluster) => {
  const t = Date.now() - 3600000;
  const res = await cluster.rawPost("u1", { since: 0, protocol: 2, entries: [
    { k: "viewers", t, v: { list: [{ id: "main", name: "Kid", colour: "#e50914", kids: 7 }], current: "main" } },
    { k: "hidden:main", t, v: [{ key: "movie:tt0000001" }] },
  ] });
  assert.equal(res.status, 200);
};
// A guest's device: started signed out, then made its own viewer and hid a title
const guestEdits = (dev) => {
  dev.viewers.save({ list: [{ id: "main", name: "GuestMe", colour: "#2f80ff" }], current: "main" });
  dev.store.set("hidden:main", [{ key: "movie:tt9999999" }]);
};

// -------------------------------------------------------------------------------------------------
// 1. Guest → account
// -------------------------------------------------------------------------------------------------

for (const entry of ["watch", "run", "signedIn", "read", "claim"]) {
  test(`guest → existing account (${entry} first): the account's kids viewer is kept, the guest's never uploaded`, async () => {
    const cluster = await createCluster();
    try {
      await seedAccount(cluster);
      const dev = cluster.device({ user: null });
      dev.cloudSync.noteGuest();
      guestEdits(dev);
      assert.equal(dev.local.get("vera.guestData"), "1");
      dev.signIn("u1");
      if (entry === "watch") { dev.cloudSync.nextLook = 0; dev.cloudSync.watch(); }
      if (entry === "signedIn") dev.cloudSync.onSignedIn();
      if (entry === "claim") dev.cloudSync.claim();
      if (entry === "read") { dev.answer(async () => ctxOf("u1")); await dev.veraStremio.read(); }
      await dev.cloudSync.run();
      await dev.cloudSync.run();
      const server = cluster.stored("u1", "viewers").v;
      assert.deepEqual(server.list.map((x) => [x.id, x.name, x.kids]), [["main", "Kid", 7]]);
      assert.deepEqual(cluster.stored("u1", "hidden:main").v.map((x) => x.key), ["movie:tt0000001"]);
      assert.deepEqual(dev.v().list.map((x) => [x.name, x.kids]), [["Kid", 7]]);
      assert.deepEqual(dev.hidden("main"), ["movie:tt0000001"]);
      assert.equal(dev.local.get("dxbi.syncAccount"), "u1");
      assert.equal(dev.local.has("vera.guestData"), false);
      // a second device of the account sees the account's, not the guest's
      const other = cluster.device({ user: "u1" });
      await other.cloudSync.run();
      assert.deepEqual(other.v().list.map((x) => [x.name, x.kids]), [["Kid", 7]]);
    } finally {
      cluster.restore();
    }
  });
}

test("guest → new account: the guest's viewers and hidden titles are forgotten, not sent as the new account's", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: null });
    dev.cloudSync.noteGuest();
    guestEdits(dev);
    dev.signIn("u2");
    dev.cloudSync.claim();
    await dev.cloudSync.run();
    assert.notEqual(dev.v().list[0].name, "GuestMe");
    assert.deepEqual(dev.hidden("main"), []);
    const up = cluster.stored("u2", "viewers");
    assert.ok(!up || !up.v.list.some((x) => x.name === "GuestMe"));
    assert.equal(cluster.stored("u2", "hidden:main"), null);
  } finally {
    cluster.restore();
  }
});

test("guest → account with profile sync off: the guest's data is still set apart on this device", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: null, profileSync: false });
    dev.cloudSync.noteGuest();
    guestEdits(dev);
    dev.signIn("u1");
    dev.cloudSync.nextLook = 0;
    dev.cloudSync.watch();
    assert.notEqual(dev.v().list[0].name, "GuestMe");
    assert.deepEqual(dev.hidden("main"), []);
    assert.equal(dev.local.get("dxbi.syncAccount"), "u1");
    assert.equal(cluster.stored("u1", "viewers"), null);
  } finally {
    cluster.restore();
  }
});

test("a cancelled or failed sign-in keeps the guest's data (every look while signed out)", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: null });
    dev.cloudSync.noteGuest();
    guestEdits(dev);
    dev.cloudSync.nextLook = 0;
    dev.cloudSync.watch();
    dev.cloudSync.onSignedIn();
    dev.cloudSync.reconcileAccount();
    dev.answer(async () => ctxOf(null));
    await dev.veraStremio.read();
    await dev.cloudSync.run();
    assert.deepEqual(dev.v().list.map((x) => x.name), ["GuestMe"]);
    assert.deepEqual(dev.hidden("main"), ["movie:tt9999999"]);
    assert.equal(dev.local.get("vera.guestData"), "1");
  } finally {
    cluster.restore();
  }
});

test("a signed-in device's first marker (no guest mark): its own viewers are the account's and are uploaded", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1", marker: null });
    dev.viewers.save({ list: [{ id: "main", name: "Owner", colour: "#e50914", kids: 12 }], current: "main" });
    await dev.cloudSync.run();
    await dev.cloudSync.run();
    assert.equal(dev.local.get("dxbi.syncAccount"), "u1");
    assert.deepEqual(cluster.stored("u1", "viewers").v.list.map((x) => [x.name, x.kids]), [["Owner", 12]]);
  } finally {
    cluster.restore();
  }
});

test("a restart under the same account changes nothing; a cold start that lost the account doesn't make it a guest's", async () => {
  const cluster = await createCluster();
  try {
    const t = Date.now() - 1000;
    const initialData = { viewers: { t, v: { list: [{ id: "main", name: "Owner", kids: 9 }], current: "main" } } };
    const dev = cluster.device({ user: "u1", initialData });
    dev.cloudSync.claim();
    assert.equal(dev.v().list[0].kids, 9);
    const cold = cluster.device({ user: null, marker: "u1", initialData });
    cold.cloudSync.noteGuest();
    cold.cloudSync.reconcileAccount();
    cold.cloudSync.nextLook = 0;
    cold.cloudSync.watch();
    assert.equal(cold.v().list[0].kids, 9);
    assert.equal(cold.local.get("dxbi.syncAccount"), "u1");
    assert.equal(cold.local.has("vera.guestData"), false);
  } finally {
    cluster.restore();
  }
});

test("an upgrade from before the guest mark: the first signed-out look marks the guest's data", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: null, initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Me" }], current: "main" } } } });
    assert.equal(dev.local.has("vera.guestData"), false);
    dev.cloudSync.nextLook = 0;
    dev.cloudSync.watch();
    assert.equal(dev.local.get("vera.guestData"), "1");
  } finally {
    cluster.restore();
  }
});

test("Continue without an account over a cold start that lost account u1: confirmed by Stremio, u1's data goes and the guest's change is never sent", async () => {
  const cluster = await createCluster();
  try {
    await seedAccount(cluster);
    const dev = cluster.device({ user: "u1", syncedBefore: true });
    await dev.cloudSync.run();
    assert.deepEqual(dev.v().list.map((x) => [x.name, x.kids]), [["Kid", 7]]);
    dev.signOutStorage(); // (cold start: the page has no account yet)
    // not confirmed (the page can't be read): nothing goes
    dev.answer(async () => null);
    assert.equal(await dev.cloudSync.enterGuest(), false);
    assert.equal(dev.local.get("dxbi.syncAccount"), "u1");
    assert.deepEqual(dev.v().list.map((x) => x.kids), [7]);
    // Stremio's page still sees u1: nothing goes either
    dev.answer(async () => ctxOf("u1"));
    assert.equal(await dev.cloudSync.enterGuest(), false);
    assert.deepEqual(dev.v().list.map((x) => x.kids), [7]);
    // confirmed: no one signed in
    dev.answer(async () => ctxOf(null));
    assert.equal(await dev.cloudSync.enterGuest(), true);
    assert.equal(dev.local.has("dxbi.syncAccount"), false);
    assert.equal(dev.local.get("vera.guestData"), "1");
    assert.deepEqual(dev.v().list.map((x) => x.kids), [undefined]);
    // the guest's own change, then u1 signs in again
    dev.viewers.save({ list: [{ id: "main", name: "GuestOnly", colour: "#2f80ff" }], current: "main" });
    dev.signIn("u1");
    dev.cloudSync.onSignedIn();
    await dev.cloudSync.run();
    await dev.cloudSync.run();
    assert.deepEqual(cluster.stored("u1", "viewers").v.list.map((x) => [x.name, x.kids]), [["Kid", 7]]);
    assert.deepEqual(dev.v().list.map((x) => [x.name, x.kids]), [["Kid", 7]]);
  } finally {
    cluster.restore();
  }
});

test("the phone's Continue without an account calls cloudSync.enterGuest (Android and iOS)", () => {
  const bridge = readFileSync(resolve(repoRoot, "vera/phone/home-bridge.js"), "utf8");
  assert.match(bridge, /async veraContinueAsGuest\(\) \{\s*return \{ ok: await cloudSync\.enterGuest\(\) \};/);
  const kt = readFileSync(resolve(repoRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt"), "utf8");
  const fn = kt.slice(kt.indexOf("fun continueAsGuest()"), kt.indexOf("fun guestSignIn()"));
  assert.match(fn, /dx\("phone\.veraContinueAsGuest"\)/);
  // (REV 195: guest mode only once cloudSync.enterGuest confirmed it; before that the account screen stays)
  assert.ok(fn.indexOf("optBoolean(\"ok\")") < fn.indexOf("guest.value = true"), "Android: guest only after ok");
  assert.match(fn, /if \(!ok\) return VERA_GUEST_UNCONFIRMED/);
  const swift = readStremioSwift();
  assert.match(swift, /func continueAsGuest\(\) async -> String\? \{\s*guard await veraSignOutSettled\(\) else \{ return Self\.signOutPending \}\s*let r = await dx\("phone\.veraContinueAsGuest"\) as\? JSON\s*guard r\?\.bool\("ok"\) == true else \{ return [^}]*\}\s*guest = true/);
  const welcome = readFileSync(resolve(repoRoot, "ios/Dxbi/UI/Profiles/WelcomeView.swift"), "utf8");
  assert.match(welcome, /Button\("Continue Without an Account"\) \{ continueAsGuest\(\) \}/);
  assert.match(welcome, /problem = await stremio\.continueAsGuest\(\)/);
});

// -------------------------------------------------------------------------------------------------
// 2. Stale profile reads
// -------------------------------------------------------------------------------------------------

const held = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

test("a ctx of account A that lands after A signed out and B signed in is not applied: B's viewers and kids age stay", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1" });
    const slow = held();
    dev.answer(() => slow.p);
    const reading = dev.veraStremio.read();
    // A signs out, B signs in, and B's viewers arrive
    dev.cloudSync.onSignOut();
    dev.signIn("u2");
    dev.cloudSync.claim();
    dev.viewers.save({ list: [{ id: "main", name: "B kid", stremioId: "u2", kids: 7 }], current: "main" });
    const before = dev.v();
    slow.open(ctxOf("u1", [{ _id: "u1", name: "A", isMaster: true }, { _id: "pa", name: "A2" }]));
    await reading;
    assert.deepEqual(dev.v(), before);
    assert.equal(dev.v().removed, undefined);
    assert.equal(dev.veraStremio.profiles, null);
  } finally {
    cluster.restore();
  }
});

test("an older read overtaken by a newer one that was applied is dropped", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1" });
    const first = held(), second = held();
    const answers = [first.p, second.p];
    dev.answer(() => answers.shift());
    const r1 = dev.veraStremio.read();
    const r2 = dev.veraStremio.read();
    second.open(ctxOf("u1", [{ _id: "u1", name: "Owner", isMaster: true }, { _id: "p2", name: "Sam" }]));
    await r2;
    first.open(ctxOf("u1", [{ _id: "u1", name: "Owner", isMaster: true }]));
    await r1;
    assert.deepEqual(dev.v().list.map((x) => x.stremioId), ["u1", "p2"]);
    assert.equal(dev.v().removed, undefined);
  } finally {
    cluster.restore();
  }
});

test("a ctx of another account than the one signed in here is not applied", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1" });
    dev.viewers.save({ list: [{ id: "main", name: "Owner", stremioId: "u1", kids: 7 }], current: "main" });
    const before = dev.v();
    dev.answer(async () => ctxOf("u2", [{ _id: "u2", name: "Other", isMaster: true }]));
    await dev.veraStremio.read();
    assert.deepEqual(dev.v(), before);
    assert.ok(!dev.veraStremio.readOnce);
  } finally {
    cluster.restore();
  }
});

// -------------------------------------------------------------------------------------------------
// 3. Profile matching
// -------------------------------------------------------------------------------------------------

const OWNER = { _id: "u1", name: "Owner", isMaster: true };
const SAM = { _id: "p_sam", name: "Sam" };

test("Sam set aside under Premium comes back as Sam when Stremio adds the profile, once, with kids age and hidden titles", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1", initialData: {
      viewers: { t: 5, v: { list: [{ id: "main", name: "Owner" }, { id: "v_sam", name: "Sam", kids: 7 }], current: "main" } },
      "hidden:v_sam": { t: 5, v: [{ key: "movie:tt1" }] },
    } });
    dev.veraStremio.reconcile([OWNER]);
    assert.deepEqual(dev.v().list.map((x) => x.id), ["main"]);
    assert.deepEqual(dev.v().veraOutside.map((x) => x.id), ["v_sam"]);
    dev.veraStremio.reconcile([OWNER, SAM]);
    const v = dev.v();
    assert.deepEqual(v.list.map((x) => [x.id, x.stremioId, x.kids]), [["main", "u1", undefined], ["v_sam", "p_sam", 7]]);
    assert.equal(v.veraOutside, undefined);
    assert.deepEqual(dev.hidden("v_sam"), ["movie:tt1"]);
    // Premium goes away: no second Sam
    dev.veraStremio.putBack();
    assert.deepEqual(dev.v().list.map((x) => x.id), ["main", "v_sam"]);
    // the same name on the first list still links as before
    const fresh = cluster.device({ user: "u1", initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Owner" }, { id: "v_sam", name: "sam ", kids: 7 }], current: "main" } } } });
    fresh.veraStremio.reconcile([OWNER, SAM]);
    assert.deepEqual(fresh.v().list.map((x) => [x.id, x.stremioId, x.kids]), [["main", "u1", undefined], ["v_sam", "p_sam", 7]]);
  } finally {
    cluster.restore();
  }
});

for (const order of [[OWNER, SAM], [SAM, OWNER]]) {
  test(`viewer "main" named Sam (kids 7) goes to Sam's profile, whichever comes first (${order.map((p) => p.name).join(", ")})`, async () => {
    const cluster = await createCluster();
    try {
      const dev = cluster.device({ user: "u1", initialData: { viewers: { t: 5, v: { list: [{ id: "main", name: "Sam", kids: 7 }], current: "main" } } } });
      dev.veraStremio.reconcile(order);
      const byProfile = Object.fromEntries(dev.v().list.map((x) => [x.stremioId, x]));
      assert.equal(byProfile.p_sam.id, "main");
      assert.equal(byProfile.p_sam.kids, 7);
      assert.equal(byProfile.u1.id, "u1");
      assert.equal(byProfile.u1.kids, undefined);
      assert.equal(dev.v().list.length, 2);
    } finally {
      cluster.restore();
    }
  });
}

test("two devices: B minted Sam before A's Sam (set aside) arrived by sync; after sync and a read Sam has A's kids age and hidden titles", async () => {
  const cluster = await createCluster();
  try {
    const a = cluster.device({ user: "u1", initialData: {
      viewers: { t: Date.now() - 5000, v: { list: [{ id: "main", name: "Owner" }, { id: "v_sam", name: "Sam", kids: 7 }], current: "main" } },
      "hidden:v_sam": { t: Date.now() - 5000, v: [{ key: "movie:tt1" }] },
    } });
    a.veraStremio.reconcile([OWNER]);
    await a.cloudSync.run();
    await a.cloudSync.run();
    assert.deepEqual(cluster.stored("u1", "viewers").v.veraOutside.map((x) => [x.id, x.kids]), [["v_sam", 7]]);

    const b = cluster.device({ user: "u1" });
    b.veraStremio.reconcile([OWNER, SAM]); // (Stremio's page is read before the first sync)
    assert.deepEqual(b.v().list.map((x) => x.id), ["main", "p_sam"]);
    b.store.set("hidden:p_sam", [{ key: "movie:tt2" }]); // (hidden on B before the sync)
    await b.cloudSync.run();
    b.veraStremio.reconcile([OWNER, SAM]);
    await b.cloudSync.run();
    await b.cloudSync.run();
    const sam = b.v().list.find((x) => x.stremioId === "p_sam");
    assert.deepEqual([sam.id, sam.kids], ["v_sam", 7]);
    assert.equal(b.v().list.length, 2);
    assert.equal(b.v().veraOutside, undefined);
    assert.deepEqual(b.hidden("v_sam").sort(), ["movie:tt1", "movie:tt2"]);
    assert.deepEqual(b.hidden("p_sam"), []);

    // A gets Sam's profile too: one Sam, with everything
    await a.cloudSync.run();
    a.veraStremio.reconcile([OWNER, SAM]);
    const samA = a.v().list.filter((x) => x.name === "Sam");
    assert.equal(samA.length, 1);
    assert.equal(samA[0].kids, 7);
    assert.ok(a.hidden(samA[0].id).includes("movie:tt1"));
  } finally {
    cluster.restore();
  }
});

test("an intentional viewer already linked to Sam's profile (its own kids age) is not taken over by one set aside", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1", initialData: { viewers: { t: 5, v: {
      list: [{ id: "main", name: "Owner", stremioId: "u1", stremioMaster: "1" }, { id: "p_sam", name: "Sam", stremioId: "p_sam", kids: 3 }],
      veraOutside: [{ id: "v_sam", name: "Sam", kids: 7 }],
      current: "main",
    } } } });
    dev.veraStremio.reconcile([OWNER, SAM]);
    const v = dev.v();
    assert.deepEqual(v.list.map((x) => [x.id, x.kids]), [["main", undefined], ["p_sam", 3]]);
    assert.deepEqual(v.veraOutside.map((x) => x.id), ["v_sam"]);
  } finally {
    cluster.restore();
  }
});

test("two profiles both named Sam keep their own viewers (distinct Stremio ids)", async () => {
  const cluster = await createCluster();
  try {
    const dev = cluster.device({ user: "u1", initialData: { viewers: { t: 5, v: {
      list: [{ id: "x1", name: "Sam", stremioId: "p1", kids: 7 }, { id: "x2", name: "Sam", stremioId: "p2" }],
      current: "x1",
    } } } });
    dev.veraStremio.reconcile([OWNER, { _id: "p1", name: "Sam" }, { _id: "p2", name: "Sam" }]);
    const v = dev.v();
    assert.deepEqual(v.list.map((x) => [x.id, x.stremioId, x.kids]), [["u1", "u1", undefined], ["x1", "p1", 7], ["x2", "p2", undefined]]);
    const merged = dev.syncMerge.viewers(v, v, false).value;
    assert.equal(merged.list.length, 3);
  } finally {
    cluster.restore();
  }
});

test("syncMerge: a viewer set aside that a merge folded into a linked one doesn't come back as a second", () => {
  const ctx = { PLUGIN_KEY: "dxbi", settings: {}, window: {}, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    viewerLibrary: {}, whoIsWatching: {}, hero: { reset() {} }, restrict: {}, stats: {}, playback: {}, sharedSettings: { apply() {} },
    core: () => ({}), VIEWER_COLOURS: ["#e50914"], fetch: async () => { throw new Error("offline"); },
    AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error, TextEncoder, TextDecoder, crypto, Date,
    setTimeout: () => 0, clearTimeout() {}, log() {}, scheduleSync() {}, applyAccent() {} };
  runWithApiKeys(`${code}\nthis.syncMerge = syncMerge;`, ctx);
  const mine = { list: [{ id: "a_sam", name: "Sam", stremioId: "p_sam", kids: 7 }], current: "a_sam" };
  const theirs = { list: [{ id: "z_sam", name: "Sam", stremioId: "p_sam" }], veraOutside: [{ id: "z_sam", name: "Sam" }], current: "z_sam" };
  const { value } = ctx.syncMerge.viewers(mine, theirs, true);
  assert.deepEqual(plain(value.list.map((x) => x.id)), ["a_sam"]);
  assert.equal(value.veraOutside, undefined);
});
