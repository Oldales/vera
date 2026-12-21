import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runWithApiKeys, repoRoot } from "../repo.mjs";
import { AI_MODULES, moduleScript } from "../../module-script.mjs";

// 1:1 checks of vera/proofs/RecommendationSpec.lean against the shipped plugin (vera/reco/*, vera/search/index.js,
// vera/ai/* as synced into dxbi.plugin.js): library classification (saved watchlist even when Stremio Core's
// AddToLibrary stamps lastWatched), Home signal polarity, exclusions, two-timescale mass, ordering passes, the
// calibration floor and the [vera:rec] decision log.

const DAY = 86400000;
const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8");
const leanSpec = readFileSync(join(repoRoot, "vera/proofs/RecommendationSpec.lean"), "utf8");

// A small deterministic PRNG (mulberry32) so failures replay
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// TMDB as Search's client answers it: each library title's id and genres, and its recommendations in order
function tmdbFixture(TMDB, discover = []) {
  return async (path) => {
    let m;
    if ((m = path.match(/^find\/(tt\d+)$/))) {
      const x = TMDB[m[1]];
      return {
        movie_results: x && x.kind === "movie" ? [{ id: x.id, genre_ids: x.g, original_language: x.lang || "en" }] : [],
        tv_results: x && x.kind === "tv" ? [{ id: x.id, genre_ids: x.g, original_language: x.lang || "en" }] : [],
      };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/recommendations$/))) {
      const x = Object.values(TMDB).find((y) => y.id === Number(m[2]) && y.kind === m[1]);
      return { results: (x ? x.recs : []).map(([id, name, g]) => ({ id, title: name, name, genre_ids: g || [18], release_date: "2020-01-01", first_air_date: "2020-01-01", poster_path: `/p${id}.jpg` })) };
    }
    if ((m = path.match(/^(movie|tv)\/(\d+)\/external_ids$/))) return { imdb_id: `tt${m[2]}` };
    if ((m = path.match(/^(movie|tv)\/(\d+)$/))) return { keywords: { keywords: [], results: [] } };
    if (/^discover\/(movie|tv)$/.test(path)) return { results: discover };
    throw new Error("unexpected " + path);
  };
}

function plugin({ aiKey = "", history = [], tmdb = {}, discover = [], mem = null, signals = null, viewer = { id: "a" }, withLog = true, clock = null } = {}) {
  const storage = new Map();
  const storeData = {};
  const logs = [];
  if (mem) storage.set("vera.forYouTmdb", JSON.stringify(mem));
  if (signals) storage.set("vera.forYouSignals", JSON.stringify({ v: 1, byViewer: { [viewer.id]: signals } }));
  // (a clock the test moves: { t }. Date.now() and new Date() read it)
  const FakeDate = clock ? class extends Date {
    constructor(...a) { if (a.length) super(...a); else super(clock.t); }
    static now() { return clock.t; }
  } : Date;
  const ctx = {
    URL, Date: FakeDate, Math, JSON, Promise, Number, Set, Map, Array, Object, String, RegExp, Symbol, AbortSignal, setTimeout, clearTimeout,
    log: (...a) => logs.push(a),
    settings: { tmdbKey: "k", veraOpenRouterKey: aiKey, watchStats: false },
    stats: { device: () => "dev1" },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
    store: { data: storeData, get: (k, d) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : d), set: (k, v) => { storeData[k] = v; } },
    viewers: { key: (k) => `${viewer.id}:${k}`, current: () => viewer },
    forYou: { history: () => history },
    fetch: async () => { throw new Error("unexpected fetch"); },
  };
  if (!withLog) delete ctx.log;
  const a = source.indexOf("  const veraWatch = {"), b = source.indexOf("\n  const api = {", a);
  assert.ok(a >= 0 && b > a);
  const { veraWatch, veraSearch, veraAi, reco } = runWithApiKeys(source.slice(a, b) + "\n({ veraWatch, veraSearch, veraAi, reco: { taste: veraTaste, signals: veraSignals, recs: veraRecs, tags: veraTags, billboard: veraBillboardPool, moreLike: veraMoreLike, moods: veraMood } })", ctx);
  veraSearch.get = tmdbFixture(tmdb, discover);
  reco.tags.warm = () => {};
  reco.tags.fetchTitleTags = async () => null;
  let captured = null;
  reco.recs.forYouRerank = async (byType, dropped, hiddenNames, extra) => {
    // (the AI reranker's input as it is at the call: each kind's list and fresh TMDB ids)
    const input = {};
    for (const [k, b] of Object.entries(byType)) input[k] = { list: b.list.map((r) => r[0]), fresh: (b.fresh || []).map((r) => r[0]) };
    captured = { byType, dropped, hiddenNames, extra, input };
    return false;
  };
  return { p: veraSearch, reco, watch: veraWatch, ai: veraAi, logs, storage, storeData, rerank: () => captured };
}

// ---------------------------------------------------------------------------------------------------------------
// Lean mirrors (written from RecommendationSpec.lean, independent of the implementation)
// ---------------------------------------------------------------------------------------------------------------
// isPrefixRoot, written from RecommendationSpec.lean: a row stem of 3+ words (no small word in its first two) whose first
// two words another, different such stem of the row or watched starts with
function leanPrefixRoots(row, all, small) {
  const ok = (s) => { const w = s.split(" "); return w.length >= 3 && !small.has(w[0]) && !small.has(w[1]); };
  const two = (s) => s.split(" ").slice(0, 2).join(" ");
  const out = new Set();
  for (const r of row) if (ok(r) && all.some((s) => ok(s) && s !== r && two(s) === two(r))) out.add(two(r));
  return out;
}

test("tasteFranchiseRoots matches isRoot on 400 random rows and watch histories (franchiseKey_shared_first_two)", () => {
  const { reco } = plugin();
  const taste = reco.taste;
  const r = rng(167);
  const words = ["one", "piece", "film", "red", "gold", "dragon", "ball", "lord", "of", "the", "star", "how", "to"];
  const stem = () => Array.from({ length: 1 + Math.floor(r() * 4) }, () => words[Math.floor(r() * words.length)]).join(" ");
  for (let n = 0; n < 400; n++) {
    const row = Array.from({ length: Math.floor(r() * 8) }, stem), watched = Array.from({ length: Math.floor(r() * 5) }, stem);
    const all = [...row, ...watched];
    const want = new Set([...all.filter((s) => s.includes(" ")), ...leanPrefixRoots(row, all, taste.TASTE_FRANCHISE_SMALL_WORDS)]);
    assert.deepEqual([...taste.tasteFranchiseRoots(all, row)].sort(), [...want].sort(), `run ${n}`);
  }
});

const lean = {
  // activelyDismissedAt: dismissed, and no qualifying (>= 5 s) visit over a minute after it
  signalActivelyDismissed: (s) => s.dismissedAt > 0 && !((s.qualifyingDwellAtMs || 0) > s.dismissedAt + 60000),
  // noteDwell / mergeSignals
  noteDwell: (s, now, ms) => {
    const own = Math.min(ms, 1800000);
    return { ...s, opens: s.opens + 1, dwellMs: Math.max(s.dwellMs, own), openAtMs: now, qualifyingDwellAtMs: own >= 5000 ? now : s.qualifyingDwellAtMs };
  },
  mergeSignals: (a, b) => ({
    seen: a.seen + b.seen, opens: a.opens + b.opens, dwellMs: Math.max(a.dwellMs, b.dwellMs), openAtMs: Math.max(a.openAtMs, b.openAtMs),
    qualifyingDwellAtMs: Math.max(a.qualifyingDwellAtMs, b.qualifyingDwellAtMs), dismissedAt: Math.max(a.dismissedAt, b.dismissedAt),
  }),
  classifySignal(s) {
    if (this.signalActivelyDismissed(s)) return "dismissed";
    if (s.dwellMs >= 5000) return "interested";
    if ((s.opens === 0 && s.seen >= 4) || (s.opens >= 1 && s.dwellMs < 2500)) return "passedOver";
    return "neutral";
  },
  signalAdjMilli(s) {
    if (this.signalActivelyDismissed(s)) return -500;
    if (s.dwellMs >= 5000) return 80;
    if (s.opens >= 1 && s.dwellMs < 2500) return -100;
    if (s.opens === 0 && s.seen >= 5) return -240;
    if (s.opens === 0 && s.seen === 4) return -160;
    if (s.opens === 0 && s.seen === 3) return -80;
    return 0;
  },
  hasWatchActivity: (x) => x.engagedMilli > 0 || x.timesWatched > 0 || x.overallTimeMs > 0 || x.timeOffsetMs >= 1000 || x.hasWatchedBits || x.flaggedWatched,
};

test("the Lean spec file names every theorem these checks mirror (and has no sorry)", () => {
  const names = [
    "saved_with_core_lastWatched_still_watchlist", "dismissed_never_positive_seed", "dropped_never_positive_seed",
    "classified_dropped_iff", "temp_without_activity_not_watched_history", "fallback_usable_not_dismissed_dropped_unmarked",
    "dropped_zero_usable_weight", "dismissed_zero_usable_weight",
    "library_dismissed_implies_signal_dismissed", "title_dismissed_implies_signal_dismissed", "no_signal_not_dismissed",
    "core_add_to_library_never_clears_dismissal", "watched_after_dismiss_not_dismissed", "qualifying_dwell_clears_dismissal",
    "finished_or_caughtUp_not_dismissed",
    "short_revisit_never_clears_dismissal", "revisit_within_minute_never_clears_dismissal",
    "qualifying_revisit_after_minute_clears", "merge_without_qualifying_dwell_stays_dismissed",
    "merge_qualifying_dwell_monotone", "dismissal_boundary_exact_minute", "dismissal_boundary_past_minute",
    "legacy_record_stays_dismissed", "undismissed_long_dwell_interested", "dismissed_signal_never_interested",
    "signalAdj_bounded", "in_library_never_recommended", "hidden_never_recommended", "dismissed_never_recommended",
    "adult_never_recommended", "future_release_never_recommended", "undated_base_eligible", "fresh_implies_base_eligible",
    "fresh_needs_date", "saved_marked_bulk_zero_short", "gate_closed_returns_long", "zero_short_returns_long",
    "two_timescale_conserves_mass", "two_timescale_total_is_long", "demoteCrossRow_length", "demoteCrossRow_mem",
    "demoteCrossRow_partition", "demoteCrossRow_nothing_claimed_id", "demoteCrossRow_empty_claimed_id",
    "spaceStems_length", "pickStep_avoids_collision", "relFloor_nonneg", "calibrate_strictly_monotone", "calibrate_tie_equal",
    "capStems_sublist", "capStems_keeps_unstemmed", "capStems_count_le", "capStemsGo_keeps_room", "franchiseCap_watched_one",
    "franchiseCap_le_two",
    // RecSys v3 (Sections 8–12)
    "clusterFitMax_nil", "clusterFitMax_ge_mem", "clusterFitMax_append_ge_left", "clusterFitMax_le_bound",
    "negativeContrast_zero_neg", "negativeContrast_bounds", "negativeContrast_antitone_neg", "negativeContrast_monotone_pos",
    "decayedImpression_zero_if_opened", "decayedImpression_bounds", "decayedImpression_decays_with_age",
    "explicit_disjoint", "explicit_newer_dislike_overrides_like", "explicit_newer_like_overrides_dislike",
    "explicit_clear_overrides_like", "explicit_clear_overrides_dislike", "explicit_choose_again",
    "explicit_undo_like", "explicit_undo_dislike", "ignored_rating_cap",
    "anchoredCal_le_maxRaw", "anchoredCal_monotone_raw", "anchoredCal_bounds",
    "insertExplore_preserves_topK", "insertExplore_length",
    "seriesRewatch_single_pass_false", "seriesRewatch_single_episode_false", "seriesRewatch_low_time_false",
  ];
  for (const name of names) assert.ok(leanSpec.includes(`theorem ${name}`), name);
  // (and the header names only proved theorems: every bracketed name in it is one of them)
  const header = leanSpec.slice(0, leanSpec.indexOf("-/"));
  const claimed = [...header.matchAll(/`([a-zA-Z_]+)`/g)].map((m) => m[1]).filter((n) => /_/.test(n) && !/^(vera|minShortMass)/.test(n));
  for (const n of claimed) assert.ok(leanSpec.includes(`theorem ${n}`), `header claims ${n}`);
  for (const n of names) assert.ok(header.includes(`\`${n}\``), `header lists ${n}`);
  assert.ok(!/\bsorry\b/.test(leanSpec));
});

test("hasWatchActivity / saved watchlist: Core's AddToLibrary lastWatched never makes a saved title 'watched' (saved_with_core_lastWatched_still_watchlist)", () => {
  const { p, reco } = plugin();
  const r = rng(7);
  const marks = new Map();
  for (let n = 0; n < 500; n++) {
    const x = {
      engagedMilli: r() < 0.3 ? Math.floor(r() * 1000) : 0,
      timesWatched: r() < 0.2 ? 1 + Math.floor(r() * 3) : 0,
      overallTimeMs: r() < 0.25 ? Math.floor(r() * 9e6) : 0,
      timeOffsetMs: r() < 0.25 ? Math.floor(r() * 3000) : 0,
      hasWatchedBits: r() < 0.1,
      flaggedWatched: r() < 0.1,
      removed: r() < 0.15,
      temp: r() < 0.15,
    };
    const item = {
      _id: `tt${n + 1}`, type: "movie", name: "T", removed: x.removed, temp: x.temp,
      state: { lastWatched: new Date().toISOString(), timesWatched: x.timesWatched, overallTimeWatched: x.overallTimeMs, timeOffset: x.timeOffsetMs, watched: x.hasWatchedBits ? "bits" : undefined, flaggedWatched: x.flaggedWatched ? 1 : 0, duration: 0 },
    };
    const e = x.engagedMilli / 1000;
    assert.equal(reco.taste.tasteHasWatchActivity(item, e), lean.hasWatchActivity(x), JSON.stringify(x));
    // unmarked needs a flag or a mark: with neither, savedIntent is exactly !removed && !temp && !activity
    if (!x.flaggedWatched) assert.equal(reco.taste.tasteIsSavedWatchlist(item, e, marks), !x.removed && !x.temp && !lean.hasWatchActivity(x));
  }
  // A brand-new AddToLibrary row: lastWatched = now, everything else 0
  const stub = { _id: "tt9", type: "movie", name: "Saved", state: { lastWatched: new Date().toISOString(), timeOffset: 0, timesWatched: 0, overallTimeWatched: 0, duration: 0, flaggedWatched: 0 } };
  assert.equal(reco.taste.tasteIsSavedWatchlist(stub, 0, marks), true);
  assert.equal(reco.taste.tasteIsSavedWatchlist({ ...stub, removed: true }, 0, marks), false);
  assert.equal(reco.taste.tasteIsSavedWatchlist({ ...stub, temp: true }, 0, marks), false);
  // its saved age falls back to that lastWatched when the row has no times of its own
  assert.ok(reco.taste.tasteSavedAgeDays(stub) < 0.01);
  assert.equal(reco.taste.tasteSavedAgeDays({ state: {} }), 30);
});

test("tasteIsDismissed: rewatched after the dismissal or finished is not dismissed (rewatched_after_dismiss_not_dismissed, finished_or_caughtUp_not_dismissed)", () => {
  const { p, reco } = plugin();
  const now = Date.now();
  const marks = new Map();
  const film = (state) => ({ _id: "tt5", type: "movie", name: "F", state: { duration: 6000000, ...state } });
  const sig = { dismissedAt: now - 3600e3 };
  assert.equal(reco.taste.tasteIsDismissed(film({ lastWatched: new Date(now - 2 * 3600e3).toISOString(), overallTimeWatched: 60000 }), sig, now, marks), true);
  assert.equal(reco.taste.tasteIsDismissed(film({ lastWatched: new Date(now - 10 * 60e3).toISOString(), overallTimeWatched: 60000 }), sig, now, marks), false, "came back after");
  assert.equal(reco.taste.tasteIsDismissed(film({ lastWatched: new Date(now - 2 * 3600e3).toISOString(), timesWatched: 1, overallTimeWatched: 6000000 }), sig, now, marks), false, "finished");
  assert.equal(reco.taste.tasteIsDismissed(film({ lastWatched: new Date(now - 2 * 3600e3).toISOString() }), {}, now, marks), false, "never dismissed");
  // (core_add_to_library_never_clears_dismissal) saved to My List over a minute after: Core stamps lastWatched, nobody watched
  const saved = { _id: "tt5", type: "movie", name: "F", state: { lastWatched: new Date(now - 10 * 60e3).toISOString(), timesWatched: 0, overallTimeWatched: 0, timeOffset: 0, duration: 0 } };
  assert.equal(reco.taste.tasteIsDismissed(saved, sig, now, marks), true, "Core's AddToLibrary stamp never clears a dismissal");
  // (qualifying_dwell_clears_dismissal) the signal's own qualifying visit clears the library row too
  assert.equal(reco.taste.tasteIsDismissed(film({ lastWatched: new Date(now - 2 * 3600e3).toISOString(), overallTimeWatched: 60000 }), { ...sig, qualifyingDwellAt: now - 30 * 60e3 }, now, marks), false);
  // (titleDismissed none) no library row: the signal decides
  assert.equal(reco.taste.tasteIsDismissed(null, sig, now, marks), true);
  assert.equal(reco.taste.tasteIsDismissed(null, { ...sig, qualifyingDwellAt: sig.dismissedAt + 60e3 }, now, marks), true, "exactly a minute after: still dismissed");
  assert.equal(reco.taste.tasteIsDismissed(null, { ...sig, qualifyingDwellAt: sig.dismissedAt + 60e3 + 1 }, now, marks), false);
});

test("Home signals: one class each, dismissed never interested, adjustment = signalAdjMilli/1000 within ±0.5 (dismissed_signal_never_interested, signalAdj_bounded)", () => {
  const { p, reco } = plugin();
  const r = rng(11);
  const now = Date.now();
  for (let n = 0; n < 3000; n++) {
    const dismissedAt = r() < 0.4 ? now - Math.floor(r() * 10 * DAY) : 0;
    const legacy = r() < 0.25;
    const s = {
      seen: Math.floor(r() * 8), opens: Math.floor(r() * 3), dwellMs: Math.floor(r() * 12000),
      openAtMs: r() < 0.7 ? now - Math.floor(r() * 10 * DAY) : 0, dismissedAt,
      qualifyingDwellAtMs: legacy ? 0 : r() < 0.5 ? now - Math.floor(r() * 10 * DAY) : 0,
    };
    const rec = { name: "N", seen: s.seen, opens: s.opens, dwellMs: s.dwellMs, openAt: s.openAtMs, dismissedAt: s.dismissedAt || undefined };
    if (!legacy) rec.qualifyingDwellAt = s.qualifyingDwellAtMs;
    assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), lean.signalActivelyDismissed(s));
    assert.equal(reco.taste.tasteClassifySignal(rec), lean.classifySignal(s));
    const adj = reco.taste.tasteSignalAdj(rec);
    assert.ok(Math.abs(adj * 1000 - lean.signalAdjMilli(s)) < 1e-9, JSON.stringify(s));
    assert.ok(adj >= -0.5 && adj <= 0.5);
    if (lean.signalActivelyDismissed(s)) {
      assert.equal(reco.taste.tasteClassifySignal(rec), "dismissed");
      assert.ok(adj < 0);
    }
  }
  // A title looked at for a while and then dismissed: never "interested", never +0.08
  const rec = { name: "Looked then dismissed", seen: 2, opens: 1, dwellMs: 8000, openAt: now - 3600e3, dismissedAt: now - 1800e3 };
  const lists = reco.taste.tasteSignalLists({ tt42: rec, tt43: { name: "Liked", seen: 1, opens: 1, dwellMs: 9000, openAt: now } }, null, 12);
  assert.deepEqual([...lists.interested], ["Liked"]);
  assert.ok(!lists.passedOver.includes("Looked then dismissed"));
  assert.equal(reco.taste.tasteSignalAdj(rec), -0.5);
  // a newer open alone (however long the old visit) never clears it: only a qualifying visit over a minute after
  assert.equal(reco.taste.tasteClassifySignal({ ...rec, openAt: rec.dismissedAt + 120e3 }), "dismissed");
  assert.equal(reco.taste.tasteClassifySignal({ ...rec, openAt: rec.dismissedAt + 120e3, qualifyingDwellAt: rec.dismissedAt + 120e3 }), "interested");
});

test("two-timescale weights conserve the long-scale mass on 200 random profiles; saved, marked and bulk titles get no short weight (two_timescale_conserves_mass, saved_marked_bulk_zero_short)", () => {
  const { p, reco } = plugin();
  const r = rng(23);
  const now = Date.now();
  for (let n = 0; n < 200; n++) {
    const count = 1 + Math.floor(r() * 40);
    const entries = Array.from({ length: count }, () => ({
      e: r() < 0.1 ? 0 : r(), d: r() * 400, ts: now - Math.floor(r() * 400 * DAY),
      saved: r() < 0.2, marked: r() < 0.1, boost: r() < 0.2 ? 1.25 : 1,
    }));
    const opts = { longHalfLife: 180, shortHalfLife: 21 };
    const mixed = reco.taste.tasteTwoTimescaleWeights(entries, opts);
    const long = entries.map((x) => reco.taste.tasteWeight(x.e, x.d, 180) * x.boost);
    const sum = (a) => a.reduce((s, w) => s + w, 0);
    assert.equal(mixed.length, entries.length);
    assert.ok(Math.abs(sum(mixed) - sum(long)) < 1e-9, `profile ${n}: ${sum(mixed)} vs ${sum(long)}`);
    assert.ok(mixed.every((w) => w >= 0 && Number.isFinite(w)));
    // with every title saved or marked, the short scale is empty: weights are the long ones
    const allSaved = entries.map((x, k) => ({ ...x, saved: k % 2 === 0, marked: k % 2 === 1 }));
    assert.deepEqual(reco.taste.tasteTwoTimescaleWeights(allSaved, opts), allSaved.map((x) => reco.taste.tasteWeight(x.e, x.d, 180) * x.boost));
  }
  // negative or broken inputs never give a negative weight or a broken genre score
  assert.equal(reco.taste.tasteWeight(-1, 10), 0);
  assert.equal(reco.taste.tasteWeight(1, -50), 1);
  assert.equal(reco.taste.tasteWeight(1, 10, 0), reco.taste.tasteWeight(1, 10, 200));
  const gs = reco.taste.tasteGenreScores(new Map([[18, 2], [27, -5]]), 2, "movie");
  assert.ok([...gs.values()].every((v) => v >= 0 && Number.isFinite(v)));
});

test("demoteCrossRow keeps length and partitions unclaimed then claimed, identity when nothing is claimed (demoteCrossRow_length, demoteCrossRow_empty_claimed_id)", () => {
  const { p, reco } = plugin();
  const r = rng(31);
  for (let n = 0; n < 200; n++) {
    const items = Array.from({ length: Math.floor(r() * 25) }, (_, k) => ({ id: `tt${k}` }));
    const claimed = new Set(items.filter(() => r() < 0.4).map((x) => x.id));
    const out = reco.recs.demoteCrossRow(items, claimed);
    assert.equal(out.length, items.length);
    assert.deepEqual([...out], [...items.filter((x) => !claimed.has(x.id)), ...items.filter((x) => claimed.has(x.id))]);
    assert.equal(reco.recs.demoteCrossRow(items, new Set()), items, "the same list back");
  }
});

test("tasteSpaceStems keeps every title and avoids a stem among the last `gap` picks whenever another is left (spaceStems_length)", () => {
  const { p, reco } = plugin();
  const r = rng(41);
  const names = ["Alpha Saga", "Alpha Saga 2", "Alpha Saga: Rising", "Beta Quest", "Beta Quest II", "Gamma Ray", "Delta Force", "Echo", "Foxtrot Tango", "Golf Club 3"];
  for (let n = 0; n < 200; n++) {
    const list = Array.from({ length: Math.floor(r() * 18) }, (_, k) => [k + 1, names[Math.floor(r() * names.length)]]);
    const gap = 1 + Math.floor(r() * 4);
    const out = reco.taste.tasteSpaceStems(list, gap);
    assert.equal(out.length, list.length);
    assert.deepEqual([...out].sort((a, b) => a[0] - b[0]), [...list].sort((a, b) => a[0] - b[0]));
    // replay: a colliding pick only when every title left collides
    for (let k = 0; k < out.length; k++) {
      const recent = out.slice(Math.max(0, k - gap), k).map((x) => reco.taste.tasteStem(x[1]));
      const st = reco.taste.tasteStem(out[k][1]);
      if (st !== null && recent.includes(st)) {
        assert.ok(out.slice(k).every((x) => { const s2 = reco.taste.tasteStem(x[1]); return s2 !== null && recent.includes(s2); }), `run ${n} pos ${k}`);
      }
    }
  }
});

// capStemsGo, written from RecommendationSpec.lean: keep in order, a stemless title always, a stemmed one while its
// franchise has room
function leanCapStems(items, cap) {
  const kept = [];
  const out = [];
  for (const [x, s] of items) {
    if (s === null) out.push([x, s]);
    else if (kept.filter((k) => k === s).length < cap(s)) { out.push([x, s]); kept.unshift(s); }
  }
  return out;
}

test("tasteCapStems matches capStems on 300 random rows: a sublist, stemless titles kept, at most cap(s) per franchise (capStems_sublist, capStems_keeps_unstemmed, capStems_count_le, franchiseCap_watched_one, franchiseCap_le_two)", () => {
  const { reco } = plugin();
  const taste = reco.taste;
  const r = rng(166);
  const names = ["One Piece", "One Piece Film: Red", "One Piece: Stampede", "ONE PIECE FILM: GOLD", "Alpha Saga", "Alpha Saga 2", "Alpha Saga: Rising", "Beta Quest", "Up", "Echo", "Golf Club 3", "Naruto the Movie"];
  for (let n = 0; n < 300; n++) {
    const list = Array.from({ length: Math.floor(r() * 20) }, (_, k) => [k + 1, names[Math.floor(r() * names.length)]]);
    const watched = new Set(names.filter(() => r() < 0.3).map((x) => taste.tasteStem(x)).filter(Boolean));
    const out = taste.tasteCapStems(list, (x) => taste.tasteStem(x[1]), (stem) => taste.tasteFranchiseCap(stem, watched));
    const want = leanCapStems(list.map((x) => [x, taste.tasteStem(x[1])]), (s) => (watched.has(s) ? 1 : 2)).map(([x]) => x);
    assert.deepEqual([...out], want, `run ${n}`);
    // a sublist in order, stemless titles all there, each franchise within its cap
    let i = 0;
    for (const x of out) { while (list[i] !== x) i++; i++; }
    assert.deepEqual([...out.filter((x) => taste.tasteStem(x[1]) === null)], list.filter((x) => taste.tasteStem(x[1]) === null));
    const count = new Map();
    for (const x of out) { const s = taste.tasteStem(x[1]); if (s) count.set(s, (count.get(s) || 0) + 1); }
    for (const [s, c] of count) assert.ok(c <= (watched.has(s) ? 1 : 2), `run ${n}: ${s} ${c}`);
  }
  // a "Film"/"Movie" word after the name is the same franchise (For you's stem only: veraAi.stem keeps it)
  for (const t of ["One Piece Film: Red", "ONE PIECE FILM: GOLD", "One Piece: Stampede", "One Piece"]) {
    assert.equal(taste.tasteStem(t), "one piece", t);
  }
  assert.equal(taste.tasteStem("Naruto the Movie"), "naruto");
  assert.equal(taste.tasteStem("Up"), null);
});

// TMDB's own film titles for One Piece (its public search, 2026-12-10): most have no colon after the name
const ONE_PIECE_TMDB = ["One Piece Film Red", "One Piece Film: Z", "One Piece Film: GOLD", "One Piece: Stampede", "One Piece Heroines",
  "One Piece Film: Strong World", "One Piece Mugiwara Chase", "One Piece: Adventure of Nebulandia", "One Piece: Episode of Skypiea",
  "One Piece: The Movie", "One Piece Fan Letter", "One Piece Episode of East Blue", "One Piece 3D: Gekisou! Trap Coaster",
  "One Piece Film Gold: Episode 0", "One Piece \"3D2Y\": Overcome Ace's Death! Luffy's Vow to his Friends"];

test("tasteCapFranchises: TMDB's real One Piece film titles are one franchise (1 kept when the profile watches One Piece, else 2); one-word stems don't swallow others", () => {
  const { reco } = plugin();
  const taste = reco.taste;
  const list = [[1, "Velvet Orbit"], ...ONE_PIECE_TMDB.map((n, k) => [100 + k, n]), [2, "Star"], [3, "Star Wars"], [4, "Star Trek"], [5, "Iron Bastion"], [6, "Iron Bastion 2"], [7, "Iron Bastion: Reckoning"], [8, "Up"]];
  const watching = taste.tasteCapFranchises(list, new Set(["one piece"])).map((x) => x[1]);
  assert.deepEqual(watching, ["Velvet Orbit", "One Piece Film Red", "Star", "Star Wars", "Star Trek", "Iron Bastion", "Iron Bastion 2", "Up"]);
  const notWatching = taste.tasteCapFranchises(list, new Set()).map((x) => x[1]);
  assert.deepEqual(notWatching.filter((n) => /one piece/i.test(n)), ["One Piece Film Red", "One Piece Film: Z"]);
  // a watched One Piece film (not the series) still makes the franchise "watched"
  const viaFilm = taste.tasteCapFranchises(list, new Set([taste.tasteStem("One Piece Film Red")])).map((x) => x[1]);
  assert.deepEqual(viaFilm.filter((n) => /one piece/i.test(n)), ["One Piece Film Red"]);
  // no title called just "Dragon Ball": two stems sharing their first two words make it a root; small words don't
  const names = (watched, ns) => taste.tasteCapFranchises(ns.map((n, k) => [k, n]), new Set(watched.map((w) => taste.tasteStem(w)))).map((x) => x[1]).join(" | ");
  const db = ["Dragon Ball Super: Broly", "Dragon Ball Daima", "Dragon Ball GT", "Cowboy Bebop"];
  assert.equal(names(["Dragon Ball Z"], db), "Dragon Ball Super: Broly | Cowboy Bebop");
  assert.equal(names([], db), "Dragon Ball Super: Broly | Dragon Ball Daima | Cowboy Bebop");
  assert.equal(names(["One Piece Film Red"], ["One Piece Film Gold", "One Piece Heroines", "One Piece Fan Letter"]), "One Piece Film Gold");
  // (REV 167) a watched film's first two words count: with only Film Red watched, Gold and Gold: Episode 0 are one
  // franchise the profile watches
  assert.equal(names(["One Piece Film Red"], ["One Piece Film Gold", "One Piece Film Gold: Episode 0", "Cowboy Bebop"]), "One Piece Film Gold | Cowboy Bebop");
  // two watched titles alone make no root for the row
  assert.ok(!taste.tasteFranchiseRoots(["alpha bravo one", "echo foxtrot x", "echo foxtrot y"], ["alpha bravo one"]).has("echo foxtrot"));
  const apart = ["Lord of the Rings", "Lord of War", "Lord of the Flies", "How to Train Your Dragon", "How to Get Away with Murder"];
  assert.equal(names([], apart), apart.join(" | "));
});

test("forYou: one title of a franchise the profile watches (films and series together), two of any other (franchiseCap)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [16], lang: "ja", recs: [[101, "One Piece Film: Red", [16]], [102, "One Piece: Stampede", [16]], [103, "Iron Bastion", [16]], [104, "One Piece Film: Gold", [16]], [105, "Iron Bastion 2", [16]], [106, "Iron Bastion: Reckoning", [16]], [107, "Velvet Orbit", [16]], [108, "Cinder Harbor", [16]]] },
    tt2: { id: 2, kind: "tv", g: [16], lang: "ja", recs: [[201, "One Piece", [16]], [202, "Hunter Path", [16]], [203, "Lantern Coast", [16]]] },
  };
  const watchedState = { lastWatched: new Date(now - 2 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 };
  const library = [
    { _id: "tt1", type: "movie", name: "Paper Moon Kite", state: watchedState },
    { _id: "tt2", type: "series", name: "One Piece", state: watchedState },
  ];
  const { reco } = plugin({ tmdb: TMDB });
  const out = await reco.recs.forYou(library, [], 30, 0);
  const names = out.list.map((x) => x.name);
  const op = names.filter((x) => reco.taste.tasteStem(x) === "one piece");
  assert.equal(op.length, 1, `one One Piece title in the row: ${names.join(", ")}`);
  assert.equal(names.filter((x) => reco.taste.tasteStem(x) === "iron bastion").length, 2, names.join(", "));
  for (const x of ["Velvet Orbit", "Cinder Harbor", "Hunter Path", "Lantern Coast"]) assert.ok(names.includes(x), `${x} kept: ${names.join(", ")}`);

  // a hidden title takes no place: with Film: Red and the series hidden, the franchise's one place goes to the next title
  const { reco: reco2 } = plugin({ tmdb: TMDB });
  const hidden = await reco2.recs.forYou(library, ["tt101", "tt201"], 30, 0);
  const opHidden = hidden.list.map((x) => x.name).filter((x) => reco2.taste.tasteStem(x) === "one piece");
  assert.equal(opHidden.join(" | "), "One Piece: Stampede");
});

test("calibrateDecisions keeps order, ties equal, within 0..1 (calibrate_strictly_monotone)", () => {
  const { ai } = plugin();
  const r = rng(53);
  for (let n = 0; n < 200; n++) {
    const entries = Array.from({ length: 2 + Math.floor(r() * 30) }, (_, k) => ({ id: k, rawD: Math.round(r() * 10) / 10 }));
    const pct = ai.calibrateDecisions(entries);
    for (const a of entries) {
      assert.ok(pct.get(a.id) >= 0 && pct.get(a.id) <= 1);
      for (const b of entries) {
        if (a.rawD < b.rawD) assert.ok(pct.get(a.id) < pct.get(b.id));
        if (a.rawD === b.rawD) assert.equal(pct.get(a.id), pct.get(b.id));
      }
    }
  }
});

test("candidate eligibility mirrors candidateEligible: in library, hidden, dismissed, adult and future titles never recommended", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "Kept"], [102, "Hidden"], [103, "Adult"], [104, "Dismissed"], [2, "In library"], [105, "Kept too"]] },
    tt2: { id: 2, kind: "movie", g: [18], recs: [] },
  };
  const library = [
    { _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } },
    { _id: "tt2", type: "movie", name: "Seen too", state: { lastWatched: new Date(now - 300 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } },
  ];
  const { p, reco } = plugin({ tmdb: TMDB, signals: { tt104: { type: "movie", name: "Dismissed", seen: 1, opens: 0, dwellMs: 0, openAt: 0, seenAt: now - DAY, dismissedAt: now - 3600e3 } } });
  const get = p.get;
  p.get = async (path, q) => {
    if (path === "movie/1/recommendations") {
      const res = await get(path, q);
      res.results[2].adult = true;
      return res;
    }
    return get(path, q);
  };
  const out = await reco.recs.forYou(library, ["tt102"], 30, 0);
  const ids = out.list.map((x) => x._id);
  assert.ok(ids.includes("tt101") && ids.includes("tt105"));
  for (const no of ["tt102", "tt103", "tt104", "tt2", "tt1"]) assert.ok(!ids.includes(no), no);
});

test("forYou: a title saved to the Library with Core's lastWatched = now is a watchlist seed (0.45), not watched history", async () => {
  const now = Date.now();
  const TMDB = { tt7: { id: 7, kind: "movie", g: [878], recs: [[701, "From the saved one", [878]], [702, "Another", [878]]] } };
  const saved = { _id: "tt7", type: "movie", name: "Saved via Core", state: { lastWatched: new Date(now).toISOString(), timeOffset: 0, timesWatched: 0, overallTimeWatched: 0, duration: 0, flaggedWatched: 0 } };
  const { p, reco, rerank } = plugin({ tmdb: TMDB });
  const out = await reco.recs.forYou([saved], [], 30, 0);
  assert.ok(out && out.list.length, "the row comes from the saved title");
  assert.ok(!out.list.some((x) => x._id === "tt7"), "a saved title is never recommended back");
  const b = rerank().byType.movie;
  assert.deepEqual([...b.savedSeeds.map((s) => s.name)], ["Saved via Core"]);
  assert.equal(b.topSeeds.length, 0, "not a watched seed");
  assert.ok(Math.abs(b.weight - reco.taste.TASTE_SAVED_WEIGHT) < 1e-3, `weight ${b.weight}`);
  assert.deepEqual([...rerank().dropped], [], "never dropped");
  // removed or temp rows are not saved intent
  const again = plugin({ tmdb: TMDB });
  assert.equal(await again.reco.recs.forYou([{ ...saved, temp: true }], [], 30, 0), null);
});

test("tasteSnapshot: the same saved title is in `saved`, not `watched` nor watchedImdbIds", () => {
  const now = Date.now();
  const history = [
    { _id: "tt7", type: "movie", name: "Saved via Core", state: { lastWatched: new Date(now - 60e3).toISOString(), timeOffset: 0, timesWatched: 0, overallTimeWatched: 0, duration: 0 } },
    { _id: "tt8", type: "movie", name: "Really watched", state: { lastWatched: new Date(now - 5 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } },
  ];
  const { p, reco } = plugin({ history, mem: { v: 4, ids: { tt7: [7, [878], "en"], tt8: [8, [18], "en"] }, recs: {}, imdb: {}, disc: {} } });
  const snap = reco.recs.tasteSnapshot("a", now);
  assert.deepEqual([...snap.saved.map((x) => x.name)], ["Saved via Core"]);
  assert.deepEqual([...snap.watched.map((x) => x.name)], ["Really watched"]);
  assert.ok(!snap.watchedImdbIds.has("tt7"));
  assert.ok(snap.libraryImdbIds.has("tt7"));
  assert.ok(snap.topGenreIds.includes(878), "the saved title counts for taste");
});

test("forYou: a title looked at (dwell >= 5 s) then dismissed, with no library row, is never recommended nor 'interested'", async () => {
  const now = Date.now();
  const TMDB = { tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"], [102, "Looked then dismissed"], [103, "Three"]] } };
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const rec = { type: "movie", name: "Looked then dismissed", seen: 2, seenAt: now - 2 * 3600e3, opens: 1, dwellMs: 8000, openAt: now - 3600e3, dismissedAt: now - 1800e3 };
  // control: without the dismissal it is recommended
  const control = plugin({ tmdb: TMDB, signals: { tt102: { ...rec, dismissedAt: undefined } } });
  assert.ok((await control.reco.recs.forYou(library, [], 30, 0)).list.some((x) => x._id === "tt102"));
  for (const imdb of [{}, { "movie/102": "tt102" }]) {
    const { p, reco, rerank } = plugin({ tmdb: TMDB, signals: { tt102: rec }, mem: { v: 4, ids: {}, recs: {}, imdb, disc: {} } });
    const out = await reco.recs.forYou(library, [], 30, 0);
    assert.ok(!out.list.some((x) => x._id === "tt102"), JSON.stringify(imdb));
    assert.ok(!rerank().extra.interested.includes("Looked then dismissed"));
    const adj = rerank().byType.movie.signalAdj;
    if (imdb["movie/102"]) {
      assert.equal(adj.get(102), -0.5, "dismissed: -0.5, never +0.08");
      assert.ok(rerank().byType.movie.have.has(102), "its known TMDB id is excluded before reranking");
    }
  }
});

test("forYou with a key: the signal order applied after a failed AI pass keeps a franchise spaced out", async () => {
  const now = Date.now();
  const TMDB = { tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "Alpha Saga"], [102, "Beta One"], [103, "Gamma Two"], [104, "Delta Three"], [105, "Alpha Saga 2"], [106, "Epsilon Rise"]] } };
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const signals = { tt105: { type: "movie", name: "Alpha Saga 2", seen: 1, seenAt: now - 3600e3, opens: 1, dwellMs: 9000, openAt: now - 600e3 } };
  const { p, reco, rerank } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, signals, mem: { v: 4, ids: {}, recs: {}, imdb: { "movie/105": "tt105" }, disc: {} } });
  const out = await reco.recs.forYou(library, [], 30, 0);
  assert.equal(rerank().byType.movie.signalAdj.get(105), 0.08);
  const ids = out.list.map((x) => x._id);
  const a = ids.indexOf("tt101"), b = ids.indexOf("tt105");
  assert.ok(a >= 0 && b >= 0);
  assert.ok(Math.abs(b - a) > 3, `franchise titles ${a} and ${b} must stay at least 3 apart: ${ids.join(",")}`);
  // the boost still moved it up from where it would be without the respacing (it can't pass the gap)
  assert.equal(b, a + 4);
});

test("blendAndDiversifyForYou with negative bases: a permutation of the same length, and relFloor is clamped at 0", () => {
  const { ai } = plugin();
  const r = rng(61);
  const aiSrc = moduleScript(AI_MODULES);
  assert.match(aiSrc, /relFloor = sortedBases\.length \? Math\.max\(0, 0\.6 \*/);
  assert.match(aiSrc, /const aiWeight = 0\.65 \+ 0\.25 \* entry\.conf;/);
  assert.ok(!/const alpha = 0\.65/.test(aiSrc), "no shadowed calibration alpha");
  for (let n = 0; n < 100; n++) {
    const len = 2 + Math.floor(r() * 40);
    const list = Array.from({ length: len }, (_, k) => [k + 1, `Title ${k}`, "", [[18], [27], [35], [18, 27]][k % 4], "2020-01-01", 0, 7, 100, 10, "en"]);
    const scored = new Map(list.filter(() => r() < 0.8).map((x) => [x[0], { score: r() * 3, p0: r(), conf: r() }]));
    const sig = new Map(list.map((x) => [x[0], -0.5]));
    const maxScored = Math.floor(len * (0.5 + r() * 0.5));
    const res = ai.blendAndDiversifyForYou(list, scored, null, maxScored, sig, null, { genreDist: new Map([[18, 0.5], [27, 0.3], [35, 0.2]]), klLambda: 0.15, calLimit: 40 });
    assert.equal(res.list.length, list.length);
    assert.deepEqual([...res.list].map((x) => x[0]).sort((a, b) => a - b), list.map((x) => x[0]));
  }
});

test("[vera:rec]: one log per build, counts and flags only (no titles, links, ids or keys)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "Secret Title One"], [102, "Secret Title Two"]] },
    tt3: { id: 3, kind: "tv", g: [16], recs: [[301, "Secret Series"]] },
    tt7: { id: 7, kind: "movie", g: [878], recs: [[701, "Secret Saved Pick"]] },
  };
  const library = [
    { _id: "tt1", type: "movie", name: "Watched Secret", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } },
    { _id: "tt3", type: "series", name: "Series Secret", state: { lastWatched: new Date(now - 5 * DAY).toISOString(), timesWatched: 6, duration: 1.4e6, overallTimeWatched: 9e6 } },
    { _id: "tt7", type: "movie", name: "Saved Secret", state: { lastWatched: new Date(now).toISOString(), timesWatched: 0, overallTimeWatched: 0, duration: 0 } },
  ];
  const signals = { tt999: { type: "movie", name: "Dismissed Secret", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 } };
  const { p, reco, logs } = plugin({ aiKey: "sk-or-v1-supersecret", tmdb: TMDB, signals });
  const out = await reco.recs.forYou(library, [], 30, 0);
  assert.ok(out);
  const recs = logs.filter((a) => a[0] === "[vera:rec]");
  assert.equal(recs.length, 1);
  const info = recs[0][1];
  assert.equal(info.watched, 2);
  assert.equal(info.saved, 1);
  assert.equal(info.dismissed, 1);
  assert.equal(info.aiKey, true);
  assert.equal(info.aiOk, false);
  assert.equal(info.row, out.list.length);
  assert.equal(info.fresh, 0);
  assert.deepEqual(Object.keys(info.byType).sort(), ["movie", "series"]);
  for (const t of Object.values(info.byType)) {
    assert.deepEqual(Object.keys(t).sort(), ["fresh", "pool", "seeds", "topGenres"]);
    assert.ok(Number.isInteger(t.seeds) && Number.isInteger(t.pool) && Number.isInteger(t.fresh));
    assert.ok(t.topGenres.every(Number.isInteger));
  }
  const text = JSON.stringify(info);
  assert.ok(!/Secret|https?:|tt\d+|sk-or|image\.tmdb/i.test(text), text);
  // and it never throws without a log function
  const quiet = plugin({ tmdb: TMDB, withLog: false });
  assert.ok(await quiet.reco.recs.forYou(library, [], 30, 0));
});

// ---------------------------------------------------------------------------------------------------------------
// Review round (d5a4651): qualifyingDwellAt, one dismissal set for every consumer, dropped/fallback/temp partition
// ---------------------------------------------------------------------------------------------------------------

const signalsOf = (storage, key = "a") => JSON.parse(storage.get("vera.forYouSignals")).byViewer[key];

test("capture: a short title-page revisit after a dismissal never clears it; a qualifying one over a minute after does (short_revisit_never_clears_dismissal, qualifying_revisit_after_minute_clears, dismissal_boundary_*)", () => {
  const T0 = Date.UTC(2026, 10, 1, 12);
  const clock = { t: T0 };
  const { p, reco, storage } = plugin({ clock });
  const at = (ms) => { clock.t = ms; };
  const dwell = (ms, id = "tt50") => reco.signals.noteForYouSignal("a", { kind: "dwell", id, type: "movie", name: "Looked", ms });
  // 8.1 s visit, dismissal 10 minutes later, then a 700 ms revisit 5 minutes after that
  dwell(8100);
  assert.equal(signalsOf(storage).tt50.qualifyingDwellAt, T0);
  at(T0 + 10 * 60e3);
  reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt50", type: "movie", name: "Looked" });
  const D = clock.t;
  at(D + 5 * 60e3);
  dwell(700);
  let rec = signalsOf(storage).tt50;
  assert.equal(rec.dwellMs, 8100, "dwellMs keeps the old long visit");
  assert.equal(rec.openAt, D + 5 * 60e3, "openAt is the new short one");
  assert.equal(rec.qualifyingDwellAt, T0, "but qualifyingDwellAt doesn't move");
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true);
  assert.equal(reco.taste.tasteClassifySignal(rec), "dismissed");
  assert.equal(reco.taste.tasteSignalAdj(rec), -0.5, "never +0.08");
  // a 4.99 s revisit and a qualifying one within the minute: still dismissed
  at(D + 30e3); dwell(4999);
  assert.equal(reco.taste.tasteSignalActivelyDismissed(signalsOf(storage).tt50), true, "< 5 s");
  at(D + 60e3); dwell(6000);
  rec = signalsOf(storage).tt50;
  assert.equal(rec.qualifyingDwellAt, D + 60e3);
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true, "exactly 60 000 ms after: still dismissed");
  at(D + 60e3 + 1); dwell(5000);
  rec = signalsOf(storage).tt50;
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), false, "a qualifying visit 60 001 ms after clears it");
  assert.equal(reco.taste.tasteClassifySignal(rec), "interested");
  assert.equal(reco.taste.tasteSignalAdj(rec), 0.08);
  // 4999.6 ms rounds to 5 000 like dwellMs does; the cap (30 min) still qualifies
  at(D + 2 * 3600e3); dwell(4999.6, "tt51");
  assert.equal(signalsOf(storage).tt51.qualifyingDwellAt, clock.t);
  // Lean's noteDwell on random sequences: the class always matches
  const r = rng(71);
  for (let n = 0; n < 300; n++) {
    let s = { seen: 0, opens: 0, dwellMs: 0, openAtMs: 0, qualifyingDwellAtMs: 0, dismissedAt: 0 };
    const id = `tt${1000 + n}`;
    let t = T0 + n * DAY;
    for (let k = 0; k < 6; k++) {
      t += Math.floor(r() * 4 * 60e3);
      at(t);
      if (r() < 0.3) {
        reco.signals.noteForYouSignal("a", { kind: "dismiss", id, type: "movie", name: "R" });
        s = { ...s, dismissedAt: t };
      } else {
        const ms = r() < 0.5 ? 400 + Math.floor(r() * 4600) : 5000 + Math.floor(r() * 9000);
        dwell(ms, id);
        s = lean.noteDwell(s, t, ms);
      }
      const got = signalsOf(storage)[id];
      assert.equal(reco.taste.tasteSignalActivelyDismissed(got), lean.signalActivelyDismissed(s), JSON.stringify({ n, k, s, got }));
    }
  }
});

test("cross-device merge: an old long visit on one device and a newer short one on another never clear a dismissal; the newest qualifying visit merges with max (merge_without_qualifying_dwell_stays_dismissed, legacy_record_stays_dismissed)", () => {
  const T0 = Date.UTC(2026, 10, 1, 12);
  const clock = { t: T0 };
  const { p, reco, storage, storeData } = plugin({ clock, viewer: { id: "a", stremioId: "p1" } });
  // this device: an 8.1 s visit, then the dismissal 10 minutes later
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt60", type: "movie", name: "Looked", ms: 8100 });
  clock.t = T0 + 10 * 60e3;
  reco.signals.noteForYouSignal("a", { kind: "dismiss", id: "tt60", type: "movie", name: "Looked" });
  const D = clock.t;
  clock.t = D + 5 * 60e3;
  assert.equal(signalsOf(storage, "a:p1").tt60.qualifyingDwellAt, T0);
  // the other device's shared copy (forYouSignals:<viewer>_<device>), merged on read
  const other = (items, id = "tt60") => {
    for (const k of Object.keys(storeData)) delete storeData[k];
    // (Vera's sync service keeps each key as { t, v })
    storeData["forYouSignals:a_dev2"] = { t: D, v: { sid: "p1", items } };
    return reco.signals.forYouSignalsFor("a", "p1")[id];
  };
  // a 700 ms revisit on the phone 5 minutes after the dismissal: no qualifying time
  let rec = other({ tt60: ["m", 0, 0, 1, 700, D + 5 * 60e3, "Looked"] });
  assert.equal(rec.dwellMs, 8100);
  assert.equal(rec.openAt, D + 5 * 60e3);
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true, "max(dwellMs) and max(openAt) never pair up to clear it");
  assert.equal(reco.taste.tasteClassifySignal(rec), "dismissed");
  // a pre-fix device's tuple with a long newer visit and no 9th element (legacy): stays dismissed
  rec = other({ tt60: ["m", 0, 0, 1, 9000, D + 5 * 60e3, "Looked"] });
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true, "legacy records never clear a dismissal");
  // a qualifying visit on the phone exactly a minute after: still dismissed; a millisecond later: cleared
  rec = other({ tt60: ["m", 0, 0, 1, 6000, D + 60e3, "Looked", 0, D + 60e3] });
  assert.equal(rec.qualifyingDwellAt, D + 60e3);
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true);
  rec = other({ tt60: ["m", 0, 0, 1, 6000, D + 60e3 + 1, "Looked", 0, D + 60e3 + 1] });
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), false);
  assert.equal(reco.taste.tasteClassifySignal(rec), "interested");
  // a newer dismissal on the other device outranks this device's qualifying time
  rec = other({ tt60: ["m", 0, 0, 0, 0, 0, "Looked", D + 2 * 3600e3, D + 60e3 + 1] });
  assert.equal(rec.dismissedAt, D + 2 * 3600e3);
  assert.equal(reco.taste.tasteSignalActivelyDismissed(rec), true);
  // and this device shares its qualifying time 9th, after a 0 for a title it never dismissed
  clock.t = D + 3 * 3600e3;
  reco.signals.noteForYouSignal("a", { kind: "dwell", id: "tt62", type: "movie", name: "Liked", ms: 7000 });
  reco.signals.shareForYouSignals("a", "a:p1");
  const mine = storeData["forYouSignals:a_dev1"].items;
  assert.deepEqual([...mine.tt62.slice(7)], [0, D + 3 * 3600e3]);
  assert.equal(mine.tt60[7], D);
  assert.equal(mine.tt60[8], T0);
  // Lean's mergeSignals on random pairs
  const r = rng(73);
  for (let n = 0; n < 400; n++) {
    const mk = () => ({
      seen: Math.floor(r() * 4), opens: Math.floor(r() * 3), dwellMs: Math.floor(r() * 12000),
      openAtMs: D + Math.floor(r() * 20 * 60e3), qualifyingDwellAtMs: r() < 0.5 ? D + Math.floor(r() * 4 * 60e3) - 2 * 60e3 : 0,
      dismissedAt: r() < 0.6 ? D + Math.floor(r() * 4 * 60e3) - 2 * 60e3 : 0,
    });
    const a = mk(), b = mk();
    const own = { type: "movie", name: "R", seen: a.seen, seenAt: 0, opens: a.opens, dwellMs: a.dwellMs, openAt: a.openAtMs };
    if (a.dismissedAt) own.dismissedAt = a.dismissedAt;
    if (a.qualifyingDwellAtMs) own.qualifyingDwellAt = a.qualifyingDwellAtMs;
    const tuple = ["m", b.seen, 0, b.opens, b.dwellMs, b.openAtMs, "R"];
    if (b.dismissedAt || b.qualifyingDwellAtMs) tuple.push(b.dismissedAt);
    if (b.qualifyingDwellAtMs) tuple.push(b.qualifyingDwellAtMs);
    for (const k of Object.keys(storeData)) delete storeData[k];
    storeData["forYouSignals:a_dev2"] = { t: D, v: { sid: "p1", items: { tt61: tuple } } };
    const got = reco.signals.addSharedForYouSignals({ tt61: own }, "a", "p1", D).tt61;
    assert.equal(reco.taste.tasteSignalActivelyDismissed(got), lean.signalActivelyDismissed(lean.mergeSignals(a, b)), JSON.stringify({ a, b, got }));
  }
});

test("one dismissal rule (titleDismissed): Core's My List stamp never clears it, genuine watching or a qualifying revisit over a minute after does, for the row and the signal alike", async () => {
  const now = Date.now();
  const D = now - 3 * 3600e3;
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"], [70, "Was dismissed"], [102, "Two"]] },
    tt70: { id: 70, kind: "movie", g: [35], recs: [[701, "From the dismissed one", [35]]] },
  };
  const watched = { _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } };
  // dismissed, then added to My List over a minute later: Stremio Core stamps lastWatched = now, no progress
  const myList = { _id: "tt70", type: "movie", name: "Was dismissed", state: { lastWatched: new Date(D + 10 * 60e3).toISOString(), timesWatched: 0, overallTimeWatched: 0, timeOffset: 0, duration: 0 } };
  const sig = { type: "movie", name: "Was dismissed", seen: 2, seenAt: D - 60e3, opens: 1, dwellMs: 9000, openAt: D + 20 * 60e3, qualifyingDwellAt: D - 5 * 60e3, dismissedAt: D };
  {
    const { p, reco, rerank } = plugin({ tmdb: TMDB, signals: { tt70: sig } });
    assert.deepEqual([...reco.signals.activeDismissedIds("a", null, [watched, myList], now, new Map())], ["tt70"], "the My List stamp doesn't clear it");
    const out = await reco.recs.forYou([watched, myList], [], 30, 0);
    assert.ok(!out.list.some((x) => x._id === "tt70"));
    assert.ok(!out.list.some((x) => x._id === "tt701"), "never a seed either");
    assert.deepEqual([...rerank().byType.movie.savedSeeds.map((s) => s.name)], [], "not a watchlist seed while dismissed");
    assert.ok(!rerank().extra.interested.includes("Was dismissed"));
  }
  // a qualifying revisit (its own 9 s) over a minute after the dismissal clears both the signal and the row
  {
    const cleared = { ...sig, qualifyingDwellAt: D + 20 * 60e3 };
    const { p, reco, rerank } = plugin({ tmdb: TMDB, signals: { tt70: cleared } });
    assert.equal(reco.signals.activeDismissedIds("a", null, [watched, myList], now, new Map()).size, 0);
    assert.equal(reco.taste.tasteIsDismissed(myList, cleared, now, new Map()), false, "the library row follows the signal");
    await reco.recs.forYou([watched, myList], [], 30, 0);
    assert.deepEqual([...rerank().byType.movie.savedSeeds.map((s) => s.name)], ["Was dismissed"], "a watchlist seed again");
    assert.equal(reco.taste.tasteClassifySignal(cleared), "interested", "(its name stays out of the AI's interested list: it's in the library)");
  }
  // genuine watching over a minute after clears it; the same timestamp with no activity doesn't
  {
    const { p, reco } = plugin();
    const resumed = { ...myList, state: { ...myList.state, overallTimeWatched: 600000, duration: 6e6, timeOffset: 600000 } };
    assert.equal(reco.taste.tasteIsDismissed(resumed, sig, now, new Map()), false);
    assert.equal(reco.taste.tasteIsDismissed(myList, sig, now, new Map()), true);
    // ...and watching within the minute (clock slack) doesn't
    const soon = { ...resumed, state: { ...resumed.state, lastWatched: new Date(D + 60e3).toISOString() } };
    assert.equal(reco.taste.tasteIsDismissed(soon, sig, now, new Map()), true);
  }
});

test("cold cache: an actively dismissed title with no library row and no cached TMDB id never reaches the AI reranker, Billboard's exclusions or the rows", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"], [77, "Dismissed cold"], [102, "Two"]] },
    tt77: { id: 77, kind: "movie", g: [18], recs: [] },
    tt78: { id: 78, kind: "movie", g: [18], recs: [] },
  };
  const discover = [{ id: 78, title: "Untyped dismissal", genre_ids: [18], release_date: "2010-01-01", vote_average: 8, vote_count: 900, popularity: 40 }];
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const signals = {
    tt77: { type: "movie", name: "Dismissed cold", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 },
    // (a dismissal Home recorded with no type: both kinds are looked up)
    tt78: { type: "", name: "Untyped dismissal", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 7200e3 },
  };
  const { p, reco, rerank } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, discover, signals, history: library });
  const calls = [];
  const get = p.get;
  p.get = async (path, q) => { calls.push(path); return get(path, q); };
  const out = await reco.recs.forYou(library, [], 30, 0);
  const input = rerank().input.movie;
  assert.ok(!input.list.includes(77) && !input.fresh.includes(77), `AI input ${input.list}`);
  assert.ok(!input.list.includes(78), "the untyped one too");
  assert.ok(input.list.includes(101), "control: the others reach it");
  assert.ok(rerank().byType.movie.have.has(77) && rerank().byType.movie.have.has(78));
  assert.ok(calls.indexOf("find/tt77") >= 0 && calls.indexOf("find/tt77") < calls.indexOf("movie/1/recommendations"), "looked up before candidates are pooled");
  assert.ok(!out.list.some((x) => x._id === "tt77" || x._id === "tt78"));
  // Billboard and moods read tasteSnapshot's hard exclusions
  const snap = reco.recs.tasteSnapshot("a", now);
  assert.ok(snap.dismissedImdbIds.has("tt77") && snap.dismissedImdbIds.has("tt78"), "signal-only dismissals in dismissedImdbIds");
  assert.ok(snap.excludeImdbIds.has("tt77") && snap.excludeImdbIds.has("tt78"));
  assert.ok(!snap.libraryImdbIds.has("tt77"), "never pretended to be in the library");
  // once its TMDB id is known (forYou cached it), Billboard's TMDB-keyed hard exclusions hold it too
  const { p: p2 } = plugin({ history: library, signals, mem: { v: 4, ids: {}, recs: {}, imdb: { "movie/77": "tt77" }, disc: {} } });
  assert.ok(p2.tasteSnapshot("a", now).hardExcludeTmdbKeys.has("movie/77"));
});

test("Home's cached and fallback For you rows leave out titles dismissed since (activeDismissedIds, withoutDismissed)", () => {
  const now = Date.now();
  const signals = {
    tt777: { type: "movie", name: "Dismissed after the row was made", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 60e3 },
    tt779: { type: "movie", name: "Came back to it", seen: 1, seenAt: now - DAY, opens: 1, dwellMs: 7000, openAt: now - 60e3, qualifyingDwellAt: now - 60e3, dismissedAt: now - 3600e3 },
  };
  const { p, reco } = plugin({ signals });
  const data = { sig: "a|tt1", t: now - 3600e3, source: "vera", list: [{ _id: "tt101" }, { _id: "tt777" }, { _id: "tt779" }], fresh: [{ _id: "tt777" }, { _id: "tt501" }] };
  const shown = reco.signals.withoutDismissed(data, "a", null, []);
  assert.deepEqual([...shown.list.map((x) => x._id)], ["tt101", "tt779"]);
  assert.deepEqual([...shown.fresh.map((x) => x._id)], ["tt501"]);
  assert.equal(shown.veraHidden, "tt777");
  assert.equal(data.list.length, 3, "the stored copy stays as it was");
  assert.equal(reco.signals.withoutDismissed({ ...data, list: [{ _id: "tt101" }], fresh: [] }, "a", null, []).veraHidden, undefined, "nothing to hide: the same object");
  const fallback = { source: "fallback", list: [{ _id: "tt777" }, { _id: "tt202" }] };
  const f2 = reco.signals.withoutDismissed(fallback, "a", null, []);
  assert.deepEqual([...f2.list.map((x) => x._id)], ["tt202"]);
  assert.ok(!("fresh" in f2), "a fallback row gets no fresh list");
  // the library is asked only when there's a dismissal to check
  let asked = 0;
  const { p: quiet } = plugin({ signals: { tt5: { type: "movie", name: "x", seen: 3, seenAt: now, opens: 0, dwellMs: 0, openAt: 0 } } });
  assert.equal(quiet.activeDismissedIds("a", null, () => { asked++; return []; }).size, 0);
  assert.equal(asked, 0);
});

test("seed partition: dismissed and unmarked rows are never in the dropped lists, dropped rows never fallback seeds, temp rows with no activity never watched history (classified_dropped_iff, dropped_zero_usable_weight, temp_without_activity_not_watched_history)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"]] },
    tt2: { id: 2, kind: "movie", g: [27], recs: [[201, "From the dropped one", [27]]] },
    tt3: { id: 3, kind: "movie", g: [35], recs: [[301, "From the external watch", [35]]] },
    tt4: { id: 4, kind: "movie", g: [99], recs: [[401, "From the dismissed early watch", [99]]] },
  };
  const old = (d) => new Date(now - d * DAY).toISOString();
  const seen = { _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: old(3), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } };
  const droppedRow = { _id: "tt2", type: "movie", name: "Dropped early", state: { lastWatched: old(5), timesWatched: 0, duration: 6e6, overallTimeWatched: 60000 } };
  const external = { _id: "tt3", type: "movie", name: "External player", state: { lastWatched: old(5), timesWatched: 0, duration: 0, overallTimeWatched: 600000 } };
  const dismissedEarly = { _id: "tt4", type: "movie", name: "Dismissed early watch", state: { lastWatched: old(6), timesWatched: 0, duration: 6e6, overallTimeWatched: 60000 } };
  const tempPeek = { _id: "tt5", type: "movie", name: "Temp peek", temp: true, state: { lastWatched: old(1), timesWatched: 0, duration: 0, overallTimeWatched: 0, timeOffset: 0 } };
  const signals = { tt4: { type: "movie", name: "Dismissed early watch", seen: 1, seenAt: now - 5 * DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 4 * DAY } };
  // with an active watch: the dropped list holds the dropped row only
  {
    const { p, reco, rerank } = plugin({ tmdb: TMDB, signals });
    await reco.recs.forYou([seen, droppedRow, external, dismissedEarly, tempPeek], [], 30, 0);
    assert.deepEqual([...rerank().dropped], ["Dropped early"], "never the dismissed early watch");
  }
  // with none: the fallback seeds (e = 0.1) are the external watch only, never the dropped or dismissed rows
  {
    const { p, reco, rerank } = plugin({ tmdb: TMDB, signals });
    const out = await reco.recs.forYou([droppedRow, external, dismissedEarly, tempPeek], [], 30, 0);
    assert.deepEqual([...rerank().byType.movie.topSeeds.map((s) => s.name)], ["External player"]);
    assert.ok(out.list.some((x) => x._id === "tt301"));
    assert.ok(!out.list.some((x) => x._id === "tt201" || x._id === "tt401"), "no seed weight for the dropped or dismissed rows");
  }
  // tasteSnapshot: the same partition
  {
    const history = [seen, droppedRow, external, dismissedEarly, tempPeek];
    const { p, reco } = plugin({ history, signals, mem: { v: 4, ids: { tt1: [1, [18], "en"], tt2: [2, [27], "en"], tt3: [3, [35], "en"], tt4: [4, [99], "en"] }, recs: {}, imdb: {}, disc: {} } });
    const snap = reco.recs.tasteSnapshot("a", now);
    assert.deepEqual([...snap.dropped], ["Dropped early"]);
    assert.ok(!snap.watchedImdbIds.has("tt5"), "a temp row with no activity isn't watched history");
    assert.ok(snap.libraryImdbIds.has("tt5"));
    assert.ok(snap.watchedImdbIds.has("tt3") && snap.watchedImdbIds.has("tt2"));
    assert.ok(snap.dismissedImdbIds.has("tt4"));
  }
});

test("eligibility with New for you on: future, undated and boundary dates (future_release_never_recommended, undated_base_eligible, fresh_needs_date, fresh_implies_base_eligible)", async () => {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = iso(now), since = iso(now - 150 * DAY);
  const sinceMinus1 = iso(Date.parse(since) - DAY), tomorrow = iso(Date.parse(today) + DAY);
  const TMDB = { tt1: { id: 1, kind: "movie", g: [18], recs: [] } };
  const recs = [[901, "Undated", ""], [902, "Future", tomorrow], [903, "Today", today], [904, "Old", "2001-05-05"]];
  const discover = [
    { id: 801, title: "Since", release_date: since }, { id: 802, title: "Day before since", release_date: sinceMinus1 },
    { id: 803, title: "Today fresh", release_date: today }, { id: 804, title: "Tomorrow", release_date: tomorrow },
    { id: 805, title: "Undated fresh", release_date: "" },
  ].map((x) => ({ ...x, genre_ids: [18], vote_average: 7.5, vote_count: 400, popularity: 30 }));
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const { p, reco } = plugin({ tmdb: TMDB, discover });
  const get = p.get;
  p.get = async (path, q) => {
    if (path === "movie/1/recommendations") return { results: recs.map(([id, name, dt]) => ({ id, title: name, genre_ids: [18], release_date: dt, poster_path: `/p${id}.jpg`, vote_average: 7, vote_count: 300 })) };
    return get(path, q);
  };
  const out = await reco.recs.forYou(library, [], 30, 20);
  const row = out.list.map((x) => x._id), fresh = out.fresh.map((x) => x._id);
  assert.ok(row.includes("tt901"), "undated: eligible for the main row");
  assert.ok(!row.includes("tt902") && !fresh.includes("tt902"), "future: never");
  assert.ok(row.includes("tt903") || fresh.includes("tt903"), "out today: eligible");
  assert.ok(fresh.includes("tt801"), "released on `since`: fresh");
  assert.ok(fresh.includes("tt803"), "released today: fresh");
  for (const no of ["tt802", "tt804", "tt805", "tt901", "tt904"]) assert.ok(!fresh.includes(no), `${no} not fresh`);
  assert.ok(!row.includes("tt804"));
});

test("blendAndDiversifyForYou: four negative bases keep the third title third (relFloor_nonneg); empty and singleton pools", () => {
  const { ai } = plugin();
  const genreDist = new Map([[27, 0.6], [18, 0.4]]);
  const list = [[1, "First", "", [35]], [2, "Second", "", [18]], [3, "Third", "", [27]], [4, "Fourth", "", [27]]];
  // bases = 0.25 + 0.5 * prior for unscored titles, 0.1 * prior for the one scored 0 at full confidence; prior with a flat
  // quality = 0.4 * (1 - idx / 4) + 0.6. The Home signal adjustment makes up the rest of each target base.
  const prior = (idx) => 0.4 * (1 - idx / 4) + 0.6;
  const natural = (idx) => (idx === 3 ? 0.1 * prior(idx) : 0.25 + 0.5 * prior(idx));
  const run = (targets) => {
    const sig = new Map(list.map((x, idx) => [x[0], targets[idx] - natural(idx)]));
    const scored = new Map([[4, { score: 0, p0: 0, conf: 1 }]]);
    return ai.blendAndDiversifyForYou(list, scored, null, 4, sig, () => 1, { genreDist, klLambda: 0.15, calLimit: 40 });
  };
  const neg = run([-0.01, -0.025, -0.04, -0.15]);
  assert.equal(neg.applied, true);
  assert.deepEqual([...neg.list.map((x) => x[0])], [1, 2, 3, 4], "an inverted floor (0.6 * -0.15) would let the third gain by calibration and pass the second");
  // control: the same gaps above 0 put every title over the floor, and calibration does promote the third
  const pos = run([0.99, 0.975, 0.96, 0.85]);
  assert.deepEqual([...pos.list.map((x) => x[0])], [1, 3, 2, 4]);
  // empty and singleton pools
  const empty = ai.blendAndDiversifyForYou([], new Map(), null, 30, null, null, { genreDist, klLambda: 0.15 });
  assert.equal(empty.applied, false);
  assert.equal(empty.list.length, 0);
  const one = ai.blendAndDiversifyForYou([[9, "Only", "", [18]]], new Map([[9, { score: 2, p0: 0.2, conf: 0.8 }]]), null, 30, new Map([[9, -0.5]]), null, { genreDist, klLambda: 0.15 });
  assert.equal(one.applied, true);
  assert.deepEqual([...one.list.map((x) => x[0])], [9]);
});

test("two-timescale gate: at or below minShortMass (and with no short mass at all) the long weights come back unchanged (gate_closed_returns_long, zero_short_returns_long)", () => {
  const { p, reco } = plugin();
  const long = (xs) => xs.map((x) => reco.taste.tasteWeight(x.e, x.d, 200) * (x.boost || 1));
  // short mass ~1.2 (< 1.25): one recent title
  const under = [{ e: 1, d: 1, ts: 1, saved: false }, { e: 1, d: 300, ts: 2, saved: false }];
  const sShort = under.reduce((a, x) => a + reco.taste.tasteWeight(x.e, x.d, 21), 0);
  assert.ok(sShort <= 1.25, `short mass ${sShort}`);
  assert.deepEqual(reco.taste.tasteTwoTimescaleWeights(under), long(under));
  // no short mass at all: every title saved
  const saved = [{ e: 0.45, d: 2, saved: true }, { e: 0.45, d: 9, saved: true }];
  assert.deepEqual(reco.taste.tasteTwoTimescaleWeights(saved), long(saved));
  // above it: mixed, but the total is still the long one's
  const over = [{ e: 1, d: 1, ts: 1 }, { e: 1, d: 2, ts: 2 }, { e: 1, d: 300, ts: 3 }];
  const mixed = reco.taste.tasteTwoTimescaleWeights(over);
  assert.notDeepEqual(mixed, long(over));
  assert.ok(Math.abs(mixed.reduce((a, w) => a + w, 0) - long(over).reduce((a, w) => a + w, 0)) < 1e-9);
});

// ---------------------------------------------------------------------------------------------------------------
// Codex re-check of e4a1bc4: failed lookups, signal-only TMDB exclusions, Billboard slides, the dropped-list gate
// ---------------------------------------------------------------------------------------------------------------
test("a dismissed title whose find/ timed out (or came back malformed) is never cached as 'not on TMDB' and never reaches the AI reranker (dismissed_never_recommended)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"], [77, "Dismissed, lookup failed"], [102, "Two"]] },
    tt77: { id: 77, kind: "movie", g: [18], recs: [] },
  };
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const signals = { tt77: { type: "movie", name: "Dismissed, lookup failed", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 } };
  for (const failure of ["timeout", "malformed"]) {
    const { p, reco, rerank, storage } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, signals, history: library });
    const get = p.get;
    const calls = [];
    p.get = async (path, q) => {
      calls.push(path);
      if (path === "find/tt77") {
        if (failure === "timeout") throw new Error("TMDB could not be reached. Try again.");
        return null;
      }
      return get(path, q);
    };
    const out = await reco.recs.forYou(library, [], 30, 0);
    const input = rerank().input.movie;
    assert.ok(calls.includes("find/tt77"), failure);
    assert.ok(!input.list.includes(77) && !input.fresh.includes(77), `${failure}: AI input ${input.list}`);
    assert.ok(input.list.includes(101) && input.list.includes(102), `${failure}: control`);
    assert.ok(rerank().byType.movie.have.has(77), `${failure}: kept out by the candidate's own IMDb id`);
    assert.ok(!out.list.some((x) => x._id === "tt77"));
    const mem = JSON.parse(storage.get("vera.forYouTmdb"));
    assert.ok(!Object.prototype.hasOwnProperty.call(mem.ids, "tt77"), `${failure}: a failed lookup isn't kept as "not on TMDB"`);
    assert.equal(mem.imdb["movie/77"], "tt77");
  }
  // the normal case: every dismissal placed by TMDB id, no candidate is asked for its IMDb id before the reranker
  const { p, reco, rerank } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, signals, history: library });
  const get = p.get;
  const calls = [];
  p.get = async (path, q) => { calls.push(path); return get(path, q); };
  const capture = reco.recs.forYouRerank;
  let before = null;
  reco.recs.forYouRerank = async (...a) => { before = calls.slice(); return capture(...a); };
  await reco.recs.forYou(library, [], 30, 0);
  assert.ok(!rerank().input.movie.list.includes(77));
  assert.deepEqual(before.filter((x) => /external_ids$/.test(x)), [], "no added requests when nothing is unresolved");
  // and a resolved lookup's empty answer is still TMDB's own: kept
  const { p: p3, storage: s3 } = plugin({ tmdb: { tt1: TMDB.tt1 }, signals, history: library });
  await p3.forYou(library, [], 30, 0);
  assert.equal(JSON.parse(s3.get("vera.forYouTmdb")).ids.tt77, null, "TMDB's own empty answer is kept");
});

test("signal-only dismissals, typed and typeless, are excluded by TMDB id from Billboard AI and Home moods AI once resolved (tasteSnapshot hardExcludeTmdbKeys)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"], [102, "Two"]] },
    tt77: { id: 77, kind: "movie", g: [18], recs: [] },
    tt78: { id: 78, kind: "tv", g: [18], recs: [] },
  };
  const library = [{ _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } }];
  const signals = {
    tt77: { type: "movie", name: "Typed dismissal", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 },
    tt78: { type: "", name: "Typeless dismissal", seen: 0, seenAt: 0, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 7200e3 },
  };
  const discover = [
    { id: 77, title: "Typed dismissal", genre_ids: [18], release_date: "2012-01-01", poster_path: "/p77.jpg", vote_average: 8, vote_count: 900, popularity: 40 },
    { id: 201, title: "Mood control", genre_ids: [18], release_date: "2013-01-01", poster_path: "/p201.jpg", vote_average: 8, vote_count: 900, popularity: 40 },
    { id: 202, title: "Mood control 2", genre_ids: [18], release_date: "2014-01-01", poster_path: "/p202.jpg", vote_average: 8, vote_count: 900, popularity: 40 },
  ];
  const { p, reco, ai, storage, storeData } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, signals, history: library, discover });
  // before any lookup: no TMDB id to exclude by
  assert.ok(!reco.recs.tasteSnapshot("a", now).hardExcludeTmdbKeys.has("movie/77"));
  await reco.recs.forYou(library, [], 30, 0);
  const mem = JSON.parse(storage.get("vera.forYouTmdb"));
  assert.equal(mem.imdb["movie/77"], "tt77", "the typed lookup is kept as TMDB id -> IMDb id");
  assert.equal(mem.imdb["tv/78"], "tt78", "and the typeless one, under the kind TMDB found");
  const snap = reco.recs.tasteSnapshot("a", now);
  for (const k of ["movie/77", "tv/78"]) {
    assert.ok(snap.hardExcludeTmdbKeys.has(k), `hard exclusion ${k}`);
    assert.ok(snap.excludeTmdbKeys.has(k), `exclusion ${k}`);
  }
  // a typed dismissal cached before the reverse entries existed (mem.ids only) is excluded by the signal's kind
  const { p: older } = plugin({ history: library, signals, mem: { v: 4, ids: { tt77: [77, [18], "en"] }, recs: {}, imdb: {}, disc: {} } });
  assert.ok(older.tasteSnapshot("a", now).hardExcludeTmdbKeys.has("movie/77"));
  // Billboard: TMDB-only candidates (no IMDb id yet) never reach the AI curator
  ai.billboardAiEnabled = () => true;
  let pool = null;
  ai.curateBillboard = async (x) => { pool = x; return { applied: false, list: [] }; };
  const cand = (type, tmdbId, name) => ({ key: `${type}:tmdb:${tmdbId}`, type, id: null, tmdbId, name, date: "2026-01-01", year: "2026", genres: ["Drama"], lang: "en", voteAverage: 8, voteCount: 500, popularity: 50, overview: "x", poster: "p", background: "b" });
  const recent = [cand("movie", 77, "Typed dismissal"), cand("series", 78, "Typeless dismissal"), cand("movie", 301, "Billboard control"), cand("series", 302, "Billboard control 2"), cand("movie", 303, "Billboard control 3")];
  await reco.billboard.curateBillboardPool([], { source: "mixed", viewerId: "a", recentTask: Promise.resolve(recent) });
  assert.ok(Array.isArray(pool) && pool.length >= 3, "control: the curator ran");
  assert.ok(!pool.some((c) => (c.type === "movie" && c.tmdbId === 77) || (c.type === "series" && c.tmdbId === 78)), `Billboard AI pool ${pool.map((c) => c.tmdbId)}`);
  // Home moods: the AI reranker's input leaves both out (the typeless one by its tv key)
  storeData["a:veraMoods"] = { v: 1, custom: [], favorites: [], pinnedHome: [{ id: "cozy", type: "movie", sort: "popular" }] };
  ai.enabled = () => true;
  let moodInput = null;
  ai.rerankMood = async (_m, list) => { moodInput = list; return { list, applied: true, aiFailed: false }; };
  p.libraryState = () => "ok";
  p.libraryOnItsWay = () => false;
  await reco.moods.moodRows();
  assert.ok(Array.isArray(moodInput) && moodInput.some((r) => r.t.id === 201), "control: the moods reranker ran");
  assert.ok(!moodInput.some((r) => r.media === "movie" && r.t.id === 77), `moods AI input ${moodInput.map((r) => r.t.id)}`);
  // ...and the typeless one through the same exclusions Home moods pass
  const b0 = await reco.moods.fetchMoodBatch0([{ ...p.defaults(), type: "series" }], { targetSize: 40, sort: "newest", hideWatched: true, excludeTmdbKeys: snap.excludeTmdbKeys });
  assert.ok(!b0.batch.some((r) => r.media === "tv" && r.t.id === 78));
});

test("Billboard: cached AI slides and stock fallback slides both leave out actively dismissed titles (resolveSlides)", async () => {
  const now = Date.now();
  const signals = {
    tt9001: { type: "movie", name: "AI 1", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 },
    tt8001: { type: "movie", name: "Stock 1", seen: 1, seenAt: now - DAY, opens: 0, dwellMs: 0, openAt: 0, dismissedAt: now - 3600e3 },
  };
  const { p, reco } = plugin({ signals });
  const slide = (id, type) => ({ id, type, name: id, description: "d", background: "https://bg/" + id });
  const cachedItems = [slide("tt9001", "movie"), slide("tt9002", "series"), slide("tt9003", "movie"), slide("tt9004", "series")];
  const stock = [slide("tt8001", "movie"), slide("tt8002", "series"), slide("tt8003", "movie"), slide("tt8004", "series")];
  const hStart = source.indexOf("  const hero = {");
  const hEnd = source.indexOf("    background(m) {", hStart);
  assert.ok(hStart > 0 && hEnd > hStart);
  const heroFor = (veraSearch, aiOn) => {
    const ctx = {
      URL, Date, Math, JSON, Promise, Number, Set, Map, Array, Object, String, AbortSignal, setTimeout, clearTimeout,
      settings: { tmdbKey: "k", veraOpenRouterKey: "sk-or", veraAiBillboard: true, billboardSource: "mixed" },
      viewers: { current: () => ({ id: "a" }) },
      forYou: { history: () => [] },
      restrict: { kidsAge: () => 0, decide: async () => true },
      metadataSource: { generation: 1, refresh: async () => {}, catalogs: async () => [], english: () => true },
      getInfo: async (_t, _id, m) => ({ ...m }),
      preload: async () => true,
      scheduleSync() {},
      fetch: async () => ({ ok: true, json: async () => ({ metas: stock }) }),
      veraAi: { billboardAiEnabled: () => aiOn, readBillboardCache: () => cachedItems },
    };
    if (veraSearch) ctx.veraSearch = veraSearch;
    return runWithApiKeys(source.slice(hStart, hEnd) + "  background(m) { return m.background; } };\nhero", ctx);
  };
  // cached AI billboard
  const cached = await heroFor(p, true).load();
  assert.deepEqual([...cached.map((m) => m.id)], ["tt9002", "tt9003", "tt9004"]);
  // stock fallback (AI off)
  const stockSlides = await heroFor(p, false).load();
  assert.deepEqual([...stockSlides.map((m) => m.id)], ["tt8002", "tt8003", "tt8004"]);
  // without Search's plugin: nothing to check against, the slides as they were
  const bare = await heroFor(null, false).load();
  assert.deepEqual([...bare.map((m) => m.id)], ["tt8001", "tt8002", "tt8003", "tt8004"]);
});

test("dropped-list parity: a kind with only a dropped watch and no active one is dropped in forYou, tasteSnapshot and Lean alike (droppedListed, classified_dropped_iff)", async () => {
  const now = Date.now();
  const TMDB = {
    tt1: { id: 1, kind: "movie", g: [18], recs: [[101, "One"]] },
    tt9: { id: 9, kind: "tv", g: [27], recs: [[901, "From the dropped show", [27]]] },
  };
  const seen = { _id: "tt1", type: "movie", name: "Seen", state: { lastWatched: new Date(now - 3 * DAY).toISOString(), timesWatched: 1, duration: 6e6, overallTimeWatched: 6e6 } };
  // a series watched for a minute five days ago: the only series, and no active watch of it
  const droppedShow = { _id: "tt9", type: "series", name: "Dropped show", state: { lastWatched: new Date(now - 5 * DAY).toISOString(), timesWatched: 0, duration: 3e6, overallTimeWatched: 60000 } };
  const library = [seen, droppedShow];
  const { p, reco, rerank } = plugin({ aiKey: "sk-or-test", tmdb: TMDB, history: library });
  const out = await reco.recs.forYou(library, [], 30, 0);
  assert.ok(out && out.list.length);
  assert.ok(rerank().dropped.includes("Dropped show"), `forYou dropped ${rerank().dropped}`);
  assert.ok(!rerank().byType.series, "never a positive seed: no series list");
  const snap = reco.recs.tasteSnapshot("a", now);
  assert.ok(snap.dropped.includes("Dropped show"), `tasteSnapshot dropped ${snap.dropped}`);
  assert.deepEqual([...rerank().dropped].sort(), [...snap.dropped].sort(), "the same dropped rows");
  // Lean: droppedListed = inWatchedHistory && classifyLibraryItem == .dropped (no anyActive gate)
  assert.equal(lean.hasWatchActivity({ engagedMilli: 0, timesWatched: 0, overallTimeMs: 60000, timeOffsetMs: 0, hasWatchedBits: false, flaggedWatched: false }), true);
  assert.match(leanSpec, /def droppedListed \(x : LibraryEntry\) \(s : HomeSignal\) : Bool :=\n  inWatchedHistory x && classifyLibraryItem x s == \.dropped/);
});

test("RecSys v3 Lean 1:1 checks: multi-interest clusterFitMax, negativeContrast bounds/monotonicity, decayed impressions, explicit feedback, anchored calibration, and exploration top-K protection", () => {
  const { reco, ai } = plugin();
  const r = rng(1337);

  // Section 8: clusterFitMax & negativeContrastMilli
  assert.equal(reco.taste.tasteClusterFitMax([]), 0);
  for (let n = 0; n < 300; n++) {
    const a = Array.from({ length: 1 + Math.floor(r() * 4) }, () => Math.floor(r() * 1000));
    const b = Array.from({ length: 1 + Math.floor(r() * 3) }, () => Math.floor(r() * 1000));
    const ma = reco.taste.tasteClusterFitMax(a);
    for (const x of a) assert.ok(x <= ma, "clusterFitMax_ge_mem");
    assert.ok(ma <= reco.taste.tasteClusterFitMax([...a, ...b]), "clusterFitMax_append_ge_left");

    const pos = Math.floor(r() * 2000), neg1 = Math.floor(r() * 1000), neg2 = neg1 + Math.floor(r() * 1000);
    assert.equal(reco.taste.tasteNegativeContrastMilli(pos, 0), 1000, "negativeContrast_zero_neg");
    const c1 = reco.taste.tasteNegativeContrastMilli(pos, neg1);
    const c2 = reco.taste.tasteNegativeContrastMilli(pos, neg2);
    assert.ok(c1 >= 600 && c1 <= 1000 && c2 >= 600 && c2 <= 1000, "negativeContrast_bounds");
    assert.ok(c2 <= c1, "negativeContrast_antitone_neg");
    const pos2 = pos + Math.floor(r() * 1000);
    assert.ok(reco.taste.tasteNegativeContrastMilli(pos, neg2) <= reco.taste.tasteNegativeContrastMilli(pos2, neg2), "negativeContrast_monotone_pos");
  }

  // Section 9: decayedImpressionAdjMilli & explicit feedback
  for (let n = 0; n < 200; n++) {
    const seen = Math.floor(r() * 10), d1 = Math.floor(r() * 30), d2 = d1 + Math.floor(r() * 60);
    assert.equal(reco.taste.tasteDecayedImpressionAdjMilli(seen, 1, d1), 0, "decayedImpression_zero_if_opened");
    const a1 = reco.taste.tasteDecayedImpressionAdjMilli(seen, 0, d1);
    const a2 = reco.taste.tasteDecayedImpressionAdjMilli(seen, 0, d2);
    assert.ok(a1 >= -240 && a1 <= 0 && a2 >= -240 && a2 <= 0, "decayedImpression_bounds");
    assert.ok(a1 <= a2, "decayedImpression_decays_with_age");

    const likedAt = Math.floor(r() * 10000), dislikedAt = Math.floor(r() * 10000);
    const rec = { likedAt, dislikedAt };
    const isL = reco.taste.tasteIsExplicitLiked(rec);
    const isD = reco.taste.tasteIsExplicitDisliked(rec);
    assert.ok(!(isL && isD), "explicit_disjoint");
    if (dislikedAt > 0 && likedAt <= dislikedAt) assert.deepEqual([isD, isL], [true, false], "explicit_newer_dislike_overrides_like");
    if (likedAt > dislikedAt) assert.deepEqual([isL, isD], [true, false], "explicit_newer_like_overrides_dislike");
    const undone = { ...rec, clearedLikeAt: likedAt, clearedDislikeAt: dislikedAt };
    assert.equal(reco.taste.tasteIsExplicitLiked(undone), false, "explicit_clear_overrides_like");
    assert.equal(reco.taste.tasteIsExplicitDisliked(undone), false, "explicit_clear_overrides_dislike");
  }

  // Section 10: anchoredCalibrate never inflates a weak batch above maxRaw
  for (let n = 0; n < 200; n++) {
    const maxRaw = Math.round(r() * 1000) / 1000;
    const rawD = Math.round(r() * maxRaw * 1000) / 1000;
    const pct = Math.round(r() * 1000) / 1000;
    const cal = ai.anchoredCalibrate(rawD, pct, maxRaw);
    assert.ok(cal <= maxRaw + 1e-12, `anchoredCal_le_maxRaw: ${cal} <= ${maxRaw}`);
    assert.ok(cal >= 0 && cal <= 1, "anchoredCal_bounds");
  }

  // Section 11: tasteOptimizeSlate exploration slots never displace top-K precision anchors
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima", "Mike", "November", "Oscar"];
  const items = names.map((nm, i) => ({
    r: [i + 1, nm, "", [18 + (i % 4)], "2022-01-01", 0, 8.0, 500, 30, "en"],
    rel: 1 - i * 0.04,
    genres: [18 + (i % 4)],
    clusterId: 0,
    isExplore: i >= 10,
  }));
  const opt = reco.taste.tasteOptimizeSlate(items, {
    limit: 12, klLambda: 0, clusterLambda: 0, langLambda: 0, mmrLambda: 0,
    exploreSlots: 2, exploreProtectK: 3, enforceFranchiseCap: false,
  });
  assert.deepEqual(Array.from(opt.slice(0, 3), (x) => x.r[0]), [1, 2, 3], "insertExplore_preserves_topK");
  assert.ok(Array.from(opt.slice(3)).some((x) => x.isExplore), "explore picks enter after top-K anchors");
});
