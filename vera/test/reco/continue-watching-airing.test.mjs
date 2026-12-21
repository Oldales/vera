import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import vm from "node:vm";

import { moduleScript } from "../../module-script.mjs";

const watchSrc = moduleScript(["vera/reco/watch.js"]);

function packWatched(anchorId, length, watchedIndices) {
  const bytes = new Uint8Array(Math.ceil(length / 8));
  for (const idx of watchedIndices) {
    bytes[idx >> 3] |= 1 << (idx & 7);
  }
  const packed = zlib.deflateSync(Buffer.from(bytes)).toString("base64");
  return `${anchorId}:${length}:${packed}`;
}

function makeHarness(options = {}) {
  const ls = new Map();
  const storeMap = new Map();
  const logs = [];
  const filled = [];
  let viewerId = options.viewerId || "v1";
  let rawItems = options.rawItems || new Map();

  const ctx = {
    Math, Number, String, Boolean, Array, Object, Date, Map, Set, JSON, Error, RegExp, Uint8Array, Promise,
    isFinite, parseInt, parseFloat,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => { ls.set(k, String(v)); },
      removeItem: (k) => { ls.delete(k); },
    },
    store: {
      get: (k, d) => (storeMap.has(k) ? storeMap.get(k) : d),
      set: (k, v) => { storeMap.set(k, v); },
    },
    viewers: { current: () => ({ id: viewerId, stremioId: "" }) },
    viewerLibrary: {
      on: () => !!options.multiViewer,
      shared: (id) => !!(options.sharedIds && options.sharedIds.has(id)),
      mine: () => true,
      raw: () => rawItems,
      refresh: () => { filled.push("refresh"); },
    },
    viewerProgress: {
      get: (id) => (options.viewerProgress && options.viewerProgress.get(id)) || null,
      finished: (r) => !!(r && r.done),
    },
    veraSearch: {
      metaItem: async (_t, id) => {
        filled.push(id);
        return options.metaById ? options.metaById.get(id) || null : null;
      },
      metaAddons: async () => [],
    },
    cloudSync: { account: () => "acct1", deviceId: () => "dev1" },
    log: (...args) => { logs.push(args); },
  };
  vm.createContext(ctx);
  vm.runInContext(watchSrc + "\n;globalThis.__veraWatch = veraWatch;", ctx);
  return {
    w: ctx.__veraWatch,
    ls,
    logs,
    filled,
    setRawItems: (m) => { rawItems = m; ctx.__veraWatch.library = null; },
    setViewer: (v) => { viewerId = v; ctx.__veraWatch.library = null; },
  };
}

test("cwSpecDecision matches Lean ContinueWatchingSpec theorems across core scenarios", () => {
  const { w } = makeHarness();

  const plain = (o) => JSON.parse(JSON.stringify(o));

  // Active watch always kept
  assert.deepEqual(
    plain(w.cwSpecDecision({ isSeries: true, activelyWatching: true, hasNewNotif: true, everWatched: false, episodesKnown: true, episodes: [] })),
    { keep: true, decision: "keepActive" },
  );

  // Non-series always kept
  assert.deepEqual(
    plain(w.cwSpecDecision({ isSeries: false, activelyWatching: false, hasNewNotif: true, everWatched: false, episodesKnown: true, episodes: [] })),
    { keep: true, decision: "keepNonSeries" },
  );

  // No notification always kept
  assert.deepEqual(
    plain(w.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: false, everWatched: false, episodesKnown: true, episodes: [] })),
    { keep: true, decision: "keepNoNotif" },
  );

  // Never watched with notification -> dropped immediately
  assert.deepEqual(
    plain(w.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: false, episodesKnown: false, episodes: [] })),
    { keep: false, decision: "dropNeverWatched" },
  );

  // Watched before, metadata not yet cached -> kept provisionally
  assert.deepEqual(
    plain(w.cwSpecDecision({ isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: false, episodes: [] })),
    { keep: true, decision: "keepPendingMeta" },
  );

  // Caught up on S1 E1..E8, S1 E9 & E10 drop -> keepCaughtUpSeason
  const caughtUp = w.cwSpecDecision({
    isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true,
    episodes: [
      { season: 1, episode: 1, aired: true, watched: true, isNew: false },
      { season: 1, episode: 8, aired: true, watched: true, isNew: false },
      { season: 1, episode: 9, aired: true, watched: false, isNew: true },
      { season: 1, episode: 10, aired: true, watched: false, isNew: true },
    ],
  });
  assert.equal(caughtUp.keep, true);
  assert.equal(caughtUp.decision, "keepCaughtUpSeason");

  // Watched S1 E1..E2, skipped E3..E8, now S1 E9 drops -> dropBehindInSeason
  const behind = w.cwSpecDecision({
    isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true,
    episodes: [
      { season: 1, episode: 1, aired: true, watched: true, isNew: false },
      { season: 1, episode: 2, aired: true, watched: true, isNew: false },
      { season: 1, episode: 3, aired: true, watched: false, isNew: false },
      { season: 1, episode: 9, aired: true, watched: false, isNew: true },
    ],
  });
  assert.equal(behind.keep, false);
  assert.equal(behind.decision, "dropBehindInSeason");

  // Watched all S1 (specials S0 unwatched), S2 E1 drops -> keepNewSeasonPrevWatched
  const newSeason = w.cwSpecDecision({
    isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true,
    episodes: [
      { season: 0, episode: 1, aired: true, watched: false, isNew: false },
      { season: 1, episode: 1, aired: true, watched: true, isNew: false },
      { season: 1, episode: 2, aired: true, watched: true, isNew: false },
      { season: 2, episode: 1, aired: true, watched: false, isNew: true },
    ],
  });
  assert.equal(newSeason.keep, true);
  assert.equal(newSeason.decision, "keepNewSeasonPrevWatched");

  // S1 incomplete, S2 E1 drops -> dropPrevSeasonIncomplete
  const incompletePrev = w.cwSpecDecision({
    isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true,
    episodes: [
      { season: 1, episode: 1, aired: true, watched: true, isNew: false },
      { season: 1, episode: 2, aired: true, watched: false, isNew: false },
      { season: 2, episode: 1, aired: true, watched: false, isNew: true },
    ],
  });
  assert.equal(incompletePrev.keep, false);
  assert.equal(incompletePrev.decision, "dropPrevSeasonIncomplete");

  // S1 E1 premiere (no earlier episode and no previous season) -> dropPremiereUnwatched
  const premiere = w.cwSpecDecision({
    isSeries: true, activelyWatching: false, hasNewNotif: true, everWatched: true, episodesKnown: true,
    episodes: [
      { season: 1, episode: 1, aired: true, watched: false, isNew: true },
    ],
  });
  assert.equal(premiere.keep, false);
  assert.equal(premiere.decision, "dropPremiereUnwatched");
});

test("veraWatch.fix filters continue_watching_preview end-to-end with real Stremio bitfields & notifications", () => {
  const now = Date.parse("2026-12-05T06:00:00Z");
  const day = 86400_000;
  const iso = (ms) => new Date(ms).toISOString();

  // 1. Firefly Wedding: added to Library (lastWatched = now - 5d), NEVER watched, S1 E9 aired yesterday -> DROPPED
  const neverWatched = {
    _id: "tt1001", type: "series", name: "Firefly Wedding",
    state: { lastWatched: iso(now - 5 * day), timeOffset: 0, duration: 0, timesWatched: 0, overallTimeWatched: 0, watched: null },
  };

  // 2. Caught-up weekly show: watched S1 E1..E8, S1 E9 aired yesterday -> KEPT
  const caughtUp = {
    _id: "tt1002", type: "series", name: "Weekly Show",
    state: {
      lastWatched: iso(now - 5 * day), timeOffset: 0, duration: 1400_000, timesWatched: 8, overallTimeWatched: 8 * 1400_000,
      watched: packWatched("tt1002:1:8", 8, [0, 1, 2, 3, 4, 5, 6, 7]),
    },
  };

  // 3. Dropped show: watched S1 E1..E2, dismissed (timeOffset = 0), E3..E8 unwatched, E9 aired yesterday -> DROPPED
  const droppedShow = {
    _id: "tt1003", type: "series", name: "Dropped Show",
    state: {
      lastWatched: iso(now - 5 * day), timeOffset: 0, duration: 1400_000, timesWatched: 2, overallTimeWatched: 2 * 1400_000,
      watched: packWatched("tt1003:1:2", 2, [0, 1]),
    },
  };

  // 4. Finished S1, S2 E1 aired yesterday -> KEPT
  const newSeasonShow = {
    _id: "tt1004", type: "series", name: "Returning Show",
    state: {
      lastWatched: iso(now - 30 * day), timeOffset: 0, duration: 2400_000, timesWatched: 2, overallTimeWatched: 2 * 2400_000,
      watched: packWatched("tt1004:1:2", 2, [0, 1]),
    },
  };

  // 5. Actively mid-watch on S1 E2 (timeOffset = 120000), S1 E9 also aired -> KEPT (keepActive)
  const midWatch = {
    _id: "tt1005", type: "series", name: "Mid Watch",
    state: {
      lastWatched: iso(now - 2 * day), timeOffset: 120_000, duration: 1400_000, timesWatched: 1, overallTimeWatched: 1520_000,
      watched: packWatched("tt1005:1:1", 1, [0]),
    },
  };

  // 6. Binging: finished E1 while E2 already out -> Stremio set timeOffset = 1 sentinel -> KEPT (keepActive)
  const bingeNext = {
    _id: "tt1006", type: "series", name: "Binge Show",
    state: {
      lastWatched: iso(now - 1 * day), timeOffset: 1, duration: 1400_000, timesWatched: 1, overallTimeWatched: 1400_000,
      watched: packWatched("tt1006:1:1", 1, [0]),
    },
  };

  const rawItems = new Map([neverWatched, caughtUp, droppedShow, newSeasonShow, midWatch, bingeNext].map((x) => [x._id, x]));
  const { w, logs } = makeHarness({ rawItems });

  // Seed episode lists via veraWatch.learn
  const mkEps = (id, count) => Array.from({ length: count }, (_, idx) => ({
    id: `${id}:1:${idx + 1}`, season: 1, episode: idx + 1,
    released: iso(now - (count - idx) * day + (idx === count - 1 ? 0 : -7 * day)),
  }));
  w.learn({ id: "tt1002", type: "series", videos: mkEps("tt1002", 9) }, now);
  w.learn({ id: "tt1003", type: "series", videos: mkEps("tt1003", 9) }, now);
  w.learn({
    id: "tt1004", type: "series",
    videos: [
      { id: "tt1004:0:1", season: 0, episode: 1, released: iso(now - 90 * day) }, // unwatched special ignored
      { id: "tt1004:1:1", season: 1, episode: 1, released: iso(now - 60 * day) },
      { id: "tt1004:1:2", season: 1, episode: 2, released: iso(now - 53 * day) },
      { id: "tt1004:2:1", season: 2, episode: 1, released: iso(now - 1 * day) },
    ],
  }, now);

  // Feed ctx notifications just like core.getState("ctx")
  w.fix("ctx", {
    notifications: {
      items: {
        tt1001: [{ video_id: "tt1001:1:9" }],
        tt1002: [{ video_id: "tt1002:1:9" }],
        tt1003: [{ video_id: "tt1003:1:9" }],
        tt1004: [{ video_id: "tt1004:2:1" }],
        tt1005: [{ video_id: "tt1005:1:9" }],
        tt1006: [{ video_id: "tt1006:1:9" }],
      },
    },
  });

  const state = {
    items: [
      { _id: "tt1001", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1002", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1003", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1004", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1005", type: "series", progress: 8.5, notifications: 1 },
      { _id: "tt1006", type: "series", progress: 0.0001, notifications: 1 },
    ],
  };

  // Run filter with fixed timestamp
  w.filterContinue("continue_watching_preview", state, now);

  assert.deepEqual(
    Array.from(state.items, (x) => x._id),
    ["tt1002", "tt1004", "tt1005", "tt1006"],
    "only caught-up, new-season-after-prev-watched, and actively-watching shows stay in Continue Watching",
  );

  // Structured decision log emitted once, with no titles or URLs
  const cwLogs = logs.filter((a) => a[0] === "[vera:cw]");
  assert.equal(cwLogs.length, 1);
  assert.equal(cwLogs[0][1].dropped, 2);
  assert.equal(cwLogs[0][1].kept, 4);
  const serialized = JSON.stringify(cwLogs[0]);
  assert.doesNotMatch(serialized, /Firefly Wedding|Dropped Show|http/i);

  // Repeated identical read does not spam logs
  w.filterContinue("continue_watching_preview", {
    items: [
      { _id: "tt1001", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1002", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1003", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1004", type: "series", progress: 0, notifications: 1 },
      { _id: "tt1005", type: "series", progress: 8.5, notifications: 1 },
      { _id: "tt1006", type: "series", progress: 0.0001, notifications: 1 },
    ],
  }, now);
  assert.equal(logs.filter((a) => a[0] === "[vera:cw]").length, 1, "identical evaluation is deduplicated");
});

test("whole-series Mark as watched on S1 keeps show when S2 E1 airs later", () => {
  const now = Date.parse("2026-12-05T06:00:00Z");
  const day = 86400_000;
  const iso = (ms) => new Date(ms).toISOString();

  const item = {
    _id: "tt2001", type: "series", name: "Marked Show",
    state: { lastWatched: iso(now - 20 * day), timeOffset: 0, duration: 0, timesWatched: 1, overallTimeWatched: 0, watched: null },
  };
  const { w } = makeHarness({ rawItems: new Map([["tt2001", item]]) });
  w.learn({
    id: "tt2001", type: "series",
    videos: [
      { id: "tt2001:1:1", season: 1, episode: 1, released: iso(now - 60 * day) },
      { id: "tt2001:1:2", season: 1, episode: 2, released: iso(now - 53 * day) },
      { id: "tt2001:2:1", season: 2, episode: 1, released: iso(now - 1 * day) },
    ],
  }, now);
  w.mark("tt2001", true, item, now - 20 * day);
  w.library = null;

  const res = w.continueEval({ _id: "tt2001", type: "series", progress: 0, notifications: 1 }, now);
  assert.equal(res.keep, true);
  assert.equal(res.decision, "keepNewSeasonPrevWatched");
});

test("randomized parity check: 500 synthetic series obey Lean ContinueWatchingSpec invariants", () => {
  const { w } = makeHarness();
  let seed = 0x5eed1234;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };

  for (let i = 0; i < 500; i++) {
    const isSeries = rand() > 0.1;
    const activelyWatching = rand() > 0.75;
    const hasNewNotif = rand() > 0.2;
    const everWatched = rand() > 0.25;
    const episodesKnown = rand() > 0.15;
    const episodes = [];
    const seasons = 1 + Math.floor(rand() * 3);
    for (let s = 0; s <= seasons; s++) {
      const eps = 1 + Math.floor(rand() * 5);
      for (let e = 1; e <= eps; e++) {
        episodes.push({
          season: s,
          episode: e,
          aired: rand() > 0.2,
          watched: rand() > 0.4,
          isNew: rand() > 0.7,
        });
      }
    }
    const input = { isSeries, activelyWatching, hasNewNotif, everWatched, episodesKnown, episodes };
    const r = w.cwSpecDecision(input);
    if (activelyWatching) assert.equal(r.keep, true);
    if (!isSeries) assert.equal(r.keep, true);
    if (!hasNewNotif) assert.equal(r.keep, true);
    if (isSeries && !activelyWatching && hasNewNotif && !everWatched) {
      assert.equal(r.keep, false);
      assert.equal(r.decision, "dropNeverWatched");
    }
    // Special-prepend invariance
    const withSp = w.cwSpecDecision({
      ...input,
      episodes: [{ season: 0, episode: 99, aired: true, watched: false, isNew: true }, ...episodes],
    });
    assert.equal(withSp.decision, r.decision);
    assert.equal(withSp.keep, r.keep);
    // Unaired-prepend invariance
    const withUnaired = w.cwSpecDecision({
      ...input,
      episodes: [{ season: 1, episode: 1, aired: false, watched: false, isNew: true }, ...episodes],
    });
    assert.equal(withUnaired.decision, r.decision);
    assert.equal(withUnaired.keep, r.keep);
  }
});
