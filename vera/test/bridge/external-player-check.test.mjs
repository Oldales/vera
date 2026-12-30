// What the desktop app asks before a video leaves for mpv or VLC, right around a switch of Stremio's profile, and whose
// place a video keeps after a sync (vera/proofs/ExternalPlayerSpec.lean). The plugin's real text, on a made-up core.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";

const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
const cut = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return source.slice(a, b);
};
const later = (ms = 1) => new Promise((r) => setTimeout(r, ms));

/** Two Stremio profiles, a grown-up's (p1) and a Kids one (p2); `core` is the one Stremio's core is on */
function world({ verdict = async () => "allow" } = {}) {
  const w = { core: "p1", reads: 0, onRead: async () => {} };
  const events = new Set();
  const dataset = {};
  const people = { p1: { id: "a", stremioId: "p1" }, p2: { id: "k", stremioId: "p2", kids: true } };
  let v = { list: Object.values(people), current: "a" };
  const window = { __veraOnCoreEvent: (fn) => { events.add(fn); return () => events.delete(fn); } };
  const ctx = {
    window, document: { body: { dataset }, querySelector: () => null }, location: { hash: "#/player/x" },
    // (the module's own reads on a timer are left out: each test says when one lands)
    setTimeout: (fn, ms) => (ms >= 150 ? 0 : setTimeout(fn, ms)), clearTimeout, Promise, JSON, Date, log() {},
    core: () => ({ getState: async () => {
      w.reads++;
      const now = w.core;
      await w.onRead();
      return { profile: { hasPremium: true, auth: { user: { _id: "u" } } }, userProfiles: ["p1", "p2"].map((id) => ({ _id: id, name: id, selected: id === now, isMaster: id === "p1" })) };
    } }),
    stats: { flush() {} }, viewerLibrary: { refresh() {} }, VIEWER_COLOURS: ["red"],
    syncMerge: { same: (x, y) => JSON.stringify(x) === JSON.stringify(y) },
    viewers: {
      veraTurn: 0, list: () => v, save: (next) => { v = next; }, current: () => v.list.find((x) => x.id === v.current),
      veraHere(id) { if (id !== v.current) this.veraTurn++; }, // (as the plugin's: reconcile has saved the new one by then) signedInNow() {}, signedOutNow() {},
    },
    restrict: { kidsAge: () => (ctx.viewers.current().kids ? 7 : 0) },
    veraAdultOptIn: () => w.on === true,
    veraPlayerLinkVerdict: async (_, opts) => { w.asked = ctx.viewers.current().id; return { verdict: await verdict(w, opts) }; },
  };
  vm.runInNewContext(`${cut("  const veraStremio = {", "  const veraProfilesPollMs")}
${cut("  window.__veraCanPlayExternal =", "  accountSession.onAccountSwitch(\"desktopDownloads\"")}
this.follow = () => veraStremio.read();`, ctx);
  w.ask = () => window.__veraCanPlayExternal({ url: "https://files.test/a.mkv", hash: "#/player/x" });
  w.switch = (to) => { w.core = to; for (const fn of events) fn({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: to } } }); };
  w.viewer = () => ctx.viewers.current().id;
  w.follow = () => ctx.follow();
  w.dataset = dataset;
  return w;
}

test("the destination goes to the checker and opting out during the last profile read cancels launch", async () => {
  const w = world({ verdict: async (x, opts) => {
    x.destination = opts.destinations[0];
    x.onRead = () => { x.on = false; };
    return "allow";
  } });
  w.on = true;
  assert.equal(await w.ask(), false);
  assert.equal(w.destination, "https://files.test/a.mkv");
  assert.equal(w.on, false);
});

test("nobody switched: it opens on the title's own answer", async () => {
  assert.equal(await world().ask(), "allow");
  assert.equal(await world({ verdict: async () => "deny" }).ask(), false);
});

test("switched to Kids a moment ago, Vera's viewer still the grown-up: asked about the Kids viewer", async () => {
  const w = world();
  w.switch("p2");
  assert.equal(w.viewer(), "a");
  assert.equal(w.dataset.dxSwitching, "1");
  assert.equal(await w.ask(), false);
  assert.equal(w.viewer(), "k");
  assert.equal(w.asked, undefined, "the title isn't even looked up");
  assert.equal(w.dataset.dxSwitching, undefined, "followed: the mark goes");
});

test("switched while the title is looked up: the answer was about someone else", async () => {
  const w = world({ verdict: async (x) => { x.switch("p2"); return "allow"; } });
  assert.equal(await w.ask(), false);
  const silent = world({ verdict: async (x) => { x.core = "p2"; return "allow"; } });
  assert.equal(await silent.ask(), false, "also when the core said nothing");
});

test("there and back while the title is looked up: the answer may be the other viewer's", async () => {
  const w = world({ verdict: async (x) => {
    x.switch("p2");
    await x.follow();
    assert.equal(x.viewer(), "k");
    x.switch("p1");
    return "allow";
  } });
  assert.equal(await w.ask(), false);
  assert.equal(w.viewer(), "a");
  assert.equal(await world().ask(), "allow");
});

test("a read that started before the switch doesn't settle it", async () => {
  const w = world();
  let first = true;
  w.onRead = async () => { if (first) { first = false; w.switch("p2"); await later(); assert.equal(w.dataset.dxSwitching, "1"); } };
  assert.equal(await w.ask(), false);
  assert.equal(w.viewer(), "k");
  assert.ok(w.reads >= 2);
});

test("switching on and on: closed, and it stops asking", async () => {
  const w = world();
  w.onRead = async () => w.switch(w.core === "p1" ? "p2" : "p1");
  assert.equal(await w.ask(), false);
  assert.equal(w.reads, 3);
  assert.equal(w.dataset.dxSwitching, "1");
});

test("a video open while a sync gives its viewer another id: its place and watched mark go there", () => {
  const data = {};
  const viewers = { veraWas: {}, current: () => ({ id: "new" }) };
  const ctx = { viewers, Date, Math, Number, store: { get: (k, d) => data[k] ?? d, set: (k, x) => { data[k] = x; } }, cloudSync: { time: () => Date.now() } };
  viewers.current = () => ({ id: "old" });
  const p = vm.runInNewContext(`${cut("  const viewerProgress = {", "    // A library item's state as this viewer has it")}\n};\nviewerProgress`, ctx);
  const say = (action, args) => p.observe({ action: "Player", args: { action, args } }, "player");
  p.observe({ action: "Load", args: { model: "Player", args: { metaRequest: { path: { id: "tt99999901" } }, streamRequest: { path: { id: "tt99999901:1:1" } } } } }, "player");
  say("Seek", { time: 60000, duration: 3600000 });
  assert.equal(data["progress:old"].tt99999901.t, 60000);
  // (the sync: what was kept moves, and the open video still has the old id)
  data["progress:new"] = data["progress:old"];
  delete data["progress:old"];
  viewers.veraWas = { old: "new" };
  viewers.current = () => ({ id: "new" });
  say("Seek", { time: 120000, duration: 3600000 });
  say("MarkVideoAsWatched", [{ id: "tt99999901:1:1" }, true]);
  assert.equal(data["progress:old"], undefined, "nothing under the old id");
  assert.equal(data["progress:new"].tt99999901.t, 120000);
  assert.equal(data["progress:new"].tt99999901.done, true);
  say("Seek", { time: 0, duration: 3600000 });
  assert.deepEqual(Object.keys(data["progress:new"]), [], "back to the start forgets it there too");
});

test("the viewer a sync kept is deleted while their video is open: nothing of it is written again", () => {
  const wrote = [];
  const viewerProgress = { playing: { id: "tt99999901", viewer: "old" }, last: { time: 5 }, who: () => "new" };
  const ctx = { viewerProgress, viewerLibrary: { forget() {} }, store: { get: () => null }, applyAccent() {} };
  const from = source.indexOf("    remove(id) {", source.indexOf("  const viewers = {"));
  const remove = source.slice(from, source.indexOf("    rename(id, name) {", from));
  const viewers = vm.runInNewContext(`({ ${remove} })`, ctx);
  let v = { list: [{ id: "new" }, { id: "b" }], current: "new" };
  Object.assign(viewers, { list: () => v, save: (x) => { v = x; }, forgetLater() {}, veraHere: () => wrote.push(viewerProgress.playing) });
  viewers.remove("new");
  assert.deepEqual(wrote, [null], "let go of before the switch saves the open video's place");
  assert.equal(viewerProgress.last, null);
});
