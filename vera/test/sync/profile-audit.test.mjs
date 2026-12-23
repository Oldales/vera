// REV 195 regressions for the 16 Dec 2026 profile audit (findings A–M), on the real plugin code (store, sync, viewers,
// Stremio's profiles, the parental PIN, viewer progress and library, stats, the phone's profile bridge) and the real
// Sync Worker over SQLite. The harness is viewer-sync-reconcile.test.mjs's cluster with a scripted Stremio page
// (getState("ctx") answers fakeCtx), an in-memory desktop disk (StremioEnhancedAPI) and no network beyond the Worker.
// Each finding has its negative control (the path that already worked) next to it:
//   A  an interrupted desktop disk clear never brings the last account's viewers or hidden titles back under B
//   B  "Continue without an account" not yet confirmed by Stremio's page doesn't leave the last account's data in use
//   C  the kids viewer in use, deleted on another device, keeps its cap here and forces the picker (no locked adult)
//   D  a stale, partial Premium list never deletes a linked viewer (Sam keeps kids age and autoplay everywhere)
//   E  sign out and in again on the same account keeps this device's likes and Watch stats
//   F  a finished episode doesn't show another viewer's later episode in Continue Watching
//   G  a new device doesn't copy the account's place in a series to a viewer who never watched it
//   H  two viewers saving one title on two devices before a sync both keep it, either order
//   I  an old library_recent bucket of another account (or a guest's) is never read
//   J  an entry too big for the service (UTF-8 bytes) is kept queued and logged; everything else still syncs
//   K  a kids or age cap from another device turns the adult opt-in off for good, as a local one does
//   L  a partial episode marked watched stays watched after the player unloads
//   M  two devices each adding the eighth viewer: never nine, and the ninth is kept whole (veraOver), not deleted
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../repo.mjs";

const harness = resolve(repoRoot, "vera/test/sync/viewer-sync-reconcile.test.mjs");
const harnessUrl = pathToFileURL(harness);
let src = readFileSync(harness, "utf8").split('test("Layer 1:')[0]
  .replaceAll(/from "(\.\..+?)"/g, (_, s) => 'from "' + new URL(s, harnessUrl).href + '"')
  .replace("realFetch(url, init)", 'Promise.reject(new Error("offline only"))')
  .replace("core: () => ({ getState: async () => null", "core: () => ({ getState: async () => ctx.fakeCtx")
  .replace("this.store = store;", "this.raw=globalThis;this.store = store;")
  .replace("dispatch: () => false", "dispatch: x=>ctx.sentOut.push(x)")
  .replace("PLUGIN_KEY:", "sentOut:[],PLUGIN_KEY:");
const plugin = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r/g, "");
const slice = (from, to, extra = 0) => {
  const a = plugin.indexOf(from), b = plugin.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return plugin.slice(a, b + extra);
};
const bridge = readFileSync(resolve(repoRoot, "vera/phone/profiles-bridge.js"), "utf8");
const extra = [
  slice("  const stats = {", "\n/* VERA:END vera/stats/legacy.js */"),
  "this.realStats=stats;const dayKey=d=>d.toISOString().slice(0,10),deviceClock={wall:d=>({h:d.getHours()})};",
  slice("  const parentPin = {", "\n  };", 5) + ";this.pin=parentPin;",
  slice("  const viewerProgress = {", "  viewerLibrary._stdMine ="),
  "this.lib=viewerLibrary;this.prog=viewerProgress;viewerLibrary.switched=()=>{};viewerLibrary.refresh=()=>{};this.recent=stremioLibrary;",
  slice("  function stremioLibrary()", "  function veraLibraryOwner()"),
  slice("  function veraLibraryOwner()", "\n  }\n", 4),
  slice("  const KID_LEVELS =", "  ];", 4),
  'const veraColour=x=>x.colour,veraPicture=()=>null,veraImage=()=>null,veraAccentKey=()=>"",ACCENTS={},VERA_COLOURS=[],VERA_PICTURES=[];this.phone={' + bridge + "};",
].join("\n");
src = src.replace("this.raw=globalThis;", () => extra.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${") + "this.raw=globalThis;");
assert.ok(src.includes("offline only") && src.includes("ctx.fakeCtx"), "harness hooks missing: viewer-sync-reconcile.test.mjs changed");
const { createCluster } = await import("data:text/javascript;base64," + Buffer.from(src + "\nexport {createCluster}").toString("base64"));

const auth = (id = "u1") => ({ auth: { key: "key-" + id, user: { _id: id } } });
const login = (d, id) => {
  d.local.set("profile", JSON.stringify(auth(id)));
  d.cloudSync.onSignedIn();
};
const profiles = [{ _id: "u1", name: "Owner", isMaster: true, selected: true }, { _id: "kid", name: "Sam", isMaster: false }];
const read = (d, list = profiles, id = "u1") => {
  d.raw.fakeCtx = { profile: { ...auth(id), hasPremium: !!list }, userProfiles: list };
  return d.veraStremio.read();
};
const sync = async (d) => {
  await d.cloudSync.running;
  for (let i = 0; i < 2; i++) {
    d.advance(1e4);
    await d.cloudSync.run();
    assert.ok(!d.cloudSync.vaultError, d.cloudSync.vaultError);
  }
};
const names = (d) => Array.from(d.viewers.list().list, (v) => v.name).sort();
const started = (d) => {
  d.raw.document = { addEventListener() {}, querySelector: () => null };
  d.raw.window.addEventListener = () => {};
  d.raw.setInterval = () => 0;
  d.raw.veraLog = { add() {} };
  d.cloudSync.start();
  d.cloudSync.watch();
};
const scenario = (label, fn) => test(label, async () => {
  const c = await createCluster();
  try { await fn(c.device(), c); } finally { c.restore(); }
});

// A ---------------------------------------------------------------------------------------------------------------
for (const mode of ["flushed (control)", "sign-out, then the disk write fails", "A straight to B, the disk write fails"]) {
  scenario(`A: desktop disk clear ${mode}; restart signed in to B: B never gets A's viewers or hidden titles`, async (d, c) => {
    const disk = {};
    const write = async (_, k, v) => { disk[k] = structuredClone(v); };
    const desk = { getSettings: async () => structuredClone(disk), saveSetting: write };
    d.raw.window.StremioEnhancedAPI = desk;
    d.local.set("profile", JSON.stringify(auth("old")));
    d.local.set("dxbi.syncAccount", "old");
    started(d);
    // (all in one millisecond, as a fast machine can: the floor must still cover the first clear's entries)
    const realNow = Date.now, frozen = realNow();
    Date.now = () => frozen;
    try {
    d.store.set("hidden:main", [{ key: "movie:tt1", type: "movie", id: "tt1" }]);
    d.phone.veraAddViewer("FormerUser");
    await d.store.flush();
    if (!mode.startsWith("flushed")) desk.saveSetting = async () => { throw new Error("simulated write failed"); };
    if (!mode.startsWith("A straight")) {
      d.cloudSync.onSignOut();
      d.local.delete("profile");
    }
    d.raw.fetch = async () => { throw Error("offline during sign in"); };
    login(d);
    await d.cloudSync.running;
    } finally { Date.now = realNow; }
    assert.equal(d.local.get("dxbi.syncAccount"), "u1");
    assert.equal(d.store.get("hidden:main"), undefined);
    desk.saveSetting = write;
    if (mode.startsWith("flushed")) await d.store.flush();
    // the old disk copy (A's, at A's times) is still there unless flushed
    if (!mode.startsWith("flushed")) assert.ok(disk.viewers && disk.viewers.v.list.some((v) => v.name === "FormerUser"));
    const e = c.device();
    e.local.clear();
    for (const [k, v] of d.local) e.local.set(k, v);
    e.raw.window.StremioEnhancedAPI = desk;
    await e.store.load();
    started(e);
    await sync(e);
    const f = c.device();
    await sync(f);
    for (const dev of [e, f]) {
      assert.deepEqual(names(dev), ["Me"]);
      assert.equal(dev.store.get("hidden:main"), undefined);
    }
    assert.ok(!(c.storedViewers()?.v?.list || []).some((v) => v.name === "FormerUser"), "A's viewer uploaded into B");
    assert.equal(c.stored("hidden:main"), null);
  });
}

test("A: a reset is later than every entry it clears, even one set ahead of the clock (store.set) in the same millisecond", () => {
  const code = readFileSync(resolve(repoRoot, "vera/sync/cloud-sync.js"), "utf8");
  const forget = code.slice(code.indexOf("    forgetAccountStorage() {"), code.indexOf("store.markReset(now);"));
  assert.match(forget, /Number\(e\.t\) >= now\) now = Number\(e\.t\) \+ 1/);
});

// B ---------------------------------------------------------------------------------------------------------------
for (const mode of ["confirmed at once (control)", "page unavailable", "page delayed", "no guest choice (control)"]) {
  scenario(`B: Continue without an account after a cold start lost u1 (${mode}): the guest never sees or uploads u1's data`, async (d, c) => {
    started(d);
    d.phone.veraAddViewer("AccountOnly");
    await sync(d);
    d.local.delete("profile");
    const n = c.device();
    n.local.clear();
    for (const [k, v] of d.local) n.local.set(k, v);
    await n.store.load();
    started(n);
    if (!mode.startsWith("no guest")) {
      const ctx = { profile: { auth: null }, userProfiles: [] };
      n.raw.fakeCtx = mode === "page unavailable" ? null : ctx;
      let complete;
      if (mode === "page delayed") n.raw.fakeCtx = new Promise((r) => { complete = r; });
      const action = n.cloudSync.enterGuest();
      if (complete) complete(ctx);
      const confirmed = await action;
      // the apps enter guest mode only on true; unconfirmed, the choice waits for the page (GUEST_WANTED)
      if (mode === "page unavailable") {
        assert.equal(confirmed, false);
        assert.equal(n.local.get(n.cloudSync.GUEST_WANTED), "u1");
        assert.ok(names(n).includes("AccountOnly"), "nothing cleared before Stremio says no one is signed in");
      } else assert.equal(confirmed, true);
      n.raw.fakeCtx = ctx;
      await n.veraStremio.read(); // (Stremio's page answers later: the waiting choice is carried out)
      assert.equal(n.local.get(n.cloudSync.GUEST_WANTED) ?? null, null);
      assert.ok(!names(n).includes("AccountOnly"), "the guest sees u1's viewer");
      n.advance(2e4);
      n.cloudSync.watch();
      n.phone.veraAddViewer("GuestOnly");
    }
    login(n);
    await sync(n);
    const f = c.device();
    await sync(f);
    assert.ok(names(f).includes("AccountOnly"));
    assert.ok(!names(f).includes("GuestOnly"), "the guest's viewer was uploaded to u1");
  });
}

scenario("B: signing in again drops a guest choice the page never confirmed", async (d) => {
  started(d);
  await sync(d);
  d.local.delete("profile");
  d.raw.fakeCtx = null;
  assert.equal(await d.cloudSync.enterGuest(), false);
  assert.equal(d.local.get(d.cloudSync.GUEST_WANTED), "u1");
  login(d);
  assert.equal(d.local.get(d.cloudSync.GUEST_WANTED) ?? null, null);
  d.raw.fakeCtx = { profile: { auth: null }, userProfiles: [] };
  assert.equal(d.cloudSync.confirmGuest(d.raw.fakeCtx), false);
});

// C ---------------------------------------------------------------------------------------------------------------
const pin = "4821";
for (const mode of ["another viewer deleted (control)", "the kids viewer in use deleted", "the kids viewer in use deleted, only the owner left"]) {
  scenario(`C: on another device, ${mode}: no locked adult is opened here without its PIN`, async (d, c) => {
    d.settings.whoIsWatching = true;
    await sync(d);
    const kid = d.phone.veraAddViewer("Kid").id;
    d.advance(5e3);
    const other = mode.endsWith("owner left") ? null : d.phone.veraAddViewer("Other").id;
    d.viewers.setKids(kid, 7);
    assert.ok((await d.phone.veraSetParentPin(pin)).ok);
    assert.ok((await d.phone.veraSaveProfile("main", { pinToOpen: true }, pin)).ok);
    await sync(d);
    const e = c.device();
    await sync(e);
    assert.ok((await d.phone.veraChooseViewer(kid)).ok);
    assert.ok((await d.phone.veraChooseViewer("main")).needPin);
    e.advance(65e3);
    assert.ok((await e.phone.veraRemoveProfile(mode.startsWith("another") ? other : kid, pin)).ok);
    await sync(e);
    await sync(d);
    const v = d.viewers.current();
    assert.equal(v.kids, 7, "the kids cap was lifted");
    assert.notEqual(v.id, "main");
    if (mode.startsWith("another")) {
      assert.equal(v.id, kid);
      assert.ok(d.viewers.list().list.some((x) => x.id === kid));
    } else {
      assert.ok(!d.viewers.list().list.some((x) => x.id === kid), "the deleted viewer is not in the list");
      assert.equal(d.viewers.list().veraHeld?.id, kid);
      const who = await d.phone.veraWho();
      assert.ok(who.show || who.mustChoose, "the picker must come up");
      assert.ok((await d.phone.veraChooseViewer("main")).needPin, "the locked owner opens only with the PIN");
      // never sent: the account's copy has no held viewer and the kid stays deleted
      assert.equal(c.storedViewers().v.veraHeld, undefined);
      assert.ok(!c.storedViewers().v.list.some((x) => x.id === kid));
    }
  });
}

// D ---------------------------------------------------------------------------------------------------------------
for (const mode of ["full list (control)", "stale then full again", "stale + own edit before full", "stale then relaunch"]) {
  scenario(`D: a ${mode} Premium list: Sam (kids 7, autoplay off) is never deleted or reset`, async (a, c) => {
    const ps = profiles.map((p, i) => ({ ...p, selected: i === 1 }));
    await read(a);
    await sync(a);
    a.viewers.setKids("kid", 7);
    a.viewers.setLook("kid", { veraAutoplay: "off" });
    await sync(a);
    const b = c.device();
    await read(b, mode.startsWith("full") ? ps : profiles.slice(0, 1));
    await sync(b);
    assert.equal(b.viewers.list().list.find((v) => v.id === "kid")?.kids, 7);
    if (!mode.startsWith("full")) {
      await read(b, profiles.slice(0, 1));
      assert.ok(!(b.viewers.list().removed || []).includes("kid"), "a partial read deleted Sam");
      if (mode.includes("edit")) {
        b.advance(1e5);
        b.viewers.setLook("main", { veraAutoplay: "off" });
        await sync(b);
      }
    }
    if (!mode.includes("relaunch")) {
      await read(b, ps);
      await sync(b);
    }
    await sync(a);
    await read(a, ps);
    await sync(a);
    const f = c.device();
    await sync(f);
    await read(f, ps);
    assert.ok(!(c.storedViewers().v.removed || []).includes("kid"), "the deletion reached the account");
    for (const dev of mode.includes("relaunch") ? [a, f] : [a, b, f]) {
      const sam = dev.viewers.list().list.find((v) => v.id === "kid");
      assert.equal(sam?.kids, 7);
      assert.equal(sam?.veraAutoplay, "off");
    }
    assert.equal(f.viewers.current().kids, 7);
  });
}

// E ---------------------------------------------------------------------------------------------------------------
const { createSignalStore } = await import(pathToFileURL(resolve(repoRoot, "vera/reco/signals.js")).href);
const { createTaste } = await import(pathToFileURL(resolve(repoRoot, "vera/reco/taste.js")).href);
const use = (d) => {
  d.raw.settings.watchStats = true;
  const stats = d.realStats;
  const sig = createSignalStore({
    host: { viewer: { current: () => d.viewers.current(), isKids: () => !!d.viewers.current()?.kids }, stats, storage: { data: () => d.store.data, set: (...a) => d.store.set(...a) }, local: d.raw.localStorage },
    taste: createTaste(),
  });
  const rating = (id = "tt123", kind = "rating") => sig.noteForYouSignal("main", { id, kind, type: "movie" }).rating;
  const record = (id, sec) => {
    rating(id, "like");
    sig.noteForYouSignal("main", { kind: "flush" });
    stats.load();
    stats.media = { id, type: "movie", name: "Example", genres: ["Drama"] };
    stats.add(sec);
    stats.unsaved = 30;
    stats.flush();
    stats.share(stats.data, true);
  };
  const snapshot = () => ({ vote: rating(), secs: stats.all().titles.tt123?.s ?? 0, newVote: rating("tt234"), newSecs: stats.all().titles.tt234?.s ?? 0 });
  return { record, snapshot, stats };
};
for (const mode of ["restart (control)", "sign out and in again"]) {
  scenario(`E: ${mode} on the same account, then a new like and watch: the earlier ones stay, here and on a new device`, async (d, c) => {
    started(d);
    await sync(d);
    const a = use(d);
    a.record("tt123", 600);
    await sync(d);
    let dest = d, client = a;
    if (mode.startsWith("restart")) {
      dest = c.device({ initialData: d.store.data });
      for (const [k, v] of d.local) dest.local.set(k, v);
      started(dest);
      await sync(dest);
      client = use(dest);
      client.stats.load();
    } else {
      const before = d.store.get("statsDevice");
      d.cloudSync.onSignOut();
      d.local.delete("profile");
      login(d);
      await sync(d);
      client.stats.load();
      assert.notEqual(client.stats.device(), before, "the device's copies go on under a new name");
    }
    dest.advance(5e4);
    client.record("tt234", 300);
    await sync(dest);
    for (const snap of [client.snapshot(), await (async () => { const o = c.device(); await sync(o); const u = use(o); u.stats.load(); return u.snapshot(); })()]) {
      assert.equal(snap.vote, "like");
      assert.equal(snap.secs, 600);
      assert.equal(snap.newVote, "like");
      assert.equal(snap.newSecs, 300);
    }
  });
}

// F, G, L ---------------------------------------------------------------------------------------------------------
const series = "tt100";
const tick = (d, action, args) => d.prog.observe({ action: "Player", args: { action, args } });
const load = (d, ep, t) => {
  d.lib.intercept({ action: "Ctx", args: { action: "AddToLibrary", args: { id: series } } });
  d.prog.observe({ action: "Load", args: { model: "Player", args: { metaRequest: { path: { id: series } }, streamRequest: { path: { id: series + ":1:" + ep } } } } });
  tick(d, "Seek", { time: t, duration: 1e6 });
};
// (Stremio's own, shared, record: the account is at Pat's episode 8)
const cw = (d) => {
  const s = { catalog: [{ _id: series, type: "series", name: "Test", state: { videoId: series + ":1:8", timeOffset: 35e4, duration: 1e6, lastWatched: new Date().toISOString() } }] };
  d.lib.filter("continue_watching", s);
  return s.catalog[0]?.state;
};
for (const mode of ["main finishes episode 2, then Pat plays 8", "main stops in episode 2 (control)"]) {
  scenario(`F: ${mode}: main never sees Pat's episode in Continue Watching, here or on a new device`, async (d, c) => {
    await sync(d);
    const pat = d.phone.veraAddViewer("Pat").id;
    d.local.set("dxbi.progressSeeded", "1");
    for (const who of ["main", pat]) {
      d.viewers.select(who);
      d.advance(1e3);
      load(d, who === "main" ? 2 : 8, who === "main" ? (mode.includes("control") ? 2e5 : 94e4) : 35e4);
      d.prog.observe({ action: "Unload" }, "player");
    }
    d.viewers.select("main");
    await sync(d);
    const f = c.device();
    await sync(f);
    f.viewers.select("main");
    for (const dev of [d, f]) assert.notEqual(cw(dev)?.videoId, series + ":1:8");
    assert.equal(d.prog.get(series)?.v, series + ":1:2");
  });
}
for (const mode of ["new device", "known device (control)", "new device, main has its own place (control)", "new device, never saved", "new device, Continue Watching before its first sync"]) {
  scenario(`G: ${mode}: opening Continue Watching never copies Pat's episode 8 to main`, async (d, c) => {
    await sync(d);
    const pat = d.phone.veraAddViewer("Pat").id;
    d.viewers.select(pat);
    load(d, 8, 35e4);
    d.prog.observe({ action: "Unload" }, "player");
    d.viewers.select("main");
    if (!mode.endsWith("never saved")) d.lib.intercept({ action: "Ctx", args: { action: "AddToLibrary", args: { id: series } } });
    if (mode.includes("own place")) {
      load(d, 2, 2e5);
      d.prog.observe({ action: "Unload" }, "player");
    }
    d.local.set("dxbi.progressSeeded", "1");
    await sync(d);
    // (the viewers already known here, from Stremio's profiles or a sign-in, but not yet the account's places)
    const e = mode.includes("before") ? c.device({ initialViewers: d.store.data.viewers }) : c.device();
    if (mode.includes("before")) {
      e.viewers.select("main");
      cw(e);
    }
    await sync(e);
    if (mode.startsWith("known")) e.local.set("dxbi.progressSeeded", "1");
    e.viewers.select("main");
    cw(e);
    await sync(e);
    await sync(d);
    assert.notEqual(cw(d)?.videoId, series + ":1:8");
    assert.notEqual(c.stored("progress:main")?.v?.[series]?.v, series + ":1:8", "Pat's episode synced as main's");
  });
}
scenario("L: a partial episode marked watched stays watched after the player unloads, here and on another device", async (d, c) => {
  await sync(d);
  d.local.set("dxbi.progressSeeded", "1");
  load(d, 2, 2e5);
  tick(d, "MarkVideoAsWatched", [{ id: series + ":1:2" }, true]);
  assert.equal(d.prog.get(series).done, true);
  d.prog.observe({ action: "Unload" }, "player");
  assert.equal(d.prog.get(series).done, true);
  await sync(d);
  const e = c.device();
  await sync(e);
  e.viewers.select("main");
  assert.equal(e.prog.get(series)?.done, true);
});
scenario("L control: unloading part-way through without marking it watched leaves it unfinished", async (d) => {
  await sync(d);
  d.local.set("dxbi.progressSeeded", "1");
  load(d, 2, 2e5);
  d.prog.observe({ action: "Unload" }, "player");
  assert.ok(!d.prog.get(series).done);
  assert.equal(d.prog.get(series).t, 2e5);
});

// H, I ------------------------------------------------------------------------------------------------------------
const recent = (d, uid) => d.local.set("library_recent", JSON.stringify({ uid, items: { tt100: { _id: "tt100", name: "PrivateMovie", type: "movie", state: { lastWatched: "2025-08-04T03:00:00Z", timesWatched: 1, timeOffset: 6e4 } } } }));
for (const mode of ["own library (control)", "a guest", "another account", "another Premium account"]) {
  scenario(`I: an old library_recent bucket of u1 read as ${mode}: never another's title or backdrop`, async (d) => {
    recent(d, "u1");
    await sync(d);
    assert.equal(d.recent().length, 1);
    if (!mode.startsWith("own")) {
      d.cloudSync.onSignOut();
      d.local.delete("profile");
      if (mode.includes("account")) {
        login(d, "u2");
        await read(d, mode.includes("Premium") ? [{ _id: "u2", selected: true, isMaster: true, name: "Other" }] : null, "u2");
      }
    }
    const now = await d.phone.veraProfiles();
    if (mode.startsWith("own")) assert.equal(d.recent().length, 1);
    else {
      assert.equal(d.recent().length, 0);
      assert.ok(!String(now.backdrop || "").includes("tt100"), "u1's title is the picker backdrop");
    }
  });
}
for (const mode of ["different titles (control)", "the same title", "the same title, other order"]) {
  scenario(`H: main and Pat save ${mode} on two devices before a sync: both keep theirs`, async (d, c) => {
    await sync(d);
    const pat = d.phone.veraAddViewer("Pat").id;
    await sync(d);
    const e = c.device();
    await sync(e);
    e.viewers.select(pat);
    d.advance(1e3);
    e.advance(9e3);
    const t = mode.startsWith("different") ? "tt200" : "tt100";
    for (const [dev, id] of [[d, "tt100"], [e, t]]) dev.lib.intercept({ action: "Ctx", args: { action: "AddToLibrary", args: { id } } });
    const order = mode.endsWith("other order") ? [e, d] : [d, e];
    for (let i = 0; i < 2; i++) for (const dev of order) await sync(dev);
    const f = c.device();
    await sync(f);
    for (const dev of [d, e, f]) {
      assert.ok(dev.lib.ownersOf(t).includes(pat));
      assert.ok(dev.lib.ownersOf("tt100").includes("main"));
    }
  });
}
scenario("H: Pat takes a title off on one device while main saves another on a second: Pat's stays off everywhere", async (d, c) => {
  await sync(d);
  const pat = d.phone.veraAddViewer("Pat").id;
  for (const who of ["main", pat]) {
    d.viewers.select(who);
    d.lib.intercept({ action: "Ctx", args: { action: "AddToLibrary", args: { id: "tt100" } } });
  }
  await sync(d);
  const e = c.device();
  await sync(e);
  assert.ok(e.lib.ownersOf("tt100").includes(pat));
  d.advance(1e3);
  e.advance(9e3);
  d.viewers.select(pat);
  d.lib.intercept({ action: "Ctx", args: { action: "RemoveFromLibrary", args: "tt100" } });
  e.viewers.select("main");
  e.lib.intercept({ action: "Ctx", args: { action: "AddToLibrary", args: { id: "tt300" } } });
  for (let i = 0; i < 2; i++) for (const dev of [d, e]) await sync(dev);
  const f = c.device();
  await sync(f);
  for (const dev of [d, e, f]) {
    assert.deepEqual(Array.from(dev.lib.ownersOf("tt100")), ["main"], "Pat's removal was undone");
    assert.ok(dev.lib.ownersOf("tt300").includes("main"));
  }
});
test("H: an owner one device took off a title stays off when the other device didn't change it (syncMerge.owners)", async () => {
  const c = await createCluster();
  try {
    const m = c.device().syncMerge;
    const base = { tt1: ["main", "p"] };
    assert.deepEqual(Array.from(m.owners({ tt1: ["main"] }, base, true, {}, base).tt1), ["main"]);
    assert.deepEqual(Array.from(m.owners(base, { tt1: ["main"] }, true, {}, base).tt1), ["main"]);
    assert.deepEqual(Array.from(m.owners({ tt1: ["main", "p"] }, { tt1: ["main", "q"] }, true, {}, { tt1: ["main"] }).tt1).sort(), ["main", "p", "q"]);
  } finally { c.restore(); }
});

// J ---------------------------------------------------------------------------------------------------------------
for (const mode of ["small (control)", "non-ASCII", "large"]) {
  scenario(`J: ${mode} hidden list with a kids age in the same batch: the age always syncs, the list is never dropped`, async (d, c) => {
    const logs = [];
    d.raw.veraLog = { add: (...a) => logs.push(a) };
    await sync(d);
    d.viewers.rename("main", "Alex");
    await sync(d);
    const count = mode === "large" ? 830 : 550;
    const list = Array.from({ length: count }, (_, i) => {
      const id = "tt" + (5e6 + i);
      return { key: "movie:" + id, id, type: "movie", name: mode === "non-ASCII" ? "ムービータイトル".repeat(3) : "Movie Title Number " + i, poster: "https://images.metahub.space/poster/medium/" + id + "/img" };
    });
    const tooBig = Buffer.byteLength(JSON.stringify(list)) > 100 * 1024;
    assert.equal(tooBig, !mode.startsWith("small"));
    // the service refuses it as the client now measures it (UTF-8 bytes)
    assert.equal((await c.rawPost({ protocol: 2, entries: [{ k: "hidden:main", t: Date.now(), b: 0, v: list }] })).status, tooBig ? 413 : 200);
    d.store.set("hidden:main", list);
    d.viewers.setKids("main", 7);
    for (let i = 0; i < 4; i++) {
      d.advance(3601e3);
      await d.cloudSync.run();
    }
    const f = c.device();
    await sync(f);
    assert.equal(f.viewers.current().kids, 7, "the kids age was held back with the list");
    assert.equal(d.cloudSync.failures, 0);
    assert.equal(d.store.get("hidden:main").length, count, "the list is kept here, whole");
    if (!tooBig) {
      assert.equal(f.store.get("hidden:main", []).length, count);
      assert.ok(!d.cloudSync.dirty.has("hidden:main"));
      return;
    }
    assert.ok(d.cloudSync.dirty.has("hidden:main"), "dropped from the queue");
    assert.ok(d.cloudSync.tooBig.has("hidden:main"));
    assert.equal(logs.filter(([area, kind, x]) => area === "sync" && kind === "http" && x?.errorCode === 413).length, 1, "logged once");
    assert.equal(f.store.get("hidden:main", []).length, 0);
    // measured here as the service measures it: never sent, so it never took the rest of its batch down with it
    assert.ok(!c.sent.some((batch) => batch.some((e) => e.k === "hidden:main")), "the oversize list was sent");
    // recoverable: once it fits (an edit here) it goes up
    d.store.set("hidden:main", list.slice(0, 200));
    assert.ok(!d.cloudSync.tooBig.has("hidden:main"));
    await sync(d);
    await sync(f);
    assert.equal(f.store.get("hidden:main", []).length, 200);
    assert.ok(!d.cloudSync.dirty.has("hidden:main"));
  });
}
scenario("J: a service that names an entry too big (413) holds back that entry only and sends the rest at once", async (d, c) => {
  await sync(d);
  const realFetch = d.raw.fetch;
  let refused = 0;
  d.raw.fetch = async (url, init) => {
    if (JSON.parse(init.body).entries.some((e) => e.k === "hidden:main")) {
      refused++;
      return Response.json({ error: "Too big to sync: hidden:main" }, { status: 413 });
    }
    return realFetch(url, init);
  };
  d.store.set("hidden:main", [{ key: "movie:tt1", id: "tt1", type: "movie" }]);
  d.viewers.setKids("main", 7);
  await sync(d);
  assert.equal(refused, 1);
  assert.equal(d.cloudSync.failures, 0);
  assert.equal(d.cloudSync.retryAt, 0);
  assert.ok(d.cloudSync.dirty.has("hidden:main"));
  const f = c.device();
  await sync(f);
  assert.equal(f.viewers.current().kids, 7);
});

// K ---------------------------------------------------------------------------------------------------------------
const allow = slice("    allowAdult() {\n      const kidsAge", "    prefs(value) {");
for (const via of ["here (control)", "on another device"]) {
  scenario(`K: a kids age set ${via} turns the 18+ opt-in off; taking it off doesn't bring the opt-in back`, async (d, c) => {
    const allowed = Function("viewers", "store", "return ({" + allow + "}).allowAdult")(d.viewers, d.store);
    d.viewers.rename("main", "Pat");
    await sync(d);
    const e = c.device();
    await sync(e);
    d.store.set("adultContent:main", true);
    assert.equal(allowed(), true);
    const editing = via.startsWith("here") ? d : e;
    editing.viewers.setKids("main", 7);
    await sync(editing);
    await sync(d);
    assert.equal(d.viewers.current().kids, 7);
    assert.equal(allowed(), false);
    editing.viewers.setKids("main", null);
    await sync(editing);
    await sync(d);
    assert.equal(d.viewers.current().kids || 0, 0);
    assert.equal(allowed(), false, "the old opt-in came back");
  });
}

// M ---------------------------------------------------------------------------------------------------------------
for (const swap of [true, false]) {
  scenario(`M: two devices each add the eighth viewer (${swap ? "first" : "second"} syncs first): eight everywhere, the ninth kept whole`, async (d, c) => {
    for (let i = 0; i < 6; i++) {
      d.advance(50);
      d.phone.veraAddViewer("Member" + i);
    }
    await sync(d);
    const e = c.device();
    await sync(e);
    e.advance(500);
    assert.equal(d.viewers.list().list.length, 7);
    const x = d.phone.veraAddViewer("Extra A"), y = e.phone.veraAddViewer("Extra B");
    assert.ok(x.ok && y.ok);
    e.viewers.setKids(y.id, 9);
    const [a, b] = swap ? [d, e] : [e, d];
    await sync(a);
    await sync(b);
    await sync(a);
    const stored = c.storedViewers().v;
    for (const v of [d.viewers.list(), e.viewers.list(), stored]) {
      assert.equal(v.list.length, 8);
      const all = [...v.list, ...(v.veraOver || [])].map((z) => z.name);
      assert.ok(all.includes("Extra A") && all.includes("Extra B"), "a viewer was lost");
    }
    // the same one waits on both devices, whatever the order: the restricted (kids) one is kept in the list
    assert.deepEqual(Array.from(d.viewers.list().list, (z) => z.id).sort(), Array.from(e.viewers.list().list, (z) => z.id).sort());
    assert.ok(d.viewers.list().list.some((z) => z.name === "Extra B" && z.kids === 9));
    assert.ok(!(stored.removed || []).some((id) => id === x.id || id === y.id));
    // room again: the one waiting comes back, with nothing lost
    const gone = d.viewers.list().list.find((z) => z.name === "Member0").id;
    assert.ok((await d.phone.veraRemoveProfile(gone)).ok);
    await sync(d);
    await sync(e);
    for (const dev of [d, e]) assert.ok(dev.viewers.list().list.some((z) => z.name === "Extra A"));
  });
}
