import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { buildTargetInMemory } from "../../build-bundles.mjs";
import { createPlaybackSession, veraFinished } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createPayloadHelper, isAiredNext, nextLink } from "../../bridge/playback/payload.js";
import { createPartyController } from "../../bridge/playback/party-video.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { createStreamResolver } from "../../bridge/playback/stream-resolve.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { playbackBindings } from "../playback-vm.mjs";
import { androidRoot, createScaledClock, repoRoot, sliceBetween } from "../repo.mjs";
import { adultCtx, readyMeta } from "../adult-globals.mjs";
import { findStreamDeps } from "../stream-globals.mjs";

const read = (base, rel) => readFileSync(join(base, rel), "utf8").replace(/\r\n/g, "\n");
const hasEsbuild = existsSync(join(repoRoot, "node_modules", "esbuild"));

async function bootMobileWithoutCoreEncode({ coreState, fetchImpl, settingsOverrides = {} }) {
  const bundles = await buildTargetInMemory("mobile");
  const code = bundles["dxbi.plugin.js"];
  const storage = new Map();
  const fetchCalls = [];
  const logs = [];
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; },
  };
  const makeNode = (tag = "div") => ({
    tagName: String(tag).toUpperCase(),
    id: "",
    className: "",
    dataset: {},
    style: {},
    children: [],
    isConnected: true,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    appendChild(c) { this.children.push(c); return c; },
    append(...cs) { this.children.push(...cs); },
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  });
  const doc = {
    documentElement: makeNode("html"),
    head: makeNode("head"),
    body: makeNode("body"),
    hidden: false,
    readyState: "complete",
    title: "Stremio",
    createElement: (tag) => makeNode(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const timers = new Set();
  const intervals = new Set();
  const win = {
    location: { hash: "#/", href: "https://web.stremio.com/#/", origin: "https://web.stremio.com", replace(h) { this.hash = h; } },
    history: { pushState() {}, replaceState() {}, back() {} },
    navigator: { userAgent: "Mozilla/5.0 dxbi-tv/2.38.511", onLine: true, language: "en-US" },
    screen: { width: 1080, height: 2400 },
    innerWidth: 1080,
    innerHeight: 2400,
    document: doc,
    localStorage,
    // Intentionally omit encodeStream on window.core to simulate Stremio Web on #/player/...
    core: {
      getState: coreState,
      dispatch: async () => {},
    },
    __dxbiTv: {
      phone: true,
      deviceInfo: () => ({ veraDecoders: { dv: true, hevc4k10: true, av1: true } }),
      veraProbeStream: async (url) => ({
        status: 206,
        total: 3_000_000_000,
        type: "video/x-matroska",
        start: "",
        resolvedUrl: `${url}?cdn=direct`,
      }),
    },
    StremioEnhancedAPI: {
      getSetting: async (a, b) => {
        const k = b === undefined ? a : b;
        return ({ quickPlay: true, preloadNext: true, ...settingsOverrides })[k] ?? null;
      },
      getSettings: async () => ({ quickPlay: true, preloadNext: true, ...settingsOverrides }),
      saveSetting: async () => true,
      registerSettings: async () => {},
      onSettingsSaved() {},
      info: (_p, msg) => logs.push(String(msg)),
      warn: (_p, msg) => logs.push(String(msg)),
      error: (_p, msg) => logs.push(String(msg)),
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    crypto: webcrypto,
    performance: { now: () => Date.now() },
    Event,
    CustomEvent: class extends Event {},
    URL,
    URLSearchParams,
    Blob,
    Response,
    CompressionStream,
    DecompressionStream,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    atob,
    btoa,
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url: String(url), headers: init.headers || {} });
      return fetchImpl(String(url), init);
    },
    console: {
      log: (...a) => logs.push(a.join(" ")),
      info: (...a) => logs.push(a.join(" ")),
      warn: (...a) => logs.push(a.join(" ")),
      error: (...a) => logs.push(a.join(" ")),
    },
    setTimeout: (fn, ms, ...args) => {
      const id = setTimeout(() => { timers.delete(id); fn(...args); }, ms);
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); clearTimeout(id); },
    setInterval: (fn, ms, ...args) => {
      const id = setInterval(fn, ms, ...args);
      intervals.add(id);
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); clearInterval(id); },
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  const ctx = vm.createContext(win);
  new vm.Script(code, { filename: "mobile/dxbi.plugin.js" }).runInContext(ctx);
  for (let i = 0; i < 40 && !win.__dxbi?.phone?.veraNextTick; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  if (Object.keys(settingsOverrides).length) {
    for (let i = 0; i < 40; i++) {
      if (Object.entries(settingsOverrides).every(([k, v]) => win.__dxbi?.settings?.[k] === v)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  const cleanup = () => {
    win.__dxbi?.destroy?.();
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  };
  return { window: win, fetchCalls, logs, cleanup };
}

describe("Play Next & next-episode pre-preparation (mobile plugin)", {
  skip: !hasEsbuild && "node_modules/esbuild not installed",
}, () => {
  test("veraNextTick prepares next episode without window.core.encodeStream, keeps addon query params, respects veraStreamHide, preserves resolvedUrl, and seeds Episode 2 Quality/retry pool", async () => {
    const streamsPayload = {
      streams: [
        {
          name: "[RD+] 2160p",
          description: "Show.S01E02.2160p.WEB-DL.H265-HIDDEN.mkv\n💾 5.0 GB",
          url: "https://cdn.example/hidden.mkv",
          behaviorHints: { filename: "Show.S01E02.2160p.WEB-DL.H265-HIDDEN.mkv" },
        },
        {
          name: "[RD+] 1080p",
          description: "Show.S01E02.1080p.AMZN.WEB-DL-GRP.mkv\n💾 2.0 GB",
          url: "https://cdn.example/s01e02-1080p.mkv",
          behaviorHints: { filename: "Show.S01E02.1080p.AMZN.WEB-DL-GRP.mkv" },
        },
        {
          name: "[RD+] 720p",
          description: "Show.S01E02.720p.WEB-DL-OTHER.mkv\n💾 0.9 GB",
          url: "https://cdn.example/s01e02-720p.mkv",
          behaviorHints: { filename: "Show.S01E02.720p.WEB-DL-OTHER.mkv" },
        },
      ],
    };
    const env = await bootMobileWithoutCoreEncode({
      settingsOverrides: { veraStreamHide: "HIDDEN" },
      coreState: async (model) => {
        if (model === "ctx") {
          return {
            profile: {
              addons: [{
                transportUrl: "https://addon.example/manifest.json?config=abc123",
                manifest: { id: "a1", name: "AIOStreams", types: ["anime"], resources: ["stream"] },
              }],
            },
          };
        }
        if (model === "player") {
          return {
            selected: {
              metaRequest: { base: "https://meta.example/manifest.json", path: { type: "anime", id: "kitsu:42" } },
              streamRequest: { path: { id: "kitsu:42:1" } },
              stream: {
                name: "[RD+] 1080p",
                description: "Show.S01E01.1080p.AMZN.WEB-DL-GRP.mkv",
                behaviorHints: { filename: "Show.S01E01.1080p.AMZN.WEB-DL-GRP.mkv" },
              },
            },
            nextVideo: { id: "kitsu:42:2", episode: 2 },
            metaItem: { type: "Ready", content: { name: "Show", id: "kitsu:42", type: "anime", videos: [] } },
          };
        }
        return null;
      },
      fetchImpl: async (url) => {
        if (url.includes("/stream/anime/kitsu%3A42%3A2.json")) {
          return { ok: true, status: 200, json: async () => streamsPayload };
        }
        return { ok: true, status: 206, headers: new Headers(), body: null };
      },
    });
    try {
      // Anime route, 24-minute episode at 20:30 (past last 15% = 1224s -> triggers prepare)
      env.window.location.hash = "#/player/enc1/Addon/Meta/anime/kitsu%3A42/kitsu%3A42%3A1";
      env.window.__dxbi.phone.veraNextTick(1230e3, 1440e3);

      let nextHash = null;
      for (let i = 0; i < 60 && !nextHash; i++) {
        await new Promise((r) => setTimeout(r, 15));
        nextHash = env.window.__dxbi.phone.veraNextLink();
      }
      assert.ok(nextHash && nextHash.startsWith("#/player/"), `expected encoded #/player/ link, got: ${nextHash}`);
      assert.ok(
        env.fetchCalls.some((c) => c.url === "https://addon.example/stream/anime/kitsu%3A42%3A2.json?config=abc123"),
        `addon query params must be preserved (saw: ${JSON.stringify(env.fetchCalls.map((c) => c.url))})`,
      );
      assert.equal(
        env.window.__dxbi.veraResolvedUrl("https://cdn.example/s01e02-1080p.mkv"),
        "https://cdn.example/s01e02-1080p.mkv?cdn=direct",
        "veraNextLink should re-stamp resolvedUrl for instant ExoPlayer handoff",
      );
      // Episode 2 should have Quality choices (1080p + 720p, without HIDDEN 2160p)
      const qualities = env.window.__dxbi.veraStreamChoices("kitsu:42:2", nextHash);
      assert.ok(qualities.some((q) => q.res === 1080 && q.current), "Episode 2 Quality list has current 1080p stream");
      assert.ok(qualities.some((q) => q.res === 720), "Episode 2 Quality list keeps lower resolution tier");
      assert.equal(qualities.some((q) => q.res === 2160), false, "veraStreamHide excludes HIDDEN stream from Episode 2");
    } finally {
      env.cleanup();
    }
  });

  test("veraNextLinkAsync runs on-demand preparation even when tapped early or with quickPlay off (force: true)", async () => {
    const env = await bootMobileWithoutCoreEncode({
      settingsOverrides: { quickPlay: false },
      coreState: async (model) => {
        if (model === "ctx") {
          return {
            profile: {
              addons: [{
                transportUrl: "https://addon.example/manifest.json",
                manifest: { id: "a1", name: "Addon", types: ["series"], resources: ["stream"] },
              }],
            },
          };
        }
        if (model === "player") {
          return {
            selected: {
              metaRequest: { base: "https://meta.example/manifest.json", path: { type: "series", id: "tt10" } },
              streamRequest: { path: { id: "tt10:1:1" } },
              stream: { name: "[RD+] 1080p", description: "Ep1.1080p.mkv" },
            },
            nextVideo: { id: "tt10:1:2", season: 1, episode: 2 },
            metaItem: { type: "Ready", content: { name: "Show", id: "tt10", type: "series", videos: [] } },
          };
        }
        return null;
      },
      fetchImpl: async (url) => {
        if (url.includes("/stream/series/tt10%3A1%3A2.json")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              streams: [{
                name: "[RD+] 1080p",
                description: "Ep2.1080p.mkv\n💾 1.5 GB",
                url: "https://cdn.example/ep2.mkv",
                behaviorHints: { filename: "Ep2.1080p.mkv" },
              }],
            }),
          };
        }
        return { ok: true, status: 206, headers: new Headers(), body: null };
      },
    });
    try {
      env.window.location.hash = "#/player/enc1/Addon/Meta/series/tt10/tt10%3A1%3A1";
      const hash = await env.window.__dxbi.phone.veraNextLinkAsync(5000, { force: true });
      assert.ok(hash && hash.startsWith("#/player/"), `expected on-demand #/player/ link, got: ${hash}`);
      assert.equal(env.window.location.hash, "#/player/enc1/Addon/Meta/series/tt10/tt10%3A1%3A1", "never leaves #/player/ route");
    } finally {
      env.cleanup();
    }
  });

  test("onDemand accelerate does not early-settle on CAM-only fast addon and picks slower clean addon", { skip: !hasEsbuild && "esbuild not installed" }, async () => {
    const state = {
      ctx: {
        profile: {
          addons: [
            { transportUrl: "https://addon-cam.example/manifest.json", manifest: { id: "cam", name: "Fast CAM", resources: ["stream"], types: ["series"], idPrefixes: ["tt"] } },
            { transportUrl: "https://addon-good.example/manifest.json", manifest: { id: "good", name: "Good Addon", resources: ["stream"], types: ["series"], idPrefixes: ["tt"] } },
          ],
        },
      },
      streaming_server: { settings: { type: "Err" } },
      player: {
        selected: {
          stream: { name: "[RD+] 1080p", description: "Show.S01E01.1080p.WEB-DL-NTb.mkv", url: "https://cdn.example/ep1.mkv", behaviorHints: { filename: "Show.S01E01.1080p.WEB-DL-NTb.mkv" } },
          metaRequest: { base: "https://v3-cinemeta.strem.io/manifest.json", path: { type: "series", id: "tt1234567" } },
          streamRequest: { path: { type: "series", id: "tt1234567:1:1" } },
        },
        metaItem: { type: "Ready", content: { name: "Show", id: "tt1234567", type: "series", videos: [{ id: "tt1234567:1:1", season: 1, episode: 1 }, { id: "tt1234567:1:2", season: 1, episode: 2 }] } },
        nextVideo: { id: "tt1234567:1:2", season: 1, episode: 2, released: "2020-01-01T00:00:00.000Z" },
      },
    };
    const env = await bootMobileWithoutCoreEncode({
      coreState: (name) => state[name],
      fetchImpl: async (url) => {
        if (url.includes("addon-cam.example")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              streams: [{ name: "[RD+] 1080p CAM", description: "Show.S01E02.CAM.mkv", url: "https://cdn.example/ep2-cam.mkv" }],
            }),
          };
        }
        if (url.includes("addon-good.example")) {
          await new Promise((r) => setTimeout(r, 120));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              streams: [{ name: "[RD+] 1080p", description: "Show.S01E02.1080p.WEB-DL-NTb.mkv", url: "https://cdn.example/ep2-good.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB-DL-NTb.mkv" } }],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    try {
      env.window.location.hash = "#/player/enc1/Addon/Meta/series/tt1234567/tt1234567%3A1%3A1";
      const ready = await env.window.__dxbi.phone.veraNextPeekAsync(2500, { onDemand: true, playbackId: "pb-ondemand" });
      assert.ok(ready, "onDemand prepared result");
      assert.equal(ready.item?.st?.url, "https://cdn.example/ep2-good.mkv", "must wait for clean addon instead of early-settling on CAM");
    } finally {
      env.cleanup();
    }
  });
});

describe("dxbi-tv.js closeHandoff Play Next & fallback resilience", { skip: !androidRoot }, () => {
  function runCloseHandoffHarness({
    veraNextLink = () => null,
    veraNextLinkAsync = null,
    veraNextPeek = null,
    veraNextPeekAsync = null,
    veraNextCommit = null,
    findStream = null,
    veraSaved = null,
    nextDeepLinks = null,
    partyInfo = null,
    withPartyPoll = false,
    readPlayerState = null,
    coreSubscribe = null,
  } = {}) {
    const calls = [];
    const session = createPlaybackSession();
    let curHash = "#/player/ep1";
    const location = {
      get _hash() { return curHash; },
      set _hash(v) { curHash = v; },
      get hash() { return curHash; },
      set hash(v) { curHash = v; onRoute(); },
      href: "https://vera.local/#/player/ep1",
      replace(link) { calls.push(["replace", link]); curHash = link; },
    };
    const win = {
      location,
      history: { back: () => calls.push(["back"]) },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __veraOnCoreEvent: coreSubscribe,
      __dxbi: {
        streamHints: () => ({}),
        veraLinkVerdict: async () => "allow",
        findStream,
        ...(partyInfo ? { partyInfo } : withPartyPoll ? { partyInfo: () => null } : {}),
        phone: {
          veraNextLink,
          veraNextLinkAsync,
          ...(veraNextPeek ? { veraNextPeek } : {}),
          ...(veraNextPeekAsync ? { veraNextPeekAsync } : {}),
          ...(veraNextCommit ? { veraNextCommit } : {}),
          veraCalledOff: (h) => calls.push(["calledOff", h]),
        },
      },
      __dxbiEngine: {
        afterPlaying: (vid, fin) => calls.push(["afterPlaying", vid, fin]),
      },
      ...(veraSaved !== null ? { __veraSaved: { "#/player/ep1": veraSaved } } : {}),
    };
    const native = {
      veraNextEnd: (tok) => calls.push(["veraNextEnd", tok || 0]),
      control: (msg) => calls.push(["control", msg]),
    };
    const apiAdapter = createPluginAdapter({ win });
    const tv = { playHash: (link) => link, onProgress: (t) => calls.push(["progress", t]) };
    const discardNextRoute = () => {
      const pending = session.discardLaunch();
      if (pending?.nextToken) native.veraNextEnd(pending.nextToken);
    };
    const closeRoutePlayback = (route) => {
      if (route?.playbackId && !route.veraClosed) native.control({ cmd: "close", playbackId: route.playbackId });
      if (route?.previousPlaybackId && route.previousPlaybackId !== route.playbackId) native.control({ cmd: "close", playbackId: route.previousPlaybackId });
    };
    const startHandoff = () => calls.push(["startHandoff", location.hash]);
    let partyCtrl = null;
    const stopPartyPoll = () => partyCtrl?.stopPartyPoll();
    const onRoute = () => {
      const pendingLaunch = session.peekLaunch();
      if (pendingLaunch && pendingLaunch.hash !== location.hash) discardNextRoute();
      if (tv.partyRouteRequest && tv.partyRouteRequest.hash !== location.hash) tv.partyRouteRequest = null;
      const active = session.getActive();
      if (/^#\/player\//.test(location.hash)) { startHandoff(); }
      else if (active?.partyRoute?.hash !== location.hash &&
          !(active && typeof active.findingNext === "function" && active.findingNext(location.hash))) {
        const previous = session.clearActive();
        previous?.stopSubs?.();
        if (previous?.pending) previous.cancel?.();
        partyCtrl?.partyClosing(previous, "route left");
        closeRoutePlayback(previous);
        stopPartyPoll();
      }
    };
    if (withPartyPoll) {
      partyCtrl = createPartyController({
        tv, native, api: apiAdapter, session, onRoute, startHandoff, checkLateNext: () => {}, loc: location, hist: win.history, win,
      });
    }
    const { closeHandoff } = createRetryCloseController({
      tv, native, api: apiAdapter, session,
      core: () => ({ dispatch: () => {} }),
      dispatch: (a) => calls.push(["dispatch", a.args.action]),
      playerState: readPlayerState || (async () => ({
        selected: { metaRequest: { path: { type: "series", id: "tt1" } }, stream: {} },
        metaItem: { type: "Ready", content: { name: "Show", videos: [{ id: "tt1:1:1" }] } },
        libraryItem: { state: {} },
        nextVideo: { id: "tt1:1:2", deepLinks: nextDeepLinks || {} },
      })),
      note: () => {},
      toast: (msg) => calls.push(["toast", msg]),
      isPhone: true,
      stopPartyPoll,
      discardNextRoute,
      startHandoff,
      nextLink,
      isAiredNext,
      loc: location,
      hist: win.history,
      nav: win.navigator,
      win,
    });
    tv.cancelNext = (tok) => {
      const t = Number(tok) || 0;
      const active = session.getActive();
      const request = active?.requestToken || active?.nextToken;
      const handoffMatch = !!(active && !active.veraClosed && request && (!t || request === t));
      const closingMatch = !!(active?.veraClosed && (!t || active.veraNextToken === t));
      if (closingMatch && active.savingClose) {
        session.markCalledOff(t);
        active.veraNextCancelled = true;
        return;
      }
      const sup = session.supersede(handoffMatch ? active.hash : "", t);
      const pendingMatch = sup.pendingMatch;
      const requestedHash = (sup.clearedLaunch && sup.clearedLaunch.hash) || (handoffMatch && active.hash) || "";
      if (pendingMatch || handoffMatch || closingMatch) {
        const cancelledHash = requestedHash || (closingMatch && active.hash) || "";
        if (handoffMatch || closingMatch) {
          active.stopSubs?.();
          active.veraNextCancelled = true;
          const previous = session.clearActive();
          stopPartyPoll();
          if (handoffMatch) {
            previous?.cancel?.();
            closeRoutePlayback(previous);
          }
        }
        if (cancelledHash && location.hash === cancelledHash) win.history.back();
      }
      if (t || requestedHash) apiAdapter.viewer.calledOff(requestedHash, t);
    };
    session.promotePlaying({ hash: location.hash, videoId: "tt1:1:1", playbackId: "p1", viewer: "", started: Date.now() });
    if (withPartyPoll) partyCtrl.startPartyPoll();
    const api = {
      onRoute,
      cancelNext: (tok) => tv.cancelNext(tok),
      handoff: () => session.getActive(),
      setStartedNext: (h, tok, pid) => { curHash = h; session.promotePlaying({ hash: h, videoId: "tt1:1:2", playbackId: pid, viewer: "", nextToken: tok, started: Date.now() }); },
      setNewer: (h) => { curHash = h; session.promotePlaying({ hash: h, videoId: "tt9", playbackId: "p2", viewer: "" }); },
      pollRunning: () => (partyCtrl ? partyCtrl.isPollRunning() : false),
    };
    return {
      calls,
      api,
      location,
      cleanup() {
        stopPartyPoll();
      },
      close(opts = {}) {
        return closeHandoff(1200000, 1440000, !!opts.ended, null, opts.next !== false, null, null, "#/player/ep1", "p1", null, true, null, opts.nextToken || 0);
      },
    };
  }

  test("Play Next finishes when core event registration throws and uses the last state it read", async () => {
    let stateReads = 0;
    const { calls, close } = runCloseHandoffHarness({
      coreSubscribe: () => { throw new Error("core not ready"); },
      readPlayerState: async () => {
        stateReads++;
        return {
          metaItem: { type: "Ready", content: { name: "Show", videos: [{ id: "tt1:1:1" }] } },
          libraryItem: {},
        };
      },
      veraNextLink: () => "#/player/ep2",
    });
    await close({ ended: true, nextToken: 1000042 });
    assert.equal(stateReads, 1, "marking the episode watched reuses the bounded read");
    assert.ok(calls.some(([k, action]) => k === "dispatch" && action === "MarkVideoAsWatched"));
    assert.ok(calls.some(([k, link]) => k === "replace" && link === "#/player/ep2"));
  });

  test("a finished close waits for Core to populate initially missing details", async () => {
    let stateReads = 0;
    const { calls, close } = runCloseHandoffHarness({
      readPlayerState: async () => ++stateReads === 1 ? {} : {
        metaItem: { type: "Ready", content: { name: "Show", videos: [{ id: "tt1:1:1" }] } },
        libraryItem: {},
      },
      veraNextLink: () => "#/player/ep2",
    });
    await close({ ended: true });
    assert.equal(stateReads, 2);
    assert.ok(calls.some(([k, action]) => k === "dispatch" && action === "MarkVideoAsWatched"));
  });

  test("dx.findStream navigating to #/detail/... no longer aborts Play Next", async () => {
    const { calls, close } = runCloseHandoffHarness({
      findStream: async (_media) => {
        // Simulate dx.findStream calling navigate("/detail/series/tt1/tt1:1:2")
        // which triggers hashchange -> onRoute()
        return { link: "#/player/found-ep2" };
      },
    });
    // Explicitly wrap findStream to mutate location.hash during search
    let navHit = false;
    const h2 = runCloseHandoffHarness({
      findStream: async () => {
        // Fire onRoute via hash mutation on the harness
        navHit = true;
        return { link: "#/player/found-ep2" };
      },
    });
    await h2.close();
    assert.equal(navHit, true);
    assert.ok(h2.calls.some(([k, v]) => k === "replace" && v === "#/player/found-ep2"));
    await close();
    assert.ok(calls.some(([k, v]) => k === "replace" && v === "#/player/found-ep2"));
  });

  test("actual #/detail/... hashchange mid-findStream preserves closing handoff and launches next episode", async () => {
    let routeCb = () => {};
    let curHash = "#/player/ep1";
    const calls = [];
    const location = {
      get hash() { return curHash; },
      set hash(v) { curHash = v; routeCb(); },
      href: "https://vera.local/#/player/ep1",
      replace(link) { calls.push(["replace", link]); curHash = link; },
    };
    const win2 = {
      location,
      history: { back: () => calls.push(["back"]) },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __dxbi: {
        streamHints: () => ({}),
        veraLinkVerdict: async () => "allow",
        findStream: async () => {
          location.hash = "#/detail/series/tt1/tt1%3A1%3A2";
          return { link: "#/player/ep2-from-detail" };
        },
        phone: { veraNextLink: () => null, veraNextLinkAsync: async () => null },
      },
      __dxbiEngine: {},
    };
    const session = createPlaybackSession();
    session.promotePlaying({ hash: "#/player/ep1", videoId: "tt1:1:1", playbackId: "p1", viewer: "" });
    const apiAdapter = createPluginAdapter({ win: win2 });
    const native2 = { veraNextEnd: () => calls.push(["veraNextEnd"]), control() {} };
    const tv = { playHash: (link) => link, onProgress: () => {} };
    const { closeHandoff } = createRetryCloseController({
      tv, native: native2, api: apiAdapter, session,
      core: () => ({ dispatch: () => {} }),
      dispatch: () => {},
      playerState: async () => ({ selected: { metaRequest: { path: { type: "series", id: "tt1" } }, stream: {} }, nextVideo: { id: "tt1:1:2", deepLinks: {} } }),
      note: () => {},
      toast: (m) => calls.push(["toast", m]),
      isPhone: true,
      stopPartyPoll() {},
      discardNextRoute() { session.discardLaunch(); },
      startHandoff() {},
      nextLink,
      isAiredNext,
      loc: location,
      hist: win2.history,
      nav: win2.navigator,
      win: win2,
    });
    routeCb = () => {
      const active = session.getActive();
      if (!/^#\/player\//.test(location.hash) &&
          active?.partyRoute?.hash !== location.hash &&
          !(active && typeof active.findingNext === "function" && active.findingNext(location.hash))) {
        session.clearActive();
      }
    };
    const clock = createScaledClock(20);
    const realDate = globalThis.Date;
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    globalThis.Date = clock.Date;
    globalThis.setTimeout = clock.setTimeout;
    globalThis.clearTimeout = clock.clearTimeout;
    try {
      await closeHandoff(1200000, 1440000, true, null, true, null, null, "#/player/ep1", "p1", null, true, null, 0);
    } finally {
      globalThis.Date = realDate;
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
    assert.deepEqual(calls, [["replace", "#/player/ep2-from-detail"]]);
  });

  test("Back cancel on VeraStarting aborts pending Play Next and no-stream calls veraNextEnd + toast", async () => {
    let release;
    const waiting = new Promise((r) => { release = r; });
    const h = runCloseHandoffHarness({
      veraNextLinkAsync: () => waiting,
    });
    const done = h.close();
    await new Promise((r) => setTimeout(r, 10));
    h.api.cancelNext();
    release("#/player/too-late");
    await done;
    assert.equal(h.calls.some(([k]) => k === "replace"), false, "cancelled Play Next must not replace hash");

    const h2 = runCloseHandoffHarness({
      veraNextLinkAsync: async () => null,
      findStream: async () => null,
    });
    await h2.close();
    assert.ok(h2.calls.some(([k]) => k === "veraNextEnd"), "no next stream dismisses VeraStarting");
    assert.ok(h2.calls.some(([k]) => k === "toast"), "no next stream shows toast");
  });

  test("saved download next episode is checked before veraNextLink so veraLast is not clobbered", async () => {
    let veraNextCalled = false;
    const h = runCloseHandoffHarness({
      veraSaved: { link: "#/player/saved-ep2", title: "S1 · E2" },
      veraNextLink: () => { veraNextCalled = true; return "#/player/online-ep2"; },
    });
    await h.close();
    assert.equal(veraNextCalled, false, "veraNextLink must not run when saved download link is used");
    assert.ok(h.calls.some(([k, v]) => k === "replace" && v === "#/player/saved-ep2"));
  });

  test("nextTitle formats seasonless anime without Sundefined", () => {
    const script = read(androidRoot, "tv/app/src/main/assets/dxbi-tv.js");
    const line = script.match(/const nextTitle = [^\n]+;/)?.[0];
    assert.ok(line, "nextTitle found");
    const nextTitle = vm.runInNewContext(`${line}\nnextTitle`, {});
    assert.equal(nextTitle({ season: 2, episode: 5, title: "Dawn" }), "S2 · E5 · Dawn");
    assert.equal(nextTitle({ episode: 12, name: "Finale" }), "E12 · Finale");
  });

  test("Watch Party guests are blocked from Next while host advances, and cancelNext(tok) unwinds Ep 2 hash", async () => {
    const guest = runCloseHandoffHarness({
      partyInfo: () => ({ code: "ABC-123", people: ["Host"], host: false }),
      veraNextLink: () => { throw new Error("guest must not call veraNextLink"); },
    });
    await guest.close({ next: true, nextToken: 7 });
    assert.equal(guest.calls.some((c) => c[0] === "replace"), false, "Watch Party guest must not advance to Ep 2");

    const host = runCloseHandoffHarness({
      partyInfo: () => ({ code: "ABC-123", people: ["Guest"], host: true }),
      veraNextLink: () => "#/player/host-ep2",
    });
    await host.close({ next: true, nextToken: 9 });
    assert.ok(host.calls.some((c) => c[0] === "replace" && c[1] === "#/player/host-ep2"), "Watch Party host must advance to Ep 2");

    // Pressing Back on VeraStarting after location.replace(ep2) unwinds hash & calls veraCalledOff
    host.api.cancelNext(9);
    assert.ok(host.calls.some((c) => c[0] === "calledOff" && c[1] === "#/player/host-ep2"), "cancelNext(tok) reverts Ep 2 tracking");
    assert.ok(host.calls.some((c) => c[0] === "back"), "cancelNext(tok) runs history.back() when still on Ep 2 hash");
  });
  test("party poll stops on closeHandoff so findStream fallback is never aborted, and Back during peekAsync unwinds cleanly", async () => {
    // 1. Party poll running during a slow findStream fallback (> 1 s) must NOT clear handoff or send close
    let h1Ref = null;
    const h1 = runCloseHandoffHarness({
      withPartyPoll: true,
      findStream: async () => {
        h1Ref.location.hash = "#/detail/series/tt1/tt1%3A1%3A2";
        await new Promise((r) => setTimeout(r, 1150));
        return { link: "#/player/ep2-fallback" };
      },
    });
    h1Ref = h1;
    try {
      assert.equal(h1.api.pollRunning(), true, "party poll active before close");
      await h1.close({ next: true, nextToken: 41 });
      assert.equal(h1.api.pollRunning(), false, "party poll stopped on close");
      assert.ok(h1.calls.some(([k, v]) => k === "replace" && v === "#/player/ep2-fallback"), "fallback launched ep2 without party poll abort");
      assert.equal(h1.calls.some(([k, v]) => k === "control" && v?.cmd === "close"), false, "party poll must not send close");
    } finally {
      h1.cleanup();
    }

    // 2. Back (cancelNext) during closeHandoff's veraNextPeekAsync must clear handoff, call history.back(), call veraNextEnd, and NOT toast error
    let resolvePeek;
    const h2 = runCloseHandoffHarness({
      withPartyPoll: true,
      veraNextPeek: () => null,
      veraNextPeekAsync: () => new Promise((r) => { resolvePeek = r; }),
      veraNextCommit: () => { throw new Error("must not commit cancelled peek"); },
    });
    try {
      const p = h2.close({ next: true, nextToken: 42 });
      await new Promise((r) => setTimeout(r, 10));
      h2.api.cancelNext(42);
      resolvePeek({ hash: "#/player/ep2-cancelled" });
      await p;
      assert.equal(h2.api.handoff(), null, "handoff cleared after Back during peekAsync");
      assert.equal(h2.api.pollRunning(), false, "party poll stopped");
      assert.ok(h2.calls.some(([k]) => k === "back"), "history.back() unwinds #/player/ep1");
      assert.ok(h2.calls.some(([k, v]) => k === "veraNextEnd" && v === 42), "veraNextEnd(42) called");
      assert.equal(h2.calls.some(([k]) => k === "replace"), false, "cancelled next must not navigate to ep2");
      assert.equal(h2.calls.some(([k]) => k === "toast"), false, "user Back cancel must not show error toast");
    } finally {
      h2.cleanup();
    }

    // 3. cancelNext after handoff.started sends native.control close to avoid orphaning native PlayerActivity
    const h3 = runCloseHandoffHarness({ withPartyPoll: false });
    try {
      h3.api.setStartedNext("#/player/ep2-started", 43, "pb-ep2");
      h3.api.cancelNext(43);
      assert.ok(h3.calls.some(([k, v]) => k === "control" && v?.cmd === "close" && v?.playbackId === "pb-ep2"), "sends native close for started next playback");
      assert.equal(h3.api.handoff(), null);
    } finally {
      h3.cleanup();
    }
  });
});

describe("Android phone Skip intro / Skip outro / Up next redesign contracts", { skip: !androidRoot }, () => {
  test("PlayerActivity delegates overlays to PhoneControls via Controls interface while keeping TV XML and PiP safe", () => {
    const controls = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerControls.kt");
    const player = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const phoneControls = read(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhoneControls.kt");
    const tvPhone = read(androidRoot, "tv/app/src/tv/java/com/notdxbi/dxbi/tv/Phone.kt");
    const mobilePhone = read(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/Phone.kt");
    const main = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");

    assert.match(controls, /val drawsOverlays: Boolean get\(\) = false/);
    assert.match(controls, /fun skipState\(segment: Segment\?, runsToEnd: Boolean, onSkip: \(\) -> Unit\)/);
    assert.match(controls, /fun upNextState\(visible: Boolean, title: String, thumbnail: String, secondsLeft: Int, totalSeconds: Int, onPlay: \(\) -> Unit, onDismiss: \(\) -> Unit\)/);

    assert.match(player, /private var upNextShowing = false/);
    assert.match(player, /private fun doSkip\(seg: Segment\? = showing, manual: Boolean = true\)/);
    assert.match(player, /if \(guestInParty\) return[\s\S]{0,80}val goNext = if \(manual\) hasNext else \(upNextSeconds > 0 && !upNextDismissed\)/);
    assert.match(player, /PlaybackBus\.beginFallbackCover\(transitionLabel\)/);
    assert.match(player, /PlaybackBus\.onPlayerShown\(this, incomingHandoffToken, startingToken, veraPlaybackId\)/);
    assert.match(player, /registerFrameCommitCallback\(shown\)[\s\S]*?if \(hardware && !firstDrawReported\) decor\.postDelayed\(shown, 750L\) else shown\.run\(\)/);
    assert.match(main, /private fun goBack\(\) \{\s+if \(PlaybackBus\.cancelActiveFallbackOrCover\(\)\) return\s+web\.evaluateJavascript/);
    assert.match(player, /private val guestInParty: Boolean get\(\) = party && !partyHost/);
    assert.match(player, /DISCONTINUITY_REASON_SEEK/);

    assert.match(phoneControls, /override val drawsOverlays: Boolean = true/);
    assert.match(phoneControls, /private fun SkipPillOverlay\(/);
    assert.match(phoneControls, /private fun UpNextCardOverlay\(/);
    assert.match(phoneControls, /isCredits && item\.runsToEnd && hasNextState -> "Next episode"/);
    assert.match(phoneControls, /else -> "Skip outro"/);
    assert.match(phoneControls, /val nextLabel = if \(nextTitleState\.isNotEmpty\(\)\) "Next episode: \$nextTitleState" else "Next episode"/);
    assert.match(phoneControls, /BarIcon\(VeraUiIcons\.SkipNext, nextLabel\) \{ leave\(true\) \}/);
    assert.match(phoneControls, /Box\(Modifier\.width\(1\.dp\)\.height\(16\.dp\)\.background\(VeraTokens\.Video\.Rule\)\)/);
    assert.match(phoneControls, /overflow = TextOverflow\.Ellipsis, modifier = Modifier\.weight\(1f, fill = false\)/);
    assert.match(phoneControls, /indication = androidx\.compose\.material3\.ripple\(color = Color\.Black\)/);
    assert.match(controls, /fun setHasNext\(hasNext: Boolean, title: String = ""\) \{\}/);

    // REV 131 unified segment sanitization & continuous short-show card window
    assert.match(player, /veraValidSegments\(segments, durationMs\)/);
    assert.match(player, /exo\.duration < 30_000/);
    assert.match(player, /veraUpNextCardWindowMs\(duration, veraCardMs, \(upNextSeconds \* 1000\.0 \* speed\)\.toLong\(\)\)/);
    assert.match(player, /private var upNextTotal = 0/);
    assert.match(player, /if \(pid\.isNotEmpty\(\) && pid != veraPlaybackId\) return/);
    assert.match(player, /if \(next != null && ::controls\.isInitialized\) updateUpNext\(\)/);

    assert.match(mobilePhone, /private val fallbackCoverPort = object : FallbackCoverPort/);
    assert.match(mobilePhone, /PlaybackBus\.fallbackCover = fallbackCoverPort/);
    assert.match(tvPhone, /fun player\(host: PlayerHost, stream: JSONObject\): PlayerHooks\? = TvPlayerHooks\(host, stream\)/);
    assert.doesNotMatch(tvPhone, /fun (startingTransition|clearStartingNext|cancelStarting|onPlayerShown|shouldDropNextPlay)\(/);
  });

  test("REV 129 dxbi-tv.js late next control emits once for aired nextVideo, skips guests/movies, and unlocks when guest becomes host", async () => {
    const controls = [];
    let party = { code: "ABC", host: false, people: ["Host", "Me"] };
    let nextVideo = null;
    const intervals = new Set();
    const timers = new Set();
    const winLate = {
      __dxbi: {
        veraLinkVerdict: async () => "allow",
        partyInfo: () => party,
        veraViewer: () => "v1",
      },
    };
    const session = createPlaybackSession();
    const loc = { hash: "#/player/enc/a/m/series/tt1/tt1%3A1%3A1" };
    session.promotePlaying({ hash: loc.hash, videoId: "tt1:1:1", metaType: "series", playbackId: "pb1", viewer: "v1", started: Date.now(), hasNextSent: false });
    const apiAdapter = createPluginAdapter({ win: winLate });
    const native = { control: (msg) => controls.push(msg) };
    const { checkLateNext } = createPayloadHelper({
      api: apiAdapter,
      native,
      session,
      playerState: async () => ({
        selected: { metaRequest: { path: { type: "series", id: "tt1" } }, streamRequest: { path: { id: "tt1:1:1" } } },
        nextVideo: nextVideo ? { ...nextVideo, deepLinks: { player: "#/player/next" } } : null,
      }),
      pickSubtitles: async () => [],
      isPhone: true,
      loc,
      doc: null,
      nav: { onLine: true },
      win: winLate,
    });
    const partyCtrl = createPartyController({
      tv: {},
      native,
      api: apiAdapter,
      session,
      onRoute() {},
      startHandoff() {},
      checkLateNext,
      loc,
      hist: { replaceState() {} },
      win: winLate,
    });
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    globalThis.setTimeout = (fn, ms) => { const id = realSetTimeout(() => { timers.delete(id); fn(); }, Math.min(ms, 20)); timers.add(id); return id; };
    globalThis.clearTimeout = (id) => { timers.delete(id); realClearTimeout(id); };
    globalThis.setInterval = (fn, ms) => { const id = realSetInterval(fn, Math.min(ms, 25)); intervals.add(id); return id; };
    globalThis.clearInterval = (id) => { intervals.delete(id); realClearInterval(id); };
    const api = {
      checkLateNext,
      startPartyPoll: partyCtrl.startPartyPoll,
      stopPartyPoll: partyCtrl.stopPartyPoll,
      handoff: () => session.getActive(),
    };
    try {
      // Guest in party: even when nextVideo arrives, must NOT emit next
      nextVideo = { id: "tt1:1:2", season: 1, episode: 2, name: "Ep 2", released: "2020-01-01T00:00:00Z", thumbnail: "https://img/2.jpg" };
      await api.checkLateNext(api.handoff(), { poll: false });
      assert.equal(controls.some((c) => c.cmd === "next"), false, "guest must not receive late next");

      // Promoted to host: startPartyPoll detects transition and emits late next once
      api.startPartyPoll();
      party = { code: "ABC", host: true, people: ["Me"] };
      await new Promise((r) => realSetTimeout(r, 80));
      api.stopPartyPoll();
      const nextMsgs = controls.filter((c) => c.cmd === "next");
      assert.equal(nextMsgs.length, 1, "promoted host receives exactly one late next control");
      assert.equal(nextMsgs[0].playbackId, "pb1");
      assert.equal(nextMsgs[0].next.title, "S1 · E2 · Ep 2");
      assert.equal(nextMsgs[0].next.thumbnail, "https://img/2.jpg");
    } finally {
      api.stopPartyPoll();
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      for (const id of timers) realClearTimeout(id);
      for (const id of intervals) realClearInterval(id);
    }
  });
});

describe("REV 128 Play Next picker, short-show timing, Watch Party & lifecycle regressions", () => {
  function loadPickerHelpers() {
    const pluginSrc = read(repoRoot, "dxbi.plugin.js");
    const epA = pluginSrc.indexOf("/* VERA:BEGIN vera/core/episodes.js */");
    const epB = pluginSrc.indexOf("/* VERA:END vera/core/episodes.js */");
    assert.ok(epA > 0 && epB > epA, "episodes.js markers found");
    const a = pluginSrc.indexOf("  const FLAG_LANG =");
    const b = pluginSrc.indexOf("  const streamTools =");
    assert.ok(a > 0 && b > a, "FLAG_LANG..streamTools found");
    const ctx = {
      settings: { quickPlay: true, quickPlayQuality: "2160", quickPlayFallback: "best", veraMaxRate: "0", veraAdaptiveRate: false, veraHdrScreen: "auto", veraStreamHide: "", veraStreamPrefer: "", veraOriginalAudio: true },
      localStorage: { getItem: () => null, setItem() {} },
      window: { matchMedia: () => ({ matches: true }) },
      store: { get: () => ({}), set() {} },
      viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
      quickPlay: { remember() {} },
      watchParty: { streamHints: (st) => ({ infoHash: st.infoHash || null, filename: st.behaviorHints?.filename || null, bingeGroup: st.behaviorHints?.bingeGroup || null }) },
      URL, Map, Set, Date, Math, Number, String, Array, Object, RegExp, JSON, Promise,
    };
    const helpers = vm.runInNewContext(
      `${pluginSrc.slice(epA, epB)}\n${pluginSrc.slice(a, b)}\n({ veraRuntimeSec, veraPick, veraStreamRules, veraLast, veraLink, veraNextTriggerSec, veraNextCardWindowSec, veraTraitsOf, veraSameFile, veraNormalizeStreams, describeStream })`,
      ctx,
    );
    return { ...helpers, ctx };
  }

  test("veraNextTriggerSec covers 30s-60m shows, early credits, bogus credits, and nextCardSec=0", () => {
    const { veraNextTriggerSec } = loadPickerHelpers();
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `expected ${a} ≈ ${b}`);
    assert.equal(veraNextTriggerSec(20, 0, 35), Infinity);
    close(veraNextTriggerSec(30, 0, 35), 4.5);
    close(veraNextTriggerSec(60, 0, 35), 5);
    close(veraNextTriggerSec(90, 0, 35), 5);
    close(veraNextTriggerSec(180, 0, 35), 79); // card window 11 s at 3:00, cardAt=169, cardAt-90=79
    close(veraNextTriggerSec(420, 0, 35), 294); // 7m Bluey: 4:54
    close(veraNextTriggerSec(660, 0, 35), 462); // 11m Adventure Time: 7:42
    close(veraNextTriggerSec(1320, 0, 35), 924); // 22m sitcom/anime: 15:24
    close(veraNextTriggerSec(2700, 0, 35), 2280); // 45m: 38:00
    close(veraNextTriggerSec(3600, 0, 35), 3180); // 60m: 53:00
    // Valid second-half credits pull trigger earlier
    close(veraNextTriggerSec(1320, 1020, 35), 870); // 1020 - 150
    // Two episodes in one file: the first one's credits, just past half way, aren't the file's
    close(veraNextTriggerSec(1340, 672, 35), 938);
    // Bogus early credits and degenerate EOF credits (> dur - 5) are ignored
    close(veraNextTriggerSec(1320, 10, 35), 924);
    close(veraNextTriggerSec(682, 681.966, 35), 682 * 0.70);
    // nextCardSec=0 disables cardAt term
    close(veraNextTriggerSec(180, 0, 0), 126);
    // REV 131: Vera's 50 s card is the default when no nextCardSec is passed
    close(veraNextTriggerSec(1320, 0), veraNextTriggerSec(1320, 0, 50));
    close(veraNextTriggerSec(1320, 0), 924); // base 15:24 still sooner than cardAt (1270) - 90
    close(veraNextTriggerSec(600, 0), 420); // base 7:00 (cardAt 550 - 90 = 460)
  });

  test("veraNextCardWindowSec opens the card continuously from 30 s shorts to full episodes (REV 131)", () => {
    const { veraNextCardWindowSec: w } = loadPickerHelpers();
    const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `expected ${a} ≈ ${b}`);
    close(w(30, 50, 10), 10); // the countdown alone
    close(w(120, 50, 10), 10);
    close(w(180, 50, 10), 11); // no cliff past 2:00
    close(w(420, 50, 10), 15); // 7 min (Bluey)
    close(w(660, 50, 10), 19); // 11 min: a cartoon's credits run about 35 s
    close(w(900, 50, 10), 23);
    close(w(1200, 60, 10), 60); // 20 min: the whole setting, the longest one too
    close(w(1320, 50, 10), 50); // 22 min
    close(w(1320, 35, 10), 35); // a shorter setting is kept
    close(w(1320, 60, 10), 60);
    close(w(150, 60, 10), 10.5); // countdown + (150-120)/60
    close(w(60, 50, 30), 20); // a long countdown is held to a third of the video
    // Off, no duration, and under 30 s: no card window
    assert.equal(w(1320, 0, 10), 0);
    assert.equal(w(1320, "0", 10), 0);
    assert.equal(w(20, 50, 10), 0);
    assert.equal(w(NaN, 50, 10), 0);
    // continuous: never steps back as the video gets longer
    let last = 0;
    for (let d = 30; d <= 3600; d += 5) {
      const v = w(d, 50, 10);
      assert.ok(v >= last - 1e-9, `window at ${d}s (${v}) is below ${last}`);
      last = v;
    }
  });

  test("VC-1 and MPEG-2 releases are read and kept off a device without their decoder (REV 131)", () => {
    const { veraTraitsOf, veraPick, describeStream } = loadPickerHelpers();
    const vc1 = "Adventure.Time.S04E10.Goliad.1080p.BluRay.REMUX.VC-1.DD.2.0-EPSiLON.mkv";
    const mpeg2 = "Courage.S01E01.480p.DVD.REMUX.MPEG-2.DD.2.0.mkv";
    assert.deepEqual([...veraTraitsOf(vc1)], ["vc1"]);
    assert.deepEqual([...veraTraitsOf(mpeg2)], ["mpeg2"]);
    assert.deepEqual([...veraTraitsOf("Show 1080p BluRay VC1 DTS")], ["vc1", "dts"]);
    assert.deepEqual([...veraTraitsOf("Old.Show.DVDRip.MPG2.AC3")], ["mpeg2"]);
    assert.deepEqual([...veraTraitsOf("Show.S01E01.1080p.x264.AAC")], ["h264"], "no VC-1 or MPEG-2 in plain H.264");
    const dv = describeStream("Torrentio 1080p", `Torrentio 1080p\n${vc1}`);
    const dm = describeStream("Torrentio 480p", `Torrentio 480p\n${mpeg2}`);
    assert.equal(dv.codec, "VC-1");
    assert.equal(dm.codec, "MPEG-2");
    assert.equal(describeStream("x", "x\nShow.1080p.BluRay.x264.from.MPEG-2").codec, "H.264", "an encode keeps its own codec");
    const withDecoders = (dec) => { veraPick.dev = dec; veraPick.seen = {}; };
    withDecoders({ vc1: false, mpeg2: false });
    assert.equal(veraPick.playable({ codec: "VC-1", res: 1080 }), false);
    assert.equal(veraPick.playable({ codec: "MPEG-2", res: 480 }), false);
    assert.equal(veraPick.playable({ codec: "H.264", res: 1080 }), true);
    withDecoders({ vc1: true, mpeg2: true });
    assert.equal(veraPick.playable({ codec: "VC-1", res: 1080 }), true);
    assert.equal(veraPick.playable({ codec: "MPEG-2", res: 480 }), true);
    withDecoders({}); // an older app that doesn't report them: playable
    assert.equal(veraPick.playable({ codec: "VC-1", res: 1080 }), true);
    assert.equal(veraPick.playable({ codec: "MPEG-2", res: 480 }), true);
  });

  test("veraSameFile protects season-pack torrents without rejecting Ep 2 debrid HTTP URLs", () => {
    const { veraSameFile } = loadPickerHelpers();
    const nowDebrid = { url: "https://stream-addon.example.test/resolve/rd/key/abc1234567890abcdef1234567890abcdef12345/0/Show.S01E01.mkv" };
    const nowDebridH = { infoHash: "abc1234567890abcdef1234567890abcdef12345", filename: "Show.S01E01.mkv" };
    const ep2Debrid = {
      st: { url: "https://stream-addon.example.test/resolve/rd/key/abc1234567890abcdef1234567890abcdef12345/1/Show.S01E02.mkv" },
      torrent: false,
      hint: { infoHash: "abc1234567890abcdef1234567890abcdef12345", filename: "Show.S01E02.mkv" },
    };
    assert.equal(veraSameFile(ep2Debrid, nowDebrid, nowDebridH), false, "debrid (hash, null) Ep 2 URL must NOT be rejected");
    assert.equal(veraSameFile({ st: { url: nowDebrid.url }, torrent: false, hint: {} }, nowDebrid, nowDebridH), true, "identical URL rejected");

    const nowTorrent0 = { infoHash: "abc1234567890abcdef1234567890abcdef12345", fileIdx: 0 };
    const nowTorrentH = { infoHash: "abc1234567890abcdef1234567890abcdef12345", filename: null };
    assert.equal(veraSameFile({ st: { infoHash: nowTorrent0.infoHash, fileIdx: 0 }, torrent: true, hint: nowTorrentH }, nowTorrent0, nowTorrentH), true, "same pack fileIdx 0 rejected");
    assert.equal(veraSameFile({ st: { infoHash: nowTorrent0.infoHash, fileIdx: 1 }, torrent: true, hint: nowTorrentH }, nowTorrent0, nowTorrentH), false, "fileIdx 0 vs 1 treated as different files");
    const nowNoIdx = { infoHash: "abc1234567890abcdef1234567890abcdef12345" };
    assert.equal(veraSameFile({ st: { infoHash: nowNoIdx.infoHash }, torrent: true, hint: nowTorrentH }, nowNoIdx, nowTorrentH), true, "missing fileIdx on both torrent rows rejected");
    assert.equal(
      veraSameFile(
        { st: { infoHash: nowNoIdx.infoHash }, torrent: true, hint: { infoHash: nowNoIdx.infoHash, filename: "Show.S01E02.mkv" } },
        nowNoIdx,
        { infoHash: nowNoIdx.infoHash, filename: "Show.S01E01.mkv" },
      ),
      false,
      "season-pack torrent without fileIdx but differing filenames must NOT be rejected",
    );
  });

  test("veraSameFile: explicit torrent fileIdx decides before file names (REV 132)", () => {
    const { veraSameFile } = loadPickerHelpers();
    const ih = "abc1234567890abcdef1234567890abcdef12345";
    const now0 = { infoHash: ih, fileIdx: 0 };
    const row = (fileIdx, filename) => ({ st: { infoHash: ih, ...(fileIdx === undefined ? {} : { fileIdx }) }, torrent: true, hint: { infoHash: ih, filename } });
    // mislabeled: a different name, but file 0 of the same torrent is the file playing
    assert.equal(veraSameFile(row(0, "Show.S01E02.mkv"), now0, { infoHash: ih, filename: "Show.S01E01.mkv" }), true, "same hash + fileIdx 0 is the same file whatever its name");
    // one name at file 0 and file 1: two files
    assert.equal(veraSameFile(row(1, "Show.S01.mkv"), now0, { infoHash: ih, filename: "Show.S01.mkv" }), false, "same name, fileIdx 0 vs 1 are distinct");
    assert.equal(veraSameFile(row(0, "Show.S01.mkv"), now0, { infoHash: ih, filename: "Show.S01.mkv" }), true);
    // a fileIdx missing on either side: names decide, then the hash rule
    assert.equal(veraSameFile(row(undefined, "Show.S01E02.mkv"), now0, { infoHash: ih, filename: "Show.S01E01.mkv" }), false);
    assert.equal(veraSameFile(row(0, "Show.S01E02.mkv"), { infoHash: ih }, { infoHash: ih, filename: "Show.S01E01.mkv" }), false);
    assert.equal(veraSameFile(row(0, "Show.S01E01.mkv"), { infoHash: ih }, { infoHash: ih, filename: "Show.S01E01.mkv" }), true);
    assert.equal(veraSameFile(row(undefined, null), { infoHash: ih }, { infoHash: ih, filename: null }), true);
    assert.equal(veraSameFile(row(0, null), { infoHash: ih }, { infoHash: ih, filename: null }), false);
    // another torrent with the same file index: not the same file
    assert.equal(veraSameFile({ st: { infoHash: "f".repeat(40), fileIdx: 0 }, torrent: true, hint: { infoHash: "f".repeat(40), filename: "Show.S01E02.mkv" } }, now0, { infoHash: ih, filename: "Show.S01E01.mkv" }), false);
    // a debrid link playing now (has a url): fileIdx never decides
    assert.equal(veraSameFile(row(0, "Show.S01E02.mkv"), { url: "https://x/1", fileIdx: 0 }, { infoHash: ih, filename: "Show.S01E01.mkv" }), false);
  });

  test("veraRuntimeSec parses 30s, 0.5 min, mm:ss, movie H:MM and veraLink.verdict uses 2 MiB unknown-size clip floor", () => {
    const { veraRuntimeSec, veraLink } = loadPickerHelpers();
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "45 min" }, { runtime: "30s" }, "series") }, { runtimeSec: 30, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec({}, { runtime: "0.5 min" }, "series") }, { runtimeSec: 30, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec({}, { runtime: "1:30" }, "series") }, { runtimeSec: 90, runtimeKnown: true });
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "2:15" }, null, "movie") }, { runtimeSec: 8100, runtimeKnown: true, film: true });
    assert.deepEqual({ ...veraRuntimeSec({ runtime: "11 min" }, null, "series") }, { runtimeSec: 660, runtimeKnown: true });
    assert.equal(veraLink.verdict({ status: 200, total: Math.round(1.9 * 2 ** 20), type: "video/mp4", start: "" }, {}), "a short clip, not the file");
    assert.equal(veraLink.verdict({ status: 200, total: Math.round(2.1 * 2 ** 20), type: "video/mp4", start: "" }, {}), "");
    assert.equal(veraLink.verdict({ status: 200, total: 15 * 2 ** 20, type: "video/mp4", start: "" }, { size: 4 * 2 ** 30 }), "a short clip, not the file");
  });

  test("veraPick.choose ranks coarse bingeGroup matches, enforces spokenLangs, and guards res=0 / provider=Unknown", () => {
    const { veraPick, describeStream, veraLast } = loadPickerHelpers();
    const mk = (name, desc, bingeGroup, extra = {}) => ({
      st: { name, description: desc, url: extra.url || "https://example.test/" + Math.random(), deepLinks: { player: "#/player/" + Math.random() }, behaviorHints: { bingeGroup, filename: extra.filename } },
      addon: "Addon",
      torrent: false,
      hint: { infoHash: extra.infoHash || null, filename: extra.filename || null, bingeGroup },
      d: describeStream(name, `${name}\n${desc}`, { filename: extra.filename }),
    });
    const ru = mk("Torrentio\n[RD+] 1080p", "Show.S01E02.1080p.mkv\n🇷🇺 Russian · 4 GB", "t|1080p");
    const enBig = mk("Torrentio\n[RD+] 1080p", "Show.S01E02.1080p.mkv\n🇬🇧 English · 8 GB", "t|1080p");
    const enClean = mk("Torrentio\n[RD+] 1080p", "Show.S01E02.1080p.WEB-DL.mkv\n🇬🇧 English · 2.5 GB", "t|1080p");
    const memMulti = { bingeGroup: "t|1080p", res: 1080, provider: "Torrentio", langs: ["English", "Russian"] };
    const picked = veraPick.choose([ru, enBig, enClean], memMulti, { limit: 2160, desiredLangs: ["English"], fallback: "best", torrents: false });
    assert.equal(picked.item, enClean, "coarse bingeGroup must rank candidates and filter by desired English instead of taking first Russian row");

    const unknownRes = mk("Stream", "mystery.mkv", null);
    const fhd = mk("[RD+] 1080p", "Show.S01E02.1080p.WEB-DL.mkv\n🇬🇧 English · 2 GB", null);
    const pickedZero = veraPick.choose([unknownRes, fhd], { res: 0, provider: "Unknown", langs: [] }, { limit: 2160, fallback: "ask", torrents: false });
    assert.equal(pickedZero.item, fhd, "m.res=0 and provider=Unknown must not lock onto unknown-res stream or trigger fallback=ask null");

    // veraLast.find excludes CAM and pending streams
    const cam = mk("[RD+] 1080p CAM", "Show.CAM.mkv", null);
    assert.equal(veraLast.find([cam], "tt1", false), null);
  });

  test("two-phase peek/commit prevents old waiter A from consuming newer playback B's prepared result", { skip: !hasEsbuild && "esbuild not installed" }, async () => {
    const state = {
      ctx: { profile: { addons: [{ transportUrl: "https://addon-a.example/manifest.json", manifest: { id: "a", name: "Addon A", resources: ["stream"], types: ["series"], idPrefixes: ["tt"] } }] } },
      streaming_server: { settings: { type: "Err" } },
      player: {
        selected: {
          stream: { name: "[RD+] 1080p", description: "Show.S01E01.1080p.WEB-DL-NTb.mkv", url: "https://cdn.example/ep1.mkv", behaviorHints: { filename: "Show.S01E01.1080p.WEB-DL-NTb.mkv" } },
          metaRequest: { base: "https://v3-cinemeta.strem.io/manifest.json", path: { type: "series", id: "tt1234567" } },
          streamRequest: { path: { type: "series", id: "tt1234567:1:1" } },
        },
        metaItem: { type: "Ready", content: { name: "Show", id: "tt1234567", type: "series", videos: [{ id: "tt1234567:1:1", season: 1, episode: 1 }, { id: "tt1234567:1:2", season: 1, episode: 2 }] } },
        nextVideo: { id: "tt1234567:1:2", season: 1, episode: 2, released: "2020-01-01T00:00:00.000Z" },
      },
    };
    const env = await bootMobileWithoutCoreEncode({
      coreState: (name) => state[name],
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          streams: [{ name: "[RD+] 1080p", description: "Show.S01E02.1080p.WEB-DL-NTb.mkv", url: "https://cdn.example/ep2.mkv", behaviorHints: { filename: "Show.S01E02.1080p.WEB-DL-NTb.mkv" } }],
        }),
      }),
    });
    try {
      env.window.location.hash = "#/player/enc1/Addon/Meta/series/tt1234567/tt1234567%3A1%3A1";
      env.window.__dxbi.phone.veraNextTick(1200e3, 1320e3, "pb-B", 0, 35);
      let readyB = null;
      for (let i = 0; i < 40 && !readyB; i++) {
        await new Promise((r) => setTimeout(r, 25));
        readyB = env.window.__dxbi.phone.veraNextPeek("pb-B");
      }
      assert.ok(readyB, "pb-B prepared cleanly");
      assert.equal(env.window.__dxbi.phone.veraNextPeek("pb-A"), null, "old playback pb-A must NOT peek pb-B's ready result");
      assert.ok(env.window.__dxbi.phone.veraNextPeek("pb-B"), "pb-B's ready result remains unconsumed after pb-A peek");
      const hash = env.window.__dxbi.phone.veraNextCommit(readyB);
      assert.match(hash, /^#\/player\//);
      assert.equal(env.window.__dxbi.phone.veraNextPeek("pb-B"), null, "commit consumes ready atomically");
    } finally {
      env.cleanup();
    }
  });

  test("seamless transition contracts: in-player hold across Play Next, Quality switch, Retry and first-frame cover dismissal", { skip: !androidRoot }, () => {
    const bus = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    const coord = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackTransitionCoordinator.kt");
    const player = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const main = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    const bridge = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt");
    const mobilePhone = read(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/Phone.kt");
    const starting = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/ui/shared/VeraStarting.kt");

    assert.match(coord, /interface TransitionHost/);
    assert.match(coord, /interface FallbackCoverPort/);
    assert.match(bus, /fun beginTransition\(host: TransitionHost, foreground: Boolean = true, label: String = PlaybackTransitionCoordinator\.DEFAULT_COVER_LABEL\): Int/);
    assert.match(bus, /fun handoffToNext\(json: String\): Boolean/);
    assert.match(bus, /fun completeHandoff\(token: Int, seamless: Boolean = true\)/);
    assert.match(bus, /fun cancelTransition\(token: Int\): Boolean/);
    assert.match(bus, /fun endTransition\(token: Int\)/);
    assert.match(bus, /fun shouldDropPlay\(json: String\): Boolean/);

    assert.match(player, /EXTRA_SEAMLESS/);
    assert.match(player, /PlaybackBus\.beginTransition\(\s*transitionHost,\s*foreground = lifecycle\.currentState\.isAtLeast\(Lifecycle\.State\.STARTED\),/);
    assert.match(player, /showTransitionOverlay\(/);
    assert.match(player, /registerFrameCommitCallback\(shown\)/);
    assert.match(player, /PlaybackBus\.detachTransition\(transitionHost\)/);
    assert.match(player, /overrideActivityTransition\(OVERRIDE_TRANSITION_OPEN, 0, 0\)/);
    assert.match(player, /makeCustomAnimation\(context, 0, 0\)/);

    assert.match(main, /if \(PlaybackBus\.handoffToNext\(json\)\) return/);
    assert.match(main, /PlayerActivity\.start\(this, json, seamless = true, startingToken = token\)/);
    assert.match(main, /override fun onCancelNext\(nextToken: Int\)/);
    assert.match(main, /PlaybackBus\.pageGone\(\)/);

    assert.match(bridge, /if \(PlaybackBus\.shouldDropPlay\(json\)\)/);
    assert.match(bridge, /PlaybackBus\.endTransition\(nextToken\)/);

    assert.match(coord, /fun onPlayerShown\(watchKey: Any, incomingHandoffToken: Int, startingToken: Int, playbackId: String\)/);
    assert.match(coord, /fun shouldDropPlay\(token: Int\): Boolean = token > 0 && !ownsToken\(token\)/);
    assert.match(mobilePhone, /starting\.isCurrent\(token\)/);
    assert.match(starting, /val instantEnter = MutableStateFlow\(false\)/);
    assert.match(mobilePhone, /if \(snap\) starting\.snapEnd\(\) else starting\.end\(\)/);
  });

  test("Quality switch & automatic retry honor transition token cancellation and dismiss on failure", { skip: !androidRoot }, async () => {
    let resolveQuality;
    const makeEnv = (opts = {}) => {
      const calls = [];
      let hash = "#/player/ep1";
      const location = {
        get hash() { return hash; },
        set hash(v) { hash = v; },
        href: "https://vera.local/#/player/ep1",
        replace: (v) => { calls.push(["replace", v]); hash = v; },
      };
      const win = {
        location,
        history: { back: () => calls.push(["back"]) },
        navigator: { onLine: true },
        document: { querySelectorAll: () => [] },
        addEventListener() {},
        __dxbi: {
          veraLinkVerdict: async () => "allow",
          veraViewer: () => "v1",
          veraQualityLink: opts.veraQualityLink,
          veraQuickPlayNext: opts.veraQuickPlayNext,
          veraRetried: (link) => calls.push(["retried", link]),
          partyInfo: () => null,
        },
        __dxbiEngine: { veraRepush: () => {}, veraResumeFailed: (info) => calls.push(["oldResumeFallback", info]) },
      };
      const native = {
        veraNextEnd: (tok) => calls.push(["veraNextEnd", tok || 0]),
        veraOfferOtherApp: (json, reason) => calls.push(["offerOtherApp", reason]),
        veraResumeFallback: (tok, info) => calls.push(["resumeFallback", tok, info.id]),
        control: (cmd) => calls.push(["control", cmd]),
      };
      const session = createPlaybackSession();
      session.promotePlaying({
        hash: "#/player/ep1",
        playbackId: "p1",
        viewer: "v1",
        videoId: "tt1:1:1",
        veraNext: opts.veraNext || [],
        veraTried: [],
        veraResume: opts.veraResume || null,
        started: Date.now(),
      });
      const apiAdapter = createPluginAdapter({ win });
      const tv = { playHash: (link) => link, onProgress: () => {} };
      const discardNextRoute = () => {
        const pending = session.discardLaunch();
        if (pending?.nextToken) native.veraNextEnd(pending.nextToken);
      };
      const closeRoutePlayback = (route) => {
        if (route?.playbackId && !route.veraClosed) native.control({ cmd: "close", playbackId: route.playbackId });
        if (route?.previousPlaybackId && route.previousPlaybackId !== route.playbackId) native.control({ cmd: "close", playbackId: route.previousPlaybackId });
      };
      const ctrl = createRetryCloseController({
        tv, native, api: apiAdapter, session,
        core: () => ({ dispatch: () => {} }),
        dispatch: () => {},
        playerState: async () => ({ metaItem: { type: "Ready", content: { name: "Show", id: "tt1", videos: [{ id: "tt1:1:1" }] } }, libraryItem: { state: {} } }),
        note: () => {},
        toast: (m) => calls.push(["toast", m]),
        isPhone: true,
        stopPartyPoll: () => {},
        discardNextRoute,
        startHandoff: () => calls.push(["startHandoff", hash]),
        nextLink,
        isAiredNext,
        loc: location,
        hist: win.history,
        nav: win.navigator,
        win,
      });
      const onRoute = () => {
        const pendingLaunch = session.peekLaunch();
        if (pendingLaunch && pendingLaunch.hash !== location.hash) discardNextRoute();
        const active = session.getActive();
        if (!/^#\/player\//.test(location.hash) &&
            active?.partyRoute?.hash !== location.hash &&
            !(active && typeof active.findingNext === "function" && active.findingNext(location.hash))) {
          const previous = session.clearActive();
          previous?.stopSubs?.();
          if (previous?.pending) previous.cancel?.();
          closeRoutePlayback(previous);
        }
      };
      tv.cancelNext = (tok) => {
        const t = Number(tok) || 0;
        const active = session.getActive();
        const request = active?.requestToken || active?.nextToken;
        const handoffMatch = !!(active && !active.veraClosed && request && (!t || request === t));
        const closingMatch = !!(active?.veraClosed && (!t || active.veraNextToken === t));
        if (closingMatch && active.savingClose) {
          session.markCalledOff(t);
          active.veraNextCancelled = true;
          return;
        }
        const sup = session.supersede(handoffMatch ? active.hash : "", t);
        const pendingMatch = sup.pendingMatch;
        const requestedHash = (sup.clearedLaunch && sup.clearedLaunch.hash) || (handoffMatch && active.hash) || "";
        if (pendingMatch || handoffMatch || closingMatch) {
          const cancelledHash = requestedHash || (closingMatch && active.hash) || "";
          if (handoffMatch || closingMatch) {
            active.stopSubs?.();
            active.veraNextCancelled = true;
            const previous = session.clearActive();
            if (handoffMatch) {
              previous?.cancel?.();
              closeRoutePlayback(previous);
            }
          }
          if (cancelledHash && location.hash === cancelledHash) win.history.back();
        }
        if (t || requestedHash) apiAdapter.viewer.calledOff(requestedHash, t);
      };
      const closeWithHook = opts.markFinished
        ? (p) => {
            const ctrlHooked = createRetryCloseController({
              tv, native, api: apiAdapter, session,
              core: () => ({ dispatch: () => {} }),
              dispatch: () => {},
              playerState: async () => {
                await opts.markFinished("tt1:1:1", () => session.isActive(session.getActive()) && location.hash === p.hash);
                return { metaItem: { type: "Ready", content: { name: "Show", id: "tt1", videos: [{ id: "tt1:1:1" }] } }, libraryItem: { state: {} } };
              },
              note: () => {},
              toast: (m) => calls.push(["toast", m]),
              isPhone: true,
              stopPartyPoll: () => {},
              discardNextRoute,
              startHandoff: () => calls.push(["startHandoff", hash]),
              nextLink,
              isAiredNext,
              loc: location,
              hist: win.history,
              nav: win.navigator,
              win,
            });
            return ctrlHooked.closeHandoff(p.timeMs || 0, p.durationMs || 0, !!p.ended, p.error || null, !!p.next, p.veraSwitch || null, session.getActive()?.veraResume || null, p.hash, p.playbackId, p.veraFailed || null, !!p.veraRendered, p.veraLogCode || null, p.nextToken || 0);
          }
        : (p) => ctrl.closeHandoff(p.timeMs || 0, p.durationMs || 0, !!p.ended, p.error || null, !!p.next, p.veraSwitch || null, session.getActive()?.veraResume || null, p.hash, p.playbackId, p.veraFailed || null, !!p.veraRendered, p.veraLogCode || null, p.nextToken || 0);
      return {
        api: {
          close: closeWithHook,
          cancelNext: (tok) => tv.cancelNext(tok),
          veraNextPending: () => {
            const l = session.peekLaunch();
            return l ? { hash: l.hash, token: l.token, viewer: l.viewer } : null;
          },
          routeTo: (h) => { location.hash = h; onRoute(); },
        },
        calls,
      };
    };

    const qCancel = makeEnv({
      veraQualityLink: () => new Promise((r) => { resolveQuality = r; }),
    });
    const p1 = qCancel.api.close({
      hash: "#/player/ep1", playbackId: "p1", timeMs: 60000, durationMs: 1200000,
      ended: false, next: false, veraSwitch: "#/player/q1080", nextToken: 1000001,
    });
    await new Promise((r) => setTimeout(r, 10));
    qCancel.api.cancelNext(1000001);
    assert.ok(qCancel.calls.some(([k]) => k === "back"), "Back leaves the route while the quality probe is still pending");
    resolveQuality("#/player/q1080");
    await p1;
    assert.equal(qCancel.calls.some(([k]) => k === "replace"), false, "cancelled Quality switch must not navigate");
    assert.equal(qCancel.calls.some(([k]) => k === "toast"), false, "cancelled Quality switch must not toast error");
    assert.ok(qCancel.calls.some(([k, v]) => k === "veraNextEnd" && v === 1000001), "cancelled Quality switch ends transition token");

    // 2. Quality switch success propagates nextToken into veraNextPending and does not call veraNextEnd
    const qOk = makeEnv({ veraQualityLink: async (l) => l });
    await qOk.api.close({
      hash: "#/player/ep1", playbackId: "p1", timeMs: 60000, durationMs: 1200000,
      ended: false, next: false, veraSwitch: "#/player/q720", nextToken: 1000002,
    });
    assert.ok(qOk.calls.some(([k, v]) => k === "replace" && v === "#/player/q720"));
    assert.deepEqual({ ...qOk.api.veraNextPending() }, { hash: "#/player/q720", token: 1000002, viewer: "v1" });
    assert.equal(qOk.calls.some(([k]) => k === "veraNextEnd"), false, "successful Quality switch hands token to startHandoff");

    let marked = false;
    const qualityUnavailable = makeEnv({
      veraQualityLink: async () => null,
      markFinished: () => { marked = true; },
    });
    await qualityUnavailable.api.close({
      hash: "#/player/ep1", playbackId: "p1", timeMs: 1150000, durationMs: 1200000,
      veraSwitch: "#/player/q720", nextToken: 1000002,
    });
    assert.equal(marked, false, "a failed quality change during credits should only save the resume point");
    qOk.api.routeTo("#/library");
    assert.equal(qOk.api.veraNextPending(), null);
    assert.deepEqual(qOk.calls.filter(([k]) => k === "veraNextEnd"), [["veraNextEnd", 1000002]]);

    // 3. Exhausted automatic retry calls veraNextEnd BEFORE veraOfferOtherApp
    const rFail = makeEnv({
      veraNext: ["#/player/spare1"],
      veraQualityLink: async () => null,
    });
    await rFail.api.close({
      hash: "#/player/ep1", playbackId: "p1", timeMs: 0, durationMs: 1200000,
      ended: false, next: false, error: "decode failed",
      veraFailed: "ERROR_CODE_DECODING_FAILED", nextToken: 1000003,
    });
    const endIdx = rFail.calls.findIndex(([k, v]) => k === "veraNextEnd" && v === 1000003);
    const offerIdx = rFail.calls.findIndex(([k]) => k === "offerOtherApp");
    assert.ok(endIdx >= 0 && offerIdx > endIdx, "retry failure must end transition cover before opening offerOtherApp dialog");

    const spare = makeEnv({
      veraQuickPlayNext: async (videoId, hash, { current, replaceWith }) => {
        assert.equal(videoId, "tt1:1:1");
        assert.equal(hash, "#/player/ep1");
        assert.equal(current(), true);
        assert.equal(replaceWith("/player/spare"), true);
        return "Spare";
      },
    });
    await spare.api.close({
      hash: "#/player/ep1", playbackId: "p1", error: "connection timed out", nextToken: 1000004,
    });
    assert.deepEqual({ ...spare.api.veraNextPending() }, { hash: "#/player/spare", token: 1000004, viewer: "v1" });
    assert.equal(spare.calls.some(([k]) => k === "back" || k === "veraNextEnd"), false);

    const resume = makeEnv({ veraResume: { link: "#/player/ep1", type: "series", id: "tt1" } });
    await resume.api.close({
      hash: "#/player/ep1", playbackId: "p1", error: "connection timed out", nextToken: 1000005,
    });
    assert.deepEqual(resume.calls.filter(([k]) => k === "resumeFallback"), [["resumeFallback", 1000005, "tt1"]]);
    assert.equal(resume.calls.some(([k]) => k === "veraNextEnd" || k === "oldResumeFallback"), false);

    // Back cancels the replacement and lets the outgoing episode finish saving.
    let mark;
    let markEntered;
    const waitingMark = new Promise((resolve) => { markEntered = resolve; });
    const ended = makeEnv({
      markFinished: (_id, current) => new Promise((resolve) => {
        mark = () => {
          assert.equal(current(), true, "the outgoing player route still owns the watch update");
          resolve();
        };
        markEntered();
      }),
    });
    const closing = ended.api.close({
      hash: "#/player/ep1", playbackId: "p1", timeMs: 1200000, durationMs: 1200000,
      ended: true, next: true, nextToken: 1000006,
    });
    await waitingMark;
    assert.equal(typeof mark, "function");
    ended.api.cancelNext(1000006);
    mark();
    await closing;
    assert.deepEqual(ended.calls.filter(([k]) => ["back", "replace", "veraNextEnd"].includes(k)), [
      ["back"], ["veraNextEnd", 1000006],
    ]);
  });

  test("REV 142: event-driven prepareHandoff and findStream wake on NewState even with 60 s throttled timers", { skip: !androidRoot }, async () => {
    const tvSrc = read(androidRoot, "tv/app/src/main/assets/dxbi-tv.js");
    const pluginSrc = read(androidRoot, "dxbi.plugin.js");
    // 1. waitForPlayerReady subscribes once to __veraOnCoreEvent before its loop, handles NewState arriving mid-playerState (dirty flag), and wakes without waiting on throttled setTimeout
    assert.match(tvSrc, /let dirty = false;/);
    assert.match(tvSrc, /if \(dirty\) \{ dirty = false; return Promise\.resolve\(\); \}/);

    const listeners = [];
    const emitCore = (ev) => listeners.slice().forEach((fn) => fn(ev));
    let calls = 0;
    let throttledTimers = 0;
    const readyState = {
      selected: {
        stream: { url: "https://cdn.test/ep2.mp4" },
        metaRequest: { path: { type: "series", id: "tt1" } },
        streamRequest: { path: { id: "tt1:1:2" } },
      },
      metaItem: { type: "Ready", content: { name: "Show" } },
      libraryItem: { _id: "tt1" },
    };
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const { waitForPlayerReady } = createStreamResolver({
      core: () => ({ getState: async () => ({ settings: { type: "Err" } }) }),
      bridge: {},
      native: {},
      api: createPluginAdapter({ win: {} }),
      session: createPlaybackSession(),
      playerState: async () => {
        calls++;
        if (calls === 1) {
          queueMicrotask(() => emitCore({ name: "NewState", args: ["player"] }));
          return { selected: null };
        }
        if (calls === 2) {
          realSetTimeout(() => emitCore({ name: "NewState", args: ["player"] }), 5);
          return { selected: { stream: { url: "https://cdn.test/ep2.mp4" } }, metaItem: { type: "Loading" } };
        }
        return readyState;
      },
      loc: { hash: "#/player/ep2/a/b/series/tt1/tt1%3A1%3A2" },
      win: {
        __veraOnCoreEvent: (fn) => {
          listeners.push(fn);
          return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
        },
      },
    });
    const t0 = Date.now();
    globalThis.setTimeout = (fn) => { throttledTimers++; return realSetTimeout(fn, 60000); };
    globalThis.clearTimeout = (id) => realClearTimeout(id);
    let res;
    try {
      const hash = "#/player/ep2/a/b/series/tt1/tt1%3A1%3A2";
      const linkedTitle = hash.split("?")[0].split("/").slice(5, 8).map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
      const ready = await waitForPlayerReady(hash, { url: "https://cdn.test/ep2.mp4" }, linkedTitle, () => true, {});
      res = { state: ready && ready.state, calls };
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
    const elapsed = Date.now() - t0;
    assert.equal(res.calls, 3, "progressed through dirty-flag and async NewState wakeups");
    assert.equal(res.state, readyState);
    assert.ok(elapsed < 1000, `woke via __veraOnCoreEvent in ${elapsed} ms despite 60 s throttled timers`);
    assert.equal(listeners.length, 0, "unsubscribed cleanly in finally");
    assert.ok(throttledTimers <= 1, "dirty flag skipped timer on iteration 1");

    // 2. findStream also subscribes to __veraOnCoreEvent for meta_details NewState
    const fsStart = pluginSrc.indexOf("    async function findStream(");
    const fsEnd = pluginSrc.indexOf("\n    // -------", fsStart);
    assert.ok(fsStart > 0 && fsEnd > fsStart, "findStream slice");
    const fsListeners = [];
    let fsCalls = 0;
    let hangRead = false;
    let slowAddon = false;
    let now = Date.now();
    const findStream = vm.runInNewContext(`
      ${pluginSrc.slice(fsStart, fsEnd)}
      findStream
    `, {
      ...adultCtx(),
      ...findStreamDeps({ streamHints: () => ({ infoHash: "", filename: "", bingeGroup: "", quality: "1080p" }) }),
      navigate: () => {},
      location: { hash: "#/detail/series/tt1/tt1%3A1%3A2" },
      history: { state: null, replaceState: () => {} },
      PopStateEvent: class { constructor(t, o) { this.type = t; this.state = o?.state; } },
      encodeURIComponent,
      window: {
        dispatchEvent: () => {},
        __veraOnCoreEvent: (fn) => {
          fsListeners.push(fn);
          return () => { const i = fsListeners.indexOf(fn); if (i >= 0) fsListeners.splice(i, 1); };
        },
      },
      core: () => ({
        getState: async () => {
          fsCalls++;
          if (hangRead) return new Promise(() => {});
          if (fsCalls === 1) {
            queueMicrotask(() => fsListeners.slice().forEach((fn) => fn({ name: "NewState", args: ["meta_details"] })));
            return { selected: { streamPath: { id: "tt1:1:2" } }, streams: [{ content: { type: "Loading" } }] };
          }
          return {
            selected: { streamPath: { id: "tt1:1:2" } },
            metaItem: readyMeta({ id: "tt1" }),
            streams: [
              { content: { type: "Ready", content: [{ name: "[RD+] 1080p", deepLinks: { player: "#/player/ep2" } }] } },
              ...(slowAddon ? [{ content: { type: "Loading" } }] : []),
            ],
          };
        },
      }),
      streamHints: () => ({ infoHash: "", filename: "", bingeGroup: "", quality: "1080p" }),
      setTimeout: (fn, ms) => slowAddon && ms <= 400
        ? globalThis.setImmediate(() => { now += ms; fn(); })
        : globalThis.setTimeout(fn, hangRead ? ms : 60000),
      clearTimeout: (id) => globalThis.clearTimeout(id),
      Date: { now: () => slowAddon ? now : Date.now() }, Array, Math, Promise, Number,
    });
    const t1 = Date.now();
    const found = await findStream({ type: "series", metaId: "tt1", videoId: "tt1:1:2", hints: {} }, () => true, { replace: true });
    assert.equal(found?.link, "#/player/ep2");
    assert.ok(Date.now() - t1 < 1000, "findStream woke via meta_details NewState despite 60 s throttled timers");
    assert.equal(fsListeners.length, 0, "findStream unsubscribed cleanly");
    hangRead = true;
    assert.equal(await findStream(
      { type: "series", metaId: "tt1", videoId: "tt1:1:2" }, () => true, { replace: true, timeoutMs: 25 },
    ), null);
    assert.equal(fsListeners.length, 0, "a stuck getState still releases the subscription");
    hangRead = false;
    slowAddon = true;
    const fallback = await findStream({ type: "series", metaId: "tt1", videoId: "tt1:1:2", hints: {} }, () => true, { replace: true, timeoutMs: 8000 });
    assert.equal(fallback?.link, "#/player/ep2");
    assert.equal(fsListeners.length, 0);
  });

  test("REV 142: subtitles that arrive before subscription are read immediately, and a stalled player read times out", {
    skip: !androidRoot, timeout: 1500,
  }, async () => {
    const src = read(androidRoot, "tv/app/src/main/assets/dxbi-tv.js");
    const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
    const hash = "#/player/ep2";
    const ready = { subtitles: [{ url: "https://example.test/en.vtt", lang: "eng" }] };
    let stalled = false;
    let subscribed = 0;
    const realSetTimeout = globalThis.setTimeout;
    const playerState = vm.runInNewContext(`
      ${section("  async function playerState(", "\n  function veraViewerAt(")}
      playerState
    `, {
      core: () => ({ getState: () => stalled ? new Promise(() => {}) : Promise.resolve(ready) }),
      setTimeout: (fn, ms) => realSetTimeout(fn, stalled ? ms : 60000),
      clearTimeout,
    });
    const { subtitlesSoon } = createSubtitleHelper({
      core: () => ({ getState: async () => ({}) }),
      api: createPluginAdapter({ win: {} }),
      playerState,
      loc: { hash },
      win: { __veraOnCoreEvent: () => { subscribed++; return () => { subscribed--; }; } },
    });
    assert.equal(await subtitlesSoon({}, "eng", hash, 400), ready);
    assert.equal(subscribed, 0);
    stalled = true;
    assert.equal(await playerState(Date.now() + 25), null);
  });

  test("REV 142: Android transition anti-hang contracts (WebView wake, bounded defer, fallback, no parked launch)", { skip: !androidRoot }, () => {
    const bus = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    const coord = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlaybackTransitionCoordinator.kt");
    const player = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const main = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt");
    const bridge = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt");
    const mobilePhone = read(androidRoot, "tv/app/src/mobile/java/com/notdxbi/dxbi/tv/Phone.kt");

    // (b) WebView is kept visible & foreground-priority during active transitions without flashing MainActivity
    assert.match(main, /class VeraWebView\(/);
    assert.match(main, /override fun onWindowVisibilityChanged\(visibility: Int\)/);
    assert.match(main, /setRendererPriorityPolicy\(WebView\.RENDERER_PRIORITY_IMPORTANT, false\)/);
    assert.doesNotMatch(main, /setRendererPriorityPolicy\(WebView\.RENDERER_PRIORITY_IMPORTANT, !awake\)/);
    assert.match(main, /override fun onTransitionAwake\(awake: Boolean\)/);
    assert.match(player, /PlaybackBus\.setTransitionForeground\(transitionHost, true\)/);
    assert.match(player, /PlaybackBus\.setTransitionForeground\(transitionHost, false\)/);

    // (c) Shorter overall wait (< 40 s), bounded launchNextWhenVisible defer, fallback to MainActivity, and no parked launch behind a cover
    const timeoutMatch = coord.match(/TRANSITION_WAIT_TIMEOUT_MS = (\d[\d_]*)L/);
    assert.ok(timeoutMatch && Number(timeoutMatch[1].replace(/_/g, "")) <= 15000, "TRANSITION_WAIT_TIMEOUT_MS shortened well below 40 s");
    assert.match(coord, /LAUNCH_DEFER_TIMEOUT_MS = \d[\d_]*L/);
    assert.match(coord, /scheduler\.schedule\(transitionTimerId\(handoffToken\), LAUNCH_DEFER_TIMEOUT_MS\)/);
    assert.match(coord, /fun fallbackTransition\(token: Int, label: String\? = null\): Boolean/);
    assert.match(coord, /fun fallbackLaunch\(token: Int, json: String\? = null, label: String\? = null\): Boolean/);
    assert.match(main, /if \(PlaybackBus\.hasActiveCover\(\)\)/);
    assert.match(main, /PlaybackBus\.takeOverLingeringCover\(rawToken\)/);
    assert.match(coord, /dismissAllTransitions\(seamless = true, keepToken = rawToken\)/);
    assert.match(main, /override fun onFallbackLaunch\(json: String\)/);
    assert.match(main, /if \(!ownsPlaybackPage\(\)\) \{\s+PlaybackBus\.cancelFallback\(PlaybackBus\.playToken\(json\)\)[\s\S]*?PlaybackBus\.closed\(stream\.optLong\("startMs"\)/);
    assert.match(main, /if \(PlaybackBus\.cancelActiveFallbackOrCover\(\)\) return/);
    assert.match(bridge, /PlaybackBus\.endTransition\(nextToken\)/);
    assert.match(mobilePhone, /PlaybackBus\.onFallbackCoverCancelled\(tok\)/);
    assert.match(coord, /fun onFallbackCoverCancelled\(token: Int\)/);
    assert.match(main, /launch\.fallback && !PlaybackBus\.isFallbackCurrent\(rawToken\)/);
    const queue = sliceBetween(main, "    private fun launchOrQueue(", "    private fun cancelPendingPlayerLaunch(");
    assert.match(queue, /pendingPlayerLaunch = launch\s+return/);
    assert.doesNotMatch(queue, /postDelayed/);
    assert.match(main, /PlaybackBus\.activePlayback == launch\.json\) launchPlayer\(launch\)/);
    assert.match(coord, /scheduler\.schedule\(TIMER_FALLBACK_EXPIRE, FALLBACK_EXPIRE_MS\)/);
    assert.match(coord, /fun armFirstDrawTimeout\(watchKey: Any, canWait: \(\) -> Boolean, onTimeout: \(\) -> Unit\)/);
    assert.match(player, /override fun onPause\(\) \{\s+super\.onPause\(\)\s+PlaybackBus\.pauseFirstDrawTimeout\(this\)/);
    assert.match(player, /override fun onPostResume\(\)[\s\S]*?watchFirstDrawTimeout\(\)/);
    assert.match(player, /!PlaybackBus\.registerHandoff\(incomingHandoffToken\)[\s\S]*?staleHandoff = true/);
    assert.match(player, /!recreatingPlayback && !staleHandoff/);
    assert.match(bus, /fun fallbackTransition\(token: Int, label: String\? = null\): Boolean/);
    assert.match(bus, /fun fallbackLaunch\(token: Int, json: String\? = null, label: String\? = null\): Boolean/);
    assert.match(bus, /fun dismissAllTransitions\(seamless: Boolean = false, keepToken: Int = 0\)/);
  });

  test("REV 131: Up next card setting (50 s default, 0 = Off), credits finish guard, and skip poll/AniSkip wiring", () => {
    const tv = read(repoRoot, "tv/app/src/main/assets/dxbi-tv.js");
    const plugin = read(repoRoot, "dxbi.plugin.js");
    const m = tv.match(/nextCardMs: (\(\(v\) => [^\n]+\))\(settings && settings\.veraUpNextCard\),/);
    assert.ok(m, "nextCardMs in dxbi-tv.js");
    const ms = vm.runInNewContext(m[1], { Number });
    assert.equal(ms(undefined), 50000);
    assert.equal(ms(""), 50000);
    assert.equal(ms("50"), 50000);
    assert.equal(ms("35"), 35000);
    assert.equal(ms("60"), 60000);
    assert.equal(ms("0"), 0);
    assert.equal(ms(0), 0);
    assert.equal(ms("nonsense"), 50000);
    assert.ok(!/nextVideoNotificationDuration/.test(tv));

    const dur = 1320000;
    const at = (creditsAt, d, t, ended = false) => veraFinished(t, d, ended, null, [creditsAt, 0]);
    assert.equal(at(1200, dur, 1200000), true);
    assert.equal(at(1200, dur, 1100000), false);
    assert.equal(at(800, dur, 800000), true);
    assert.equal(at(660, dur, 700000), false);
    assert.equal(at(500, dur, 900000), false);
    assert.equal(at(30, dur, 40000), false);
    assert.equal(at(0, dur, 40000), false);
    assert.equal(at(1200, 0, 1200000), false);
    assert.equal(at(0, dur, 1200000), true);
    assert.equal(at(0, dur, 10, true), true);
    assert.equal(veraFinished(dur, dur, true, "x", [1200]), false);

    assert.match(tv, /api\.diagnostics\.skipSegments\(skipType, skipMetaId, videoId, \{ async: true \}\)/);
    assert.match(plugin, /veraNextTriggerSec\(v\.duration, creditsAtSec, 35\)/);
    assert.match(plugin, /"upNext","veraUpNextCard"/);
    const swift = read(repoRoot, "ios/Dxbi/UI/Settings/VeraSettingsView.swift");
    const webOnly = swift.slice(swift.indexOf("private static let webOnly"), swift.indexOf("]", swift.indexOf("private static let webOnly")));
    assert.match(webOnly, /"liteMode"/);
    assert.doesNotMatch(webOnly, /"veraUpNextCard"/, "the iPhone's player follows it, so its Settings show it");
  });
});
