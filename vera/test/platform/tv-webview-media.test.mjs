// Verifies dxbi-tv.js intercepts WebView media fetches on #/player/ routes without throwing or firing error,
// lets non-player routes behave normally, and aborts any existing player <video> cleanly in silenceWebPlayer().
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { installMediaInterception } from "../../bridge/playback/media-intercept.js";
import { androidRoot } from "../repo.mjs";

const tvJs = readFileSync(join(androidRoot, "tv/app/src/main/assets/dxbi-tv.js"), "utf8").replace(/\r\n/g, "\n");
assert.ok(tvJs.includes("function installMediaInterception("), "media interception is bundled in dxbi-tv.js");

function loadMediaGuard(initialHash = "#/board") {

  const calls = {
    mediaSrcSet: [],
    sourceSrcSet: [],
    attrSet: [],
    load: [],
    play: [],
    pause: [],
  };

  class Element {
    constructor(tagName) {
      this.tagName = tagName;
      this.attrs = new Map();
      this.parentElement = null;
      this.children = [];
      this.removed = false;
    }
    setAttribute(name, value) {
      calls.attrSet.push([this.tagName, name, value]);
      this.attrs.set(String(name).toLowerCase(), String(value));
    }
    removeAttribute(name) {
      this.attrs.delete(String(name).toLowerCase());
    }
    hasAttribute(name) {
      return this.attrs.has(String(name).toLowerCase());
    }
    remove() {
      this.removed = true;
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      }
    }
    querySelectorAll(sel) {
      if (sel === "source") return this.children.filter((c) => c.tagName === "SOURCE");
      return [];
    }
  }

  class HTMLMediaElement extends Element {
    constructor(tagName = "VIDEO") {
      super(tagName);
      this._src = "";
      this.preload = "auto";
      this.muted = false;
      this.paused = false;
    }
    get src() {
      return this._src;
    }
    set src(value) {
      calls.mediaSrcSet.push(value);
      this._src = String(value);
      this.attrs.set("src", String(value));
    }
    load() {
      calls.load.push(this);
    }
    play() {
      calls.play.push(this);
      return Promise.resolve("real-play");
    }
    pause() {
      calls.pause.push(this);
      this.paused = true;
    }
  }

  class HTMLSourceElement extends Element {
    constructor() {
      super("SOURCE");
      this._src = "";
    }
    get src() {
      return this._src;
    }
    set src(value) {
      calls.sourceSrcSet.push(value);
      this._src = String(value);
      this.attrs.set("src", String(value));
    }
  }

  const playerVideos = [];
  const location = { hash: initialHash };
  const doc = {
    querySelectorAll(sel) {
      if (sel === '[class*="player-container"] video') return playerVideos;
      return [];
    },
  };
  const { silenceWebPlayer } = installMediaInterception({
    win: { Element, HTMLMediaElement, HTMLSourceElement, document: doc, location },
    doc,
    loc: location,
  });
  return {
    Element,
    HTMLMediaElement,
    HTMLSourceElement,
    location,
    calls,
    playerVideos,
    silenceWebPlayer,
  };
}

describe("dxbi-tv.js WebView media-fetch guard", () => {
  test("blocks HTMLMediaElement.src, HTMLSourceElement.src, setAttribute('src'), load(), and play() on #/player/ even before handoff", async () => {
    const env = loadMediaGuard("#/player/abc/movie/tt1/tt1");
    const video = new env.HTMLMediaElement("VIDEO");
    const source = new env.HTMLSourceElement();
    source.parentElement = video;
    video.children.push(source);
    const img = new env.Element("IMG");

    video.src = "https://debrid.example/huge.mkv";
    source.src = "https://debrid.example/huge.mkv";
    video.setAttribute("src", "https://debrid.example/huge2.mkv");
    video.setAttribute("SRC", "https://debrid.example/huge3.mkv");
    source.setAttribute("src", "https://debrid.example/huge4.mkv");
    video.load();
    const playResult = await video.play();

    // Non-media elements and non-src attributes still work on #/player/
    img.setAttribute("src", "https://img.example/poster.jpg");
    video.setAttribute("data-test", "ok");

    assert.deepEqual(env.calls.mediaSrcSet, [], "native media src setter never called on #/player/");
    assert.deepEqual(env.calls.sourceSrcSet, [], "native source src setter never called on #/player/");
    assert.deepEqual(env.calls.load, [], "native load() never called on #/player/");
    assert.deepEqual(env.calls.play, [], "native play() never called on #/player/");
    assert.equal(playResult, undefined, "intercepted play() resolves cleanly");
    assert.equal(video.preload, "none");
    assert.equal(video.muted, true);
    assert.equal(video.paused, true);
    assert.deepEqual(env.calls.attrSet, [
      ["IMG", "src", "https://img.example/poster.jpg"],
      ["VIDEO", "data-test", "ok"],
    ]);
  });

  test("passes media operations through normally off #/player/ routes", async () => {
    const env = loadMediaGuard("#/detail/movie/tt1");
    const video = new env.HTMLMediaElement("VIDEO");
    const source = new env.HTMLSourceElement();

    video.src = "https://preview.example/clip.mp4";
    source.src = "https://preview.example/clip2.mp4";
    video.setAttribute("src", "https://preview.example/clip3.mp4");
    video.load();
    const playResult = await video.play();

    assert.deepEqual(env.calls.mediaSrcSet, ["https://preview.example/clip.mp4"]);
    assert.deepEqual(env.calls.sourceSrcSet, ["https://preview.example/clip2.mp4"]);
    assert.deepEqual(env.calls.attrSet, [["VIDEO", "src", "https://preview.example/clip3.mp4"]]);
    assert.equal(env.calls.load.length, 1);
    assert.equal(env.calls.play.length, 1);
    assert.equal(playResult, "real-play");
  });

  test("silenceWebPlayer removes src attribute and <source> children and invokes realLoad without ever setting src=''", () => {
    const env = loadMediaGuard("#/detail/movie/tt1");
    const video = new env.HTMLMediaElement("VIDEO");
    const s1 = new env.HTMLSourceElement();
    const s2 = new env.HTMLSourceElement();
    s1.parentElement = video;
    s2.parentElement = video;
    video.children.push(s1, s2);
    // Simulate a video that already had src before entering #/player/
    video.src = "https://debrid.example/active.mkv";
    env.calls.mediaSrcSet.length = 0;

    // Enter #/player/ and run silenceWebPlayer()
    env.location.hash = "#/player/abc/movie/tt1/tt1";
    env.playerVideos.push(video);
    env.silenceWebPlayer();

    assert.equal(video.preload, "none");
    assert.equal(video.muted, true);
    assert.equal(video.paused, true);
    assert.equal(video.hasAttribute("src"), false, "src attribute removed");
    assert.equal(video.children.length, 0, "all <source> children removed");
    assert.equal(s1.removed, true);
    assert.equal(s2.removed, true);
    assert.deepEqual(env.calls.mediaSrcSet, [], "never assigns v.src = ''");
    assert.equal(env.calls.load.length, 1, "calls realLoad.call(v) to cleanly abort media pipeline");
    assert.equal(env.calls.load[0], video);

    // Also verify onRoute() calls silenceWebPlayer() early when entering #/player/
    assert.match(tvJs, /if \(\/\^#\\\/player\\\/\/\.test\(location\.hash\)\) \{ silenceWebPlayer\(\); startHandoff\(\); \}/);
  });
});
