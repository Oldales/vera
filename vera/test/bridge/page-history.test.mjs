// The hidden Stremio page stays on the player Vera opened (PageHistorySpec.lean): Stremio's router put an older page
// back over it, so the next episode's place wasn't saved, Play on a TV did nothing, and Back stopped at the same title.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createEngineRpc } from "../../bridge/engine-rpc.js";
import { episodeState, keepNewestPage, markEpisodePages } from "../../bridge/page-history.js";

const EPISODE = "#/detail/series/tt0903747/tt0903747%3A1%3A2";
const PLAYER = "#/player/LINK/a/b/series/tt0903747/tt0903747%3A1%3A2";

/** Stremio's router: a page pushed with a transition is drawn by its callback, any other at once */
function router({ guarded }) {
  const location = { href: "#/dxbi" };
  const waiting = [];
  const document = { startViewTransition(update) { waiting.push(update); return { finished: Promise.resolve() }; } };
  if (guarded) keepNewestPage(document, location);
  const page = { drawn: location.href };
  return {
    page,
    push(href) { location.href = href; document.startViewTransition(() => { page.drawn = href; }); },
    replace(href) { location.href = href; page.drawn = href; },
    settle() { while (waiting.length) waiting.shift()(); },
  };
}

describe("a late page transition", () => {
  test("never draws an older page over the player", () => {
    const r = router({ guarded: true });
    r.push(EPISODE);
    r.replace(PLAYER);
    r.settle();
    assert.equal(r.page.drawn, PLAYER);
  });

  test("still draws the page it is for", () => {
    const r = router({ guarded: true });
    r.push(EPISODE);
    r.settle();
    assert.equal(r.page.drawn, EPISODE);
  });

  test("(without the guard it did: the bug)", () => {
    const r = router({ guarded: false });
    r.push(EPISODE);
    r.replace(PLAYER);
    r.settle();
    assert.equal(r.page.drawn, EPISODE);
  });

  test("a page without transitions is left alone", () => {
    const document = {};
    keepNewestPage(document, { href: "" });
    assert.equal("startViewTransition" in document, false);
    assert.doesNotThrow(() => keepNewestPage(undefined, undefined));
  });
});

function fakeWindow(hash = "") {
  const listeners = [];
  const location = { hash };
  const history = {
    state: null,
    pushState(state, _title, url) { this.state = state; if (url !== undefined) location.hash = String(url).slice(String(url).indexOf("#")); },
    replaceState(state, _title, url) { this.pushState(state, _title, url); },
  };
  const window = {
    history, location,
    addEventListener(name, fn, capture) { if (capture) listeners.unshift([name, fn]); else listeners.push([name, fn]); },
    go(to) { location.hash = to; history.state = null; for (const [name, fn] of listeners) if (name === "popstate") fn({}); },
  };
  return window;
}

describe("an episode's page", () => {
  test("says the show's page isn't wanted under it, whichever way it was opened", () => {
    const window = fakeWindow();
    markEpisodePages(window);
    let seen;
    window.addEventListener("popstate", () => { seen = window.history.state; });
    window.go(EPISODE);
    assert.deepEqual(seen, { idx: null, usr: { fromVideos: true } }, "Stremio's router reads it marked");
    window.history.pushState({ idx: 3, key: "k", usr: { from: "x" } }, "", EPISODE);
    assert.deepEqual(window.history.state, { idx: 3, key: "k", usr: { from: "x", fromVideos: true } });
    window.history.replaceState(null, "", `https://vera.example/${EPISODE}`);
    assert.equal(window.history.state.usr.fromVideos, true);
  });

  test("the page Vera starts on is marked too", () => {
    const window = fakeWindow(EPISODE);
    markEpisodePages(window);
    assert.equal(window.history.state.usr.fromVideos, true);
  });

  test("other pages keep their entry as it is", () => {
    for (const hash of ["", "#/", "#/dxbi", "#/detail/series/tt0903747", "#/detail/series/tt0903747?season=1", PLAYER, "#/discover/a/b/c"]) {
      const state = { idx: 1 };
      assert.equal(episodeState(hash, state), state, hash);
      assert.equal(episodeState(hash, null), null, hash);
    }
    const marked = { usr: { fromVideos: true } };
    assert.equal(episodeState(EPISODE, marked), marked);
  });
});

describe("after the next episode was played", () => {
  const videos = [1, 2, 3].map((episode) => ({ id: `tt0903747:1:${episode}`, season: 1, episode }));
  function engine(state) {
    const loads = [];
    const played = [];
    const core = {
      getState: async (field) => (field === "meta_details" ? state.now : null),
      dispatch: async (action, field) => {
        if (action.action !== "Load" || field !== "meta_details") return;
        loads.push(action.args.args);
        state.now = { selected: action.args.args, metaItem: null }; // (nothing at all for a moment, then on its way)
        setTimeout(() => { state.now = { ...state.now, metaItem: { content: { type: "Loading" } } }; }, 5);
        setTimeout(() => { state.now = { ...state.now, metaItem: { content: { type: "Ready", content: { id: "tt0903747", videos } } } }; }, 20);
      },
    };
    const window = {
      core, location: { hash: "#/dxbi" }, addEventListener() {}, setTimeout, clearTimeout,
      __dxbi: { veraViewer: () => "me", phone: { veraLinkHidden: () => new Promise((r) => setTimeout(r, 60, false)) } },
      __dxbiTv: { playCalledOff: () => false, playHash: (link) => link, playRoute: (link) => played.push(link) },
    };
    const rpc = createEngineRpc({ win: window, send() {}, coreReady: Promise.resolve() });
    return { rpc, loads, played };
  }
  const title = { type: "series", id: "tt0903747", videoId: "tt0903747:1:2" };

  test("the title's details are asked for again, at that episode", async () => {
    const { rpc, loads } = engine({ now: { selected: null, metaItem: null } });
    await rpc.afterPlaying("tt0903747:1:2", false, title);
    assert.equal(loads.length, 1);
    assert.equal(loads[0].metaPath.id, "tt0903747");
    assert.equal(loads[0].streamPath.id, "tt0903747:1:2");
  });

  test("a finished episode's title opens at the one after it", async () => {
    const { rpc, loads } = engine({ now: { selected: null, metaItem: null } });
    await rpc.afterPlaying("tt0903747:1:2", true, title);
    assert.deepEqual(loads.map((l) => l.streamPath && l.streamPath.id), [null, "tt0903747:1:3"]);
  });

  test("a film's isn't: there is no next one to show", async () => {
    const { rpc, loads } = engine({ now: { selected: null, metaItem: null } });
    await rpc.afterPlaying("tt0111161", true, { type: "movie", id: "tt0111161", videoId: "tt0111161" });
    assert.equal(loads.length, 0);
  });

  test("what the viewer plays next isn't called off by it", async () => {
    const { rpc, loads, played } = engine({ now: { selected: null, metaItem: null } });
    const resumed = rpc.handle({ op: "veraResume", args: { link: "#/player/next", type: "movie", id: "tt1", videoId: "tt1", nextToken: 0, viewer: "me" } });
    await rpc.afterPlaying("tt0903747:1:2", true, title);
    await resumed;
    assert.deepEqual(played, ["#/player/next"]);
    assert.equal(loads.length, 2);
  });

  test("another title opened meanwhile is left alone", async () => {
    const other = { selected: { metaPath: { type: "movie", id: "tt1" }, streamPath: null }, metaItem: { content: { type: "Ready", content: { id: "tt1", videos: [] } } } };
    const { rpc, loads } = engine({ now: other });
    await rpc.afterPlaying("tt0903747:1:2", true, title);
    assert.equal(loads.length, 0);
  });
});

describe("a stream Vera picked for the TV", () => {
  test("goes there without a question about subtitles, and only there", async () => {
    const routes = [];
    const window = {
      location: { hash: "#/dxbi" }, addEventListener() {}, setTimeout, clearTimeout,
      __dxbi: { veraLinkVerdict: async () => "allow", veraViewer: () => "me" },
      __dxbiTv: { playCalledOff: () => false, playHash: (link) => link, playRoute: (link, token, target, replay, opts) => routes.push([target, opts.veraCastAuto]) },
    };
    const rpc = createEngineRpc({ win: window, send() {}, coreReady: Promise.resolve() });
    const play = (more) => rpc.handle({ op: "play", args: { link: "#/player/x", viewer: "me", ...more } });
    await play({ target: "Cast", veraCastAuto: true });
    await play({ target: "Cast", veraCastAuto: false });
    await play({ target: "Cast" });
    await play({ target: "Player", veraCastAuto: true });
    assert.deepEqual(routes, [["Cast", true], ["Cast", undefined], ["Cast", undefined], ["Player", undefined]]);
  });
});
