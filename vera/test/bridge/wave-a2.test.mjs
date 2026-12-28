// Wave A2 regression tests (Track A — Plugin, Sync, Addons, Metadata, Cache & Lifecycle):
// Covers P1-1, P2-5b, P2-7, P3-2, P3-3, P3-4, P3-5, P4-2, P4-3, P5-6b, P6-2, P6-4c.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, test } from "node:test";
import { adultGlobals } from "../adult-globals.mjs";
import { repoRoot, withAccountGlobals } from "../repo.mjs";
import { moduleScript } from "../../module-script.mjs";

const pluginSource = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
const engineSource = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-engine.js"), "utf8");
const tvSource = readFileSync(join(repoRoot, "tv/app/src/main/assets/dxbi-tv.js"), "utf8");
// (a slice of the plugin past its account session: the parts in it register their account-switch resets)
const runSlice = (code, ctx) => vm.runInNewContext(code, withAccountGlobals(ctx));
const watchSource = moduleScript(["vera/reco/watch.js"]);
const shareSource = readFileSync(join(repoRoot, "vera/sync/share.js"), "utf8");
const searchSource = readFileSync(join(repoRoot, "vera/search/index.js"), "utf8");
const tagsSource = moduleScript(["vera/reco/tmdb-keywords.js", "vera/reco/genres.js", "vera/reco/tags.js"]) + "\nconst veraTags = createTags({ search: typeof veraSearch !== 'undefined' ? veraSearch : undefined, watch: typeof veraWatch !== 'undefined' ? veraWatch : undefined, genres: veraGenres });";
const profilesSource = readFileSync(join(repoRoot, "vera/profiles/stremio.js"), "utf8");

function sliceBetween(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a + startMarker.length);
  assert.ok(a >= 0 && b > a, `slice failed: ${startMarker} -> ${endMarker}`);
  return src.slice(a, b);
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return new Proxy({}, {
    get(_, prop) {
      if (prop === "getItem") return (k) => (map.has(String(k)) ? map.get(String(k)) : null);
      if (prop === "setItem") return (k, v) => { map.set(String(k), String(v)); };
      if (prop === "removeItem") return (k) => { map.delete(String(k)); };
      if (prop === "clear") return () => { map.clear(); };
      if (prop === "key") return (i) => [...map.keys()][i] ?? null;
      if (prop === "length") return map.size;
      if (typeof prop === "string" && map.has(prop)) return map.get(prop);
      return undefined;
    },
    ownKeys() { return [...map.keys()]; },
    getOwnPropertyDescriptor(_, prop) {
      if (typeof prop === "string" && map.has(prop)) return { enumerable: true, configurable: true, value: map.get(prop) };
      return undefined;
    },
  });
}

describe("Wave A2: P1-1 core readiness barrier", () => {
  test("dxbi.plugin.js exposes veraEnsureCore and calls core() eagerly before __dxbi and in mobile start()", () => {
    assert.match(pluginSource, /veraEnsureCore:\s*core,/);
    assert.match(pluginSource, /core\(\);[^\n]*\n\s*window\.__dxbi = api;/);
    const mobileStart = sliceBetween(pluginSource, "  function start() {", "    // Windows needs a few rendering workarounds");
    assert.match(mobileStart, /__VERA_TARGET__ === "mobile"[\s\S]*?core\(\);/);
  });

  test("dxbi-engine.js gates reads and can start a cold Core load while the plugin is unavailable", async () => {
    assert.match(engineSource, /const veraCoreBarrier = Promise\.all\(\[coreReady, veraPlugin\]\)\.then\(\(\) => \{\s*try \{ window\.__dxbi\?\.veraEnsureCore\?\.\(\); \}/);
    const calls = [], replies = [];
    const window = {
      DxbiTV: { engine: (_token, raw) => replies.push(JSON.parse(raw)) },
      __veraOnCoreEvent() {},
      core: {
        getState: async (field) => { calls.push(["get", field]); return { catalogs: [] }; },
        dispatch: async ({ action }, field) => calls.push([action, field]),
      },
    };
    vm.runInNewContext(engineSource, { window, setTimeout, clearTimeout, console });
    const engine = window.__dxbiEngine;
    try {
      void engine.handle({ id: 1, op: "load", args: { field: "search", model: "CatalogsWithExtra" } });
      void engine.handle({ id: 2, op: "get", args: { field: "search" } });
      await new Promise(setImmediate);
      assert.deepEqual(calls, [["Load", "search"]]);
      assert.equal(replies.find((r) => r.id === 1)?.ok, true);
      assert.equal(replies.some((r) => r.id === 2), false);
    } finally {
      window.__dxbi = { phone: { veraVerdict: () => true }, veraEnsureCore() { calls.push(["patch"]); } };
      await new Promise(setImmediate);
    }
    assert.ok(calls.findIndex(([op]) => op === "patch") < calls.findIndex(([op, field]) => op === "get" && field === "search"));
    assert.equal(replies.find((r) => r.id === 2)?.ok, true);
  });
});

describe("Wave A2: P2-5b 1 ms sentinel in veraWatch.of", () => {
  const watch = vm.runInNewContext(`${watchSource}\nveraWatch`, {
    Date, Math, Number, String, Array, Map, Set, Object, JSON,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    store: { get: () => ({}), set() {} },
    viewers: { current: () => ({ id: "v1" }), key: (k) => k },
    veraStremio: { on: () => false },
    localStorage: makeStorage(),
  });

  test("timeOffset < 1000 ms (including Stremio's 1 ms advance_to_video sentinel) yields place === 0", () => {
    const sentinel = watch.of({ _id: "tt1", type: "movie", state: { timeOffset: 1, duration: 3600000, timesWatched: 0, overallTimeWatched: 0 } });
    assert.equal(sentinel.place, 0);
    assert.equal(sentinel.stage, "none");

    const subSecond = watch.of({ _id: "tt2", type: "movie", state: { timeOffset: 999, duration: 3600000, timesWatched: 0, overallTimeWatched: 0 } });
    assert.equal(subSecond.place, 0);
    assert.equal(subSecond.stage, "none");

    const started = watch.of({ _id: "tt3", type: "movie", state: { timeOffset: 1000, duration: 3600000, timesWatched: 0, overallTimeWatched: 0 } });
    assert.ok(started.place > 0);
    assert.equal(started.stage, "started");
  });

  test("guardrail P2-6: series times > 0 check remains intact while 1 ms sentinel place is 0", () => {
    assert.ok(watchSource.includes("watched: times > 0 && all"));
    const bareSeries = watch.of({ _id: "tt9", type: "series", state: { timeOffset: 1, duration: 0, timesWatched: 1, overallTimeWatched: 0 } });
    assert.equal(bareSeries.place, 0);
    assert.equal(bareSeries.watched, true);
    const sentinelSeries = watch.of({ _id: "tt10", type: "series", state: { timeOffset: 1, duration: 2400000, timesWatched: 1, overallTimeWatched: 2400000 } });
    assert.equal(sentinelSeries.place, 0);
  });
});

describe("Wave A2: P2-7 viewerProgress.observe handles Unload without args", () => {
  test("Unload without args flushes progress and clears playing", () => {
    const vpSrc = sliceBetween(pluginSource, "  const viewerProgress = {", "\n  const viewerLibrary = {");
    const saved = [];
    const vp = runSlice(`${vpSrc}\nviewerProgress`, {
      Date, Math, Number, Object, Array,
      viewers: { current: () => ({ id: "v1" }), key: (k) => k },
      store: { get: () => ({}), set: (k, v) => saved.push([k, v]) },
      cloudSync: { time: (was = 0) => Math.max(Date.now(), was + 1) },
    });
    vp.observe({ action: "Load", args: { model: "Player", args: { metaRequest: { path: { id: "tt1" } }, streamRequest: { path: { id: "tt1:1:1" } } } } });
    assert.equal(vp.playing.id, "tt1");
    vp.savedAt = Date.now(); // force throttle so only save(true) writes
    vp.observe({ action: "Player", args: { action: "TimeChanged", args: { time: 45000, duration: 1800000 } } });
    assert.equal(saved.length, 0, "throttled TimeChanged did not flush yet");
    // Unloading another model (e.g. meta_details) must NOT clear player tracking
    vp.observe({ action: "Unload" }, "meta_details");
    assert.equal(saved.length, 0, "meta_details Unload did not flush");
    assert.equal(vp.playing.id, "tt1", "meta_details Unload kept playing");
    // Unloading player flushes and clears playing
    vp.observe({ action: "Unload" }, "player");
    assert.equal(saved.length, 1, "player Unload triggered save(true)");
    assert.equal(saved[0][1].tt1.t, 45000);
    assert.equal(vp.playing, null, "player Unload cleared playing");
    assert.match(pluginSource, /viewerProgress\.observe\(action, rest\[0\]\)/, "viewerLibrary.patch forwards model arg");
  });
});

describe("Wave A2: P3-2 veraShare waits for AddonsPulledFromAPI after lock release", () => {
  test("pullAddonsWait subscribes before dispatch and resolves on AddonsPulledFromAPI", async () => {
    const events = [];
    const dispatched = [];
    let unsubbed = false;
    const win = {
      __veraOnCoreEvent(fn) {
        events.push(fn);
        return () => { unsubbed = true; };
      },
    };
    const share = runSlice(`${shareSource}\nveraShare`, {
      window: win, setTimeout, clearTimeout, Promise, JSON, Date, Set, Map, Array, Object,
      crypto: globalThis.crypto, TextEncoder, Uint8Array,
      core: () => ({ dispatch: (a) => dispatched.push(a) }),
      cloudSync: { auth: () => ({ key: "k", id: "u" }) },
      viewers: { current: () => ({ id: "v1", name: "Test" }) },
      store: { get: (_, d) => d, set() {} },
      settings: {}, sharedSettings: { keys: () => [], apply() {} }, homeLayout: { data: () => ({}), save() {} },
      localStorage: makeStorage(), API: {}, persistSettings() {}, veraVault: { fields: [] },
    });
    const wait = share.pullAddonsWait();
    assert.equal(dispatched.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(dispatched[0])), { action: "Ctx", args: { action: "PullAddonsFromAPI" } });
    assert.equal(events.length, 1, "subscribed before dispatch");
    let settled = false;
    wait.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(settled, false, "still waiting before CoreEvent");
    events[0]({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI" } });
    await wait;
    assert.equal(settled, true);
    assert.equal(unsubbed, true, "listener cleaned up");
  });

  test("step('addons') runs real copyAddons/setAddons and awaits pullWait only after unlock releases the server lock", async () => {
    const order = [];
    const listeners = [];
    const session = { key: "k1", id: "u1", viewer: "v1", account: "u1" };
    const win = {
      __veraOnCoreEvent(fn) {
        listeners.push(fn);
        return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
      },
    };
    const share = runSlice(`${shareSource}\nveraShare`, {
      window: win, setTimeout, clearTimeout, Promise, JSON, Date, Set, Map, Array, Object,
      crypto: globalThis.crypto, TextEncoder, Uint8Array,
      AbortSignal: { timeout: () => undefined },
      fetch: async (url) => {
        if (String(url).includes("addonCollectionGet")) return { ok: true, json: async () => ({ result: { addons: [] } }) };
        if (String(url).includes("addonCollectionSet")) {
          order.push("addonCollectionSet");
          return { ok: true, json: async () => ({ result: { success: true } }) };
        }
        throw new Error(`unexpected fetch ${url}`);
      },
      core: () => ({ dispatch: () => { order.push("dispatchPull"); return Promise.resolve(); } }),
      cloudSync: { auth: () => ({ key: "k1", id: "u1" }) },
      viewers: { current: () => ({ id: "v1", name: "Test" }) },
      store: { get: (_, d) => d, set() {} },
      settings: {}, sharedSettings: { keys: () => [], apply() {} }, homeLayout: { data: () => ({}), save() {} },
      localStorage: makeStorage({ profile: JSON.stringify({ auth: { key: "k1" } }) }),
      API: {}, persistSettings() {}, veraVault: { fields: [] },
    });
    const offer = { addons: [{ transportUrl: "https://a.test/manifest.json", manifest: { id: "a" } }] };
    share.taken.set("o1", { owner: "o1", rev: 1, preview: { session }, offer, addonsDone: false });
    share.check = () => {};
    share.work = () => ({ owner: "o1", rev: 1 });
    share.ask = async (op) => {
      order.push(op);
      if (op === "record") return { stopped: false };
      return { ok: true };
    };
    share.withAddonLock = async (_work, _session, fn) => {
      order.push("lock");
      try { return await fn({ token: "tok1", added: [], other: [], stopping: [], started: Date.now() }); }
      finally { order.push("unlock"); }
    };
    share.checkAddonLock = () => {};
    const stepPromise = share.step("o1", "addons");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ["lock", "stage", "addonCollectionSet", "dispatchPull", "record", "unlock"], `unlock ran before pullWait resolved: ${JSON.stringify(order)}`);
    assert.equal(listeners.length, 1, "still waiting on AddonsPulledFromAPI after unlock");
    for (const fn of [...listeners]) fn({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI" } });
    const res = await stepPromise;
    assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true });
    assert.equal(listeners.length, 0, "listener cleaned up");
  });

  test("the share step checks its original session after the Core wait", async () => {
    let finishPull;
    let unlocked;
    const pulled = new Promise((resolve) => { finishPull = resolve; });
    const released = new Promise((resolve) => { unlocked = resolve; });
    const share = runSlice(shareSource + "\nveraShare", { Date, Map, Set });
    const taken = { preview: { session: {} }, addonsDone: false };
    share.taken.set("owner", taken);
    let sameSession = true;
    share.check = () => { if (!sameSession) throw new Error("Profile changed"); };
    share.checkAddonLock = () => {};
    share.work = () => ({});
    share.copyAddons = async () => ({ pullWait: pulled });
    share.withAddonLock = async (_work, _session, fn) => { await fn({}); unlocked(); };
    const step = share.step("owner", "addons");
    await released;
    sameSession = false;
    finishPull();
    assert.equal((await step).error, "Profile changed");
    assert.equal(taken.addonsDone, false);
  });

  test("pullAddonsWait handles async dispatch rejection without unhandled rejection", async () => {
    const win = { __veraOnCoreEvent: () => () => {} };
    const share = runSlice(`${shareSource}\nveraShare`, {
      window: win, setTimeout, clearTimeout, Promise, JSON, Date, Set, Map, Array, Object,
      crypto: globalThis.crypto, TextEncoder, Uint8Array,
      core: () => ({ dispatch: () => Promise.reject(new Error("worker busy")) }),
      cloudSync: { auth: () => ({ key: "k", id: "u" }) },
      viewers: { current: () => ({ id: "v1", name: "Test" }) },
      store: { get: (_, d) => d, set() {} },
      settings: {}, sharedSettings: { keys: () => [], apply() {} }, homeLayout: { data: () => ({}), save() {} },
      localStorage: makeStorage(), API: {}, persistSettings() {}, veraVault: { fields: [] },
    });
    const wait = share.pullAddonsWait();
    await wait; // must resolve promptly when dispatch rejects, with no unhandled rejection
  });
});

describe("Wave A2: P3-3 + P6-4c veraSearch.freshen() -> coreHub.resumeSync()", () => {
  function makeFreshenEnv({ onLine = true, ios = false, serverType = "Ready" } = {}) {
    const dispatched = [];
    const noted = [];
    const win = {
      navigator: { onLine },
      ...(ios ? { __dxbiIos: true } : {}),
      __dxbi: {
        veraViewer: () => "v1",
        veraViewerProfile: () => "p1",
        veraNoteLibrarySync: (id, at) => noted.push({ id, at }),
      },
      core: {
        dispatch: async (a) => { dispatched.push(a); },
        getState: async (name) => {
          if (name === "ctx") return { profile: { auth: { user: { _id: "u1" } } }, userProfiles: [{ _id: "p1", selected: true }] };
          if (name === "streaming_server") return { settings: { type: serverType } };
          return null;
        },
      },
    };
    const hub = createCoreHub(win, { setTimeout: () => 0 });
    win.__veraBridge = { resumeSync: hub.safeResumeSync };
    win.__veraResumeSync = hub.safeResumeSync;
    const freshenSrc = sliceBetween(searchSource, "    freshen() {", "\n    // The Library tab's search box:");
    const obj = vm.runInNewContext(`({ ${freshenSrc} })`, {
      Promise,
      window: win,
    });
    return { obj, dispatched, noted };
  }

  test("online non-iOS dispatches all 5 Ctx actions and reloads StreamingServer when settings.type === 'Err'", async () => {
    const { obj, dispatched, noted } = makeFreshenEnv({ onLine: true, ios: false, serverType: "Err" });
    await obj.freshen();
    await new Promise((r) => setImmediate(r));
    const actions = dispatched.map((a) => `${a.action}/${a.args?.action}`);
    assert.deepEqual(actions, [
      "Ctx/PullAddonsFromAPI",
      "Ctx/PullUserFromAPI",
      "Ctx/SyncLibraryWithAPI",
      "Ctx/PullNotifications",
      "Ctx/RemoteConfig",
      "StreamingServer/Reload",
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(dispatched[4].args.args)), { action: "Pull" });
    assert.equal(noted.length, 1);
    assert.equal(noted[0].id, "p1");
  });

  test("offline skips PullNotifications; iOS skips StreamingServer/Reload even on Err; Ready skips Reload", async () => {
    const off = makeFreshenEnv({ onLine: false, serverType: "Ready" });
    await off.obj.freshen();
    assert.equal(off.dispatched.some((a) => a.args?.action === "PullNotifications"), false, "offline skips PullNotifications");
    assert.equal(off.dispatched.length, 4, "offline dispatches the 4 non-notification Ctx actions");
    assert.equal(off.dispatched.some((a) => a.action === "StreamingServer"), false, "Ready skips StreamingServer/Reload");

    const ios = makeFreshenEnv({ onLine: true, ios: true, serverType: "Err" });
    await ios.obj.freshen();
    assert.equal(ios.dispatched.some((a) => a.action === "StreamingServer"), false, "iOS skips StreamingServer/Reload");
    assert.equal(ios.dispatched.length, 5, "iOS still dispatches all 5 Ctx actions");
  });
});

describe("Wave A2: P3-4 veraStremio.hear() works on Desktop/TV via __veraOnCoreEvent", () => {
  test("hear() returns __veraCoreEvents array when __veraOnCoreEvent exists without __dxbiEngine", () => {
    const win = { __veraOnCoreEvent: () => () => {} };
    const stremioSrc = sliceBetween(profilesSource, "  const veraStremio = {", "\n  // ");
    const stremio = vm.runInNewContext(`${stremioSrc}\nveraStremio`, {
      window: win, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, Promise, JSON, Date,
      core: () => ({ dispatch() {} }),
      log() {},
      viewers: { list: () => ({ current: "a", list: [] }), current: () => ({ id: "a" }) },
    });
    const list = stremio.hear();
    assert.ok(Array.isArray(list), "hear() enables event-driven wait on Desktop/TV");
    assert.strictEqual(list, win.__veraCoreEvents);
  });
});

import { createCoreHub } from "../../bridge/core-hub.js";

describe("Wave A2: P3-5 addonsLocked retry & bail", () => {
  test("dxbi-engine.js retries PullAddonsFromAPI when addonsLocked and throws 'Stremio didn't answer' if still locked", async () => {
    const runEngine = async (unlocksOnPull, switchProfile = false) => {
      const dispatched = [];
      let locked = true;
      let selected = "profile-a";
      const replies = [];
      const win = {
        __dxbi: { veraEnsureCore() {}, version: "2.38.541", phone: { veraVerdict: () => true } },
        DxbiTV: { engine: (_tok, raw) => replies.push(JSON.parse(raw)) },
        core: {
          getState: async (name) => {
            if (name === "ctx") return {
              profile: { addonsLocked: locked, addons: [{ transportUrl: "https://a.test/manifest.json", manifest: { id: "a", name: "A" }, flags: {} }] },
              userProfiles: [{ _id: selected, selected: true }],
            };
            if (name === "remote_addons") return { catalog: { content: { type: "Ready", content: [{ transportUrl: "https://b.test/manifest.json", manifest: { id: "b", name: "B" }, flags: {} }] } } };
            return {};
          },
          dispatch: async (action) => {
            dispatched.push(action);
            if (action.action === "Ctx" && action.args?.action === "PullAddonsFromAPI") {
              if (unlocksOnPull) locked = false;
              if (switchProfile) selected = "profile-b";
              setTimeout(() => {
                win.onCoreEvent?.({
                  name: "CoreEvent",
                  args: unlocksOnPull
                    ? { event: "AddonsPulledFromAPI" }
                    : { event: "Error", args: { source: { event: "UserAddonsLocked" } } },
                });
              }, 5);
            }
          },
        },
        addEventListener() {},
        location: { hash: "#/" },
      };
      const timers = new Set();
      const trackTimeout = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
        timers.add(id);
        return id;
      };
      const trackClear = (id) => { timers.delete(id); clearTimeout(id); };
      const ctx = {
        window: win, document: { readyState: "complete", addEventListener() {} },
        navigator: { onLine: true },
        localStorage: makeStorage(),
        setTimeout: trackTimeout, clearTimeout: trackClear, setInterval: () => 0, clearInterval() {},
        Promise, JSON, Date, Array, Object, String, Number, Boolean, Error, Map, Set, RegExp, URL, encodeURIComponent,
        console,
      };
      try {
        createCoreHub(win, { setTimeout: trackTimeout });
        vm.runInNewContext(engineSource, ctx);
        await new Promise((r) => setTimeout(r, 30));
        await win.__dxbiEngine.handle({ id: "req1", op: "addonInstall", args: { transportUrl: "https://b.test/manifest.json" } });
        const reply = replies.find((r) => r.id === "req1");
        return { reply, dispatched };
      } finally {
        for (const id of timers) clearTimeout(id);
      }
    };

    const stillLocked = await runEngine(false);
    assert.equal(stillLocked.reply.error, "Stremio didn't answer");
    assert.equal(stillLocked.dispatched.some((a) => a.args?.action === "InstallAddon"), false, "did not dispatch InstallAddon while locked");

    const unlocked = await runEngine(true);
    assert.equal(unlocked.reply.error, undefined);
    assert.equal(unlocked.dispatched.some((a) => a.args?.action === "InstallAddon"), true, "dispatched InstallAddon after unlock");

    const switched = await runEngine(true, true);
    assert.equal(switched.reply.error, "Profile changed");
    assert.equal(switched.dispatched.some((a) => a.args?.action === "InstallAddon"), false);
  });

  test("the plugin rejects account and same-account profile switches during an addon unlock retry", async () => {
    const fnSrc = sliceBetween(pluginSource, "  const profileOwnerId =", "\n  function mergeMetadata(");
    const makeCtx = (account, profile, locked) => ({
      profile: { auth: { key: account, user: { _id: account } }, addonsLocked: locked, addons: [] },
      userProfiles: [{ _id: profile, selected: true }],
    });
    for (const [account, profile, event] of [["b", "one", "UserAuthenticated"], ["a", "two", "ProfileSwitched"]]) {
      const start = makeCtx("a", "one", true);
      let current = start;
      let listener;
      const ensureAddonsUnlocked = vm.runInNewContext(fnSrc + "\nensureAddonsUnlocked", {
        window: { __veraOnCoreEvent(fn) { listener = fn; return () => {}; } },
        setTimeout, clearTimeout,
        core: () => ({
          getState: async () => current,
          dispatch: async () => {
            current = makeCtx(account, profile, false);
            listener({ name: "CoreEvent", args: { event } });
          },
        }),
      });
      assert.equal(await ensureAddonsUnlocked(start), null, event);
    }
  });

  test("ensureAddonsUnlocked in dxbi.plugin.js retries PullAddonsFromAPI and returns null if still locked", async () => {
    const fnSrc = sliceBetween(pluginSource, "  const profileOwnerId =", "\n  function mergeMetadata(");
    const dispatched = [];
    let locked = true;
    const listeners = [];
    const win = {
      __veraOnCoreEvent(fn) { listeners.push(fn); return () => {}; },
    };
    const ensureAddonsUnlocked = vm.runInNewContext(`${fnSrc}\nensureAddonsUnlocked`, {
      window: win, setTimeout, clearTimeout, Promise, Array,
      core: () => ({
        getState: async () => ({ profile: { addonsLocked: locked, addons: [] } }),
        dispatch: async (a) => {
          dispatched.push(a);
          setTimeout(() => { for (const l of listeners) l({ name: "CoreEvent", args: { event: "UserAddonsLocked" } }); }, 5);
        },
      }),
    });
    const res = await ensureAddonsUnlocked({ profile: { addonsLocked: true, addons: [] } });
    assert.equal(res, null);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].args.action, "PullAddonsFromAPI");
    locked = false;
    const ok = await ensureAddonsUnlocked({ profile: { addonsLocked: true, addons: [] } });
    assert.ok(ok && ok.addonsLocked === false);

    // Track B F-3: addonsLoading without addonsLocked waits for the active switch pull
    // without dispatching a duplicate PullAddonsFromAPI, and returns null if still loading.
    let loading = true;
    const loadingDispatched = [];
    const loadingListeners = [];
    const ensureLoading = vm.runInNewContext(`${fnSrc}\nensureAddonsUnlocked`, {
      window: { __veraOnCoreEvent(fn) { loadingListeners.push(fn); return () => {}; } },
      setTimeout, clearTimeout, Promise, Array,
      core: () => ({
        getState: async () => ({ profile: { addonsLocked: false, addonsLoading: loading, addons: [] } }),
        dispatch: async (a) => { loadingDispatched.push(a); },
      }),
    });
    const pending = ensureLoading({ profile: { addonsLocked: false, addonsLoading: true, addons: [] } });
    setTimeout(() => {
      loading = false;
      for (const l of loadingListeners) l({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI" } });
    }, 5);
    const settled = await pending;
    assert.ok(settled && settled.addonsLoading === false);
    assert.equal(loadingDispatched.length, 0, "does not dispatch duplicate PullAddonsFromAPI while addonsLoading");
  });

  test("dxbi-engine.js waits for addonsLoading without duplicate PullAddonsFromAPI and throws if still loading", async () => {
    const runLoading = async (clearsLoading) => {
      const dispatched = [];
      let loading = true;
      const replies = [];
      const win = {
        __dxbi: { veraEnsureCore() {}, version: "2.38.541", phone: { veraVerdict: () => true } },
        DxbiTV: { engine: (_tok, raw) => replies.push(JSON.parse(raw)) },
        core: {
          getState: async (name) => {
            if (name === "ctx") return {
              profile: { addonsLocked: false, addonsLoading: loading, addons: [] },
              userProfiles: [{ _id: "profile-a", selected: true }],
            };
            if (name === "remote_addons") return { catalog: { content: { type: "Ready", content: [{ transportUrl: "https://b.test/manifest.json", manifest: { id: "b", name: "B" }, flags: {} }] } } };
            return {};
          },
          dispatch: async (action) => { dispatched.push(action); },
        },
        addEventListener() {},
        location: { hash: "#/" },
      };
      const timers = new Set();
      const trackTimeout = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
        timers.add(id);
        return id;
      };
      const trackClear = (id) => { timers.delete(id); clearTimeout(id); };
      const ctx = {
        window: win, document: { readyState: "complete", addEventListener() {} },
        navigator: { onLine: true },
        localStorage: makeStorage(),
        setTimeout: trackTimeout, clearTimeout: trackClear, setInterval: () => 0, clearInterval() {},
        Promise, JSON, Date, Array, Object, String, Number, Boolean, Error, Map, Set, RegExp, URL, encodeURIComponent,
        console,
      };
      try {
        createCoreHub(win, { setTimeout: trackTimeout });
        vm.runInNewContext(engineSource, ctx);
        await new Promise((r) => setTimeout(r, 30));
        const req = win.__dxbiEngine.handle({ id: "req-load", op: "addonInstall", args: { transportUrl: "https://b.test/manifest.json" } });
        setTimeout(() => {
          if (clearsLoading) loading = false;
          win.onCoreEvent?.({ name: "CoreEvent", args: { event: "AddonsPulledFromAPI" } });
        }, 10);
        await req;
        return { reply: replies.find((r) => r.id === "req-load"), dispatched };
      } finally {
        for (const id of timers) clearTimeout(id);
      }
    };

    const stillLoading = await runLoading(false);
    assert.equal(stillLoading.reply.error, "Stremio didn't answer");
    assert.equal(stillLoading.dispatched.some((a) => a.args?.action === "PullAddonsFromAPI"), false);
    assert.equal(stillLoading.dispatched.some((a) => a.args?.action === "InstallAddon"), false);

    const finished = await runLoading(true);
    assert.equal(finished.reply.error, undefined);
    assert.equal(finished.dispatched.some((a) => a.args?.action === "PullAddonsFromAPI"), false);
    assert.equal(finished.dispatched.some((a) => a.args?.action === "InstallAddon"), true);
  });
});

describe("Wave A2: P4-2 Core-parity addonServes & vera/tags.js", () => {
  const addonServes = vm.runInNewContext(
    `${sliceBetween(pluginSource, "  function addonServes(", "\n  const addonBase =")}\naddonServes`,
    { Array, String },
  );

  test("addonServes matches stremio-core Manifest::is_resource_supported edge cases", () => {
    const fullNoTypes = { types: ["movie"], idPrefixes: ["tt"], resources: [{ name: "meta" }] };
    assert.equal(addonServes(fullNoTypes, "meta", "movie", "tt1"), false, "Full resource without types does not fall back");

    const fullNoPrefixes = { types: ["movie"], idPrefixes: ["kitsu:"], resources: [{ name: "meta", types: ["movie"] }] };
    assert.equal(addonServes(fullNoPrefixes, "meta", "movie", "tt1"), true, "Full resource without idPrefixes matches all ids (no top-level fallback)");

    const emptyPrefixes = { types: ["movie"], resources: [{ name: "stream", types: ["movie"], idPrefixes: [] }] };
    assert.equal(addonServes(emptyPrefixes, "stream", "movie", "anything:123"), true);

    const dupResource = {
      resources: [
        { name: "meta", types: ["movie"], idPrefixes: ["kitsu:"] },
        { name: "meta", types: ["series"], idPrefixes: ["tt"] },
      ],
    };
    assert.equal(addonServes(dupResource, "meta", "series", "tt1"), false, "first matching resource governs");

    const shortRes = { types: ["series"], idPrefixes: ["tt"], resources: ["meta"] };
    assert.equal(addonServes(shortRes, "meta", "series", "tt123"), true);
    assert.equal(addonServes(shortRes, "meta", "series", "tmdb:1"), false);
    assert.equal(addonServes(shortRes, "meta", "series", null), true, "null id checks resource+type only");
  });

  test("vera/reco/tags.js findExtraMetaAddon fixes reversed prefix check, rejects /stremio/v1, and preserves ?query", async () => {
    const addons = [
      { transportUrl: "https://legacy.test/stremio/v1", manifest: { id: "legacy", name: "Legacy", resources: [{ name: "meta", types: ["movie"], idPrefixes: ["tt"] }] } },
      { transportUrl: "https://wrong.test/manifest.json", manifest: { id: "wrong", name: "Wrong", resources: [{ name: "meta", types: ["movie"], idPrefixes: ["tt_custom:"] }] } },
      { transportUrl: "https://narrow.test/stremio/v1/manifest.json", manifest: { id: "narrow", name: "Narrow", resources: [{ name: "meta", types: ["movie"], idPrefixes: ["tt123"] }] } },
      { transportUrl: "https://good.test/cfg/manifest.json?token=abc", manifest: { id: "good", name: "Good", resources: [{ name: "meta", types: ["movie"], idPrefixes: ["t"] }] } },
    ];
    const fetched = [];
    const tags = vm.runInNewContext(`${tagsSource}\nveraTags`, {
      ...adultGlobals,
      URL, encodeURIComponent, Date, Set, Map, Array, Object, String, Number, Promise, JSON,
      AbortSignal: { timeout: () => undefined },
      AbortController,
      setTimeout: (fn) => { return { fn }; },
      clearTimeout() {},
      addonServes,
      veraSearch: { get: async () => null, tmdb: async () => null },
      core: () => ({ getState: async () => ({ profile: { addons } }) }),
      apiKey: () => "",
      localStorage: makeStorage(),
      fetch: async (url) => {
        fetched.push(url);
        return { ok: true, json: async () => ({ meta: { tags: ["noir"], network: "HBO" } }) };
      },
    });
    const found = await tags.findExtraMetaAddon("movie");
    assert.equal(found, "https://good.test/cfg/manifest.json?token=abc");
    assert.equal(await tags.findExtraMetaAddon("movie", "tt1234567"), "https://narrow.test/stremio/v1/manifest.json");
    const res = await tags.fetchTitleTags({ type: "movie", tmdbId: 1, title: "Test", imdbId: "tt1234567", addonBase: found, full: true });
    assert.ok(fetched.includes("https://good.test/cfg/meta/movie/tt1234567.json?token=abc"), `preserved query: ${JSON.stringify(fetched)}`);
    assert.ok(res && res.tags.includes("noir"));
  });
});

describe("Wave A2: P4-3 metadataSource.url, contentSettings & embedded meta_streams in veraNext", () => {
  test("metadataSource.url matches /manifest.json case-insensitively, preserves ?query, and rejects /stremio/v1", () => {
    const ms = vm.runInNewContext(`${sliceBetween(pluginSource, "  const metadataSource = {", "\n  // Vera (P3-5):")}\nmetadataSource`, {
      URL, encodeURIComponent, Array, Object, String,
    });
    assert.equal(
      ms.url({ transportUrl: "https://aio.test/cfg/MANIFEST.JSON?key=1#frag" }, "stream", "series", "tt1:1:2"),
      "https://aio.test/cfg/stream/series/tt1%3A1%3A2.json?key=1",
    );
    assert.equal(ms.url({ transportUrl: "https://legacy.test/stremio/v1" }, "stream", "series", "tt1:1:2"), null);
    assert.equal(ms.url({ transportUrl: "https://addon.test/STREMIO/V1/manifest.json" }, "stream", "series", "tt1:1:2"), "https://addon.test/STREMIO/V1/stream/series/tt1%3A1%3A2.json");
  });

  function runVeraNext({ addons, contentSettings = null, nextVideo = { id: "tt1:1:2" }, metaItem = null, server = null, streams = null, target = "mobile", inTv = false, instant = false, pickable = true, answers = true }) {
    const fetchedUrls = [];
    const warmed = [];
    const prefetched = [];
    const addonServes = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  function addonServes(", "\n  const addonBase =")}\naddonServes`,
      { Array, String },
    );
    const metadataSource = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  const metadataSource = {", "\n  // Vera (P3-5):")}\nmetadataSource`,
      { URL, encodeURIComponent, Array, Object, String },
    );
    const player = {
      selected: {
        metaRequest: { base: "https://meta.test/manifest.json", path: { type: "series", id: "tt1" } },
        streamRequest: { path: { id: "tt1:1:1" } },
        stream: { name: "cur", url: "https://example.test/cur" },
      },
      nextVideo,
      metaItem,
    };
    const ctx = {
      __VERA_TARGET__: target, IN_TV: inTv, phoneStreams: null,
      location: { hash: "#/player/cur" },
      settings: { quickPlay: true, quickPlayQuality: 2160, quickPlayFallback: "best", preloadNext: true, skipButtons: false },
      quickPlay: { label: () => "1080p", memory: () => null, spares: [] },
      log() {},
      currentRoute: () => "player",
      watchParty: { streamHints: (st) => ({ filename: st?.behaviorHints?.filename, infoHash: st?.infoHash, bingeGroup: st?.behaviorHints?.bingeGroup }) },
      describeStream: (name) => ({ res: 1080, rate: 8, source: "WEB", pending: false, veraTraits: [], name, ...(instant ? { instant: true } : {}) }),
      veraStreamRules: { hidden: () => false, keep: (l) => l },
      veraPick: { limit: Number, choose: (items) => (pickable && items[0] ? { item: items[0] } : null), spares: () => [], order: (items) => items, dedupeKey: () => null },
      veraSameFile: () => false,
      veraRuntimeSec: () => ({ runtimeSec: 0, runtimeKnown: false }),
      isUsableStream: () => true,
      store: { get: () => ({}), set() {} },
      viewers: { key: (k) => k, current: () => ({ id: "v1" }) },
      prefetch: { run: async (...a) => { prefetched.push(a); }, warm: async (...a) => { warmed.push(a); } },
      addonServes, metadataSource,
      addonBase: () => { throw new Error("must not fall back to query-stripping addonBase"); },
      core: () => ({
        getState: async (k) => ({
          player,
          ctx: { profile: { addons }, contentSettings },
          streaming_server: server,
        })[k],
      }),
      streamingServerUrl: () => "http://127.0.0.1:11470",
      window: { core: { encodeStream: async (st) => `ENC(${st.url})` } },
      fetch: async (url) => {
        fetchedUrls.push(url);
        return { ok: true, json: async () => ({ streams: streams || [{ name: "1080p", url: `${url}#stream` }] }) };
      },
      URL, encodeURIComponent, AbortSignal: { timeout: () => undefined }, Date, Set, Map, Array, Object, String, Number, Promise, JSON, Math, setTimeout, clearTimeout,
    };
    const api = vm.runInNewContext([
      sliceBetween(pluginSource, "/* VERA:BEGIN vera/core/adult-safety.js */", "/* VERA:END vera/core/adult-safety.js */"),
      sliceBetween(pluginSource, "/* VERA:BEGIN vera/picker/normalize.js */", "/* VERA:END vera/picker/normalize.js */"),
      sliceBetween(pluginSource, "/* VERA:BEGIN vera/picker/route-health.js */", "/* VERA:END vera/picker/route-health.js */"),
      "const veraLast = createRouteHealth({ isUsable: isUsableStream });",
      "const veraLink = createLinkProber({});",
      `const veraStreamPicker = { prepareStreams: (opts) => veraNormalizeStreams(opts.rawEntries || [], opts), buildProbeCandidates: (items, pickedItem, opts) => [pickedItem, ...veraPick.spares(items, pickedItem, opts)], probeFirst: async (list) => ${answers ? "list[0] || null" : "null"}, probeAhead() {} };`,
      sliceBetween(pluginSource, "  const veraTvList =", '  if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "desktop") veraNext.install();'),
      "({ veraNext })",
    ].join("\n"), ctx);
    api.veraNext.key = "#/player/cur";
    return { veraNext: api.veraNext, fetchedUrls, prefetched, warmed, ctx };
  }

  test("Play Next ignores restricted providers on ordinary shows, even with 18+ on", async () => {
    const addons = [{ transportUrl: "https://meta.test/manifest.json", manifest: {
      name: "Fixture", resources: ["stream"], types: ["series"], behaviorHints: { adult: true },
    } }];
    const metaItem = { type: "Ready", content: { id: "tt1", type: "series", name: "Fixture" } };
    for (const embedded of [false, true]) {
      const nextVideo = { id: "tt1:1:2" };
      if (embedded) nextVideo.streams = [{ url: "https://cdn.test/next.mkv", name: "1080p" }];
      const run = runVeraNext({ addons, target: "desktop", metaItem, nextVideo, instant: true });
      run.ctx.veraSearch = { allowAdult: () => true };
      assert.equal(await run.veraNext.prepare("#/player/cur"), true);
      assert.equal(run.veraNext.ready, null);
      assert.deepEqual(run.fetchedUrls, []);
      assert.deepEqual(run.warmed, []);
    }
  });

  test("Play Next rechecks opt-in after the torrent server finds peers", async () => {
    const addons = [{ transportUrl: "https://a.test/manifest.json", manifest: { name: "A", resources: ["stream"], types: ["series"] } }];
    const server = { settings: { type: "Ready" } };
    const metaItem = { type: "Ready", content: { type: "series", name: "Fixture", id: "tt1", adult: true } };
    const streams = [{ name: "1080p", infoHash: "a".repeat(40), fileIdx: 2 }];
    for (const keep of [true, false]) {
      const run = runVeraNext({ addons, server, metaItem, streams });
      let optedIn = true, asked = false;
      run.ctx.veraSearch = { allowAdult: () => optedIn };
      const fetch = run.ctx.fetch;
      run.ctx.fetch = async (url) => {
        if (url.endsWith("/create")) { asked = true; optedIn = keep; }
        return fetch(url);
      };
      await run.veraNext.prepare("#/player/cur");
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(asked);
      assert.equal(run.warmed.length, keep ? 1 : 0);
    }
  });

  test("the picked episode's first megabyte is fetched only where the page itself plays it", async () => {
    const addons = [{ transportUrl: "https://a.test/manifest.json", manifest: { name: "A", resources: ["stream"], types: ["series"] } }];
    const known = { type: "Ready", content: { id: "tt1", type: "series", name: "Fixture" } };
    const warmedOn = async (target, inTv, metaItem = known) => {
      const run = runVeraNext({ addons, target, inTv, instant: true, metaItem });
      assert.equal(await run.veraNext.prepare("#/player/cur"), true);
      assert.ok(run.veraNext.ready, `${target} picked it`);
      return run.warmed.map(([url, bytes]) => [url, bytes]);
    };
    assert.deepEqual(await warmedOn("desktop", false, null), [], "an unchecked title never warms a stream");
    assert.deepEqual(await warmedOn("mobile", true), [], "phone: ExoPlayer has no use for the page's cache");
    assert.deepEqual(await warmedOn("tv", true), [], "TV");
    assert.deepEqual(await warmedOn("desktop", false), [["https://a.test/stream/series/tt1%3A1%3A2.json#stream", 1 << 20]]);
  });

  test("nor is Stremio's own choice, when Vera has no pick or no link of its picks answers", async () => {
    const addons = [{ transportUrl: "https://a.test/manifest.json", manifest: { name: "A", resources: ["stream"], types: ["series"] } }];
    for (const without of [{ pickable: false }, { answers: false }]) {
      const fetchedOn = async (target, inTv) => {
        const run = runVeraNext({ addons, target, inTv, instant: true, ...without });
        assert.equal(await run.veraNext.prepare("#/player/cur"), true);
        assert.equal(run.veraNext.ready, null, `${target} picked nothing`);
        assert.equal(run.warmed.length, 0);
        return run.prefetched.map(([, next]) => next.id);
      };
      const what = JSON.stringify(without);
      assert.deepEqual(await fetchedOn("mobile", false), [], `phone, ${what}`);
      assert.deepEqual(await fetchedOn("mobile", true), [], `native TV, ${what}`);
      assert.deepEqual(await fetchedOn("tv", true), [], `TV, ${what}`);
      assert.deepEqual(await fetchedOn("desktop", false), ["tt1:1:2"], `Windows, ${what}`);
    }
  });

  test("filters hidden stream addons, preserves contentSettings position order even when lower-priority responds first, and skips /stremio/v1", async () => {
    const addons = [
      { transportUrl: "https://hidden.test/manifest.json", manifest: { name: "Hidden", resources: ["stream"], types: ["series"] } },
      { transportUrl: "https://second.test/manifest.json?k=2", manifest: { name: "Second", resources: ["stream"], types: ["series"] } },
      { transportUrl: "https://first.test/manifest.json?k=1", manifest: { name: "First", resources: ["stream"], types: ["series"] } },
      { transportUrl: "https://legacy.test/stremio/v1", manifest: { name: "Legacy", resources: ["stream"], types: ["series"] } },
    ];
    const contentSettings = {
      items: {
        "Streams|https://hidden.test/manifest.json": { hidden: true, position: 0 },
        "Streams|https://second.test/manifest.json?k=2": { hidden: false, position: 2 },
        "Streams|https://first.test/manifest.json?k=1": { hidden: false, position: 1 },
      },
    };
    const { veraNext, fetchedUrls, ctx } = runVeraNext({ addons, contentSettings });
    // Delay higher-priority first.test so second.test finishes first; first.test must still win the tie
    ctx.fetch = async (url) => {
      fetchedUrls.push(url);
      if (String(url).includes("first.test")) await new Promise((r) => setTimeout(r, 25));
      return { ok: true, json: async () => ({ streams: [{ name: "1080p", url: `${url}#stream` }] }) };
    };
    await veraNext.prepare("#/player/cur");
    assert.deepEqual(fetchedUrls, [
      "https://first.test/stream/series/tt1%3A1%3A2.json?k=1",
      "https://second.test/stream/series/tt1%3A1%3A2.json?k=2",
    ]);
    assert.ok(veraNext.ready.hash.includes(encodeURIComponent("https://first.test/manifest.json?k=1")), "position 1 wins tie even when responding slower");
  });

  test("a torrent is warmed on the streaming server only by a real info hash, never by a path an addon sends as one", async () => {
    const addons = [{ transportUrl: "https://a.test/manifest.json", manifest: { name: "A", resources: ["stream"], types: ["series"] } }];
    const server = { settings: { type: "Ready" } };
    const show = { type: "Ready", content: { type: "series", name: "Show", id: "tt1" } };
    const warmed = async (infoHash, metaItem = show) => {
      const { veraNext, fetchedUrls } = runVeraNext({ addons, server, metaItem, streams: [{ name: "1080p", infoHash }] });
      await veraNext.prepare("#/player/cur");
      return fetchedUrls.filter((u) => String(u).startsWith("http://127.0.0.1:11470"));
    };
    const hash = "ABCDEF0123456789abcdef0123456789abcdef01";
    assert.deepEqual(await warmed(hash, null), [], "an unknown title cannot authorize preload");
    assert.deepEqual(await warmed(hash, { type: "Ready", content: { ...show.content, adult: true } }), []);
    assert.deepEqual(await warmed(hash), [`http://127.0.0.1:11470/${hash.toLowerCase()}/create`]);
    for (const bad of ["../settings?", "abc", `${hash}/../settings`]) assert.deepEqual(await warmed(bad), [], bad);
  });

  test("prefetch.run honors embedded stream shadowing and yt_id: without querying external addons", async () => {
    const fetched = [];
    const addonServes = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  function addonServes(", "\n  const addonBase =")}\naddonServes`,
      { Array, String },
    );
    const metadataSource = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  const metadataSource = {", "\n  // Vera (P3-5):")}\nmetadataSource`,
      { URL, encodeURIComponent, Array, Object, String },
    );
    const prefetchSrc = sliceBetween(pluginSource, "  const prefetch =", "\n  // Vera (REV 124):");
    const addons = [{ transportUrl: "https://ext.test/manifest.json", manifest: { name: "Ext", resources: ["stream"], types: ["series"] } }];
    const player = {
      selected: { metaRequest: { base: "https://meta.test/manifest.json" } },
      metaItem: { type: "Ready", content: { videos: [{ id: "tt1:1:2", streams: [{ name: "Embedded", url: "https://emb.test/2.mp4" }] }] } },
    };
    const prefetch = vm.runInNewContext(`${prefetchSrc}\nprefetch`, {
      ...adultGlobals,
      __VERA_TARGET__: "desktop",
      settings: { preloadNext: true },
      upNext: {}, veraNext: { on: () => false },
      addonServes, metadataSource,
      core: () => ({ getState: async (k) => (k === "ctx" ? { profile: { addons } } : player) }),
      fetch: async (url) => { fetched.push(url); return { ok: true, json: async () => ({ streams: [] }) }; },
      AbortSignal: { timeout: () => undefined },
      Promise, Array, Object, String, Number, encodeURIComponent, log() {},
    });
    await prefetch.run({ type: "series", hints: { bingeGroup: "g1" } }, { id: "yt_id:xyz" });
    await prefetch.run({ type: "series", hints: { bingeGroup: "g1" } }, { id: "tt1:1:2" });
    assert.equal(fetched.length, 0, "prefetch.run never queries external addons for yt_id: or embedded streams");
  });

  test("episodes.fetchMeta falls through from a failing catch-all addon to the next ID-specific provider", async () => {
    const epBlock = sliceBetween(pluginSource, "  const episodes = {", "\n  // ---------------------------------------------------------------------------\n  // Device clock:");
    const addonServes = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  function addonServes(", "\n  const addonBase =")}\naddonServes`,
      { Array, String },
    );
    const metadataSource = vm.runInNewContext(
      `${sliceBetween(pluginSource, "  const metadataSource = {", "\n  // Vera (P3-5):")}\nmetadataSource`,
      { URL, encodeURIComponent, Array, Object, String },
    );
    const addons = [
      { transportUrl: "https://catchall.test/manifest.json", manifest: { resources: [{ name: "meta", types: ["series"] }] } },
      { transportUrl: "https://specific.test/manifest.json?k=1", manifest: { resources: [{ name: "meta", types: ["series"], idPrefixes: ["tmdb:"] }] } },
    ];
    const asked = [];
    const episodes = runSlice(`${epBlock}\nepisodes`, {
      EP_TTL: 6 * 3600 * 1000, addonServes, metadataSource,
      core: () => ({ getState: async () => ({ profile: { addons } }) }),
      fetch: async (url) => {
        asked.push(url);
        if (String(url).includes("catchall.test")) return { ok: false, status: 404 };
        return { ok: true, json: async () => ({ meta: { videos: [{ id: "tmdb:9:1:1", season: 1, episode: 1, released: "2025-01-01T00:00:00Z" }] } }) };
      },
      URL, encodeURIComponent, AbortSignal: { timeout: () => undefined },
      Map, Set, Array, Object, String, Number, Date, Promise, JSON,
    });
    const bases = await episodes.metaBases();
    const meta = await episodes.fetchMeta("tmdb:9", bases);
    assert.ok(meta && meta.videos.length === 1, "fell through to specific.test after catchall.test 404");
    assert.deepEqual(asked, [
      "https://catchall.test/meta/series/tmdb%3A9.json",
      "https://specific.test/meta/series/tmdb%3A9.json?k=1",
    ]);
  });

  test("uses embedded meta_streams with metaBase and bails without querying external addons when unplayable or hidden", async () => {
    const extAddon = [{ transportUrl: "https://ext.test/manifest.json", manifest: { name: "Ext", resources: ["stream"], types: ["series"] } }];

    const playable = runVeraNext({
      addons: extAddon,
      nextVideo: { id: "tt1:1:2", streams: [{ name: "1080p", url: "https://embedded.test/ep2.mp4" }] },
    });
    await playable.veraNext.prepare("#/player/cur");
    assert.equal(playable.fetchedUrls.length, 0);
    assert.ok(playable.veraNext.ready, "embedded stream picked");
    assert.ok(playable.veraNext.ready.hash.includes(encodeURIComponent("https://meta.test/manifest.json")));

    const hiddenEmbedded = runVeraNext({
      addons: extAddon,
      contentSettings: { items: { "Streams|https://meta.test/manifest.json": { hidden: true, position: 0 } } },
      nextVideo: { id: "tt1:1:2", streams: [{ name: "1080p", url: "https://embedded.test/ep2.mp4" }] },
    });
    assert.equal(await hiddenEmbedded.veraNext.prepare("#/player/cur"), true);
    assert.equal(hiddenEmbedded.fetchedUrls.length, 0);
    assert.equal(hiddenEmbedded.veraNext.ready, null);

    const unplayable = runVeraNext({
      addons: extAddon,
      nextVideo: { id: "tt1:1:2", streams: [{ name: "Web", externalUrl: "https://site.test/watch" }] },
    });
    assert.equal(await unplayable.veraNext.prepare("#/player/cur"), true);
    assert.equal(unplayable.fetchedUrls.length, 0);
    assert.equal(unplayable.prefetched.length, 0);

    const yt = runVeraNext({ addons: extAddon, nextVideo: { id: "yt_id:abc123" } });
    assert.equal(await yt.veraNext.prepare("#/player/cur"), true);
    assert.equal(yt.fetchedUrls.length, 0);
  });
});

describe("Wave A2: P5-6b library nextPage guard & calendarFill UTC", () => {
  test("viewerLibrary.filter only dispatches LoadNextPage when selectable.nextPage is truthy", async () => {
    const vlSrc = sliceBetween(pluginSource, "  const viewerLibrary = {", "\n  // Vera: a series' episode pictures");
    const dispatched = [];
    const vl = runSlice(`${vlSrc}\nviewerLibrary`, {
      Date, Set, Map, Array, Object, String, setTimeout: (fn) => fn(),
      viewers: { current: () => ({ id: "v1" }), list: () => ({ list: [{ id: "v1" }, { id: "v2" }] }) },
      viewerProgress: { seed() {}, apply: () => true },
      store: { get: () => ({}), set() {} },
    });
    vl.mine = () => false;
    vl.dismissed = () => false;
    vl.dispatchRaw = (a, m) => dispatched.push([a, m]);

    const hundred = Array.from({ length: 100 }, (_, i) => ({ _id: `tt${i}` }));
    vl.filter("library", { catalog: hundred.slice(), selectable: { nextPage: null } });
    assert.equal(dispatched.length, 0, "null nextPage does not trigger LoadNextPage");

    vl.filter("library", { catalog: hundred.slice(), selectable: { nextPage: {} } });
    assert.equal(dispatched.length, 1, "truthy nextPage triggers LoadNextPage");
  });

  test("calendarFill.ensure uses UTC date getters (getUTCFullYear / getUTCMonth / getUTCDate)", () => {
    const calSrc = sliceBetween(pluginSource, "  const calendarFill = {", "\n  const endsAt = {");
    assert.ok(calSrc.includes("d.getUTCFullYear() !== sel.year || d.getUTCMonth() + 1 !== sel.month"));
    assert.ok(calSrc.includes("cells.get(d.getUTCDate())"));
    assert.equal(calSrc.includes("d.getFullYear()"), false);
    assert.equal(calSrc.includes("d.getDate()"), false);
  });
});

describe("Wave A2: P6-2 pruneCache(0), byte cap, and StorageWriteError eviction", () => {
  test("pruneCache(0) drops all dxbi.meta.* entries; byte cap evicts oversized entries under 900 keys", () => {
    const cacheSrc = sliceBetween(pluginSource, "  const META_TTL =", "\n  // The AniList entry");
    const storage = makeStorage({
      "dxbi.meta.a": JSON.stringify({ t: Date.now() - 3000, m: { n: "a" } }),
      "dxbi.meta.b": JSON.stringify({ t: Date.now() - 2000, m: { n: "b" } }),
      "dxbi.meta.c": JSON.stringify({ t: Date.now() - 1000, m: { n: "c" } }),
      profile: JSON.stringify({ auth: { key: "keep" } }),
    });
    const win = {};
    const { pruneCache } = vm.runInNewContext(`${cacheSrc}\n({ pruneCache })`, {
      localStorage: storage, window: win, Date, Map, Object, JSON, Math, String, Number,
    });
    pruneCache(0);
    assert.equal(storage.getItem("dxbi.meta.a"), null);
    assert.equal(storage.getItem("dxbi.meta.b"), null);
    assert.equal(storage.getItem("dxbi.meta.c"), null);
    assert.ok(storage.getItem("profile"), "Core profile key untouched");

    const big = "x".repeat(500_000);
    storage.setItem("dxbi.meta.1", JSON.stringify({ t: Date.now() - 4000, m: big }));
    storage.setItem("dxbi.meta.2", JSON.stringify({ t: Date.now() - 3000, m: big }));
    storage.setItem("dxbi.meta.3", JSON.stringify({ t: Date.now() - 2000, m: big }));
    storage.setItem("dxbi.meta.4", JSON.stringify({ t: Date.now() - 1000, m: big }));
    pruneCache(900);
    assert.equal(storage.getItem("dxbi.meta.1"), null, "oldest big entry evicted by byte cap");
    assert.equal(storage.getItem("dxbi.meta.2"), null);
    assert.equal(storage.getItem("dxbi.meta.3"), null);
    assert.ok(storage.getItem("dxbi.meta.4"), "newest entry fitting under byte cap retained");
  });

  test("Core StorageWriteError (code 8) evicts Vera caches + trims vera.forYouTmdb without touching Core keys", () => {
    const cacheSrc = sliceBetween(pluginSource, "  const META_TTL =", "\n  // The AniList entry");
    const trimSrc = sliceBetween(readFileSync(join(repoRoot, "vera/reco/for-you.js"), "utf8"), "    trimTmdbCache() {", "\n    // (REV 136) Home's rows");
    const storage = makeStorage({
      "dxbi.meta.1": JSON.stringify({ t: Date.now(), m: {} }),
      "dxbi.eps.1": JSON.stringify({ t: 100, e: {} }),
      "dxbi.eps.2": JSON.stringify({ t: 200, e: {} }),
      "dxbi.age:1": JSON.stringify({ t: 100, a: 12 }),
      "dxbi.age:2": JSON.stringify({ t: 200, a: 12 }),
      "dxbi.afl.1": JSON.stringify({ t: 100, v: [] }),
      "dxbi.afl.2": JSON.stringify({ t: 200, v: [] }),
      "vera.forYouTmdb": JSON.stringify({ v: 4, ids: { a: 1, b: 2 }, imdb: { x: "tt1", y: "tt2" }, recs: { r1: { at: 1 }, r2: { at: 2 } }, disc: { d1: { at: 1 } } }),
      profile: '{"auth":{}}',
      library_recent: '{"uid":"u1","items":{}}',
      library: '{"uid":"u1","items":{}}',
      content_settings: '{"uid":"u1","items":{}}',
      "dxbi.viewers": '[{"id":"v1"}]',
    });
    const veraSearch = vm.runInNewContext(`({ ${trimSrc} })`, { localStorage: storage, JSON, Object, Math });
    const win = {};
    vm.runInNewContext(cacheSrc, {
      localStorage: storage, window: win, veraSearch, Date, Map, Object, JSON, Math, String, Number,
    });
    assert.equal(win.__veraCoreEvents.length, 1);
    win.__veraCoreEvents[0]({ event: "Error", args: { error: { code: 8, message: "StorageWriteError" } } });

    assert.equal(storage.getItem("dxbi.meta.1"), null);
    assert.equal(storage.getItem("dxbi.eps.1"), null);
    assert.ok(storage.getItem("dxbi.eps.2"), "newer eps entry kept");
    assert.equal(storage.getItem("dxbi.age:1"), null);
    assert.ok(storage.getItem("dxbi.age:2"));
    assert.equal(storage.getItem("dxbi.afl.1"), null);
    assert.ok(storage.getItem("dxbi.afl.2"));

    const tmdb = JSON.parse(storage.getItem("vera.forYouTmdb"));
    assert.deepEqual(tmdb.disc, {});
    assert.deepEqual(Object.keys(tmdb.recs), ["r2"]);
    assert.equal(Object.keys(tmdb.ids).length, 1);

    for (const coreKey of ["profile", "library_recent", "library", "content_settings", "dxbi.viewers"]) {
      assert.ok(storage.getItem(coreKey), `protected key preserved: ${coreKey}`);
    }
    assert.match(pluginSource, /const idx = window\.__veraCoreEvents\.indexOf\(onStorageError\);\s*if \(idx >= 0\) window\.__veraCoreEvents\.splice\(idx, 1\);/, "destroy() removes quota listener");
  });
});
