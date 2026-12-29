// Direct module-interface and cross-platform contract tests for the modular JS <-> Native bridge
// (vera/bridge/*) and extracted plugin core/party modules (vera/core/*, vera/party/*).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import {
  BRIDGE_VERSION,
  CORE_RESUME_SYNC_ACTIONS,
  ENGINE_OPS,
  CLOSE_OPTIONAL_FIELDS,
  HOST_METHODS,
  NATIVE_TO_JS_CALLBACKS,
  VERA_FILTERED_DX_METHODS,
} from "../../bridge/contract.js";
import { createCoreHub } from "../../bridge/core-hub.js";
import { ADDON_RETRY_DELAYS_MS, ADDON_RETRY_INFLIGHT_TIMEOUT_MS } from "../../bridge/addon-retry.js";
import { VERA_LISTS, createEngineRpc } from "../../bridge/engine-rpc.js";
import { createHostAdapter, createPendingChannel } from "../../bridge/host.js";
import { createPluginHost } from "../../bridge/plugin-loader.js";
import { createTvShell } from "../../bridge/tv-shell.js";
import { createEngineViews, epNum, normalizeCatalogExtra, preview, projectAddonsSnapshot, veraPlace, veraProgress, veraResume, veraText } from "../../bridge/views.js";
import { SHARED_SETTINGS, SHARED_SETTINGS_JSON } from "../../core/settings-shared.js";
import { partyRules } from "../../party/rules.js";
import { androidRoot, iosRoot, repoRoot } from "../repo.mjs";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

const read = (base, rel) => readFileSync(join(base, rel), "utf8").replace(/\r\n/g, "\n");

describe("vera/bridge/host.js: Host Adapter & correlated pending channel", () => {
  test("createPendingChannel resolves, times out, enforces singleFlight, and cancels via AbortSignal", async () => {
    const ch = createPendingChannel({ prefix: "t", defaultTimeoutMs: 500, minTimeoutMs: 50, timeoutValue: "timed-out" });
    let sentId = null;
    const p1 = ch.start((id) => { sentId = id; });
    assert.equal(sentId, "t1");
    assert.equal(ch.size(), 1);
    assert.equal(ch.settle("t1", "ok"), true);
    assert.equal(await p1, "ok");
    assert.equal(ch.size(), 0);
    // Double settlement is a no-op
    assert.equal(ch.settle("t1", "late"), false);

    // AbortSignal cancels and invokes onCancel
    const ac = new AbortController();
    const cancelled = [];
    const p2 = ch.start(() => {}, { signal: ac.signal, onCancel: (id) => cancelled.push(id) });
    ac.abort();
    assert.equal(await p2, null);
    assert.deepEqual(cancelled, ["t2"]);
    assert.equal(ch.size(), 0);

    // Single-flight returns busyValue without dispatching
    const sf = createPendingChannel({ prefix: "s", singleFlight: true, busyValue: { error: "busy" } });
    const first = sf.start(() => {});
    const second = await sf.start(() => { throw new Error("should not dispatch"); });
    assert.deepEqual(second, { error: "busy" });
    sf.settle("s1", { text: "hello" });
    assert.deepEqual(await first, { text: "hello" });
  });

  test("createHostAdapter encapsulates token, reports capabilities, and wires async native RPCs", async () => {
    const calls = [];
    const fakeBridge = {
      isPhone: () => true,
      pluginSource: (t) => { calls.push(["pluginSource", t]); return "/*plugin*/"; },
      getSettings: (t, p) => { calls.push(["getSettings", t, p]); return '{"a":1}'; },
      saveSetting: (t, p, k, v) => { calls.push(["saveSetting", t, p, k, v]); },
      play: (t, j) => { calls.push(["play", t, j]); },
      activePlayback: (t) => { calls.push(["activePlayback", t]); return ""; },
      takePendingClose: (t) => { calls.push(["takePendingClose", t]); return ""; },
      openExternal: (t, u) => { calls.push(["openExternal", t, u]); },
      control: (t, j) => { calls.push(["control", t, j]); },
      findServers: (t) => { calls.push(["findServers", t]); },
      deviceInfo: (t) => { calls.push(["deviceInfo", t]); return '{"device":"Pixel"}'; },
      veraNetBudget: () => { throw new TypeError("bridge down"); },
      utcOffset: (t) => { calls.push(["utcOffset", t]); return -300; },
      veraProbeStream: (t, id, url, headers, ms) => { calls.push(["probe", t, id, url, headers, ms]); },
      veraFetch: (t, id, method, url, headers, body, ms) => { calls.push(["fetch", t, id, method, url, headers, body, ms]); },
      veraFetchCancel: (t, id) => { calls.push(["fetchCancel", t, id]); },
      veraVoiceSearch: (t, id, prompt) => { calls.push(["voice", t, id, prompt]); },
      rankSearch: (t, q, rows) => { calls.push(["rankSearch", t, q, rows]); return '{"top":null,"rows":[]}'; },
      askTorrent: (t, id) => { calls.push(["askTorrent", t, id]); },
      dismissTorrent: (t, id) => { calls.push(["dismissTorrent", t, id]); },
    };

    const host = createHostAdapter(fakeBridge, "SECRET_TOKEN", { randomId: () => "abc" });
    assert.equal(host.capabilities.phone, true);
    assert.equal(host.capabilities.nativeFetch, true);
    assert.equal(host.capabilities.probeStream, true);
    assert.equal(host.capabilities.torrentEngine, false);

    assert.equal(host.native.pluginSource(), "/*plugin*/");
    assert.deepEqual(host.native.deviceInfo(), { device: "Pixel" });
    // REV 143: failing veraNetBudget returns { error } instead of empty object
    assert.deepEqual(host.native.veraNetBudget(), { error: "TypeError" });
    assert.equal(host.native.utcOffset(), -300);
    assert.deepEqual(host.rankSearch("dune", []), { top: null, rows: [] });

    // probeStream round-trip
    const probeP = host.probeStream("https://example.com/a.mkv", { Range: "bytes=0-1" }, 4000);
    const probeCall = calls.find((c) => c[0] === "probe");
    assert.equal(probeCall[1], "SECRET_TOKEN");
    host.callbacks.probeDone(probeCall[2], JSON.stringify({ status: 206, resolvedUrl: "https://cdn/a.mkv" }));
    assert.deepEqual(await probeP, { status: 206, resolvedUrl: "https://cdn/a.mkv" });

    // nativeFetch with AbortSignal cancellation
    const ac = new AbortController();
    const fetchP = host.nativeFetch("https://openrouter.ai/api", { method: "POST", body: "{}", signal: ac.signal }, 5000);
    const fetchCall = calls.find((c) => c[0] === "fetch");
    assert.equal(fetchCall[1], "SECRET_TOKEN");
    ac.abort();
    assert.equal(await fetchP, null);
    assert.ok(calls.some((c) => c[0] === "fetchCancel" && c[1] === "SECRET_TOKEN" && c[2] === fetchCall[2]));

    // voiceSearch round-trip
    const voiceP = host.voiceSearch("Speak now");
    const voiceCall = calls.find((c) => c[0] === "voice");
    assert.equal(voiceCall[2], "v-abc-1");
    host.callbacks.onVoiceResult(voiceCall[2], "inception", "");
    assert.deepEqual(await voiceP, { text: "inception", error: "" });

    // askTorrent + dismissTorrentPrompt
    const owner = {};
    const torrentP = host.native.askTorrent(owner);
    host.callbacks.dismissTorrentPrompt(owner);
    assert.equal(await torrentP, 2);
    assert.ok(calls.some((c) => c[0] === "dismissTorrent" && c[1] === "SECRET_TOKEN" && c[2] === 1));
  });
});

describe("vera/bridge/core-hub.js: Core Event Hub & Foreground resumeSync", () => {
  test("multicasts onCoreEvent while preserving Stremio page handler and __veraCoreEvents", () => {
    const win = { __veraCoreEvents: [] };
    const preEvents = [];
    win.onCoreEvent = (e) => preEvents.push(e);

    const hub = createCoreHub(win, { setTimeout: () => 0 });
    const sub1 = [];
    const sub2 = [];
    const off1 = hub.onCoreEvent((e) => sub1.push(e));
    hub.onCoreEvent(() => { throw new Error("boom"); });
    hub.onCoreEvent((e) => sub2.push(e));

    const coreListeners = [];
    win.__veraCoreEvents.push((e) => coreListeners.push(e));

    // Stremio Web overwrites window.onCoreEvent after DOCUMENT_START
    const pageEvents = [];
    win.onCoreEvent = (e) => pageEvents.push(e);

    win.onCoreEvent({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: "p1" } } });
    assert.equal(preEvents.length, 0);
    assert.equal(pageEvents.length, 1);
    assert.equal(sub1.length, 1);
    assert.equal(sub2.length, 1);
    assert.deepEqual(coreListeners, [{ event: "ProfileSwitched", args: { uid: "p1" } }]);

    off1();
    win.onCoreEvent({ name: "NewState", args: ["board"] });
    assert.equal(sub1.length, 1);
    assert.equal(sub2.length, 2);
  });

  test("resumeSync dispatches all 5 focus Ctx actions, rate-limits, and respects auth/Kids settlement", async () => {
    let clock = 100_000;
    const dispatched = [];
    let signedIn = false;
    let settled = false;
    const win = {};
    const hub = createCoreHub(win, { setTimeout: () => 0, now: () => clock });

    // Before core is ready
    assert.equal((await hub.resumeSync()).skipped, "not-ready");

    // Wire core via __veraCoreReady hook (Track B W-1)
    win.core = {
      getState: async (field) => {
        if (field === "ctx") return { profile: { auth: signedIn ? { user: { _id: "u1" } } : null } };
        return {};
      },
      dispatch: async (action) => { dispatched.push(action); },
    };
    win.__veraCoreReady();
    await hub.coreReady;
    assert.equal(hub.isReady(), true);

    // Unsettled (e.g. Kids profile switch in progress)
    assert.equal((await hub.resumeSync({ isSettled: () => settled })).skipped, "unsettled");
    assert.equal(dispatched.length, 0);

    // Signed out
    settled = true;
    assert.equal((await hub.resumeSync({ isSettled: () => settled })).skipped, "signed-out");
    assert.equal(dispatched.length, 0);

    // Signed in & settled -> dispatches all 5 focus actions
    signedIn = true;
    const res1 = await hub.resumeSync({ isSettled: () => settled, minIntervalMs: 30_000 });
    assert.equal(res1.ok, true);
    assert.deepEqual(res1.dispatched, CORE_RESUME_SYNC_ACTIONS.map((a) => a.name));
    assert.equal(dispatched.length, 5);

    // Immediate repeat is rate-limited
    clock += 5_000;
    const res2 = await hub.resumeSync({ isSettled: () => settled, minIntervalMs: 30_000 });
    assert.equal(res2.skipped, "rate-limited");
    assert.equal(dispatched.length, 5);

    // After minIntervalMs elapses -> dispatches again
    clock += 30_000;
    const res3 = await hub.resumeSync({ isSettled: () => settled, minIntervalMs: 30_000 });
    assert.equal(res3.ok, true);
    assert.equal(dispatched.length, 10);
  });
});

describe("vera/bridge/views.js: Pure State Projections", () => {
  test("decodes HTML entities, normalizes episode numbers, and applies REV 140 thresholds", () => {
    assert.equal(veraText("A&apos;zion &amp; &#x27;Test&#39;"), "A'zion & 'Test'");
    assert.equal(epNum(null, "", "0", 5), 0);
    assert.equal(epNum(undefined, -1, "3"), 3);
    assert.equal(epNum(null, "abc"), null);
    assert.equal(veraPlace(1), 0);
    assert.equal(veraPlace(999), 0);
    assert.equal(veraPlace(1000), 1000);
    assert.equal(veraProgress(0.005), 0);
    assert.equal(veraProgress(0.01), 0.01);
  });

  test("projectAddonsSnapshot honors Track B F-3 addonsLoading and profile matching", () => {
    const baseCtx = {
      userProfiles: [{ _id: "prof-a", selected: true }],
      profile: {
        addonsLoading: true,
        addons: [{
          transportUrl: "https://addon.test/manifest.json",
          manifest: {
            id: "a1",
            name: "Addon",
            catalogs: [{ id: "top", type: "movie", extraSupported: ["search"], extraRequired: ["genre"] }],
          },
        }],
      },
    };
    const loadingSnap = projectAddonsSnapshot(baseCtx, { viewer: "v1", wantProfile: "prof-a" });
    assert.equal(loadingSnap.settled, false, "addonsLoading=true must keep settled=false");
    assert.deepEqual(loadingSnap.addons[0].manifest.catalogs[0].extra, [
      { name: "search", isRequired: false },
      { name: "genre", isRequired: true },
    ]);

    baseCtx.profile.addonsLoading = false;
    assert.equal(projectAddonsSnapshot(baseCtx, { viewer: "v1", wantProfile: "prof-a" }).settled, true);
    assert.equal(projectAddonsSnapshot(baseCtx, { viewer: "v1", wantProfile: "prof-b" }).settled, false);
  });

  test("veraResume advances finished episode via injected nextUp and views project EmptyContent as Ready", () => {
    const res = veraResume(
      { videos: [{ id: "tt1:1:1", progress: 95 }, { id: "tt1:1:2", progress: 0 }] },
      { video_id: "tt1:1:1", timeOffset: 950_000, duration: 1_000_000 },
      (videos, savedId) => videos.find((v) => v.id !== savedId),
    );
    assert.deepEqual(res, { videoId: "tt1:1:2", timeOffset: 0, duration: 0 });

    const views = createEngineViews({ keep: (xs) => xs });
    const meta = views.meta_details({
      metaItem: { content: { type: "Ready", content: { id: "tt1", type: "movie", name: "Film" } } },
      streams: [{ addon: { manifest: { name: "Torrentio" } }, content: { type: "Err", content: { type: "EmptyContent" } } }],
    });
    assert.equal(meta.streams[0].state, "Ready");
    assert.deepEqual(normalizeCatalogExtra({ extra: [{ name: "genre", isRequired: false, options: ["Drama", null] }] }), [
      { name: "genre", isRequired: false, options: ["Drama"] },
    ]);
  });
});

describe("vera/bridge/engine-rpc.js: Direct RPC Module Interface", () => {
  test("handles veraPing before coreReady, publishes __veraBridge, and executes resumeSync op", async () => {
    const sent = [];
    const dispatched = [];
    const win = {
      location: { hash: "#/" },
      veraLog: { pausedOf: (ms) => ms > 0 ? 1200 : 0 },
    };
    const hub = createCoreHub(win, { setTimeout, now: () => 200_000 });
    const engine = createEngineRpc({ win, send: (m) => sent.push(m), hub, setTimeout, clearTimeout });

    // veraPing works before window.core exists
    await engine.handle({ id: 1, op: "veraPing", args: { ms: 5000 } });
    assert.deepEqual(sent.find((m) => m.id === 1), { type: "reply", id: 1, ok: true, data: { paused: 1200 } });
    assert.equal(win.__veraBridge.version, BRIDGE_VERSION);
    assert.equal(win.__veraBridge.engine, engine);
    assert.equal(typeof win.__veraResumeSync, "function");

    // Start core + plugin and test resumeSync op
    win.__dxbi = {
      veraViewer: () => "v1",
      veraViewerProfile: () => "",
      veraEnsureCore: () => {},
      phone: {
        veraVerdict: () => true,
        veraDecide: async () => true,
        veraRules: () => "r1",
        veraRulesSnapshot: () => ({ viewer: "v1" }),
        veraTitle: () => ({ block: "no" }),
        veraKeep: async (items) => items,
      },
    };
    win.core = {
      getState: async (field) => field === "ctx" ? { profile: { auth: { user: { _id: "u1" } }, addons: [] } } : {},
      dispatch: async (action) => { dispatched.push(action); },
    };
    win.__veraCoreReady();
    await hub.coreReady;

    await engine.handle({ id: 2, op: "resumeSync", args: { force: true } });
    const reply = sent.find((m) => m.id === 2);
    assert.equal(reply.ok, true);
    assert.equal(reply.data.ok, true);
    assert.equal(dispatched.length, 5);
  });
});

describe("Cross-platform Bridge Contract & Extracted Core/Party ES Modules", () => {
  test("contract HOST_METHODS matches Android Bridge.kt and iOS Page.swift", () => {
    const bridgeKt = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt");
    const pageSwift = read(iosRoot, "ios/Dxbi/Engine/Page.swift");
    const androidOffered = new Set([...bridgeKt.matchAll(/@JavascriptInterface\s+fun (\w+)/g)].map((m) => m[1]));

    for (const [name, support] of Object.entries(HOST_METHODS)) {
      if (support.android) {
        assert.ok(androidOffered.has(name), `Bridge.kt missing @JavascriptInterface fun ${name}`);
      }
      if (support.ios) {
        assert.match(pageSwift, new RegExp(`\\b${name}\\s*:`), `Page.swift DxbiTV shim missing ${name}`);
      }
    }
  });

  test("contract CLOSE_OPTIONAL_FIELDS: the hosts that send each one, and the page reads it", () => {
    const bus = read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    const swift = readStremioSwift(iosRoot);
    const page = read(repoRoot, "vera/bridge/playback.js");
    for (const [name, support] of Object.entries(CLOSE_OPTIONAL_FIELDS)) {
      assert.equal(bus.includes(`put("${name}"`), support.android, `PlaybackBus.kt and ${name}`);
      assert.equal(swift.includes(`"${name}"`), support.ios, `the iPhone's close and ${name}`);
      assert.ok(page.includes(`c.${name}`), `playback.js reads ${name}`);
    }
  });

  test("contract ENGINE_OPS matches VERA_LOG_OPERATIONS and VERA_FILTERED_DX_METHODS matches VERA_LISTS", () => {
    const logRedact = read(repoRoot, "vera/sync/log-redact.js");
    for (const op of ENGINE_OPS) {
      assert.ok(logRedact.includes(`"${op}"`), `vera/sync/log-redact.js VERA_LOG_OPERATIONS missing engine op "${op}"`);
    }
    assert.deepEqual(Object.keys(VERA_LISTS).sort(), [...VERA_FILTERED_DX_METHODS].sort());
  });

  test("contract NATIVE_TO_JS_CALLBACKS exist across Android/iOS native callers and bridge sources", () => {
    const nativeSources = [
      read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/MainActivity.kt"),
      read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt"),
      read(androidRoot, "tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Engine.kt"),
      read(iosRoot, "ios/Dxbi/Engine/Page.swift"),
      readStremioSwift(iosRoot),
    ].join("\n");

    for (const cb of NATIVE_TO_JS_CALLBACKS.tv) {
      assert.ok(nativeSources.includes(`__dxbiTv.${cb}`) || nativeSources.includes(`__dxbiTv?.${cb}`), `native host callers missing __dxbiTv.${cb}`);
    }
    for (const cb of NATIVE_TO_JS_CALLBACKS.engine) {
      assert.ok(nativeSources.includes(`__dxbiEngine.${cb}`), `native host callers missing __dxbiEngine.${cb}`);
    }
  });

  test("extracted vera/core/* and vera/party/rules.js work directly via ES import and match synced outputs", () => {
    assert.ok(SHARED_SETTINGS.includes("veraSkipCredits"));
    assert.ok(SHARED_SETTINGS.includes("veraAiStreamCheck"));
    assert.equal(SHARED_SETTINGS_JSON, JSON.stringify(SHARED_SETTINGS));
    const worker = read(repoRoot, "tools/profile-sync/worker.js");
    assert.ok(worker.includes(SHARED_SETTINGS_JSON), "worker.js must use exact SHARED_SETTINGS_JSON");

    // PartySpec rules direct import sanity
    assert.equal(partyRules.missPlan(true), "restore");
    assert.equal(partyRules.missPlan(false), "detail");
    assert.equal(partyRules.followPlan({ host: false, followOn: true, here: "a", playerOpen: true, target: "b" }), "hold");
    assert.equal(partyRules.ownRate(1.100000023841858), true);
    assert.equal(partyRules.ownRate(1), false);
  });
});

describe("Review Loop Security, TV Back, and Shipped esbuild Bundle Parity", () => {
  test("shipped esbuild mobile and tv bundles never expose token-bound host/native/raw capabilities on window.__veraBridge", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "vera-bridge-sec-"));
    try {
      execFileSync(process.execPath, [join(repoRoot, "vera/build-bundles.mjs"), "--out", outDir], { stdio: "pipe" });
      for (const target of ["mobile", "tv"]) {
        const bundleSrc = readFileSync(join(outDir, target, "dxbi-tv.js"), "utf8");
        const token = "SECRET_LAUNCH_TOKEN_999";
        const privilegedCalls = [];
        const bridge = {
          pluginSource: () => "",
          getSettings: () => "{}",
          saveSetting: (...a) => privilegedCalls.push(["saveSetting", a]),
          play: (...a) => privilegedCalls.push(["play", a]),
          activePlayback: () => "",
          takePendingClose: () => "",
          openExternal: (...a) => privilegedCalls.push(["openExternal", a]),
          control: (...a) => privilegedCalls.push(["control", a]),
          findServers: () => "[]",
          deviceInfo: () => "{}",
          ...(target === "mobile" ? { engine: (...a) => privilegedCalls.push(["engine", a]) } : {}),
        };
        const listeners = new Map();
        const doc = {
          readyState: "loading",
          documentElement: { appendChild: () => {}, style: {}, classList: { toggle: () => {}, add: () => {}, remove: () => {} } },
          head: { appendChild: () => {}, append: () => {} },
          body: { appendChild: () => {}, append: () => {} },
          createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {} }),
          getElementById: () => null,
          querySelector: () => null,
          addEventListener: () => {},
        };
        const win = {
          DxbiTV: bridge,
          document: doc,
          location: { hash: "#/" },
          history: null,
          navigator: { userAgent: "" },
          addEventListener: (ev, fn) => { listeners.set(ev, fn); },
          removeEventListener: () => {},
          dispatchEvent: () => {},
          setTimeout: () => 1,
          clearTimeout: () => {},
          setInterval: () => 1,
          clearInterval: () => {},
          console,
          Event: class Event { constructor(t) { this.type = t; } },
          EventTarget,
          MutationObserver: class MutationObserver { observe() {} disconnect() {} },
          URL,
          Promise,
          Object,
          Array,
          Set,
          Map,
          JSON,
          Date,
          Math,
          RegExp,
          Error,
        };
        win.window = win;
        win.self = win;
        vm.runInNewContext(bundleSrc.replaceAll("__DXBI_TOKEN__", token), win);
        const pub = win.__veraBridge;
        assert.ok(pub, `${target} must publish window.__veraBridge`);
        assert.equal(pub.target, target);
        assert.equal(pub.version, BRIDGE_VERSION);
        assert.equal("host" in pub, false, `${target}: window.__veraBridge must not expose host`);
        assert.equal("native" in pub, false, `${target}: window.__veraBridge must not expose native`);
        assert.equal("raw" in pub, false, `${target}: window.__veraBridge must not expose raw DxbiTV`);
        assert.equal("core" in pub, false, `${target}: window.__veraBridge must not expose core`);
        assert.equal("playback" in pub, false, `${target}: window.__veraBridge must not expose playback`);
        assert.equal("token" in pub, false, `${target}: window.__veraBridge must not expose token`);
        assert.equal(Object.isFrozen(pub.capabilities), true);
        assert.equal(typeof pub.resumeSync, "function");
        assert.equal(win.__veraResumeSync, pub.resumeSync);
        // Ensure no privileged token-bound call leaked onto window.__veraBridge or window.__dxbiTv
        for (const forbidden of ["openExternal", "play", "control", "engine"]) {
          assert.equal(typeof pub[forbidden], "undefined", `${target}: __veraBridge.${forbidden} must not exist`);
          assert.equal(typeof win.__dxbiTv[forbidden], "undefined", `${target}: __dxbiTv.${forbidden} must not exist`);
        }
        assert.equal(typeof pub.saveSetting, "undefined", `${target}: __veraBridge.saveSetting must not exist`);
        if (target === "tv") {
          assert.equal(typeof win.__dxbiTv.saveSetting, "undefined", "tv: __dxbiTv.saveSetting must not exist");
        }
        assert.deepEqual(privilegedCalls, []);

        // On TV (no engine-rpc.js), verify resumeSync enforces profile-settled AND unbypassable rate limit
        if (target === "tv") {
          const dispatched = [];
          let selectedId = "profile-a";
          win.__dxbi = { veraViewerProfile: () => "profile-b" };
          win.core = {
            getState: async () => ({
              profile: { auth: { user: { _id: "u1" } } },
              userProfiles: [null, { _id: selectedId, selected: true }],
            }),
            dispatch: async (action) => { dispatched.push(action); },
          };
          // Attempt to bypass with caller-supplied force & isSettled while mid-switch
          const unsettled = await win.__veraResumeSync({ force: true, minIntervalMs: 0, isSettled: () => true });
          assert.equal(unsettled.skipped, "unsettled");
          assert.equal(dispatched.length, 0);

          // Settle profile -> first sync dispatches all 5 actions
          selectedId = "profile-b";
          const first = await win.__veraResumeSync();
          assert.equal(first.ok, true);
          assert.equal(dispatched.length, 5);

          // Caller-supplied force/minIntervalMs CANNOT bypass 30 s cooldown
          const second = await win.__veraResumeSync({ force: true, minIntervalMs: 0 });
          assert.equal(second.skipped, "rate-limited");
          assert.equal(dispatched.length, 5);
        } else {
          // On mobile, also boot the shipped esbuild dxbi-engine.js bundle alongside dxbi-tv.js
          const engineBundleSrc = readFileSync(join(outDir, "mobile", "dxbi-engine.js"), "utf8");
          vm.runInNewContext(engineBundleSrc.replaceAll("__DXBI_TV_TOKEN__", token), win);
          assert.ok(win.__dxbiEngine, "mobile esbuild dxbi-engine.js must publish window.__dxbiEngine");
          assert.equal(win.__veraBridge.engine, win.__dxbiEngine);
          assert.equal("host" in win.__veraBridge, false);
          assert.equal("native" in win.__veraBridge, false);
          assert.equal("core" in win.__veraBridge, false);
          assert.equal(typeof win.__veraBridge.coreReady?.then, "function");
          // Verify dxbi-engine.js shares the W-1 __veraCoreReady hook (resolves without polling timers)
          assert.equal(privilegedCalls.length, 0);
          win.core = { getState: async () => ({}), dispatch: async () => {} };
          win.__veraCoreReady();
          await win.__veraBridge.coreReady;
          await Promise.resolve();
          assert.equal(privilegedCalls.length, 1);
          assert.equal(privilegedCalls[0][0], "engine");
          assert.equal(privilegedCalls[0][1][0], token);
          assert.deepEqual(JSON.parse(privilegedCalls[0][1][1]), { type: "ready" });
        }
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("TV Back closes plugin .dxe-modal sheets via close button or removal before falling through", () => {
    let closedByClick = 0;
    let removed = 0;
    let sheet = {
      querySelector: (sel) => (sel === "[data-act=close]" ? { click: () => { closedByClick++; } } : null),
      remove: () => { removed++; },
    };
    const tv = {};
    const doc = {
      querySelector: (sel) => (sel === ".dxe-modal" ? sheet : null),
      body: { dispatchEvent: () => {} },
    };
    const win = { location: { hash: "#/detail/movie/tt1" }, history: { back: () => { assert.fail("must not fall through to history.back"); } } };
    const shell = createTvShell({ isPhone: false, native: {}, core: () => null, tv, getPluginHost: () => null, win, doc });
    assert.equal(shell.back(), true);
    assert.equal(closedByClick, 1);

    // Without [data-act=close], removes the .dxe-modal element directly
    sheet = { querySelector: () => null, remove: () => { removed++; } };
    assert.equal(shell.back(), true);
    assert.equal(removed, 1);
  });

  test("standalone engine-rpc resumeSync delegates to shared __veraBridge.resumeSync and returns unavailable without hub", async () => {
    // Without hub or __veraBridge.resumeSync, engine-rpc has no duplicate 5-action copy
    const bareWin = { location: { hash: "#/" } };
    const bareEngine = createEngineRpc({ win: bareWin, send: () => {}, hub: null, setTimeout: () => 0 });
    assert.equal((await bareWin.__veraResumeSync()).skipped, "unavailable");
    assert.equal((await bareEngine.resumeSync()).skipped, "unavailable");

    // With __veraBridge.resumeSync published by dxbi-tv.js, engine-rpc delegates to coreHub's unbypassable guard
    const dispatched = [];
    let selectedId = "p1";
    const win = {
      location: { hash: "#/" },
      __dxbi: { veraViewer: () => "v2", veraViewerProfile: () => "p2" },
      core: {
        getState: async () => ({
          profile: { auth: { user: { _id: "u1" } } },
          userProfiles: [{ _id: selectedId, selected: true }],
        }),
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { setTimeout: () => 0 });
    win.__veraBridge = { resumeSync: hub.safeResumeSync };
    const engine = createEngineRpc({ win, send: () => {}, hub: null });
    assert.equal((await win.__veraResumeSync({ force: true, isSettled: () => true })).skipped, "unsettled");
    assert.equal(dispatched.length, 0);

    selectedId = "p2";
    const first = await win.__veraResumeSync();
    assert.equal(first.ok, true);
    assert.equal(dispatched.length, 5);

    assert.equal((await win.__veraResumeSync({ force: true, minIntervalMs: 0 })).skipped, "rate-limited");
    assert.equal((await engine.resumeSync({ force: true })).skipped, "rate-limited");
    assert.equal(dispatched.length, 5);
  });

  test("coreHub.resumeSync: per-profile cooldown, account-switch reset, signed-out, unsettled, offline, and online reconnect (phone & TV)", async () => {
    let clock = 100_000;
    let onlineListener = null;
    const timers = [];
    const repushed = [];
    const noted = [];
    const dispatched = [];
    let user = { _id: "u1" };
    let viewer = "v1";
    let stremioProfile = ""; // local Vera profile (Stremio Premium profiles off)
    let selectedProfile = null;
    let serverType = "Ready";

    const win = {
      navigator: { onLine: true },
      __dxbi: {
        veraViewer: () => viewer,
        veraViewerProfile: () => stremioProfile,
        veraNoteLibrarySync: (id, at) => noted.push({ id, at }),
      },
      // Intentionally omit __dxbiEngine initially to verify online reconnect works on TV too
      addEventListener: (ev, fn) => { if (ev === "online") onlineListener = fn; },
      core: {
        getState: async (field) => {
          if (field === "ctx") {
            return {
              profile: { auth: user ? { user } : null },
              userProfiles: selectedProfile ? [{ _id: selectedProfile, selected: true }] : [],
            };
          }
          if (field === "streaming_server") return { settings: { type: serverType } };
          return {};
        },
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, {
      now: () => clock,
      setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; },
      clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; },
    });

    // 1. Local Vera profiles (stremioId === "") throttle per viewerId
    const r1 = await hub.safeResumeSync();
    assert.equal(r1.ok, true);
    assert.equal(r1.dispatched.length, 5);
    assert.equal(noted.length, 1);

    clock += 5000;
    assert.equal((await hub.safeResumeSync()).skipped, "rate-limited");

    // Switching local viewer v1 -> v2 within 30 s syncs immediately
    viewer = "v2";
    const r2 = await hub.safeResumeSync();
    assert.equal(r2.ok, true);
    assert.equal(r2.dispatched.length, 5);

    // 2. Account switch via CoreEvent (UserLoggedOut / UserAuthenticated) resets cooldown for same account/profile
    win.onCoreEvent({ name: "CoreEvent", args: { event: "UserLoggedOut", args: {} } });
    clock += 1000;
    const rAfterLogoutEvent = await hub.safeResumeSync();
    assert.equal(rAfterLogoutEvent.ok, true);
    assert.equal(rAfterLogoutEvent.dispatched.length, 5);

    // Account change via ctx.profile.auth.user._id also resets cooldown immediately
    user = { _id: "u2" };
    clock += 1000;
    const rNewAcc = await hub.safeResumeSync();
    assert.equal(rNewAcc.ok, true);
    assert.equal(rNewAcc.dispatched.length, 5);

    // 3. Signed-out skips and clears cooldown so re-signing into same account syncs right away
    user = null;
    clock += 1000;
    const rOut = await hub.safeResumeSync();
    assert.equal(rOut.skipped, "signed-out");
    user = { _id: "u2" };
    clock += 1000;
    const rBackIn = await hub.safeResumeSync();
    assert.equal(rBackIn.ok, true);
    assert.equal(rBackIn.dispatched.length, 5);

    // 4. Unsettled Stremio profile skips without updating cooldown
    stremioProfile = "sp2";
    selectedProfile = "sp1";
    clock += 1000;
    assert.equal((await hub.safeResumeSync()).skipped, "unsettled");
    selectedProfile = "sp2";
    const rSettled = await hub.safeResumeSync();
    assert.equal(rSettled.ok, true);
    assert.equal(rSettled.dispatched.length, 5);

    // 5. Offline freshen skips PullNotifications; online reconnect 15 s later (inside 30 s cooldown, past 10 s flap)
    // MUST dispatch all 5 online actions even without __dxbiEngine (TV + Phone fix!)
    clock += 35_000;
    win.navigator.onLine = false;
    const rOff = await hub.safeResumeSync();
    assert.equal(rOff.ok, true);
    assert.equal(rOff.dispatched.length, 4);
    assert.equal(rOff.dispatched.includes("PullNotifications"), false);

    clock += 15_000; // 15 s after offline freshen: inside 30 s cooldown, past 10 s flap guard
    win.navigator.onLine = true;
    const beforeOnline = dispatched.length;
    assert.equal(typeof onlineListener, "function", "coreHub registers online listener even without __dxbiEngine");
    onlineListener();
    await new Promise((r) => setImmediate(r));
    const afterOnline = dispatched.slice(beforeOnline);
    assert.equal(afterOnline.length, 5, "online reconnect 15 s after offline freshen dispatches all 5 actions");
    assert.equal(afterOnline.some((a) => a.args?.action === "PullNotifications"), true);

    // 6. Pre-throttle Continue Watching repush runs even when rate-limited (phone engine present)
    win.__dxbiEngine = { veraRepush: (fields) => repushed.push(fields) };
    clock += 2000;
    assert.equal((await hub.safeResumeSync()).skipped, "rate-limited");
    assert.deepEqual(repushed, [["continue_watching_preview"]]);

    // 7. Reconnect timer checks navigator.onLine again before firing (offline again -> no dispatch)
    clock += 2000; // 4 s after last sync -> deferred by 6 s
    onlineListener();
    const pendingTimer = timers.at(-1);
    assert.equal(pendingTimer.ms, 6000);
    clock += 6000;
    win.navigator.onLine = false;
    const beforeDrop = dispatched.length;
    pendingTimer.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length, beforeDrop, "going offline before deferred reconnect timer fires skips dispatch");
  });

  test("coreHub.resumeSync: forced online reconnect during an in-flight non-forced run queues and executes after settle", async () => {
    let clock = 200_000;
    let onlineListener = null;
    const dispatched = [];
    let releaseCtx = null;
    const win = {
      navigator: { onLine: false },
      __dxbi: { veraViewer: () => "v1", veraViewerProfile: () => "p1" },
      addEventListener: (ev, fn) => { if (ev === "online") onlineListener = fn; },
      core: {
        getState: async (field) => {
          if (field === "ctx") {
            if (releaseCtx) await new Promise((r) => { const done = releaseCtx; releaseCtx = null; done(r); });
            return { profile: { auth: { user: { _id: "u1" } } }, userProfiles: [{ _id: "p1", selected: true }] };
          }
          return {};
        },
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { now: () => clock, setTimeout: () => 0, clearTimeout: () => {} });

    // 1. Offline sync at t=200_000 sets 30 s cooldown
    const rOff = await hub.safeResumeSync();
    assert.equal(rOff.dispatched.length, 4);

    // 2. 15 s later, foreground safeResumeSync() starts and stalls in getState("ctx") (would resolve rate-limited)
    clock += 15_000;
    let unblock;
    releaseCtx = (resolve) => { unblock = resolve; };
    const inFlightCall = hub.safeResumeSync();
    await new Promise((r) => setImmediate(r));

    // 3. While non-forced call is in-flight, network reconnects and online fires -> queues pendingForced
    win.navigator.onLine = true;
    const before = dispatched.length;
    onlineListener();

    // 4. Unblock the non-forced in-flight call (returns rate-limited), queued forced reconnect runs right after!
    unblock();
    assert.equal((await inFlightCall).skipped, "rate-limited");
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const after = dispatched.slice(before);
    assert.equal(after.length, 5, "queued forced reconnect dispatches all 5 online actions after in-flight settles");
    assert.equal(after.some((a) => a.args?.action === "PullNotifications"), true);

    // 5. Logout while forced reconnect is queued cancels it
    clock += 15_000;
    releaseCtx = (resolve) => { unblock = resolve; };
    const inFlight2 = hub.safeResumeSync();
    await new Promise((r) => setImmediate(r));
    onlineListener();
    win.onCoreEvent({ name: "CoreEvent", args: { event: "UserLoggedOut", args: {} } });
    const beforeLogout = dispatched.length;
    unblock();
    await inFlight2;
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length, beforeLogout, "logout cancels queued forced reconnect");

    // 6. Re-queueing a forced reconnect AFTER UserAuthenticated reset while old run is still in-flight still runs
    clock += 15_000;
    releaseCtx = (resolve) => { unblock = resolve; };
    const inFlight3 = hub.safeResumeSync();
    await new Promise((r) => setImmediate(r));
    onlineListener(); // queued under old epoch
    win.onCoreEvent({ name: "CoreEvent", args: { event: "UserAuthenticated", args: {} } }); // resets epoch & pendingForcedPromise
    onlineListener(); // re-queued under NEW epoch before inFlight3 settles
    const beforeRequeue = dispatched.length;
    unblock();
    await inFlight3;
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length - beforeRequeue, 5, "forced reconnect queued after reset runs once old in-flight settles");

    // 7. A throwing in-flight run A never wedges pendingForcedPromise for a later in-flight run B
    clock += 15_000;
    let throwCount = 1;
    const origProfileFn = win.__dxbi.veraViewerProfile;
    win.__dxbi.veraViewerProfile = () => {
      if (throwCount > 0) { throwCount -= 1; throw new Error("viewer not ready"); }
      return origProfileFn();
    };
    releaseCtx = (resolve) => { unblock = resolve; };
    const runA = hub.safeResumeSync();
    await new Promise((r) => setImmediate(r));
    const queuedDuringA = hub.resumeSync({ force: true });
    const beforeA = dispatched.length;
    unblock();
    await assert.rejects(runA, /viewer not ready/);
    const resAfterA = await queuedDuringA;
    assert.equal(resAfterA.ok, true, "forced reconnect queued during throwing run A still executes cleanly");
    assert.equal(dispatched.length - beforeA, 5);

    // And a later in-flight run B with another queued forced reconnect also works (queue not wedged)
    clock += 15_000;
    releaseCtx = (resolve) => { unblock = resolve; };
    const runB = hub.safeResumeSync();
    await new Promise((r) => setImmediate(r));
    const queuedDuringB = hub.resumeSync({ force: true });
    const beforeB = dispatched.length;
    unblock();
    assert.equal((await runB).skipped, "rate-limited");
    const resAfterB = await queuedDuringB;
    assert.equal(resAfterB.ok, true);
    assert.equal(dispatched.length - beforeB, 5, "forced reconnect during later run B dispatches all 5 actions");
    win.__dxbi.veraViewerProfile = origProfileFn;
  });

  test("core-hub resumeSync({ wait: false }) not-ready does not poison a concurrent wait: true call", async () => {
    const win = {};
    const dispatched = [];
    const hub = createCoreHub(win, { pollMs: 5 });

    const waiting = hub.resumeSync({ wait: true });
    const immediate = await hub.resumeSync({ wait: false });
    assert.equal(immediate.skipped, "not-ready");
    assert.equal(dispatched.length, 0);

    win.core = {
      getState: async () => ({ profile: { auth: { user: { _id: "u1" } } } }),
      dispatch: async (action) => { dispatched.push(action); },
    };
    win.__veraCoreReady();
    const res = await waiting;
    assert.equal(res.ok, true);
    assert.equal(dispatched.length, 5);
  });

  test("Track B P2-2: retries PullAddonsFromAPI after ProfileSwitched fails, succeeds on retry 1, and stops", async () => {
    const dispatched = [];
    const sent = [];
    const timers = new Map();
    let nextId = 1;
    let ctxState = {
      profile: { auth: { key: "k1", user: { _id: "u1" } }, addons: [], addonsLoading: true, addonsLocked: false },
      userProfiles: [{ _id: "prof-a", selected: true }],
    };
    const fakeSetTimeout = (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    };
    const fakeClearTimeout = (id) => { timers.delete(id); };
    const win = {
      location: { hash: "#/" },
      __dxbi: {
        veraViewer: () => "v1",
        veraViewerProfile: () => "prof-a",
        phone: { veraVerdict: () => true, veraRulesSnapshot: () => ({}) },
      },
      core: {
        getState: async () => ctxState,
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { setTimeout: fakeSetTimeout });
    createEngineRpc({ win, send: (m) => sent.push(m), hub, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
    await new Promise((r) => setImmediate(r));

    // ProfileSwitched while addonsLoading=true: unsettled, so no retry timer is armed yet
    win.onCoreEvent({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: "prof-a" } } });
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 0);

    // Initial pull fails: Core clears addonsLoading, leaves addons=[], emits UserAddonsLocked + Error
    ctxState = {
      ...ctxState,
      profile: { ...ctxState.profile, addonsLoading: false, addonsLocked: true, addons: [] },
    };
    win.onCoreEvent({ name: "CoreEvent", args: { event: "UserAddonsLocked", args: { addons_locked: true } } });
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 1);
    const [firstTimer] = [...timers.values()];
    assert.equal(firstTimer.ms, ADDON_RETRY_DELAYS_MS[0]);

    // Fire retry #1 -> dispatches PullAddonsFromAPI once and arms in-flight watchdog
    timers.clear();
    firstTimer.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length, 1);
    assert.deepEqual(dispatched[0], { action: "Ctx", args: { action: "PullAddonsFromAPI" } });
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].ms, ADDON_RETRY_INFLIGHT_TIMEOUT_MS);

    // Retry #1 succeeds: addons arrive -> snapshot pushed, watchdog cleared, no more retries armed
    ctxState = {
      ...ctxState,
      profile: {
        ...ctxState.profile,
        addonsLocked: false,
        addons: [{ transportUrl: "https://v3-cinemeta.strem.io/manifest.json", manifest: { id: "cinemeta", name: "Cinemeta", types: ["movie"], resources: [], catalogs: [] } }],
      },
    };
    win.onCoreEvent({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI", args: { transport_urls: [] } } });
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 0);
    const addonMsgs = sent.filter((m) => m.type === "addons");
    assert.equal(addonMsgs.at(-1).data.addons.length, 1);
    assert.equal(addonMsgs.at(-1).data.settled, true);
  });

  test("Track B P2-2: profile switch during backoff cancels retry and never dispatches for old owner", async () => {
    const dispatched = [];
    const timers = new Map();
    let nextId = 1;
    let wantProfile = "prof-a";
    let ctxState = {
      profile: { auth: { key: "k1", user: { _id: "u1" } }, addons: [], addonsLoading: false, addonsLocked: true },
      userProfiles: [{ _id: "prof-a", selected: true }],
    };
    const fakeSetTimeout = (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    };
    const fakeClearTimeout = (id) => { timers.delete(id); };
    const win = {
      location: { hash: "#/" },
      __dxbi: {
        veraViewer: () => "v1",
        veraViewerProfile: () => wantProfile,
        phone: { veraVerdict: () => true, veraRulesSnapshot: () => ({}) },
      },
      core: {
        getState: async () => ctxState,
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { setTimeout: fakeSetTimeout });
    createEngineRpc({ win, send: () => {}, hub, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
    await new Promise((r) => setImmediate(r));

    // Startup observed settled + empty addons -> armed 2s retry for prof-a
    assert.equal(timers.size, 1);
    const [staleCallback] = [...timers.values()];

    // User switches to prof-b (with its own addons) before timer fires
    wantProfile = "prof-b";
    ctxState = {
      profile: {
        auth: { key: "k1", user: { _id: "u1" } },
        addons: [{ transportUrl: "https://a/manifest.json", manifest: { id: "a", name: "A", types: [], resources: [], catalogs: [] } }],
        addonsLoading: false,
        addonsLocked: false,
      },
      userProfiles: [{ _id: "prof-b", selected: true }],
    };
    win.onCoreEvent({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: "prof-b" } } });
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 0, "old backoff timer must be cleared on profile switch");

    // Even if the stale callback somehow races and runs, it must NOT dispatch for the old owner
    staleCallback.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length, 0);
  });

  test("Track B P2-2: caps retries at 3 (2s, 8s, 30s) and logs addons.empty once", async () => {
    const dispatched = [];
    const logged = [];
    const timers = new Map();
    let nextId = 1;
    const ctxState = {
      profile: { auth: { key: "k1", user: { _id: "u1" } }, addons: [], addonsLoading: false, addonsLocked: true },
      userProfiles: [{ _id: "prof-a", selected: true }],
    };
    const fakeSetTimeout = (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    };
    const fakeClearTimeout = (id) => { timers.delete(id); };
    const win = {
      location: { hash: "#/" },
      veraLog: { add: (kind, code, details) => logged.push({ kind, code, details }) },
      __dxbi: {
        veraViewer: () => "v1",
        veraViewerProfile: () => "prof-a",
        phone: { veraVerdict: () => true, veraRulesSnapshot: () => ({}) },
      },
      core: {
        getState: async () => ctxState,
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { setTimeout: fakeSetTimeout });
    createEngineRpc({ win, send: () => {}, hub, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
    await new Promise((r) => setImmediate(r));

    const seenDelays = [];
    for (let i = 0; i < ADDON_RETRY_DELAYS_MS.length; i++) {
      assert.equal(timers.size, 1, `retry #${i + 1} timer armed`);
      const [t] = [...timers.values()];
      seenDelays.push(t.ms);
      timers.clear();
      t.fn();
      await new Promise((r) => setImmediate(r));
      assert.equal(timers.size, 1, "in-flight watchdog timer armed during retry");
      assert.equal([...timers.values()][0].ms, ADDON_RETRY_INFLIGHT_TIMEOUT_MS);
      // Simulate failed PullAddonsFromAPI response from Core
      win.onCoreEvent({ name: "CoreEvent", args: { event: "UserAddonsLocked", args: { addons_locked: true } } });
      await new Promise((r) => setImmediate(r));
    }

    assert.deepEqual(seenDelays, ADDON_RETRY_DELAYS_MS);
    assert.equal(dispatched.length, ADDON_RETRY_DELAYS_MS.length);
    assert.equal(timers.size, 0, "no further timer armed after cap");
    assert.deepEqual(logged, [{ kind: "addons", code: "empty", details: { retries: 3 } }]);

    // Another failed event does not re-log or re-arm
    win.onCoreEvent({ name: "CoreEvent", args: { event: "UserAddonsLocked", args: { addons_locked: true } } });
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 0);
    assert.equal(logged.length, 1);
  });

  test("Track B P2-2: in-flight watchdog recovers if Core drops PullAddonsFromAPI without emitting an event", async () => {
    const dispatched = [];
    const timers = new Map();
    let nextId = 1;
    const ctxState = {
      profile: { auth: { key: "k1", user: { _id: "u1" } }, addons: [], addonsLoading: false, addonsLocked: true },
      userProfiles: [{ _id: "prof-a", selected: true }],
    };
    const fakeSetTimeout = (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    };
    const fakeClearTimeout = (id) => { timers.delete(id); };
    const win = {
      location: { hash: "#/" },
      __dxbi: {
        veraViewer: () => "v1",
        veraViewerProfile: () => "prof-a",
        phone: { veraVerdict: () => true, veraRulesSnapshot: () => ({}) },
      },
      core: {
        getState: async () => ctxState,
        dispatch: async (action) => { dispatched.push(action); },
      },
    };
    const hub = createCoreHub(win, { setTimeout: fakeSetTimeout });
    createEngineRpc({ win, send: () => {}, hub, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
    await new Promise((r) => setImmediate(r));

    // Fire retry #1; Core emits nothing
    const [retry1] = [...timers.values()];
    timers.clear();
    retry1.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(dispatched.length, 1);
    assert.equal(timers.size, 1);
    const [watchdog] = [...timers.values()];
    assert.equal(watchdog.ms, ADDON_RETRY_INFLIGHT_TIMEOUT_MS);

    // Watchdog expires -> clears inFlight and arms retry #2 (8 s)
    timers.clear();
    watchdog.fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].ms, ADDON_RETRY_DELAYS_MS[1]);
  });

  test("Track B P2-4: core-hub captures StorageRecovered keys without dropping them for log-client", async () => {
    const win = {
      location: { hash: "#/" },
      core: {
        getState: async () => ({ profile: { auth: null, addons: [], addonsLoading: false }, userProfiles: [] }),
        dispatch: async () => {},
      },
    };
    createCoreHub(win, { setTimeout: () => 1 });
    win.onCoreEvent({ name: "CoreEvent", args: { event: "StorageRecovered", args: { keys: ["profile", "installation_id"] } } });
    assert.deepEqual(win.__veraStorageRecovered, ["profile", "installation_id"]);
  });

  test("dxbi-engine.js filters phone.veraNewForYou through veraKeep", async () => {
    const fresh = VERA_LISTS["phone.veraNewForYou"];
    assert.equal(typeof fresh, "function", "VERA_LISTS handles phone.veraNewForYou");
    const keepOnly = async (xs) => xs.filter((x) => !x.hidden);
    const out = await fresh({ name: "New for you", items: [{ id: "tt1" }, { id: "tt2", hidden: true }] }, keepOnly);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), { name: "New for you", items: [{ id: "tt1" }] });
    assert.equal(await fresh(null, keepOnly), null, "no answer stays no answer");
  });

  test("REV 157: stale getState('ctx') resolving after ProfileSwitched cannot poison veraProfileSettled cache", async () => {
    const coreListeners = new Set();
    let resolveFirstCtx = null;
    let ctxCalls = 0;
    let selectedId = "profile-a";
    const win = {
      location: { hash: "#/dxbi" },
      __veraOnCoreEvent: (fn) => { coreListeners.add(fn); return () => coreListeners.delete(fn); },
      __dxbi: {
        veraViewer: () => "v-b",
        veraViewerProfile: () => "profile-b",
        phone: {
          veraVerdict: () => true,
          veraRules: () => ({ viewerId: "v-b", kidsAge: 0, hidden: [], allow: [] }),
          testCall: () => "ok",
        },
      },
      core: {
        getState: (field) => {
          if (field !== "ctx") return Promise.resolve({});
          ctxCalls += 1;
          if (holdNextCtx) {
            holdNextCtx = false;
            return new Promise((resolve) => {
              resolveFirstCtx = () => resolve({
                profile: { auth: { user: { _id: "u1" } }, addons: [], addonsLoading: false },
                userProfiles: [{ _id: "profile-a", selected: true }],
              });
            });
          }
          return Promise.resolve({
            profile: { auth: { user: { _id: "u1" } }, addons: [], addonsLoading: false },
            userProfiles: [{ _id: selectedId, selected: true }],
          });
        },
        dispatch: async () => {},
      },
    };
    let holdNextCtx = false;
    const replies = [];
    const engine = createEngineRpc({
      win,
      send: (m) => replies.push(m),
      coreReady: Promise.resolve(),
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout: () => {},
    });
    await new Promise((r) => setImmediate(r));
    // Start a dx() call while profile-a is still selected -> suspends on getState("ctx")
    const callsBefore = ctxCalls;
    holdNextCtx = true;
    const firstReq = engine.handle({ id: 1, op: "dx", args: { method: "phone.testCall", args: [], viewer: "v-b" } });
    await new Promise((r) => setImmediate(r));
    assert.equal(ctxCalls, callsBefore + 1);

    // Mid-flight, ProfileSwitched fires -> invalidates cache & bumps generation
    selectedId = "profile-b";
    for (const fn of coreListeners) fn({ name: "CoreEvent", args: { event: "ProfileSwitched", args: { uid: "profile-b" } } });

    // Now the stale getState("ctx") (with profile-a) resolves; it must reject request 1 and NOT cache profile-a
    resolveFirstCtx();
    await firstReq;
    const reply1 = replies.find((m) => m.id === 1);
    assert.equal(reply1.ok, false);

    // Next dx() call must re-read fresh ctx (profile-b) instead of seeing stale profile-a
    await engine.handle({ id: 2, op: "dx", args: { method: "phone.testCall", args: [], viewer: "v-b" } });
    const reply2 = replies.find((m) => m.id === 2);
    assert.equal(reply2.ok, true);
    assert.equal(reply2.data, "ok");

    // Subsequent dx() call while settled uses cache (no extra getState("ctx") call)
    const callsAfterSettle = ctxCalls;
    await engine.handle({ id: 3, op: "dx", args: { method: "phone.testCall", args: [], viewer: "v-b" } });
    assert.equal(replies.find((m) => m.id === 3).ok, true);
    assert.equal(ctxCalls, callsAfterSettle);
  });

  test("REV 157: plugin-loader <script src> falls back to inline when onload fires without __veraPluginLoaded sentinel", () => {
    const appended = [];
    let byId = null;
    const doc = {
      getElementById: (id) => (byId && byId.id === id ? byId : null),
      createElement: () => ({
        id: "",
        src: "",
        textContent: "",
        remove() { if (byId === this) byId = null; },
      }),
      head: { append(el) { byId = el; appended.push(el); } },
      body: { append(el) { byId = el; appended.push(el); } },
    };
    const win = { __veraPluginUrl: "/__vera__/dxbi.plugin.js?v=test" };
    let inlineSourceReads = 0;
    const host = createPluginHost({
      native: {
        pluginSource: () => { inlineSourceReads += 1; return "window.__inlineRan = true;"; },
        getSettings: () => "{}",
        saveSetting: () => {},
        play: () => {},
        veraCheckUpdates: () => {},
      },
      win,
      doc,
    });
    let readyCount = 0;
    host.loadPlugin(() => { readyCount += 1; });
    assert.equal(appended.length, 1);
    assert.equal(appended[0].src, "/__vera__/dxbi.plugin.js?v=test");
    assert.equal(readyCount, 0);

    // Simulate 200 text/html SPA fallback: onload fires without setting window.__veraPluginLoaded
    appended[0].onload();
    assert.equal(inlineSourceReads, 1);
    assert.equal(appended.length, 2);
    assert.ok(appended[1].textContent.includes("if (window.__veraPluginLoaded) return;"));
    assert.ok(appended[1].textContent.includes("window.__veraPluginLoaded = true;"));
    assert.equal(readyCount, 1);
  });
});

// AdultSafetySpec.lean section 13
test("A card from the page's engine keeps the adult mark of its addon's answer", () => {
  const card = (m) => preview({ id: "tt1", type: "movie", name: "A", ...m }).adult;
  assert.equal(card({ adult: true }), true);
  assert.equal(card({ behaviorHints: { adult: true } }), true);
  assert.equal(card({ links: [{ category: "Genres", name: "Adult" }] }), true);
  assert.equal(card({ certification: "XXX" }), true);
  assert.equal(card({ genre: ["Adult"] }), true);
  assert.equal(card({ certification: " ", rated: "RX" }), true);
  assert.equal("adult" in preview({ id: "tt1", type: "movie", name: "Adult Beginners", links: [{ category: "Genres", name: "Drama" }] }), false);
});

test("The page's engine leaves marked titles out of its lists with 18+ off, and asks nothing about them", () => {
  const { keep, undecided } = engineLists();
  const list = [{ id: "tt1", type: "movie" }, { id: "tt2", type: "movie", adult: true }];
  const ids = (phone) => Array.from(keep(phone, list), (x) => x.id);
  const phone = (adultContent, verdict = () => true) => ({ veraVerdict: verdict, veraDecide: async () => true, veraRulesSnapshot: () => ({ adultContent }) });
  assert.deepEqual(ids(phone(false)), ["tt1"]);
  assert.deepEqual(ids(phone(true)), ["tt1", "tt2"]);
  // a plugin that can't say, or fails: as with 18+ off
  assert.deepEqual(ids({ veraVerdict: () => true }), ["tt1"]);
  assert.deepEqual(ids({ veraVerdict: () => true, veraRulesSnapshot() { throw new Error("x"); } }), ["tt1"]);
  // a row isn't kept waiting for a title that can't show
  assert.equal(undecided(phone(false, (t, id) => (id === "tt2" ? null : true)), list), false);
  assert.equal(undecided(phone(true, (t, id) => (id === "tt2" ? null : true)), list), true);
});

// The list rules of engine-rpc.js, with a given plugin
function engineLists() {
  const src = readFileSync(new URL("../../bridge/engine-rpc.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const from = src.indexOf("  function veraMarkedOff(");
  const to = src.indexOf("\n  // a title's page:", from);
  assert.ok(from > 0 && to > from);
  const make = (name) => (phone, items) => new Function("veraPhone", "veraAsk", `${src.slice(from, to)}\nreturn ${name};`)(() => phone, () => {})(items);
  return { keep: make("veraKeep"), undecided: make("veraUndecided") };
}
