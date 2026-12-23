import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { repoRoot } from "../repo.mjs";
import { recoScript } from "../../module-script.mjs";

const read = (rel) => readFileSync(join(repoRoot, rel), "utf8");
function slice(rel, start, end) {
  const src = read(rel);
  const a = src.indexOf(start);
  assert.ok(a >= 0, `marker not found: ${start}`);
  const b = src.indexOf(end, a + start.length);
  assert.ok(b > a, `end marker not found: ${end}`);
  return src.slice(a, b);
}

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    _map: m,
  };
}

function makeSignalHarness(initialViewer = { id: "v1", name: "Alice", stremioId: "st1" }) {
  let currentViewer = initialViewer;
  const storage = makeMemoryStorage();
  const storeData = {};
  const storeCalls = [];
  const timers = new Map();
  let nextTimerId = 1;
  const ctx = vm.createContext({
    console,
    Date,
    Math,
    Map,
    Set,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    localStorage: storage,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      const entry = { id, fn, ms, cleared: false };
      timers.set(id, entry);
      return { id, unref() {} };
    },
    clearTimeout(handle) {
      const id = handle && typeof handle === "object" ? handle.id : handle;
      const entry = timers.get(id);
      if (entry) entry.cleared = true;
    },
    viewers: { current: () => currentViewer },
    stats: { device: () => "dev1" },
    veraSearch: {},
    veraWatch: { of: () => ({ watched: false }), engaged: () => false, marks: () => null },
    veraAi: {},
    CATALOG_ENDPOINT: "",
    store: {
      data: storeData,
      set(k, v) {
        storeCalls.push({ op: "set", k, v, viewerAtCall: currentViewer && currentViewer.id });
        storeData[k] = { v };
      },
      flush() {
        storeCalls.push({ op: "flush", viewerAtCall: currentViewer && currentViewer.id });
      },
    },
  });
  const signals = vm.runInContext(`${recoScript({ moods: false })}\n;veraSignals`, ctx);
  return {
    signals,
    storage,
    storeData,
    storeCalls,
    timers,
    setViewer(v) { currentViewer = v; },
  };
}

test("flushForYouSignals synchronously clears debounce timers and writes pending dismiss/dwell to store", () => {
  const h = makeSignalHarness({ id: "v1", name: "Alice", stremioId: "st1" });
  const r1 = h.signals.noteForYouSignal("v1", { kind: "dismiss", id: "tt0245429", type: "movie", name: "Spirited Away" });
  const r2 = h.signals.noteForYouSignal("v1", { kind: "dwell", id: "tt0133093", type: "movie", name: "The Matrix", ms: 8000 });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  // Within the 30s debounce window, nothing has been written to sync store yet
  assert.equal(h.storeCalls.length, 0);
  assert.equal(h.signals.signalShares.size, 1);

  h.signals.flushForYouSignals();

  assert.equal(h.signals.signalShares.size, 0, "pending timer map cleared after flush");
  assert.equal([...h.timers.values()].every((t) => t.cleared), true, "debounced timeout cancelled");
  const writes = h.storeCalls.filter((c) => c.op === "set" && c.k === "forYouSignals:v1_dev1");
  assert.equal(writes.length, 1, "pending signals shared once to store");
  assert.equal(writes[0].v.sid, "st1");
  assert.ok(Array.isArray(writes[0].v.items.tt0245429), "dismissed title written");
  assert.ok(writes[0].v.items.tt0245429[7] > 0, "dismissedAt timestamp preserved");
  assert.ok(Array.isArray(writes[0].v.items.tt0133093), "dwelled title written");
  assert.equal(writes[0].v.items.tt0133093[4], 8000, "dwellMs preserved");

  // Second flush is a clean no-op
  h.signals.flushForYouSignals();
  assert.equal(h.storeCalls.filter((c) => c.op === "set" && c.k === "forYouSignals:v1_dev1").length, 1);
});

test("negative control: if viewer switched before flush, shareForYouSignals refuses to write under wrong viewer", () => {
  const h = makeSignalHarness({ id: "v1", name: "Alice", stremioId: "st1" });
  h.signals.noteForYouSignal("v1", { kind: "dismiss", id: "tt0245429", type: "movie", name: "Spirited Away" });
  h.setViewer({ id: "v2", name: "Bob", stremioId: "st2" });
  h.signals.flushForYouSignals();
  assert.equal(h.storeCalls.length, 0, "must never write outgoing viewer's signals after viewer already changed");
});

test("veraStremio.reconcile flushes pending recommendation signals before viewers.save switches current viewer", () => {
  const profilesSrc = read("vera/profiles/stremio.js");
  const h = makeSignalHarness({ id: "v1", name: "Alice", stremioId: "st1" });
  const events = [];
  let savedList = {
    current: "v1",
    list: [
      { id: "v1", name: "Alice", stremioId: "st1", colour: "#111" },
      { id: "v2", name: "Bob", stremioId: "st2", colour: "#222" },
    ],
  };

  const ctx = vm.createContext({
    console,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    VIEWER_COLOURS: ["#111", "#222"],
    setTimeout() { return { unref() {} }; },
    clearTimeout() {},
    log() {},
    stats: { flush() { events.push("stats.flush:" + savedList.current); } },
    forYouSignals: {
      onViewerSwitch() {
        events.push("forYouSignals.onViewerSwitch:" + savedList.current);
      },
    },
    veraSearch: {
      flushForYouSignals() {
        events.push("veraSearch.flushForYouSignals:" + savedList.current);
        h.signals.flushForYouSignals();
      },
    },
    syncMerge: { same: () => false },
    viewers: {
      list: () => savedList,
      current: () => savedList.list.find((x) => x.id === savedList.current),
      save(next) {
        events.push("viewers.save:" + next.current);
        savedList = next;
        h.setViewer(savedList.list.find((x) => x.id === savedList.current));
      },
      veraHere(id) {
        events.push("viewers.veraHere:" + id);
      },
    },
  });
  const veraStremio = vm.runInContext(`${profilesSrc}\n;veraStremio`, ctx);

  h.signals.noteForYouSignal("v1", { kind: "dismiss", id: "tt0245429", type: "movie", name: "Spirited Away" });
  assert.equal(h.storeCalls.length, 0);

  veraStremio.reconcile([
    { _id: "st1", name: "Alice", selected: false, isMaster: true },
    { _id: "st2", name: "Bob", selected: true, isMaster: false },
  ]);

  const flushIdx = events.indexOf("veraSearch.flushForYouSignals:v1");
  const saveIdx = events.indexOf("viewers.save:v2");
  assert.ok(flushIdx >= 0 && saveIdx > flushIdx, `expected flush before save, got: ${events.join(" -> ")}`);
  const writes = h.storeCalls.filter((c) => c.op === "set" && c.k === "forYouSignals:v1_dev1");
  assert.equal(writes.length, 1, "v1 dismiss flushed to sync store before switching to v2");
  assert.equal(writes[0].viewerAtCall, "v1");
});

test("dxbi.plugin.js flushes recommendation signals on veraHere, onLeave, and pagehide (including mobile)", () => {
  const plugin = read("dxbi.plugin.js");
  // veraHere calls flushForYouSignals before this.save({ ...picked, current: id }) (picked: v less a held viewer, REV 195)
  const veraHereBlock = slice("dxbi.plugin.js", "    veraHere(id) {", "    setKids(id, age) {");
  const vhFlush = veraHereBlock.indexOf("veraSearch.flushForYouSignals()");
  const vhSave = veraHereBlock.indexOf("this.save({ ...picked, current: id }");
  assert.ok(vhFlush > 0 && vhSave > vhFlush, "veraHere flushes signal shares before saving the new current viewer");

  // onLeave flushes detail dwell and signal shares before store.flush()
  const onLeaveBlock = slice("dxbi.plugin.js", "  function onLeave() {", "  function start() {");
  const olDetail = onLeaveBlock.indexOf('forYouSignals.flushDetail("leave")');
  const olSignals = onLeaveBlock.indexOf("veraSearch.flushForYouSignals()");
  const olStore = onLeaveBlock.indexOf("store.flush()");
  assert.ok(olDetail > 0 && olSignals > olDetail && olStore > olSignals, "onLeave flushes detail -> signalShares -> store");

  // pagehide handler in forYouSignals also flushes signal shares and store
  const fypBlock = slice("dxbi.plugin.js", "  const forYouSignals =", "  accountSession.onAccountSwitch(\"forYouSignals\"");
  const phDetail = fypBlock.indexOf('this.flushDetail("leave")');
  const phSignals = fypBlock.indexOf("veraSearch.flushForYouSignals()");
  const phStore = fypBlock.indexOf("store.flush()");
  assert.ok(phDetail > 0 && phSignals > phDetail && phStore > phSignals, "pagehide flushes detail -> signalShares -> store");

  // viewers.remove discards and clears pending signal shares for the deleted active viewer (never flushes)
  const removeBlock = slice("dxbi.plugin.js", "    remove(id) {", "    rename(id, name) {");
  assert.ok(removeBlock.includes("veraSearch.clearSignalShares()"), "removing active viewer clears pending signal shares");
  assert.ok(!removeBlock.includes("flushForYouSignals"), "removing active viewer must not flush deleted viewer signals");

  // Ensure sync-modules keeps veraSearch.flushForYouSignals wired
  assert.ok(plugin.includes("flushForYouSignals("), "vera/reco/signals.js synced into plugin");

  // Mobile start() registers beforeunload, pagehide, and visibilitychange -> onHiddenFlush
  const startBlock = slice("dxbi.plugin.js", "  function start() {", "    // Windows needs a few rendering workarounds");
  assert.ok(startBlock.includes('window.addEventListener("beforeunload", onLeave, on())'), "mobile listens to beforeunload");
  assert.ok(startBlock.includes('window.addEventListener("pagehide", onLeave, on())'), "mobile listens to pagehide");
  assert.ok(startBlock.includes('document.addEventListener("visibilitychange", onHiddenFlush, on())'), "mobile listens to visibilitychange");
});

test("noteForYouSignal({ kind: 'flush' }) flushes pending debounced signals and store.flush() for Android ON_STOP", () => {
  const h = makeSignalHarness({ id: "v1", name: "Alice", stremioId: "st1" });
  h.signals.noteForYouSignal("v1", { kind: "dismiss", id: "tt0245429", type: "movie", name: "Spirited Away" });
  assert.equal(h.storeCalls.length, 0);

  const res = h.signals.noteForYouSignal("v1", { kind: "flush" });
  assert.equal(res.ok, true);
  assert.equal(res.changed, false);
  assert.equal(h.signals.signalShares.size, 0);
  const ops = h.storeCalls.map((c) => c.op);
  assert.deepEqual(ops, ["set", "flush"], "flush writes pending signals to store then calls store.flush()");
});
