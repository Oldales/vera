// REV 178: the computer app's share of the phone's backend (bridge, empty-addons retry, last played stream) and the
// work it no longer does (hover dwell, poster widths, core reads, hidden list, the billboard out of sight).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { ADDON_RETRY_DELAYS_MS } from "../../bridge/addon-retry.js";
import { bootDesktopBridge } from "../../bridge/desktop-bridge.js";
import { createPlayWatch, playerLinkOf } from "../../picker/play-watch.js";
import { createRouteHealth } from "../../picker/route-health.js";
import { readBuiltPlugin, repoRoot } from "../repo.mjs";

const plugin = readBuiltPlugin();
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const slice = (from, to, after = 0) => {
  const a = plugin.indexOf(from, after);
  assert.ok(a >= 0, `${from} is in the plugin`);
  const b = plugin.indexOf(to, a);
  assert.ok(b > a, `${to} comes after ${from}`);
  return plugin.slice(a, b);
};

// Timers and a clock run by hand
function handClock() {
  let now = 1000, id = 0;
  const timers = new Map();
  return {
    timers,
    now: () => now,
    setTimeout: (fn, ms = 0) => { timers.set(++id, { fn, at: now + ms, ms }); return id; },
    clearTimeout: (t) => { timers.delete(t); },
    run(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

describe("the computer's bridge (vera/bridge/desktop-bridge.js)", () => {
  const ADDON = { transportUrl: "https://a/manifest.json", manifest: { id: "a", name: "A" } };
  function page({ addons = [ADDON], profile = "p1", want = "p1", mini = false } = {}) {
    const clock = handClock();
    const dispatched = [], logged = [], listeners = {};
    let ctx = {
      profile: { auth: { key: "k", user: { _id: "u" } }, addons, addonsLoading: false },
      userProfiles: [{ _id: profile, selected: true }],
    };
    const win = {
      navigator: { onLine: true },
      addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); },
      core: { getState: async () => ctx, dispatch: async (a) => { dispatched.push(a.args.action); } },
      veraLog: { add: (...args) => logged.push(args) },
      __dxbi: { veraViewerProfile: () => want, veraViewer: () => "v1" },
    };
    const booted = bootDesktopBridge({ win, mini, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
    const event = (name, args = {}) => win.onCoreEvent({ name: "CoreEvent", args: { event: name, args } });
    return { win, clock, dispatched, logged, listeners, booted, event, setCtx: (fn) => { ctx = fn(ctx); } };
  }

  test("has the phone's core hub, and no engine or TV half", async () => {
    const p = page();
    await flush();
    assert.equal(p.win.__veraBridge.target, "desktop");
    assert.equal("tv" in p.win.__veraBridge || "engine" in p.win.__veraBridge, false);
    const seen = [];
    const off = p.win.__veraOnCoreEvent((e) => seen.push(e.args.event));
    p.event("StorageRecovered", { keys: ["library"] });
    assert.deepEqual(p.win.__veraStorageRecovered, ["library"]);
    off();
    p.event("Anything");
    assert.deepEqual(seen, ["StorageRecovered"]);
    assert.equal(bootDesktopBridge({ win: p.win }), null, "a second run changes nothing");
  });

  test("__veraResumeSync sends Stremio's five sync actions, then keeps to its cooldown", async () => {
    const p = page();
    await flush();
    const first = await p.win.__veraResumeSync();
    assert.equal(first.ok, true);
    assert.deepEqual([...p.dispatched].sort(), ["PullAddonsFromAPI", "PullNotifications", "PullUserFromAPI", "RemoteConfig", "SyncLibraryWithAPI"].sort());
    assert.equal((await p.win.__veraResumeSync()).skipped, "rate-limited");
    assert.equal(p.dispatched.length, 5);
  });

  test("the main window syncs when the connection comes back; the picture-in-picture window doesn't", async () => {
    const main = page();
    await flush();
    assert.equal(main.listeners.online.length, 1);
    main.listeners.online[0]();
    main.clock.run(10000);
    await flush();
    assert.equal(main.dispatched.length, 5);
    const mini = page({ mini: true, addons: [] });
    await flush();
    assert.equal(mini.listeners.online, undefined);
    mini.clock.run(120000);
    await flush();
    assert.deepEqual(mini.dispatched, [], "no addon retry there either");
  });

  test("a signed-in profile with no addons is asked for again after 2, 8 and 30 s, then logged once", async () => {
    const p = page({ addons: [] });
    await flush();
    for (const [i, wait] of ADDON_RETRY_DELAYS_MS.entries()) {
      p.clock.run(wait - 1);
      await flush();
      assert.equal(p.dispatched.length, i);
      p.clock.run(1);
      await flush();
      assert.equal(p.dispatched.length, i + 1);
      p.event("UserAddonsLocked", { addons_locked: true });
      await flush();
    }
    p.event("UserAddonsLocked", { addons_locked: true });
    p.clock.run(300000);
    await flush();
    assert.deepEqual(p.dispatched, ["PullAddonsFromAPI", "PullAddonsFromAPI", "PullAddonsFromAPI"]);
    assert.deepEqual(p.logged, [["addons", "empty", { retries: 3 }]]);
  });

  test("addons arriving by themselves, a sign-out, or another profile on its way stop the retry", async () => {
    const arrived = page({ addons: [] });
    await flush();
    arrived.setCtx((c) => ({ ...c, profile: { ...c.profile, addons: [ADDON] } }));
    arrived.win.onCoreEvent({ name: "NewState", args: ["ctx"] });
    await flush();
    const out = page({ addons: [] });
    await flush();
    out.setCtx((c) => ({ ...c, profile: { ...c.profile, auth: null } }));
    out.event("UserLoggedOut");
    const other = page({ addons: [], want: "p2" });
    for (const p of [arrived, out, other]) {
      await flush();
      p.clock.run(300000);
      await flush();
      assert.deepEqual(p.dispatched, []);
    }
  });
});

describe("how a picked stream is doing (vera/picker/play-watch.js, PlayWatchSpec.lean)", () => {
  const watch = () => {
    let now = 0;
    const w = createPlayWatch({ now: () => now });
    return (seconds, look) => { now += seconds * 1000; return w.look({ onPlayer: true, time: null, error: false, ...look }); };
  };

  test("played only after ten seconds of the film itself went by", () => {
    const at = watch();
    assert.equal(at(1, { time: 3000 }), "wait", "a resume deep into the film isn't playing yet");
    for (let s = 1; s < 10; s++) assert.equal(at(1, { time: 3000 + s }), "wait");
    assert.equal(at(1, { time: 3010 }), "played");
  });

  test("a seek counts for no more than the time that passed", () => {
    const at = watch();
    at(1, { time: 0 });
    assert.equal(at(1, { time: 900 }), "wait");
  });

  test("an error up for over five seconds: failed before it began, dropped after", () => {
    const never = watch();
    for (let s = 0; s <= 5; s++) assert.equal(never(1, { error: true }), "wait");
    assert.equal(never(1, { error: true }), "failed");
    const begun = watch();
    for (let s = 0; s < 4; s++) begun(1, { time: s });
    for (let s = 0; s <= 5; s++) begun(1, { time: 3, error: true });
    assert.equal(begun(1, { time: 3, error: true }), "dropped");
  });

  test("an error that clears starts over, and leaving the player ends it", () => {
    const at = watch();
    for (let s = 0; s < 5; s++) at(1, { error: true });
    at(1, {});
    for (let s = 0; s <= 5; s++) assert.equal(at(1, { error: true }), "wait");
    assert.equal(at(1, { onPlayer: false, error: true }), "left");
  });

  test("playerLinkOf reads whose video a player address is", () => {
    assert.deepEqual(playerLinkOf("#/player/s/https%3A%2F%2Fa%2Fmanifest.json/https%3A%2F%2Fb%2Fmanifest.json/series/tt1/tt1%3A1%3A2?x=1"),
      { type: "series", metaId: "tt1", videoId: "tt1:1:2" });
    for (const other of ["", "#/", "#/detail/series/tt1/tt1:1:2", "#/player/s", null]) assert.equal(playerLinkOf(other), null);
  });
});

describe("the computer remembers the stream that played (quickPlay + veraLast)", () => {
  const block = [
    slice("    play(item) {\n      this.announce", "    // The next stream after one that wouldn't play."),
    slice("    // Plain playback runs no page passes", "    ...(typeof __VERA_TARGET__", plugin.indexOf("    // Plain playback runs no page passes")),
    slice("    async note() {", "    ...(typeof __VERA_TARGET__"),
    slice("    // Vera (REV 178): the page's state can still be the stream before", "    } : {}),"),
  ].join("\n");
  const link = (stream, video = "tt1:1:1") => `#/player/${stream}/https%3A%2F%2Fa%2Fmanifest.json/https%3A%2F%2Fb%2Fmanifest.json/series/tt1/${encodeURIComponent(video)}`;
  const item = (stream, extra = {}) => ({ st: { deepLinks: { player: link(stream) } }, hint: { filename: `${stream}.mkv` }, addon: "A", d: {}, ...extra });

  function player({ probe = "" } = {}) {
    let now = 0, tick = null;
    let saved = {};
    const scene = { video: null, error: false, converting: false };
    const veraLast = createRouteHealth({
      store: { get: () => saved, set: (_k, v) => { saved = v; } },
      getViewer: () => "v1", isUsable: () => true, isMultiEp: () => false, clock: { now: () => now }, log: () => {},
    });
    const location = { hash: link("one") };
    const opened = () => {
      const [, , name, , , , , video] = (scene.state || location.hash).split("/").map(decodeURIComponent);
      return { selected: { stream: scene.youtube ? { ytId: name } : { url: name }, streamRequest: { base: "https://a/manifest.json", path: { id: video } }, metaRequest: { path: { id: "tt1" } } } };
    };
    const ctx = {
      IN_TV: false, __VERA_TARGET__: "desktop", veraLast, playerLinkOf, location,
      createPlayWatch: () => createPlayWatch({ now: () => now }),
      currentRoute: () => location.hash.split("/")[1],
      veraIsMultiEp: () => false,
      veraLink: { check: async () => probe, first: async (list) => list[0] || null },
      watchParty: { streamHints: (st) => ({ filename: `${st.url}.mkv` }) }, describeStream: () => ({}),
      core: () => ({ getState: async (model) => model === "player" ? opened() : ({ profile: { addons: [{ transportUrl: "https://a/manifest.json", manifest: { name: "A" } }] } }) }),
      setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; },
      document: {
        querySelector: (s) => /error-layer/.test(s) ? (scene.error ? {} : null) : scene.video,
        querySelectorAll: () => scene.converting ? [{ textContent: "Converting it…" }] : [],
      },
    };
    const qp = vm.runInNewContext(`({ spares: [], watching: null, noted: "", next() { this.moved = true; }, label: () => "x", remember() {}, pill() { this.pills = (this.pills || 0) + 1; }, announce: null,\n${block}\n})`, ctx);
    const pass = (seconds, each = () => {}) => { for (let s = 0; s < seconds && tick; s++) { now += 1000; each(); tick(); } };
    return { qp, veraLast, scene, location, pass, saved: () => saved["tt1:1:1"], watching: () => !!tick };
  }

  test("played ten seconds: kept for that video, and Play goes back to it", async () => {
    const p = player();
    p.qp.play(item("one"));
    p.scene.video = { currentTime: 0 };
    p.pass(12, () => { p.scene.video.currentTime += 1; });
    assert.equal(p.watching(), false);
    assert.equal(p.saved().filename, "one.mkv");
    assert.equal(p.veraLast.find([item("two"), item("one")], "tt1:1:1", false).hint.filename, "one.mkv");
  });

  test("closed after a few seconds: nothing is kept", () => {
    const p = player();
    p.qp.play(item("one"));
    p.scene.video = { currentTime: 0 };
    p.pass(4, () => { p.scene.video.currentTime += 1; });
    p.location.hash = "#/";
    p.pass(1);
    assert.equal(p.saved(), undefined);
    assert.equal(p.veraLast.pending, null);
  });

  test("a file that's gone is passed over for good, a busy server only for a few minutes", async () => {
    for (const [probe, kept] of [["dead (HTTP 404)", true], ["dead (HTTP 403)", true], ["dead (HTTP 410)", true],
      ["dead (HTTP 401)", false], ["dead (HTTP 408)", false], ["dead (HTTP 503)", false], ["dead (no answer)", false],
      ["a short clip, not the file", false], ["", false]]) {
      const p = player({ probe });
      p.qp.spares = [item("two")];
      p.qp.play(item("one"));
      p.scene.error = true;
      p.pass(8);
      await flush();
      assert.equal(p.qp.moved, true, "the next stream takes over");
      assert.equal(p.veraLast.isFailedRoute("tt1:1:1", link("one")), true);
      assert.equal(!!p.saved(), kept, probe || "the link answers");
    }
  });

  test("dx.bi's own conversion gets its turn before a stream counts as failed", () => {
    const p = player();
    p.qp.play(item("one"));
    Object.assign(p.scene, { error: true, converting: true });
    p.pass(30);
    assert.equal(p.watching(), true);
    assert.equal(p.veraLast.isFailedRoute("tt1:1:1", link("one")), false);
  });

  test("a stream opened from the list is kept too, and never replaced when it fails", async () => {
    const note = (p) => p.qp.veraNoteManual(p.location.hash, { selected: { streamRequest: { base: "https://a/manifest.json" } } }, { url: "x" }, { filename: "one.mkv" }, {});
    const good = player();
    await note(good);
    good.scene.video = { currentTime: 0 };
    good.pass(12, () => { good.scene.video.currentTime += 1; });
    assert.equal(good.saved().addon, "A");
    const bad = player();
    bad.qp.spares = [item("two")];
    await note(bad);
    bad.scene.error = true;
    bad.pass(8);
    await flush();
    assert.equal(bad.qp.moved, undefined);
  });

  test("the page's state still on the episode before: its file isn't kept for this one", async () => {
    const p = player();
    p.scene.state = link("old").replace(/[^/]*$/, encodeURIComponent("tt1:1:0"));
    await p.qp.note();
    assert.equal(p.veraLast.pending, null);
    assert.equal(p.qp.noted, "", "the next pass looks again");
    p.scene.state = null;
    await p.qp.note();
    assert.equal(p.veraLast.pending.videoId, "tt1:1:1");
    assert.equal(p.veraLast.pending.item.hint.filename, "one.mkv");
  });

  for (const youtube of [false, true]) {
    test(`...or on this episode's stream from another source (${youtube ? "YouTube" : "a file"}): not kept for the new one`, async () => {
      const p = player();
      p.scene.youtube = youtube;
      await p.qp.note();
      const first = p.veraLast.pending;
      assert.equal(!!first, !youtube);
      p.scene.state = p.location.hash;
      p.location.hash = link("two");
      await p.qp.note();
      assert.equal(p.veraLast.pending, first, "nothing is kept from the old state");
      p.scene.state = null;
      p.scene.youtube = false;
      await p.qp.note();
      assert.equal(p.veraLast.pending.item.hint.filename, "two.mkv");
      p.location.hash = link("one"); // and back to the first one
      await p.qp.note();
      assert.equal(p.veraLast.pending.item.hint.filename, "one.mkv");
    });
  }

  test("the same stream played twice by Play, then another picked by hand: the hand-picked one is kept", async () => {
    const p = player();
    const leave = async () => { p.location.hash = "#/detail/series/tt1"; await p.qp.note(); p.pass(1); };
    p.scene.video = { currentTime: 0 };
    for (let i = 1; i <= 2; i++) {
      p.location.hash = link("one");
      p.qp.play(item("one"));
      await p.qp.note();
      assert.equal(p.qp.pills, i, "each Play says what it plays");
      p.pass(12, () => { p.scene.video.currentTime += 1; });
      await leave();
    }
    for (const at of ["first", "again"]) {
      const before = p.saved().t;
      p.location.hash = link("two");
      await p.qp.note();
      p.pass(12, () => { p.scene.video.currentTime += 1; });
      assert.equal(p.saved().filename, "two.mkv", at);
      assert.ok(p.saved().t > before, at);
      await leave();
    }
    assert.equal(p.qp.pills, 2, "nothing is announced for a hand-picked one");
  });

  test("another account signed in while the link was being checked: nothing is written", async () => {
    const p = player({ probe: "dead (HTTP 404)" });
    p.qp.play(item("one"));
    p.scene.error = true;
    p.pass(8);
    p.veraLast.resetForAccount();
    await flush();
    assert.equal(p.saved(), undefined);
  });
});

describe("the hover card waits for the pointer to rest", () => {
  const src = slice("    // The pointer left, or went to something else: nothing opens", "    eligible(card) {") +
    slice("    onOver(e) {\n      const card", "    // The title the card is for is still the one in use") +
    slice("    onOut(e) {\n      const card", "    },\n", plugin.indexOf("    onOver(e) {\n      const card")) + "    },\n" +
    slice("    watch(card) {", "    // Titles either side of the open card") +
    slice("    active(card) {", "    // Keyboard: the highlighted title") +
    slice("    async open(card) {", "      // Stremio knows whether it's already in the library").replace("async open(", "async load(") + "      this.open(card);\n    },\n" +
    slice("    scheduleClose() {\n      clearTimeout(this.closeTimer);", "    } : { close() {}, onOver() {}, onOut() {} }),");
  function home() {
    const clock = handClock();
    const did = [];
    const cards = [0, 1, 2, 3].map((n) => {
      const card = { n, isConnected: true, hovered: false, matches: () => card.hovered, querySelector: () => null, contains: () => false,
        left: new Set(), addEventListener: (type, fn) => { assert.equal(type, "mouseleave"); card.left.add(fn); }, removeEventListener: (_, fn) => card.left.delete(fn) };
      card.closest = (s) => (/meta-item-container/.test(s) ? card : null);
      return card;
    });
    const preview = vm.runInNewContext(`({ el: null, card: null, resting: null, watched: null, token: 0,
      eligible(c) { did.push("measure " + c.n); return true; }, prepare(c) { did.push("fetch " + c.n); return this.details; },
      ensureEl() { return this.el; }, refreshLibrary() {},
      open(c) {
        clearTimeout(this.closeTimer);
        this.watch(c);
        did.push("open " + c.n);
        this.card = c;
        const on = new Set(["is-open"]);
        this.el = { style: {}, matches: () => false, contains: () => false, classList: {
          contains: (n) => on.has(n), add: (n) => on.add(n), remove: (n) => { if (on.delete(n) && n === "is-open") did.push("close"); } } };
      },\n${src}})`, {
      did, trailer: { stop() {} }, cardInfo: () => ({}), getInfo: async () => ({}), IN_TV: false, settings: { previews: true }, lite: { on: false }, keyNav: { on: false }, document: { querySelector: () => null },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    });
    const enter = (n) => { cards[n].hovered = true; preview.onOver({ target: cards[n] }); };
    const leave = (n) => { // (mouseout, then the title's own mouseleave, as the browser sends them)
      cards[n].hovered = false;
      preview.onOut({ target: cards[n], relatedTarget: null });
      for (const fn of [...cards[n].left]) fn({ relatedTarget: null });
    };
    const leaveCard = (n) => { cards[n].hovered = false; preview.scheduleClose(); }; // (the open card's own mouseleave)
    return { clock, did, enter, leave, leaveCard, preview, cards };
  }

  test("a sweep across posters measures and fetches nothing", () => {
    const h = home();
    for (const n of [0, 1, 2, 3]) { h.enter(n); h.clock.run(80); h.leave(n); }
    h.clock.run(2000);
    assert.deepEqual(h.did, []);
  });

  test("resting on one fetches it after 150 ms and opens it at 600 ms, as before", () => {
    const h = home();
    h.enter(1);
    h.clock.run(149);
    assert.deepEqual(h.did, []);
    h.clock.run(1);
    assert.deepEqual(h.did, ["measure 1", "fetch 1"]);
    h.enter(1); // (moving within it doesn't start over)
    h.clock.run(449);
    assert.equal(h.did.length, 2);
    h.clock.run(1);
    assert.equal(h.did[2], "open 1");
    h.did.length = 0;
    h.leave(1);
    h.enter(2); // with a card open, the next one takes 160 ms
    h.clock.run(160);
    assert.deepEqual(h.did, ["measure 2", "fetch 2", "open 2"]);
  });

  test("from an open card across a gap to the next title: the next one opens, however long the gap took", () => {
    for (const gap of [0, 10, 59, 61, 80, 110, 119, 130, 400]) {
      const h = home();
      h.enter(1);
      h.clock.run(600);
      h.leaveCard(1);
      h.clock.run(gap);
      h.enter(2);
      h.clock.run(1000);
      assert.deepEqual(h.did.filter((x) => /open/.test(x)), ["open 1", "open 2"], `${gap} ms`);
      assert.equal(h.did.includes("close"), gap >= 120, `${gap} ms: the first stays up until it's replaced`);
    }
  });

  test("from an open card to nothing, or only past the next title: it closes", () => {
    const h = home();
    h.enter(1);
    h.clock.run(600);
    h.leaveCard(1);
    h.clock.run(80);
    h.enter(2);
    h.clock.run(30);
    h.leave(2);
    h.clock.run(1000);
    assert.deepEqual(h.did, ["measure 1", "fetch 1", "open 1", "close"]);
  });

  test("a title the next card took over from isn't watched any more", () => {
    const h = home();
    h.enter(1);
    h.clock.run(600);
    h.leave(1);
    h.enter(2);
    h.clock.run(160);
    assert.deepEqual(h.cards.map((c) => c.left.size), [0, 0, 1, 0]);
    h.leave(2);
    h.clock.run(1000);
    assert.deepEqual(h.cards.map((c) => c.left.size), [0, 0, 0, 0]);
    assert.equal(h.did.at(-1), "close");
  });

  test("leaving the next title while its details still load: the card open from before closes", async () => {
    const start = async () => {
      const h = home();
      h.enter(1);
      h.clock.run(600);
      let loaded;
      h.preview.details = new Promise((r) => { loaded = r; });
      const show = h.preview.open;
      h.preview.open = function (c) { this.open = show; return this.load(c); };
      h.leave(1);
      h.enter(2);
      h.clock.run(160);
      assert.equal(h.preview.card, h.cards[2], "the second one is loading");
      return { ...h, loaded };
    };
    const away = await start();
    away.leave(2);
    away.clock.run(120);
    assert.equal(away.did.at(-1), "close");
    away.loaded({});
    await flush();
    away.clock.run(1000);
    assert.equal(away.did.at(-1), "close");
    const stay = await start();
    stay.loaded({});
    await flush();
    assert.equal(stay.did.at(-1), "open 2");
    // the details land before the close is due: the first one is the open card again until then
    const quick = await start();
    quick.leave(2);
    quick.loaded({});
    await flush();
    assert.equal(quick.preview.card, quick.cards[1]);
    quick.clock.run(120);
    assert.equal(quick.did.at(-1), "close");
    assert.equal(quick.preview.card, null);
  });

  test("a close asked for with nothing open doesn't cancel the next title's rest", () => {
    const h = home();
    h.enter(1);
    h.clock.run(600);
    h.preview.close(true); // the wheel over the card: it's gone, then its own mouseleave comes
    h.enter(2);
    h.preview.scheduleClose();
    h.clock.run(1000);
    assert.equal(h.did.at(-1), "open 2");
  });

  test("leaving between the fetch and the opening opens nothing", () => {
    const h = home();
    h.enter(0);
    h.clock.run(400);
    h.leave(0);
    h.clock.run(2000);
    assert.deepEqual(h.did, ["measure 0", "fetch 0"]);
  });
});

describe("less work for the same page", () => {
  test("sharper posters: one measure for a row, none for pictures with no bigger one", () => {
    const start = plugin.indexOf("  const crisp = ");
    let measured = 0, at = 0;
    const loaded = [];
    const window = { innerWidth: 1600, devicePixelRatio: 2 };
    const crisp = vm.runInNewContext(`({ lean: false,\n${slice("    bigger(src, need) {", "    onFocus(e) {", start)}})`, {
      window, settings: { crispPosters: true }, lite: { on: false }, performance: { now: () => at },
      Image: class { set src(url) { loaded.push(url); } },
    });
    const card = (src, row, className = "c") => ({
      className, dataset: {}, parentElement: row, get clientWidth() { measured++; return 200; },
      querySelector: () => ({ dataset: {}, getAttribute: () => src }),
    });
    const small = "https://images.metahub.space/poster/small/tt1/img";
    const row = {}, other = {};
    for (let i = 0; i < 10; i++) crisp.card(card(small, row));
    assert.equal(measured, 1);
    assert.equal(loaded.length, 10);
    assert.equal(loaded[0], small.replace("small", "medium"));
    crisp.card(card("https://elsewhere/poster.jpg", {}));
    assert.equal(measured, 1);
    crisp.card(card(small, other));
    crisp.card(card(small, row, "c wide"));
    assert.equal(measured, 3, "another row, and another kind of card in the same row");
    window.innerWidth = 900;
    crisp.card(card(small, row, "c wide"));
    at = 1500;
    crisp.card(card(small, row, "c wide"));
    assert.equal(measured, 5, "the window's size changed, then a second went by");
  });

  test("titles come from the page on screen's own model; a title's page reads them all once", async () => {
    const read = [];
    let route = "board", now = 100000;
    const context = {
      IN_TV: false, currentRoute: () => route, metadataSource: { refresh() {}, generation: 1 },
      Date: { now: () => now }, core: () => ({ getState: async (m) => { read.push(m); return null; } }),
    };
    const src = slice("    MODELS: [\"board\", \"discover\"", "    // Walk a state tree and remember");
    const load = (extra = {}) => vm.runInNewContext(`({ map: new Map(), at: 0, loading: null, collect() {},\n${src}})`, { ...context, ...extra });
    const meta = load();
    const look = async (to, ms, force) => { route = to; now += ms; read.length = 0; await meta.refresh(force); return [...read]; };
    assert.deepEqual(await look("board", 0), ["board", "continue_watching_preview"]);
    assert.deepEqual(await look("board", 1000), [], "within 4 s");
    assert.deepEqual(await look("library", 100), ["library", "continue_watching_preview"], "another page doesn't wait for the 4 s");
    assert.equal((await look("detail", 100)).length, 5);
    assert.deepEqual(await look("detail", 5000), ["continue_watching_preview"]);
    const tv = load({ IN_TV: true });
    read.length = 0;
    await tv.refresh();
    assert.equal(read.length, 5, "the TV reads what it always did");
  });

  test("the hidden titles are kept as a set until the list is another one", () => {
    let list = [{ key: "movie:tt1" }];
    const restrict = vm.runInNewContext(`({ hidden: () => list(),\n${slice("    isHidden(type, id) {", "    toggleHidden(info) {")}})`, { list: () => list });
    assert.equal(restrict.isHidden("movie", "tt1"), true);
    assert.equal(restrict.isHidden("movie", "tt2"), false);
    const kept = restrict.hiddenKeys;
    restrict.isHidden("movie", "tt3");
    assert.equal(restrict.hiddenKeys, kept);
    list = [{ key: "movie:tt2" }];
    assert.equal(restrict.isHidden("movie", "tt1"), false);
    assert.equal(restrict.isHidden("movie", "tt2"), true);
    list = [];
    assert.equal(restrict.isHidden("movie", "tt2"), false);
  });

  test("the player's own steps run in the player and twice after it, never while browsing", () => {
    const src = slice("  let awayLooks = 0;", "    const steps = IN_TV");
    const names = ["player", "playerClock", "externalDefault", "placeholder", "playbackHelp", "scrub", "enhance", "skip", "tune", "streamInfo"];
    const run = (globals) => {
      let route = "board";
      const look = vm.runInNewContext(`(() => {\n${src}\n return playerSteps.length; }\n return sync; })()`, {
        IN_TV: false, currentRoute: () => route, convert: {}, ...Object.fromEntries(names.map((n) => [n, {}])), ...globals,
      });
      return (to) => { route = to; return look(); };
    };
    const look = run({ __VERA_TARGET__: "desktop" });
    assert.deepEqual(["board", "board", "board", "player", "player", "board", "board", "board"].map((r) => look(r) > 0),
      [true, true, false, true, true, true, true, false]);
    assert.equal(run({ __VERA_TARGET__: "tv", IN_TV: true })("player"), 0);
  });

  test("the billboard holds still out of sight and goes on with the time it had left", () => {
    const clock = handClock();
    let laidOut = true, minimised = false;
    const classes = new Set();
    const src = slice("    watchSeen() {", "    slideHtml(m, i) {") + slice("    schedule(left) {", "    resumeIfStalled() {");
    const hero = vm.runInNewContext(`({ items: [1, 2], index: 0, timer: null, seen: true, paused: false, left: 0, shown: 0,
      show() { this.shown++; this.schedule(); },\n${src}})`, {
      IN_TV: false, settings: { billboardInterval: "10" }, currentRoute: () => "board", Date: { now: clock.now },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
      IntersectionObserver: class { observe() {} disconnect() {} },
      document: { hidden: false, documentElement: { hasAttribute: () => minimised } },
    });
    hero.el = {
      isConnected: true, querySelector: () => null, getClientRects: () => (laidOut ? [1] : []),
      classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } },
    };
    hero.watchSeen();
    hero.schedule();
    clock.run(4000);
    hero.seen = false;
    hero.pauseCheck();
    assert.equal(classes.has("is-paused"), true);
    clock.run(60000);
    assert.equal(hero.shown, 0);
    hero.seen = true;
    hero.pauseCheck();
    assert.equal(classes.size, 0);
    clock.run(5999);
    assert.equal(hero.shown, 0);
    clock.run(1);
    assert.equal(hero.shown, 1);
    minimised = true;
    hero.pauseCheck();
    clock.run(60000);
    assert.equal(hero.shown, 1);
    minimised = false;
    hero.pauseCheck();
    clock.run(10000);
    assert.equal(hero.shown, 2);
    // another page over Home: not laid out, so nothing to pause (tick() stops the slides itself)
    laidOut = false;
    hero.seen = false;
    hero.pauseCheck();
    assert.equal(hero.paused, false);
  });
});

describe("the computer app's own files", () => {
  const read = (path) => readFileSync(join(repoRoot, path), "utf8");

  test("turning a Chromium feature off keeps what main.ts turned off before it", () => {
    const gpu = read("app/src/controllers/gpuController.ts");
    // main.ts no longer disables PNA globally; gpuController.ts is the sole disable-features call and still preserves any prior value
    const off = [...`${read("app/src/main.ts")}\n${gpu}`.matchAll(/appendSwitch\('disable-features'/g)];
    assert.equal(off.length, 1);
    const a = gpu.indexOf("const disabledFeatures"), b = gpu.indexOf("let enabledFeatures");
    const switches = { "disable-features": "One,Two" };
    vm.runInNewContext(gpu.slice(a, b), { app: { commandLine: {
      getSwitchValue: (k) => switches[k] || "", appendSwitch: (k, v) => { switches[k] = v; },
    } } });
    assert.equal(switches["disable-features"], "One,Two,UseChromeOSDirectVideoDecoder");
    assert.doesNotMatch(gpu, /enabledFeatures\.push\("disable-/);
  });

  test("the window says when it's minimised, and the page's plugin listens", () => {
    assert.match(read("app/src/main.ts"), /send\(IPC_CHANNELS\.WINDOW_MINIMIZED, minimised\)/);
    assert.match(read("app/src/preload/index.ts"), /IPC_CHANNELS\.WINDOW_MINIMIZED[\s\S]{0,200}dx-window-minimised/);
    assert.match(plugin, /addEventListener\("dx-window-minimised", onMinimised, on\(\)\)/);
    assert.match(read("dxbi.theme.css"), /\.dx-hero\.is-paused[\s\S]{0,200}animation-play-state: paused/);
  });
});
