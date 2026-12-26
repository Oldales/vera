// What the apps ask the page to write and to play is for the viewer who asked, asked again right before it happens
// (PlaybackProgressSpec.lean markEach, AdultSafetySpec.lean Section 12; vera/bridge/engine-rpc.js).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deflateSync } from "node:zlib";
import { createEngineRpc } from "../../bridge/engine-rpc.js";
import { adultGlobals } from "../adult-globals.mjs";

const { veraAdultPass, veraAdultPassHolds } = adultGlobals;
const plain = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const LINK = "#/player/made-up/a/b/movie/tt99999901/tt99999901";

function engine({ dx = {}, events = true, playCheckMs } = {}) {
  const page = { viewer: "v1", generation: 1, profile: "p1" };
  const listeners = new Set();
  const writes = [];
  const routes = [];
  const videos = [1, 2, 3].map((episode) => ({ id: `tt99999903:1:${episode}`, season: 1, episode }));
  const meta = { metaItem: { content: { type: "Ready", content: { id: "tt99999903", type: "series", name: "Quiet Harbour", videos } } } };
  const world = { page, writes, routes, onWrite: null, onRead: null };
  const window = {
    location: { hash: "#/dxbi" },
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
    ...(events ? { __veraOnCoreEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } } : {}),
    core: {
      async getState(model) {
        const override = await world.onRead?.(model);
        if (override) return override;
        return model === "ctx"
          ? { profile: { settings: {}, addons: [] }, userProfiles: ["p1", "p2"].map((id) => ({ _id: id, selected: id === page.profile })) }
          : meta;
      },
      async dispatch(action) {
        if (action.action !== "MetaDetails") return;
        writes.push({ profile: page.profile, video: action.args.args?.[0]?.id || "title" });
        await world.onWrite?.(writes.length);
      },
    },
    __dxbi: {
      veraViewer: () => page.viewer,
      veraViewerProfile: () => ({ v1: "p1", v2: "p2" })[page.viewer] || "",
      veraResumeGeneration: () => page.generation,
      phone: {},
      ...dx,
    },
    __dxbiTv: {
      playHash: (link) => link,
      playCalledOff: (token) => token === 13,
      canReplaySaved: () => true,
      playRoute: (...args) => routes.push(args),
    },
  };
  globalThis.window = window;
  const sent = [];
  createEngineRpc({ win: window, send: (m) => sent.push(m), coreReady: Promise.resolve(), playCheckMs, console: { warn() {}, log() {} } });
  let id = 0;
  world.ask = async (op, args) => {
    const mine = ++id;
    await window.__dxbiEngine.handle({ id: mine, op, args });
    return plain(sent.find((m) => m.type === "reply" && m.id === mine));
  };
  world.switchCore = (profile, viewer) => {
    page.profile = profile;
    if (viewer) page.viewer = viewer;
    for (const fn of [...listeners]) {
      fn({ name: "NewState", args: ["ctx"] });
      fn({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: profile } } });
    }
  };
  return world;
}

describe("marked as watched by the viewer who asked", () => {
  const upTo = { id: "tt99999903:1:3", value: true, upTo: true };

  test("a switch while an episode list is being marked ends it there", async () => {
    for (const [switchTo, viewer] of [["p2", "v2"], ["p2", ""]]) {
      for (const viewerSent of [{ viewer: "v1" }, {}]) {
        const w = engine();
        w.onWrite = (n) => { if (n === 1) w.switchCore(switchTo, viewer); };
        const reply = await w.ask("videoWatched", { ...upTo, ...viewerSent });
        assert.deepEqual(w.writes, [{ profile: "p1", video: "tt99999903:1:1" }], JSON.stringify({ viewer, viewerSent }));
        assert.deepEqual([reply.ok, reply.error], [false, "Profile changed"]);
      }
    }
  });

  test("a switch while the title is being read: nothing is marked", async () => {
    for (const args of [upTo, { id: "tt99999903", value: true }]) {
      const w = engine();
      w.onRead = (model) => { if (model === "meta_details") { w.onRead = null; w.switchCore("p2", "v2"); } };
      assert.equal((await w.ask("videoWatched", args)).ok, false);
      assert.deepEqual(w.writes, []);
    }
  });

  test("asked by one viewer, answered for another: nothing is marked", async () => {
    for (const [op, args] of [["videoWatched", upTo], ["watched", { value: true }]]) {
      const w = engine();
      w.switchCore("p2", "v2");
      assert.equal((await w.ask(op, { ...args, viewer: "v1" })).ok, false);
      assert.deepEqual(w.writes, []);
    }
  });

  test("Stremio on the next profile before Vera is: nothing is marked, whether the app names its viewer or not", async () => {
    for (const events of [true, false]) {
      for (const viewerSent of [{ viewer: "v1" }, {}]) {
        const w = engine({ events });
        w.switchCore("p2");
        assert.equal((await w.ask("watched", { value: true, ...viewerSent })).ok, false);
        assert.equal((await w.ask("videoWatched", { ...upTo, ...viewerSent })).ok, false);
        assert.deepEqual(w.writes, []);
      }
    }
  });

  test("another account with a viewer of the same name: nothing more is marked", async () => {
    const w = engine();
    w.onWrite = () => { w.page.generation = 2; };
    assert.equal((await w.ask("videoWatched", upTo)).ok, false);
    assert.equal(w.writes.length, 1);
  });

  test("an in-flight context snapshot cannot authorize a watched write after a switch", async () => {
    const w = engine();
    let began, release;
    const reading = new Promise((r) => { began = r; });
    w.onRead = (model) => {
      if (model !== "ctx") return;
      w.onRead = null;
      began();
      return new Promise((r) => { release = r; });
    };
    const request = w.ask("watched", { value: true, viewer: "v1" });
    await reading;
    w.switchCore("p2");
    release({ userProfiles: [{ _id: "p1", selected: true }] });
    assert.equal((await request).ok, false);
    assert.deepEqual(w.writes, []);
  });

  test("the same viewer all along, an app that names none, or no Stremio profiles: marked as before", async () => {
    for (const [dx, viewerSent] of [[{}, { viewer: "v1" }], [{}, {}], [{ veraViewerProfile: () => "" }, {}], [{ veraViewerProfile: undefined }, {}]]) {
      const w = engine({ dx });
      const reply = await w.ask("videoWatched", { ...upTo, ...viewerSent });
      assert.deepEqual([reply.ok, reply.data.watched], [true, true]);
      assert.equal(w.writes.length, 3);
      assert.deepEqual((await w.ask("watched", { value: false, ...viewerSent })).data, { ok: true, watched: false });
      assert.equal(w.writes.length, 4);
    }
  });
});

describe("a play starts only while its 18+ check still holds", () => {
  // 18+ as the plugin reads it, with its own pass; [answer]: what the check finds, [during]: what happens meanwhile
  const player = (t, { on = true, answer = "allow", during = null } = {}) => {
    const setting = { on };
    const before = globalThis.veraSearch;
    globalThis.veraSearch = { allowAdult: () => setting.on };
    t.after(() => { globalThis.veraSearch = before; });
    const checks = [];
    const w = engine({
      dx: {
        veraLinkVerdict: async (link) => {
          checks.push(link);
          await during?.(w, setting);
          const verdict = typeof answer === "function" ? answer(setting.on) : answer;
          if (verdict === "allow") veraAdultPass(link);
          return verdict;
        },
        veraLinkHolds: (link) => veraAdultPassHolds(link),
      },
    });
    return { w, setting, checks };
  };
  const play = (w, extra = {}) => w.ask("play", { link: LINK, viewer: "v1", nextToken: 7, ...extra });

  test("a fresh denial revokes a previously allowed link", async (t) => {
    const id = "tt99999901";
    const stream = encodeURIComponent(deflateSync(JSON.stringify({ url: "https://files.test/video.mkv" })).toString("base64"));
    const link = `#/player/${stream}/a/b/movie/${id}/${id}`;
    const { w } = player(t, { on: false, answer: "deny" });
    const clean = { id, type: "movie", name: "Quiet Harbour" };
    const check = (meta) => adultGlobals.veraPlayerLinkVerdict(link, { meta });
    assert.equal((await check(clean)).verdict, "allow");
    assert.equal((await check({ ...clean, genres: ["Adult"] })).verdict, "deny");
    assert.equal((await play(w, { link })).data.veraDenied, "deny");
    assert.deepEqual(w.routes, []);
  });

  test("an unanswered link check returns a typed message before the native deadline and cannot start late", async () => {
    let finish;
    const late = new Promise((r) => { finish = r; });
    const w = engine({ playCheckMs: 20, dx: { veraLinkVerdict: () => late, veraLinkHolds: () => false } });
    let timer;
    try {
      const reply = await Promise.race([play(w), new Promise((r) => { timer = setTimeout(() => r(null), 300); })]);
      assert.deepEqual(reply?.data, { veraDenied: "unavailable", message: "Couldn't check that title. Try again." });
    } finally {
      clearTimeout(timer);
      finish("allow");
    }
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(w.routes, []);
  });

  test("Wrong video and an account change invalidate a held pass", async (t) => {
    const before = globalThis.settings;
    globalThis.settings = {};
    t.after(() => { globalThis.settings = before; });
    const id = "tt99999901";
    const filename = "Quiet.Harbour.1080p.mkv";
    const stream = encodeURIComponent(deflateSync(JSON.stringify({ url: "https://files.test/video.mkv", behaviorHints: { filename } })).toString("base64"));
    const link = `#/player/${stream}/a/b/movie/${id}/${id}`;
    const meta = { id, type: "movie", name: "Quiet Harbour" };
    const { w } = player(t, { on: false });
    assert.equal((await adultGlobals.veraPlayerLinkVerdict(link, { meta })).verdict, "allow");
    w.page.generation++;
    assert.equal(veraAdultPassHolds(link), false);
    veraAdultPass(link);
    globalThis.settings.veraStreamHide = `file=${filename}`;
    assert.equal(veraAdultPassHolds(link), false);
    assert.equal((await adultGlobals.veraPlayerLinkVerdict(link, { meta })).verdict, "deny");
  });

  test("a link the page just allowed starts at once", async (t) => {
    const { w, checks } = player(t);
    veraAdultPass(LINK.slice(1));
    assert.equal((await play(w)).data, true);
    assert.equal(w.routes.length, 1);
    assert.deepEqual(checks, []);
  });

  test("18+ switched off between the page's answer and the play: checked again, and refused", async (t) => {
    const { w, setting, checks } = player(t, { answer: (on) => (on ? "allow" : "deny") });
    veraAdultPass(LINK);
    setting.on = false;
    assert.deepEqual((await play(w)).data, { veraDenied: "deny", message: "That isn't available on this profile." });
    assert.deepEqual(w.routes, []);
    assert.equal(checks.length, 1);
  });

  test("a link nobody checked is checked: a check that failed never plays, and isn't a refusal", async (t) => {
    const { w } = player(t, { on: false, answer: "unavailable" });
    assert.deepEqual((await play(w, { link: LINK + "?unchecked" })).data, { veraDenied: "unavailable", message: "Couldn't check that title. Try again." });
    assert.deepEqual(w.routes, []);
    const broken = player(t, { on: false, during: () => { throw new Error("no answer"); } });
    assert.deepEqual((await play(broken.w, { link: LINK + "?broken" })).data, { veraDenied: "unavailable", message: "Couldn't check that title. Try again." });
    const clean = player(t, { on: false });
    assert.equal((await play(clean.w, { link: LINK + "?clean" })).data, true);
    assert.equal(clean.w.routes.length, 1);
  });

  test("another viewer, a play called off or a newer one while it's checked: it doesn't start", async (t) => {
    const called = { off: false };
    for (const during of [
      (w) => { w.page.viewer = "v2"; },
      () => { called.off = true; },
      async (w) => { await w.ask("go", { hash: "#/board" }); },
    ]) {
      const { w } = player(t, { during });
      globalThis.window.__dxbiTv.playCalledOff = () => called.off;
      assert.equal((await play(w, { link: LINK + "?slow" + Math.random() })).data, false);
      assert.deepEqual(w.routes, []);
      called.off = false;
    }
  });

  test("one viewer's pass isn't another's", (t) => {
    const { w } = player(t);
    veraAdultPass(LINK);
    assert.equal(veraAdultPassHolds(LINK), true);
    w.page.viewer = "v2";
    assert.equal(veraAdultPassHolds(LINK), false);
  });

  test("a plugin without the check: as before", async () => {
    const w = engine();
    assert.equal((await play(w)).data, true);
    assert.equal(w.routes.length, 1);
  });
});

test("a play approval expires after 10 seconds", (t) => {
  const w = engine();
  let now = 100;
  t.mock.method(Date, "now", () => now);
  veraAdultPass(LINK + "?ttl");
  now += 9999;
  assert.equal(veraAdultPassHolds(LINK + "?ttl"), true);
  now++;
  assert.equal(veraAdultPassHolds(LINK + "?ttl"), false);
  assert.deepEqual(w.routes, []);
});

test("the fresh approval must still hold after the verdict resolves", async (t) => {
  const w = engine({ dx: {
    veraLinkVerdict: async () => "allow",
    veraLinkHolds: () => false,
  } });
  const reply = await w.ask("play", { link: LINK, viewer: "v1" });
  assert.equal(reply.data.veraDenied, "unavailable");
  assert.deepEqual(w.routes, []);
});

test("a valid clean lookup taking over five seconds still starts", async () => {
  const w = engine({ dx: { veraLinkVerdict: () => new Promise((resolve) => setTimeout(() => resolve("allow"), 5200)) } });
  assert.equal((await w.ask("play", { link: LINK, viewer: "v1" })).data, true);
});
